// The case table of a session's context use (`context-usage-cases.json`): for each case's context, what the desktop
// window makes of it, from `packages/ui/src/sessions/contextUsage.ts`. The app's port (`SessionContextUsage`) runs the
// same table in a Swift test (`SessionContextUsageTests`), and `context-usage-cases.test.mjs` holds the committed table
// to a fresh run, so a change to the desktop fails until the table, and with it the app, follows.
//
// Each case gives a `name`, the `context` as the daemon sends it and, from the desktop, `expected`: null where nothing
// is shown, else the `tokens` and the `window` (`size`, `percent`, `remaining`, `level`), null without a limit. A case
// where the app does otherwise on purpose gives the app's whole result in `ios`, with the reason in `difference`.
// Regenerating keeps both.
//
// Regenerate with `pnpm --filter @octoboard/ios generate:context-usage-cases` after adding a case.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const TABLE = fileURLToPath(new URL("./context-usage-cases.json", import.meta.url));
// Run with every module it imports, which the verify scope derives from it (`IOS_CONTEXT_USAGE`).
const usageModule = fileURLToPath(new URL("../../../packages/ui/src/sessions/contextUsage.ts", import.meta.url));
const uiDir = path.resolve(path.dirname(usageModule), "../..");

/** `table` with each case's desktop result run afresh, its name, context and app result kept. */
export async function regenerate(table) {
  const { runnerImport } = await import("vite");
  const { module } = await runnerImport(usageModule, { configFile: false, root: uiDir, mode: "production", logLevel: "error" });
  const { hasVisibleContext, contextWindowUsage } = module;
  const cases = table.cases.map(({ name, context, ios, difference }) => ({
    name,
    context,
    expected: hasVisibleContext(context) ? { tokens: context.tokens, window: contextWindowUsage(context) ?? null } : null,
    ...(ios !== undefined ? { ios, difference } : {}),
  }));
  return { ...table, cases };
}

/** The table as committed: a case to a line. */
export const format = (table) =>
  `{\n  "description": ${JSON.stringify(table.description)},\n  "cases": [\n${table.cases.map((entry) => `    ${JSON.stringify(entry)}`).join(",\n")}\n  ]\n}\n`;

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  writeFileSync(TABLE, format(await regenerate(JSON.parse(readFileSync(TABLE, "utf8")))));
  process.exit(0);
}
