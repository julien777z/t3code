---
name: update-t3-code
description: Bring the newest upstream T3 Code into this fork, prove that the fork's mods still work, and finish the pull request.
disable-model-invocation: true
---

# Update T3 Code

This fork adds mods to T3 Code ([user docs](../../../docs/user/mods.md),
[how approval and mod code work](../../../docs/internals/04_environment-auth.md#mods-need-a-persons-approval)).
An update merges upstream into it through a pull request. Never rebase or force-push `main`.

## Merge

1. Run [`scripts/start-merge.sh`](scripts/start-merge.sh) in a clean checkout. It makes the branch,
   lists the files both sides changed, merges, and updates `upstream-commit`.
2. Resolve with `merge-conflict`, reading all of upstream's commits, not only the conflicts. Measured
   values, such as `agentContextBudget.json`, are measured again, never picked from a side.
3. Look for new upstream code that goes around the mods. It merges cleanly and breaks them silently:
   - a new way a user's words or attachments reach a provider, which must go through
     `messageAsSent` or `itemsAsSent` in `apps/server/src/modHost/modOutcome.ts`;
   - a change to turn start or steering, or to how Claude, Codex, Copilot or Pi asks before a tool
     (`claudeToolHooks.ts`, `codexModHook.ts`, `modToolHooks.ts` and Pi's `mcpExtensionSource.ts`).
     A newer Codex, Copilot or Pi can change its hooks without a change here;
   - a new way T3 Code gives an agent instructions, which must go through `composeInstructions`;
   - a new kind of row, or a new message box, that does not draw through `UiModDrawn` or mount
     `UiModTyping` and `UiModStrips`;
   - renamed `data-` attributes that mod styles use (`THEME_CSS_HOOKS`);
   - a changed screen on one client, where mods show on web and both phone apps.

## Prove it

1. Install with the pinned Node and pnpm. Run `vp run check:changed upstream/main`, the tests under
   `apps/server/src/modHost`, `uiMods.test.ts`, `uiAudit`, `ws.test.ts`, `runtimeLayer.test.ts`,
   `ContextHandoff` and `ClaudeAdapter.test.ts`, and the i18n and knip checks. Fix every
   failure on this branch, one upstream brought too, or merge an earlier upstream commit that
   passes, by its hash: `start-merge.sh <commit>` on a new branch, whose pull request
   replaces one already open from the first: close that one. If neither works, hold the pull
   request and ask.
2. Start the merged build with its own data folder and ports (`vp run dev --home-dir <new folder>`),
   never against `~/.t3/userdata`. In a thread on Haiku, ask for a mod with a panel, a strip, a
   background and code that rewrites one Bash command and refuses another. Check that:
   - nothing shows before you approve it in Review;
   - the panel's button reaches its code, and the background and strip show;
   - the rewritten command runs, the refused one does not, and the thread says so;
   - a drawn message, a suggestion while typing and a command the mod adds work;
   - `t3_ui_audit` reports nothing the mod caused.
3. When upstream or the resolution touched `apps/mobile`, `apps/mobile-nitro`, or the
   `client-runtime`, `contracts` or `shared` packages they use, run the phone apps on an Android
   emulator (`test-t3-mobile`). Open the thread list, a thread and Review. Type checks do not
   catch a screen registered twice, which stops the app from starting.
4. Commit the merge once this passes, conflicts or not: the script leaves it uncommitted.

Stop the servers and delete the data folder after.

## Finish

Push, open the pull request against this fork's `main`, naming the upstream range and what each
check showed, then run `finish-pr` on it. The user has authorized that merge for this skill's pull
request, and only for it. Hold it and ask when upstream removed or replaced something mods depend on
and the choice changes what a user can do.
