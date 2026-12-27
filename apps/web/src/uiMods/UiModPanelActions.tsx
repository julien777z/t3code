import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { textDirection } from "@t3tools/shared/textDirection";
import { BlocksIcon } from "lucide-react";

import { MenuItem } from "../components/ui/menu";
import { useShownUiMods } from "./uiModState";

/** Entries that open mod panels, for the right panel's add menu and its empty state. */
export function UiModPanelActions(props: {
  readonly environmentId: EnvironmentId | null;
  readonly variant: "menu" | "launcher";
  readonly onOpen: (mod: { id: string; title: string }) => void;
}) {
  const mods = useShownUiMods(props.environmentId);
  return mods.map(({ id, panel }) => {
    if (!panel) return null;
    const open = () => props.onOpen({ id, title: panel.title });
    const label = (
      <span className="min-w-0 flex-1 truncate" dir={textDirection(panel.title)}>
        {panel.title}
      </span>
    );
    return props.variant === "menu" ? (
      <MenuItem key={id} onClick={open}>
        <BlocksIcon />
        {label}
      </MenuItem>
    ) : (
      <button
        key={id}
        type="button"
        onClick={open}
        className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-2.5 text-left text-sm transition-colors hover:bg-accent/60"
      >
        <BlocksIcon className="size-4 shrink-0 text-muted-foreground" />
        {label}
      </button>
    );
  });
}
