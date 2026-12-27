import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { UiModId } from "@t3tools/contracts/uiMod";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as EnvironmentTheme from "../environmentTheme.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { uiModFailure } from "../uiMods.ts";
import * as ModHost from "./ModHost.ts";
import { makeSendLimit } from "./ModThreads.ts";

const MAX_PROMPT_CHARS = 100_000;
const AGENT_LIMIT_MS = 30 * 60_000;

const textArgument = (mod: UiModId, value: unknown, what: string) =>
  typeof value === "string" && value.trim() !== "" && value.length <= MAX_PROMPT_CHARS
    ? Effect.succeed(value)
    : Effect.fail(uiModFailure(mod, `Pass ${what} as text.`));
const optionsOf = (value: unknown) =>
  (typeof value === "object" && value !== null ? value : {}) as Readonly<Record<string, unknown>>;

const make = Effect.gen(function* () {
  const host = yield* ModHost.ModHost;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const launches = yield* ThreadLaunchService.ThreadLaunchService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const themes = yield* EnvironmentTheme.EnvironmentThemeService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const fileSystem = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  // Both spend the user's usage, and a mod can ask from every event.
  const mayAsk = makeSendLimit();
  const checkLimit = Effect.fnUntraced(function* (mod: UiModId, what: string) {
    if (!mayAsk(mod, what, yield* Clock.currentTimeMillis)) {
      return yield* uiModFailure(mod, `A mod may use ${what} 20 times in ten minutes.`);
    }
  });

  /** The model named, with the provider it is from, or the one given. */
  const modelOf = (
    options: Readonly<Record<string, unknown>>,
    otherwise: { readonly instanceId: ProviderInstanceId; readonly model: string },
  ) =>
    typeof options["model"] === "string"
      ? {
          instanceId:
            typeof options["provider"] === "string"
              ? ProviderInstanceId.make(options["provider"])
              : otherwise.instanceId,
          model: options["model"],
        }
      : otherwise;

  host.provide({
    "model.complete": Effect.fn("ModServices.model_complete")(function* (
      { id: mod }: ModHost.ModCaller,
      args: ReadonlyArray<unknown>,
    ) {
      const prompt = yield* textArgument(mod, args[0], "the prompt");
      yield* checkLimit(mod, "$.model.complete");
      const { textGenerationModelSelection } = yield* settings.getSettings;
      // Providers run in a working directory, and a completion must not read a checkout.
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-mod-completion-" });
      // The one generator every provider has that takes a whole prompt. Its answer is one field.
      const { transcription } = yield* textGeneration.generateTranscriptionPostProcessing({
        cwd,
        prompt: `${prompt}\n\nReturn your whole answer as the text of the \`transcription\` field.`,
        modelSelection: modelOf(optionsOf(args[1]), textGenerationModelSelection),
      });
      return transcription;
    }, Effect.scoped),

    "agent.call": Effect.fn("ModServices.agent_call")(function* (
      { id: mod, name }: ModHost.ModCaller,
      args: ReadonlyArray<unknown>,
      event: ModHost.ModEvent | undefined,
    ) {
      const text = yield* textArgument(mod, args[0], "the task");
      const options = optionsOf(args[1]);
      const from = typeof options["thread"] === "string" ? options["thread"] : event?.["thread"];
      const parent =
        typeof from === "string" ? yield* threads.getThreadShell(ThreadId.make(from)) : null;
      if (parent === null) return yield* uiModFailure(mod, "Name a thread: { thread: id }.");
      yield* checkLimit(mod, "$.agent.call");
      const id = yield* random.uuidV4();
      // In the thread's own checkout and modes, so it can do no more than that thread's agent.
      const { threadId } = yield* launches.launch({
        commandId: CommandId.make(`mod:${mod}:${id}`),
        projectId: parent.projectId,
        title: typeof options["title"] === "string" ? options["title"].slice(0, 100) : name,
        modelSelection: modelOf(options, parent.modelSelection),
        runtimeMode: parent.runtimeMode,
        interactionMode: parent.interactionMode,
        workspaceStrategy:
          parent.worktreePath === null
            ? { type: "root" }
            : { type: "existing_worktree", worktreePath: parent.worktreePath },
        initialMessage: {
          messageId: MessageId.make(`message:mod:${id}`),
          text,
          attachments: [],
          senderThreadId: parent.id,
        },
        createdBy: "agent",
        creationSource: "mcp",
        ...(parent.linkOrigin === undefined ? {} : { linkOrigin: parent.linkOrigin }),
      });
      const { run, resultRun, timedOut } = yield* threads.waitForThread({
        projectId: parent.projectId,
        threadId,
        timeoutMs: AGENT_LIMIT_MS,
        untilDelegatedWorkSettled: true,
      });
      const ended = resultRun ?? run;
      if (timedOut || ended === null) return { thread: threadId, status: "running", text: "" };
      const items = yield* projections.getTurnItemTail(threadId, {
        runIds: [ended.id],
        types: ["assistant_message"],
        limit: 1,
      });
      const reply = items.find((item) => item.type === "assistant_message");
      return {
        thread: threadId,
        status: ended.status,
        text: reply?.type === "assistant_message" ? reply.text : "",
      };
    }),

    "settings.read": () =>
      Effect.map(settings.getSettings, (current) =>
        ServerSettings.redactServerSettingsForClient(current, {
          secretReferences: true,
          httpUsageLimitSources: true,
        }),
      ),

    "theme.set": Effect.fn("ModServices.theme_set")(function* (
      { id: mod }: ModHost.ModCaller,
      args: ReadonlyArray<unknown>,
    ) {
      const { theme, appearance } = optionsOf(args[0]);
      const shown =
        appearance === "light" || appearance === "dark" || appearance === "system"
          ? appearance
          : undefined;
      if (typeof theme !== "string" && shown === undefined) {
        return yield* uiModFailure(
          mod,
          'Pass { theme: "<id>" }, { appearance: "light" | "dark" | "system" }, or both.',
        );
      }
      yield* themes.apply({
        ...(typeof theme === "string" ? { themeId: theme } : {}),
        appearance: shown,
      });
    }),
  });
});

/** What mods reach of T3 Code besides threads: models, agents, settings and the theme. */
export const layer = Layer.effectDiscard(make);
