import { type UiModError, UiModId } from "@t3tools/contracts/uiMod";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Argument from "effect/cli/Argument";
import * as CliError from "effect/cli/CliError";
import * as Command from "effect/cli/Command";

import { makeUiModStore, readUiMods } from "../uiMods.ts";
import { baseDirFlag } from "./config.ts";
import { resolveSettingsPaths } from "./theme.ts";

const modId = Argument.String("id").pipe(Argument.withSchema(UiModId));

// Without a cause, the message is the whole story: print it, not a stack.
const printRefusal = {
  UiModError: (error: UiModError) =>
    Effect.fail(
      error.cause === undefined
        ? new CliError.UserError({ cause: error, userMessage: error.message })
        : error,
    ),
};

// Works on the files, so it can undo a mod while no client is usable or no server runs.
const modPaths = (baseDir: Option.Option<string>) =>
  Effect.map(resolveSettingsPaths(baseDir), ({ uiModsDir, uiModApprovalsPath, uiModDataDir }) => ({
    uiModsDir,
    uiModApprovalsPath,
    uiModDataDir,
  }));

const listCommand = Command.make("list", { baseDir: baseDirFlag }).pipe(
  Command.withDescription("List the mods and whether each is on."),
  Command.withHandler(({ baseDir }) =>
    Effect.gen(function* () {
      const mods = yield* readUiMods(yield* modPaths(baseDir));
      yield* Console.log(
        mods.length === 0
          ? "No mods."
          : mods
              .map(({ id, enabled, approved, pending, unreadable }) =>
                [
                  enabled ? "on " : "off",
                  id,
                  (approved ?? pending?.version)?.name ?? "",
                  ...(pending === null ? [] : ["(waiting for approval)"]),
                  ...(unreadable ? ["(its file cannot be read)"] : []),
                ].join("  "),
              )
              .join("\n"),
      );
    }).pipe(Effect.catchTags(printRefusal)),
  ),
);

const switchCommand = (name: "enable" | "disable") =>
  Command.make(name, { baseDir: baseDirFlag, id: modId.pipe(Argument.optional) }).pipe(
    Command.withDescription(
      name === "enable" ? "Turn a mod on, or every mod." : "Turn a mod off, or every mod.",
    ),
    Command.withHandler(({ baseDir, id }) =>
      Effect.gen(function* () {
        const store = yield* makeUiModStore(yield* modPaths(baseDir));
        yield* store.setEnabled({
          id: Option.getOrUndefined(id),
          enabled: name === "enable",
        });
        yield* Console.log(
          `${Option.getOrElse(id, () => "All mods")}: ${name === "enable" ? "on" : "off"}.`,
        );
      }).pipe(Effect.catchTags(printRefusal)),
    ),
  );

const deleteCommand = Command.make("delete", { baseDir: baseDirFlag, id: modId }).pipe(
  Command.withDescription("Delete a mod."),
  Command.withHandler(({ baseDir, id }) =>
    Effect.gen(function* () {
      const store = yield* makeUiModStore(yield* modPaths(baseDir));
      yield* store.delete(id);
      yield* Console.log(`Deleted ${id}.`);
    }).pipe(Effect.catchTags(printRefusal)),
  ),
);

export const modsCommand = Command.make("mods").pipe(
  Command.withDescription("List, turn off or delete the mods agents added to T3 Code."),
  Command.withSubcommands([
    listCommand,
    switchCommand("enable"),
    switchCommand("disable"),
    deleteCommand,
  ]),
);
