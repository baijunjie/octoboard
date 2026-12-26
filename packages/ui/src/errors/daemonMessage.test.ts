import { describe, expect, it, vi } from "vitest";

import { EXAMPLE_CONVERSATION_ID } from "../agents/conversationId";
import { daemonMessage, daemonParams, hasWordedParams, messageCode, richMessageCode } from "./daemonMessage";
import { CATALOGS } from "../i18n/catalog";
import { isolate } from "../i18n/isolate";
import { droppedFilesParams } from "./droppedFileEntries";
import type { Language } from "../i18n/languages";
import { type Workspace, type Project, type Session, type ShellTerminal } from "../protocol";
import { DEFAULT_ACCOUNT_NAME } from "../accounts/defaultAccount";
import { TEST_PROVIDERS } from "../test/testProviders";

const records = {
  workspaces: new Map([["c1", { id: "c1", name: "Work" } as Workspace]]),
  projects: new Map<string, Project>(),
  sessions: new Map([["s1", { id: "s1", title: "Hub" } as Session]]),
  providers: TEST_PROVIDERS,
};

it("words a taken name for a connector, and a refused removal of connector secrets, apart from the code's own sentence", () => {
  expect(daemonMessage("en", "extension_name_taken", { name: "atlas", kind: "connector" }, "x", records)).toBe(`A connector named ${isolate("atlas")} already exists. Choose another name.`);
  expect(daemonMessage("en", "extension_name_taken", { name: "atlas" }, "x", records)).toContain("A skill or plugin named");
  expect(daemonMessage("en", "connector_secret_failed", { removing: "true" }, "x", records)).toContain("could not remove the connector’s secrets");
  expect(daemonMessage("en", "connector_secret_failed", {}, "x", records)).toContain("could not read the connector’s secret");
  expect(daemonMessage("en", "connector_secret_failed", { cause: "missing" }, "x", records)).toContain("no longer kept");
  expect(daemonMessage("en", "connector_secret_file_failed", { path: "/home/u/.octoboard/secrets.json" }, "x", records)).toContain(`secrets file, ${isolate("/home/u/.octoboard/secrets.json")}.`);
});

it("words a refused removal from the secrets file apart from a failure to keep or read a secret there", () => {
  const path = "/home/u/.octoboard/secrets.json";
  const removing = daemonMessage("en", "connector_secret_file_failed", { path, removing: "true" }, "x", records);
  expect(removing).toBe(`The app could not remove the connector’s secrets from its secrets file, ${isolate(path)}. Check that the file and its folder can be written to; if the file is damaged, delete it.`);
  expect(removing).not.toMatch(/again/i);
  const keeping = daemonMessage("en", "connector_secret_file_failed", { path }, "x", records);
  expect(keeping).toContain("keep, read or remove a connector’s secret");
  expect(keeping).toContain("set the connectors’ secrets again");
});

it("words a connector secret that is kept nowhere without the unlock remedy of an unreadable store", () => {
  const missing = daemonMessage("en", "connector_secret_failed", { cause: "missing" }, "x", records);
  expect(missing).toContain("Set it again");
  expect(missing).not.toMatch(/unlock/i);
  expect(daemonMessage("en", "connector_secret_failed", {}, "x", records)).toMatch(/unlock/i);
});

it("words a known code from the catalog, showing a record by its name and an unknown record by its id", () => {
  expect(daemonMessage("en", "unknown_session", { session: "s1" }, "x", records)).toBe(`Unknown session ${isolate("Hub")}.`);
  expect(daemonMessage("en", "unknown_project", { project: "p9" }, "x", records)).toBe(`Unknown project ${isolate("p9")}.`);
  expect(daemonMessage("en", "path_not_found", { path: "/a/b" }, "x", records)).toBe(`${isolate("/a/b")} does not exist.`);
});

it("words the refusals of an owner change under way without ids, naming the owner by its title", () => {
  expect(daemonMessage("en", "session_changing", { session: "s1" }, "x", records)).not.toContain("Try again");
  expect(daemonMessage("en", "session_owner_changing", { session: "s2", owner: "s1" }, "x", records)).toBe(
    `${isolate("Hub")} is being started, resumed, handed off, switched to another account or given another owner, so sessions cannot be bound to or moved from it right now.`,
  );
  expect(daemonMessage("en", "session_not_bound_to_owner", { session: "s2", owner: "s1" }, "x", records)).toContain(isolate("Hub"));
  expect(daemonMessage("zh-CN", "session_owner_changing", { session: "s2", owner: "s1" }, "x", records)).toContain(isolate("Hub"));
  const withTasks = { ...records, sessions: new Map([["s1", { id: "s1", title: "Hub", terminal_title: "Fixing tests" } as Session], ["s3", { id: "s3", title: "" } as Session]]) };
  expect(daemonMessage("en", "session_not_bound_to_owner", { session: "s2", owner: "s1" }, "x", withTasks)).toContain("Fixing tests");
  expect(daemonMessage("en", "session_not_bound_to_owner", { session: "s2", owner: "s3" }, "x", withTasks)).toContain(isolate("s3"));
  for (const language of ["en", "zh-CN"] as const) {
    expect(daemonMessage(language, "session_changing", { session: "s1" }, "x", records)).not.toContain("s1");
  }
});

it("words the refusals of binding a session to an owner, naming the owner by its title and keeping an id out of the text", () => {
  expect(daemonMessage("en", "session_already_bound", { session: "s2" }, "x", records)).toBe("This session already has an owner.");
  const refusal = daemonMessage("en", "owner_cannot_own", { session: "s2", owner: "s1" }, "x", records);
  expect(refusal).toContain(isolate("Hub"));
  expect(refusal).not.toContain("s1");
  expect(refusal).not.toContain("s2");
  expect(daemonMessage("zh-CN", "owner_cannot_own", { session: "s2", owner: "s1" }, "x", records)).toContain(isolate("Hub"));
});

it("shows a shell terminal param by the terminal's name, and by its id once the terminal is gone", () => {
  const withTerminal = { ...records, shellTerminals: new Map([["t1", { id: "t1", title: "npm run dev" } as ShellTerminal]]) };
  expect(daemonMessage("en", "unknown_shell_terminal", { shell_terminal: "t1" }, "x", withTerminal)).toBe(`Unknown terminal ${isolate("npm run dev")}.`);
  expect(daemonMessage("en", "unknown_shell_terminal", { shell_terminal: "t2" }, "x", withTerminal)).toBe(`Unknown terminal ${isolate("t2")}.`);
});

it("names the terminal whose input was lost by its session or shell terminal, and words it without a name for an older daemon", () => {
  const named = { ...records, shellTerminals: new Map([["t1", { id: "t1", title: "npm run dev" } as ShellTerminal]]) };
  expect(daemonMessage("en", "terminal_input_lost", { session: "s1" }, "x", named, true)).toBe(
    `The conversation view of session ${isolate("Hub")} disconnected before it had taken everything typed into it.`,
  );
  expect(daemonMessage("en", "terminal_input_lost", { shell_terminal: "t1" }, "x", named, true)).toBe(
    `Terminal ${isolate("npm run dev")} disconnected before it had taken everything typed into it.`,
  );
  expect(daemonMessage("zh-CN", "terminal_input_lost", { shell_terminal: "t9" }, "x", named)).toContain(`终端 ${isolate("t9")} 在接收完全部输入前已断开`);
  expect(daemonMessage("en", "terminal_input_lost", {}, "x", named)).toBe(
    "The terminal disconnected before it had taken everything typed into it. Check the terminal's input line before continuing.",
  );
  // With a failed write's `detail` the alert is worded by the variant's own summary and recovery, in every catalog.
  for (const params of <Record<string, string>[]>[{ session: "s1", detail: "x" }, { shell_terminal: "t1", detail: "x" }, { detail: "x" }]) {
    for (const key of [`daemon.${richMessageCode("terminal_input_lost", params)}`, `daemon.${messageCode("terminal_input_lost", params)}.recovery`]) {
      for (const catalog of Object.values(CATALOGS)) expect(key in catalog, key).toBe(true);
    }
  }
});

it("words an invalid conversation ID with the example the UI supplies", () => {
  expect(daemonMessage("en", "resume_id_invalid", { id: "x" }, "y", records)).toContain(isolate(EXAMPLE_CONVERSATION_ID));
});

it("words a trust answer's failure from its reason code, keeping the English reason for an unknown one", () => {
  const reason = "the confirmation did not go away after the key was sent";
  const agent = "Codex";
  const params = { agent, reason, reason_code: "screen_not_dismissed" };
  expect(daemonMessage("en", "trust_answer_failed", params, "x", records)).toBe(
    `The app could not press ${isolate("Codex")}'s trust confirmation (${reason}). Answer it in the conversation view.`,
  );
  expect(daemonMessage("en", "trust_answer_failed", { agent, reason: "why", reason_code: "newer" }, "x", records)).toBe(
    `The app could not press ${isolate("Codex")}'s trust confirmation (${isolate("why")}). Answer it in the conversation view.`,
  );
});

it("words a failed launch's reason from the failure's own code and params, keeping the English reason for an unknown code", () => {
  const params = { title: "Hub", reason: "the English account", reason_code: "binary_not_found", binary: "codex" };
  expect(daemonMessage("en", "launch_failed", params, "x", records)).toBe(
    `Could not start ${isolate("Hub")}: ${isolate("codex")} was not found on ${isolate("PATH")} in the snapshotted shell environment.`,
  );
  expect(daemonMessage("en", "launch_failed", { ...params, reason_code: "newer" }, "x", records)).toBe(
    `Could not start ${isolate("Hub")}: ${isolate("the English account")}`,
  );
});

it("words a CLI not found on a launch's fallback environment by the fallback's cause, with the snapshot's failure as its reason", () => {
  const params = {
    binary: "codex",
    cause: "earlier_capture",
    reason: "the English account",
    reason_code: "shell_environment_timeout",
    shell: "/bin/zsh",
    command: "env",
    timeout: "10s",
  };
  const earlier = daemonMessage("en", "binary_not_found", params, "x", records);
  expect(earlier.startsWith(`${isolate("codex")} was not found on ${isolate("PATH")} in the environment captured earlier, which this launch used`)).toBe(true);
  expect(earlier).toContain("Reason: ");
  expect(earlier).toContain(`${isolate("/bin/zsh -l -i -c 'env'")} did not finish within ${isolate("10s")}.`);
  expect(earlier).not.toContain("the English account");
  // The timed-out snapshot is the reason, not a refusal: nothing says what could not be done without the environment.
  expect(earlier).not.toContain("cannot be done without");
  expect(daemonMessage("en", "binary_not_found", { ...params, cause: "daemon" }, "x", records)).toContain("own environment, which this launch used");
  // A cause this window does not know is worded as a fallback all the same.
  expect(daemonMessage("en", "binary_not_found", { ...params, cause: "newer" }, "x", records)).toContain("in the fallback environment this launch used");
  // Without a nested failure it is the refusal it always was, and so is the failure a failed launch nests.
  expect(daemonMessage("en", "binary_not_found", { binary: "codex" }, "x", records)).toBe(
    `${isolate("codex")} was not found on ${isolate("PATH")} in the snapshotted shell environment.`,
  );
  expect(messageCode("binary_not_found", { binary: "codex", reason_code: "binary_not_found" })).toBe("binary_not_found");
  expect(messageCode("binary_not_found", { binary: "git" })).toBe("binary_not_found.git");
});

it("words a failed launch whose CLI was not found on its fallback environment by the fallback's cause, from the failure it nests in turn", () => {
  // As the daemon nests it under `launch_failed`: the not-found failure is the reason, and the snapshot failure it nested
  // is kept as the inner reason.
  const params = {
    title: "Hub",
    reason: "`codex` was not found on PATH in the environment the launch fell back to",
    reason_code: "binary_not_found",
    binary: "codex",
    cause: "daemon",
    inner_reason: "the shell took too long",
    inner_reason_code: "shell_environment_timeout",
    shell: "/bin/zsh",
    command: "env",
    timeout: "10s",
  };
  const text = daemonMessage("en", "launch_failed", params, "x", records);
  expect(text.startsWith(`Could not start ${isolate("Hub")}: ${isolate("codex")} was not found on ${isolate("PATH")} in `)).toBe(true);
  expect(text).toContain("own environment, which this launch used");
  expect(text).toContain(`Reason: ${isolate("/bin/zsh -l -i -c 'env'")} did not finish within ${isolate("10s")}.`);
  expect(text).not.toContain("snapshotted shell environment");
  expect(text).not.toContain("cannot be done without");
  expect(messageCode("binary_not_found", params)).toBe("binary_not_found.daemon");
});

it("says what a request refused for a timed-out snapshot cannot do, no longer that sessions cannot start", () => {
  const params = { shell: "/bin/zsh", command: "env", timeout: "10s" };
  expect(messageCode("shell_environment_timeout", params)).toBe("shell_environment_timeout.refused");
  const text = daemonMessage("en", "shell_environment_timeout", params, "x", records);
  expect(text).toContain("This cannot be done without the login shell's environment");
  expect(text).not.toContain("Sessions cannot start");
});

// The notices a launch that runs without the app's additions leaves on its session: each reads as a sentence of its own
// in the window's language, the cause picking the sentence where the sentence differs by it.
it.each([
  ["shell_environment_unavailable", { cause: "earlier_capture" }, "captured earlier, which may be out of date"],
  ["shell_environment_unavailable", { cause: "daemon" }, "started on the app's own environment"],
  ["shell_environment_unavailable", {}, "started on a fallback one"],
  ["shell_environment_unavailable", { cause: "from_a_newer_daemon" }, "started on a fallback one"],
  ["items_skipped", { agent: "Codex" }, "Some skills, agents or commands were left out of this session."],
  ["agent_models_unmatched", { agent: "Codex", agents: "reviewer (opus)" }, "these agents ask for: \u2068reviewer (opus)\u2069. They run on the model of the agent that starts them."],
  ["session_git_hooks_unavailable", { cause: "git_too_old" }, "git is too old"],
  ["session_git_hooks_unavailable", { cause: "user_configuration" }, "A git setting of yours"],
  ["session_git_hooks_unavailable", { cause: "other" }, "could not give this session its git hooks"],
  ["session_git_hooks_unavailable", {}, "could not give this session its git hooks"],
  ["session_git_hooks_unavailable", { cause: "from_a_newer_daemon" }, "could not give this session its git hooks"],
] as const)("words the standing notice %s of cause %j from its cause", (code, params, text) => {
  expect(daemonMessage("en", code, params, "the daemon's English text", records)).toContain(text);
});

// The daemon sends the kind all of what was left out is, and how many; an older one sends neither, and a newer one may
// name a kind this window does not know.
it.each([
  [{ kind: "skill", count: "1" }, "1 skill was left out of this session."],
  [{ kind: "skill", count: "3" }, "3 skills were left out of this session."],
  [{ kind: "agent", count: "1" }, "1 agent was left out of this session."],
  [{ kind: "agent", count: "2" }, "2 agents were left out of this session."],
  [{ kind: "command", count: "1" }, "1 command was left out of this session."],
  [{ kind: "command", count: "51" }, "51 commands were left out of this session."],
  [{ kind: "mixed", count: "4" }, "4 skills, agents or commands were left out of this session."],
  [{ kind: "from_a_newer_daemon", count: "2" }, "Some skills, agents or commands were left out of this session."],
  [{ kind: "skill" }, "Some skills, agents or commands were left out of this session."],
  [{ count: "2" }, "Some skills, agents or commands were left out of this session."],
])("words what was left out of a session by its kind and count, %j", (params, text) => {
  const said = daemonMessage("en", "items_skipped", { agent: "Codex", ...params }, "the daemon's English text", records);
  expect(said.replace(/[\u2066-\u2069]/g, "")).toBe(text);
});

it("words the standing notices that name an agent or an account, showing the account by its name", () => {
  expect(daemonMessage("en", "hooks_not_received", { agent: "Claude Code" }, "x", records)).toContain(`${isolate("Claude Code")} has not reported to the app`);
  expect(daemonMessage("en", "launch_retried_plain", { agent: "Codex" }, "x", records)).toContain(`${isolate("Codex")} exited right as it started`);
  expect(daemonMessage("en", "conversation_record_not_found", { agent: "Codex" }, "x", records)).toContain("could not find this conversation's record");
  expect(daemonMessage("en", "conversation_id_unknown", {}, "x", records)).toContain("does not know this session's conversation ID");
  expect(daemonMessage("en", "account_sign_in_unconfirmed", { agent: "Claude Code", account: "Work" }, "x", records)).toBe(
    `${isolate("Work")} (${isolate("Claude Code")}) was last read as logged out, so this session may not be logged in. If the agent asks you to log in, log in in the conversation view.`,
  );
  // The default account is worded in the window's language, as for the other account refusals.
  const toDefault = { agent: "Claude Code", account: DEFAULT_ACCOUNT_NAME };
  expect(daemonMessage("en", "account_sign_in_unconfirmed", toDefault, "x", records)).toContain(isolate(DEFAULT_ACCOUNT_NAME));
  expect(daemonMessage("zh-CN", "account_sign_in_unconfirmed", toDefault, "x", records)).not.toContain(isolate(DEFAULT_ACCOUNT_NAME));
});

it("words a launch that fell back to a plain terminal with the failure it nests as the reason", () => {
  const text = daemonMessage("en", "launch_enhancements_unavailable", { agent: "Codex", reason_code: "shell_environment_timeout", shell: "/bin/zsh", command: "env -0", timeout: "10s" }, "x", records);
  expect(text).toContain("started as it does in a plain terminal");
  expect(text).toContain("Reason: ");
  expect(text).toContain("did not finish within");
});

describe("a nested failure's reason in a summary", () => {
  const nesting = { agent: "Codex", codex: "Codex", reason_code: "provider.codex.native_program_missing" };

  it("is the nested failure's own summary, without its recovery line", () => {
    const text = daemonMessage("en", "launch_enhancements_unavailable", nesting, "x", records, true);
    expect(text).toContain("Reason: ");
    expect(text).toContain("installation is missing its native program.");
    expect(text).not.toContain("Reinstall");
  });

  it("is the nested failure's whole plain message in the plain wording, which is unchanged", () => {
    const text = daemonMessage("en", "launch_enhancements_unavailable", nesting, "x", records);
    expect(text).toContain("Reason: ");
    expect(text).toContain("installation is missing its native program. Reinstall");
  });

  it("is the plain sentence of a nested worded failure that has no recovery line", () => {
    const params = { agent: "OpenCode", reason_code: "provider.opencode.migration_required" };
    const summary = daemonMessage("en", "launch_enhancements_unavailable", params, "x", records, true);
    expect(summary).toContain("Reason: ");
    expect(summary).toContain("has yet to migrate its own configuration to its new version.");
    expect(summary).toBe(daemonMessage("en", "launch_enhancements_unavailable", params, "x", records));
  });

  describe("of a nested shell environment that timed out", () => {
    const params = { agent: "Codex", reason_code: "shell_environment_timeout", shell: "/bin/zsh", command: "env -0", timeout: "10s" };

    it("is its cause alone", () => {
      const summary = daemonMessage("en", "launch_enhancements_unavailable", params, "x", records, true);
      expect(summary).toContain("A shell startup file is probably blocked");
      expect(summary).not.toContain("env -0");
      expect(summary).not.toContain("did not finish within");
    });

    it("keeps the command and the cause in the plain wording", () => {
      const plain = daemonMessage("en", "launch_enhancements_unavailable", params, "x", records);
      expect(plain).toContain("env -0");
      expect(plain).toContain("did not finish within");
      expect(plain).toContain("A shell startup file is probably blocked");
    });
  });

  describe("of a nested failure the window has no words for", () => {
    const params = { agent: "Codex", reason_code: "provider.codex.from_the_future", reason: "Some English text." };

    it("keeps the daemon's text where the caller gives no sentence of its own", () => {
      const summary = daemonMessage("en", "launch_enhancements_unavailable", params, "x", records, true);
      expect(summary).toContain(`Reason: ${isolate("Some English text.")}`);
    });

    it("is the sentence the caller words it by, asked about the nested failure, and never the daemon's text", () => {
      const uncatalogued = vi.fn(() => "The caller's sentence.");
      const summary = daemonMessage("en", "launch_enhancements_unavailable", params, "x", records, true, uncatalogued);
      expect(uncatalogued).toHaveBeenCalledWith(expect.objectContaining({ code: "provider.codex.from_the_future", message: "Some English text." }));
      expect(summary).toContain("Reason: The caller's sentence.");
      expect(summary).not.toContain("Some English text.");
    });

    it("keeps the nested failure's own words where the caller has no sentence for it", () => {
      const nesting = { agent: "OpenCode", reason_code: "provider.opencode.migration_required" };
      const summary = daemonMessage("en", "launch_enhancements_unavailable", nesting, "x", records, true, () => undefined);
      expect(summary).toBe(daemonMessage("en", "launch_enhancements_unavailable", nesting, "x", records));
    });

    it("keeps the daemon's text in the plain wording", () => {
      expect(daemonMessage("en", "launch_enhancements_unavailable", params, "x", records)).toContain("Some English text.");
    });
  });

  // The daemon sends `internal_error` for any failure that has no code, its English text as `detail` and as `reason`.
  describe("of a nested failure the daemon sent without a code of its own", () => {
    const params = { agent: "Codex", reason_code: "internal_error", detail: "the English text of it", reason: "the English text of it" };

    it("is the sentence the caller words it by, never the English text", () => {
      const uncatalogued = vi.fn(() => "The generic sentence.");
      const summary = daemonMessage("en", "launch_enhancements_unavailable", params, "x", records, true, uncatalogued);
      expect(uncatalogued).toHaveBeenCalledWith(expect.objectContaining({ code: "internal_error", message: "the English text of it" }));
      expect(summary).toContain("Reason: The generic sentence.");
      expect(summary).not.toContain("the English text of it");
    });

    it("keeps the English text in the plain wording", () => {
      expect(daemonMessage("en", "launch_enhancements_unavailable", params, "x", records)).toContain("the English text of it");
    });
  });
});

it("names the workspace whose avatar an import refuses, and words the same refusal of a lone workspace without a name", () => {
  expect(daemonMessage("en", "icon_too_large", { limit_kib: "256", workspace_name: "Hub" }, "x", records)).toBe(`The avatar of the workspace ${isolate("Hub")} is larger than ${isolate("256")} KiB.`);
  expect(daemonMessage("en", "icon_not_an_image", { workspace_name: "Hub" }, "x", records)).toBe(`The avatar of the workspace ${isolate("Hub")} is not an image.`);
  expect(daemonMessage("en", "icon_too_large", { limit_kib: "256" }, "x", records)).toBe(`The workspace avatar is larger than ${isolate("256")} KiB.`);
});

it("returns the daemon's text, never a literal placeholder, for a sentence whose placeholder the failure lacks", () => {
  for (const language of ["en", "zh-CN"] as const) {
    expect(daemonMessage(language, "memory_full", {}, "The daemon's text", records)).toBe("The daemon's text");
    expect(daemonMessage(language, "memory_full", { limit: "" }, "The daemon's text", records)).toBe("The daemon's text");
    expect(daemonMessage(language, "memory_full", { limit: "50" }, "The daemon's text", records)).not.toContain("{");
    expect(daemonMessage(language, "memory_full", { limit: "50" }, "The daemon's text", records)).not.toBe("The daemon's text");
  }
});

describe("whether every param the catalog's sentence shows is there", () => {
  it("is false for a code the catalog has no sentence for", () => {
    expect(hasWordedParams("a_newer_code", {})).toBe(false);
    expect(hasWordedParams("a_newer_code", { path: "/a" })).toBe(false);
  });

  it("is true for a sentence with no placeholder, whatever params come", () => {
    expect(hasWordedParams("push_in_progress", {})).toBe(true);
    expect(hasWordedParams("push_in_progress", { unrelated: "x" })).toBe(true);
  });

  it("needs a param the sentence shows, from the daemon", () => {
    expect(hasWordedParams("memory_full", {})).toBe(false);
    expect(hasWordedParams("memory_full", { other: "1" })).toBe(false);
    expect(hasWordedParams("memory_full", { limit: "50" })).toBe(true);
    expect(hasWordedParams("field_required", {})).toBe(false);
    expect(hasWordedParams("field_required", { field: "Name" })).toBe(true);
  });

  it("needs every one of several params the sentence shows", () => {
    expect(hasWordedParams("memory_content_too_long", { bytes: "9" })).toBe(false);
    expect(hasWordedParams("memory_content_too_long", { limit: "8" })).toBe(false);
    expect(hasWordedParams("memory_content_too_long", { bytes: "9", limit: "8" })).toBe(true);
  });

  it("counts a param the UI shapes for the code, which the daemon does not send", () => {
    expect(hasWordedParams("resume_id_invalid", {})).toBe(true);
    expect(hasWordedParams("git_failed", { detail: "denied" })).toBe(true);
  });

  it("counts a global word, which no failure carries", () => {
    expect(hasWordedParams("account_directory_protected", {})).toBe(true);
  });

  it("reads the sentence of the variant the params select", () => {
    expect(hasWordedParams("field_too_long", { field: "name" })).toBe(false);
    expect(hasWordedParams("field_too_long", { field: "name", limit: "10" })).toBe(true);
  });

  it("reads the placeholders of every plural form of the sentence, the count the UI derives included", () => {
    expect(hasWordedParams("account_in_use", { signing_in: "true", sessions: "2" })).toBe(false);
    expect(hasWordedParams("account_in_use", { name: "Work", signing_in: "true", sessions: "2" })).toBe(true);
    expect(hasWordedParams("account_in_use", { name: "Work", signing_in: "true", sessions: "1" })).toBe(true);
    expect(hasWordedParams("account_in_use", { name: "Work", signing_in: "true" })).toBe(true);
  });
});

it("shows the daemon's own text for a code the catalog does not have", () => {
  expect(daemonMessage("en", "a_newer_code", {}, "the English text", records)).toBe("the English text");
});

it("picks the singular or plural wording from a numeric count param", () => {
  const params = (count: string, sessions: string) => ({ count, sessions });
  const one = daemonMessage("en", "session_has_running_sessions", params("1", "“A”"), "x", records);
  const many = daemonMessage("en", "session_has_running_sessions", params("2", "“A”, “B”"), "x", records);
  expect(one).toContain(`1 session under it is running: ${isolate("“A”")}.`);
  expect(many).toContain(`2 sessions under it are running: ${isolate("“A”, “B”")}.`);
});

// Each code a configuration import can be refused with, or report on a project, is worded by the
// catalog of every language that has one; a miss would show English, or the daemon's own text.
it.each([
  ["configuration_not_recognised", {}],
  ["configuration_version_unsupported", { version: "3", oldest: "1", supported: "2" }],
  ["configuration_unreadable", { detail: "bad" }],
  ["import_resolution_invalid", { workspace: "0", project: "1" }],
  ["import_resolution_invalid", { agent: "Claude Code", account: "1" }],
  ["import_accounts_missing", {}],
  ["import_connectors_missing", {}],
  ["import_agent_missing", { agent: "Claude Code" }],
  ["export_empty", {}],
  ["import_choice_unavailable", { choice: "clone" }],
  ["import_settings_missing", {}],
] as const)("words the configuration code %s in every catalog, each in its own language", (code, params) => {
  const english = daemonMessage("en", code, params, "the daemon's text", records);
  expect(english).not.toBe("the daemon's text");
  for (const language of Object.keys(CATALOGS).filter((candidate) => candidate !== "en") as Language[]) {
    // Worded in its own language, not the English a missing message falls back to.
    const worded = daemonMessage(language, code, params, "the daemon's text", records);
    expect(worded, language).not.toBe(english);
    expect(worded, language).not.toBe("the daemon's text");
  }
});

it("localizes structured running-session lists using live titles without parsing punctuation", () => {
  const params = { count: "2", sessions: "legacy fallback", session_ids: JSON.stringify(["s1", "gone"]) };
  const message = daemonMessage("en", "session_has_running_sessions", params, "fallback", records);
  expect(message).toContain(`${isolate("Hub")}, ${isolate("gone")}`);
  expect(message).not.toContain("legacy fallback");
  expect(daemonMessage("en", "session_has_running_sessions", { ...params, session_ids: "bad" }, "fallback", records)).toContain("legacy fallback");
});

it.each([
  ["account_name_taken", "Claude Code 已有名为 ⁨默认⁩ 的账户。"],
  ["config_dir_taken", "Claude Code 的账户 ⁨默认⁩ 已在使用此配置目录。"],
] as const)("words the default account in a %s message by its name in the current language", (code, zh) => {
  const params = { agent: "Claude Code", name: "Default" };
  expect(daemonMessage("zh-CN", code, params, "x", records)).toBe(zh.replace("Claude Code", isolate("Claude Code")));
  expect(daemonMessage("en", code, params, "x", records)).toContain(isolate("Default"));
  expect(daemonMessage("zh-CN", code, { ...params, name: "Work" }, "x", records)).toContain(isolate("Work"));
});

it("words each branch or worktree still there with its reason in plain text, one apart from the next", () => {
  const items = JSON.stringify([
    { kind: "branch", name: "fix/a,b", branch: "fix/a,b", state: "unmerged", uncommitted: false, detail: null },
    { kind: "worktree", name: "/home/dev/wt", branch: null, state: "failed", uncommitted: false, detail: "error: x, y" },
  ]);
  const message = daemonMessage("en", "session_branches_not_removed", { count: "2", items }, "fallback", { ...records, homeDir: "/home/dev" });
  expect(message).toBe(`These were to be removed and are still there: Removing this failed: ${isolate("~/wt")} (detached HEAD): ${isolate("error: x, y")}. This branch is not merged: ${isolate("fix/a,b")}.`);
  const zh = daemonMessage("zh-CN", "session_branches_not_removed", { count: "2", items }, "fallback", { ...records, homeDir: "/home/dev" });
  expect(zh).toBe(`以下内容本应删除，但仍然保留：以下内容删除失败：${isolate("~/wt")}（HEAD 分离）：${isolate("error: x, y")}。以下分支尚未合并：${isolate("fix/a,b")}。`);
});

it("puts the reason what goes with a removed project's folder is unknown on a line of its own", () => {
  const message = daemonMessage("en", "project_branches_not_determined", { name: "Docs", detail: "fatal: not a git repository" }, "fallback", records);
  expect(message.endsWith(".\nfatal: not a git repository")).toBe(true);
});

it("says a removed project's leftovers are unknown because Git is missing when the notice nests that refusal", () => {
  const params = { name: "Docs", detail: "`git` was not found on PATH", reason: "`git` was not found on PATH", reason_code: "binary_not_found", binary: "git" };
  expect(messageCode("project_branches_not_determined", params)).toBe("project_branches_not_determined.git");
  const message = daemonMessage("en", "project_branches_not_determined", params, "fallback", records);
  expect(message.startsWith(`Project ${isolate("Docs")} was removed, but ${isolate("Git")} is not installed, or it is not on ${isolate("PATH")}, so its related worktrees and branches could not be determined.`)).toBe(true);
  // Any other nested failure keeps the general sentence.
  expect(messageCode("project_branches_not_determined", { ...params, reason_code: "internal_error", binary: "" })).toBe("project_branches_not_determined");
});

it("words a worktree kept for a project folder that could not be checked by its own group, with what to do after it", () => {
  const items = JSON.stringify([
    { kind: "worktree", name: "/home/dev/wt", branch: null, state: "failed", uncommitted: false, detail: "whether it is or holds another project's folder could not be told", cause: "project_folder_unknown" },
  ]);
  const shown = { ...records, homeDir: "/home/dev" };
  expect(daemonMessage("en", "session_branches_not_removed", { count: "1", items }, "fallback", shown)).toBe(
    `Whether this worktree is or holds another project's folder could not be checked: ${isolate("~/wt")} (detached HEAD). `
      + "It may hold another project's files. Once it can be read, check what is in it before you remove it yourself.",
  );
  expect(daemonMessage("zh-CN", "session_branches_not_removed", { count: "1", items }, "fallback", shown)).toBe(
    `无法检查以下工作树是否为或包含其他项目的文件夹：${isolate("~/wt")}（HEAD 分离）。其中可能有其他项目的文件。请等到可以读取后先检查内容，再自行删除。`,
  );
});

it("words a worktree kept as the home folder, a disk's root or a folder of the app's data by its own group", () => {
  const items = JSON.stringify([
    { kind: "worktree", name: "/home/dev", branch: "a", state: "failed", uncommitted: false, detail: "it is the home folder", cause: "protected_folder" },
  ]);
  const shown = { ...records, homeDir: "/home/dev" };
  expect(daemonMessage("en", "session_branches_not_removed", { count: "1", items }, "fallback", shown)).toBe(
    `This worktree is your home folder, the root of a disk, or holds the app’s own data, so it was kept: ${isolate("~")} (${isolate("a")}).`,
  );
  expect(daemonMessage("zh-CN", "session_branches_not_removed", { count: "1", items }, "fallback", shown)).toBe(
    `以下工作树是你的主文件夹、磁盘的根目录，或存放着本应用自身的数据，因此已保留：${isolate("~")}（${isolate("a")}）。`,
  );
});

it("says a single group of leftovers by its own lead alone", () => {
  const items = JSON.stringify([{ kind: "branch", name: "fix/a", branch: "fix/a", state: "unmerged", uncommitted: false, detail: null }]);
  expect(daemonMessage("en", "session_branches_not_removed", { count: "1", items }, "fallback", records)).toBe(`This branch is not merged: ${isolate("fix/a")}.`);
});

it.each([
  ["name", "100", "Name must be 100 characters or fewer.", "名称不能超过 100 个字符。"],
  ["description", "2000", "Description must be 2,000 characters or fewer.", "描述不能超过 2,000 个字符。"],
])("localizes the field and limit for an overlong %s", (field, limit, english, chinese) => {
  expect(daemonMessage("en", "field_too_long", { field, limit }, "x", records)).toBe(english);
  expect(daemonMessage("zh-CN", "field_too_long", { field, limit }, "x", records)).toBe(chinese);
});

it("words a refusal of a disabled account in the UI's language", () => {
  const params = { agent: "Codex", account: "Work" };
  expect(daemonMessage("en", "account_disabled", params, "x", records)).toBe(
    `${isolate("Work")} (${isolate("Codex")}) is disabled, so a session cannot be opened on it.`,
  );
  expect(daemonMessage("zh-CN", "account_disabled", params, "x", records)).toContain("已停用");
});

it("words a refusal of an account that is not logged in in the UI's language, the default account under its localized name", () => {
  const params = { agent: "Codex", account: DEFAULT_ACCOUNT_NAME };
  expect(daemonMessage("en", "account_not_signed_in", params, "x", records)).toBe(
    `${isolate("Default")} (${isolate("Codex")}) is not logged in, so a session cannot be opened on it.`,
  );
  const chinese = daemonMessage("zh-CN", "account_not_signed_in", params, "x", records);
  expect(chinese).toContain("未登录");
  expect(chinese).not.toContain("Default");
});

it("words an automatic account switch with the default account named in the UI's language", () => {
  const params = { agent: "Claude Code", from: DEFAULT_ACCOUNT_NAME, account: "Work", session: "s1" };
  expect(daemonMessage("en", "account_switched_automatically", params, "x", records)).toBe(
    `${isolate(DEFAULT_ACCOUNT_NAME)} (${isolate("Claude Code")}) reached its usage limit, so the app switched ${isolate("Hub")} to ${isolate("Work")}.`,
  );
  const chinese = daemonMessage("zh-CN", "account_switched_automatically", params, "x", records);
  expect(chinese).toContain("已达使用限制");
  expect(chinese).not.toContain(isolate(DEFAULT_ACCOUNT_NAME));
});

it("words an automatic account switch onto the default account in the UI's language", () => {
  const params = { agent: "Claude Code", from: "Work", account: DEFAULT_ACCOUNT_NAME, session: "s1" };
  expect(daemonMessage("en", "account_switched_automatically", params, "x", records)).toBe(
    `${isolate("Work")} (${isolate("Claude Code")}) reached its usage limit, so the app switched ${isolate("Hub")} to ${isolate("Default")}.`,
  );
  const chinese = daemonMessage("zh-CN", "account_switched_automatically", params, "x", records);
  expect(chinese).toContain("已达使用限制");
  expect(chinese).not.toContain("Default");
});

describe("an automatic account switch that failed after the session's process ended", () => {
  const params = {
    agent: "Claude Code",
    from: DEFAULT_ACCOUNT_NAME,
    account: "Work",
    account_id: "claude-a",
    name: "Work",
    reason: "the English account",
    reason_code: "account_sharing_in_progress",
  };

  it("words the sentence in both languages, the default account under its localized name", () => {
    expect(daemonMessage("en", "account_switch_automatically_failed", params, "x", records)).toBe(
      `${isolate("Default")} (${isolate("Claude Code")}) reached its usage limit, and the app could neither switch this session to ${isolate("Work")} nor bring it back up on the account it had, so it is interrupted.`,
    );
    const chinese = daemonMessage("zh-CN", "account_switch_automatically_failed", params, "x", records);
    expect(chinese).toContain("已达使用限制，");
    expect(chinese).toContain("既未能将此会话切换到");
    expect(chinese).toContain("也未能让它在原账户上重新运行，因此会话已中断。");
    expect(chinese).not.toContain("Default");
  });

  it("shows a move onto the default account under its localized name", () => {
    const toDefault = { ...params, from: "Work", account: DEFAULT_ACCOUNT_NAME };
    expect(daemonMessage("en", "account_switch_automatically_failed", toDefault, "x", records)).toContain(`switch this session to ${isolate("Default")}`);
    const chinese = daemonMessage("zh-CN", "account_switch_automatically_failed", toDefault, "x", records);
    expect(chinese).toContain("切换到 ");
    expect(chinese).toContain("默认");
    expect(chinese).not.toContain("Default");
  });

  it("words the nested failure's reason from its own code and params", () => {
    expect(daemonParams("en", "account_switch_automatically_failed", params, records).reason).toBe(
      `Sharing for account ${isolate("Work")} is being changed.`,
    );
  });
});

it.each(["account_switched_automatically", "account_switch_automatically_failed"])(
  "sets the account names of %s apart as names, the default one under its localized name",
  (code) => {
    const params = { agent: "Claude Code", from: DEFAULT_ACCOUNT_NAME, account: "Work", reason: "why", reason_code: "newer" };
    const marked = daemonParams("zh-CN", code, params, records, (value, monospace) => `[${monospace ? "code" : "name"}:${value}]`);
    expect(marked.account).toBe("[name:Work]");
    expect(marked.from).toMatch(/^\[name:/);
    expect(String(marked.from)).not.toContain("Default");
  },
);

it("words an exhausted account's quota, with the time left when the reset is known and the window in the UI's language", () => {
  const params = { agent: "Codex", account: "Work", window: "5-hour", window_kind: "session" };
  expect(daemonMessage("en", "account_quota_exhausted", params, "x", records)).toBe(
    `${isolate("Work")} (${isolate("Codex")}) cannot run a session because it has reached its 5h limit.`,
  );
  const resetsAt = String(Date.now() + 2 * 60 * 60_000 + 30_000);
  expect(daemonMessage("zh-CN", "account_quota_exhausted", { ...params, resets_at: resetsAt }, "x", records)).toContain("已达到 5 小时限制");
  expect(daemonMessage("en", "account_quota_exhausted", { ...params, resets_at: resetsAt }, "x", records)).toContain("It resets in 2h");
});

it("words the session window as the agent's own interface names it", () => {
  const params = { agent: "Claude Code", account: "Work", window: "5-hour", window_kind: "session" };
  expect(daemonMessage("en", "account_quota_exhausted", params, "x", records)).toContain("has reached its session limit.");
  expect(daemonMessage("zh-CN", "account_quota_exhausted", params, "x", records)).toContain("已达到 会话限制");
});

it("words Claude Code's weekly window for all models only beside a model's own weekly window", () => {
  const params = { agent: "Claude Code", account: "Work", window: "Weekly", window_kind: "weekly" };
  expect(daemonMessage("en", "account_quota_exhausted", params, "x", records)).toContain("has reached its weekly limit.");
  expect(daemonMessage("en", "account_quota_exhausted", { ...params, model_weekly: "true" }, "x", records)).toContain("has reached its weekly limit for all models.");
  expect(daemonMessage("zh-CN", "account_quota_exhausted", { ...params, model_weekly: "true" }, "x", records)).toContain("已达到 所有模型的每周限制");
  expect(daemonMessage("en", "account_quota_exhausted", { ...params, agent: "Codex", model_weekly: "true" }, "x", records)).toContain("has reached its weekly limit.");
});

it("words a credit pool by its period or as credits, and a window without the structured kind by its own name", () => {
  const params = { agent: "Grok Build", account: "Work", window: "Weekly", window_kind: "credit_period" };
  expect(daemonMessage("en", "account_quota_exhausted", { ...params, window_minutes: "10080" }, "x", records)).toContain("has reached its weekly limit.");
  expect(daemonMessage("en", "account_quota_exhausted", { ...params, window: "Monthly", window_minutes: "43200" }, "x", records)).toContain("has reached its monthly limit.");
  expect(daemonMessage("en", "account_quota_exhausted", { ...params, window: "Credits" }, "x", records)).toContain("has reached its credit limit.");
  expect(daemonMessage("en", "account_quota_exhausted", { agent: "Codex", account: "Work", window: "5-hour" }, "x", records)).toContain(`its ${isolate("5-hour")} limit.`);
  const codex = { agent: "Codex", account: "Work" };
  const credits = { ...codex, window: "Credits", window_kind: "credit_period" };
  expect(daemonMessage("en", "account_quota_exhausted", credits, "x", records)).toContain("has reached its credit limit.");
  expect(daemonMessage("zh-CN", "account_quota_exhausted", credits, "x", records)).toContain("：已达到 额度上限。");
  expect(daemonMessage("en", "account_quota_exhausted", { ...codex, window: "Opus weekly" }, "x", records)).toContain(`its ${isolate("Opus weekly")} limit.`);
  for (const unknown of [{ window_kind: "weekly_model" }, { agent: "Other" }]) {
    expect(daemonMessage("en", "account_quota_exhausted", { ...codex, window: "Weekly", window_kind: "weekly", ...unknown }, "x", records)).toContain(`its ${isolate("Weekly")} limit.`);
  }
});

it("shows the default account of an exhausted quota by its name in the UI's language", () => {
  const params = { agent: "Claude Code", account: DEFAULT_ACCOUNT_NAME, window: "Weekly" };
  expect(daemonMessage("en", "account_quota_exhausted", params, "x", records)).toContain(isolate("Default"));
  expect(daemonMessage("zh-CN", "account_quota_exhausted", params, "x", records)).toContain(isolate("默认"));
});

it("words a refused Grok sandbox with its profile and where it was set, leaving no placeholder in either language", () => {
  const params = { source: "GROK_SANDBOX", profile: "workspace" };
  for (const language of ["en", "zh-CN"] as const) {
    const text = daemonMessage(language, "provider.grok.sandbox_unsupported", params, "fallback", records);
    expect(text).toContain(isolate("workspace"));
    expect(text).toContain(isolate("GROK_SANDBOX"));
    expect(text).not.toMatch(/\{\w+\}/);
  }
});

it("words the account sharing errors and notices in every language, with the account's name and the failure's detail", () => {
  const params = { account: "a1", name: "Work", detail: "the default configuration moved", items: "[]" };
  const detailed = daemonMessage("en", "account_sharing_failed", params, "x", records);
  expect(detailed).toContain(isolate("Work"));
  expect(detailed).toMatch(/\nthe default configuration moved/);
  expect(daemonMessage("en", "account_still_sharing", { account: "a1", name: "Work" }, "x", records)).toContain(isolate("Work"));
  expect(daemonMessage("en", "unshared_state_database", { account: "a1", name: "Work", path: "/c/state_6.sqlite" }, "x", records)).toContain(isolate("/c/state_6.sqlite"));
  for (const language of Object.keys(CATALOGS) as Language[]) {
    for (const code of ["default_account_not_shareable", "account_sharing_failed", "account_still_sharing", "account_sharing_repair_failed", "unshared_state_database"]) {
      expect(daemonMessage(language, code, { ...params, path: "/c/state_6.sqlite" }, "fallback", records)).not.toBe("fallback");
    }
  }
});

it("words account_in_use by the count of running sessions and by whether the account is being signed in, in every language", () => {
  const named = { account: "a1", name: "Work" };
  const only = (sessions: string) => daemonMessage("en", "account_in_use", { ...named, sessions, signing_in: "false" }, "x", records);
  expect(only("1")).toBe(`Sharing for account ${isolate("Work")} cannot be changed while 1 of its sessions is working.`);
  expect(only("3")).toBe(`Sharing for account ${isolate("Work")} cannot be changed while 3 of its sessions are working.`);
  expect(daemonMessage("en", "account_in_use", { ...named, sessions: "0", signing_in: "true" }, "x", records)).toBe(`Sharing for account ${isolate("Work")} cannot be changed while it is being signed in.`);
  expect(daemonMessage("en", "account_in_use", { ...named, sessions: "2", signing_in: "true" }, "x", records)).toBe(`Sharing for account ${isolate("Work")} cannot be changed while 2 of its sessions are working and it is being signed in.`);
  for (const language of Object.keys(CATALOGS) as Language[]) {
    for (const [sessions, signing_in] of [["2", "false"], ["0", "true"], ["2", "true"]]) {
      const text = daemonMessage(language, "account_in_use", { ...named, sessions, signing_in }, "fallback", records);
      expect(text).not.toBe("fallback");
      expect(text).toContain(isolate("Work"));
      expect(text).not.toMatch(/\{\w+\}/);
    }
  }
});

it("words account_sharing_in_progress with the account's name in every language", () => {
  for (const language of Object.keys(CATALOGS) as Language[]) {
    const text = daemonMessage(language, "account_sharing_in_progress", { account: "a1", name: "Work" }, "fallback", records);
    expect(text).not.toBe("fallback");
    expect(text).toContain(isolate("Work"));
  }
});

it("words account_being_removed with the account's name and no remedy in every language", () => {
  for (const language of Object.keys(CATALOGS) as Language[]) {
    const text = daemonMessage(language, "account_being_removed", { account: "a1", name: "Work" }, "fallback", records);
    expect(text).not.toBe("fallback");
    expect(text).toContain(isolate("Work"));
  }
  expect(daemonMessage("en", "account_being_removed", { account: "a1", name: "Work" }, "x", records)).toBe(`Account ${isolate("Work")} is being removed.`);
});

it("says a failed sharing change rolled nothing back, and no longer calls it pending", () => {
  const text = daemonMessage("en", "account_sharing_failed", { account: "a1", name: "Work", detail: "x", items: "[]" }, "x", records);
  expect(text).toContain("Nothing was rolled back");
  expect(text).not.toContain("pending");
});

it("says why a sharing change left its entries, one short line per cause, in the UI's language", () => {
  const items = JSON.stringify([
    { item: "skills/", left: "unchanged", detail: "permission denied", cause: "permission_denied" },
    { item: "plugins/", left: "unchanged", detail: "permission denied", cause: "permission_denied" },
    { item: "abc", left: "unchanged", detail: "busy", sessions: ["s1"], cause: "busy" },
    { item: "hooks/", left: "linked", detail: "odd" },
    { item: "db", left: "absent", detail: "x", cause: "something_new" },
  ]);
  const params = { account: "a1", name: "Work", detail: "english summary", items };
  const english = daemonMessage("en", "account_sharing_failed", params, "x", records);
  expect(english).toContain(`You do not have permission to change ${isolate("skills/")} and 1 more.`);
  expect(english).toContain(`${isolate("Hub")} is in use.`);
  expect(english).toContain(`Could not change ${isolate("hooks/")} and 1 more.`);
  expect(english).toContain(`The conversation ${isolate("abc")}, recorded by ${isolate("Hub")}, was left in the default directory.`);
  expect(english).toContain(`${isolate("skills/")} was left unchanged.`);
  expect(english).not.toContain("permission denied");
  expect(english).not.toContain("english summary");
  const chinese = daemonMessage("zh-CN", "account_sharing_repair_failed", params, "x", records);
  expect(chinese).toContain(`没有权限修改 ${isolate("skills/")} 和另外 1 项。`);
  expect(chinese).toContain(`${isolate("Hub")} 正在被使用。`);
  expect(chinese).toContain(`未能修改 ${isolate("hooks/")} 和另外 1 项。`);
});

it.each(["permission_denied", "busy", "not_found", "no_space", "conflict", "other"])("words the cause %s for one and for several entries in every language", (cause) => {
  for (const language of Object.keys(CATALOGS) as Language[]) {
    for (const count of [1, 3]) {
      const items = JSON.stringify(Array.from({ length: count }, (_, at) => ({ item: `e${at}`, left: "unchanged", detail: "d", cause })));
      const text = daemonMessage(language, "account_sharing_failed", { account: "a1", name: "Work", detail: "x", items }, "fallback", records);
      expect(text).toContain(isolate("e0"));
      expect(text).not.toMatch(/\{\w+\}/);
    }
  }
});

it("keeps a sharing repair's English reason when it names no entry, and leaves that reason out once the entries are listed", () => {
  const reason = "account `Work`'s links to the default configuration could not be checked: permission denied";
  const named = { account: "a1", name: "Work" };
  const text = daemonMessage("en", "account_sharing_repair_failed", { ...named, items: "[]" }, reason, records);
  expect(text).toContain("could not be brought up to date");
  expect(text).toMatch(new RegExp(`\\n${reason.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
  const items = JSON.stringify([{ item: "skills/", left: "unchanged", detail: "permission denied" }]);
  expect(daemonMessage("en", "account_sharing_repair_failed", { ...named, items }, reason, records)).not.toContain(reason);
});

it("resolves only producer-declared record IDs, preserving names that happen to equal another ID", () => {
  const state = { ...records, projects: new Map([["literal-name", { name: "Wrong project" } as Project]]), accounts: [{ id: "literal-name", name: "Wrong account" } as import("../protocol").Account] };
  expect(daemonMessage("en", "project_directory_shared", { project: "literal-name" }, "fallback", state)).toContain(isolate("literal-name"));
  expect(daemonMessage("en", "account_quota_exhausted", { account: "literal-name", agent: "Codex", window: "Weekly" }, "fallback", state)).toContain(isolate("literal-name"));
  expect(daemonMessage("en", "launch_failed", { title: "Draft", reason_code: "unknown_workspace", workspace: "c1" }, "fallback", state)).toContain(isolate("Work"));
});

it.each([
  ["provider.codex.login_busy", {}], ["provider.codex.messages_held", {}], ["provider.codex.unarchive_failed", { detail: "denied" }],
  ["provider.codex.native_program_missing", {}],
  ["provider.grok.home_not_initialized", { path: "/tmp/home" }],
  ["agent_not_available", { agent: "Codex" }], ["provider.claude.workspace_untrusted", {}],
] as const)("supplies fixed references for %s without unresolved placeholders in either language", (code, params) => {
  for (const language of ["en", "zh-CN"] as const) expect(daemonMessage(language, code, params, "fallback", records)).not.toMatch(/\{\w+\}/);
});

it("isolates each served label in the list of agents an unavailable agent's message offers", () => {
  const labels = TEST_PROVIDERS.map(({ label }) => label);
  for (const language of ["en", "zh-CN"] as const) {
    const text = daemonMessage(language, "agent_not_available", { agent: "Codex" }, "fallback", { ...records, providers: TEST_PROVIDERS });
    for (const label of labels) expect(text, `${language} ${label}`).toContain(isolate(label));
  }
});

it.each(["sign_in", "kick", "reset_credit", "config_sharing", "owned_accounts", "other"])("words a refused %s by the provider's name, not its wire id", (operation) => {
  for (const language of ["en", "zh-CN"] as const) {
    const text = daemonMessage(language, "provider_unsupported", { agent: "grok", operation }, "fallback", { ...records, providers: TEST_PROVIDERS });
    expect(text).toContain("Grok Build");
    expect(text).not.toMatch(/\{\w+\}/);
  }
});

it("has the owned-accounts refusal's own message in every catalog, worded by the provider's name rather than the generic one", () => {
  const key = "daemon.provider_unsupported.owned_accounts";
  const served = { ...records, providers: TEST_PROVIDERS };
  for (const [language, catalog] of Object.entries(CATALOGS) as [Language, Record<string, unknown> | undefined][]) {
    expect(catalog?.[key], language).toBeDefined();
    const own = daemonMessage(language, "provider_unsupported", { agent: "grok", operation: "owned_accounts" }, "fallback", served);
    const generic = daemonMessage(language, "provider_unsupported", { agent: "grok", operation: "other" }, "fallback", served);
    expect(own, language).toContain("Grok Build");
    expect(own, language).not.toBe(generic);
    expect(own, language).not.toBe("fallback");
  }
});

it("keeps a nested detail-only shell failure usable without inventing missing command fields", () => {
  const params = { title: "Draft", reason_code: "shell_environment_timeout", detail: "environment capture failed\n    permission denied" };
  for (const language of ["en", "zh-CN"] as const) {
    const plain = daemonMessage(language, "launch_failed", params, "fallback", records);
    expect(plain).toContain(isolate(params.detail));
    expect(plain.endsWith(isolate(params.detail))).toBe(true);
    const reason = "تعذر الالتقاط / capture failed";
    const withReason = daemonMessage(language, "launch_failed", { ...params, reason }, "fallback", records);
    expect(withReason.endsWith(isolate(reason))).toBe(true);
    expect(withReason).not.toContain(params.detail);
    expect(daemonMessage(language, "shell_environment_timeout", { detail: params.detail }, "original fallback", records)).toBe("original fallback");
    expect(plain).not.toMatch(/\{(?:shell|command|timeout)\}/);

  }
});

it("words the notice that a session could not be resumed after a sharing change, in every language", () => {
  for (const language of Object.keys(CATALOGS) as Language[]) {
    const text = daemonMessage(language, "sharing_resume_failed", { account: "a1", name: "Work", detail: "no such file" }, "fallback", records);
    expect(text).not.toBe("fallback");
    expect(text).toContain(isolate("Work"));
    expect(text).toContain("no such file");
    expect(text).not.toMatch(/\{\w+\}/);
  }
});

it("says a sharing change did not start because a session did not stop, in every language", () => {
  const withSession = { ...records, sessions: new Map([["s1", { id: "s1", title: "Hub" } as Session]]) };
  expect(daemonMessage("en", "sharing_session_did_not_stop", { account: "a1", name: "Work", session: "s1" }, "x", withSession))
    .toBe(`${isolate("Hub")} did not stop in time, so sharing for account ${isolate("Work")} was not changed.`);
  for (const language of Object.keys(CATALOGS) as Language[]) {
    const text = daemonMessage(language, "sharing_session_did_not_stop", { account: "a1", name: "Work", session: "s1" }, "fallback", withSession);
    expect(text).not.toBe("fallback");
    expect(text).not.toMatch(/\{\w+\}/);
  }
});

it("words a session that did not stop for an open in the agent's app as not opened and archived, and any other as not switched", () => {
  const opened = daemonMessage("en", "session_did_not_stop", { session: "s1", cause: "open_in_app" }, "x", records);
  expect(opened).toBe(`${isolate("Hub")} did not stop in time, so its conversation was not opened in the agent's app. The session is archived, but it may still be running.`);
  expect(opened).not.toContain("switched");
  const switched = `${isolate("Hub")} did not stop in time, so it was not switched. It may still be running.`;
  expect(daemonMessage("en", "session_did_not_stop", { session: "s1" }, "x", records)).toBe(switched);
  expect(daemonMessage("en", "session_did_not_stop", { session: "s1", cause: "from_a_newer_daemon" }, "x", records)).toBe(switched);
  for (const language of Object.keys(CATALOGS) as Language[]) {
    const text = daemonMessage(language, "session_did_not_stop", { session: "s1", cause: "open_in_app" }, "fallback", records);
    expect(text, language).not.toBe("fallback");
    expect(text, language).toContain(isolate("Hub"));
    expect(text, language).not.toMatch(/\{\w+\}/);
    if (language !== "en") expect(text, language).not.toBe(opened);
  }
});

it("words a session that did not stop as possibly still running, and a resume that failed as left interrupted", () => {
  const params = { account: "a1", name: "Work", detail: "timed out" };
  expect(daemonMessage("en", "sharing_resume_failed", { ...params, still_running: "true" }, "x", records)).toContain("may still be running; it was not restarted");
  expect(daemonMessage("en", "sharing_resume_failed", { ...params, still_running: "false" }, "x", records)).toContain("left interrupted");
  expect(daemonMessage("en", "sharing_resume_failed", params, "x", records)).toContain("left interrupted");
  expect(daemonMessage("zh-CN", "sharing_resume_failed", { ...params, still_running: "true" }, "x", records)).toContain("可能仍在运行，未重新启动");
});

it.each([
  ["ambiguous", "is in the project’s folder in more than one worktree", "在多个工作树的项目文件夹中都存在"],
  ["launchable", "is something the system would run", "是系统会运行的内容"],
  ["not_private", "can be changed by other users", "可被其他用户修改"],
  ["not_a_file_or_folder", "is not a file or folder", "不是文件或文件夹"],
  ["unreadable", "could not be read, so it is not opened", "无法读取"],
  ["unanswered", "did not respond in time, so it is not opened", "未及时响应"],
  ["other", "cannot be opened from a link", "无法通过链接打开"],
  ["a_future_cause", "cannot be opened from a link", "无法通过链接打开"],
])("words a path link refused for the cause %s in every language, an unknown one as other", (cause, english, chinese) => {
  const params = { path: "a.ts", cause };
  expect(daemonMessage("en", "path_link_refused", params, "x", records)).toContain(english);
  expect(daemonMessage("zh-CN", "path_link_refused", params, "x", records)).toContain(chinese);
});

it("keeps the system's text of an unreadable path link as plain text, on a line of its own", () => {
  const params = { path: "a.ts", cause: "unreadable", detail: "Input/output error (os error 5)" };
  expect(daemonMessage("en", "path_link_refused", params, "x", records)).toMatch(/could not be read, so it is not opened\.\nInput\/output error \(os error 5\)$/);
  expect(daemonMessage("en", "path_link_refused", { path: "a.ts", cause: "other" }, "x", records)).not.toContain("\n");
});

it("words an outside_scope as not shown", () => {
  expect(daemonMessage("en", "outside_scope", { path: "/x" }, "x", records)).toContain("is not shown");
});

it("words every path link refusal that carries the system's text, an unknown cause included, in each catalog", () => {
  for (const cause of ["unreadable", "other", "a_future_cause"]) {
    const key = `daemon.${richMessageCode("path_link_refused", { path: "a", cause, detail: "x" })}`;
    for (const catalog of Object.values(CATALOGS)) expect(key in catalog, `${key}`).toBe(true);
  }
});

describe("the refusals of removing an account with its directory moved to the Trash", () => {
  it.each(["en", "zh-CN"] as const)("words each one in %s, naming what is in the way and counting the sessions", (language) => {
    const said = (code: string, params: Record<string, string>) => daemonMessage(language, code, params, "fallback", records);
    expect(said("account_has_running_sessions", { account: "a", name: "Work", sessions: "2" })).toContain(isolate("Work"));
    expect(said("account_has_running_sessions", { account: "a", name: "Work", sessions: "2" })).toContain("2");
    expect(said("account_directory_shared", { kind: "account", name: "Home", agent: "Codex" })).toContain(isolate("Home"));
    expect(said("account_directory_shared", { kind: "project", name: "Site" })).toContain(isolate("Site"));
    expect(said("account_directory_shared", { kind: "default_account", agent: "Grok Build" })).toContain(isolate("Grok Build"));
    for (const code of ["account_directory_protected", "account_directory_trash_failed"]) expect(said(code, { path: "/a", detail: "full" })).not.toBe("fallback");
    for (const cause of ["unanswered", "unreadable", "other_unlooked", "signing_in"]) expect(said("account_directory_trash_failed", { path: "/a", detail: "x", cause })).not.toContain("x:");
    // Each cause has a sentence of its own, and none restates the title's "could not remove" by saying the account was kept.
    expect(said("account_directory_trash_failed", { path: "/a", detail: "x", cause: "other_unlooked" })).not.toBe(said("account_directory_trash_failed", { path: "/a", detail: "x" }));
    expect(daemonMessage("en", "account_directory_protected", {}, "fallback", records)).not.toContain("kept");
  });

  it("words the trash failure as its sentence only where its detail is shown apart", () => {
    expect(richMessageCode("account_directory_trash_failed", { detail: "full" })).toBe("account_directory_trash_failed.summary");
    expect(richMessageCode("account_directory_trash_failed", { detail: "full", cause: "unreadable" })).toBe("account_directory_trash_failed.unreadable.summary");
    expect(richMessageCode("account_directory_trash_failed", { detail: "full", cause: "other_unlooked" })).toBe("account_directory_trash_failed.other_unlooked.summary");
    expect(richMessageCode("account_directory_trash_failed", { detail: "full", cause: "signing_in" })).toBe("account_directory_trash_failed.signing_in.summary");
    // Only an account's removal has the cause: a project's folder has no sign-in.
    expect(richMessageCode("project_directory_trash_failed", { detail: "full", cause: "signing_in" })).toBe("project_directory_trash_failed.summary");
  });
});

describe("a refused content search pattern or file mask", () => {
  const detail = "regex parse error:\n    reindex(\n           ^\nerror: unclosed group";
  const pattern = (params: Record<string, string>, language: Language = "en") => daemonMessage(language, "invalid_search_pattern", { detail, ...params }, "x", records);
  const mask = (params: Record<string, string>, language: Language = "en") => daemonMessage(language, "invalid_file_mask", { glob: "src/[a", detail: "unclosed character class; missing ']'", ...params }, "x", records);

  it("words a regular expression from why and where it fails, the offset shown as a 1-based character, never the crate's text", () => {
    expect(pattern({ cause: "unclosed_group", offset: "7" })).toBe("The regular expression is not valid: the parenthesis at character 8 is never closed.");
    expect(pattern({ cause: "unclosed_group", offset: "7" }, "zh-CN")).toBe("正则表达式有误：第 8 个字符处的括号没有闭合。");
    expect(pattern({ cause: "unopened_group", offset: "0" })).toContain("closing parenthesis at character 1 has no opening one");
    expect(pattern({ cause: "line_break" })).toBe("The regular expression is not valid: it matches a line break, which a search line by line never finds.");
    expect(pattern({ cause: "other", offset: "3" })).toBe("The regular expression is not valid at character 4.");
    for (const cause of ["unclosed_group", "unopened_group", "unclosed_class", "invalid_repetition", "invalid_escape", "unsupported", "line_break", "other"]) {
      for (const language of Object.keys(CATALOGS) as Language[]) {
        const text = pattern({ cause, offset: "7" }, language);
        expect(text, `${cause} ${language}`).not.toContain("regex parse error");
        expect(text, `${cause} ${language}`).not.toContain("{");
      }
    }
  });

  it("counts the character a regular expression fails at as the user sees it, an emoji as one, given the query", () => {
    // "😀" is two UTF-16 units: the daemon's offset of the "(" is 3, the third character.
    expect(pattern({ cause: "unclosed_group", offset: "3", query: "😀a(" })).toContain("the parenthesis at character 3 is never closed");
    expect(pattern({ cause: "unclosed_group", offset: "3" })).toContain("at character 4");
  });

  it("falls back to the code's own sentence for a cause this client does not know, or a place-naming cause with no offset", () => {
    expect(pattern({ cause: "something_new", offset: "2" })).toBe("The regular expression is not valid at character 3.");
    expect(pattern({ cause: "unclosed_group" })).toBe("The regular expression is not valid.");
    expect(pattern({})).toBe("The regular expression is not valid.");
  });

  it("words a glob of the file mask from why it fails, naming the glob", () => {
    expect(mask({ cause: "unclosed_class" })).toBe(`The file mask ${isolate("src/[a")} is not valid: the bracket is never closed.`);
    expect(mask({ cause: "unclosed_class" }, "zh-CN")).toBe(`文件掩码 ${isolate("src/[a")} 有误：方括号没有闭合。`);
    expect(mask({ cause: "unclosed_alternation", glob: "*.{md" })).toContain("Commas separate patterns, even inside braces.");
    expect(mask({ cause: "other" })).toBe(`The file mask ${isolate("src/[a")} is not valid.`);
    expect(mask({ cause: "something_new" })).toBe(`The file mask ${isolate("src/[a")} is not valid.`);
    expect(mask({ cause: "unclosed_class" })).not.toContain("missing");
  });
});

it("words a refusal of several dropped files as the lead and a line to a file, and the images-only refusal with its limit as a number", () => {
  const params = droppedFilesParams([
    { name: "docs", code: "dropped_file_folder", params: { name: "docs" }, message: "" },
    { name: "n.txt", code: "dropped_file_images_only", params: { name: "n.txt", limit_mib: "10" }, message: "" },
  ]);
  const lines = daemonMessage("en", "dropped_files_refused", params, "fallback", records).split("\n");
  expect(lines[0]).toBe("These files were not attached, each for its own reason:");
  expect(lines[1]).toBe(`${isolate("docs")} is a folder, and only files can be attached.`);
  expect(lines[2]).toContain("10 MiB");
  expect(daemonMessage("en", "dropped_file_images_only", { name: "n.txt", limit_mib: "10" }, "fallback", records)).toContain("up to 10 MiB");
});

it("words why the daemon failed a dropped file in the language, with a generic sentence for a failure it has no words for", () => {
  const entry = (name: string, code: string, message: string) => ({ name, code, params: {}, message });
  const params = droppedFilesParams([
    entry("a.txt", "session_not_running", "daemon english"),
    entry("b.txt", "a_code_from_a_newer_daemon", "raw daemon english"),
    entry("c.txt", "unexpected_error", "TypeError: x is undefined"),
  ]);
  const lines = daemonMessage("en", "dropped_files_refused", params, "fallback", records).split("\n");
  expect(lines.slice(1)).toEqual([
    `${isolate("a.txt")} could not be attached. This session is not running.`,
    `${isolate("b.txt")} could not be attached. The operation could not be completed.`,
    `${isolate("c.txt")} could not be attached. Something unexpected went wrong.`,
  ]);
  const zh = daemonMessage("zh-CN", "dropped_files_refused", params, "fallback", records);
  expect(zh).not.toContain("daemon english");
  expect(zh).not.toContain("raw daemon english");
  expect(zh).not.toContain("TypeError");
});

describe("why a dropped file failed, as a plain-text line says it", () => {
  const entry = (name: string, code: string, message: string) => ({ name, code, params: {}, message });
  const lineOf = (entries: ReturnType<typeof entry>[], language: Language = "en", uncatalogued?: Parameters<typeof daemonMessage>[6]) =>
    daemonMessage(language, "dropped_files_refused", droppedFilesParams(entries), "fallback", records, false, uncatalogued).split("\n").slice(1);

  it.each(["connection_closed", "request_timed_out"])("is the failure's own message for the client's own code %s, which the client already worded in the language", (code) => {
    expect(lineOf([entry("a.txt", code, "The connection to the daemon was lost.")])).toEqual([`${isolate("a.txt")} could not be attached. The connection to the daemon was lost.`]);
    const zh = lineOf([entry("a.txt", code, "与守护进程的连接已断开。")], "zh-CN");
    expect(zh[0]).toContain("与守护进程的连接已断开。");
  });

  it("is what the caller's own wording of an uncatalogued failure says, where it gives one", () => {
    const wording = (failure: { code: string; message: string }) => (failure.code === "a_code_from_a_newer_daemon" ? `Worded for ${failure.message.length}` : undefined);
    expect(lineOf([entry("a.txt", "a_code_from_a_newer_daemon", "raw")], "en", wording)).toEqual([`${isolate("a.txt")} could not be attached. Worded for 3`]);
  });

  it("is the catalog's sentence for a catalogued code even when the caller words uncatalogued ones", () => {
    expect(lineOf([entry("a.txt", "session_not_running", "x")], "en", () => undefined)).toEqual([`${isolate("a.txt")} could not be attached. This session is not running.`]);
  });

  it("is the generic sentence for an uncatalogued failure where the caller gives no wording, or declines to", () => {
    const generic = `${isolate("a.txt")} could not be attached. The operation could not be completed.`;
    expect(lineOf([entry("a.txt", "a_code_from_a_newer_daemon", "raw")])).toEqual([generic]);
    expect(lineOf([entry("a.txt", "a_code_from_a_newer_daemon", "raw")], "en", () => undefined)).toEqual([generic]);
  });
});

describe("a slash command the agent would not run as written", () => {
  it("names the command run in its place where the daemon offers one", () => {
    const params = { agent: "OpenCode", command: "/probe", offered: "/probecmd" };
    expect(messageCode("command_not_recognised", params)).toBe("command_not_recognised");
    expect(daemonMessage("en", "command_not_recognised", params, "x", records)).toContain(isolate("/probecmd"));
  });

  it("is worded with the command offered whatever its params, the no-such-command reading having a code of its own", () => {
    expect(messageCode("command_not_recognised", { agent: "OpenCode", command: "/zzz", offered: "" })).toBe("command_not_recognised");
  });

  it("says the agent has no such command under command_not_found", () => {
    const params = { agent: "OpenCode", command: "/zzz" };
    expect(messageCode("command_not_found", params)).toBe("command_not_found");
    const text = daemonMessage("en", "command_not_found", params, "x", records);
    expect(text).toBe(`${isolate("OpenCode")} has no command ${isolate("/zzz")}, so the command was not sent. Clear it from the input box if it is still there.`);
    expect(CATALOGS.en?.["daemon.command_not_found.alertTitle"]).toBe("Command not sent");
  });
});

it("words the timeout a script was stopped at in its unit, whatever the language, with no plural noun after a number", () => {
  expect(daemonMessage("en", "script_timed_out", { timeout_seconds: "600" }, "x", records)).toBe("The script did not finish within 10 minutes, so it was stopped and no session was started. Shorten the script or raise its timeout.");
  expect(daemonMessage("en", "script_timed_out", { timeout_seconds: "45" }, "x", records)).toContain("within 45 seconds,");
  expect(daemonMessage("ja", "script_timed_out", { timeout_seconds: "7200" }, "x", records)).toContain("2 時間以内");
});

it("words an unconfirmed stash as the draft alone, whether or not a message waits on it", () => {
  for (const params of [{ agent: "Claude Code" }, { agent: "Claude Code", message: "none" }] as Array<Record<string, string>>) {
    const message = daemonMessage("en", "draft_save_unconfirmed", params, "fallback", records);
    expect(message).toContain("may still hold the draft");
    expect(message).not.toContain("waiting");
  }
});

describe("no usable account", () => {
  const accounts = JSON.stringify([
    { agent: "Claude Code", account: "Default", cause: "disabled" },
    { agent: "Codex", account: "Work", cause: "quota_exhausted" },
    { agent: "Codex", account: "Spare", cause: "from_a_newer_daemon" },
  ]);

  it("names every account passed over with why, the default one by its localized name and an unknown cause plainly", () => {
    expect(daemonMessage("en", "no_usable_account", { accounts }, "fallback", records).replace(/[\u2066-\u2069]/g, "")).toBe(
      "No account can run a session: Default (Claude Code) is disabled, Work (Codex) has reached its usage limit, Spare (Codex) cannot be used.",
    );
    expect(daemonMessage("zh-CN", "no_usable_account", { accounts }, "fallback", records).replace(/[\u2066-\u2069]/g, "")).toContain("Work（Codex）已达到使用限制");
  });

  it("names an agent that is not installed, which has no account", () => {
    const list = JSON.stringify([{ agent: "Grok", cause: "agent_not_installed" }]);
    expect(daemonMessage("en", "no_usable_account", { accounts: list }, "fallback", records).replace(/[\u2066-\u2069]/g, "")).toBe("No account can run a session: Grok is not installed.");
  });

  it("says that sharing is being changed for an account passed over for it", () => {
    const sharing = JSON.stringify([{ agent: "Codex", account: "Work", cause: "sharing_in_progress" }]);
    expect(daemonMessage("en", "no_usable_account", { accounts: sharing }, "fallback", records).replace(/[\u2066-\u2069]/g, "")).toBe(
      "No account can run a session: Work (Codex) is having its sharing changed.",
    );
  });

  it.each([undefined, "", "not json", "[]", "{}", "[null]", JSON.stringify([{ agent: "Codex" }])])("keeps the daemon's text when the list is %s", (list) => {
    expect(daemonMessage("en", "no_usable_account", list === undefined ? {} : { accounts: list }, "fallback", records)).toBe("fallback");
  });
});
