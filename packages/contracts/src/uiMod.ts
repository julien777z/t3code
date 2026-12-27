import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  MessageId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";

export const UiModId = Schema.String.check(Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,47})$/));
export type UiModId = typeof UiModId.Type;

/** The SHA-256 of what a person approves: a version's content, or a change of another kind. */
export const UiModRevision = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
export type UiModRevision = typeof UiModRevision.Type;

const UiModName = TrimmedNonEmptyString.check(Schema.isMaxLength(48));
const UiModDescription = TrimmedNonEmptyString.check(Schema.isMaxLength(200));
const UiModCss = Schema.String.check(Schema.isMaxLength(100_000));
const UiModPageHtml = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512_000));

const UiModCode = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256_000));

const backgroundFields = {
  area: Schema.Literals(["app", "conversation", "sidebar"]),
  fit: Schema.Literals(["cover", "contain", "tile"]),
  /** How far the theme's own color covers the image, from 0 (not at all) to 1 (fully). */
  dim: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
};
const panelFields = { title: UiModName };
const stripFields = {
  height: Schema.Int.check(Schema.isBetween({ minimum: 32, maximum: 240 })),
};

/** What an agent writes. A background's image is given beside it. */
export const uiModDraftFields = {
  name: UiModName,
  description: Schema.optional(UiModDescription),
  css: Schema.optional(UiModCss),
  background: Schema.optional(Schema.Struct(backgroundFields)),
  panel: Schema.optional(Schema.Struct({ ...panelFields, html: UiModPageHtml })),
  strip: Schema.optional(Schema.Struct({ ...stripFields, html: UiModPageHtml })),
  /** A JavaScript module that exports `register(on)`. It runs on the server as its user. */
  code: Schema.optional(UiModCode),
};
export const UiModDraft = Schema.Struct(uiModDraftFields);
export type UiModDraft = typeof UiModDraft.Type;

/** An image's name in the store: the SHA-256 of its bytes and its type. */
export const UiModImage = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}\.(?:png|jpg|webp)$/));
export type UiModImage = typeof UiModImage.Type;

/** One version of a mod, whole. Its revision is the hash of exactly this. */
export const UiModVersion = Schema.Struct({
  ...uiModDraftFields,
  background: Schema.optional(Schema.Struct({ ...backgroundFields, image: UiModImage })),
});
export type UiModVersion = typeof UiModVersion.Type;

export const UiModPage = Schema.Literals(["panel", "strip"]);
export type UiModPage = typeof UiModPage.Type;

/** A version as clients receive it. Pages and images are fetched by revision, never sent here. */
export const UiModView = Schema.Struct({
  revision: UiModRevision,
  name: UiModName,
  description: Schema.optional(UiModDescription),
  /** Whether it has CSS. Clients that cannot apply it receive this without `css`. */
  hasCss: Schema.Boolean,
  css: Schema.optional(UiModCss),
  background: UiModVersion.fields.background,
  /** Whether it runs code on the server. */
  hasCode: Schema.Boolean,
  /** `page` changes only when that page does, so an edit elsewhere does not reload it. */
  panel: Schema.optional(Schema.Struct({ ...panelFields, page: Schema.String })),
  strip: Schema.optional(Schema.Struct({ ...stripFields, page: Schema.String })),
});
export type UiModView = typeof UiModView.Type;

export const UiModChangeKind = Schema.Literals(["content", "on", "off", "delete"]);
export type UiModChangeKind = typeof UiModChangeKind.Type;

/** An agent's edit, waiting for a person. */
const pendingFields = {
  kind: UiModChangeKind,
  revision: UiModRevision,
  /** The thread that asked for it. */
  threadId: Schema.optional(ThreadId),
  at: IsoDateTime,
};

export const UI_MOD_PROBLEM_MAX_LENGTH = 300;
/** Mods are not asked about a longer message. */
export const UI_MOD_TYPED_MAX_LENGTH = 20_000;

/**
 * Where code can draw: a finished tool call, a finished message, a thread's header, and the menu a
 * right-click in a thread opens.
 */
export const UiModPlace = Schema.Literals(["tool", "message", "header", "menu"]);
export type UiModPlace = typeof UiModPlace.Type;

const DrawnText = Schema.String.check(Schema.isMaxLength(10_000));
const DrawnTone = Schema.optional(
  Schema.Literals(["default", "muted", "primary", "success", "warning", "danger"]),
);
/** 0 to 6, in steps of the theme's spacing. */
const DrawnGap = Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 })));

const drawnLeaves = [
  /** What T3 Code draws there itself. */
  Schema.Struct({ type: Schema.Literal("original") }),
  Schema.Struct({
    type: Schema.Literal("text"),
    text: DrawnText,
    tone: DrawnTone,
    size: Schema.optional(Schema.Literals(["small", "normal", "large"])),
    bold: Schema.optional(Schema.Boolean),
    mono: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("button"),
    label: DrawnText.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
    /** The `ui.call` its press makes. */
    action: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
    data: Schema.optional(Schema.Json),
    /** Whose button it is. The server fills it in. */
    mod: Schema.optional(UiModId),
  }),
  Schema.Struct({
    type: Schema.Literal("link"),
    text: DrawnText,
    url: Schema.String.check(Schema.isPattern(/^https:\/\//u), Schema.isMaxLength(2_000)),
  }),
  Schema.Struct({ type: Schema.Literal("code"), text: DrawnText }),
  /** `value` runs from 0 to 1. */
  Schema.Struct({
    type: Schema.Literal("progress"),
    value: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
    tone: DrawnTone,
  }),
  Schema.Struct({
    type: Schema.Literal("image"),
    /** The bytes themselves, so drawing loads nothing. */
    src: Schema.String.check(
      Schema.isPattern(/^data:image\/(?:png|jpeg|webp|gif);base64,/u),
      Schema.isMaxLength(500_000),
    ),
    width: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 800 })),
    height: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 800 })),
    alt: Schema.optional(DrawnText),
  }),
] as const;
type DrawnLeaf = (typeof drawnLeaves)[number]["Type"];
export interface UiModBox {
  readonly type: "box";
  readonly direction?: "row" | "column" | undefined;
  readonly gap?: number | undefined;
  readonly padding?: number | undefined;
  readonly border?: boolean | undefined;
  readonly children: ReadonlyArray<UiModDrawing>;
}
/** What code draws in a place. Each client draws it with its own components. */
export type UiModDrawing = DrawnLeaf | UiModBox;
export const UiModDrawing: Schema.Codec<UiModDrawing> = Schema.Union([
  ...drawnLeaves,
  Schema.Struct({
    type: Schema.Literal("box"),
    direction: Schema.optional(Schema.Literals(["row", "column"])),
    gap: DrawnGap,
    padding: DrawnGap,
    border: Schema.optional(Schema.Boolean),
    children: Schema.Array(Schema.suspend((): Schema.Codec<UiModDrawing> => UiModDrawing)).check(
      Schema.isMaxLength(100),
    ),
  }),
]);

export const UiMod = Schema.Struct({
  id: UiModId,
  enabled: Schema.Boolean,
  /** Why its code does not run, while it is on. */
  problem: Schema.optional(Schema.String.check(Schema.isMaxLength(UI_MOD_PROBLEM_MAX_LENGTH))),
  /** Where its running code draws. Clients ask only for rows of these places. */
  draws: Schema.optional(Schema.Array(UiModPlace)),
  /** Whether its running code hears what the user types, before it is sent. */
  hearsTyping: Schema.optional(Schema.Boolean),
  approved: Schema.NullOr(UiModView),
  pending: Schema.NullOr(Schema.Struct({ ...pendingFields, version: Schema.NullOr(UiModView) })),
});
export type UiMod = typeof UiMod.Type;

/** What `<state>/ui-mods/<id>.json` holds. */
export const UiModRecord = Schema.Struct({
  format: Schema.Literal(1),
  enabled: Schema.Boolean,
  approved: Schema.NullOr(UiModVersion),
  pending: Schema.NullOr(Schema.Struct({ ...pendingFields, version: Schema.NullOr(UiModVersion) })),
});
export type UiModRecord = typeof UiModRecord.Type;

/** `with-css` is for clients that can apply style sheets. */
export const UiModSubscription = Schema.Literals(["with-css", "without-css"]);
export type UiModSubscription = typeof UiModSubscription.Type;

/** A person's own switch. Without `id`, every mod. */
export const UiModSetEnabledInput = Schema.Struct({
  id: Schema.optionalKey(UiModId),
  enabled: Schema.Boolean,
});
export type UiModSetEnabledInput = typeof UiModSetEnabledInput.Type;

/** What a mod's code shares with its pages, by key. */
export const UiModState = Schema.Record(Schema.String, Schema.Json);
export type UiModState = typeof UiModState.Type;

export const UiModStateInput = Schema.Struct({ id: UiModId });

/** A page asks its mod's code for something. */
export const UiModCallInput = Schema.Struct({
  id: UiModId,
  name: Schema.String.check(Schema.isMaxLength(100)),
  data: Schema.optional(Schema.Json),
  threadId: Schema.optional(ThreadId),
});
export type UiModCallInput = typeof UiModCallInput.Type;

export const UiModCallResult = Schema.Struct({ value: Schema.optional(Schema.Json) });
export type UiModCallResult = typeof UiModCallResult.Type;

/** What a client asks mods to draw: rows on its screen, at places some mod draws. */
export const UiModDrawInput = Schema.Struct({
  threadId: ThreadId,
  rows: Schema.Array(
    Schema.Union([
      Schema.Struct({ place: Schema.Literal("tool"), itemId: TurnItemId }),
      Schema.Struct({ place: Schema.Literal("message"), messageId: MessageId }),
      Schema.Struct({ place: Schema.Literal("header") }),
      Schema.Struct({
        place: Schema.Literal("menu"),
        /** What was clicked, where a client can name it. */
        messageId: Schema.optional(MessageId),
        itemId: Schema.optional(TurnItemId),
        selection: Schema.optional(DrawnText),
      }),
    ]),
  ).check(Schema.isMaxLength(50)),
});
export type UiModDrawInput = typeof UiModDrawInput.Type;

export const UiModDrawResult = Schema.Struct({
  /** In the order asked. Null where T3 Code's own drawing stays. */
  drawings: Schema.Array(Schema.NullOr(UiModDrawing)),
});
export type UiModDrawResult = typeof UiModDrawResult.Type;

/** What the user has typed so far, sent while some mod hears it. */
export const UiModTypedInput = Schema.Struct({
  threadId: ThreadId,
  text: Schema.String.check(Schema.isMaxLength(UI_MOD_TYPED_MAX_LENGTH)),
  cursor: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type UiModTypedInput = typeof UiModTypedInput.Type;

export const UiModSuggestion = Schema.Struct({
  /** What it writes in place of the word before the cursor. */
  text: DrawnText.check(Schema.isMinLength(1)),
  label: Schema.optional(Schema.String.check(Schema.isMaxLength(100))),
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
});
export type UiModSuggestion = typeof UiModSuggestion.Type;

export const UiModTypedResult = Schema.Struct({
  /** What the message becomes, which is what was sent when no mod changes it. */
  text: Schema.String,
  suggestions: Schema.Array(UiModSuggestion),
});
export type UiModTypedResult = typeof UiModTypedResult.Type;

/** What code does on the user's screens, as it happens. */
export const UiModSignal = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("toast"),
    mod: UiModId,
    /** The mod's name, so the user knows who says it. */
    name: Schema.String,
    text: Schema.String.check(Schema.isMaxLength(500)),
    tone: Schema.Literals(["info", "success", "warning", "error"]),
  }),
  /** Shows a mod's panel beside a thread, on screens that show the thread. */
  Schema.Struct({ type: Schema.Literal("open"), mod: UiModId, threadId: ThreadId }),
  Schema.Struct({ type: Schema.Literal("sound"), mod: UiModId, src: Schema.String }),
  /** What the mod draws changed. */
  Schema.Struct({ type: Schema.Literal("redraw"), mod: UiModId }),
]);
export type UiModSignal = typeof UiModSignal.Type;

export const UiModDeleteInput = Schema.Struct({ id: UiModId });
export type UiModDeleteInput = typeof UiModDeleteInput.Type;

export const UiModReviewInput = Schema.Struct({ id: UiModId });
export type UiModReviewInput = typeof UiModReviewInput.Type;

/** Both versions in full, for a person to compare. */
export const UiModReview = Schema.Struct({
  enabled: Schema.Boolean,
  approved: Schema.NullOr(UiModVersion),
  pending: UiModRecord.fields.pending,
});
export type UiModReview = typeof UiModReview.Type;

export const UiModDecideInput = Schema.Struct({
  id: UiModId,
  /** The revision the person was shown. An edit that landed since is not what they decided on. */
  revision: UiModRevision,
  decision: Schema.Literals(["approve", "decline"]),
});
export type UiModDecideInput = typeof UiModDecideInput.Type;

export class UiModError extends Schema.TaggedError<UiModError>()("UiModError", {
  message: Schema.String,
  modId: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {}
