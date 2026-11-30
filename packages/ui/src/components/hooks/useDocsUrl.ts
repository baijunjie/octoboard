import { appConfig } from "../../appConfig";
import { docsUrl } from "../../format/docsLinks";
import { useCurrentLanguage } from "../../i18n/react";

/** The address of the documentation page or section `link` (one of `DOCS_LINKS`) in the language the UI renders. */
export function useDocsUrl(link: { page: string; anchor?: string }): string {
  return docsUrl(appConfig.websiteUrl, useCurrentLanguage(), link);
}
