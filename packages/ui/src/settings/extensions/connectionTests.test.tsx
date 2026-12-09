// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { providerLabel } from "../../agents/providers";
import { errorAlerts } from "../../components/alerts/errorAlerts";
import { accountOf, consoleOf, projectOf, snapshotState } from "../../fixtures/builders";
import { t } from "../../i18n/language";
import type { ClientRequestBody, ConnectionCheck, ServerOverriddenBy } from "../../protocol";
import { DEFAULT_SETTINGS } from "../../store";
import { fakeTimers } from "../../test/clock";
import { click, withoutIsolates } from "../../test/dom";
import { daemonError } from "../../test/daemonError";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { TEST_PROVIDERS } from "../../test/testProviders";
import { ConnectionSection, useConnectionTests } from "./connectionTests";
import { OverriddenNote } from "./OverriddenNote";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 5, 1, 12);
const MINUTE = 60_000;

const check = (fields: Partial<ConnectionCheck> & Pick<ConnectionCheck, "result">): ConnectionCheck => ({ at: NOW, ...fields });
const lineText = (container: HTMLElement) => withoutIsolates(container.textContent)!;

it.each([
  ["connected without a tool count", check({ result: "connected" }), "Connected"],
  ["a server that needs a sign-in or credentials", check({ result: "auth_required", message: "HTTP 401" }), "Needs sign-in or credentials"],
  ["a server that could not be reached", check({ result: "unreachable", message: "connection refused" }), "Unreachable"],
  ["a failed test", check({ result: "failed", message: "the server sent no tools list" }), "Test failed"],
  ["a server left out", check({ result: "left_out", reason: "variable_not_set" }), "Not tried"],
] as const)("words the connection test of %s", (_, connection, label) => {
  fakeTimers({ now: NOW });
  const container = mountHost(<ConnectionSection connection={connection} running={false} />);
  expect(lineText(container)).toContain(label);
  if (connection.message) expect(lineText(container)).toContain(connection.message);
  expect(lineText(container)).toContain("Just now");
});

/** The deepest elements whose whole text is `text`: the part of the line that says it. */
const partsSaying = (container: HTMLElement, text: string) =>
  [...container.querySelectorAll("*")].filter((element) => withoutIsolates(element.textContent) === text && ![...element.children].some((child) => withoutIsolates(child.textContent) === text));
/** The part of the line that says `text`, found by its words. */
const partSaying = (container: HTMLElement, text: string) => {
  const found = partsSaying(container, text);
  expect(found, `a part saying "${text}"`).toHaveLength(1);
  return found[0]!;
};
const precedes = (first: Element, second: Element) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

/** The badge (`StatusBadge`'s chip) whose words are `text`, as the row list draws its tool count. */
const chipSaying = (container: HTMLElement, text: string) => {
  const found = [...container.querySelectorAll('[data-slot="chip"]')].filter((chip) => withoutIsolates(chip.textContent) === text);
  expect(found, `a badge saying "${text}"`).toHaveLength(1);
  return found[0]!;
};

it.each([
  ["one tool", check({ result: "connected", tools: 1 }), "1 tool"],
  ["tools", check({ result: "connected", tools: 3 }), "3 tools"],
  ["no tools", check({ result: "connected", tools: 0 }), "0 tools"],
] as const)("words the connection test of connected with %s: the badge says Connected, and the count follows it as a badge of its own with no dot before it", (_, connection, count) => {
  fakeTimers({ now: NOW });
  const container = mountHost(<ConnectionSection connection={connection} running={false} />);
  const badge = chipSaying(container, "Connected");
  const tools = chipSaying(container, count);
  expect(badge.contains(tools)).toBe(false);
  expect(tools.contains(badge)).toBe(false);
  expect(precedes(badge, tools)).toBe(true);
  expect(tools.querySelector('[aria-hidden="true"]')).toBeNull();
  expect(lineText(container)).not.toContain("·");
});

it("shows the age of a test in the heading's line, not in the result line", () => {
  fakeTimers({ now: NOW });
  const container = mountHost(<ConnectionSection connection={check({ result: "connected", tools: 2, at: NOW - 5 * MINUTE })} running={false} />);
  const heading = container.querySelector("h4")!;
  expect(heading.textContent).toBe("Connection test");
  const age = partSaying(container, "5 minutes ago");
  expect(heading.parentElement!.contains(age)).toBe(true);
  expect(precedes(heading, age)).toBe(true);
  const result = chipSaying(container, "Connected").parentElement!;
  expect(result.contains(age)).toBe(false);
  expect(heading.parentElement!.contains(result)).toBe(false);
});

it("puts the reason note in a paragraph of its own under the badge line, with no middle dot", () => {
  fakeTimers({ now: NOW });
  const container = mountHost(<ConnectionSection connection={check({ result: "failed", failure: "server_error", message: "x" })} running={false} />);
  const note = container.querySelector("p")!;
  expect(note.textContent).toBe("The server answered with an error.");
  const badges = chipSaying(container, "Test failed").parentElement!;
  expect(badges.contains(note)).toBe(false);
  expect(badges.nextElementSibling).toBe(note);
  expect(lineText(container)).not.toContain("·");
});

it("keeps the result words alone in the badge and has no tool count where the test did not connect", () => {
  fakeTimers({ now: NOW });
  const failed = mountHost(<ConnectionSection connection={check({ result: "failed", tools: 3, message: "the server sent no tools list" })} running={false} />);
  expect(chipSaying(failed, "Test failed")).toBeDefined();
  expect(lineText(failed)).not.toMatch(/\d tools?\b/);
  const withoutCount = mountHost(<ConnectionSection connection={check({ result: "connected" })} running={false} />);
  expect(lineText(withoutCount)).not.toMatch(/\d tools?\b/);
  expect(chipSaying(withoutCount, "Connected")).toBeDefined();
  expect(withoutCount.querySelectorAll('[data-slot="chip"]')).toHaveLength(1);
});

it.each([
  ["no_server", "This connector has no server."],
  ["variable_not_set", "A variable of this server has no value."],
  ["secret_not_set", "A secret of this server is not set or cannot be read."],
  ["definition_unreadable", "The plugin’s definition of this server could not be read."],
  ["given_unreadable", "The values given to this server could not be read."],
  ["from_a_newer_daemon", "Not tried: from_a_newer_daemon"],
])("words the reason %s a server was left out for", (reason, words) => {
  fakeTimers({ now: NOW });
  const container = mountHost(<ConnectionSection connection={check({ result: "left_out", reason })} running={false} />);
  expect(lineText(container)).toContain(words);
});

it.each([
  [{ failure: "http_status", status: 401 }, "The server answered with HTTP status 401."],
  [{ failure: "http_status" }, "The server answered with an error status."],
  [{ failure: "sign_in_needed" }, "The sign-in this server needs is missing or no longer accepted."],
  [{ failure: "timed_out" }, "The server did not answer in time."],
  [{ failure: "connect_failed", message: "os error 61" }, "Could not connect to the server."],
  [{ failure: "request_refused" }, "The daemon would not send the request."],
  [{ failure: "session_ended" }, "The server ended the session."],
  [{ failure: "no_answer" }, "The server gave no answer to its start-up or tool-list request."],
  [{ failure: "answer_not_json" }, "The server’s answer was not valid JSON."],
  [{ failure: "tools_not_a_list" }, "The server’s list of tools was not a list."],
  [{ failure: "output_too_large" }, "The server’s answer was too large."],
  [{ failure: "no_sse_endpoint" }, "The server did not announce an endpoint on its event stream."],
  [{ failure: "command_not_found" }, "The command was not found on the daemon host."],
  [{ failure: "start_failed", message: "permission denied" }, "The command could not be started."],
  [{ failure: "process_exited", exit_code: 2 }, "The server’s process ended with exit code 2."],
  [{ failure: "process_exited" }, "The server’s process ended."],
  [{ failure: "server_error", message: "bad token" }, "The server answered with an error."],
  [{ failure: "internal_error" }, "The test failed inside the daemon."],
  [{ failure: "transport_failed", message: "unexpected end of file" }, "The server was reached, but the exchange with it broke down."],
] as const)("words the failure %j in the app's own words", (fields, words) => {
  fakeTimers({ now: NOW });
  const container = mountHost(<ConnectionSection connection={check({ result: "failed", ...fields })} running={false} />);
  expect(lineText(container)).toContain(words);
});

it("puts the server's or the system's own words under the account, as a diagnostic, not in its place", () => {
  fakeTimers({ now: NOW });
  const container = mountHost(<ConnectionSection connection={check({ result: "failed", failure: "server_error", message: "invalid_token: expired" })} running={false} />);
  expect(container.querySelector(".diagnostic-block")?.textContent).toContain("invalid_token: expired");
  expect(container.querySelector("p")?.textContent).toBe("The server answered with an error.");
});

it("says only the result for a failure this build does not know, with the server's words as the detail", () => {
  fakeTimers({ now: NOW });
  const container = mountHost(<ConnectionSection connection={check({ result: "failed", failure: "from_a_newer_daemon", message: "odd" })} running={false} />);
  expect(lineText(container)).toContain("Test failed");
  expect(lineText(container)).not.toContain("from_a_newer_daemon");
  expect(lineText(container)).toContain("odd");
});

it("says how long ago the test ended", () => {
  fakeTimers({ now: NOW });
  const container = mountHost(<ConnectionSection connection={check({ result: "connected", tools: 2, at: NOW - 5 * MINUTE })} running={false} />);
  expect(lineText(container)).toContain("5 minutes ago");
});

it("says a server not tested has not been, with no age, and reads a result this build does not know as failed", () => {
  fakeTimers({ now: NOW });
  const untested = mountHost(<ConnectionSection connection={undefined} running={false} />);
  expect(untested.querySelector("h4")!.textContent).toBe("Connection test");
  expect(lineText(untested)).toBe("Connection testNot tested yet.");
  expect(lineText(mountHost(<ConnectionSection connection={check({ result: "later_result" as never })} running={false} />))).toContain("Test failed");
});

it("says a test is running, announced and without a spinner of its own, in place of the last result", () => {
  fakeTimers({ now: NOW });
  const container = mountHost(<ConnectionSection connection={check({ result: "failed", message: "old" })} running />);
  expect(lineText(container)).toContain("Testing the connection…");
  expect(lineText(container)).not.toContain("Test failed");
  expect(lineText(container)).not.toContain("old");
  expect(lineText(container)).not.toContain("Just now");
  expect(lineText(container)).not.toContain("Not tested yet.");
  expect(container.querySelector("h4")!.textContent).toBe("Connection test");
  expect(container.querySelector('[role="status"], [aria-live]')).not.toBeNull();
  expect(container.querySelector('[role="progressbar"], svg')).toBeNull();
});

/** One connector's connection as the listing gives it, with the button that tests it and whether one runs. */
function Probe({ listed, server }: { listed: ConnectionCheck | undefined; server?: string }) {
  const tests = useConnectionTests();
  return (
    <>
      <button type="button" onClick={() => tests.test("ext-a", server)}>test</button>
      <span data-running>{String(tests.running("ext-a", server))}</span>
      <ConnectionSection connection={listed} running={tests.running("ext-a", server)} />
    </>
  );
}

function mountProbe(respond: (body: ClientRequestBody) => unknown, listed?: ConnectionCheck, server?: string) {
  fakeTimers({ now: NOW });
  const sent: ClientRequestBody[] = [];
  const daemon = testDaemon({ request: async (body) => (sent.push(body), respond(body) as never) });
  const container = mountHost(<Probe listed={listed} server={server} />, { daemon });
  const test = () => click(container.querySelector("button"));
  return { container, sent, test };
}
const tested = (connection: ConnectionCheck) => ({ type: "connector_tested", id: null, extension: "ext-a", connection });

it("tests a connector by its id, and a plugin's server by the plugin's id and its name", async () => {
  const connector = mountProbe(() => tested(check({ result: "connected", tools: 2 })));
  await connector.test();
  expect(connector.sent).toEqual([{ type: "test_connector", extension: "ext-a" }]);
  const server = mountProbe(() => tested(check({ result: "connected", tools: 2 })), undefined, "api");
  await server.test();
  expect(server.sent).toEqual([{ type: "test_connector", extension: "ext-a", server: "api" }]);
});

it("runs one test of a server at a time: a press while it runs sends no second request", async () => {
  let answer!: (reply: unknown) => void;
  const { container, sent, test } = mountProbe(() => new Promise((resolve) => void (answer = resolve)));
  await test();
  expect(container.querySelector("[data-running]")!.textContent).toBe("true");
  await test();
  expect(sent).toHaveLength(1);
  await act(async () => answer(tested(check({ result: "connected" }))));
  expect(container.querySelector("[data-running]")!.textContent).toBe("false");
  await test();
  expect(sent).toHaveLength(2);
});

it("leaves what a test found to the listing: the answer itself shows nothing", async () => {
  const { container, test } = mountProbe(() => tested(check({ result: "left_out", reason: "secret_not_set" })));
  await test();
  expect(container.textContent).not.toContain("Not tried");
});

it("raises a refused test as an error alert, and stops saying it runs", async () => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  const { container, test } = mountProbe(() => { throw daemonError("unknown_extension", { extension: "ext-a" }); });
  await test();
  expect(report).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not test the connection" }));
  expect(container.querySelector("[data-running]")!.textContent).toBe("false");
  expect(container.textContent).not.toContain("Testing the connection");
  report.mockRestore();
});

const claude = providerLabel(t, TEST_PROVIDERS, "claude");
const codex = providerLabel(t, TEST_PROVIDERS, "codex");

function mountOverridden(overriddenBy: readonly ServerOverriddenBy[] | undefined) {
  const main = consoleOf("c-main", "Main");
  const daemon = testDaemon({
    state: snapshotState({
      consoles: [main],
      projects: [projectOf("p-web", main.id, "Website")],
      settings: { ...DEFAULT_SETTINGS, accounts: [accountOf("acc-work", "claude", "Work", "/cfg/claude-work")] },
    }),
  });
  return mountHost(<OverriddenNote overriddenBy={overriddenBy} />, { daemon });
}

it("says nothing where no agent runs its own server of the name", () => {
  expect(mountOverridden(undefined).textContent).toBe("");
  expect(mountOverridden([]).textContent).toBe("");
});

it("names the agent and where its own server comes from, the account or the project by name where known", () => {
  const container = mountOverridden([
    { agent: "claude", account: "acc-work", source: "account_config" },
    { agent: "claude", source: "account_config" },
    { agent: "codex", project: "p-web", source: "project_config" },
  ]);
  expect(container.querySelector("h4")!.textContent).toBe("Overridden");
  expect(container.querySelector("p")!.textContent).toBe("These agents’ own configurations define an MCP server of this name, which they use instead of this one:");
  expect(container.querySelector("ul")!.previousElementSibling).toBe(container.querySelector("p"));
  const lines = [...container.querySelectorAll("li")].map((item) => withoutIsolates(item.textContent));
  expect(lines).toEqual([
    `${claude}: the configuration of the account Work`,
    `${claude}: its account’s configuration`,
    `${codex}: the configuration of the project Website`,
  ]);
  expect([...container.querySelectorAll("[data-inline-reference]")].map((chip) => chip.textContent)).toEqual(["Work", "Website"]);
});

it("says a source this build does not know neutrally", () => {
  const lines = [...mountOverridden([{ agent: "claude", source: "from_a_newer_daemon" }]).querySelectorAll("li")].map((item) => withoutIsolates(item.textContent));
  expect(lines).toEqual([`${claude}: its own configuration`]);
});

it("leaves an account or project the window no longer holds unnamed", () => {
  const lines = [...mountOverridden([
    { agent: "claude", account: "acc-gone", source: "account_config" },
    { agent: "codex", project: "p-gone", source: "project_config" },
  ]).querySelectorAll("li")].map((item) => withoutIsolates(item.textContent));
  expect(lines).toEqual([`${claude}: its account’s configuration`, `${codex}: a project’s configuration`]);
});

it("says one agent in the singular", () => {
  const container = mountOverridden([{ agent: "claude", source: "account_config" }]);
  expect(container.querySelector("p")!.textContent).toBe("This agent’s own configuration defines an MCP server of this name, which it uses instead of this one:");
});
