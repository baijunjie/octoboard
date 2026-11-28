// The case tables of the desktop's failure classification and issue report (`error-classification-cases.json`,
// `issue-report-cases.json`): curated failures and texts, each with what the desktop window's own functions answer for
// it, from `packages/ui/src/errors/errorRecovery.ts`, `issueReport.ts` and `errorText.ts`, loaded as one module graph
// through `error-ports.ts`. The app's ports (`ErrorClassifier`, `IssueReport`, `IssueReportCleaning`) run the same tables
// in Swift tests (`ErrorClassificationCaseTests`, `IssueReportCaseTests`), and `error-cases.test.mjs` holds the committed
// tables to a fresh run, so a change to the desktop fails until the tables, and with them the app, follow.
//
// The classification table's cases, two for every code of the desktop's `CODES`, then the cases its classification
// decides in code:
// - `classify`: a failure (`code`, `params`, `message`) and the remedy its surface names (`recovery`, absent for none),
//   with the classification (`expected`: `kind`, and `recovery` for an actionable one), the remedy said after it
//   (`additional`), the cause the system's text names after a sentence that states only its cause (`systemCause`) and
//   whether it is a warning to acknowledge rather than a failure (`acknowledged`, `isAcknowledgedNotice` in
//   `errorPresentation.ts`);
// - `helpers`: a failure and, in `expected`, each call-site remedy the desktop gives it (`appDataRecovery`,
//   `modelChangeRecovery`, `hostPathRecovery`, `pathLinkRecovery`, null for none) with the classification under it
//   (`<name>Classified`).
// The issue report table's fields:
// - `baseUrl`, `contexts` and `environments`: the report address and the named contexts and environments the cases use;
// - `sanitize`: a text, the context it is cleaned in and the result (`expected`);
// - `urls`: the failures (each with the desktop's classification and its raw text, `rawText`), the environment and
//   context, and the prefilled address (`expected`);
// - `patterns`, kept by hand: each cleaning pattern's declaration in the desktop (`desktop`) beside the app's ICU
//   spelling of it (`ios`). A run carries them over as committed; the test checks that each is found in its source and
//   that the two spellings differ (one the same would pin nothing), so a pattern changed on one side is ported by hand.
//
// Regenerate with `pnpm --filter @octoboard/ios generate:error-cases` after adding a case or changing the desktop.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const CLASSIFICATION_TABLE = fileURLToPath(new URL("./error-classification-cases.json", import.meta.url));
export const ISSUE_REPORT_TABLE = fileURLToPath(new URL("./issue-report-cases.json", import.meta.url));
const entry = fileURLToPath(new URL("./error-ports.ts", import.meta.url));
const uiDir = fileURLToPath(new URL("../../../packages/ui", import.meta.url));

let loaded;
/** The desktop's modules the ports follow, loaded as one module graph through `error-ports.ts`. */
export async function loadPorts() {
  const { runnerImport } = await import("vite");
  loaded ??= runnerImport(entry, { configFile: false, root: uiDir, mode: "production", logLevel: "error" }).then(({ module }) => module);
  return loaded;
}

const classified = (c) => (c.kind === "unexpected" ? { kind: "unexpected" } : { kind: "actionable", recovery: c.recovery });

/** The classification table: every code of the desktop's `CODES`, then the special cases its classification decides in
 * code, and the call-site remedies. */
export function classificationTable({ recovery, presentation, coded: { CodedError }, codes: { CODES } }) {
  // A daemon failure's stack would only be this window's, which the app has none of.
  const coded = ({ code, params = {}, message = "m" }) => Object.assign(new CodedError(message, code, params), { stack: undefined });
  const inputs = [];
  const add = (code, params = {}, message = "m", explicit) => inputs.push({ code, params, message, ...(explicit && { recovery: explicit }) });
  for (const code of Object.keys(CODES).sort()) {
    add(code, { session: "s1" });
    add(code, { detail: "Permission denied (os error 13)" });
  }
  add("binary_not_found", { binary: "git" });
  add("binary_not_found", { binary: "claude" });
  for (const cause of ["earlier_capture", "daemon", "newer"])
    add("binary_not_found", { reason: "slow", reason_code: "shell_environment_timeout", shell: "/bin/zsh", command: "env", timeout: "10s", binary: "codex", cause });
  add("launch_failed", { title: "Hub", reason: "not found", reason_code: "binary_not_found", binary: "codex", cause: "daemon", inner_reason: "slow", inner_reason_code: "shell_environment_timeout", shell: "/bin/zsh", command: "env", timeout: "10s" });
  add("launch_failed", { title: "Hub", reason: "not found", reason_code: "binary_not_found", binary: "codex" });
  add("project_branches_not_determined", { name: "Docs", detail: "raw", reason: "raw", reason_code: "binary_not_found", binary: "git" });
  add("project_branches_not_determined", { name: "Docs", detail: "raw", reason: "raw", reason_code: "internal_error" });
  const untold = { kind: "worktree", name: "/wt", branch: "a", state: "failed", uncommitted: false, detail: "x", cause: "project_folder_unknown" };
  const failed = { kind: "branch", name: "fix/a", branch: "fix/a", state: "failed", uncommitted: false, detail: "refused", cause: null };
  for (const items of [[untold, untold], [untold, { ...untold, cause: "protected_folder" }], [untold, failed], [failed]])
    add("session_branches_not_removed", { count: String(items.length), items: JSON.stringify(items) });
  for (const cause of ["missing", "link", "not_a_directory", "other", "a_future_cause", undefined]) add("source_unavailable", { path: "/p", detail: "x", ...(cause && { cause }) });
  for (const cause of ["access", "disk_full", "other", "a_future_cause", undefined]) add("store_write_failed", { detail: "readonly", ...(cause && { cause }) });
  add("store_write_failed", { cause: "disk_full", detail: "Permission denied (os error 13)" });
  add("store_write_failed", { cause: "access", detail: "No space left on device (os error 28)" }, "m", "diskSpace");
  const nestedStore = { reason: "full", reason_code: "store_write_failed", detail: "full" };
  add("launch_failed", { ...nestedStore, cause: "disk_full" });
  for (const cause of ["disk_full", "access", "other"]) add("account_switch_automatically_failed", { ...nestedStore, agent: "Claude Code", from: "A", account: "B", cause });
  add("handoff_archive_failed", { ...nestedStore, receiving_session: "s2", cause: "other" });
  add("handoff_move_failed", { ...nestedStore, receiving_session: "s2", cause: "disk_full" });
  for (const code of ["handoff_move_failed", "handoff_archive_failed"]) {
    add(code, { receiving_session: "s2", session: "s1", reason: "locked", reason_code: "session_locked" });
    add(code, { receiving_session: "s2", session: "s1", reason: "busy", reason_code: "session_lock_busy" });
    add(code, { receiving_session: "s2", session: "s1", reason: "running", reason_code: "session_has_running_sessions" });
    add(code, { receiving_session: "s2", session: "s1", reason: "denied (os error 13)", reason_code: "internal_error", detail: "denied (os error 13)" });
    add(code, { receiving_session: "s2" });
  }
  for (const code of ["internal_error", "unreadable_request", "field_required", "conflicting_fields", "a_future_code"]) add(code, {}, "failure");
  add("internal_error", {}, "Missing asset (os error 2)");
  add("internal_error", {}, "No space left on device (os error 28)");
  add("internal_error", { detail: "Permission denied (os error 13)" });
  add("permission_denied", { path: "/p", detail: "Permission denied (os error 13)" }, "denied");
  add("permission_denied", { path: "/p", detail: "Permission denied (os error 13)" }, "denied", "fileRead");
  for (const cause of ["permission_denied", "busy", "no_space", "symlink", "not_restored", "other", "a_future_cause", "constructor", undefined])
    add("relocation_failed", { path: "/p", stage: "copy", detail: "x", ...(cause && { cause }) });
  add("relocation_failed", { path: "/p", cause: "not_restored", detail: "No space left on device (os error 28)" });
  for (const cause of ["ambiguous", "launchable", "not_private", "not_a_file_or_folder", "unreadable", "unanswered", "other", "a_future_cause", "constructor", undefined])
    add("path_link_refused", { path: "a.ts", ...(cause && { cause }) });
  for (const detail of ["No space left on device (os error 28)", "Permission denied (os error 13)"])
    add("account_switch_automatically_failed", { agent: "Claude Code", from: "A", account: "B", reason: detail, reason_code: "internal_error", detail });
  add("account_switch_automatically_failed", { agent: "Claude Code", from: "A", account: "B", reason: "kept", reason_code: "relocation_failed", cause: "not_restored", detail: "No space left on device (os error 28)" });
  for (const code of ["account_directory_trash_failed", "account_directory_shared", "account_directory_protected", "account_has_running_sessions", "account_being_removed"])
    add(code, { detail: "Permission denied (os error 13)" }, "x");
  for (const params of [{ cause: "open_in_app" }, {}, { cause: "from_a_newer_daemon" }]) add("session_did_not_stop", { session: "s1", ...params });
  add("message_not_sent", { submit_retry: "once" });
  add("message_not_sent", { submit_retry: "once" }, "m", "connection");
  // A lost terminal input, for a session and for a shell terminal, and for neither.
  add("terminal_input_lost", { session: "s1", detail: "broken pipe" });
  add("terminal_input_lost", { shell_terminal: "t1", detail: "broken pipe" });
  add("terminal_input_lost", { detail: "Permission denied (os error 13)" });
  // A folder that could not be opened in the file manager for want of access.
  add("directory_unavailable", { path: "/p", detail: "Permission denied (os error 13)" });
  add("directory_unavailable", { path: "/p", detail: "No space left on device (os error 28)" });
  add("path_open_failed", {}, "gone", "hostPathGone");
  add("project_directory_shared", { path: "/p" });
  add("project_directory_trash_failed", { path: "/p", cause: "unanswered" });
  add("shell_environment_timeout", { shell: "/bin/zsh", command: "env", timeout: "10s" });
  // Explicit remedies the classification weighs.
  for (const explicit of ["appDataAccess", "appDataDiskSpace", "appDataOther", "issueAddress", "openExternal", "fileRead", "changeModelSetting", "hostPathGone"]) {
    add("internal_error", { detail: "Permission denied (os error 13)" }, "denied", explicit);
    add("invalid_launch_setting", { field: "model", value: "x", agent: "Codex" }, "no", explicit);
  }

  const classify = inputs.map((input) => {
    const error = coded(input);
    const cause = recovery.namedSystemCause(error);
    return {
      ...input,
      expected: classified(recovery.classifyError(error, input.recovery)),
      additional: recovery.additionalRecovery(error) ?? null,
      systemCause: cause ?? null,
      acknowledged: presentation.isAcknowledgedNotice(input.code, input.params),
    };
  });

  // ---- call-site remedies ----
  const helperInputs = [
    { code: "internal_error", params: { detail: "Permission denied (os error 13)" } },
    { code: "internal_error", params: { detail: "No space left on device (os error 28)" } },
    { code: "internal_error", params: {} },
    { code: "store_write_failed", params: { cause: "disk_full", detail: "x" } },
    { code: "store_write_failed", params: { cause: "access", detail: "x" } },
    { code: "store_write_failed", params: {} },
    { code: "launch_failed", params: { reason: "full", reason_code: "store_write_failed", detail: "full", cause: "access" } },
    { code: "invalid_launch_setting", params: { field: "model", value: "x", agent: "Codex" } },
    { code: "model_change_did_not_stop", params: {} },
    { code: "file_not_found", params: { path: "/p" } },
    { code: "file_not_found", params: { path: "/p", root: "project" } },
    { code: "file_not_found", params: { path: "/p", root: "temporary" } },
    { code: "file_not_found", params: { path: "/p", root: "host" } },
    { code: "path_not_a_directory", params: { path: "/p" } },
    { code: "outside_scope", params: { path: "/p" } },
    { code: "path_open_failed", params: {} },
    { code: "relocation_failed", params: { cause: "permission_denied" } },
  ];
  const helpers = helperInputs.map((input) => {
    const error = coded({ ...input, message: "m" });
    const out = {};
    for (const name of ["appDataRecovery", "modelChangeRecovery", "hostPathRecovery", "pathLinkRecovery"]) {
      const value = recovery[name](error);
      out[name] = value ?? null;
      out[`${name}Classified`] = classified(recovery.classifyError(error, value));
    }
    return { ...input, message: "m", expected: out };
  });
  return {
    description: "How the desktop's alert classifies daemon failures and the remedies around it (packages/ui/src/errors/errorRecovery.ts: classifyError with an explicit call-site recovery, additionalRecovery, namedSystemCause, and the call-site remedies appDataRecovery, modelChangeRecovery, hostPathRecovery and pathLinkRecovery), which the iOS app ports (ErrorClassifier). Generated by running every case through the desktop's functions (apps/ios/scripts/error-cases.mjs), held to a fresh run by a test of the app's scripts (error-cases.test.mjs), and run through the port by a Swift test of the app (ErrorClassificationCaseTests), so the two cannot drift. Each classify case is a failure (code, params, message) and the remedy its surface names (recovery, absent for none), with the classification (expected), the remedy said after it (additional), the system's cause a cause-only sentence names (systemCause) and whether it is a warning to acknowledge rather than a failure (acknowledged, errorPresentation.ts: isAcknowledgedNotice). Each helper case gives each call-site remedy of a failure and the classification with it.",
    classify,
    helpers,
  };
}

/** The issue report table: texts cleaned in each context, and reports prefilled from failure sets; `patterns` as
 * committed. */
export function issueReportTable({ recovery, report, text, coded: { CodedError } }, patterns) {
  const coded = ({ code, params = {}, message = "m" }) => Object.assign(new CodedError(message, code, params), { stack: undefined });
  const contexts = {
    records: { names: ["Secret Project", "Q", "zz", "my-branch", "feature/login-flow", "dev"], homeDir: "/Users/alice" },
    none: { names: [] },
    spaces: { names: ["/Users/alice/My Clients/Acme Corp", "/Volumes/Work Disk/Acme Corp"], homeDir: "/Users/alice" },
    spacesNoHome: { names: ["/Users/alice/My Clients/Acme Corp", "/Volumes/Work Disk/Acme Corp"], homeDir: null },
    project: { names: ["/Users/alice/proj"], homeDir: "/Users/alice" },
    otherHome: { names: [], homeDir: "/data/alice" },
    windows: { names: ["C:\\Users\\Bob\\Code\\app"], homeDir: "C:\\Users\\Bob" },
  };
  const texts = [
    "Failed to open /Users/alice/proj/src/main.rs: permission denied",
    "Failed at /Users/alice/proj-old/x and /Users/alice/proj+old/y and /Users/alice/proj(1)/z",
    "cannot read '/Users/alice/My Clients/Acme Corp/notes.txt' or /Volumes/Work Disk/Acme Corp/a.md",
    "Branch my-branch of Secret Project failed; feature/login-flow is behind; dev and devtools differ; Q stays",
    "fetch https://user:pw@github.com/org/private.git failed; see http://localhost:1420/@fs/Users/alice/proj/src/a.ts?t=1:12:5",
    "file:///Users/alice/proj/a.txt and git@github.com:org/repo.git and ssh://git@host/repo",
    "mail alice@example.com from 10.0.0.12 or 127.0.0.1 or 999.1.1.1 or fe80::1ff:fe23:4567:890a or ::1",
    "Authorization: Bearer abcdefghijklmnop and sk-abcdefghijklmnop and ghp_abcdefghijklmnopqrstuvwxyz0123",
    "DB_PASSWORD=hunter2 client_secret: 's3cr3t' api_key=\"xyz\" Cookie: session=abc; theme=dark",
    "id 123e4567-e89b-12d3-a456-426614174000 token a1b2c3d4e5f6a7b8c9d0e1f2a3b4 kept short_id_123",
    "C:\\Users\\Bob\\Code\\app\\src\\x.ts and C:\\Users\\Carol\\y and ~\\Documents\\z and \\\\server\\share\\dir",
    "at Object.run (http://tauri.localhost/assets/index-abc123.js:10:20)\n    at /Users/alice/.cargo/registry/src/x.rs:5",
    "/data/alice/projects/x and /data/alicebob/y and /home/bob/z",
    "\u2066/Users/alice/proj\u2069 isolated",
    "~/Library/Application Support/Octoboard and /etc/hosts and /usr/local/bin/git",
    "",
  ];
  const sanitize = [];
  for (const [name, context] of Object.entries(contexts)) for (const input of texts) sanitize.push({ context: name, text: input, expected: report.sanitizeReportText(input, context) });

  const environments = {
    full: { version: "1.2.3", daemonVersion: "1.2.4", daemonHost: { os: "macos", path_style: "unix" }, language: "en" },
    newerHost: { version: "1.2.3", daemonHost: { os: "plan9", path_style: "unix" }, language: "zh-CN" },
    empty: {},
  };
  const failureSets = {
    unexpected: [{ code: "a_future_code", params: { path: "/Users/alice/proj/x", count: "3" }, message: "Newer words at /Users/alice/proj/x" }],
    internal: [{ code: "internal_error", params: {}, message: "thread 'main' panicked at /Users/alice/proj/src/lib.rs:4\nmore" }],
    emptyCode: [{ code: "", params: {}, message: "no code" }],
    mixed: [
      { code: "agent_order_invalid", params: { agent: "x" }, message: "worded" },
      { code: "a_future_code", params: {}, message: "Newer" },
      { code: "a_future_code", params: {}, message: "Newer" },
    ],
    long: [{ code: "internal_error", params: {}, message: `head ${"x".repeat(9000)} tail` }],
    fence: [{ code: "a_future_code", params: {}, message: "code ```inner``` and ````more````" }],
    manyParams: [{ code: "a_future_code", params: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`p${String(i).padStart(2, "0")}`, "v"])), message: "many" }],
  };
  const urls = [];
  for (const failures of Object.values(failureSets)) {
    for (const [environmentName, environment] of Object.entries(environments)) {
      for (const contextName of ["records", "none"]) {
        const reportable = failures.map((failure) => ({ error: coded(failure) }));
        const url = report.issueReportUrl("https://github.com/example/app/issues/new", { failures: reportable, environment, context: contexts[contextName] });
        urls.push({
          failures: failures.map((failure) => ({
            ...failure,
            classification: classified(recovery.classifyError(coded(failure))),
            rawText: text.rawFailureText(coded(failure)) ?? null,
          })),
          environment: environmentName,
          context: contextName,
          expected: url,
        });
      }
    }
  }
  return {
    description: "How the desktop's issue report cleans and prefills (packages/ui/src/errors/issueReport.ts: sanitizeReportText and issueReportUrl), which the iOS app ports (IssueReport, IssueReportCleaning.swift). Generated by running every case through the desktop's functions (apps/ios/scripts/error-cases.mjs), held to a fresh run by a test of the app's scripts (error-cases.test.mjs), and checked against the port by a Swift test (IssueReportCaseTests). contexts and environments are named for the cases to use; each sanitize case gives a text, the context it is cleaned in and the result; each url case gives the failures (with the desktop's classification of each and its raw text, rawFailureText), the environment and context, and the prefilled address. patterns pins the desktop's pattern declarations, each beside the app's ICU spelling of it, kept as committed by a run and checked against both sources by error-cases.test.mjs, so a change to either fails it until both follow.",
    baseUrl: "https://github.com/example/app/issues/new",
    contexts,
    environments,
    sanitize,
    urls,
    patterns,
  };
}

/** `table` as committed: one case per line, so a change to a case is a change to its line. */
export function format(table) {
  const line = (value) => JSON.stringify(value);
  const parts = Object.entries(table).map(([key, value]) => {
    if (Array.isArray(value)) return `  ${line(key)}: [\n${value.map((item) => `    ${line(item)}`).join(",\n")}\n  ]`;
    if (value && typeof value === "object") return `  ${line(key)}: {\n${Object.entries(value).map(([k, v]) => `    ${line(k)}: ${line(v)}`).join(",\n")}\n  }`;
    return `  ${line(key)}: ${line(value)}`;
  });
  return `{\n${parts.join(",\n")}\n}\n`;
}

/** Both tables as a run gives them, the issue report's hand-kept `patterns` carried over from `committedIssue`. */
export async function regenerate(committedIssue = JSON.parse(readFileSync(ISSUE_REPORT_TABLE, "utf8"))) {
  const ports = await loadPorts();
  return { classification: classificationTable(ports), issueReport: issueReportTable(ports, committedIssue.patterns) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const tables = await regenerate();
  writeFileSync(CLASSIFICATION_TABLE, format(tables.classification));
  writeFileSync(ISSUE_REPORT_TABLE, format(tables.issueReport));
}
