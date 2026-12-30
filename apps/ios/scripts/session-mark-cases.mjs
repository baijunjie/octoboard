// Generates the session agent tooltip's model and effort cases from the desktop's own presentation rules.
// SessionMarkDetailsTests runs the table in Swift and session-mark-cases.test.mjs holds it to a fresh run.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const TABLE = fileURLToPath(new URL("./session-mark-cases.json", import.meta.url));
const modelModule = fileURLToPath(new URL("../../../packages/ui/src/sessions/sessionModel.ts", import.meta.url));
const uiDir = path.resolve(path.dirname(modelModule), "../..");

export async function regenerate({ display, inherited, cases }) {
  const { runnerImport } = await import("vite");
  const { module } = await runnerImport(modelModule, { configFile: false, root: uiDir, mode: "production", logLevel: "error" });
  const { modelDisplayName, sessionModelEffort } = module;
  return {
    display,
    inherited,
    cases: cases.map(({ name, session }) => {
      const { model, effort } = sessionModelEffort(session, inherited, display);
      return { name, session, expected: { model: model === null ? null : modelDisplayName(model, display), effort } };
    }),
  };
}

export const format = ({ display, inherited, cases }) =>
  "{\n  \"display\": " + JSON.stringify(display) +
  ",\n  \"inherited\": " + JSON.stringify(inherited) +
  ",\n  \"cases\": [\n" + cases.map((entry) => `    ${JSON.stringify(entry)}`).join(",\n") + "\n  ]\n}\n";

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  writeFileSync(TABLE, format(await regenerate(JSON.parse(readFileSync(TABLE, "utf8")))));
  process.exit(0);
}
