import { raiseError } from "../../components/alerts/raiseError";
import { useT } from "../../i18n/react";
import type { ExtensionMarketplace } from "../../protocol";
import { useDaemon } from "../../store";

/** Reads a marketplace's catalogue again (`refresh_extension_marketplace`). The promise it returns always settles
 * well: a refusal is the error alert. */
export function useMarketplaceRefresh(): (marketplace: ExtensionMarketplace) => Promise<unknown> {
  const t = useT();
  const { request } = useDaemon();
  return (marketplace) =>
    request({ type: "refresh_extension_marketplace", marketplace: marketplace.id }).catch((error: unknown) => {
      raiseError(error, { title: t("settings.extensions.marketplace.refresh.failedTitle") });
    });
}
