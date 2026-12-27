import type { Language } from "../i18n/languages";

// This module imports nothing the docs site's own test (`apps/docs/src/docsLinks.test.ts`) cannot load under Node, so
// it takes the website's address as an argument (`useDocsUrl` gives it `appConfig.websiteUrl`), and English is spelled
// `"en"` here (the test holds it to `FALLBACK_LANGUAGE`).

/** The documentation guides and sections the application links to. A section's anchor is language independent: every
 * translation of the guide carries it as an element before the heading (the English heading's own slug is the same),
 * since a translated heading's slug is not known here. */
export const DOCS_LINKS = {
  directPrivacy: { page: "remote-connections", anchor: "direct-connection" },
  connectOverSsh: { page: "remote-connections" },
  fromAnotherNetwork: { page: "remote-connections", anchor: "from-another-network" },
  turnOffPasswordSignIn: { page: "remote-connections", anchor: "turn-off-password-sign-in" },
} as const satisfies Record<string, { page: string; anchor?: string }>;

/** The address of a documentation page in `language`: `/docs/<page>/` in English and `/docs/<tag>/<page>/` in the
 * others, under `websiteUrl`. */
export function docsUrl(websiteUrl: string, language: Language, link: { page: string; anchor?: string }): string {
  const prefix = language === "en" ? "" : `${language}/`;
  return `${websiteUrl}/docs/${prefix}${link.page}/${link.anchor ? `#${link.anchor}` : ""}`;
}
