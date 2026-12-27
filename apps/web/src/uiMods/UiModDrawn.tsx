import { keepsOriginal, type UiModRow } from "@t3tools/client-runtime/ui-mod-drawings";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { UiModDrawing } from "@t3tools/contracts/uiMod";
import { T } from "gt-react";
import { type ReactNode, useState } from "react";

import { Button } from "../components/ui/button";
import { cn } from "../lib/utils";
import { useThreadShell } from "../state/entities";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { useUiModDrawing } from "./uiModDrawingState";

const TONES = {
  default: "text-foreground",
  muted: "text-muted-foreground",
  primary: "text-primary",
  success: "text-success-foreground",
  warning: "text-warning-foreground",
  danger: "text-destructive-foreground",
} as const;
const BARS = {
  default: "bg-foreground",
  muted: "bg-muted-foreground",
  primary: "bg-primary",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-destructive",
} as const;
const SIZES = { small: "text-xs", normal: "text-sm", large: "text-base" } as const;

function Drawing(props: {
  readonly drawing: UiModDrawing;
  readonly original: ReactNode;
  readonly isInRow?: boolean;
  readonly onPress: (button: Extract<UiModDrawing, { type: "button" }>) => void;
}) {
  const { drawing } = props;
  switch (drawing.type) {
    case "original":
      return props.original;
    case "box":
      return (
        <div
          className={cn(
            "flex min-w-0",
            drawing.direction === "row" ? "flex-row flex-wrap items-center" : "flex-col",
            drawing.border && "rounded-md border border-border",
          )}
          style={{
            gap: `calc(var(--spacing) * ${drawing.gap ?? 1})`,
            padding: `calc(var(--spacing) * ${drawing.padding ?? (drawing.border ? 2 : 0)})`,
          }}
        >
          {drawing.children.map((child, index) => (
            // What a mod draws has no names of its own: a row is its place in the drawing.
            // oxlint-disable-next-line react/no-array-index-key
            <Drawing key={index} {...props} drawing={child} isInRow={drawing.direction === "row"} />
          ))}
        </div>
      );
    case "text":
      return (
        <span
          className={cn(
            "min-w-0 whitespace-pre-wrap break-words",
            TONES[drawing.tone ?? "default"],
            SIZES[drawing.size ?? "normal"],
            drawing.bold && "font-semibold",
            drawing.mono && "font-mono",
          )}
        >
          {drawing.text}
        </span>
      );
    case "button":
      return (
        <Button size="xs" variant="outline" onClick={() => props.onPress(drawing)}>
          {drawing.label}
        </Button>
      );
    case "link":
      return (
        <a
          className="text-primary text-sm underline-offset-2 hover:underline"
          href={drawing.url}
          target="_blank"
          rel="noreferrer"
        >
          {drawing.text}
        </a>
      );
    case "code":
      return (
        <pre className="max-h-64 min-w-0 overflow-auto rounded-md bg-muted p-2 font-mono text-xs">
          {drawing.text}
        </pre>
      );
    case "progress":
      return (
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(drawing.value * 100)}
          className={cn(
            "h-1.5 min-w-24 overflow-hidden rounded-full bg-muted",
            props.isInRow ? "flex-1" : "w-full",
          )}
        >
          <div
            className={cn("h-full rounded-full", BARS[drawing.tone ?? "primary"])}
            style={{ width: `${drawing.value * 100}%` }}
          />
        </div>
      );
    case "image":
      return (
        <img
          src={drawing.src}
          alt={drawing.alt ?? ""}
          width={drawing.width}
          height={drawing.height}
          className="h-auto max-w-full rounded-md"
        />
      );
  }
}

interface DrawnRowProps {
  readonly threadRef: ScopedThreadRef;
  readonly drawing: UiModDrawing;
  /** Null for a row that is not finished, which nobody draws yet. */
  readonly row: UiModRow | null;
  readonly children: ReactNode;
}

function DrawnRow(props: DrawnRowProps) {
  const { threadRef, drawing } = props;
  const [showsOriginal, setShowsOriginal] = useState(false);
  const callMod = useAtomCommand(serverEnvironment.callUiMod, { reportFailure: true });
  // T3 Code draws nothing of its own in the header's place.
  const isReplaced = props.row?.place !== "header" && !keepsOriginal(drawing);
  return (
    <div data-ui-mod-drawn={props.row?.place} className="group/drawn min-w-0">
      {isReplaced && showsOriginal ? (
        props.children
      ) : (
        <Drawing
          drawing={drawing}
          original={props.children}
          onPress={({ mod, action, data }) => {
            if (mod === undefined) return;
            void callMod({
              environmentId: threadRef.environmentId,
              input: {
                id: mod,
                name: action,
                threadId: threadRef.threadId,
                ...(data === undefined ? {} : { data }),
              },
            });
          }}
        />
      )}
      {isReplaced ? (
        <button
          type="button"
          className="text-muted-foreground text-xs opacity-0 hover:text-foreground pointer-coarse:opacity-100 focus-visible:opacity-100 group-hover/drawn:opacity-100"
          onClick={() => setShowsOriginal((shown) => !shown)}
        >
          {showsOriginal ? <T>Show the mod's version</T> : <T>Show original</T>}
        </button>
      ) : null}
    </div>
  );
}

/** A row as mods draw it, around or in place of T3 Code's own. */
export function UiModDrawn({
  threadRef,
  ...props
}: Omit<DrawnRowProps, "threadRef" | "drawing"> & {
  readonly threadRef: ScopedThreadRef | null;
}) {
  const drawing = useUiModDrawing(threadRef, props.row);
  if (drawing === null || threadRef === null) return props.children;
  return <DrawnRow {...props} threadRef={threadRef} drawing={drawing} />;
}

/** What mods add to a thread's header. */
export function UiModHeader({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const thread = useThreadShell(threadRef);
  return (
    <UiModDrawn
      threadRef={threadRef}
      row={thread && { place: "header", title: thread.title, branch: thread.branch }}
    >
      {null}
    </UiModDrawn>
  );
}
