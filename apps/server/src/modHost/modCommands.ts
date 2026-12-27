import type { ServerProvider, ServerProviderSlashCommand } from "@t3tools/contracts/server";

import type { ModHost } from "./ModHost.ts";

/** Adds the mods' commands to what the message box offers, for every provider. */
export function withModCommands(
  providers: ReadonlyArray<ServerProvider>,
  commands: ReturnType<ModHost["Service"]["commands"]>,
): ReadonlyArray<ServerProvider> {
  if (commands.length === 0) return providers;
  const added = commands.map(({ name, description, hint }): ServerProviderSlashCommand => ({
    name,
    ...(description === undefined ? {} : { description }),
    ...(hint === undefined ? {} : { input: { hint } }),
  }));
  // T3 Code runs a mod's command before a provider sees it, so it takes the place of theirs.
  const names = new Set(added.map(({ name }) => name));
  const merge = (theirs: ReadonlyArray<ServerProviderSlashCommand>) => [
    ...theirs.filter(({ name }) => !names.has(name)),
    ...added,
  ];
  return providers.map((provider) => ({
    ...provider,
    slashCommands: merge(provider.slashCommands),
    ...(provider.workspaceSnapshots === undefined
      ? {}
      : {
          // A workspace's list replaces the provider's.
          workspaceSnapshots: provider.workspaceSnapshots.map((snapshot) => ({
            ...snapshot,
            slashCommands: merge(snapshot.slashCommands),
          })),
        }),
  }));
}
