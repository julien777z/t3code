import type { UiModState, UiModView } from "@t3tools/contracts/uiMod";
import type * as Schema from "effect/Schema";

import { injectHtmlRenderBootstrap } from "./htmlRender.ts";
import { THEME_CSS_HOOKS } from "./themeCss.ts";

/** The app's message with everything a page may know. Sent whole, so none is lost. */
const HOST_UPDATE_METHOD = "t3/mod-update";
/** A page's question to its mod's code. */
const CALL_METHOD = "t3/mod-call";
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
var thread=null,state={},listeners=[],stateListeners=[],calls=new Map(),sequence=0;
function send(message){var bridge=window.ReactNativeWebView;if(bridge)bridge.postMessage(JSON.stringify(message));else window.parent.postMessage(message,"*");}
window.addEventListener("message",function(event){var data=event.data;if(!data||data.method!==${JSON.stringify(HOST_UPDATE_METHOD)}||event.source!==window.parent&&!window.ReactNativeWebView)return;
var next=data.params;
if(JSON.stringify(next.thread)!==JSON.stringify(thread)){thread=next.thread;if(thread)listeners.forEach(function(listener){listener(thread);});}
if(JSON.stringify(next.state)!==JSON.stringify(state)){state=next.state;stateListeners.forEach(function(listener){listener(state);});}
next.answers.forEach(function(answer){var call=calls.get(answer.id);if(!call)return;calls.delete(answer.id);if(answer.error===undefined)call.resolve(answer.value);else call.reject(new Error(answer.error));});});
window.t3=Object.freeze({get thread(){return thread;},onThread:function(listener){listeners.push(listener);if(thread)listener(thread);},get state(){return state;},onState:function(listener){stateListeners.push(listener);listener(state);},call:function(name,data){return new Promise(function(resolve,reject){var id=++sequence;calls.set(id,{resolve:resolve,reject:reject});send({jsonrpc:"2.0",method:${JSON.stringify(CALL_METHOD)},params:{id:id,name:String(name),data:data===undefined?null:data}});});},insertText:function(text){send({jsonrpc:"2.0",method:${JSON.stringify(INSERT_TEXT_METHOD)},params:{text:String(text)}});}});
})();`;

// The app shows through a page, and a strip has no room for the gutter other HTML pages get.
const PAGE_STYLE = "html:root,html:root body{background:transparent}html:root{padding:0}";

/** The document the asset route serves for a mod's page. */
export function uiModPageDocument(html: string): string {
  const page = injectHtmlRenderBootstrap(html).replace(/^\s*<!doctype[^>]*>/i, "");
  return `<!doctype html><script>${PAGE_SCRIPT}</script><style>${PAGE_STYLE}</style>${page}`;
}

/** How one of a page's calls ended. */
export interface UiModAnswer {
  readonly id: number;
  readonly value?: unknown;
  readonly error?: string;
}

export function uiModHostMessage(params: {
  readonly thread: UiModThreadContext | null;
  readonly state: UiModState;
  /** The latest answers. A page takes each once and ignores the rest. */
  readonly answers: ReadonlyArray<UiModAnswer>;
}) {
  return { jsonrpc: "2.0", method: HOST_UPDATE_METHOD, params } as const;
}

/** What a page asks of its mod's code, or undefined for any other message. */
export function readUiModCall(
  message: unknown,
): { readonly id: number; readonly name: string; readonly data: Schema.Json } | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const { method, params } = message as {
    method?: unknown;
    params?: { id?: unknown; name?: unknown; data?: Schema.Json } | null;
  };
  if (method !== CALL_METHOD || typeof params?.id !== "number") return undefined;
  if (typeof params.name !== "string") return undefined;
  return { id: params.id, name: params.name, data: params.data ?? null };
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
  "- `background`: { area: app | conversation | sidebar, fit: cover | contain | tile, dim }, with `backgroundImage`, the absolute path of a PNG, JPEG or WebP of up to 16 MB. `dim` runs from 0 to 1 and lays the theme's color over the image. Start at 0.7 so text stays readable. On phones `sidebar` is the thread list, where it shows for the environment the list is narrowed to, or the only one.",
  "- `code`: an ES module that runs on the server, for reacting to and changing what happens. See Code below.",
  "",
  "Pages are self-contained HTML: inline <style> and <script>, images and fonts as data: URIs. They cannot load files, call the network or submit forms. Use the theme's variables, such as var(--background), var(--foreground), var(--muted-foreground), var(--border) and var(--primary), never fixed colors. Leave html and body without a background.",
  "`t3.onThread(listener)` gives a page { title, project, branch, status } of the thread it is beside, now and on every change. `t3.insertText(text)` puts text in the message box when the reader clicks. It never sends.",
  "A page shows what you wrote until you set the mod again. For live data, give the mod `code`: `t3.onState(listener)` gives a page the object of everything the code put in `$.state`, now and on every change, and `await t3.call(name, data)` asks the code.",
  "",
  "CSS cannot load files either: no @import, no image-set(), and url() only with data: or #id. If a rule has no effect, add !important.",
  "Stable selectors (other class names change between releases, so do not use them):",
  ...THEME_CSS_HOOKS.map((hook) => `- ${hook.selector}: ${hook.styles}`),
  "",
  "Code: `export const register = async (on, $) => { on(event, matcher?, hook) }`, with hook `($, e, next)`. It is plain Node JavaScript in its own process: import only `node:` modules. `next(e)` passes the event on, and `next({ ...e, key })` passes it on changed. Await it to see, or change, what came back. Return without `next` to answer yourself. Events:",
  '- `tool.call`, matcher such as { tool: ["Bash", "bash"] }: `e` is the tool\'s input plus `tool`, `tool_use_id` and `thread`. Return { deny: "why" } to refuse. `await next(e)` gives { result, isError }; return it with another `result`, or with `context` to tell the agent more. A changed call still asks for the permission the thread asks for. Each provider has its own tool names and inputs: the shell is `Bash` for Claude and Codex and `bash` for Copilot and Pi, always with `command`; Codex edits files with `apply_patch`, whose `command` is the patch. To guard something, cover every way to do it. No other provider lets a mod check its calls, and there the thread says so.',
  '- `tool.check`, matched like `tool.call`: the call as it will run. Return { ask: "why" } to have the user agree first, in every mode, or { deny: "why" }. Codex cannot ask here and refuses with the reason; so does Copilot when a mod also changed the call.',
  "- `prompt.compose`: the instructions T3 Code itself gives an agent, when a session or turn starts, as `e.sections` ({ name, text }), with `thread` and `provider`. Pass on other sections with `next`. Keep them the same between turns: a change costs the user's prompt cache. Works for Claude, Codex, Copilot and Pi, and never holds the provider's own system prompt.",
  '- `prompt.submit`: `e` is { text, thread, from }. Pass on another `text`, or a `context` that is sent after it, or return { deny: "why" }. The thread shows what you changed. A command such as /compact can be refused but not changed. Do not quote the refused text in `deny`: the agent may read the reason later.',
  "- `ui.call`, matcher { name }: one of the mod's own pages called `t3.call(name, data)`. `e` has `data` and `thread`. What you return is what the page gets.",
  "- `command.run`, matcher { command }: someone sent `/name args`, a command you added in `register` with `await $.command.register({ name, description, hint })`. `e` has `args`, `thread` and `from`. Return { text } to answer in the thread without the agent, or { prompt } to send the agent that instead. Other mods' `prompt.submit` hooks see the command as typed, not that prompt.",
  "- `tool.run`, matcher { tool }: an agent called a tool you added with `await $.tool.register({ name, description, inputSchema })`. `e` has `input` and `thread`. What you return is what the agent gets. Agents see new tools in threads that start after it. Only threads with full access may call them.",
  "- `turn.start` and `turn.end` ({ thread, turn, status }), `message` ({ thread, turn, from, text }), `tool.done` ({ thread, turn, kind, title, status }, with `command` and `exitCode`, `file` or `tool`), `agent.spawn` ({ thread, turn, agent, title, prompt }) and `thread.changed` ({ thread, project, title, branch, archived, settled, deleted }), after they happened, with every provider. `thread.changed` also comes once for a thread when T3 Code has started again. Nothing you return changes them.",
  '- `ui.render`, matcher { place }: draws a finished row again, on web and phones. Places: `tool` (`e` has `item`, `kind`, `title`, `status`, and `command`, `output` and `exitCode`, `file` or `tool`), `message` (`message`, `from`, `text`), `header`, a line in the thread\'s header, or above the message box on phones (`title`, `branch`), and `menu`, the right-click menu on web and desktop, which shows only the buttons and links (`e` has what `tool` or `message` does for the row clicked, and `selection`). Return a drawing, with `await next(e)` in it to keep what is there; without that the user can still choose "Show original". A drawing is one of { type: "box", children, direction: "row", gap, padding, border }, { type: "text", text, tone, size, bold, mono }, { type: "button", label, action, data }, { type: "link", text, url } with an https address, { type: "code", text }, { type: "progress", value } from 0 to 1, or { type: "image", src, width, height, alt } with a data: address. `tone` is default, muted, primary, success, warning or danger; `size` is small, normal or large; `gap` and `padding` run from 0 to 6. Pressing a button calls `ui.call` with `action` as its name. Draw quickly: after 2 seconds T3 Code shows its own. Call `await $.ui.redraw()` when what you draw changed, never from the drawing itself, where you use the hook\'s own `$`.',
  "- `prompt.edit` ({ text, cursor, thread }): the user paused while typing. Pass on another `text` with `next` to change the message in front of them; undoing that keeps their words. `prompt.autocomplete` adds `token`, the word before the cursor, and `start`: return { suggestions: [{ text, label, description }] } to offer up to 8 texts that take the word's place. Words that start with @, / or # already open T3 Code's own list, so pick another sign.",
  "- `mod.stop`: the mod is being turned off, changed or shut down. Close what you opened within a second. `$` no longer reaches T3 Code by then.",
  'A hook that fails or takes over 10 seconds is skipped. One that must not be skipped ends in `.catch(($, e, next) => ({ deny: "why" }))`: T3 Code then also refuses while the mod is not running.',
  "`$` has `state.get/set/update(key, value)` for this run, async `store.get/set/delete` to keep values, `clock.now()`, `clock.after(ms, run)`, `clock.every(ms, run)` and `log(...)`. For the thread of the event, or `{ thread }`: `await $.session.info()`, `await $.session.messages({ limit })`, `await $.prompt.send(text, { queue })`, which the agent sees as not from the user, `await $.session.append(text)`, a line in the thread that the agent does not see, and `await $.turn.abort()`.",
  "`await $.ui.toast(text, { tone })` shows a short message, with `tone` info, success, warning or error. `await $.ui.open({ thread })` opens the mod's panel where that thread is on screen. `await $.audio.play({ file })` plays an MP3, WAV, OGG or M4A file of up to 1 MB. All three reach every device that has T3 Code open, and phones while a thread is open.",
  "Also `await $.model.complete(prompt, { provider, model })` for one answer, `await $.agent.call(task, { title, provider, model })`, which runs an agent in a thread of its own in the same folder and gives { thread, status, text }. From a timer, pass { thread }. It goes on when the hook that started it is stopped. Then `await $.settings.read()`, and `await $.theme.set({ theme, appearance })`. The first two spend the user's usage: 20 times in ten minutes at most. Fx and Kiro cannot answer `model.complete`.",
  "",
  "Every edit waits for the user. Work in this order: propose the mod with `t3_mod_set`, check it with `t3_ui_audit` and `mods`, fix what it finds by proposing it again, then tell the user it is ready to approve. They see it, compare it with the last version and approve or decline it. Until then clients show the last approved version. Never write mod files yourself: content nobody approved is not shown.",
  "To change a mod, pass the `revision` you last read or were given. If the user declined your last edit it no longer matches, and you read the mod again. Setting a mod replaces its whole content, except that its image stays while `background` does. To turn a mod on or off, or delete it, propose that with `t3_mod_change`.",
  "The user can switch and delete mods themselves in Settings > Mods, or with `t3 mods disable` on the server.",
].join("\n");
