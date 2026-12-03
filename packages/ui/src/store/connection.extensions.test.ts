// @vitest-environment jsdom
import { expect, it, vi } from "vitest";

import type { Event } from "../protocol";
import { createDaemon, createInertDaemon } from ".";
import type { ExtensionChangeEvent } from "./extensionListeners";
import type { WindowNotification } from "./notifications";

const client = vi.hoisted(() => ({ onEvent: undefined as ((event: Event) => void) | undefined }));
vi.mock("../daemon-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../daemon-client")>()),
  DaemonClient: class {
    onEvent(listener: (event: Event) => void) { client.onEvent = listener; }
    onEvents() {}
    onConnectionChange() {}
    onRetryPendingChange() {}
  },
}));

const listed: Event = { type: "extension_list", id: null, extensions: [] };

it("hands the broadcast changes to the extension library to every listener in order, never as a notification, and stops at the unsubscribe", () => {
  const daemon = createDaemon({ origin: "http://localhost:1234", key: "k" });
  const heard: ExtensionChangeEvent[] = [];
  const notifications: WindowNotification[] = [];
  daemon.onNotification((notification) => notifications.push(notification));
  const unsubscribe = daemon.onExtensionChange((event) => heard.push(event));
  client.onEvent!(listed);
  client.onEvent!({ type: "extension_rules", id: null, extension: "e", rules: [], revision: 1, max_rules: 32 });
  expect(heard.map((event) => event.type)).toEqual(["extension_list", "extension_rules"]);
  expect(notifications).toEqual([]);
  unsubscribe();
  client.onEvent!(listed);
  expect(heard).toHaveLength(2);
});

it("does not hand a reply to a request of this window to the listeners", () => {
  const daemon = createDaemon({ origin: "http://localhost:1234", key: "k" });
  const heard: ExtensionChangeEvent[] = [];
  daemon.onExtensionChange((event) => heard.push(event));
  client.onEvent!({ ...listed, id: "r-1" } as Event);
  expect(heard).toEqual([]);
});

it("has a subscription on the inert daemon that hears nothing and unsubscribes", () => {
  expect(createInertDaemon().onExtensionChange(() => {})()).toBeUndefined();
});
