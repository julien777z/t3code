import * as Schema from "effect/Schema";

import { IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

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

export const UI_MOD_PROBLEM_MAX_LENGTH = 1_000;

export const UiMod = Schema.Struct({
  id: UiModId,
  enabled: Schema.Boolean,
  /** Why its code does not run, while it is on. */
  problem: Schema.optional(Schema.String.check(Schema.isMaxLength(UI_MOD_PROBLEM_MAX_LENGTH))),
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
