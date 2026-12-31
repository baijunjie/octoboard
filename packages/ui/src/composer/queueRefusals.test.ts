// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { format, translatorFor, type MessageKey } from "../i18n/catalog";
import { LANGUAGES } from "../i18n/languages";
import { queueFailureLine } from "./queueRefusals";

const records = { workspaces: new Map(), projects: new Map(), sessions: new Map() };

describe("the line a queued message's mark gives for why it came back", () => {
  // Without the isolation marks a name is wrapped in, to compare with plain text.
  const line = (code: string, params: Record<string, string>, language: (typeof LANGUAGES)[number] = "en") =>
    queueFailureLine(language, { code, params, message: "English text" }, records, translatorFor(language)).replace(/[\u2068\u2069]/g, "");

  it("gives the step of a refused command after its reason", () => {
    expect(line("command_not_found", { agent: "Claude Code", command: "/nope", queue: "back" })).toBe(
      `${format("en", "daemon.command_not_found.summary", { agent: "Claude Code", command: "/nope" })} ${format("en", "daemon.command_not_found.recovery", {})}`,
    );
  });

  it("adds nothing to a failure with no step of its own", () => {
    expect(line("message_not_sent", { agent: "Claude Code", queue: "back" })).toBe(
      format("en", "daemon.message_not_sent.queued", { agent: "Claude Code" }),
    );
    expect(line("message_diverted_by_view", { agent: "Claude Code", queue: "back" })).toBe(
      format("en", "daemon.message_diverted_by_view", { agent: "Claude Code" }),
    );
  });

  // Each of these carries the message's own text (`detail`) for an alert to hand back, and its alert's remedy points at
  // that copy below the alert, or at the input box to send it from: the row shows the message itself, and is where it is
  // sent again from.
  const detail = "Please review the diff in src/app.ts and summarise it";
  const rowCases: [string, Record<string, string>, MessageKey][] = [
    ["message_not_taken", { agent: "Claude Code", detail, queue: "back" }, "queue.failureRemedy.notTaken"],
    ["message_not_delivered", { agent: "Claude Code", detail, queue: "back" }, "queue.failureRemedy.sendAgain"],
    ["message_given_back_unsent", { agent: "Claude Code", detail, queue: "back" }, "queue.failureRemedy.sendAgain"],
    ["message_dropped_at_cancel", { agent: "Claude Code", detail, queue: "back" }, "queue.failureRemedy.sendAgain"],
    ["message_maybe_dropped_at_cancel", { agent: "Claude Code", detail, queue: "back" }, "queue.failureRemedy.checkFirst"],
    ["message_cleared_after_cancel", { agent: "Claude Code", detail, queue: "back" }, "queue.failureRemedy.sendAgain"],
    ["message_cleared_after_cancel", { agent: "Claude Code", detail, cleared: "part", queue: "back" }, "daemon.message_left_in_part.queued.recovery"],
  ];

  it.each(LANGUAGES)("words the row of a message carried with its text by the queue, never by the alert, in %s", (language) => {
    for (const [code, params, key] of rowCases) {
      const text = line(code, params, language);
      const name = `${code}${params.cleared ? ".part" : ""} in ${language}`;
      expect(text, name).not.toContain(detail);
      expect(text, name).not.toContain("\n");
      expect(text, name).not.toContain("{");
      expect(text.endsWith(format(language, key, {})), name).toBe(true);
      const alertRemedy = `${code === "message_cleared_after_cancel" && params.cleared ? "daemon.message_cleared_after_cancel.part" : `daemon.${code}`}.recovery` as MessageKey;
      expect(text, name).not.toContain(format(language, alertRemedy, {}));
    }
  });

  it.each(LANGUAGES)("carries the remedy in %s, with no placeholder left", (language) => {
    const partly = line("message_left_in_part", { agent: "Codex", queue: "back" }, language);
    expect(partly).toContain(format(language, "daemon.message_left_in_part.queued.recovery", {}));
    expect(partly).not.toContain("{");
    expect(line("message_not_sent", { agent: "Codex", queue: "back" }, language)).not.toContain("{");
  });

  it("gives the step of a command the agent would have run another for after its reason", () => {
    const params = { agent: "Claude Code", command: "/stats", offered: "/status", queue: "back" };
    expect(line("command_not_recognised", params)).toBe(
      `${format("en", "daemon.command_not_recognised.summary", params)} ${format("en", "daemon.command_not_recognised.recovery", {})}`.replace(/[\u2068\u2069]/g, ""),
    );
  });

  it.each(LANGUAGES)("ends the line of each failure with a step of its own on that step, in %s", (language) => {
    const cases: [string, Record<string, string>, MessageKey][] = [
      ["message_left_in_part", { agent: "Codex", queue: "back" }, "daemon.message_left_in_part.queued.recovery"],
      ["command_not_found", { agent: "Codex", command: "/nope", queue: "back" }, "daemon.command_not_found.recovery"],
      ["command_not_recognised", { agent: "Codex", command: "/stats", offered: "/status", queue: "back" }, "daemon.command_not_recognised.recovery"],
    ];
    for (const [code, params, key] of cases) {
      expect(line(code, params, language).endsWith(format(language, key, {})), `${code} in ${language}`).toBe(true);
    }
  });

  // A message the agent did not send may still be in the input box, and sending it again from the queue would write it
  // after that text: its queued wording says to take it out first, which the plain wording does not.
  it.each(LANGUAGES)("words a queued message the agent did not send apart from the plain one, with the agent named, in %s", (language) => {
    const params = { agent: "AgentX" };
    const queued = format(language, "daemon.message_not_sent.queued", params);
    expect(queued).toContain("AgentX");
    expect(queued).not.toContain("{");
    expect(queued).not.toBe(format(language, "daemon.message_not_sent", params));
    if (language !== "en") expect(queued).not.toBe(format("en", "daemon.message_not_sent.queued", params));
  });

  // The step that refers back to the summary ("If so") makes sense only after a message_not_taken's own, which says the
  // message may still be in the input box.
  it.each(LANGUAGES)("gives the step that refers back to the summary only to a message not taken, in %s", (language) => {
    const step = format(language, "queue.failureRemedy.notTaken", {});
    for (const [code, params] of rowCases) {
      expect(line(code, params, language).includes(step), `${code} in ${language}`).toBe(code === "message_not_taken");
    }
  });
});
