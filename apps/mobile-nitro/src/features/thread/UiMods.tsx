import { useAtomValue } from "@effect/atom-react";
import { uiModThreadContext } from "@t3tools/client-runtime/ui-mods";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { UiModId, UiModPage } from "@t3tools/contracts/uiMod";
import { readUiModInsertText, uiModThreadContextMessage } from "@t3tools/shared/uiMods";
import { msg } from "gt-i18n";
import { useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { environmentThreadShells, projectAtomOrNone } from "../../state/threads.ts";
import { useShownUiMods } from "../../state/uiMods.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { appendComposerText } from "./Composer.tsx";
import { HtmlRenderFrame, PageUnavailable, useHtmlRenderPage } from "./HtmlRender.tsx";

/**
 * A mod's page. The caller keys it by revision. A page cannot write in the message box itself:
 * what it offers waits behind a button of the app's.
 */
function UiModPageView(props: {
  readonly threadRef: ScopedThreadRef;
  readonly modId: UiModId;
  readonly page: UiModPage;
  readonly onInserted?: () => void;
}) {
  const m = useMessages();
  const colors = useTheme();
  const { environmentId } = props.threadRef;
  const page = useHtmlRenderPage(environmentId, {
    _tag: "ui-mod-page",
    modId: props.modId,
    page: props.page,
  });
  const [offered, setOffered] = useState<string | null>(null);
  const thread = useAtomValue(environmentThreadShells.threadShellAtom(props.threadRef));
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
        hostMessage={
          thread === null
            ? null
            : uiModThreadContextMessage(uiModThreadContext(thread, project?.title ?? null))
        }
        onPageMessage={(message) => {
          const text = readUiModInsertText(message);
          if (text !== undefined) setOffered(text);
        }}
      />
      {offered === null ? null : (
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
            appendComposerText(props.threadRef, offered);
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

/** The strips of the mods that are on, above the message box. */
export function UiModStrips(props: { readonly threadRef: ScopedThreadRef }) {
  return useShownUiMods(props.threadRef.environmentId).map(({ id, strip }) =>
    strip ? (
      <View key={`${id}:${strip.revision}`} layout={{ height: strip.height, marginBottom: 8 }}>
        <UiModPageView threadRef={props.threadRef} modId={id} page="strip" />
      </View>
    ) : null,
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
  const panel = useShownUiMods(params.environmentId).find(({ id }) => id === params.modId)?.panel;
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      {panel ? (
        <UiModPageView
          key={panel.revision}
          threadRef={threadRef}
          modId={params.modId}
          page="panel"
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
