import { sameKey, type KeyOf } from "../i18n/catalog";
import { isolate } from "../i18n/isolate";
import { useT } from "../i18n/react";
import { useUpdateSelector } from "./UpdatesProvider";

/** The menu entry follows update availability even when the window's notice is hidden. Progress ticks leave the
 * label unchanged, so they do not render the caller or rebuild the native menu. `keyOf` is the menu's own wording of
 * the entries, which should keep its identity across renders. */
export function useUpdateMenuLabel(keyOf: KeyOf = sameKey): string | undefined {
  const t = useT();
  return useUpdateSelector((state) => {
    if (state.phase === "installed") return t("settings.updates.version.label");
    if (state.phase === "downloading") return t(keyOf("updates.notice.downloading"), { version: isolate(state.update?.version ?? "") });
    if (state.update) return t(keyOf("statusItem.updateAvailable"), { version: isolate(state.update.version) });
    return t(keyOf("settings.updates.check"));
  });
}
