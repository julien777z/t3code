// oxlint-disable effecttsgo/node-builtin-import -- revisions hash synchronously, at every read.
import * as NodeCrypto from "node:crypto";

import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type UiMod,
  type UiModChangeKind,
  type UiModDraft,
  UiModError,
  UiModId,
  type UiModImage,
  type UiModPage,
  UiModRecord,
  type UiModRevision,
  UiModVersion,
  type UiModView,
} from "@t3tools/contracts/uiMod";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import { themeCssLoadsRemoteFiles } from "@t3tools/shared/themeCss";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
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
  MAX_THEME_BACKGROUND_BYTES,
  readThemeFileGuarded,
} from "./environmentTheme.ts";
import { watchDirectoryPath } from "./watchDirectoryReplacements.ts";

const RECORD_SUFFIX = ".json";
const IMAGES_FOLDER = "images";
const MAX_MODS = 32;
/** CSS goes to every client that applies it, so all mods share what themes may use in total. */
const MAX_TOTAL_CSS_BYTES = 2 * 1024 * 1024;
/** Two versions of two full pages and full CSS, at up to 6 bytes per character for an escape. */
const MAX_RECORD_BYTES = 2 * 6 * (2 * 512_000 + 100_000) + 64 * 1024;
const MAX_APPROVALS_BYTES = 256 * 1024;

const decodeRecord = Schema.decodeUnknownExit(Schema.fromJsonString(UiModRecord));
const encodeRecord = Schema.encodeEffect(fromJsonStringPretty(UiModRecord));
const encodeVersion = Schema.encodeSync(Schema.fromJsonString(UiModVersion));
const Approvals = Schema.Record(Schema.String, Schema.String);
const decodeApprovals = Schema.decodeUnknownExit(Schema.fromJsonString(Approvals));
export const encodeApprovals = Schema.encodeEffect(fromJsonStringPretty(Approvals));
const isModId = Schema.is(UiModId);

/** Where mods live. The approvals sit outside the folder that holds what they approve. */
export interface UiModPaths {
  readonly uiModsDir: string;
  readonly uiModApprovalsPath: string;
  readonly uiModDataDir: string;
}

export interface StoredUiMod {
  readonly id: UiModId;
  readonly enabled: boolean;
  /** The version a person approved, with nothing changed since. */
  readonly approved: UiModVersion | null;
  readonly pending: UiModRecord["pending"];
  /** Its file is there and cannot be read, so nothing else here says what it holds. */
  readonly unreadable?: true;
}

const sha256 = (data: string | Uint8Array) =>
  NodeCrypto.createHash("sha256").update(data).digest("hex");

// The schema writes its fields in one order, so equal versions have equal text.
export const versionRevision = (version: UiModVersion): UiModRevision =>
  sha256(encodeVersion(version));

const changeRevision = (kind: UiModChangeKind, approved: UiModVersion): UiModRevision =>
  sha256(`${kind}\n${versionRevision(approved)}`);

export const uiModFailure = (modId: string, message: string, cause?: unknown) =>
  new UiModError({ modId, message, ...(cause === undefined ? {} : { cause }) });

export const UNREADABLE = "The mod's file cannot be read.";

export const NOT_SAVED =
  "The mod could not be saved. Check that the server's state folder is writable.";

function viewOf(version: UiModVersion, withCss: boolean): UiModView {
  const { name, description, css, background, panel, strip, code } = version;
  return {
    revision: versionRevision(version),
    name,
    ...(description === undefined ? {} : { description }),
    hasCss: Boolean(css?.trim()),
    hasCode: code !== undefined,
    ...(withCss && css !== undefined ? { css } : {}),
    ...(background === undefined ? {} : { background }),
    ...(panel === undefined ? {} : { panel: { title: panel.title, page: sha256(panel.html) } }),
    ...(strip === undefined ? {} : { strip: { height: strip.height, page: sha256(strip.html) } }),
  };
}

/** What clients receive: no page HTML, and no CSS for a client that cannot apply it. */
export function clientUiMod(
  mod: StoredUiMod,
  withCss: boolean,
  problem?: string,
  draws: UiMod["draws"] = [],
  hearsTyping = false,
): UiMod {
  return {
    id: mod.id,
    enabled: mod.enabled,
    ...(problem === undefined ? {} : { problem }),
    ...(draws.length === 0 ? {} : { draws }),
    ...(hearsTyping ? { hearsTyping } : {}),
    approved: mod.approved && viewOf(mod.approved, withCss),
    pending: mod.pending && {
      ...mod.pending,
      version: mod.pending.version && viewOf(mod.pending.version, withCss),
    },
  };
}

/** A file's text, or null when there is no such file. Empty, which nothing decodes, if unreadable. */
const readFile = (filePath: string, maxBytes: number): string | null => {
  let missing = false;
  const text = readThemeFileGuarded(filePath, maxBytes, () => {
    missing = true;
  });
  return missing ? null : (text ?? "");
};

/** What people approved, or null when that cannot be read. */
const approvalsIn = (approvalsPath: string): Readonly<Record<string, string>> | null => {
  const raw = readFile(approvalsPath, MAX_APPROVALS_BYTES);
  if (raw === null) return {};
  const decoded = decodeApprovals(raw);
  return Exit.isSuccess(decoded) ? decoded.value : null;
};

export const readApprovals = (approvalsPath: string) =>
  Effect.suspend(() => {
    const approvals = approvalsIn(approvalsPath);
    return approvals === null
      ? Effect.fail(
          uiModFailure(
            "all",
            `${approvalsPath} cannot be read, so T3 Code cannot tell which mods you approved. Fix the file, or delete it and approve them again.`,
          ),
        )
      : Effect.succeed(approvals);
  });

/**
 * One mod as it may be used, or null when it has no file. Content whose hash is not the approved one is never returned as
 * approved: it is an edit nobody agreed to, however it got into the file.
 */
function readRecord(
  directory: string,
  id: UiModId,
  approvals: Readonly<Record<string, string>>,
): StoredUiMod | null {
  const raw = readFile(`${directory}/${id}${RECORD_SUFFIX}`, MAX_RECORD_BYTES);
  if (raw === null) return null;
  const decoded = decodeRecord(raw);
  if (Exit.isFailure(decoded)) {
    return { id, enabled: false, approved: null, pending: null, unreadable: true };
  }
  const { enabled, approved, pending } = decoded.value;
  // A proposal's revision is worked out again too, so the file cannot name another one.
  const current =
    pending === null
      ? null
      : pending.kind === "content"
        ? pending.version && { ...pending, revision: versionRevision(pending.version) }
        : approved && {
            ...pending,
            version: null,
            revision: changeRevision(pending.kind, approved),
          };
  if (approved === null || approvals[id] === versionRevision(approved)) {
    return { id, enabled: enabled && approved !== null, approved, pending: current };
  }
  return {
    id,
    enabled: false,
    approved: null,
    pending:
      current?.kind === "content"
        ? current
        : {
            kind: "content",
            version: approved,
            revision: versionRevision(approved),
            at: "1970-01-01T00:00:00.000Z",
          },
  };
}

/**
 * Reads every mod. It fails when it cannot tell which there are: a mod that only seems gone would
 * take what it guards with it.
 */
export const readUiMods = Effect.fn("uiMods.read")(function* (
  paths: UiModPaths,
  onPathMissing: Effect.Effect<void> = Effect.void,
) {
  const fs = yield* FileSystem.FileSystem;
  const entries = yield* Effect.catch(fs.readDirectory(paths.uiModsDir), (error) =>
    error.reason._tag === "NotFound"
      ? Effect.as(onPathMissing, [])
      : Effect.fail(uiModFailure("all", `${paths.uiModsDir} cannot be read.`, error)),
  );
  const ids = entries
    .toSorted()
    .filter((entry) => entry.endsWith(RECORD_SUFFIX))
    .map((entry) => entry.slice(0, -RECORD_SUFFIX.length))
    .filter(isModId);
  const mods: Array<StoredUiMod> = [];
  if (ids.length === 0) return mods;
  const approvals = yield* readApprovals(paths.uiModApprovalsPath);
  for (const id of ids) {
    if (mods.length === MAX_MODS) {
      yield* Effect.logWarning("ignoring mods past the limit", { limit: MAX_MODS });
      break;
    }
    const mod = readRecord(paths.uiModsDir, id, approvals);
    if (mod !== null) mods.push(mod);
  }
  return mods;
});

/** The version of a mod with this exact revision, approved or waiting, or null. */
export function readUiModVersion(
  paths: UiModPaths,
  id: UiModId,
  revision: UiModRevision,
): UiModVersion | null {
  const approvals = approvalsIn(paths.uiModApprovalsPath);
  const mod = approvals && readRecord(paths.uiModsDir, id, approvals);
  return (
    [mod?.approved, mod?.pending?.version].find(
      (version) => version && versionRevision(version) === revision,
    ) ?? null
  );
}

export const uiModPageHtml = (version: UiModVersion | null, page: UiModPage) =>
  version?.[page]?.html ?? null;

export const uiModImagePath = (paths: UiModPaths, image: UiModImage) =>
  `${paths.uiModsDir}/${IMAGES_FOLDER}/${image}`;

/** Whether an image still holds the bytes it is named for. */
export const isUiModImageIntact = (image: UiModImage, bytes: Uint8Array) =>
  image.startsWith(`${sha256(bytes)}.`);

const imageExtension = (bytes: Uint8Array) => {
  const head = String.fromCharCode(...bytes.subarray(0, 12));
  if (head.startsWith("\x89PNG")) return "png";
  if (head.startsWith("\xff\xd8\xff")) return "jpg";
  return head.startsWith("RIFF") && head.slice(8) === "WEBP" ? "webp" : null;
};

const imagesOf = (mod: Pick<UiModRecord, "approved" | "pending">) =>
  [mod.approved?.background?.image, mod.pending?.version?.background?.image].filter(
    (image) => image !== undefined,
  );

export interface UiModProposeInput {
  readonly id: UiModId;
  readonly draft: UiModDraft;
  /** The background's image. Without it, the one the mod has. */
  readonly imagePath?: string | undefined;
  readonly threadId?: ThreadId | undefined;
  /** The content this edit started from, or null for a new mod. Without it, any content. */
  readonly replaces?: UiModRevision | null | undefined;
}

/** The newest content of a mod: what waits, or else what is approved. */
export const newestVersion = (mod: StoredUiMod | undefined) =>
  mod?.pending?.version ?? mod?.approved ?? null;

/**
 * Changes to the mods in one folder. Agents propose; a person's own switch and delete apply at
 * once. Approving is not here: only `UiModApprovalWrites` does it.
 */
export const makeUiModStore = Effect.fn("uiMods.makeStore")(function* (paths: UiModPaths) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const imagesDir = path.join(paths.uiModsDir, IMAGES_FOLDER);
  const read = readUiMods(paths).pipe(Effect.provideContext(services));

  /** Runs one change at a time, across processes, then drops images nothing uses. */
  const locked = <A>(
    id: string,
    change: Effect.Effect<A, UiModError, FileSystem.FileSystem | Path.Path>,
  ) =>
    acquireThemePublishLock(paths.uiModsDir, id).pipe(
      Effect.mapError((cause) => uiModFailure(id, NOT_SAVED, cause)),
      Effect.andThen(change),
      Effect.tap(() => removeUnusedImages.pipe(Effect.ignore({ log: true }))),
      Effect.scoped,
      Effect.provideContext(services),
    );

  const removeUnusedImages = Effect.gen(function* () {
    const mods = yield* read;
    // Nobody knows which images such a mod uses.
    if (mods.some(({ unreadable }) => unreadable)) return;
    const used = new Set<string>(mods.flatMap(imagesOf));
    const stored = yield* fs
      .readDirectory(imagesDir)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    yield* Effect.forEach(
      stored.filter((name) => !used.has(name)),
      (name) => fs.remove(path.join(imagesDir, name), { force: true }),
      { discard: true },
    );
  });

  const write = ({ id, enabled, approved, pending }: StoredUiMod) =>
    encodeRecord({ format: 1, enabled, approved, pending }).pipe(
      Effect.flatMap((contents) =>
        writeFileStringAtomically({
          filePath: path.join(paths.uiModsDir, `${id}${RECORD_SUFFIX}`),
          contents,
        }),
      ),
      Effect.provideContext(services),
      Effect.mapError((cause) => uiModFailure(id, NOT_SAVED, cause)),
    );

  /** Removes a mod and its approval, so the same content would have to be approved again. */
  const erase = Effect.fnUntraced(function* (id: UiModId) {
    const { [id]: _forgotten, ...others } = yield* readApprovals(paths.uiModApprovalsPath);
    yield* fs.remove(path.join(paths.uiModsDir, `${id}${RECORD_SUFFIX}`), { force: true }).pipe(
      Effect.andThen(fs.remove(path.join(paths.uiModDataDir, `${id}.json`), { force: true })),
      Effect.mapError((cause) => uiModFailure(id, "The mod could not be deleted.", cause)),
    );
    yield* encodeApprovals(others).pipe(
      Effect.flatMap((contents) =>
        writeFileStringAtomically({ filePath: paths.uiModApprovalsPath, contents }),
      ),
      Effect.provideContext(services),
      Effect.mapError((cause) => uiModFailure(id, NOT_SAVED, cause)),
    );
  });

  const checkReadable = (mod: StoredUiMod | undefined) =>
    mod?.unreadable
      ? Effect.fail(uiModFailure(mod.id, `${UNREADABLE} Fix the file, or delete the mod.`))
      : Effect.void;

  const find = Effect.fnUntraced(function* (id: UiModId) {
    const mod = (yield* read).find((candidate) => candidate.id === id);
    yield* checkReadable(mod);
    return mod ?? (yield* uiModFailure(id, `There is no mod named "${id}".`));
  });

  const checkCss = Effect.fnUntraced(function* (
    id: UiModId,
    version: UiModVersion,
    mods: ReadonlyArray<StoredUiMod>,
  ) {
    // Waiting CSS counts too: clients receive it with the rest.
    const others = mods.flatMap((mod) =>
      mod.id === id ? [] : [mod.approved?.css, mod.pending?.version?.css],
    );
    const bytes = [...others, version.css].reduce(
      (sum, css) => sum + Buffer.byteLength(css ?? ""),
      0,
    );
    if (bytes > MAX_TOTAL_CSS_BYTES) {
      return yield* uiModFailure(id, "All mods together may hold at most 2 MB of CSS.");
    }
  });

  const readImage = Effect.fnUntraced(function* (id: UiModId, imagePath: string) {
    if (!path.isAbsolute(imagePath)) {
      return yield* uiModFailure(id, "Pass the background image as an absolute path.");
    }
    const unreadable = (cause: unknown) =>
      uiModFailure(id, `${imagePath} could not be read.`, cause);
    const info = yield* fs.stat(imagePath).pipe(Effect.mapError(unreadable));
    if (info.type !== "File" || Number(info.size) > MAX_THEME_BACKGROUND_BYTES) {
      return yield* uiModFailure(id, "The background image must be a file of at most 16 MB.");
    }
    const bytes = yield* fs.readFile(imagePath).pipe(Effect.mapError(unreadable));
    const extension = imageExtension(bytes);
    if (extension === null) {
      return yield* uiModFailure(id, "The background image must be a PNG, JPEG or WebP file.");
    }
    return { bytes, name: `${sha256(bytes)}.${extension}` as UiModImage };
  });

  const propose = Effect.fn("uiMods.propose")(function* (input: UiModProposeInput) {
    const { id, draft, imagePath, threadId, replaces } = input;
    if (!draft.css?.trim() && !draft.background && !draft.panel && !draft.strip && !draft.code) {
      return yield* uiModFailure(id, "Give the mod css, background, panel, strip or code.");
    }
    if (draft.css !== undefined && themeCssLoadsRemoteFiles(draft.css)) {
      return yield* uiModFailure(id, `The mod ${CSS_LOADS_FILES}`);
    }
    if (imagePath !== undefined && draft.background === undefined) {
      return yield* uiModFailure(id, "A background image needs `background` for its place.");
    }
    const image = imagePath === undefined ? undefined : yield* readImage(id, imagePath);
    return yield* locked(
      id,
      Effect.gen(function* () {
        const mods = yield* read;
        const current = mods.find((mod) => mod.id === id);
        if (current === undefined && mods.length >= MAX_MODS) {
          return yield* uiModFailure(id, `There are already ${MAX_MODS} mods. Delete one first.`);
        }
        yield* checkReadable(current);
        const newest = newestVersion(current);
        if (replaces !== undefined && replaces !== (newest && versionRevision(newest))) {
          return yield* uiModFailure(
            id,
            newest === null
              ? "This mod is gone: the user declined or deleted it. Ask before you propose it again, without `revision`."
              : "This is not the mod's current content: the user declined your last edit, or something else changed it. Read it with `t3_mods_read` and pass its `revision`. Leave out what they declined.",
          );
        }
        const { background, ...rest } = draft;
        const imageName =
          image?.name ??
          current?.pending?.version?.background?.image ??
          current?.approved?.background?.image;
        if (background && imageName === undefined) {
          return yield* uiModFailure(id, "`background` needs a background image.");
        }
        const version: UiModVersion = {
          ...rest,
          ...(background && imageName ? { background: { ...background, image: imageName } } : {}),
        };
        yield* checkCss(id, version, mods);
        const revision = versionRevision(version);
        if (image) {
          const target = uiModImagePath(paths, image.name);
          const staging = `${target}.staging-${process.pid}`;
          yield* fs.makeDirectory(imagesDir, { recursive: true }).pipe(
            Effect.andThen(fs.remove(staging, { force: true })),
            Effect.andThen(fs.writeFile(staging, image.bytes, { flag: "wx" })),
            Effect.andThen(fs.rename(staging, target)),
            Effect.mapError((cause) => uiModFailure(id, NOT_SAVED, cause)),
          );
        }
        // Proposing what is already approved leaves nothing to decide.
        const settled = current?.approved && versionRevision(current.approved) === revision;
        const at = DateTime.formatIso(yield* DateTime.now);
        yield* write({
          id,
          enabled: current?.enabled ?? false,
          approved: current?.approved ?? null,
          pending: settled
            ? null
            : { kind: "content", version, revision, at, ...(threadId ? { threadId } : {}) },
        });
        return { revision, waits: !settled };
      }),
    );
  });

  const proposeChange = Effect.fn("uiMods.proposeChange")(function* (input: {
    readonly id: UiModId;
    readonly kind: Exclude<UiModChangeKind, "content">;
    readonly threadId?: ThreadId | undefined;
  }) {
    const { id, kind, threadId } = input;
    return yield* locked(
      id,
      Effect.gen(function* () {
        const mod = yield* find(id);
        if (mod.approved === null) {
          // Nobody ever saw it, so taking the proposal back needs no one's agreement.
          if (kind !== "delete") {
            return yield* uiModFailure(id, "The mod is still waiting to be approved.");
          }
          // Its file was edited after someone approved it, so what becomes of it is theirs to say.
          if (Object.hasOwn(yield* readApprovals(paths.uiModApprovalsPath), id)) {
            return yield* uiModFailure(
              id,
              "The mod's file changed after the user approved it. Ask them to delete it in Settings > Mods.",
            );
          }
          yield* erase(id);
          return { waits: false };
        }
        const settled = kind !== "delete" && mod.enabled === (kind === "on");
        const at = DateTime.formatIso(yield* DateTime.now);
        yield* write({
          ...mod,
          pending: settled
            ? null
            : {
                kind,
                version: null,
                revision: changeRevision(kind, mod.approved),
                at,
                ...(threadId ? { threadId } : {}),
              },
        });
        return { waits: !settled };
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
        const mods = input.id === undefined ? yield* read : [yield* find(input.id)];
        if (input.id !== undefined && input.enabled && mods[0]?.approved === null) {
          return yield* uiModFailure(input.id, "Review the mod before turning it on.");
        }
        yield* Effect.forEach(
          mods.filter((mod) => mod.approved !== null && mod.enabled !== input.enabled),
          (mod) => {
            // The user did what an agent was still asking for.
            const answered = mod.pending?.kind === (input.enabled ? "on" : "off");
            return write({
              ...mod,
              enabled: input.enabled,
              pending: answered ? null : mod.pending,
            });
          },
          { discard: true },
        );
        const skipped = mods.filter(({ unreadable }) => unreadable).map(({ id }) => id);
        if (skipped.length > 0) {
          return yield* uiModFailure(
            "all",
            `Not changed, as their files cannot be read: ${skipped.join(", ")}. Delete them, or fix the files.`,
          );
        }
      }),
    );
  });

  const remove = Effect.fn("uiMods.delete")((id: UiModId) => locked(id, erase(id)));

  return {
    propose,
    proposeChange,
    setEnabled,
    delete: remove,
    /** For `UiModApprovalWrites` alone. None of these can record an approval. */
    internals: { paths, locked, read, find, write, erase, checkCss },
  };
});

export type UiModStore = Effect.Success<ReturnType<typeof makeUiModStore>>;

export class UiModService extends Context.Service<
  UiModService,
  Pick<UiModStore, "propose" | "proposeChange" | "setEnabled" | "delete"> & {
    /** The mods as last read. It fails only when they never could be. */
    readonly list: Effect.Effect<ReadonlyArray<StoredUiMod>, UiModError>;
    /** Runs a change to the store, then tells clients about it. */
    readonly change: <A>(
      run: (store: UiModStore) => Effect.Effect<A, UiModError>,
    ) => Effect.Effect<A, UiModError>;
    /** Emits the current mods first, once they can be read, then every change. */
    readonly streamChanges: Stream.Stream<ReadonlyArray<StoredUiMod>>;
  }
>()("t3/uiMods/UiModService") {}

const REREAD_AFTER = Duration.seconds(10);

const make = Effect.gen(function* () {
  const paths: UiModPaths = yield* ServerConfig.ServerConfig;
  const { uiModsDir } = paths;
  const fs = yield* FileSystem.FileSystem;
  const store = yield* makeUiModStore(paths);
  const changes = yield* PubSub.sliding<{ seq: number; mods: ReadonlyArray<StoredUiMod> }>(1);
  const published = yield* Ref.make<{ seq: number; mods: ReadonlyArray<StoredUiMod> } | null>(null);
  /** What the last read missed, so it has to be tried again. */
  const missed = yield* Ref.make("");
  const setMissed = Effect.fnUntraced(function* (now: string) {
    if ((yield* Ref.getAndSet(missed, now)) !== now && now !== "") {
      yield* Effect.logWarning("some mods cannot be read, and stay as last read", { missed: now });
    }
  });
  const pathMissing = yield* Ref.make(false);
  // Changes and reads take turns, so clients never see a change half made.
  const turns = yield* Semaphore.make(1);

  const refresh = Effect.gen(function* () {
    const previous = yield* Ref.get(published);
    const read = yield* readUiMods(paths, Ref.set(pathMissing, true)).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.tapError(({ message }) => setMissed(message)),
      Effect.catch((error) => (previous === null ? Effect.fail(error) : Effect.succeed(null))),
    );
    if (read === null) return previous!;
    yield* setMissed(read.flatMap(({ id, unreadable }) => (unreadable ? [id] : [])).join(", "));
    const mods = read.map((mod) =>
      mod.unreadable ? (previous?.mods.find(({ id }) => id === mod.id) ?? mod) : mod,
    );
    if (previous !== null && Equal.equals(previous.mods, mods)) return previous;
    const next = { seq: (previous?.seq ?? 0) + 1, mods };
    yield* Ref.set(published, next);
    yield* PubSub.publish(changes, next);
    return next;
  });
  const refreshed = refresh.pipe(turns.withPermits(1));

  const change: UiModService["Service"]["change"] = (run) =>
    run(store).pipe(Effect.ensuring(Effect.ignore(refresh, { log: true })), turns.withPermits(1));

  yield* fs.makeDirectory(uiModsDir, { recursive: true }).pipe(Effect.ignoreCause({ log: true }));
  yield* Effect.ignore(refreshed);
  yield* Effect.sleep(REREAD_AFTER).pipe(
    Effect.andThen(Ref.get(missed)),
    Effect.flatMap((some) => (some !== "" ? Effect.ignoreCause(refreshed) : Effect.void)),
    Effect.forever,
    Effect.forkScoped,
  );
  yield* watchDirectoryPath(
    uiModsDir,
    fs.watch(uiModsDir).pipe(Stream.as(undefined), Stream.ignoreCause({ log: true })),
    Ref.getAndSet(pathMissing, false),
  ).pipe(
    // A save emits several events, and the first can come before the content is flushed.
    Stream.debounce(Duration.millis(100)),
    Stream.runForEach(() => refreshed.pipe(Effect.ignoreCause({ log: true }))),
    Effect.ignoreCause({ log: true }),
    Effect.forkScoped,
  );

  return UiModService.of({
    list: Effect.map(refreshed, ({ mods }) => mods),
    change,
    propose: Effect.fn("UiModService.propose")((input) => change((mods) => mods.propose(input))),
    proposeChange: Effect.fn("UiModService.proposeChange")((input) =>
      change((mods) => mods.proposeChange(input)),
    ),
    setEnabled: Effect.fn("UiModService.setEnabled")((input) =>
      change((mods) => mods.setEnabled(input)),
    ),
    delete: Effect.fn("UiModService.delete")((id) => change((mods) => mods.delete(id))),
    streamChanges: Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        const snapshot = yield* Effect.orElseSucceed(refreshed, () => null);
        return Stream.concat(
          snapshot === null ? Stream.empty : Stream.make(snapshot.mods),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter(({ seq }) => seq > (snapshot?.seq ?? 0)),
            Stream.map(({ mods }) => mods),
          ),
        );
      }),
    ),
  });
});

export const layer = Layer.effect(UiModService, make);
