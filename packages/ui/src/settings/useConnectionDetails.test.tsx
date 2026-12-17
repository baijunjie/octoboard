// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { errorAlerts } from "../components/alerts/errorAlerts";
import { LanguageProvider } from "../i18n/react";
import type { ConnectionDetails, Event } from "../protocol";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { useConnectionDetails, type ShownConnectionDetails } from "./useConnectionDetails";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SNAPSHOT: ConnectionDetails = { text: "octoboard+ssh://me@my-mac.local:22?name=my-mac", qr: ["1"] };
const at = (host: string, port = 22): ConnectionDetails => ({ text: `octoboard+ssh://me@${host}:${port}`, qr: [host] });

/** A reply the test settles when it chooses, so that what is shown while it is awaited can be read. */
function pending() {
  let settle!: (reply: Event) => void;
  let fail!: (error: Error) => void;
  const reply = new Promise<Event>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  return { reply, settle, fail };
}

/** Mounts a component that shows what `useConnectionDetails` gives for the props, rerendered with `show`. `snapshot`
 * is the details the daemon's snapshot holds, which `reload` changes. */
function mountDetails(request: (body: unknown) => Promise<Event>) {
  const daemon = testDaemon({ request: request as never });
  let result!: ShownConnectionDetails;
  let snapshot = SNAPSHOT;
  function Probe({ host, port }: { host: string | undefined; port: number | undefined }) {
    result = useConnectionDetails(snapshot, host, port);
    return null;
  }
  let last: { host: string | undefined; port: number | undefined } = { host: undefined, port: undefined };
  const container = mountHost(<LanguageProvider><Probe host={undefined} port={undefined} /></LanguageProvider>, { daemon });
  const render = async () => {
    await act(async () => container.render(<LanguageProvider><Probe host={last.host} port={last.port} /></LanguageProvider>));
  };
  const show = async (host: string | undefined, port?: number) => {
    last = { host, port };
    await render();
  };
  const reload = async (next: ConnectionDetails) => {
    snapshot = next;
    await render();
  };
  return { show, reload, shown: () => result.details, result: () => result };
}

const answering = (host: string, port?: number): Event => ({ type: "connection_details", id: null, connection: at(host, port) });
const flush = () => act(async () => {});

it("asks no request for the snapshot's own host and port, however the host is cased, nor for no host", async () => {
  const request = vi.fn(async () => answering("x"));
  const { show, shown } = mountDetails(request);
  await show("MY-MAC.local", 22);
  await show("my-mac.local");
  await show(undefined);
  expect(request).not.toHaveBeenCalled();
  expect(shown()).toEqual(SNAPSHOT);
});

it("shows the daemon's answer for another host, asked with the host and no port where none is given", async () => {
  const request = vi.fn(async () => answering("192.168.1.5"));
  const { show, shown } = mountDetails(request);
  await show("192.168.1.5");
  expect(request).toHaveBeenCalledTimes(1);
  const asked = (request.mock.calls[0] as unknown as [{ type: string; host: string; ssh_port?: number }])[0];
  expect(asked.type).toBe("connection_details");
  expect(asked.host).toBe("192.168.1.5");
  expect(asked.ssh_port).toBeUndefined();
  expect(shown()).toEqual(at("192.168.1.5"));
});

it("asks again for the snapshot's own host at another SSH port", async () => {
  const request = vi.fn(async () => answering("my-mac.local", 2200));
  const { show, shown } = mountDetails(request);
  await show("my-mac.local", 2200);
  expect(request).toHaveBeenCalledWith({ type: "connection_details", host: "my-mac.local", ssh_port: 2200 });
  expect(shown()).toEqual(at("my-mac.local", 2200));
});

it("keeps the details last shown while the next host's are awaited, then shows them", async () => {
  const second = pending();
  const request = vi.fn(async (body: unknown) => ((body as { host: string }).host === "a" ? answering("a") : second.reply));
  const { show, shown } = mountDetails(request);
  await show("a");
  expect(shown()).toEqual(at("a"));
  await show("b");
  expect(shown()).toEqual(at("a"));
  await act(async () => second.settle(answering("b")));
  expect(shown()).toEqual(at("b"));
});

it("shows the snapshot's details while the first answer is awaited", async () => {
  const first = pending();
  const { show, shown } = mountDetails(() => first.reply);
  await show("a");
  expect(shown()).toEqual(SNAPSHOT);
  await act(async () => first.settle(answering("a")));
  expect(shown()).toEqual(at("a"));
});

it("drops an answer that comes after another host was chosen", async () => {
  const slow = pending();
  const request = vi.fn(async (body: unknown) => ((body as { host: string }).host === "a" ? slow.reply : answering("b")));
  const { show, shown } = mountDetails(request);
  await show("a");
  await show("b");
  expect(shown()).toEqual(at("b"));
  await act(async () => slow.settle(answering("a")));
  expect(shown()).toEqual(at("b"));
});

it("reports pending while the answer for the host asked for is awaited, and not once it is shown", async () => {
  const first = pending();
  const { show, result } = mountDetails(() => first.reply);
  expect(result().pending).toBe(false);
  await show("a");
  expect(result().pending).toBe(true);
  await act(async () => first.settle(answering("a")));
  expect(result().pending).toBe(false);
  expect(result().shownHost).toBe("a");
});

it("reports a refused host as failed, with no alert, keeping the details shown and the host they name", async () => {
  const request = vi.fn(async (body: unknown) => {
    if ((body as { host: string }).host === "bad") throw new Error("refused");
    return answering("a");
  });
  const { show, shown, result } = mountDetails(request);
  await show("a");
  await show("bad");
  await flush();
  expect(result().failed).toBe(true);
  expect(result().pending).toBe(false);
  expect(shown()).toEqual(at("a"));
  expect(result().shownHost).toBe("a");
  expect(errorAlerts.getSnapshot()).toHaveLength(0);
});

it("keeps showing the details last shown, not the last answered, while another host's are awaited or refused", async () => {
  const request = vi.fn(async (body: unknown) => {
    if ((body as { host: string }).host === "c") throw new Error("refused");
    return answering((body as { host: string }).host);
  });
  const { show, shown, result } = mountDetails(request);
  await show("b");
  expect(shown()).toEqual(at("b"));
  await show("my-mac.local");
  expect(shown()).toEqual(SNAPSHOT);
  await show("c");
  await flush();
  expect(result().failed).toBe(true);
  expect(shown()).toEqual(SNAPSHOT);
  expect(result().shownHost).toBe("my-mac.local");
  expect(result().shownPort).toBe(22);
});

it("asks again for a host that failed once the choice has moved off it, and shows the answer", async () => {
  let refuse = true;
  const request = vi.fn(async (body: unknown) => {
    if ((body as { host: string }).host === "b" && refuse) throw new Error("refused");
    return answering((body as { host: string }).host);
  });
  const { show, shown, result } = mountDetails(request);
  await show("a");
  await show("b");
  await flush();
  expect(result().failed).toBe(true);
  // The caller puts its choice back on the host shown; choosing the failed one again is a new attempt.
  await show("a");
  expect(result().failed).toBe(false);
  refuse = false;
  await show("b");
  await flush();
  expect(result().failed).toBe(false);
  expect(shown()).toEqual(at("b"));
  expect(request).toHaveBeenCalledTimes(3);
});

it("asks again when the snapshot's details change under a host asked for, so that a new fingerprint shows", async () => {
  const request = vi.fn(async (body: unknown) => ({ type: "connection_details", id: null, connection: { text: `octoboard+ssh://me@${(body as { host: string }).host}:22?fingerprint=${request.mock.calls.length}`, qr: ["q"] } }) as Event);
  const { show, reload, shown } = mountDetails(request);
  await show("a");
  expect(shown().text).toBe("octoboard+ssh://me@a:22?fingerprint=1");
  await reload({ text: "octoboard+ssh://me@my-mac.local:22?fingerprint=new", qr: ["1"] });
  expect(request).toHaveBeenCalledTimes(2);
  expect(shown().text).toBe("octoboard+ssh://me@a:22?fingerprint=2");
});

