// oxlint-disable effecttsgo/node-builtin-import -- content revisions hash synchronously.
import * as NodeCrypto from "node:crypto";

import {
  type UiMod,
  UiModError,
  UiModFile,
  UiModId,
  type UiModPage,
} from "@t3tools/contracts/uiMod";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import { themeCssLoadsRemoteFiles } from "@t3tools/shared/themeCss";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "./config.ts";
import {
  acquireThemePublishLock,
  CSS_LOADS_FILES,
  findThemeBackground,
  MAX_THEME_BACKGROUND_BYTES,
  readThemeFileGuarded,
  THEME_BACKGROUND_EXTENSIONS,
} from "./environmentTheme.ts";
import { watchDirectoryPath } from "./watchDirectoryReplacements.ts";

const MOD_FILE_SUFFIX = ".json";
const MAX_MODS = 32;
/** CSS goes to every client that applies it, so all mods share what themes may use in total. */
const MAX_TOTAL_CSS_BYTES = 2 * 1024 * 1024;
/** Two full pages and full CSS, at up to 6 bytes per character for a `\uXXXX` escape. */
const MAX_MOD_FILE_BYTES = 6 * (2 * 512_000 + 100_000) + 16 * 1024;

const decodeModFile = Schema.decodeUnknownExit(Schema.fromJsonString(UiModFile));
const encodeModFile = Schema.encodeEffect(fromJsonStringPretty(UiModFile));
const isModId = Schema.is(UiModId);

export interface StoredUiMod {
  readonly id: UiModId;
  readonly file: UiModFile;
  readonly imageRevision: string | undefined;
}

export interface UiModSetInput {
  readonly id: UiModId;
  readonly file: UiModFile;
  /** An image to copy beside the mod, in place of the one it has. */
  readonly imagePath?: string | undefined;
}

export class UiModService extends Context.Service<
  UiModService,
  {
    readonly list: Effect.Effect<ReadonlyArray<StoredUiMod>>;
    readonly set: (input: UiModSetInput) => Effect.Effect<StoredUiMod, UiModError>;
    /** Without `id`, every mod. */
    readonly setEnabled: (input: {
      readonly id?: UiModId | undefined;
      readonly enabled: boolean;
    }) => Effect.Effect<void, UiModError>;
    readonly delete: (id: UiModId) => Effect.Effect<void, UiModError>;
    /** Emits the current mods first, then every change. */
    readonly streamChanges: Stream.Stream<ReadonlyArray<StoredUiMod>>;
  }
>()("t3/uiMods/UiModService") {}

const revisionOf = (text: string) =>
  NodeCrypto.createHash("sha256").update(text).digest("hex").slice(0, 16);

/** What clients receive: no page HTML, and no CSS for a client that cannot apply it. */
export function clientUiMod({ id, file, imageRevision }: StoredUiMod, withCss: boolean): UiMod {
  const { name, description, enabled, css, background, panel, strip } = file;
  return {
    id,
    name,
    ...(description === undefined ? {} : { description }),
    enabled,
    hasCss: Boolean(css?.trim()),
    ...(withCss && css !== undefined ? { css } : {}),
    ...(background === undefined || imageRevision === undefined
      ? {}
      : { background: { ...background, revision: imageRevision } }),
    ...(panel === undefined
      ? {}
      : { panel: { title: panel.title, revision: revisionOf(panel.html) } }),
    ...(strip === undefined
      ? {}
      : { strip: { height: strip.height, revision: revisionOf(strip.html) } }),
  };
}

const fail = (modId: string, message: string, cause?: unknown) =>
  new UiModError({ modId, message, ...(cause === undefined ? {} : { cause }) });

const NOT_SAVED = "The mod could not be saved. Check that the server's state folder is writable.";

/** Reads the mods in `directory`, skipping files that are not valid mods. */
export const readUiMods = Effect.fn("uiMods.read")(function* (
  directory: string,
  onPathMissing: Effect.Effect<void> = Effect.void,
) {
  const fs = yield* FileSystem.FileSystem;
  const entries = yield* Effect.catch(fs.readDirectory(directory), (error) =>
    Effect.as(error.reason._tag === "NotFound" ? onPathMissing : Effect.void, []),
  );
  const names = new Set(entries);
  const mods: Array<StoredUiMod> = [];
  for (const entry of entries.toSorted()) {
    const id = entry.slice(0, -MOD_FILE_SUFFIX.length);
    if (!entry.endsWith(MOD_FILE_SUFFIX) || !isModId(id)) continue;
    if (mods.length === MAX_MODS) {
      yield* Effect.logWarning("ignoring mods past the limit", { directory, limit: MAX_MODS });
      break;
    }
    const raw = readThemeFileGuarded(`${directory}/${entry}`, MAX_MOD_FILE_BYTES);
    const decoded = raw === null ? null : decodeModFile(raw);
    if (decoded === null || Exit.isFailure(decoded)) {
      yield* Effect.logWarning("ignoring an unusable mod file", { directory, entry });
      continue;
    }
    mods.push({
      id,
      file: decoded.value,
      imageRevision: findThemeBackground(directory, id, names)?.revision,
    });
  }
  return mods;
});

/** One page of a mod, or null when the mod or the page is gone. */
export function readUiModPage(directory: string, id: UiModId, page: UiModPage): string | null {
  const raw = readThemeFileGuarded(`${directory}/${id}${MOD_FILE_SUFFIX}`, MAX_MOD_FILE_BYTES);
  const decoded = raw === null ? null : decodeModFile(raw);
  return decoded !== null && Exit.isSuccess(decoded) ? (decoded.value[page]?.html ?? null) : null;
}

const imageExtension = (bytes: Uint8Array) => {
  const head = String.fromCharCode(...bytes.subarray(0, 12));
  if (head.startsWith("\x89PNG")) return "png";
  if (head.startsWith("\xff\xd8\xff")) return "jpg";
  return head.startsWith("RIFF") && head.slice(8) === "WEBP" ? "webp" : null;
};

/** Changes to the mods in one folder. The command line uses it without a running server. */
export const makeUiModStore = Effect.fn("uiMods.makeStore")(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const read = readUiMods(directory).pipe(Effect.provideContext(services));

  const locked = <A>(id: string, change: Effect.Effect<A, UiModError>) =>
    acquireThemePublishLock(directory, id).pipe(
      Effect.mapError((cause) => fail(id, NOT_SAVED, cause)),
      Effect.andThen(change),
      Effect.scoped,
      Effect.provideContext(services),
    );

  const write = (id: UiModId, file: UiModFile) =>
    encodeModFile(file).pipe(
      Effect.flatMap((contents) =>
        writeFileStringAtomically({
          filePath: path.join(directory, `${id}${MOD_FILE_SUFFIX}`),
          contents,
        }),
      ),
      Effect.provideContext(services),
      Effect.mapError((cause) => fail(id, NOT_SAVED, cause)),
    );

  const removeImages = (id: UiModId, except?: string) =>
    Effect.forEach(
      THEME_BACKGROUND_EXTENSIONS.filter((extension) => extension !== except),
      (extension) => fs.remove(path.join(directory, `${id}.${extension}`), { force: true }),
      { discard: true },
    ).pipe(Effect.mapError((cause) => fail(id, NOT_SAVED, cause)));

  const readImage = Effect.fnUntraced(function* (id: UiModId, imagePath: string) {
    if (!path.isAbsolute(imagePath)) {
      return yield* fail(id, "Pass the background image as an absolute path.");
    }
    const info = yield* fs
      .stat(imagePath)
      .pipe(Effect.mapError((cause) => fail(id, `${imagePath} could not be read.`, cause)));
    if (info.type !== "File" || Number(info.size) > MAX_THEME_BACKGROUND_BYTES) {
      return yield* fail(id, "The background image must be a file of at most 16 MB.");
    }
    const bytes = yield* fs
      .readFile(imagePath)
      .pipe(Effect.mapError((cause) => fail(id, `${imagePath} could not be read.`, cause)));
    const extension = imageExtension(bytes);
    if (extension === null) {
      return yield* fail(id, "The background image must be a PNG, JPEG or WebP file.");
    }
    return { bytes, extension };
  });

  const set = Effect.fn("uiMods.set")(function* ({ id, file, imagePath }: UiModSetInput) {
    if (!file.css?.trim() && !file.background && !file.panel && !file.strip) {
      return yield* fail(id, "Give the mod at least one of css, background, panel or strip.");
    }
    if (file.css !== undefined && themeCssLoadsRemoteFiles(file.css)) {
      return yield* fail(id, `The mod ${CSS_LOADS_FILES}`);
    }
    if (imagePath !== undefined && file.background === undefined) {
      return yield* fail(id, "A background image needs `background` to say where it goes.");
    }
    const image = imagePath === undefined ? undefined : yield* readImage(id, imagePath);
    return yield* locked(
      id,
      Effect.gen(function* () {
        const mods = yield* read;
        const others = mods.filter((mod) => mod.id !== id);
        const current = mods.find((mod) => mod.id === id);
        if (others.length >= MAX_MODS) {
          return yield* fail(id, `There are already ${MAX_MODS} mods. Delete one first.`);
        }
        const css = [...others.map((mod) => mod.file.css), file.css];
        if (
          css.reduce((sum, text) => sum + Buffer.byteLength(text ?? ""), 0) > MAX_TOTAL_CSS_BYTES
        ) {
          return yield* fail(id, "All mods together may hold at most 2 MB of CSS.");
        }
        if (file.background && !image && current?.imageRevision === undefined) {
          return yield* fail(id, "`background` needs a background image.");
        }
        if (image) {
          const target = path.join(directory, `${id}.${image.extension}`);
          const staging = `${target}.staging-${process.pid}`;
          yield* fs.remove(staging, { force: true }).pipe(
            Effect.andThen(fs.writeFile(staging, image.bytes, { flag: "wx" })),
            Effect.andThen(fs.rename(staging, target)),
            Effect.tapError(() => fs.remove(staging, { force: true }).pipe(Effect.ignore)),
            Effect.mapError((cause) => fail(id, NOT_SAVED, cause)),
          );
          yield* removeImages(id, image.extension);
        }
        yield* write(id, file);
        if (!file.background) yield* removeImages(id);
        const saved = (yield* read).find((mod) => mod.id === id);
        return saved ?? (yield* fail(id, NOT_SAVED));
      }),
    );
  });

  const setEnabled = Effect.fn("uiMods.setEnabled")(function* (input: {
    readonly id?: UiModId | undefined;
    readonly enabled: boolean;
  }) {
    yield* locked(
      input.id ?? "all",
      Effect.gen(function* () {
        const mods = yield* read;
        if (input.id !== undefined && !mods.some((mod) => mod.id === input.id)) {
          return yield* fail(input.id, `There is no mod named "${input.id}".`);
        }
        yield* Effect.forEach(
          mods.filter(
            ({ id, file }) =>
              (input.id === undefined || id === input.id) && file.enabled !== input.enabled,
          ),
          ({ id, file }) => write(id, { ...file, enabled: input.enabled }),
          { discard: true },
        );
      }),
    );
  });

  const remove = Effect.fn("uiMods.delete")(function* (id: UiModId) {
    yield* locked(
      id,
      fs.remove(path.join(directory, `${id}${MOD_FILE_SUFFIX}`), { force: true }).pipe(
        Effect.mapError((cause) => fail(id, "The mod could not be deleted.", cause)),
        Effect.andThen(removeImages(id)),
      ),
    );
  });

  return { set, setEnabled, delete: remove };
});

const make = Effect.gen(function* () {
  const { uiModsDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const store = yield* makeUiModStore(uiModsDir);
  const changes = yield* PubSub.sliding<{ seq: number; mods: ReadonlyArray<StoredUiMod> }>(1);
  const published = yield* Ref.make<{ seq: number; mods: ReadonlyArray<StoredUiMod> }>({
    seq: 0,
    mods: [],
  });
  const pathMissing = yield* Ref.make(false);
  const refreshing = yield* Semaphore.make(1);

  // One at a time, so a slow older read cannot be published after a newer one.
  const refresh = Effect.gen(function* () {
    const mods = yield* readUiMods(uiModsDir, Ref.set(pathMissing, true)).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
    );
    const previous = yield* Ref.get(published);
    if (Equal.equals(previous.mods, mods)) return previous;
    const next = { seq: previous.seq + 1, mods };
    yield* Ref.set(published, next);
    yield* PubSub.publish(changes, next);
    return next;
  }).pipe(refreshing.withPermits(1));

  yield* fs.makeDirectory(uiModsDir, { recursive: true }).pipe(Effect.ignoreCause({ log: true }));
  yield* refresh;
  yield* watchDirectoryPath(
    uiModsDir,
    fs.watch(uiModsDir).pipe(Stream.as(undefined), Stream.ignoreCause({ log: true })),
    Ref.getAndSet(pathMissing, false),
  ).pipe(
    // A save emits several events, and the first can come before the content is flushed.
    Stream.debounce(Duration.millis(100)),
    Stream.runForEach(() => refresh.pipe(Effect.ignoreCause({ log: true }))),
    Effect.ignoreCause({ log: true }),
    Effect.forkScoped,
  );

  return UiModService.of({
    list: Effect.map(refresh, ({ mods }) => mods),
    set: Effect.fn("UiModService.set")((input) => store.set(input).pipe(Effect.tap(refresh))),
    setEnabled: Effect.fn("UiModService.setEnabled")((input) =>
      store.setEnabled(input).pipe(Effect.tap(refresh)),
    ),
    delete: Effect.fn("UiModService.delete")((id) => store.delete(id).pipe(Effect.tap(refresh))),
    streamChanges: Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        const snapshot = yield* refresh;
        return Stream.concat(
          Stream.make(snapshot.mods),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter(({ seq }) => seq > snapshot.seq),
            Stream.map(({ mods }) => mods),
          ),
        );
      }),
    ),
  });
});

export const layer = Layer.effect(UiModService, make);
