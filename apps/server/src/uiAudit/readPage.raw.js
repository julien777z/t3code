// Runs in the app's page. Returns what a reader can see there, for the audit to judge.
globalThis.t3AuditPage = (css) => {
  const MAX_TEXTS = 400;
  const pathOf = (element) => {
    const parts = [];
    for (
      let node = element;
      node && node !== document.body && parts.length < 5;
      node = node.parentElement
    ) {
      const hook = [...node.attributes].find(({ name }) =>
        /^data-(slot|workspace-area|message-role|ui-mod)/.test(name),
      );
      const index = node.parentElement ? [...node.parentElement.children].indexOf(node) : 0;
      parts.unshift(hook ? `[${hook.name}="${hook.value}"]` : `${node.localName}:${index}`);
    }
    return parts.join(" > ");
  };
  const visible = (element) =>
    element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const onScreen = (rect) =>
    rect.width > 1 &&
    rect.height > 1 &&
    rect.right > 0 &&
    rect.bottom > 0 &&
    rect.left < innerWidth &&
    rect.top < innerHeight;

  const texts = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode() && texts.length < MAX_TEXTS) {
    const text = walker.currentNode.textContent.trim();
    const element = walker.currentNode.parentElement;
    if (!text || !element || !visible(element)) continue;
    if (
      element.closest(
        ":disabled, [aria-disabled='true'], [inert], [aria-hidden='true'], script, style",
      )
    )
      continue;
    const range = document.createRange();
    range.selectNodeContents(walker.currentNode);
    const rect = range.getBoundingClientRect();
    if (!onScreen(rect)) continue;
    // Text under something else, such as a header the chat scrolls behind, is not being read.
    const top = document.elementFromPoint(
      Math.min(innerWidth - 1, Math.max(0, rect.left + rect.width / 2)),
      Math.min(innerHeight - 1, Math.max(0, rect.top + rect.height / 2)),
    );
    if (!top || !(top.contains(element) || element.contains(top))) continue;
    const style = getComputedStyle(element);
    if (style.webkitTextFillColor === "rgba(0, 0, 0, 0)") continue;
    const size = Number.parseFloat(style.fontSize);
    texts.push({
      text: text.slice(0, 60),
      path: pathOf(element),
      color: style.color,
      large: size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700),
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    });
  }

  const controls = [
    ["message box", ".composer-tiptap"],
    ["message box card", '[data-slot="composer-host"]'],
    ["sidebar", '[data-slot="sidebar-inner"]'],
    ["chat header", "[data-chat-header]"],
    ["settings", 'a[href*="settings"], [aria-label="Settings"]'],
  ].map(([name, selector]) => {
    const element = [...document.querySelectorAll(selector)].find(visible);
    if (!element) return { name, state: "missing" };
    const rect = element.getBoundingClientRect();
    if (!onScreen(rect)) return { name, state: "off screen" };
    const hit = document.elementFromPoint(
      Math.min(innerWidth - 1, Math.max(0, rect.left + rect.width / 2)),
      Math.min(innerHeight - 1, Math.max(0, rect.top + rect.height / 2)),
    );
    const reachable = hit && (element.contains(hit) || hit.contains(element));
    return { name, state: reachable ? "ok" : "covered" };
  });

  const countDeclarations = (rules) =>
    [...rules].reduce(
      (sum, rule) =>
        sum + (rule.style?.length ?? 0) + (rule.cssRules ? countDeclarations(rule.cssRules) : 0),
      0,
    );
  const selectorsOf = (rules) =>
    [...rules].flatMap((rule) => [
      ...(rule.selectorText ? [rule.selectorText] : []),
      ...(rule.cssRules && !(rule instanceof CSSKeyframesRule) ? selectorsOf(rule.cssRules) : []),
    ]);
  const unmatched = [];
  let written = 0;
  if (css) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    written = countDeclarations(sheet.cssRules);
    for (const selector of selectorsOf(sheet.cssRules)) {
      // A state such as :hover has nothing to match in a still page.
      const resting = selector.replace(/::?(?:[-\w]+)(?:\([^)]*\))?/g, "").trim();
      try {
        if (resting && !document.querySelector(resting)) unmatched.push(selector);
      } catch {
        // Nested or partial selectors cannot be looked up alone.
      }
    }
  }
  const applied = document.adoptedStyleSheets.reduce(
    (sum, sheet) => sum + countDeclarations(sheet.cssRules),
    0,
  );
  const root = document.documentElement;
  return {
    texts,
    controls,
    unmatched: unmatched.slice(0, 20),
    written,
    applied,
    overflow: Math.max(0, root.scrollWidth - root.clientWidth),
    failedPages: [...document.querySelectorAll("[data-ui-mod-strip], [data-ui-mod-panel]")]
      .filter((element) => !element.querySelector("iframe"))
      .map((element) => element.dataset.uiModStrip ?? element.dataset.uiModPanel),
  };
};
