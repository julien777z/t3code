import { useAtomValue } from "@effect/atom-react";
import { uiModThreadContext } from "@t3tools/client-runtime/ui-mods";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { UiModId, UiModPage, UiModRevision } from "@t3tools/contracts/uiMod";
import { readUiModInsertText, uiModHostMessage } from "@t3tools/shared/uiMods";
import { T, useGT } from "gt-react-native";
import * as Atom from "effect/reactivity/Atom";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { refreshAssetUrl, useAssetUrlState } from "../../state/assets";
import { environmentProjects } from "../../state/projects";
import { environmentThreadShells } from "../../state/threads";
import { useUiModCode } from "../../state/ui-mods";
import { appendComposerDraftText } from "../../state/use-composer-drafts";
import { HtmlRenderWebView } from "./HtmlRenderWebView";

const NO_THREAD_ATOM = Atom.make(null);

/**
 * A mod's page. The caller keys it by revision. A page cannot write in the message box itself:
 * what it offers waits behind a button of the app's.
 */
export function UiModPageView(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null;
  readonly composerDraftKey: string | null;
  readonly modId: UiModId;
  readonly revision: UiModRevision;
  readonly page: UiModPage;
  readonly hasCode: boolean;
  readonly title: string;
  readonly onInserted?: () => void;
}) {
  const gt = useGT();
  const resource = {
    _tag: "ui-mod-page" as const,
    modId: props.modId,
    revision: props.revision,
    page: props.page,
  };
  const asset = useAssetUrlState(props.environmentId, resource);
  // Signed URLs are re-minted periodically; following them would reload the page.
  const [uri, setUri] = useState<string | null>(null);
  if (uri === null && asset._tag === "Success") setUri(asset.url);
  const [failed, setFailed] = useState(false);
  const [offered, setOffered] = useState<string | null>(null);
  const { state, answers, handleMessage } = useUiModCode({
    environmentId: props.environmentId,
    modId: props.modId,
    threadId: props.threadRef?.threadId ?? null,
    hasCode: props.hasCode,
  });
  const thread = useAtomValue(
    props.threadRef === null
      ? NO_THREAD_ATOM
      : environmentThreadShells.threadShellAtom(props.threadRef),
  );
  const project = useAtomValue(environmentProjects.projectsAtom, (projects) =>
    thread === null
      ? null
      : (projects.find(
          ({ environmentId, id }) =>
            environmentId === thread.environmentId && id === thread.projectId,
        )?.title ?? null),
  );
  const { composerDraftKey } = props;

  if (uri === null || failed) {
    return failed || asset._tag === "Failure" ? (
      <Pressable
        accessibilityRole="button"
        className="flex-1 items-center justify-center"
        onPress={() =>
          void refreshAssetUrl(props.environmentId, resource)
            .catch(() => null)
            .then((next) => {
              if (next === null) return;
              setUri(next);
              setFailed(false);
            })
        }
      >
        <Text className="text-foreground-muted text-sm">
          <T>Page unavailable</T>
        </Text>
      </Pressable>
    ) : null;
  }
  return (
    <View className="flex-1">
      <HtmlRenderWebView
        uri={uri}
        title={props.title}
        nested
        onLoadError={() => setFailed(true)}
        hostMessage={uiModHostMessage({
          thread: thread && uiModThreadContext(thread, project),
          state,
          answers,
        })}
        onPageMessage={(message) => {
          const text = readUiModInsertText(message);
          if (text !== undefined) setOffered(text);
          else handleMessage(message);
        }}
      />
      {offered !== null && composerDraftKey !== null ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Insert text from ${{ title: props.title }}`}
          accessibilityHint={offered}
          className="absolute right-2 bottom-1 min-h-9 justify-center rounded-lg bg-card px-4"
          onPress={() => {
            appendComposerDraftText(composerDraftKey, offered);
            setOffered(null);
            props.onInserted?.();
          }}
        >
          <Text className="text-foreground">{gt({
            context: "verb, puts text a page offers in the message box",
          })`Insert`}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
