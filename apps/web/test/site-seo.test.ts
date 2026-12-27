import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { LANGUAGES } from "@octoboard/ui/languages";
import { BINDING_LIFETIME, ENDED_BINDING_KEPT, GRANT_LIFETIME, IP_PAIRS, OCCURRENCE_KEPT, PHONE_SENDS, DAEMON_SENDS, PURGE_INTERVAL } from "../../push-worker/src/limits.mjs";
import { formatPrivacyDate } from "../seo/privacy-date.ts";
import { featureGroups, homeFeatures, homeSections, previewScenarios, privacyValues, remoteGuidePage } from "../seo/page-outline.ts";
import { renderRemoteRedirectPages, renderRetiredLocalePages } from "../seo/redirect-pages.ts";
import { readLocaleMessages, renderAgentFiles } from "../seo/agent-documents.ts";
import { downloadTabs, fallbackDownloads, type Downloads } from "../seo/downloads.ts";
import {
  buildJsonLd,
  isIndexedPage,
  localeCodeFromPath,
  locales,
  currentLocaleCode,
  retiredLocaleCodes,
  localizedPath,
  markdownFile,
  ogLocaleAlternates,
  pageKind,
  pagePaths,
  docsPages,
  docsPath,
  robotsTxt,
} from "../seo/site-seo.ts";

const siteUrl = "https://octoboard.dev/";
const appConfig = JSON.parse(readFileSync(new URL("../../../config/app.json", import.meta.url), "utf8"));
const repositoryUrl = "https://github.com/baijunjie/octoboard";
const releaseBase = `${repositoryUrl}/releases/download`;
const downloads: Downloads = {
  macos: `${releaseBase}/desktop-v1.2.3/Octoboard_1.2.3_universal.dmg`,
  windows: `${releaseBase}/desktop-v1.2.3/Octoboard_1.2.3_x64-setup.exe`,
  "windows-arm64": `${releaseBase}/desktop-v1.2.3/Octoboard_1.2.3_arm64-setup.exe`,
  "linux-x86_64": `${releaseBase}/desktop-v1.2.3/octoboardd_1.2.3_linux_x86_64.tar.gz`,
  "linux-aarch64": `${releaseBase}/desktop-v1.2.3/octoboardd_1.2.3_linux_aarch64.tar.gz`,
};

const englishPlatformStatuses = [
  ["macOS", "Desktop app"],
  ["Windows", "Desktop app"],
  ["Linux", "Server"],
  ["iOS", "TestFlight"],
  ["Android", "Planned"],
];
const englishPlatformLine = "macOS on Apple silicon and Intel · Windows on x64 · Linux server on x86_64 and aarch64";
const englishPlatformLineWithArm = englishPlatformLine.replace("Windows on x64", "Windows on x64 and arm64");

test("page paths keep the English home unprefixed and the other pages as sibling files", () => {
  for (const [path, kind, file] of [
    ["/", "home", "index.md"],
    ["/zh-CN/", "home", "zh-CN.md"],
    ["/privacy/", "privacy", "privacy.md"],
    ["/zh-TW/privacy/", "privacy", "zh-TW/privacy.md"],
    ["/download/", "download", "download.md"],
    ["/zh-CN/download/", "download", "zh-CN/download.md"],
  ] as const) {
    assert.equal(pageKind(path), kind, path);
    assert.equal(markdownFile(path), file, path);
  }
  for (const path of ["/zh/download/", "/remote/", "/download/macos/", "/404/", "/pr/"]) assert.equal(pageKind(path), "other", path);
  assert.equal(pageKind("/id/"), "home");
  assert.equal(localeCodeFromPath("/privacy/"), "en");
  assert.equal(localeCodeFromPath("/id/"), "id");
  assert.throws(() => markdownFile("/remote/"));
});

test("the feature wall groups keep distinct capabilities in reading order", () => {
  assert.deepEqual(homeSections.slice(0, 4).map(({ id }) => id), ["overview", "how-it-works", "product-preview", "benefits"]);
  assert.deepEqual(previewScenarios.map(({ id }) => id), ["questions", "reports", "collaboration", "overview", "parallel", "changes", "focus"]);
  assert.deepEqual(featureGroups.map(({ features }) => features), [
    ["crossProjectWork", "nativeProjectSessions", "sessionIntervention"],
    ["questions", "reports", "messageComposer"],
    ["parallel", "reviewChanges", "processMonitoring"],
    ["sharedMemory", "freshSession", "agentHandoff", "openAgentApp"],
    ["managedAccounts", "accountContinuity", "quotaScheduling", "usageMonitor", "startUsageWindows", "sharedConfiguration"],
    ["workspaceExtensions", "scheduledTasks", "keepAwake"],
  ]);
});

test("the docs link keeps the language's code, with English unprefixed", () => {
  assert.equal(docsPath("/", "en"), "/docs/");
  assert.equal(docsPath("/", "zh-CN"), "/docs/zh-CN/");
  assert.equal(docsPath("/octoboard/", "zh-TW"), "/octoboard/docs/zh-TW/");
  assert.equal(docsPath("/", "en", docsPages.linux), "/docs/install/linux/");
  assert.equal(docsPath("/octoboard/", "zh-CN", docsPages.remoteConnections), "/octoboard/docs/zh-CN/remote-connections/");
  assert.equal(docsPath(siteUrl, "ar", docsPages.macos), "https://octoboard.dev/docs/ar/install/macos/");
  assert.equal(docsPath("/", "ja", docsPages.chooseHowToConnect), "/docs/ja/choose-how-to-connect/");
});

test("each download tab and the remote guide link to a page the docs have in every language", () => {
  assert.deepEqual(downloadTabs.map((tab) => [tab.id, tab.docsPage]), [
    ["macos", "install/macos/"],
    ["windows", "install/windows/"],
    ["linux", "install/linux/"],
  ]);
  assert.equal(remoteGuidePage, "remote-connections/");
  const content = new URL("../../docs/src/content/docs/", import.meta.url);
  for (const locale of locales) {
    for (const page of Object.values(docsPages)) {
      const stem = `${locale.code === "en" ? "" : `${locale.code}/`}${page.replace(/\/$/, "")}`;
      const found = [".md", ".mdx"].some((extension) => existsSync(new URL(`${stem}${extension}`, content)));
      assert.ok(found, `${locale.code}: the docs have no ${page}`);
    }
  }
});

test("robots allows search, retrieval, and training", () => {
  const robots = robotsTxt(siteUrl);
  assert.match(robots, /^User-agent: \*\nAllow: \/\n/);
  assert.match(robots, /Content-Signal: search=yes, ai-input=yes, ai-train=yes/);
  assert.match(robots, /Content-Usage: train-ai=y/);
  assert.equal(robots.includes("Disallow"), false);
  assert.match(robots, /Sitemap: https:\/\/octoboard\.dev\/sitemap\.xml/);
  assert.match(robots, /Sitemap: https:\/\/octoboard\.dev\/docs\/sitemap-index\.xml/);
});

test("every page published under a retired Chinese code redirects to the same page under the language's tag", () => {
  const pages = renderRetiredLocalePages("/site/");
  const expected: Record<string, string> = {
    "zh/index.html": "/site/zh-CN/",
    "zh/privacy/index.html": "/site/zh-CN/privacy/",
    "zh/download/index.html": "/site/zh-CN/download/",
    "zh-Hant/index.html": "/site/zh-TW/",
    "zh-Hant/privacy/index.html": "/site/zh-TW/privacy/",
    "zh-Hant/download/index.html": "/site/zh-TW/download/",
  };
  assert.deepEqual(Object.keys(pages).sort(), Object.keys(expected).sort());
  for (const [path, target] of Object.entries(expected)) {
    assert.ok(pages[path].includes(`<meta http-equiv="refresh" content="0; url=${target}">`), path);
    assert.match(pages[path], /<meta name="robots" content="noindex, nofollow">/);
    // The script carries the query and fragment on to the new address, and the page names the language in English.
    assert.ok(pages[path].includes(`location.replace(${JSON.stringify(target)} + location.search + location.hash)`), path);
    assert.ok(pages[path].includes(`<a href="${target}">`), path);
    assert.equal(/\P{ASCII}/u.test(pages[path]), false, path);
  }
  assert.ok(pages["zh/index.html"].includes(">Simplified Chinese</a>"));
  assert.ok(pages["zh-Hant/index.html"].includes(">Traditional Chinese</a>"));
  assert.equal(currentLocaleCode("zh"), "zh-CN");
  assert.equal(currentLocaleCode("zh-Hant"), "zh-TW");
  assert.equal(currentLocaleCode("ja"), "ja");
});

test("a retired Chinese code maps to a current language's code and is never one itself", () => {
  assert.deepEqual({ ...retiredLocaleCodes }, { zh: "zh-CN", "zh-Hant": "zh-TW" });
  for (const [retired, current] of Object.entries(retiredLocaleCodes)) {
    assert.ok(locales.some((locale) => locale.code === current), current);
    assert.equal(locales.some((locale) => locale.code === retired), false, retired);
    assert.equal(currentLocaleCode(retired), current);
    assert.equal(currentLocaleCode(current), current);
    // A retired address is not a language's page: a path under it is English, and no page kind.
    assert.equal(localeCodeFromPath(`/${retired}/privacy/`), "en");
    assert.equal(pageKind(`/${retired}/privacy/`), "other");
  }
  // A code that is not retired, whether current, unknown or an object's own property name, comes back as it is.
  for (const code of ["en", "zh-CN", "zh-TW", "ja", "zh-Hans", "ZH", "", "constructor", "toString", "__proto__"]) {
    assert.equal(currentLocaleCode(code), code, JSON.stringify(code));
  }
});

test("each language's former remote connections address redirects to the docs guide in that language", () => {
  const pages = renderRemoteRedirectPages("/site/");
  assert.deepEqual(
    Object.keys(pages).sort(),
    [...locales.map(({ code }) => code), "zh", "zh-Hant"].map((code) => localizedPath(code, "remote/index.html")).sort(),
  );
  assert.ok(pages["zh/remote/index.html"].includes('url=/site/docs/zh-CN/remote-connections/"'));
  assert.ok(pages["zh-Hant/remote/index.html"].includes('url=/site/docs/zh-TW/remote-connections/"'));
  for (const { code } of locales) {
    const page = pages[localizedPath(code, "remote/index.html")];
    const target = docsPath("/site/", code, remoteGuidePage);
    assert.ok(page.includes(`<meta http-equiv="refresh" content="0; url=${target}">`), code);
    // The remote guide's fragments are dropped: the sections of the old page no longer exist.
    assert.ok(page.includes(`location.replace(${JSON.stringify(target)})`), code);
    assert.ok(page.includes(`<a href="${target}">`), code);
    assert.match(page, /<meta name="robots" content="noindex, nofollow">/);
    assert.equal(page.includes('rel="canonical"'), false);
  }
});

// The sitemap comes from @nuxtjs/sitemap, so it is checked on the generated output of a
// default-environment build (production origin, root base path).
const generatedSitemap = new URL("../.output/public/sitemap.xml", import.meta.url);

test(
  "the generated sitemap names every language once and links its stylesheet",
  {
    skip: !existsSync(generatedSitemap)
      ? "run pnpm --filter @octoboard/web build first"
      : false,
  },
  () => {
    const sitemap = readFileSync(generatedSitemap, "utf8");
    assert.match(sitemap, /<\?xml-stylesheet type="text\/xsl" href="[^"]*\/__sitemap__\/style\.xsl"\?>/);
    // The pages that ask not to be indexed are the ones the sitemap leaves out.
    const indexedPaths = pagePaths.filter((path) => isIndexedPage(pageKind(`/${path}`)));
    assert.equal(sitemap.match(/<url>/g)?.length, locales.length * indexedPaths.length);
    assert.equal(sitemap.includes("/privacy/"), false);
    assert.match(sitemap, /hreflang="zh-CN" href="https:\/\/octoboard\.dev\/zh-CN\/"/);
    assert.match(sitemap, /hreflang="zh-TW" href="https:\/\/octoboard\.dev\/zh-TW\/"/);
    assert.match(sitemap, /hreflang="x-default" href="https:\/\/octoboard\.dev\/"/);
    assert.equal(sitemap.includes("/zh/"), false);
    assert.equal(sitemap.includes("/zh-Hant/"), false);
    assert.equal(sitemap.includes("/404"), false);
    assert.match(sitemap, /<loc>https:\/\/octoboard\.dev\/download\/<\/loc>/);
    assert.match(sitemap, /<loc>https:\/\/octoboard\.dev\/zh-CN\/download\/<\/loc>/);
    assert.equal(sitemap.includes("/remote/"), false);
    for (const target of ["macos", "windows", "windows-arm64", "linux-x86_64", "linux-aarch64"]) {
      assert.equal(sitemap.includes(`/download/${target}/`), false);
    }
    assert.equal(sitemap.includes("install.sh"), false);
    for (const { code } of locales) {
      const path = localizedPath(code, "remote/index.html");
      const page = readFileSync(new URL(path, generatedSitemap), "utf8");
      assert.ok(page.includes(`url=${docsPath("/", code, remoteGuidePage)}"`), path);
    }
  },
);

test(
  "a page that asks not to be indexed says so in every language, and the other pages keep their canonical and alternates",
  {
    skip: !existsSync(generatedSitemap)
      ? "run pnpm --filter @octoboard/web build first"
      : false,
  },
  () => {
    const read = (path: string) => readFileSync(new URL(path, generatedSitemap), "utf8");
    for (const { code } of locales) {
      for (const path of pagePaths) {
        const kind = pageKind(`/${path}`);
        const file = localizedPath(code, `${path}index.html`);
        const page = read(file);
        if (isIndexedPage(kind)) {
          assert.equal(page.includes("noindex"), false, file);
          assert.match(page, /rel="canonical"/, file);
          assert.match(page, /hreflang="x-default"/, file);
          assert.match(page, /rel="alternate" type="text\/markdown"/, file);
          for (const link of page.match(/<link[^>]*hreflang="[^"]*"[^>]*>/g) ?? []) {
            assert.equal(link.includes("/privacy/"), false, `${file}: ${link}`);
          }
        } else {
          assert.match(page, /<meta name="robots" content="noindex, follow">/, file);
          assert.equal(page.includes('rel="canonical"'), false, file);
          assert.equal(page.includes("hreflang="), false, file);
          assert.equal(page.includes('type="text/markdown"'), false, file);
        }
      }
    }
  },
);

function assertDirectPrivacyDisclosure(text: string, language: string, source: string) {
  for (const term of ["direct.octoboard.dev", "STUN", "Cloudflare"]) {
    assert.ok(text.includes(term), `${source}: missing ${term}`);
  }
  const number = new Intl.NumberFormat(language);
  for (const duration of [24, 30]) {
    const digits = number.format(duration);
    assert.match(text, new RegExp(`(?<!\\p{Nd})${digits}(?!\\p{Nd})`, "u"), `${source}: missing ${digits}`);
  }
}

test(
  "the generated privacy pages disclose direct connections in order and number the tenth section 10",
  {
    skip: !existsSync(generatedSitemap)
      ? "run pnpm --filter @octoboard/web build first"
      : false,
  },
  () => {
    for (const { code, language } of locales) {
      const file = localizedPath(code, "privacy/index.html");
      const page = readFileSync(new URL(file, generatedSitemap), "utf8");
      const sections = [...page.matchAll(/<section\b[^>]*class="privacy-section"[^>]*>([\s\S]*?)<\/section>/g)]
        .map(([, section]) => section);
      assertDirectPrivacyDisclosure(sections[3] ?? "", language, file);
      assert.ok(sections[4]?.includes("push.octoboard.dev"), file);
      assert.match(sections[9] ?? "", /class="privacy-number"[^>]*>10<\//, file);
    }
  },
);

test(
  "the generated website shows the platform roles and license without the old beta notice",
  {
    skip: !existsSync(generatedSitemap)
      ? "run pnpm --filter @octoboard/web build first"
      : false,
  },
  () => {
    const home = readFileSync(new URL("index.html", generatedSitemap), "utf8");
    const platformLine = home.match(/<p\b[^>]*class="hero-note"[^>]*>([^<]*)<\/p>/)?.[1];
    assert.ok(platformLine === englishPlatformLine || platformLine === englishPlatformLineWithArm, platformLine);
    const platformList = home.match(/<ul\b[^>]*class="platform-list"[^>]*>([\s\S]*?)<\/ul>/)?.[1] ?? "";
    const statuses = [...platformList.matchAll(/<h4\b[^>]*>([^<]+)<\/h4>\s*<p\b[^>]*>([^<]+)<\/p>/g)]
      .map(([, name, status]) => [name, status]);
    assert.deepEqual(statuses, englishPlatformStatuses);
    assert.match(home, /<p\b[^>]*class="cta-note"[^>]*>MIT License<\/p>/);
    assert.doesNotMatch(home, /The macOS and Windows apps and the Linux server are in beta\./);

    for (const { code } of locales) {
      const file = localizedPath(code, "download/index.html");
      const download = readFileSync(new URL(file, generatedSitemap), "utf8");
      const heading = download.match(/<header\b[^>]*class="page-heading"[^>]*>([\s\S]*?)<\/header>/)?.[1] ?? "";
      assert.match(heading, /<h1\b/, file);
      assert.doesNotMatch(heading, /<p\b/, file);
    }
  },
);

test("each locale has a 1200 by 630 share image", () => {
  for (const locale of locales) {
    const bytes = readFileSync(
      new URL(`../public/og-image-${locale.code}.png`, import.meta.url),
    );
    assert.equal(bytes.readUInt32BE(16), 1200, locale.code);
    assert.equal(bytes.readUInt32BE(20), 630, locale.code);
  }
});

test("the site offers the application's languages, in its order, with each language at its tag", () => {
  assert.deepEqual(locales.map((locale) => locale.language), [...LANGUAGES]);
  assert.deepEqual(locales.filter((locale) => locale.dir).map((locale) => locale.code), ["ar"]);
  const chinese = locales.find((locale) => locale.language === "zh-CN");
  assert.equal(chinese?.code, "zh-CN");
  assert.equal(chinese?.ogLocale, "zh_CN");
  assert.equal(chinese?.file, "zh-CN.json");
  assert.equal(chinese?.name, "简体中文");
  const traditional = locales.find((locale) => locale.language === "zh-TW");
  assert.equal(traditional?.code, "zh-TW");
  assert.equal(traditional?.ogLocale, "zh_TW");
  assert.equal(traditional?.file, "zh-TW.json");
});

test("Open Graph locales use a territory, including Simplified Chinese", () => {
  assert.equal(locales.find((locale) => locale.code === "zh-CN")?.ogLocale, "zh_CN");
  assert.equal(locales.find((locale) => locale.code === "en")?.ogLocale, "en_US");
  assert.equal(ogLocaleAlternates("en").includes("en_US"), false);
  assert.equal(ogLocaleAlternates("en").length, locales.length - 1);
  for (const locale of locales) {
    assert.match(locale.ogLocale, /^[a-z]{2}_[A-Z]{2}$/);
  }
});

test("structured data points at the fixed download addresses without claiming an offer", () => {
  const homeGraph = buildJsonLd({
    page: "home",
    canonical: "https://octoboard.dev/ja/",
    websiteUrl: "https://octoboard.dev/ja/",
    language: "ja",
    title: "Octoboard",
    description: "Command center",
    siteName: "Octoboard",
    siteDescription: "Command center",
    origin: "https://octoboard.dev",
    siteUrl,
    operatorName: appConfig.author.name,
    contactEmail: "support@octoboard.dev",
    repositoryUrl: "https://github.com/baijunjie/octoboard",
    logoUrl: `${siteUrl}logo.png`,
    licenseUrl: "https://github.com/baijunjie/octoboard/blob/main/LICENSE",
    downloadUrls: [`${siteUrl}download/macos/`, `${siteUrl}download/linux-x86_64/`],
    languages: ["en", "zh-CN"],
    featureTitles: ["Coordinate"],
    questions: [{ question: "Where?", answer: "Locally." }],
  });
  const home = JSON.stringify(homeGraph);
  const app = (
    homeGraph["@graph"] as Array<Record<string, unknown>>
  ).find((node) => node["@type"] === "SoftwareApplication");
  assert.equal(app?.url, siteUrl);
  assert.equal(Object.hasOwn(app ?? {}, "featureList"), false);
  assert.equal(Object.hasOwn(app ?? {}, "description"), false);
  assert.match(home, /"@type":"FAQPage"/);
  assert.match(home, /"@type":"SoftwareApplication"/);
  assert.match(home, /"operatingSystem":"macOS, Windows, Linux"/);
  assert.deepEqual(app?.downloadUrl, [`${siteUrl}download/macos/`, `${siteUrl}download/linux-x86_64/`]);
  assert.equal(home.includes("offers"), false);
  assert.equal(home.includes("aggregateRating"), false);
  assert.equal(home.includes("installUrl"), false);

  const downloadPage = JSON.stringify(
    buildJsonLd({
      page: "download",
      canonical: `${siteUrl}download/`,
      websiteUrl: siteUrl,
      language: "en",
      title: "Download",
      description: "Download",
      siteName: "Octoboard",
      siteDescription: "Command center",
      origin: "https://octoboard.dev",
      siteUrl,
      operatorName: appConfig.author.name,
      contactEmail: "support@octoboard.dev",
      repositoryUrl: "https://github.com/baijunjie/octoboard",
      logoUrl: `${siteUrl}logo.png`,
      licenseUrl: "https://github.com/baijunjie/octoboard/blob/main/LICENSE",
      downloadUrls: [`${siteUrl}download/windows/`],
      languages: ["en"],
      featureTitles: [],
      questions: [],
    }),
  );
  assert.match(downloadPage, /"@type":"WebPage"/);
  assert.match(downloadPage, /"@type":"SoftwareApplication"/);
  assert.match(downloadPage, /"downloadUrl":\["https:\/\/octoboard\.dev\/download\/windows\/"\]/);
  assert.equal(downloadPage.includes("FAQPage"), false);

  const privacy = JSON.stringify(
    buildJsonLd({
      page: "privacy",
      canonical: `${siteUrl}privacy/`,
      websiteUrl: siteUrl,
      language: "en",
      title: "Privacy",
      description: "Privacy",
      siteName: "Octoboard",
      siteDescription: "Command center",
      origin: "https://octoboard.dev",
      siteUrl,
      operatorName: appConfig.author.name,
      contactEmail: "support@octoboard.dev",
      repositoryUrl: "https://github.com/baijunjie/octoboard",
      logoUrl: `${siteUrl}logo.png`,
      licenseUrl: "https://github.com/baijunjie/octoboard/blob/main/LICENSE",
      downloadUrls: [],
      languages: ["en"],
      featureTitles: [],
      questions: [],
    }),
  );
  assert.match(privacy, /"@type":"WebPage"/);
  assert.equal(privacy.includes("FAQPage"), false);
  assert.equal(privacy.includes("SoftwareApplication"), false);
});

test("agent documents follow the pages and carry the download and install information", async () => {
  const messages = await readLocaleMessages(
    fileURLToPath(new URL("../i18n/locales/", import.meta.url)),
  );
  const files = renderAgentFiles({
    siteUrl,
    appName: "Octoboard",
    operatorName: appConfig.author.name,
    contactEmail: "support@octoboard.dev",
    repositoryUrl,
    downloads,
    messages,
  });
  const home = files["index.md"];
  const llms = files["llms.txt"];
  assert.match(home, /Canonical: https:\/\/octoboard\.dev\//);
  assert.ok(home.split("\n").includes(englishPlatformLineWithArm));
  assert.match(home, /\nMIT License\n$/);
  assert.doesNotMatch(home, /The macOS and Windows apps and the Linux server are in beta\./);
  for (const [name, status] of englishPlatformStatuses) {
    assert.ok(home.split("\n").includes(`- ${name}: ${status}`), name);
    assert.ok(llms.split("\n").includes(`${name}: ${status}`), name);
  }
  assert.ok(home.includes("[Download](https://octoboard.dev/download.md)"));
  const page = files["download.md"];
  assert.match(page, /Canonical: https:\/\/octoboard\.dev\/download\//);
  assert.ok(page.includes(`[Download for macOS](${downloads.macos})`));
  assert.ok(page.includes(`[Download for Windows](${downloads.windows})`));
  assert.ok(page.includes(`[Download for Windows on Arm](${downloads["windows-arm64"]})`));
  assert.match(page, /For Windows 11 on Arm, download the arm64 installer below\./);
  assert.equal(page.includes("the x64 app runs under emulation"), false);
  assert.ok(page.includes("curl --proto '=https' --tlsv1.2 -fsSL https://octoboard.dev/install.sh | sh"));
  assert.ok(page.includes(`[x86_64 archive](${downloads["linux-x86_64"]})`));
  assert.ok(page.includes(`[aarch64 archive](${downloads["linux-aarch64"]})`));
  assert.ok(page.includes("[All releases](https://github.com/baijunjie/octoboard/releases)"));
  assert.match(page, /macOS 11 or later/);
  // The steps and troubleshooting are in the docs; the download page links to them.
  for (const moved of ["octoboardd start", "enable-linger", "--service", "Run anyway", "for your user account only", "Git for Windows"]) {
    assert.equal(page.includes(moved), false, `the download page no longer carries ${moved}`);
  }
  for (const system of ["macos", "windows", "linux"]) {
    assert.ok(page.includes(`[Read the installation guide](https://octoboard.dev/docs/install/${system}/)`), system);
  }
  assert.equal(home.includes("x64-setup.exe"), false);
  assert.match(home, /The app is free and open source under the MIT License\./);
  assert.equal(home.includes("Awaiting instructions"), false);
  assert.match(home, /Do I need to set up my projects and CLI configuration again\?/);
  assert.equal(home.includes("What is Octoboard useful for?"), false);
  for (const locale of locales) {
    const body = files[markdownFile(locale.code === "en" ? "/" : `/${locale.code}/`)];
    const catalog = messages[locale.code];
    const download = files[markdownFile(locale.code === "en" ? "/download/" : `/${locale.code}/download/`)];
    assert.equal(download.split("\n\n")[2], "## macOS", `${locale.code}: first download section`);
    for (const key of ["downloadMacosRequirements", "downloadWindowsArmRequirements"]) {
      assert.ok(download.includes(catalog[key]), `${locale.code}: missing requirements: ${key}`);
    }
    const linux = [
      `## ${catalog.downloadLinuxTitle}`,
      `### ${catalog.downloadInstallStep}`,
      "```sh\ncurl --proto '=https' --tlsv1.2 -fsSL https://octoboard.dev/install.sh | sh\n```",
      catalog.downloadArchivesLabel,
      `[${catalog.downloadGuideLink}](${docsPath(siteUrl, locale.code, docsPages.linux)})`,
    ];
    let previousPart = -1;
    for (const part of linux) {
      const position = download.indexOf(part);
      assert.ok(position > previousPart, `${locale.code}: missing or reordered Linux part: ${part}`);
      previousPart = position;
    }
    for (const tab of downloadTabs) {
      const guide = `[${catalog.downloadGuideLink}](${docsPath(siteUrl, locale.code, tab.docsPage)})`;
      assert.ok(download.includes(guide), `${locale.code}: ${tab.id} installation guide`);
    }
    for (const [key, value] of Object.entries(catalog)) {
      if (!/^faq.+(Question|Answer)$/.test(key)) continue;
      assert.ok(body.includes(value.replaceAll("{appName}", "Octoboard")), `${locale.code}: missing ${key}`);
    }
    assert.ok(body.includes(catalog.platformsIntroduction));
    const lines = body.split("\n");
    assert.ok(lines.includes(catalog.heroPlatformsWindowsArm), locale.code);
    assert.ok(lines.includes(`- macOS: ${catalog.platformsDesktopStatus}`), locale.code);
    assert.ok(lines.includes(`- Windows: ${catalog.platformsDesktopStatus}`), locale.code);
    assert.ok(lines.includes(`- Linux: ${catalog.platformsServerStatus}`), locale.code);
    assert.ok(body.endsWith(`\n${catalog.ctaNote}\n`), locale.code);
    assert.ok(body.includes("- iOS: TestFlight"));
    assert.ok(body.includes(`- Android: ${catalog.remoteBadge}`));
    const privacy = files[markdownFile(locale.code === "en" ? "/privacy/" : `/${locale.code}/privacy/`)];
    assert.ok(privacy.includes(formatPrivacyDate(locale.language)));
    assert.ok(privacy.includes(catalog.privacyWebsiteConsentBody));
    assert.ok(privacy.includes(catalog.privacyRemoteHostsBody));
    assert.ok(privacy.includes(catalog.privacyMobileBody));
    assert.ok(privacy.includes("push.octoboard.dev"));
    const mobileHeading = `## ${catalog.privacyMobileTitle}\n`;
    const directHeading = `## ${catalog.privacyDirectTitle}\n`;
    const pushHeading = `## ${catalog.privacyPushTitle}\n`;
    const mobileStart = privacy.indexOf(mobileHeading);
    const directStart = privacy.indexOf(directHeading);
    const pushStart = privacy.indexOf(pushHeading);
    assert.ok(mobileStart >= 0 && mobileStart < directStart && directStart < pushStart, locale.code);
    const direct = privacy.slice(directStart, pushStart);
    assertDirectPrivacyDisclosure(direct, locale.language, locale.code);
    const values: Record<string, string> = privacyValues(locale.language);
    for (const key of ["privacyDirectBody", "privacyPushBody", "privacyRetentionBody"]) {
      const paragraphs = catalog[key].replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match);
      assert.doesNotMatch(paragraphs, /[{}]/);
      assert.ok(privacy.includes(paragraphs), `${locale.code}: missing ${key}`);
    }
    assert.ok(privacy.includes(catalog.privacyRetentionTitle));
    const guide = docsPath(siteUrl, locale.code, remoteGuidePage);
    assert.ok(body.includes(`[${catalog.remoteGuideLink}](${guide})`), locale.code);
    assert.ok(download.includes(`[${catalog.downloadSshGuideLink}](${guide})`), locale.code);
    assert.equal(download.includes(`[${catalog.remoteGuideLink}](`), false, locale.code);
    const scenes = previewScenarios.map(({ label }) => catalog[label]).join(" · ");
    assert.ok(body.split("\n").includes(scenes), `${locale.code}: missing or reordered preview scenes`);
    const headings = [
      "coordinationGoalTitle",
      "previewTitle",
      "featureWallTitle",
      ...featureGroups.flatMap((group) => [group.key, ...group.features.map((key) => `${key}FeatureTitle`)]),
      "remoteTitle",
      "developerTitle",
      "developerShiftTitle",
      "developerContextTitle",
      "developerQualityTitle",
      "localTitle",
      "platformsTitle",
      "faqTitle",
    ].map((key) => catalog[key].replaceAll("\n", " ").replace("{appName}", "Octoboard"));
    // Scene labels can also be feature titles. Only a heading counts toward the reading order.
    const published = Array.from(body.matchAll(/^#{2,4} (.+)$/gm), (match) => match[1]);
    let previous = -1;
    for (const title of headings) {
      const position = published.indexOf(title, previous + 1);
      assert.ok(position > previous, `${locale.code}: missing or reordered ${title}`);
      previous = position;
    }
    for (const key of [
      "featureWallDescription", ...homeFeatures.map(({ key }) => `${key}FeatureDescription`),
      "developerIntro", "developerShiftBody", "developerContextBody", "developerQualityBody",
      "terminalPhilosophy", "developerPurpose", "developerInvitation", "developerByline",
    ]) {
      const text = catalog[key]
        .replaceAll("{appName}", "Octoboard")
        .replaceAll("{operatorName}", appConfig.author.name);
      assert.equal(body.split(text).length - 1, 1, `${locale.code}: ${key} must appear once`);
    }
  }
  for (const { key } of homeFeatures) {
    const feature = messages.en[`${key}FeatureDescription`].replaceAll("{appName}", "Octoboard");
    assert.equal(llms.split(feature).length - 1, 1, `${key} appears once in llms.txt`);
  }
  assert.equal(home.includes("Replay workflow"), false);
  assert.match(files["privacy.md"], /GitHub privacy statement/);
  assert.match(files["privacy.md"], /“Analytics settings” in the site footer/);
  assert.equal(Object.keys(files).some((name) => /(^|\/)remote\.md$/.test(name)), false);
  assert.match(files["ja.md"], /Canonical: https:\/\/octoboard\.dev\/ja\//);
  assert.match(llms, /Support: support@octoboard\.dev/);
  assert.match(llms, /https:\/\/octoboard\.dev\/index\.md/);
  assert.match(llms, /https:\/\/octoboard\.dev\/ja\.md/);
  assert.ok(llms.split("\n").includes(englishPlatformLineWithArm));
  assert.match(llms, /See the download page for macOS, Windows and Linux requirements and installation guides\./);
  assert.equal(llms.includes("installation steps for each system are on the download page"), false);
  assert.ok(llms.includes("curl --proto '=https' --tlsv1.2 -fsSL https://octoboard.dev/install.sh | sh"));
  assert.ok(llms.includes(downloads["linux-aarch64"]));
  assert.ok(llms.includes("[Read the installation guide](https://octoboard.dev/docs/install/linux/)"));
  assert.ok(llms.includes("[Read the SSH connection guide](https://octoboard.dev/docs/remote-connections/)"));
  assert.ok(llms.includes("[Read the installation guide](https://octoboard.dev/docs/install/macos/)"));
  assert.ok(llms.includes("[Read the installation guide](https://octoboard.dev/docs/install/windows/)"));
  assert.ok(
    llms.includes(
      `[Download for Windows](${downloads.windows})\n- [Download for Windows on Arm](${downloads["windows-arm64"]})\n- [Read the installation guide](https://octoboard.dev/docs/install/windows/)`,
    ),
  );
  // Each app's guide follows its own download link, ahead of the next app's.
  assert.ok(
    llms.includes(
      `(${downloads.macos})\n- [Read the installation guide](https://octoboard.dev/docs/install/macos/)\n- [Download for Windows]`,
    ),
  );
  assert.ok(llms.includes("[Docs](https://octoboard.dev/docs/)"));
  assert.match(llms, /\[All releases\]\(https:\/\/github\.com\/baijunjie\/octoboard\/releases\)/);
  assert.match(llms, /\[all languages\]\(https:\/\/octoboard\.dev\/llms-full\.txt\)/);
  assert.match(files["sitemap.md"], /https:\/\/octoboard\.dev\/zh-CN\/privacy\.md/);
  assert.equal(files["sitemap.md"].includes("remote.md"), false);
  assert.equal(llms.includes("remote.md"), false);
  const sections = files["sitemap.md"].match(/^## .+$/gm) ?? [];
  assert.deepEqual(sections, ["## Root", ...locales.filter((locale) => locale.code !== "en").map((locale) => `## ${locale.code}`).sort()]);
  assert.match(files["sitemap.md"], /## Root\n- \[[^\n]+\]\(https:\/\/octoboard\.dev\/index\.md\)\n- \[[^\n]+\]\(https:\/\/octoboard\.dev\/download\.md\)\n- \[[^\n]+\]\(https:\/\/octoboard\.dev\/privacy\.md\)/);
  assert.match(
    files["llms-full.txt"],
    /\*\*Source:\*\* https:\/\/octoboard\.dev\/privacy\//,
  );
  for (const [name, body] of Object.entries(files)) {
    assert.equal(body.includes("{"), false, name);
  }
});

test("agent documents name Windows on arm64 only once a release carries its installer", async () => {
  const messages = await readLocaleMessages(
    fileURLToPath(new URL("../i18n/locales/", import.meta.url)),
  );
  const files = renderAgentFiles({
    siteUrl,
    appName: "Octoboard",
    operatorName: appConfig.author.name,
    contactEmail: "support@octoboard.dev",
    repositoryUrl,
    downloads: { ...downloads, "windows-arm64": `${repositoryUrl}/releases` },
    messages,
  });
  for (const name of ["index.md", "llms.txt"]) {
    const lines = files[name].split("\n");
    assert.ok(lines.includes(englishPlatformLine), name);
    assert.equal(lines.includes(englishPlatformLineWithArm), false, name);
  }
});

test("agent entry links resolve and language bundles contain only their own pages", async () => {
  const messages = await readLocaleMessages(
    fileURLToPath(new URL("../i18n/locales/", import.meta.url)),
  );
  for (const siteUrl of ["https://octoboard.dev/", "https://example.com/product/"]) {
    const files = renderAgentFiles({
      siteUrl,
      appName: "Octoboard",
      operatorName: appConfig.author.name,
      contactEmail: "support@octoboard.dev",
      repositoryUrl,
      downloads: siteUrl === "https://octoboard.dev/" ? downloads : fallbackDownloads(repositoryUrl),
      messages,
    });
    const linkTargets = Array.from(files["llms.txt"].matchAll(/\]\((https?:\/\/[^)\s]+)\)/g), ([, href]) => href);
    assert.equal(new Set(linkTargets).size, linkTargets.length, `${siteUrl}: unique llms.txt links, including release fallbacks`);
    assert.equal((files["llms-full.txt"].match(/\*\*Source:\*\*/g) ?? []).length, locales.length * pagePaths.length);
    for (const locale of locales) {
      const file = `llms-full-${locale.code}.txt`;
      assert.ok(files["llms.txt"].includes(`${siteUrl}${file}`), file);
      const bundle = files[file];
      assert.equal((bundle.match(/\*\*Source:\*\*/g) ?? []).length, pagePaths.length, file);
      const prefix = locale.code === "en" ? "" : `${locale.code}/`;
      for (const path of pagePaths) {
        assert.ok(bundle.includes(`**Source:** ${siteUrl}${prefix}${path}\n`), file);
        assert.ok(bundle.includes(files[markdownFile(`/${prefix}${path}`)].trim()), file);
      }
      const catalog = messages[locale.code];
      assert.ok(bundle.includes(catalog.appSeoSummary), file);
      for (const name of ["Claude Code", "Codex"]) {
        assert.ok(catalog.codingAgentsSeoTitle.includes(name), `${locale.code}: ${name}`);
      }
      for (const name of ["Claude Code", "Codex", "Grok Build", "Antigravity CLI", "GitHub Copilot CLI", "OpenCode", "Qwen Code", "Pi", "macOS", "Windows"]) {
        assert.ok(catalog.appSeoSummary.includes(name), `${locale.code}: ${name}`);
      }
    }
    for (const [file, body] of Object.entries(files)) {
      for (const match of body.matchAll(/\]\((https:\/\/[^)]+\.(?:md|txt))\)/g)) {
        const href = match[1];
        if (href.startsWith(siteUrl)) {
          assert.ok(Object.hasOwn(files, href.slice(siteUrl.length)), `${file}: broken link ${href}`);
        }
      }
    }
  }
});

test("privacy retention periods match the push service", () => {
  const { days, hours, minutes } = privacyValues("en");
  assert.equal(Number(days) * 86400, BINDING_LIFETIME);
  assert.equal(Number(days) * 86400, ENDED_BINDING_KEPT);
  assert.equal(Number(minutes) * 60, GRANT_LIFETIME);
  assert.equal(Number(hours) * 3600, OCCURRENCE_KEPT);
  for (const limit of [IP_PAIRS, PHONE_SENDS, DAEMON_SENDS]) {
    assert.equal(Number(hours) * 3600, limit.window);
  }
  assert.equal(PURGE_INTERVAL, 3600);
});

test("the policy revision date stays on December 28 across time zones", () => {
  const previous = process.env.TZ;
  try {
    for (const zone of ["Pacific/Honolulu", "Asia/Tokyo", "UTC"]) {
      process.env.TZ = zone;
      assert.equal(formatPrivacyDate("en"), "December 28, 2026");
      assert.equal(formatPrivacyDate("zh-CN"), "2026年12月28日");
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
