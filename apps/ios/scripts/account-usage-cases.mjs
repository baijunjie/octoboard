// The case table of an account's usage in a picker (`account-usage-cases.json`): for each case's reading, what the
// desktop window draws and says of it, from `packages/ui/src/quota/accountUsage.tsx` and `accounts/quotaFormat.ts`. The
// app's port (`AccountUsage`, `Localizer.usageSummary`) runs the same table in Swift tests (`AccountUsageTests`,
// `AccountUsageWordingTests`), and `account-usage-cases.test.mjs` holds the committed table to a fresh run, so a change to
// the desktop fails until the table, and with it the app, follows.
//
// The table gives the time every case is read at (`now`) and, in a case, its `name`, the `naming` its provider serves for
// its windows (`ProviderInfo.quota_windows`), the `quota` as the daemon sends it (null for an account not read yet) and,
// from the desktop, `expected`: null for an account with no bar at all, else the `main` and `thin` bars (`kind` and the
// whole percent `remaining`, null for none, both null for an empty track), whether it is drawn as `usedUp`, and the
// presence of a summary for assistive technology (`hasSummary`).
//
// Regenerate with `pnpm --filter @octoboard/ios generate:account-usage-cases` after adding a case.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const TABLE = fileURLToPath(new URL("./account-usage-cases.json", import.meta.url));
// Run with every module they import, which the verify scope derives from them (`IOS_ACCOUNT_USAGE`).
const entry = fileURLToPath(new URL("./account-usage-port.ts", import.meta.url));
const uiDir = fileURLToPath(new URL("../../../packages/ui", import.meta.url));
const uiRequire = createRequire(path.join(uiDir, "package.json"));

/** The tracks of a rendered `AccountUsageBar`, main one first: the percent each is filled to, null for an empty one. */
function tracks(markup) {
  return markup.split("quota-bar-track ").slice(1).map((track) => {
    const width = /style="width:([\d.]+)%"/.exec(track);
    return width ? Number(width[1]) : null;
  });
}

/** `table` with each case's desktop result run afresh, its name, naming and reading kept. */
export async function regenerate(table) {
  const { runnerImport } = await import("vite");
  const { module } = await runnerImport(entry, { configFile: false, root: uiDir, mode: "production", logLevel: "error" });
  const { renderToStaticMarkup } = await import(pathToFileURL(uiRequire.resolve("react-dom/server")).href);
  const { accountUsage, exhaustedQuotaWindow, translatorFor, usageBarLayers } = module;
  const t = translatorFor("en");
  const { now } = table;
  const cases = table.cases.map(({ name, naming, quota }) => {
    const agent = "claude";
    const reading = quota ? { agent, ...quota } : undefined;
    const providers = [{ id: agent, quota_windows: naming }];
    const usage = accountUsage(t, providers, agent, reading, exhaustedQuotaWindow(reading, now), now);
    if (!usage.icon) return { name, naming, quota, expected: null };
    // How far each bar is filled is read off the rendered one; its markup does not name the windows, which come from the
    // rule it draws them by.
    const [main, thin] = tracks(renderToStaticMarkup(usage.icon));
    const layers = usageBarLayers(reading?.windows ?? []);
    const bar = (remaining, window) => (remaining == null ? null : { kind: window.kind, remaining });
    const { usedUp } = usage.icon.props;
    return { name, naming, quota, expected: { main: bar(main, layers?.main), thin: bar(thin, layers?.thin), usedUp, hasSummary: Boolean(usage.detail) } };
  });
  return { ...table, cases };
}

/** The table as committed: a case to a line. */
export const format = (table) =>
  `{\n  "description": ${JSON.stringify(table.description)},\n  "now": ${table.now},\n  "cases": [\n${table.cases.map((entry) => `    ${JSON.stringify(entry)}`).join(",\n")}\n  ]\n}\n`;

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  writeFileSync(TABLE, format(await regenerate(JSON.parse(readFileSync(TABLE, "utf8")))));
  process.exit(0);
}
