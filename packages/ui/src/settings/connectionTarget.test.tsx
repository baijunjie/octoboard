// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import type { RemoteConnectionCapability, RemoteConnectionTarget } from "../platform";
import { mountHost } from "../test/mountHost";
import { connectionHosts, targetPort, useConnectionTarget } from "./connectionTarget";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const flush = () => act(async () => {});

it("lists the host a remote window connects to first, then the daemon's addresses, each once and in order", () => {
  expect(connectionHosts({ host: "10.1.2.3", port: 22 }, ["my-mac.local", "10.1.2.3", "192.168.1.5", "my-mac.local"])).toEqual(["10.1.2.3", "my-mac.local", "192.168.1.5"]);
  expect(connectionHosts(null, ["b", "a", "b"])).toEqual(["b", "a"]);
  expect(connectionHosts({ host: "h", port: 22 }, [])).toEqual(["h"]);
  expect(connectionHosts(null, [])).toEqual([]);
});

it("gives the target's port only where it is not the default one", () => {
  expect(targetPort({ host: "h", port: 2200 })).toBe(2200);
  expect(targetPort({ host: "h", port: 22 })).toBeUndefined();
  expect(targetPort(null)).toBeUndefined();
  expect(targetPort(undefined)).toBeUndefined();
});

/** What `useConnectionTarget` gives, as the shell answers. */
function mountTarget(connection: RemoteConnectionCapability | undefined) {
  let seen: RemoteConnectionTarget | null | undefined;
  function Probe() {
    seen = useConnectionTarget(connection);
    return null;
  }
  mountHost(<Probe />);
  return () => seen;
}
const capability = (target: () => Promise<RemoteConnectionTarget>): RemoteConnectionCapability => ({ retryNow: async () => {}, onUp: () => () => {}, target });

it("has no target in a window that holds no connection, and asks nothing", async () => {
  const seen = mountTarget(undefined);
  await flush();
  expect(seen()).toBeNull();
});

it("is undefined while the shell has not answered, then the host and port it gives", async () => {
  let settle!: (target: RemoteConnectionTarget) => void;
  const answer = { reply: new Promise<RemoteConnectionTarget>((resolve) => (settle = resolve)) };
  const target = vi.fn(() => answer.reply);
  const seen = mountTarget(capability(target));
  expect(seen()).toBeUndefined();
  await act(async () => settle({ host: "10.1.2.3", port: 2200 }));
  expect(seen()).toEqual({ host: "10.1.2.3", port: 2200 });
  expect(target).toHaveBeenCalledTimes(1);
});

it("has no target where the shell cannot tell, so that the daemon's own addresses alone are offered", async () => {
  const seen = mountTarget(capability(() => Promise.reject(new Error("no connection"))));
  await flush();
  expect(seen()).toBeNull();
});
