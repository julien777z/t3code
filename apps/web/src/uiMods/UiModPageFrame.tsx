import { useAtomValue } from "@effect/atom-react";
import { uiModThreadContext } from "@t3tools/client-runtime/ui-mods";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { UiModId, UiModPage, UiModRevision } from "@t3tools/contracts/uiMod";
import { readUiModInsertText, uiModHostMessage } from "@t3tools/shared/uiMods";
import { T, Var } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useOpenAssetUrlState } from "../assets/openAssetUrl";
import { HtmlRenderDocument } from "../components/files/BrowserDocumentFrame";
import { environmentProjects } from "../state/projects";
import { useThreadShell } from "../state/entities";
import { useUiModCode } from "./uiModState";

/**
 * A mod's page in its sandboxed frame. The caller keys it by revision, so a changed page loads
 * and a renewed URL does not.
 */
export function UiModPageFrame(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null;
  readonly modId: UiModId;
  readonly revision: UiModRevision;
  readonly page: UiModPage;
  readonly title: string;
  readonly hasCode: boolean;
  /** Left out in a review, where a page may not act. */
  readonly onInsertText?: (text: string) => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const { assetUrl } = useOpenAssetUrlState(props.environmentId, {
    _tag: "ui-mod-page",
    modId: props.modId,
    revision: props.revision,
    page: props.page,
  });
  const [src, setSrc] = useState<string | null>(null);
  if (src === null && assetUrl._tag === "Success") setSrc(assetUrl.url);
  const thread = useThreadShell(props.threadRef);
  const project = useAtomValue(environmentProjects.projectsAtom, (projects) =>
    thread === null
      ? null
      : (projects.find(
          ({ environmentId, id }) =>
            environmentId === thread.environmentId && id === thread.projectId,
        )?.title ?? null),
  );
  const { state, answers, handleMessage } = useUiModCode({
    environmentId: props.environmentId,
    modId: props.modId,
    threadId: props.threadRef?.threadId ?? null,
    hasCode: props.hasCode,
  });
  // Compared as text, so a page hears about changes it can see and no others.
  const context = JSON.stringify(
    uiModHostMessage({
      thread: thread && uiModThreadContext(thread, project),
      state,
      answers,
    }),
  );
  const postContext = () => {
    frameRef.current?.contentWindow?.postMessage(JSON.parse(context), "*");
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts thread changes to the sandboxed iframe's window
  useEffect(postContext, [context]);

  if (src === null) {
    return assetUrl._tag === "Failure" ? (
      <p className="flex size-full items-center justify-center text-muted-foreground text-xs">
        <T>
          Unable to load <Var>{props.title}</Var>
        </T>
      </p>
    ) : null;
  }
  return (
    <HtmlRenderDocument
      src={src}
      title={props.title}
      threadRef={props.threadRef ?? undefined}
      frameRef={frameRef}
      className="block size-full"
      containScroll
      onLoaded={postContext}
      onPageMessage={(data) => {
        const text = readUiModInsertText(data);
        if (text !== undefined) props.onInsertText?.(text);
        else handleMessage(data);
      }}
    />
  );
}
