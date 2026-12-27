import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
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
} from "@t3tools/client-runtime/state/runtime";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UiMod, UiModId, UiModReview, UiModRevision } from "@t3tools/contracts/uiMod";
import { T, useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { Image, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { cn } from "../../lib/cn";
import { useAssetUrlState } from "../../state/assets";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useUiMods } from "../../state/ui-mods";
import { useAtomCommand } from "../../state/use-atom-command";
import { UiModPageView } from "./UiModPageView";

/** Shows an agent's edit to a mod, and takes the user's answer to exactly that edit. */
export function UiModReviewSheet({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId; readonly modId: UiModId }>) {
  const gt = useGT();
  const navigation = useNavigation();
  const { environmentId, modId } = route.params;
  const mod = useUiMods(environmentId).find(({ id }) => id === modId);
  const name = (mod && newestUiModVersion(mod)?.name) ?? modId;
  return (
    <View className="flex-1 bg-screen">
      <SheetHeader title={gt`Review ${{ name }}`} onClose={() => navigation.goBack()} />
      {mod?.pending ? (
        <ReviewBody
          // An edit that replaces this one starts the review over.
          key={mod.pending.revision}
          environmentId={environmentId}
          mod={mod}
          pending={mod.pending}
          onDecided={() => navigation.goBack()}
        />
      ) : (
        <View className="flex-1 items-center justify-center p-4">
          <Text className="text-center text-foreground-muted">
            <T>This edit was already decided.</T>
          </Text>
        </View>
      )}
    </View>
  );
}

function ReviewBody(props: {
  readonly environmentId: EnvironmentId;
  readonly mod: UiMod;
  readonly pending: NonNullable<UiMod["pending"]>;
  readonly onDecided: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const { environmentId, mod, pending } = props;
  const { id } = mod;
  const canDecide = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const load = useAtomCommand(serverEnvironment.reviewUiMod, { reportFailure: false });
  const decide = useAtomCommand(serverEnvironment.decideUiMod, { reportFailure: false });
  const [review, setReview] = useState<UiModReview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads both versions once for the edit this body is keyed by
  useEffect(() => {
    let current = true;
    void load({ environmentId, input: { id } }).then((result) => {
      if (!current) return;
      if (result._tag !== "Failure") setReview(result.value);
      else if (!isAtomCommandInterrupted(result)) setProblem(atomCommandFailureMessage(result, m));
    });
    return () => {
      current = false;
    };
  }, [load, environmentId, id, m]);
  // The answer names what is on screen, so it can only be to that.
  const loaded = review?.pending?.revision === pending.revision;
  const answer = async (decision: "approve" | "decline") => {
    setBusy(true);
    const result = await decide({
      environmentId,
      input: { id, revision: pending.revision, decision },
    });
    setBusy(false);
    if (result._tag !== "Failure") props.onDecided();
    else if (!isAtomCommandInterrupted(result)) {
      Dialog.alert(gt`Could not update mods`, atomCommandFailureMessage(result, m));
    }
  };
  const { version } = pending;
  const summary =
    pending.kind === "delete"
      ? gt`An agent wants to delete this mod. It stays on until you approve.`
      : pending.kind === "off"
        ? gt`An agent wants to turn this mod off. It stays on until you approve.`
        : pending.kind === "on"
          ? gt`An agent wants to turn this mod on.`
          : mod.approved === null
            ? gt`An agent wants to add this to T3 Code. Nothing shows until you approve.`
            : mod.enabled
              ? gt`An agent wants to change this mod. The version you approved stays until you decide.`
              : gt`An agent wants to change this mod. Approving also turns it back on.`;
  return (
    <>
      <ScrollView className="flex-1" contentContainerStyle={{ padding: 16, gap: 16 }}>
        <Text className="text-foreground-muted">{summary}</Text>
        {version?.hasCode ? (
          <Text className="text-warning-foreground">
            <T>
              It runs code on the machine T3 Code runs on, with your access to files and the
              network. It can read your threads and send them messages. Read the code before you
              approve.
            </T>
          </Text>
        ) : null}
        {(["panel", "strip"] as const).map((page) =>
          version?.[page] ? (
            <View
              key={version[page].page}
              className="overflow-hidden rounded-xl border border-border"
              style={{ height: version.strip && page === "strip" ? version.strip.height : 280 }}
            >
              <UiModPageView
                environmentId={environmentId}
                threadRef={null}
                composerDraftKey={null}
                modId={id}
                revision={version.revision}
                page={page}
                hasCode={false}
                title={version.name}
              />
            </View>
          ) : null,
        )}
        {uiModReviewImages(mod).map(({ when, revision }) => (
          <View key={revision} className="gap-2">
            <Text className="font-t3-medium text-foreground">
              {when === "now"
                ? gt`Background now`
                : when === "after"
                  ? gt`Background after`
                  : gt`Background`}
            </Text>
            <ReviewImage environmentId={environmentId} modId={id} revision={revision} />
          </View>
        ))}
        {problem ? <Text className="text-danger-foreground">{problem}</Text> : null}
        {review && loaded
          ? uiModSources(review).map((source) => <SourceDiff key={source.name} source={source} />)
          : null}
      </ScrollView>
      <View
        className="flex-row justify-end gap-3 border-border border-t px-4 pt-3"
        style={{ paddingBottom: insets.bottom + 12 }}
      >
        <Button
          label={gt`Decline`}
          tone="secondary"
          disabled={!canDecide || busy}
          onPress={() => void answer("decline")}
        />
        <Button
          label={gt`Approve`}
          disabled={!canDecide || busy || !loaded}
          onPress={() => void answer("approve")}
        />
      </View>
    </>
  );
}

function ReviewImage(props: {
  readonly environmentId: EnvironmentId;
  readonly modId: UiModId;
  readonly revision: UiModRevision;
}) {
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  const asset = useAssetUrlState(props.environmentId, {
    _tag: "ui-mod-background",
    modId: props.modId,
    revision: props.revision,
  });
  if (failed || asset._tag === "Failure") {
    return (
      <Text className="text-danger-foreground">
        <T>The image could not be shown.</T>
      </Text>
    );
  }
  return (
    <View className="h-52 overflow-hidden rounded-xl border border-border">
      {asset._tag === "Success" ? (
        <Image
          source={{ uri: asset.url }}
          resizeMode="contain"
          className="flex-1"
          accessibilityLabel={gt`Background image`}
          accessibilityIgnoresInvertColors
          onError={() => setFailed(true)}
        />
      ) : null}
    </View>
  );
}

const DIFF_MARKS = { same: " ", removed: "−", added: "+", skipped: " " } as const;

function SourceDiff({ source }: { readonly source: UiModSource }) {
  return (
    <View className="gap-2">
      <Text className="font-t3-medium text-foreground">{source.name}</Text>
      <View className="rounded-xl bg-card p-3">
        {uiModDiffLines(source).map(({ index, kind, text }) => (
          <Text
            key={index}
            selectable
            className={cn(
              "font-mono text-xs",
              kind === "removed"
                ? "text-danger-foreground"
                : kind === "added"
                  ? "text-foreground"
                  : "text-foreground-muted",
            )}
          >
            {`${DIFF_MARKS[kind]} ${text}`}
          </Text>
        ))}
      </View>
    </View>
  );
}
