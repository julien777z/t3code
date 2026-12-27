// oxlint-disable effecttsgo/node-builtin-import -- Playwright callbacks run outside the Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type { UiModId } from "@t3tools/contracts/uiMod";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { Page } from "playwright-core";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";
import { ServerBrowserContexts } from "../preview/ServerBrowserContexts.ts";
import { rawAsset } from "../rawAsset.ts";
import { resolveLocalOrigin } from "../startupAccess.ts";
import * as UiMods from "../uiMods.ts";
import { type PageReading, uiAuditFindings } from "./uiAudit.logic.ts";

const READ_PAGE = rawAsset("uiAudit/readPage.raw.js");
const READ_CONTRAST = rawAsset("uiAudit/readContrast.raw.js");
const READY_TIMEOUT_MS = 45_000;
const AUDIT_TIMEOUT = "100 seconds";
// Rows, images and panel animations land after the shell does.
const SETTLE_MS = 2_500;
const MAX_CONSOLE_MESSAGES = 10;

export type UiAuditView = "thread" | "home" | "settings";

export interface UiAuditInput {
  readonly view: UiAuditView;
  readonly threadId?: ThreadId | undefined;
  /** Mods to show in their newest edit beside those on. Without it, the app as it is now. */
  readonly mods?: ReadonlyArray<UiModId> | undefined;
  readonly panel?: UiModId | undefined;
  readonly appearance: "light" | "dark";
  readonly width: number;
  readonly height: number;
}

export interface UiAuditResult {
  readonly png: string;
  readonly findings: ReadonlyArray<string>;
  readonly consoleMessages: ReadonlyArray<string>;
  /** The revision of each tested mod in the picture. */
  readonly revisions: Readonly<Record<string, string>>;
}

export class UiAuditError extends Schema.TaggedError<UiAuditError>()("UiAuditError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export class UiAudit extends Context.Service<
  UiAudit,
  { readonly run: (input: UiAuditInput) => Effect.Effect<UiAuditResult, UiAuditError> }
>()("t3/uiAudit/UiAudit") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const sessions = yield* SessionStore.SessionStore;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const browser = yield* PreviewBrowser.PreviewBrowser;
  const uiMods = yield* UiMods.UiModService;
  const platform = yield* HostProcess.Platform;
  const running = yield* Semaphore.make(1);
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());

  // Its own browser: no preview tool lists it, and its signed-in page closes with each audit.
  const contexts = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new ServerBrowserContexts({
          profilesDir: NodePath.join(config.stateDir, "server-browser", "audit"),
          idleBrowserMs: 30_000,
          executable: () => runPromise(browser.executable),
          chrome: { version: PreviewBrowser.VERSION, platform },
        }),
    ),
    (owned) => Effect.promise(() => owned.close()),
  );

  const step = <A>(message: string, run: () => Promise<A>) =>
    Effect.tryPromise({ try: run, catch: (cause) => new UiAuditError({ message, cause }) });

  const readPage = Effect.fnUntraced(function* (page: Page, url: string, css: string) {
    yield* step("T3 Code's page could not be opened.", () =>
      page.goto(url, { waitUntil: "commit", timeout: READY_TIMEOUT_MS }),
    );
    // Attached, not visible: a mod may be what hides it, and the audit has to say so.
    yield* step("T3 Code did not finish loading in the audit's browser.", () =>
      page
        .locator('[data-slot="sidebar-inner"]')
        .first()
        .waitFor({ state: "attached", timeout: READY_TIMEOUT_MS }),
    );
    yield* Effect.sleep(Duration.millis(SETTLE_MS));
    return yield* step("The page could not be read.", async () => {
      const reading = (await page.evaluate(
        `${READ_PAGE}\nt3AuditPage(${JSON.stringify(css)})`,
      )) as Omit<PageReading, "contrast">;
      const png = await page.screenshot({ scale: "css" });
      await page.addStyleTag({
        content: "*,*::before,*::after{color:transparent!important;transition:none!important}",
      });
      const background = await page.screenshot({ scale: "css" });
      const blank = await page.context().newPage();
      const contrast = (await blank
        .evaluate(
          `${READ_CONTRAST}\nt3AuditContrast(${JSON.stringify({
            png: background.toString("base64"),
            texts: reading.texts,
          })})`,
        )
        .finally(() => blank.close())) as PageReading["contrast"];
      return { png: png.toString("base64"), reading: { ...reading, contrast } };
    });
  });

  const run = Effect.fn("UiAudit.run")(
    function* (input: UiAuditInput) {
      const mods = yield* uiMods.list.pipe(
        Effect.mapError(({ message }) => new UiAuditError({ message })),
      );
      const tested = input.mods ?? [];
      const unknown = [...tested, ...(input.panel ? [input.panel] : [])].find(
        (id) => !mods.some((mod) => mod.id === id),
      );
      if (unknown !== undefined) {
        return yield* new UiAuditError({ message: `There is no mod named "${unknown}".` });
      }
      const environmentId = yield* environment.getEnvironmentId;
      const path =
        input.view === "settings"
          ? "/settings/appearance"
          : input.view === "home" || input.threadId === undefined
            ? "/"
            : `/${encodeURIComponent(environmentId)}/${encodeURIComponent(input.threadId)}`;
      const origin = config.devUrl?.origin ?? resolveLocalOrigin(config.host, config.port);
      // The newest edit of each tested mod, named by its exact revision.
      const newest = new Map(
        [...new Set([...tested, ...(input.panel ? [input.panel] : [])])].flatMap((id) => {
          const mod = mods.find((candidate) => candidate.id === id);
          const version = mod?.pending?.version ?? mod?.approved;
          return version ? [[id, { version, revision: UiMods.versionRevision(version) }]] : [];
        }),
      );
      const on = mods.flatMap((mod) => (mod.enabled ? [mod.id] : []));
      const named = (id: string) => {
        const edit = newest.get(id);
        return edit === undefined ? id : `${id}@${edit.revision}`;
      };
      const addressWith = (ids: ReadonlyArray<string>, panel?: string) => {
        const url = new URL(path, origin);
        url.searchParams.set("ui-mods", ids.join(",") || "off");
        if (panel !== undefined) url.searchParams.set("ui-mod-panel", panel);
        return url.href;
      };

      // Reading only: it cannot send, mark a thread read or change a setting. It never leaves
      // this browser, and it ends with the audit.
      const session = yield* Effect.acquireRelease(
        auth.issueSession({
          ttl: Duration.minutes(5),
          scopes: [AuthOrchestrationReadScope],
          label: "UI audit",
        }),
        ({ sessionId }) => auth.revokeSession(sessionId).pipe(Effect.ignore({ log: true })),
      ).pipe(
        Effect.mapError(
          (cause) => new UiAuditError({ message: "The audit could not sign in.", cause }),
        ),
      );
      const context = yield* Effect.acquireRelease(
        step("The audit's browser could not start.", () =>
          contexts.contextFor(INCOGNITO_BROWSER_PROFILE_ID, NodeCrypto.randomUUID()),
        ),
        (owned) => Effect.promise(() => owned.close().catch(() => undefined)),
      );
      const completedAt = DateTime.formatIso(yield* DateTime.now);
      const consoleMessages: Array<string> = [];
      const openPage = step("The audit's page could not be prepared.", async () => {
        const page = await context.newPage();
        await page.setViewportSize({ width: input.width, height: input.height });
        await page.emulateMedia({ colorScheme: input.appearance, reducedMotion: "reduce" });
        return page;
      });
      yield* step("The audit's browser could not be prepared.", async () => {
        await context.addCookies([
          {
            name: sessions.cookieName,
            value: session.token,
            url: origin,
            httpOnly: true,
            sameSite: "Lax",
          },
        ]);
        // A new browser would be offered the first-run setup, and told that a read-only sign-in
        // lacks permissions.
        const stored = {
          "t3code:client-settings:v1": { onboardingCompletedAt: completedAt },
          [`t3code:permission-update:v1:${environmentId}`]: true,
        };
        await context.addInitScript(
          `try{for(const [key,value] of Object.entries(${JSON.stringify(stored)}))if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify(value))}catch{}`,
        );
      });

      let baseline: PageReading | undefined;
      if (tested.length > 0) {
        const page = yield* openPage;
        const others = on.filter((id) => !tested.includes(id));
        baseline = (yield* readPage(page, addressWith(others), "")).reading;
        yield* step("The audit's page could not be closed.", () => page.close());
      }
      const page = yield* openPage;
      page.on("pageerror", (error) => consoleMessages.push(error.message.slice(0, 300)));
      page.on("console", (message) => {
        // What the read-only sign-in is refused says nothing about the interface.
        if (message.type() === "error" && !message.text().includes("status of 403")) {
          consoleMessages.push(message.text().slice(0, 300));
        }
      });
      const shown = [...new Set([...on, ...tested, ...(input.panel ? [input.panel] : [])])];
      const css = (
        tested.length > 0
          ? tested.map((id) => newest.get(id)?.version.css)
          : mods.flatMap((mod) => (mod.enabled ? [mod.approved?.css] : []))
      )
        .filter((text) => text !== undefined)
        .join("\n");
      const { png, reading } = yield* readPage(
        page,
        addressWith(shown.map(named), input.panel),
        css,
      );
      return {
        png,
        findings: uiAuditFindings(reading, baseline),
        consoleMessages: [...new Set(consoleMessages)].slice(0, MAX_CONSOLE_MESSAGES),
        revisions: Object.fromEntries([...newest].map(([id, { revision }]) => [id, revision])),
      };
    },
    Effect.scoped,
    running.withPermits(1),
    Effect.timeoutOrElse({
      duration: AUDIT_TIMEOUT,
      orElse: () =>
        Effect.fail(new UiAuditError({ message: `The audit took longer than ${AUDIT_TIMEOUT}.` })),
    }),
  );

  return UiAudit.of({ run });
});

export const layer = Layer.effect(UiAudit, make);
