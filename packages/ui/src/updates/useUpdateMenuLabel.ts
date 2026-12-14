import { sameKey, type KeyOf, type Translate } from "../i18n/catalog";
import { isolate } from "../i18n/isolate";
import { useT } from "../i18n/react";
import { useUpdateSelector } from "./UpdatesProvider";
import type { UpdateState } from "./updateStore";

/** The menu bar icon's update entry for `state`: what is installed or downloading, a known newer version, and with
 * nothing newer found the version running, once the shell has said. `keyOf` is the menu's own wording of the entries.
 * The gallery's tray flyout words its line with it too, so the two cannot drift. */
export function updateMenuLabel(t: Translate, state: Pick<UpdateState, "phase" | "update" | "currentVersion">, keyOf: KeyOf = sameKey): string {
  if (state.phase === "installed") return t("settings.updates.version.label");
  if (state.phase === "downloading") return t(keyOf("updates.notice.downloading"), { version: isolate(state.update?.version ?? "") });
  if (state.update) return t(keyOf("statusItem.updateAvailable"), { version: isolate(state.update.version) });
  if (state.currentVersion) return t(keyOf("statusItem.updatesCheckVersion"), { version: isolate(state.currentVersion) });
  return t(keyOf("settings.updates.check"));
}

/** `updateMenuLabel` for the update state this window follows, even when the window's notice is hidden. Progress
 * ticks leave the label unchanged, so they do not render the caller or rebuild the native menu. `keyOf` should keep its
 * identity across renders. */
export function useUpdateMenuLabel(keyOf: KeyOf = sameKey): string | undefined {
  const t = useT();
  return useUpdateSelector((state) => updateMenuLabel(t, state, keyOf));
}
