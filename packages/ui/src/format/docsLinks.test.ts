import { expect, it } from "vitest";

import { appConfig } from "../appConfig";
import { DOCS_LINKS, docsUrl } from "./docsLinks";
import { LANGUAGES } from "../i18n/languages";

it("addresses an English page with no language prefix and any other language under its tag", () => {
  expect(docsUrl(appConfig.websiteUrl, "en", DOCS_LINKS.connectOverSsh)).toBe(`${appConfig.websiteUrl}/docs/remote-connections/`);
  expect(docsUrl(appConfig.websiteUrl, "ja", DOCS_LINKS.connectOverSsh)).toBe(`${appConfig.websiteUrl}/docs/ja/remote-connections/`);
  expect(docsUrl(appConfig.websiteUrl, "zh-CN", DOCS_LINKS.connectOverSsh)).toBe(`${appConfig.websiteUrl}/docs/zh-CN/remote-connections/`);
});

it("adds a section's language independent anchor", () => {
  expect(docsUrl(appConfig.websiteUrl, "en", DOCS_LINKS.fromAnotherNetwork)).toBe(`${appConfig.websiteUrl}/docs/remote-connections/#from-another-network`);
  expect(docsUrl(appConfig.websiteUrl, "ko", DOCS_LINKS.turnOffPasswordSignIn)).toBe(`${appConfig.websiteUrl}/docs/ko/remote-connections/#turn-off-password-sign-in`);
});

it("has an address for every language the application offers, under that language's own tag", () => {
  expect(LANGUAGES).toHaveLength(17);
  for (const language of LANGUAGES) {
    const prefix = language === "en" ? "" : `${language}/`;
    expect(docsUrl(appConfig.websiteUrl, language, DOCS_LINKS.connectOverSsh)).toBe(`${appConfig.websiteUrl}/docs/${prefix}remote-connections/`);
  }
});
