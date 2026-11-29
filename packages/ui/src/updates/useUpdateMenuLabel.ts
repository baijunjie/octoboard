import { isolate } from "../i18n/isolate";
import { useT } from "../i18n/react";
import { usePlatform } from "../platform/react";
import { useUpdateSelector } from "./UpdatesProvider";

/** The menu entry follows update availability even when the window's notice is hidden. Progress ticks leave the
 * label unchanged, so they do not render the caller or rebuild the native menu. */
export function useUpdateMenuLabel(): string | undefined {
  const t = useT();
  const macos = usePlatform().host.os === "macos";
  return useUpdateSelector((state) => {
    if (state.phase === "installed") return t("settings.updates.version.label");
    if (state.phase === "downloading") return t(macos ? "statusItem.macos.downloading" : "updates.notice.downloading", { version: isolate(state.update?.version ?? "") });
    if (state.update) return t(macos ? "statusItem.macos.updateAvailable" : "statusItem.updateAvailable", { version: isolate(state.update.version) });
    return t(macos ? "statusItem.macos.updatesCheck" : "settings.updates.check");
  });
}
