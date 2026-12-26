// @vitest-environment jsdom
import { expect, it } from "vitest";

import { CodedError } from "./codedError";
import { daemonMessage } from "./daemonMessage";
import { droppedFilesParams } from "./droppedFileEntries";
import { diagnosticText, failureSummaryText } from "./errorText";
import { translatorFor } from "../i18n/catalog";
import { isolate } from "../i18n/isolate";
import type { Workspace, Project, Session } from "../protocol";

const records = { workspaces: new Map<string, Workspace>(), projects: new Map<string, Project>(), sessions: new Map<string, Session>() };
const t: Parameters<typeof failureSummaryText>[0] = translatorFor("en");

it.each([
  ["an uncatalogued failure is the generic sentence", new CodedError("daemon words", "models_something_new", {}), "Something unexpected went wrong."],
  ["a thrown unexpected error is the generic sentence", new CodedError("boom", "unexpected_error", {}), "Something unexpected went wrong."],
  ["an uncatalogued failure with a full-disk signature does not call itself unexpected", new CodedError("No space left on device (os error 28)", "store_io_failed_new", {}), "The disk is full."],
  ["a plain string is itself", "Plain words", "Plain words"],
  [
    "a shell timeout is its cause",
    new CodedError("raw", "shell_environment_timeout", { shell: "/bin/zsh", command: "env -0", timeout: "10s" }),
    t("daemon.shell_environment_timeout.cause"),
  ],
  [
    "a catalogued code with params is its summary, without detail or remedy",
    new CodedError("raw", "models_binary_not_found", { binary: "claude" }),
    `${isolate("claude")} was not found, so the models cannot be listed.`,
  ],
  [
    "a detail of a catalogued code is left out",
    new CodedError("raw", "models_command_failed", { agent: "Codex", detail: "exit 1" }),
    `${isolate("Codex")} could not list its models.`,
  ],
  ["a catalogued code without its params is the message", new CodedError("Worded already", "models_binary_not_found", {}), "Worded already"],
])("%s", (_name, error, expected) => {
  expect(failureSummaryText(t, "en", error, records)).toBe(expected);
});

it.each(["push_in_progress", "daemon_shutting_down", "configuration_not_recognised", "conversation_id_unknown", "shell_environment_unavailable", "session_git_hooks_unavailable"])(
  "shows the catalogue's sentence for %s, whose message has no placeholder, in the window's language rather than the daemon's English",
  (code) => {
    const error = new CodedError("the daemon's English text", code, {});
    for (const language of ["en", "zh-CN"] as const) {
      const text = failureSummaryText(translatorFor(language), language, error, records);
      expect(text).toBe(daemonMessage(language, code, {}, "", records, true));
      expect(text).not.toBe(error.message);
    }
    expect(failureSummaryText(translatorFor("zh-CN"), "zh-CN", error, records)).not.toBe(failureSummaryText(t, "en", error, records));
  },
);

it("keeps the daemon's text for a code whose message shows a param the failure lacks", () => {
  expect(failureSummaryText(t, "en", new CodedError("Worded already", "memory_full", {}), records)).toBe("Worded already");
  expect(failureSummaryText(t, "en", new CodedError("Worded already", "memory_full", { limit: "50" }), records)).toBe(`The memory already holds ${isolate("50")} entries. Delete one to add another.`);
});

it("keeps a failure the daemon coded as its own text for a diagnostic block, never this window's stack", () => {
  const coded = new CodedError("database is locked", "internal_error", {});
  expect(coded.stack).toBeTruthy();
  expect(diagnosticText(coded)).toBe("database is locked");
  const script = new Error("boom");
  expect(diagnosticText(script)).toBe(script.stack);
});

it("words each file a drop could not attach, an uncatalogued failure as the application's generic sentence for what the system said", () => {
  const entry = (name: string, code: string, message: string) => ({ name, code, params: {}, message });
  const error = new CodedError("fallback", "dropped_files_refused", droppedFilesParams([
    entry("big.iso", "a_code_from_a_newer_daemon", "No space left on device (os error 28)"),
    entry("a.txt", "session_not_running", "x"),
    entry("b.txt", "connection_closed", "The connection closed."),
  ]));
  expect(failureSummaryText(t, "en", error, records).split("\n").slice(1)).toEqual([
    `${isolate("big.iso")} could not be attached. The disk is full.`,
    `${isolate("a.txt")} could not be attached. This session is not running.`,
    `${isolate("b.txt")} could not be attached. The connection closed.`,
  ]);
});

it("words a failed launch's reason by the nested failure's summary, leaving its recovery line out", () => {
  const error = new CodedError("raw", "launch_failed", { title: "Hub", codex: "Codex", reason_code: "provider.codex.native_program_missing", reason: "raw" });
  const text = failureSummaryText(t, "en", error, records);
  expect(text).toContain("installation is missing its native program.");
  expect(text).not.toContain("Reinstall");
  expect(daemonMessage("en", "launch_failed", error.params, "raw", records)).toContain("Reinstall");
});

it("words a failed launch's unworded reason by the generic sentence that stands for it, not by the daemon's text", () => {
  const error = new CodedError("raw", "launch_failed", { title: "Hub", reason_code: "provider.codex.from_the_future", reason: "Some English text." });
  const text = failureSummaryText(t, "en", error, records);
  expect(text).not.toContain("Some English text.");
  expect(text).toBe(`Could not start ${isolate("Hub")}: Something unexpected went wrong.`);
  expect(daemonMessage("en", "launch_failed", error.params, "raw", records)).toContain("Some English text.");
});

it("words a failed launch's reason that the daemon sent without a code by the generic sentence, not by its English text", () => {
  const error = new CodedError("raw", "launch_failed", { title: "Hub", reason_code: "internal_error", detail: "the English text of it", reason: "the English text of it" });
  const text = failureSummaryText(t, "en", error, records);
  expect(text).toBe(`Could not start ${isolate("Hub")}: Something unexpected went wrong.`);
  expect(daemonMessage("en", "launch_failed", error.params, "raw", records)).toContain("the English text of it");
});
