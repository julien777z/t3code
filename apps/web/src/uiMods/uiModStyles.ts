import { uiModBackgroundCss } from "@t3tools/shared/uiMods";

import { appAtomRegistry, subscribeAtomChanges } from "../rpc/atomRegistry";
import { loadPublishedBackground } from "../themeBackground";
import { applyUiModCss } from "../themeCss";
import { styledUiModsAtom } from "./uiModState";

const RETRY_DELAY_MS = 5_000;

interface ShownImage {
  readonly image: string;
  readonly controller: AbortController;
  url: string | null;
}

/** Keeps the document's mod styles in step with the mods that are on. */
export function startUiModStyles(): () => void {
  const images = new Map<string, ShownImage>();

  const paint = () => {
    const { mods } = appAtomRegistry.get(styledUiModsAtom);
    applyUiModCss(
      mods.flatMap(({ id, css, background }) => {
        const url = images.get(id)?.url;
        return [
          ...(background && url
            ? [{ css: uiModBackgroundCss(background, url), generated: true }]
            : []),
          ...(css ? [{ css, generated: false }] : []),
        ];
      }),
    );
  };

  const release = (id: string, image: ShownImage) => {
    image.controller.abort();
    if (image.url !== null) URL.revokeObjectURL(image.url);
    images.delete(id);
  };

  const sync = () => {
    const { environmentId, mods } = appAtomRegistry.get(styledUiModsAtom);
    for (const [id, image] of images) {
      if (mods.find((mod) => mod.id === id)?.background?.image !== image.image) {
        release(id, image);
      }
    }
    for (const { id, revision, background } of mods) {
      if (environmentId === null || !background || images.has(id)) continue;
      const image: ShownImage = {
        image: background.image,
        controller: new AbortController(),
        url: null,
      };
      images.set(id, image);
      const { signal } = image.controller;
      const finish = (url: string | null) => {
        if (signal.aborted) {
          if (url !== null) URL.revokeObjectURL(url);
          return;
        }
        if (url === null) {
          const timer = setTimeout(() => {
            release(id, image);
            sync();
          }, RETRY_DELAY_MS);
          signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
          return;
        }
        image.url = url;
        paint();
      };
      loadPublishedBackground(
        environmentId,
        { _tag: "ui-mod-background", modId: id, revision },
        signal,
      ).then(finish, () => finish(null));
    }
    paint();
  };

  const unsubscribe = subscribeAtomChanges(styledUiModsAtom, sync);
  sync();
  return () => {
    unsubscribe();
    for (const [id, image] of images) release(id, image);
    applyUiModCss([]);
  };
}
