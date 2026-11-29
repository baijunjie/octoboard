// @vitest-environment jsdom
import { expect, it } from "vitest";

import { errorPresentation, isWordedFailure, isStructuredFailure, noticeErrorPresentation, noticeKind, unwordedReason } from "./errorPresentation";

const timeout = { shell: "/bin/zsh", command: "env -0", timeout: "10s" };

it("retains launch failure codes even without presentation params and leaves unrelated notices alone", () => {
  const error = noticeErrorPresentation("launch_failed", { reason_code: "shell_environment_timeout", ...timeout }, "m");
  expect(error?.code).toBe("shell_environment_timeout");
  expect(error?.params.shell).toBe("/bin/zsh");
  expect(noticeErrorPresentation("launch_failed", { reason_code: "binary_not_found", binary: "x" }, "m")?.code).toBe("binary_not_found");
  expect(noticeErrorPresentation("launch_failed", { reason_code: "path_not_found", path: "/missing" }, "m")?.params.path).toBe("/missing");
  expect(noticeErrorPresentation("launch_failed", { reason_code: "binary_not_found" }, "m")?.code).toBe("binary_not_found");
  expect(noticeErrorPresentation("launch_failed", { reason_code: "shell_environment_timeout" }, "m")?.code).toBe("shell_environment_timeout");
  expect(noticeErrorPresentation("queued_messages_dropped", { reason_code: "shell_environment_timeout", ...timeout }, "m")).toBeUndefined();
});

it("preserves rejected strings, primitives and foreign Error diagnostics", () => {
  for (const value of ["native invocation rejected", 42, null, undefined]) {
    expect(errorPresentation(value)).toMatchObject({ message: String(value), cause: value });
    // Nothing came with a stack, and the wrapping's own would say nothing about the failure.
    expect(errorPresentation(value).stack).toBeUndefined();
  }
  const foreign = { message: "foreign denial", stack: "foreign stack", code: "EACCES" };
  expect(errorPresentation(foreign)).toMatchObject({ message: foreign.message, stack: foreign.stack, cause: foreign });
});

it("retains a usable fallback when a recognized rich error lacks a required parameter", () => {
  expect(isWordedFailure({ code: "account_name_taken", params: { name: "Work" } })).toBe(false);
  expect(isWordedFailure({ code: "path_not_absolute", params: {} })).toBe(false);
  expect(isWordedFailure({ code: "models_command_failed", params: { detail: "denied" } })).toBe(false);
});

it.each([
  ["sharing_resume_failed", { account: "a1", name: "Work", detail: "no such file" }, "error"],
  ["trust_not_carried_over", { agent: "Grok Build", path: "/p", reason: "x", reason_code: "store_io_failed", detail: "Permission denied" }, "error"],
  ["trust_not_carried_over", { agent: "Grok Build", path: "/p", reason: "a newer daemon's reason", reason_code: "a_newer_reason" }, "error"],
  ["trust_not_carried_over", { agent: "Grok Build", path: "/p", reason: "x", reason_code: "store_locked" }, "notice"],
  ["account_sharing_repair_failed", { account: "a1", name: "Work", items: "[]", cause: "permission_denied" }, "error"],
  ["provider.claude.workspace_untrusted", {}, "notice"],
  ["provider.codex.messages_held", {}, "notice"],
])("shows the session notice %s with %j as an %s", (code, params, kind) => {
  expect(noticeKind(code, params)).toBe(kind);
});

it.each([
  ["a message with chips", "path_not_found", { path: "/p" }, true],
  ["a shell timeout with its details", "shell_environment_timeout", { shell: "zsh", command: "env", timeout: "5" }, true],
  ["a failure the catalog has no words for", "a_newer_code", {}, true],
  ["a failure missing the params its message shows", "path_not_found", {}, false],
])("tells whether %s is worded in a structured way", (_case, code, params, structured) => {
  expect(isStructuredFailure({ code, params })).toBe(structured);
});

it("shows a failed automatic switch as an error alert, with its uncatalogued reason set apart", () => {
  expect(noticeKind("account_switch_automatically_failed", {})).toBe("error");
  expect(unwordedReason("account_switch_automatically_failed", { reason_code: "future_code", reason: "raw" })).toBe("raw");
  expect(unwordedReason("account_switch_automatically_failed", { reason_code: "binary_not_found", binary: "x" })).toBeUndefined();
});

it.each(["push_in_progress", "daemon_shutting_down", "configuration_not_recognised", "conversation_id_unknown", "shell_environment_unavailable", "session_git_hooks_unavailable"])(
  "counts %s as worded though its message names no param or reference",
  (code) => {
    expect(isWordedFailure({ code, params: {} }), code).toBe(true);
  },
);

it("counts a code whose message shows only plain params as worded once it has them, and as unworded before", () => {
  expect(isWordedFailure({ code: "memory_full", params: {} })).toBe(false);
  expect(isWordedFailure({ code: "memory_full", params: { limit: "50" } })).toBe(true);
  expect(isWordedFailure({ code: "memory_content_too_long", params: { bytes: "9" } })).toBe(false);
  expect(isWordedFailure({ code: "memory_content_too_long", params: { bytes: "9", limit: "8" } })).toBe(true);
});

it("counts a message that shows only a global word as worded with no params, and a param the UI shapes as present", () => {
  expect(isWordedFailure({ code: "account_directory_protected", params: {} })).toBe(true);
  expect(isWordedFailure({ code: "git_failed", params: { detail: "denied" } })).toBe(true);
});

it.each(["git_failed", "git_unavailable"])("does not count %s as worded without the detail its sentence shows, though it names a product", (code) => {
  expect(isWordedFailure({ code, params: {} })).toBe(false);
  expect(isWordedFailure({ code, params: { detail: "denied" } })).toBe(true);
});

it("reads the sentence of a message with plural forms, the count the UI derives included", () => {
  expect(isWordedFailure({ code: "account_has_running_sessions", params: { count: "2" } })).toBe(false);
  expect(isWordedFailure({ code: "account_in_use", params: { name: "Work", signing_in: "true", sessions: "2" } })).toBe(true);
});

it("counts a structured failure as structured once its sentence is worded, and not before", () => {
  expect(isStructuredFailure({ code: "memory_full", params: {} })).toBe(false);
  expect(isStructuredFailure({ code: "memory_full", params: { limit: "50" } })).toBe(true);
  expect(isStructuredFailure({ code: "push_in_progress", params: {} })).toBe(true);
});

it.each(["internal_error", "unexpected_error"])("never counts %s as worded, whose only words are the system's", (code) => {
  expect(isWordedFailure({ code, params: { detail: "database is locked" } })).toBe(false);
});

it.each([
  ["field_too_long", { field: "name" }, { field: "name", limit: "10" }],
  ["dropped_file_too_large", { name: "a.png" }, { name: "a.png", limit_mib: "5" }],
  ["launch_failed", { title: "Fix" }, { title: "Fix", reason: "gone" }],
])("counts %s as unworded while a plain param its sentence shows is missing", (code, without, withAll) => {
  expect(isWordedFailure({ code, params: without })).toBe(false);
  expect(isWordedFailure({ code, params: withAll })).toBe(true);
});

it("counts an empty param as missing", () => {
  expect(isWordedFailure({ code: "memory_full", params: { limit: "" } })).toBe(false);
});

it("counts a code the catalogue does not know as unworded", () => {
  expect(isWordedFailure({ code: "a_newer_code", params: {} })).toBe(false);
});
