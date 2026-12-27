import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const UI_MOD_CSS_MAX_LENGTH = 100_000;
export const UI_MOD_PAGE_MAX_LENGTH = 512_000;
export const UI_MOD_STRIP_MIN_HEIGHT = 32;
export const UI_MOD_STRIP_MAX_HEIGHT = 240;

export const UiModId = Schema.String.check(Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,47})$/));
export type UiModId = typeof UiModId.Type;

const UiModName = TrimmedNonEmptyString.check(Schema.isMaxLength(48));
const UiModDescription = TrimmedNonEmptyString.check(Schema.isMaxLength(200));
const UiModRevision = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
const UiModCss = Schema.String.check(Schema.isMaxLength(UI_MOD_CSS_MAX_LENGTH));
const UiModPageHtml = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(UI_MOD_PAGE_MAX_LENGTH),
);

export const UiModBackground = Schema.Struct({
  area: Schema.Literals(["app", "conversation", "sidebar"]),
  fit: Schema.Literals(["cover", "contain", "tile"]),
  /** How far the theme's own color covers the image, from 0 (not at all) to 1 (fully). */
  dim: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
});
export type UiModBackground = typeof UiModBackground.Type;

const panelFields = { title: UiModName };
const stripFields = {
  height: Schema.Int.check(
    Schema.isBetween({ minimum: UI_MOD_STRIP_MIN_HEIGHT, maximum: UI_MOD_STRIP_MAX_HEIGHT }),
  ),
};

/** What `<state>/ui-mods/<id>.json` holds. A background's image is the file beside it. */
export const UiModFile = Schema.Struct({
  version: Schema.optional(Schema.Literal(1)),
  name: UiModName,
  description: Schema.optional(UiModDescription),
  enabled: Schema.Boolean,
  css: Schema.optional(UiModCss),
  background: Schema.optional(UiModBackground),
  panel: Schema.optional(Schema.Struct({ ...panelFields, html: UiModPageHtml })),
  strip: Schema.optional(Schema.Struct({ ...stripFields, html: UiModPageHtml })),
});
export type UiModFile = typeof UiModFile.Type;

/** A mod as clients receive it. Pages and images are fetched by revision, never sent here. */
export const UiMod = Schema.Struct({
  id: UiModId,
  name: UiModName,
  description: Schema.optional(UiModDescription),
  enabled: Schema.Boolean,
  /** Whether the mod has CSS. Clients that cannot apply it receive this without `css`. */
  hasCss: Schema.Boolean,
  css: Schema.optional(UiModCss),
  background: Schema.optional(
    Schema.Struct({ ...UiModBackground.fields, revision: UiModRevision }),
  ),
  panel: Schema.optional(Schema.Struct({ ...panelFields, revision: UiModRevision })),
  strip: Schema.optional(Schema.Struct({ ...stripFields, revision: UiModRevision })),
});
export type UiMod = typeof UiMod.Type;

export const UiModPage = Schema.Literals(["panel", "strip"]);
export type UiModPage = typeof UiModPage.Type;

/** `with-css` is for clients that can apply style sheets. */
export const UiModSubscription = Schema.Literals(["with-css", "without-css"]);
export type UiModSubscription = typeof UiModSubscription.Type;

/** Without `id`, every mod. */
export const UiModSetEnabledInput = Schema.Struct({
  id: Schema.optionalKey(UiModId),
  enabled: Schema.Boolean,
});
export type UiModSetEnabledInput = typeof UiModSetEnabledInput.Type;

export const UiModDeleteInput = Schema.Struct({ id: UiModId });
export type UiModDeleteInput = typeof UiModDeleteInput.Type;

export class UiModError extends Schema.TaggedError<UiModError>()("UiModError", {
  message: Schema.String,
  modId: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {}
