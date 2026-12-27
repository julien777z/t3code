import { useAtomValue } from "@effect/atom-react";
import {
  newestUiModVersion,
  pendingUiMods,
  uiModThreadContext,
} from "@t3tools/client-runtime/ui-mods";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { UiModId, UiModPage, UiModRevision } from "@t3tools/contracts/uiMod";
import { readUiModInsertText, uiModHostMessage } from "@t3tools/shared/uiMods";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentThreadShells, projectAtomOrNone } from "../../state/threads.ts";
import { useShownUiMods, useUiModCode, useUiMods } from "../../state/uiMods.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { appendComposerText } from "./Composer.tsx";
import { HtmlRenderFrame, PageUnavailable, useHtmlRenderPage } from "./HtmlRender.tsx";
import { UiModDrawn } from "./UiModDrawn.tsx";
import { UiModSignals } from "./UiModSignals.tsx";
import { UiModTyping } from "./UiModTyping.tsx";

const NO_THREAD_ATOM = Atom.make(null);

/**
 * A mod's page. The caller keys it by revision. A page cannot write in the message box itself:
 * what it offers waits behind a button of the app's.
 */
export function UiModPageView(props: {
  readonly environmentId: EnvironmentId;
  /** Null in a review, where a page learns nothing and may not act. */
  readonly threadRef: ScopedThreadRef | null;
  readonly modId: UiModId;
  readonly revision: UiModRevision;
  readonly page: UiModPage;
  readonly hasCode: boolean;
  readonly onInserted?: () => void;
}) {
  const m = useMessages();
  const colors = useTheme();
  const { environmentId, threadRef } = props;
  const page = useHtmlRenderPage(environmentId, {
    _tag: "ui-mod-page",
    modId: props.modId,
    revision: props.revision,
    page: props.page,
  });
  const [offered, setOffered] = useState<string | null>(null);
  const { state, answers, handleMessage } = useUiModCode({
    environmentId: props.environmentId,
    modId: props.modId,
    threadId: props.threadRef?.threadId ?? null,
    hasCode: props.hasCode,
  });
  const thread = useAtomValue(
    threadRef === null ? NO_THREAD_ATOM : environmentThreadShells.threadShellAtom(threadRef),
  );
  const project = useAtomValue(projectAtomOrNone(environmentId, thread?.projectId));
  if (page.uri === null) {
    return page.failed ? <PageUnavailable onReload={page.reload} /> : null;
  }
  return (
    <View layout={{ flex: 1 }}>
      <HtmlRenderFrame
        key={page.key}
        uri={page.uri}
        nested
        onLoad={page.handleLoad}
        onLoadError={page.handleLoadError}
        hostMessage={uiModHostMessage({
          thread: thread && uiModThreadContext(thread, project?.title ?? null),
          state,
          answers,
        })}
        onPageMessage={(message) => {
          const text = readUiModInsertText(message);
          if (text !== undefined) setOffered(text);
          else handleMessage(message);
        }}
      />
      {offered === null || threadRef === null ? null : (
        <Pressable
          layout={{
            position: "absolute",
            right: 8,
            bottom: 4,
            minHeight: 36,
            paddingLeft: 16,
            paddingRight: 16,
            justifyContent: "center",
          }}
          style={{ background: colors.card, cornerRadius: 10 }}
          onPress={() => {
            appendComposerText(threadRef, offered);
            setOffered(null);
            props.onInserted?.();
          }}
        >
          <Text color={colors.foreground}>
            {m(
              msg({
                context: "verb, puts text a page offers in the message box",
              })`Insert`,
            )}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

/** What mods add to the thread's header, which has no room of its own for it. */
function UiModHeader({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const thread = useAtomValue(environmentThreadShells.threadShellAtom(threadRef));
  return (
    <UiModDrawn
      threadRef={threadRef}
      row={thread && { place: "header", title: thread.title, branch: thread.branch }}
    >
      {null}
    </UiModDrawn>
  );
}

/** Above the message box: edits waiting for the user, then the strips of the mods that are on. */
export function UiModStrips(props: { readonly threadRef: ScopedThreadRef }) {
  const m = useMessages();
  const colors = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { environmentId, threadId } = props.threadRef;
  const pending = pendingUiMods(useUiMods(environmentId), threadId);
  return (
    <>
      <UiModSignals threadRef={props.threadRef} />
      <UiModHeader threadRef={props.threadRef} />
      {pending.map((mod) => (
        <Pressable
          key={mod.id}
          layout={{ padding: 12, marginBottom: 8, gap: 2 }}
          style={{ background: colors.card, cornerRadius: 12 }}
          onPress={() => navigation.push("UiModReview", { environmentId, modId: mod.id })}
        >
          <Text fontSize={15} color={colors.foreground}>
            {m(
              msg`${{ name: newestUiModVersion(mod)?.name ?? mod.id }} is waiting for your approval`,
            )}
          </Text>
          <Text fontSize={13} color={colors.muted}>
            {m(msg("Tap to review"))}
          </Text>
        </Pressable>
      ))}
      {useShownUiMods(environmentId).map(({ id, revision, strip, hasCode }) =>
        strip ? (
          <View
            key={`${id}:${strip.page}`}
            layout={{ height: strip.height, marginBottom: 8, overflow: "hidden" }}
            style={{ background: colors.card, cornerRadius: 12 }}
          >
            <UiModPageView
              environmentId={environmentId}
              threadRef={props.threadRef}
              modId={id}
              revision={revision}
              page="strip"
              hasCode={hasCode}
            />
          </View>
        ) : null,
      )}
      <UiModTyping threadRef={props.threadRef} />
    </>
  );
}

/** A mod's panel, opened from the thread's menu. */
export function ThreadUiModScreen() {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const params = useRoute().params as DetailRoutes["ThreadUiMod"];
  const [threadRef] = useState<ScopedThreadRef>(() => ({
    environmentId: params.environmentId,
    threadId: params.threadId,
  }));
  const mod = useShownUiMods(params.environmentId).find(({ id }) => id === params.modId);
  const panel = mod?.panel;
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      {panel ? (
        <UiModPageView
          key={panel.page}
          environmentId={params.environmentId}
          revision={mod.revision}
          threadRef={threadRef}
          modId={params.modId}
          page="panel"
          hasCode={mod.hasCode}
          onInserted={() => navigation.goBack()}
        />
      ) : (
        <View layout={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 16 }}>
          <Text fontSize={15} color={theme.muted}>
            {m(msg("This mod is off or was deleted."))}
          </Text>
        </View>
      )}
    </View>
  );
}
