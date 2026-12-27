import { createFileRoute } from "@tanstack/react-router";
import { UiModsSettings } from "../components/settings/UiModsSettings";

export const Route = createFileRoute("/_chat/settings/mods")({ component: UiModsSettings });
