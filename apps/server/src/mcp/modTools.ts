import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as McpSchema from "effect/ai/McpSchema";

import * as ModHost from "../modHost/ModHost.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccess from "./McpToolAccess.ts";

export const MOD_TOOL_PREFIX = "mod_";
const TOOL_LIMIT_MS = 10 * 60_000;

/** The names agents see. Two mods may add tools of one name. */
const nameOf = ({ mod, name }: Pick<ModHost.ModTool, "mod" | "name">) =>
  `${MOD_TOOL_PREFIX}${mod.replaceAll("-", "_")}_${name}`.slice(0, 64);

export const modToolList = (host: ModHost.ModHost["Service"]) =>
  [...new Map(host.tools().map((tool) => [nameOf(tool), tool]))].map(([name, tool]) => ({
    name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    tool,
  }));

const text = (value: unknown, isError = false) =>
  new McpSchema.CallToolResult({
    content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
    ...(isError ? { isError } : {}),
  });

/** Runs a mod's tool for the agent or client that calls it. A tool that is gone is no such element. */
export const callModTool = Effect.fn("ModTools.call")(function* (
  host: ModHost.ModHost["Service"],
  name: string,
  input: Readonly<Record<string, unknown>>,
) {
  const found = modToolList(host).find((tool) => tool.name === name)?.tool;
  if (found === undefined) return yield* new Cause.NoSuchElementError(name);
  // It acts as its mod does, which is as the server's user.
  const refusal = yield* McpToolAccess.assertWritesEnvironment("use a mod's tool").pipe(
    Effect.as(undefined),
    Effect.catch(({ message }) => Effect.succeed(message)),
  );
  if (refusal !== undefined) return text(refusal, true);
  const { thread } = yield* McpInvocationContext.McpInvocationContext;
  const { answer } = yield* Effect.promise((signal) =>
    host.dispatch({
      event: "tool.run",
      e: { tool: found.name, input, thread: thread?.threadId },
      core: async () => ({ deny: `The mod does not answer its tool "${found.name}".` }),
      signal,
      only: found.mod,
      limitMs: TOOL_LIMIT_MS,
    }),
  );
  const value = answer.value as { readonly deny?: unknown } | null | undefined;
  const refused = answer.deny ?? value?.deny;
  return refused === undefined ? text(value ?? "Done.") : text(refused, true);
});
