import { keepsOriginal, type UiModRow } from "@t3tools/client-runtime/ui-mod-drawings";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { UiModDrawing } from "@t3tools/contracts/uiMod";
import { useGT } from "gt-react-native";
import { type ReactNode, useState } from "react";
import { Image, Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { serverEnvironment } from "../../state/server";
import { useUiModDrawing } from "../../state/ui-mod-drawings";
import { useAtomCommand } from "../../state/use-atom-command";

const TONES = {
  default: "text-foreground",
  muted: "text-foreground-muted",
  primary: "text-primary-text",
  success: "text-primary-text",
  warning: "text-warning-foreground",
  danger: "text-danger-foreground",
} as const;
const BARS = {
  default: "bg-foreground",
  muted: "bg-foreground-muted",
  primary: "bg-primary",
  success: "bg-primary",
  warning: "bg-warning-foreground",
  danger: "bg-danger-foreground",
} as const;
const SIZES = { small: "text-xs", normal: "text-sm", large: "text-lg" } as const;
const STEP = 4;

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
        <View
          className={cn(
            drawing.direction === "row" && "flex-row flex-wrap items-center",
            drawing.border && "rounded-xl border border-border",
          )}
          style={{
            gap: STEP * (drawing.gap ?? 1),
            padding: STEP * (drawing.padding ?? (drawing.border ? 2 : 0)),
          }}
        >
          {drawing.children.map((child, index) => (
            <Drawing
              // What a mod draws has no names of its own: a row is its place in the drawing.
              // oxlint-disable-next-line react/no-array-index-key
              key={index}
              {...props}
              drawing={child}
              isInRow={drawing.direction === "row"}
            />
          ))}
        </View>
      );
    case "text":
      return (
        <Text
          selectable
          className={cn(
            TONES[drawing.tone ?? "default"],
            SIZES[drawing.size ?? "normal"],
            drawing.bold && "font-t3-bold",
            drawing.mono && "font-mono",
          )}
        >
          {drawing.text}
        </Text>
      );
    case "button":
      return (
        <Pressable
          accessibilityRole="button"
          className="min-h-9 justify-center self-start rounded-lg bg-secondary px-3"
          onPress={() => props.onPress(drawing)}
        >
          <Text className="text-secondary-foreground text-sm">{drawing.label}</Text>
        </Pressable>
      );
    case "link":
      return (
        <Text
          accessibilityRole="link"
          className="text-primary-text text-sm"
          onPress={() => void tryOpenExternalUrl(drawing.url)}
        >
          {drawing.text}
        </Text>
      );
    case "code":
      return (
        <View className="rounded-lg bg-subtle p-2">
          <Text selectable className="font-mono text-foreground text-xs">
            {drawing.text}
          </Text>
        </View>
      );
    case "progress":
      return (
        <View
          accessibilityRole="progressbar"
          accessibilityValue={{ min: 0, max: 100, now: Math.round(drawing.value * 100) }}
          className={cn(
            "h-1.5 min-w-24 overflow-hidden rounded-full bg-subtle",
            props.isInRow && "flex-1",
          )}
        >
          <View
            className={cn("h-full rounded-full", BARS[drawing.tone ?? "primary"])}
            style={{ width: `${drawing.value * 100}%` }}
          />
        </View>
      );
    case "image":
      return (
        <Image
          accessibilityLabel={drawing.alt}
          source={{ uri: drawing.src }}
          resizeMode="contain"
          style={{
            width: drawing.width,
            maxWidth: "100%",
            aspectRatio: drawing.width / drawing.height,
          }}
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
  const gt = useGT();
  const { threadRef, drawing } = props;
  const [showsOriginal, setShowsOriginal] = useState(false);
  const callMod = useAtomCommand(serverEnvironment.callUiMod, { reportFailure: true });
  // T3 Code draws nothing of its own in the header's place.
  const isHeader = props.row?.place === "header";
  const isReplaced = !isHeader && !keepsOriginal(drawing);
  return (
    <View className={isHeader ? "mx-4 mb-2 rounded-xl bg-card px-4 py-2" : undefined}>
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
        <Pressable
          accessibilityRole="button"
          hitSlop={8}
          className="self-start py-1"
          onPress={() => setShowsOriginal((shown) => !shown)}
        >
          <Text className="text-foreground-muted text-xs">
            {showsOriginal ? gt`Show the mod's version` : gt`Show original`}
          </Text>
        </Pressable>
      ) : null}
    </View>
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
