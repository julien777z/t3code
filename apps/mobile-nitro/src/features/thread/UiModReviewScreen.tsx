import {
  newestUiModVersion,
  uiModDiffLines,
  uiModReviewImages,
  type UiModSource,
  uiModSources,
} from "@t3tools/client-runtime/ui-mods";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UiMod, UiModId, UiModReview, UiModRevision } from "@t3tools/contracts/uiMod";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { Image, Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { useAssetUrlState } from "../../state/assets.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { useUiMods } from "../../state/uiMods.ts";
import { Button } from "../../ui/Button.tsx";
import { imageLoaderFor } from "../../ui/RemoteImage.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";
import { UiModPageView } from "./UiMods.tsx";

function summaryOf(mod: UiMod) {
  switch (mod.pending?.kind) {
    case "delete":
      return msg("An agent wants to delete this mod. It stays on until you approve.");
    case "off":
      return msg("An agent wants to turn this mod off. It stays on until you approve.");
    case "on":
      return msg("An agent wants to turn this mod on.");
    default:
      return mod.approved === null
        ? msg("An agent wants to add this to T3 Code. Nothing shows until you approve.")
        : mod.enabled
          ? msg(
              "An agent wants to change this mod. The version you approved stays until you decide.",
            )
          : msg("An agent wants to change this mod. Approving also turns it back on.");
  }
}

/** Shows an agent's edit to a mod, and takes the user's answer to exactly that edit. */
export function UiModReviewScreen() {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation();
  const { environmentId, modId } = useRoute().params as DetailRoutes["UiModReview"];
  const mod = useUiMods(environmentId).find(({ id }) => id === modId);
  if (!mod?.pending) {
    return (
      <View
        layout={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 16 }}
        style={{ background: theme.screen }}
      >
        <Text fontSize={15} color={theme.muted}>
          {m(msg("This edit was already decided."))}
        </Text>
      </View>
    );
  }
  return (
    <ReviewBody
      // An edit that replaces this one starts the review over.
      key={mod.pending.revision}
      environmentId={environmentId}
      mod={mod}
      pending={mod.pending}
      onDecided={() => navigation.goBack()}
    />
  );
}

function ReviewBody(props: {
  readonly environmentId: EnvironmentId;
  readonly mod: UiMod;
  readonly pending: NonNullable<UiMod["pending"]>;
  readonly onDecided: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { environmentId, mod, pending } = props;
  const { id } = mod;
  const canDecide = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const [review, setReview] = useState<UiModReview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    void runAtomCommand(appAtomRegistry, serverEnvironment.reviewUiMod, {
      environmentId,
      input: { id },
    }).then((result) => {
      if (!current) return;
      if (result._tag !== "Failure") setReview(result.value);
      else if (!isAtomCommandInterrupted(result)) {
        setProblem(atomCommandFailureMessage(result, mNow));
      }
    });
    return () => {
      current = false;
    };
  }, [environmentId, id]);
  // The answer names what is on screen, so it can only be to that.
  const loaded = review?.pending?.revision === pending.revision;
  const answer = async (decision: "approve" | "decline") => {
    setBusy(true);
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.decideUiMod, {
      environmentId,
      input: { id, revision: pending.revision, decision },
    });
    setBusy(false);
    if (result._tag !== "Failure") props.onDecided();
    else if (!isAtomCommandInterrupted(result)) {
      void showAlert(mNow(msg("Could not update mods")), atomCommandFailureMessage(result, mNow));
    }
  };
  const { version } = pending;
  return (
    <ScrollPage>
      <View layout={{ padding: 16, gap: 16 }}>
        <Text fontSize={20} color={theme.foreground}>
          {newestUiModVersion(mod)?.name ?? id}
        </Text>
        <Text fontSize={15} color={theme.muted}>
          {m(summaryOf(mod))}
        </Text>
        {version?.hasCode ? (
          <Text fontSize={15} color={theme.foreground}>
            {m(
              msg(
                "It runs code on the machine T3 Code runs on, with your access to files and the network. It can read your threads and send them messages. Read the code before you approve.",
              ),
            )}
          </Text>
        ) : null}
        {(["panel", "strip"] as const).map((page) =>
          version?.[page] ? (
            <View
              key={version[page].page}
              layout={{
                height: version.strip && page === "strip" ? version.strip.height : 280,
                borderWidth: 1,
              }}
              style={{ borderColor: theme.border, cornerRadius: 12 }}
            >
              <UiModPageView
                environmentId={environmentId}
                threadRef={null}
                modId={id}
                revision={version.revision}
                page={page}
                hasCode={false}
              />
            </View>
          ) : null,
        )}
        {uiModReviewImages(mod).map(({ when, revision }) => (
          <View key={revision} layout={{ gap: 8 }}>
            <Text fontSize={15} color={theme.foreground}>
              {m(
                when === "now"
                  ? msg("Background now")
                  : when === "after"
                    ? msg("Background after")
                    : msg("Background"),
              )}
            </Text>
            <ReviewImage environmentId={environmentId} modId={id} revision={revision} />
          </View>
        ))}
        {problem === null ? null : (
          <Text fontSize={15} color={theme.danger}>
            {problem}
          </Text>
        )}
        {review && loaded
          ? uiModSources(review).map((source) => <SourceDiff key={source.name} source={source} />)
          : null}
        <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 12 }}>
          <Button
            label={m(msg("Decline"))}
            tone="secondary"
            disabled={!canDecide || busy}
            onPress={() => void answer("decline")}
          />
          <Button
            label={m(msg("Approve"))}
            disabled={!canDecide || busy || !loaded}
            onPress={() => void answer("approve")}
          />
        </View>
      </View>
    </ScrollPage>
  );
}

function ReviewImage(props: {
  readonly environmentId: EnvironmentId;
  readonly modId: UiModId;
  readonly revision: UiModRevision;
}) {
  const m = useMessages();
  const theme = useTheme();
  const asset = useAssetUrlState(props.environmentId, {
    _tag: "ui-mod-background",
    modId: props.modId,
    revision: props.revision,
  });
  if (asset._tag === "Failure") {
    return (
      <Text fontSize={15} color={theme.danger}>
        {m(msg("The image could not be shown."))}
      </Text>
    );
  }
  return (
    <View
      layout={{ height: 208, borderWidth: 1 }}
      style={{ borderColor: theme.border, cornerRadius: 12 }}
    >
      {asset._tag === "Success" ? (
        <Image image={imageLoaderFor(asset.url)} resizeMode="contain" layout={{ flex: 1 }} />
      ) : null}
    </View>
  );
}

const DIFF_MARKS = { same: " ", removed: "−", added: "+", skipped: " " } as const;

function SourceDiff({ source }: { readonly source: UiModSource }) {
  const theme = useTheme();
  const colors = {
    same: theme.muted,
    skipped: theme.muted,
    removed: theme.danger,
    added: theme.online,
  };
  return (
    <View layout={{ gap: 8 }}>
      <Text fontSize={15} color={theme.foreground}>
        {source.name}
      </Text>
      <View layout={{ padding: 12 }} style={{ background: theme.card, cornerRadius: 12 }}>
        {uiModDiffLines(source).map(({ index, kind, text }) => (
          <Text key={index} fontSize={12} color={colors[kind]}>
            {`${DIFF_MARKS[kind]} ${text}`}
          </Text>
        ))}
      </View>
    </View>
  );
}
