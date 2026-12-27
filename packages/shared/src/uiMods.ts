import type { UiModView } from "@t3tools/contracts/uiMod";

import { injectHtmlRenderBootstrap } from "./htmlRender.ts";
import { THEME_CSS_HOOKS } from "./themeCss.ts";

/** The app's message with the thread a page is shown beside. */
const THREAD_CONTEXT_METHOD = "t3/thread-context";
/** A page's request to put text in the message box. The app never sends it. */
const INSERT_TEXT_METHOD = "t3/insert-text";
const UI_MOD_INSERT_MAX_LENGTH = 4_000;

export interface UiModThreadContext {
  readonly title: string;
  readonly project: string | null;
  readonly branch: string | null;
  readonly status: string;
}

// Runs before anything the page holds. `window.t3` is the whole surface a page has.
const PAGE_SCRIPT = `(function(){
delete window.RTCPeerConnection;delete window.webkitRTCPeerConnection;
var thread=null,listeners=[];
function send(message){var bridge=window.ReactNativeWebView;if(bridge)bridge.postMessage(JSON.stringify(message));else window.parent.postMessage(message,"*");}
window.addEventListener("message",function(event){var data=event.data;if(!data||data.method!==${JSON.stringify(THREAD_CONTEXT_METHOD)})return;thread=data.params;listeners.forEach(function(listener){listener(thread);});});
window.t3=Object.freeze({get thread(){return thread;},onThread:function(listener){listeners.push(listener);if(thread)listener(thread);},insertText:function(text){send({jsonrpc:"2.0",method:${JSON.stringify(INSERT_TEXT_METHOD)},params:{text:String(text)}});}});
})();`;

// The app shows through a page, and a strip has no room for the gutter other HTML pages get.
const PAGE_STYLE = "html:root,html:root body{background:transparent}html:root{padding:0}";

/** The document the asset route serves for a mod's page. */
export function uiModPageDocument(html: string): string {
  const page = injectHtmlRenderBootstrap(html).replace(/^\s*<!doctype[^>]*>/i, "");
  return `<!doctype html><script>${PAGE_SCRIPT}</script><style>${PAGE_STYLE}</style>${page}`;
}

export function uiModThreadContextMessage(params: UiModThreadContext) {
  return { jsonrpc: "2.0", method: THREAD_CONTEXT_METHOD, params } as const;
}

/** The text a page asks to insert, cut to the limit, or undefined for any other message. */
export function readUiModInsertText(data: unknown): string | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { method, params } = data as { method?: unknown; params?: { text?: unknown } | null };
  if (method !== INSERT_TEXT_METHOD || typeof params?.text !== "string") return undefined;
  return params.text.slice(0, UI_MOD_INSERT_MAX_LENGTH).trim() || undefined;
}

const AREA_SELECTORS = {
  app: ["#root"],
  conversation: ['[data-workspace-area="conversation"]'],
  sidebar: ['[data-slot="sidebar-inner"]'],
} as const;
const AREA_COLORS = {
  app: "--background",
  conversation: "--background",
  sidebar: "--sidebar",
} as const;

/** The style rule that shows a mod's image behind its area, under a veil of the theme's color. */
export function uiModBackgroundCss(
  background: NonNullable<UiModView["background"]>,
  imageUrl: string,
): string {
  const veil = `color-mix(in srgb, var(${AREA_COLORS[background.area]}) ${Math.round(background.dim * 100)}%, transparent)`;
  const placement =
    background.fit === "tile" ? "0 0 / auto repeat" : `center / ${background.fit} no-repeat`;
  const rule = `${AREA_SELECTORS[background.area].join(", ")} { background: linear-gradient(${veil}, ${veil}), url("${imageUrl}") ${placement} !important; }`;
  // The areas inside the app paint their own background over the image.
  return background.area === "app"
    ? `${rule}\n[data-workspace-area="conversation"], [data-slot="sidebar-inner"] { background: transparent !important; }`
    : rule;
}

/** What an agent needs to write a mod. `t3_mods_read` returns it. */
export const UI_MOD_GUIDE = [
  "A mod adds to T3 Code itself, on top of whichever theme is active. It shows once the user approves it, and stays until it is turned off or deleted. Each mod has at least one part:",
  "- `panel`: { title, html }, a page in a tab of the right panel. On phones it opens from the thread's menu.",
  "- `strip`: { html, height }, a page above the message box, 32 to 240 pixels tall.",
  "- `css`: tweaks for web and desktop. Phones ignore it.",
  "- `background`: { area: app | conversation | sidebar, fit: cover | contain | tile, dim }, with `backgroundImage`, the absolute path of a PNG, JPEG or WebP of up to 16 MB. `dim` runs from 0 to 1 and lays the theme's color over the image. Start at 0.7 so text stays readable. Phones show `app` and `conversation` behind the conversation only, and never `sidebar`.",
  "",
  "Pages are self-contained HTML: inline <style> and <script>, images and fonts as data: URIs. They cannot load files, call the network or submit forms. Use the theme's variables, such as var(--background), var(--foreground), var(--muted-foreground), var(--border) and var(--primary), never fixed colors. Leave html and body without a background.",
  "`t3.onThread(listener)` gives a page { title, project, branch, status } of the thread it is beside, now and on every change. `t3.insertText(text)` puts text in the message box when the reader clicks. It never sends.",
  "A page shows what you wrote until you set the mod again. For live data, set it again from this thread or a scheduled task.",
  "",
  "CSS cannot load files either: no @import, no image-set(), and url() only with data: or #id. If a rule has no effect, add !important.",
  "Stable selectors (other class names change between releases, so do not use them):",
  ...THEME_CSS_HOOKS.map((hook) => `- ${hook.selector}: ${hook.styles}`),
  "",
  "Every edit waits for the user. Work in this order: propose the mod with `t3_mod_set`, check it with `t3_ui_audit` and `mods`, fix what it finds by proposing it again, then tell the user it is ready to approve. They see it, compare it with the last version and approve or decline it. Until then clients show the last approved version. Never write mod files yourself: content nobody approved is not shown.",
  "To change a mod, pass the `revision` you last read or were given. If the user declined your last edit it no longer matches, and you read the mod again. Setting a mod replaces its whole content, except that its image stays while `background` does. To turn a mod on or off, or delete it, propose that with `t3_mod_change`.",
  "The user can switch and delete mods themselves in Settings > Mods, or with `t3 mods disable` on the server.",
].join("\n");
