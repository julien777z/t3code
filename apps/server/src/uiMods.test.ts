import type { UiModDraft } from "@t3tools/contracts/uiMod";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "./config.ts";
import { decideUiMod } from "./UiModApprovalWrites.ts";
import * as UiMods from "./uiMods.ts";

const CHECKLIST: UiModDraft = {
  name: "Planting checklist",
  css: "[data-chat-header] { color: green; }",
  panel: { title: "Planting", html: "<p>Sow the beans</p>" },
};
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

const withMods = <A, E>(
  body: (services: {
    readonly mods: UiMods.UiModService["Service"];
    readonly config: ServerConfig.ServerConfig["Service"];
    readonly fs: FileSystem.FileSystem;
  }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-ui-mods-" });
    return yield* Effect.gen(function* () {
      const mods = yield* UiMods.UiModService;
      const config = yield* ServerConfig.ServerConfig;
      return yield* body({ mods, config, fs });
    }).pipe(
      Effect.provide(
        UiMods.layer.pipe(Layer.provideMerge(ServerConfig.layerTest(baseDir, baseDir))),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const only = (mods: UiMods.UiModService["Service"]) =>
  Effect.map(mods.list, (list) => {
    assert.lengthOf(list, 1);
    return list[0]!;
  });

const approve = (mods: UiMods.UiModService["Service"], revision: string) =>
  decideUiMod(mods, { id: "checklist", revision, decision: "approve" });

describe("UiModService", () => {
  it.effect("shows an agent's edit only once a person approves it", () =>
    withMods(({ mods }) =>
      Effect.gen(function* () {
        const first = yield* mods.propose({ id: "checklist", draft: CHECKLIST });
        const proposed = yield* only(mods);
        assert.isNull(proposed.approved);
        assert.isFalse(proposed.enabled);
        yield* approve(mods, first.revision);
        assert.strictEqual((yield* only(mods)).approved?.name, "Planting checklist");

        const second = yield* mods.propose({
          id: "checklist",
          draft: { ...CHECKLIST, name: "Harvest checklist" },
        });
        const waiting = yield* only(mods);
        assert.isTrue(waiting.enabled);
        assert.strictEqual(waiting.approved?.name, "Planting checklist");

        // An approval is of what was on screen, so one for the replaced edit is refused.
        assert.include((yield* Effect.flip(approve(mods, first.revision))).message, "changed");
        yield* decideUiMod(mods, {
          id: "checklist",
          revision: second.revision,
          decision: "decline",
        });
        // The agent goes on from what was declined, so its next edit is refused.
        const refused = yield* mods
          .propose({
            id: "checklist",
            draft: { ...CHECKLIST, name: "Harvest checklist", css: "p { color: red; }" },
            replaces: second.revision,
          })
          .pipe(Effect.flip);
        assert.include(refused.message, "declined your last edit");
        const declined = yield* only(mods);
        assert.isNull(declined.pending);
        assert.strictEqual(declined.approved?.name, "Planting checklist");
      }),
    ),
  );

  it.effect("stops showing a mod whose file was changed after its approval", () =>
    withMods(({ mods, config, fs }) =>
      Effect.gen(function* () {
        const { revision } = yield* mods.propose({ id: "checklist", draft: CHECKLIST });
        yield* approve(mods, revision);
        const file = `${config.uiModsDir}/checklist.json`;
        yield* fs.writeFileString(
          file,
          (yield* fs.readFileString(file)).replace("Sow the beans", "Sow the weeds"),
        );
        const changed = yield* only(mods);
        assert.isFalse(changed.enabled);
        assert.isNull(changed.approved);
        assert.include(changed.pending?.version?.panel?.html, "weeds");
        assert.isNull(UiMods.readUiModVersion(config, "checklist", revision));

        // An agent cannot make the changed mod go away. Declining it does.
        const refused = yield* Effect.flip(mods.proposeChange({ id: "checklist", kind: "delete" }));
        assert.include(refused.message, "changed after the user approved it");
        yield* decideUiMod(mods, {
          id: "checklist",
          revision: changed.pending!.revision,
          decision: "decline",
        });
        assert.deepEqual(yield* mods.list, []);
      }),
    ),
  );

  it.effect("keeps a mod on until its delete is approved, then forgets the approval", () =>
    withMods(({ mods }) =>
      Effect.gen(function* () {
        const { revision } = yield* mods.propose({ id: "checklist", draft: CHECKLIST });
        yield* approve(mods, revision);
        yield* mods.proposeChange({ id: "checklist", kind: "off" });
        yield* mods.setEnabled({ id: "checklist", enabled: false });
        assert.isNull((yield* only(mods)).pending);
        yield* mods.setEnabled({ id: "checklist", enabled: true });

        yield* mods.proposeChange({ id: "checklist", kind: "delete" });
        const waiting = yield* only(mods);
        assert.isTrue(waiting.enabled);
        yield* approve(mods, waiting.pending!.revision);
        assert.deepEqual(yield* mods.list, []);

        yield* mods.propose({ id: "checklist", draft: CHECKLIST });
        assert.isNull((yield* only(mods)).approved);
      }),
    ),
  );

  it.effect("changes nothing about a mod, or what is approved, while a file cannot be read", () =>
    withMods(({ mods, config, fs }) =>
      Effect.gen(function* () {
        const { revision } = yield* mods.propose({ id: "checklist", draft: CHECKLIST });
        yield* approve(mods, revision);
        const other = yield* mods.propose({ id: "harvest", draft: CHECKLIST });

        const { uiModApprovalsPath } = config;
        yield* fs.chmod(uiModApprovalsPath, 0o000);
        const approval = decideUiMod(mods, {
          id: "harvest",
          revision: other.revision,
          decision: "approve",
        });
        assert.include((yield* Effect.flip(approval)).message, "cannot be read");
        yield* fs.chmod(uiModApprovalsPath, 0o600);
        yield* approval;
        assert.isTrue((yield* mods.list).every(({ enabled }) => enabled));

        const file = `${config.uiModsDir}/checklist.json`;
        yield* fs.writeFileString(file, "{");
        const edit = mods.propose({ id: "checklist", draft: { ...CHECKLIST, name: "Beds" } });
        assert.include((yield* Effect.flip(edit)).message, "cannot be read");
        assert.strictEqual(yield* fs.readFileString(file), "{");
        yield* mods.delete("checklist");
        assert.deepEqual(
          (yield* mods.list).map(({ id }) => id),
          ["harvest"],
        );
      }),
    ),
  );

  it.effect("names a background by its bytes, and drops images nothing uses", () =>
    withMods(({ mods, config, fs }) =>
      Effect.gen(function* () {
        const path = yield* Effect.provide(Path.Path, NodeServices.layer);
        const imagePath = path.join(config.stateDir, "beans.png");
        yield* fs.writeFile(imagePath, PNG);
        yield* mods.propose({
          id: "checklist",
          draft: { name: "Beans", background: { area: "app", fit: "cover", dim: 0.5 } },
          imagePath,
        });
        const image = (yield* only(mods)).pending!.version!.background!.image;
        assert.isTrue(UiMods.isUiModImageIntact(image, PNG));
        assert.isFalse(UiMods.isUiModImageIntact(image, Uint8Array.from([...PNG, 5])));
        yield* mods.propose({ id: "checklist", draft: CHECKLIST });
        assert.deepEqual(yield* fs.readDirectory(path.join(config.uiModsDir, "images")), []);
      }),
    ),
  );
});
