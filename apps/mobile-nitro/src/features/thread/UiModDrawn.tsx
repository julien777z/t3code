import { keepsOriginal, type UiModRow } from "@t3tools/client-runtime/ui-mod-drawings";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { UiModDrawing } from "@t3tools/contracts/uiMod";
import { msg } from "gt-i18n";
import { type ReactNode, useState } from "react";
import { Image, Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openUrl } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { useUiModDrawing } from "../../state/uiModDrawings.ts";
import { MONO_FONT_ASSETS, useAppearanceTypography } from "../../ui/fonts.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { imageLoaderFor } from "../../ui/RemoteImage.tsx";
import { type Theme, useTheme } from "../../ui/theme.ts";

const SIZES = { small: 12, normal: 14, large: 17 } as const;
const STEP = 4;
/** Messages reach the screen's edges and pad themselves, so a drawing in their place does too. */
const MESSAGE_INSET = 16;

const toneColor = (theme: Theme, tone: Extract<UiModDrawing, { type: "text" }>["tone"]) => {
  switch (tone) {
    case "muted":
      return theme.muted;
    case "primary":
    case "success":
      return theme.primary;
    case "warning":
      return theme.warningForeground;
    case "danger":
      return theme.danger;
    default:
      return theme.foreground;
  }
};

function Drawing(props: {
  readonly drawing: UiModDrawing;
  readonly original: ReactNode;
  readonly isInRow?: boolean;
  readonly onPress: (button: Extract<UiModDrawing, { type: "button" }>) => void;
}) {
  const { drawing } = props;
  const theme = useTheme();
  const typography = useAppearanceTypography();
  // The system's own fixed-width font has no file, and a text without a font is proportional.
  const monoFont = typography.monoFont ?? MONO_FONT_ASSETS.meslo;
  switch (drawing.type) {
    case "original":
      return props.original;
    case "box":
      return (
        <View
          layout={{
            ...(drawing.direction === "row"
              ? { flexDirection: "row", flexWrap: "wrap", alignItems: "center" }
              : {}),
            gap: STEP * (drawing.gap ?? 1),
            padding: STEP * (drawing.padding ?? (drawing.border ? 2 : 0)),
            borderWidth: drawing.border ? 1 : 0,
          }}
          style={drawing.border ? { borderColor: theme.border, cornerRadius: 12 } : undefined}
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
          fontSize={SIZES[drawing.size ?? "normal"]}
          fontWeight={drawing.bold ? "bold" : "regular"}
          color={toneColor(theme, drawing.tone)}
          {...(drawing.mono && monoFont ? { font: monoFont } : {})}
        >
          {drawing.text}
        </Text>
      );
    case "button":
      return (
        <Pressable
          layout={{
            minHeight: 36,
            paddingLeft: 12,
            paddingRight: 12,
            justifyContent: "center",
            alignSelf: "flex-start",
          }}
          style={{ background: theme.secondaryFill, cornerRadius: 8 }}
          onPress={() => props.onPress(drawing)}
        >
          <Text fontSize={14} color={theme.secondaryFillForeground}>
            {drawing.label}
          </Text>
        </Pressable>
      );
    case "link":
      return (
        <Pressable onPress={() => openUrl(drawing.url)}>
          <Text fontSize={14} color={theme.primary}>
            {drawing.text}
          </Text>
        </Pressable>
      );
    case "code":
      return (
        <View layout={{ padding: 8 }} style={{ background: theme.codeBackground, cornerRadius: 8 }}>
          <Text fontSize={12} color={theme.foreground} {...(monoFont ? { font: monoFont } : {})}>
            {drawing.text}
          </Text>
        </View>
      );
    case "progress":
      return (
        <View
          layout={{
            height: 6,
            minWidth: 96,
            flexDirection: "row",
            ...(props.isInRow ? { flex: 1 } : {}),
          }}
          style={{ background: theme.subtle, cornerRadius: 3 }}
        >
          <View
            layout={{ flex: drawing.value }}
            style={{ background: toneColor(theme, drawing.tone ?? "primary"), cornerRadius: 3 }}
          />
          <View layout={{ flex: 1 - drawing.value }} />
        </View>
      );
    case "image":
      return (
        <Image
          image={imageLoaderFor(drawing.src)}
          resizeMode="contain"
          layout={{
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
  const m = useMessages();
  const theme = useTheme();
  const { environmentId, threadId } = props.threadRef;
  const { drawing } = props;
  const [showsOriginal, setShowsOriginal] = useState(false);
  // T3 Code draws nothing of its own in the header's place.
  const isHeader = props.row?.place === "header";
  const isReplaced = !isHeader && !keepsOriginal(drawing);
  const isMessage = props.row?.place === "message";
  const inset = isMessage ? MESSAGE_INSET : 0;
  const original = isMessage ? (
    <View layout={{ marginLeft: -inset, marginRight: -inset }}>{props.children}</View>
  ) : (
    props.children
  );
  return (
    <View
      layout={
        isHeader
          ? { padding: 8, paddingLeft: 12, paddingRight: 12, marginBottom: 8 }
          : { paddingLeft: inset, paddingRight: inset, paddingBottom: inset }
      }
      // The conversation scrolls under it.
      style={isHeader ? { background: theme.card, cornerRadius: 12 } : undefined}
    >
      {isReplaced && showsOriginal ? (
        original
      ) : (
        <Drawing
          drawing={drawing}
          original={original}
          onPress={({ mod, action, data }) => {
            if (mod === undefined) return;
            void runAtomCommand(appAtomRegistry, serverEnvironment.callUiMod, {
              environmentId,
              input: {
                id: mod,
                name: action,
                threadId,
                ...(data === undefined ? {} : { data }),
              },
            });
          }}
        />
      )}
      {isReplaced ? (
        <Pressable
          layout={{ alignSelf: "flex-start", paddingTop: 6, paddingBottom: 6 }}
          onPress={() => setShowsOriginal((shown) => !shown)}
        >
          <Text fontSize={12} color={theme.muted}>
            {showsOriginal ? m(msg("Show the mod's version")) : m(msg("Show original"))}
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
  readonly threadRef: ScopedThreadRef;
}) {
  const drawing = useUiModDrawing(threadRef, props.row);
  if (drawing === null) return props.children;
  return <DrawnRow {...props} threadRef={threadRef} drawing={drawing} />;
}
