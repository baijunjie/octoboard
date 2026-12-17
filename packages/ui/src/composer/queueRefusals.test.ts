// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { format, translatorFor, type MessageKey } from "../i18n/catalog";
import { LANGUAGES } from "../i18n/languages";
import { queueFailureLine } from "./queueRefusals";

const records = { consoles: new Map(), projects: new Map(), sessions: new Map() };

describe("the line a queued message's mark gives for why it came back", () => {
  // Without the isolation marks a name is wrapped in, to compare with plain text.
  const line = (code: string, params: Record<string, string>, language: (typeof LANGUAGES)[number] = "en") =>
    queueFailureLine(language, { code, params, message: "English text" }, records, translatorFor(language)).replace(/[\u2068\u2069]/g, "");

  it("says to remove what is left of a message only partly written before sending it again", () => {
    const text = line("message_left_in_part", { agent: "Codex", queue: "back" });
    expect(text).toContain("Only part of a message from the app went into this session's input box, so it was not sent.");
    expect(text).toContain("Remove any part of it still in the input box, then send it again from the queue.");
  });

  it("says to remove a message the agent did not send from the input box if it is still there", () => {
    expect(line("message_not_sent", { agent: "Claude Code", queue: "back" })).toContain(
      "If it is still in the input box, remove it before sending it again from the queue.",
    );
  });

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

  it("says in English that the message is back on its row to send again from the queue", () => {
    for (const [code, params] of rowCases) expect(line(code, params), code).toContain("from the queue");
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

  // The row's step for a message left in part and the queued alert's own end the same way: what is left is removed from
  // the input box before the message is sent from the queue.
  it.each(LANGUAGES)("ends the queued alert of a message left in part with the step its row gives, in %s", (language) => {
    const alert = format(language, "daemon.message_left_in_part.queued", { agent: "Codex" }).replace(/[\u2068\u2069]/g, "");
    const step = format(language, "daemon.message_left_in_part.queued.recovery", {});
    expect(alert.endsWith(step), language).toBe(true);
    expect(step, language).not.toBe(format(language, "daemon.message_left_in_part.recovery", {}));
  });

  // Turkish words a message "mesaj" in the keys of a queued row and of a message left in part.
  it("words a message as a mesaj in Turkish where a queued row or a message left in part says it", () => {
    const keys: MessageKey[] = [
      "daemon.message_left_in_part",
      "daemon.message_left_in_part.summary",
      "daemon.message_left_in_part.recovery",
      "daemon.message_left_in_part.queued",
      "daemon.message_left_in_part.queued.summary",
      "daemon.message_left_in_part.queued.recovery",
      "daemon.message_left_in_part.alertTitle",
      "queue.failureRemedy.sendAgain",
      "queue.failureRemedy.notTaken",
      "queue.failureRemedy.checkFirst",
    ];
    for (const key of keys) {
      const text = format("tr", key, { agent: "Codex" });
      expect(text.toLocaleLowerCase("tr"), key).not.toContain("ileti");
    }
    for (const key of keys.filter((key) => key !== "queue.failureRemedy.notTaken" && !key.endsWith(".recovery"))) {
      expect(format("tr", key, { agent: "Codex" }), key).toContain("esaj");
    }
  });

  // The Turkish copy of the waiting notices and of a message not sent says "mesaj" too ("iletişim kutusu", a dialog, is
  // another word).
  it("words a message as a mesaj in the Turkish waiting notices and message-not-sent copy", () => {
    const keys: MessageKey[] = [
      "daemon.draft_save_unconfirmed",
      "daemon.draft_save_unconfirmed.summary",
      "daemon.draft_save_unconfirmed.recovery",
      "daemon.message_waits_on_input",
      "daemon.message_waits_on_input.summary",
      "daemon.message_waits_on_input.recovery",
      "daemon.typing_held",
      "daemon.typing_held.summary",
      "daemon.typing_blocked",
      "daemon.typing_blocked.summary",
      "daemon.typing_blocked.recovery",
      "daemon.typing_blocked.details",
      "daemon.typing_blocked.alertTitle",
      "daemon.message_not_sent",
      "daemon.message_not_sent.queued",
      "daemon.message_not_sent.retry",
      "daemon.message_not_sent.alertTitle",
      "daemon.draft_restore_unconfirmed",
      "daemon.draft_restore_unconfirmed.summary",
      "daemon.draft_restore_unconfirmed.details",
      "error.recovery.unsentMessage",
      "error.recovery.submitRetry",
      "queue.failureRemedy.checkFirst",
    ];
    for (const key of keys) {
      const text = format("tr", key, { agent: "Codex", enter: "Enter", detail: "x" }).toLocaleLowerCase("tr");
      expect(text, key).not.toMatch(/ileti(?!ş)/);
    }
  });

  // The step after a message not taken says "if so" of the summary's maybe, and does not use the verb of withdrawing a
  // queued message, which is another action.
  it("words the steps that take a message out of the input box as a removal, not a withdrawal, in French, Arabic and Indonesian", () => {
    expect(format("fr", "queue.failureRemedy.notTaken", {})).not.toMatch(/retir/i);
    expect(format("fr", "queue.failureRemedy.notTaken", {})).toContain("supprimez");
    expect(format("ar", "queue.failureRemedy.notTaken", {})).toContain("إن كان الأمر كذلك");
    // So do the French steps that take the message, or what is left of it, out of the input box.
    const removals: MessageKey[] = [
      "daemon.message_not_sent.queued",
      "daemon.message_left_in_part",
      "daemon.message_left_in_part.recovery",
      "daemon.message_left_in_part.queued",
      "daemon.message_left_in_part.queued.recovery",
      "error.recovery.unsentMessage",
      "daemon.typing_blocked",
      "daemon.typing_blocked.recovery",
    ];
    for (const key of removals) {
      const text = format("fr", key, { agent: "Codex" });
      expect(text, key).not.toMatch(/retir/i);
      expect(text, key).toMatch(/supprimez/i);
    }
    expect(format("id", "queue.failureRemedy.notTaken", {})).toContain("Jika demikian");
  });
});
