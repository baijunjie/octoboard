// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { messageText } from "../../i18n/catalog";
import { partSelector } from "../../primitives";
import { providerLabel } from "../../agents/providers";
import { FIRST_WRITE_DELAY_MS } from "../../components/announce/StatusAnnouncer";
import { errorAlerts } from "../../components/alerts/errorAlerts";
import { accountOf, workspaceOf, projectOf, snapshotState } from "../../fixtures/builders";
import { t } from "../../i18n/language";
import type { ClientRequestBody, ConnectionCheck, ExtensionPackage, ServerOverriddenBy } from "../../protocol";
import { DEFAULT_SETTINGS, type Daemon, trackConnectionTest, useDaemonStore } from "../../store";
import { fakeTimers, flushPromises } from "../../test/clock";
import { click, withoutIsolates } from "../../test/dom";
import { daemonError } from "../../test/daemonError";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { TEST_PROVIDERS } from "../../test/testProviders";
import { ConnectionSection, unconnectedServers, useConnectionTests, useRetestUnconnected } from "./connectionTests";
import { OverriddenNote } from "./OverriddenNote";
import { signInKey } from "./useConnectorSignIns";
import type { KeptListing } from "./useExtensionLibrary";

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
  const found = [...container.querySelectorAll(partSelector.chip)].filter((chip) => withoutIsolates(chip.textContent) === text);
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
  expect(note.textContent).toBe(messageText("en", "settings.extensions.connection.failure.serverError"));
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
  expect(withoutCount.querySelectorAll(partSelector.chip)).toHaveLength(1);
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
  expect(container.querySelector("p")?.textContent).toBe(messageText("en", "settings.extensions.connection.failure.serverError"));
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

const TESTING = "Testing the connection…";
/** What the status regions in `container` say. */
const announced = (container: HTMLElement) => [...container.querySelectorAll('[role="status"]')].map((region) => region.textContent).join("");
const passDelay = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

it("says a test is running in plain readable text, with no spinner and no announcer, in place of the last result, where the section mounts on a test already running", async () => {
  fakeTimers({ now: NOW });
  const container = mountHost(<ConnectionSection connection={check({ result: "failed", message: "old" })} running />);
  expect(lineText(container)).toContain(TESTING);
  expect(lineText(container)).not.toContain("Test failed");
  expect(lineText(container)).not.toContain("old");
  expect(lineText(container)).not.toContain("Just now");
  expect(lineText(container)).not.toContain(messageText("en", "settings.extensions.serverStatus.notTestedYet"));
  expect(container.querySelector("h4")!.textContent).toBe("Connection test");
  expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
  expect(container.querySelector('[role="progressbar"], svg')).toBeNull();
  await passDelay(FIRST_WRITE_DELAY_MS);
  expect(container.querySelector('[role="status"], [aria-live]')).toBeNull();
  expect(announced(container)).toBe("");
});

it("announces a test that starts while the section is shown: the visible line is hidden from assistive technology and the status region says it once its first-write delay has passed", async () => {
  fakeTimers({ now: NOW });
  const container = mountHost(<ConnectionSection connection={check({ result: "failed", message: "old" })} running={false} />);
  await passDelay(FIRST_WRITE_DELAY_MS);
  expect(announced(container)).toBe("");
  container.render(<ConnectionSection connection={check({ result: "failed", message: "old" })} running />);
  expect(container.querySelector('[aria-hidden="true"]')?.textContent).toBe(TESTING);
  expect(announced(container)).toBe("");
  await passDelay(FIRST_WRITE_DELAY_MS);
  expect(announced(container)).toBe(TESTING);
  expect(lineText(container)).not.toContain("old");
  expect(container.querySelector('[role="progressbar"], svg')).toBeNull();
});

it("announces the next test that starts while the section is still shown once the test it mounted on has ended", async () => {
  fakeTimers({ now: NOW });
  const ended = check({ result: "unreachable", message: "refused" });
  const container = mountHost(<ConnectionSection connection={undefined} running />);
  await passDelay(FIRST_WRITE_DELAY_MS);
  expect(announced(container)).toBe("");
  container.render(<ConnectionSection connection={ended} running={false} />);
  expect(lineText(container)).toContain("Unreachable");
  container.render(<ConnectionSection connection={ended} running />);
  expect(container.querySelector('[aria-hidden="true"]')?.textContent).toBe(TESTING);
  expect(announced(container)).toBe("");
  await passDelay(FIRST_WRITE_DELAY_MS);
  expect(announced(container)).toBe(TESTING);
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

/** A connector or plugin package as the listing gives it, enabled unless `fields` say otherwise. */
function packageOf(id: string, kind: ExtensionPackage["kind"], fields: Partial<ExtensionPackage> = {}): ExtensionPackage {
  return { id, kind, origin: "created", name: id, skills: [], auto_update: false, enabled: true, created_at: 1, current_version: "", versions: [], ...fields };
}
const connectorOf = (id: string, connection?: ConnectionCheck, fields: Partial<ExtensionPackage> = {}) =>
  packageOf(id, "connector", { connector: { type: "local", command: "serve", args: [], env: {} }, ...(connection && { connection }), ...fields });
const serverOf = (name: string, connection?: ConnectionCheck) => ({
  name,
  revision: 0,
  definition: { type: "remote" as const, url: `https://${name}.example.com/mcp`, transport: "streamable_http" as const, headers: {} },
  ...(connection && { connection }),
});
const pluginOf = (id: string, servers: ReturnType<typeof serverOf>[], fields: Partial<ExtensionPackage> = {}) => packageOf(id, "plugin", { plugin_servers: servers, servers: servers.map((server) => server.name), ...fields });
const listing = (items: readonly ExtensionPackage[], status: KeptListing<ExtensionPackage>["status"] = "ready"): KeptListing<ExtensionPackage> => ({ items, status, failure: undefined, retry: () => {}, retrying: false });
const byTarget = (targets: readonly { extension: string; server?: string }[]) => [...targets].sort((a, b) => signInKey(a.extension, a.server).localeCompare(signInKey(b.extension, b.server)));

const NOT_CONNECTED = [
  ["unreachable", check({ result: "unreachable", message: "refused" })],
  ["auth_required", check({ result: "auth_required" })],
  ["failed", check({ result: "failed", message: "x" })],
  ["left_out", check({ result: "left_out", reason: "secret_not_set" })],
  ["a result this build does not know", check({ result: "later_result" as never })],
] as const;

it.each(NOT_CONNECTED)("names a connector whose latest test found %s, by its id alone", (_, connection) => {
  expect(unconnectedServers([connectorOf("ext-a", connection)])).toEqual([{ extension: "ext-a" }]);
});

it("names a connector that was never tested, and leaves out one that connected, however many tools it listed", () => {
  expect(unconnectedServers([connectorOf("ext-new"), connectorOf("ext-ok", check({ result: "connected", tools: 0 })), connectorOf("ext-ok2", check({ result: "connected" }))])).toEqual([{ extension: "ext-new" }]);
});

it("names a plugin's servers that are not connected by the plugin's id and the server's name, and leaves out those that connected or are turned off", () => {
  const plugin = pluginOf("ext-p", [serverOf("fresh"), serverOf("broken", check({ result: "failed", message: "x" })), serverOf("fine", check({ result: "connected", tools: 2 })), serverOf("off", check({ result: "unreachable" }))], { disabled_servers: ["off"] });
  expect(byTarget(unconnectedServers([plugin]))).toEqual(byTarget([{ extension: "ext-p", server: "fresh" }, { extension: "ext-p", server: "broken" }]));
});

it("leaves out a disabled connector, a disabled plugin whatever its servers found, and a skill package", () => {
  const broken = check({ result: "failed", message: "x" });
  expect(
    unconnectedServers([
      connectorOf("ext-off", broken, { enabled: false }),
      connectorOf("ext-off-untested", undefined, { enabled: false }),
      pluginOf("ext-p-off", [serverOf("api", broken), serverOf("new")], { enabled: false }),
      packageOf("ext-skill", "skill", { skills: [{ name: "s", dir: "" }] }),
    ]),
  ).toEqual([]);
});

it("names nothing for a plugin that lists no servers, or for no packages", () => {
  expect(unconnectedServers([])).toEqual([]);
  expect(unconnectedServers([packageOf("ext-bare", "plugin")])).toEqual([]);
  expect(unconnectedServers([pluginOf("ext-empty", [])])).toEqual([]);
});

/** Mounts `useRetestUnconnected` over a daemon whose answers to `test_connector` come from `respond`, and shows what the
 * store holds as running. `render` shows the hook again over another listing in the same mount; `away` unmounts it and
 * `back` mounts it afresh. */
function mountRetest(packages: KeptListing<ExtensionPackage>, respond: (body: ClientRequestBody) => unknown = () => ({ type: "connector_tested", id: null, extension: "x", connection: check({ result: "connected" }) }), prepare: (store: Daemon["store"]) => void = () => {}) {
  const sent: ClientRequestBody[] = [];
  const held = testDaemon({ request: async (body) => (sent.push(body), respond(body) as never) });
  prepare(held.store);
  function Retest({ listed }: { listed: KeptListing<ExtensionPackage> }) {
    useRetestUnconnected(listed);
    const running = useDaemonStore((s) => [...s.runningConnectionTests].sort().join("|"));
    return <span data-running>{running}</span>;
  }
  const container = mountHost(<Retest listed={packages} />, { daemon: held });
  return {
    container,
    sent,
    daemon: held,
    running: () => container.querySelector("[data-running]")?.textContent ?? "",
    render: (listed: KeptListing<ExtensionPackage>) => container.render(<Retest listed={listed} />),
    away: () => container.render(null),
    back: (listed: KeptListing<ExtensionPackage>) => container.render(<Retest listed={listed} />),
  };
}
const targetsSent = (sent: readonly ClientRequestBody[]) => byTarget(sent.map((body) => (body.type === "test_connector" ? { extension: body.extension, ...(body.server !== undefined && { server: body.server }) } : { extension: `unexpected ${body.type}` })));

it("tests each server not connected once the listing is ready, as the daemon is asked: a plugin's server by the plugin's id and the server's name, a connector by its id alone", async () => {
  const { sent } = mountRetest(listing([connectorOf("ext-a", check({ result: "unreachable" })), pluginOf("ext-p", [serverOf("api")])]));
  await flushPromises();
  expect(targetsSent(sent)).toEqual(byTarget([{ extension: "ext-a" }, { extension: "ext-p", server: "api" }]));
  // A connector's request carries no server at all, not an undefined one.
  expect(Object.keys(sent.find((body) => body.type === "test_connector" && body.extension === "ext-a")!)).toEqual(["type", "extension"]);
});

it("sends nothing while the first listing is still loading or failed, and tests once it is ready in the same mount", async () => {
  const { sent, render } = mountRetest(listing([], "loading"));
  await flushPromises();
  expect(sent).toEqual([]);
  render({ ...listing([], "failed"), failure: new Error("no") });
  await flushPromises();
  expect(sent).toEqual([]);
  render(listing([connectorOf("ext-a")]));
  await flushPromises();
  expect(sent).toEqual([{ type: "test_connector", extension: "ext-a" }]);
});

it("tests once for each mount: a later listing, such as the broadcast after a test that still did not connect, starts no second round", async () => {
  const { sent, render } = mountRetest(listing([connectorOf("ext-a", check({ result: "unreachable" }))]));
  await flushPromises();
  expect(sent).toHaveLength(1);
  render(listing([connectorOf("ext-a", check({ result: "unreachable", at: NOW + 1 }))]));
  await flushPromises();
  render(listing([connectorOf("ext-a", check({ result: "unreachable", at: NOW + 1 })), connectorOf("ext-new")]));
  await flushPromises();
  expect(sent).toHaveLength(1);
});

it("tests again when the section is mounted again", async () => {
  const first = mountRetest(listing([connectorOf("ext-a", check({ result: "failed", message: "x" }))]));
  await flushPromises();
  expect(first.sent).toHaveLength(1);
  first.away();
  await flushPromises();
  first.back(listing([connectorOf("ext-a", check({ result: "failed", message: "x" }))]));
  await flushPromises();
  expect(first.sent).toEqual([{ type: "test_connector", extension: "ext-a" }, { type: "test_connector", extension: "ext-a" }]);
});

it("does not send a test of a server whose test already runs in this window, and leaves that run alone", async () => {
  const { sent, daemon } = mountRetest(listing([connectorOf("ext-a"), connectorOf("ext-b"), pluginOf("ext-p", [serverOf("api"), serverOf("docs")])]), undefined, (store) => {
    trackConnectionTest(store, signInKey("ext-a"), "started");
    trackConnectionTest(store, signInKey("ext-p", "api"), "started");
  });
  await flushPromises();
  expect(targetsSent(sent)).toEqual(byTarget([{ extension: "ext-b" }, { extension: "ext-p", server: "docs" }]));
  // The runs this mount did not start are still the other test's.
  expect(daemon.store.getState().runningConnectionTests.has(signInKey("ext-a"))).toBe(true);
  expect(daemon.store.getState().runningConnectionTests.has(signInKey("ext-p", "api"))).toBe(true);
});

it("tracks each automatic test as running until its answer, as a manual test is", async () => {
  const answers: ((reply: unknown) => void)[] = [];
  const reply = { type: "connector_tested", id: null, extension: "x", connection: check({ result: "connected" }) };
  const { running } = mountRetest(listing([connectorOf("ext-a"), pluginOf("ext-p", [serverOf("api")])]), () => new Promise((resolve) => void answers.push(resolve)));
  await flushPromises();
  expect(running().split("|").sort()).toEqual([signInKey("ext-a"), signInKey("ext-p", "api")].sort());
  await act(async () => answers[0]!(reply));
  expect(running().split("|")).toHaveLength(1);
  await act(async () => answers[1]!(reply));
  expect(running()).toBe("");
});

it("raises no error alert when an automatic test is refused, and stops saying it runs", async () => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  const { sent, running } = mountRetest(listing([connectorOf("ext-a"), pluginOf("ext-p", [serverOf("api")])]), () => {
    throw daemonError("unknown_extension", { extension: "ext-a" });
  });
  await flushPromises();
  expect(sent).toHaveLength(2);
  expect(report).not.toHaveBeenCalled();
  expect(running()).toBe("");
  report.mockRestore();
});

const claude = providerLabel(t, TEST_PROVIDERS, "claude");
const codex = providerLabel(t, TEST_PROVIDERS, "codex");

function mountOverridden(overriddenBy: readonly ServerOverriddenBy[] | undefined) {
  const main = workspaceOf("c-main", "Main");
  const daemon = testDaemon({
    state: snapshotState({
      workspaces: [main],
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
