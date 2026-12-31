// @vitest-environment jsdom
import { format } from "../i18n/catalog";
import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";

import { setLanguage } from "../i18n/language";
import { LanguageProvider } from "../i18n/react";
import type { NotificationCapability, PlatformAdapter, RemoteDaemonEntry, RemoteDaemonHandedOutcome, RemoteDaemonLeftBehind, RemoteDaemonsCapability } from "../platform";
import { afterQueuedWork } from "../test/clock";
import { MAC_HOST } from "../test/hosts";
import { mountHost } from "../test/mountHost";
import { LAUNCH_NOTICE_TARGET, useLaunchNotice } from "./useLaunchNotice";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const entryOf = (id: string, name: string): RemoteDaemonEntry => ({ id, name, host: `${id}.example.com`, port: 22, user: "u", auth: "device", keyPath: null, fingerprint: null, octoboarddPath: null, deviceKey: { declined: false, file: null, mark: null } });
const STAGING = entryOf("staging", "Staging");
const LAB = entryOf("lab", "Home lab");

const MISMATCH: RemoteDaemonLeftBehind = { id: "staging", outcome: { outcome: "generation_mismatch", remoteGeneration: 1, localGeneration: 2, remoteVersion: "1.0.0", localVersion: "2.0.0", updateOffered: false } };

const leftBehind = vi.fn(async (): Promise<RemoteDaemonLeftBehind[]> => []);
const ensurePermission = vi.fn(async () => true);
const notify = vi.fn(async (_notification: { title: string; body: string; target?: string }) => {});
const onChosen = vi.fn((_items: RemoteDaemonHandedOutcome[]) => {});
let announce: ((ids: string[]) => void) | undefined;
let choose: ((target: string) => void) | undefined;

beforeEach(() => {
  setLanguage("en");
  leftBehind.mockReset().mockResolvedValue([]);
  ensurePermission.mockReset().mockResolvedValue(true);
  notify.mockReset().mockResolvedValue(undefined);
  onChosen.mockClear();
  announce = undefined;
  choose = undefined;
});

const capability = {
  leftBehind: () => leftBehind(),
  onLaunchNotice: (listener) => {
    announce = listener;
    return () => {};
  },
} as RemoteDaemonsCapability;

function platformWith(notifications: NotificationCapability | undefined): PlatformAdapter {
  return { kind: "tauri", host: MAC_HOST, remoteDaemons: capability, notifications };
}

const NOTIFICATIONS: NotificationCapability = {
  ensurePermission: () => ensurePermission(),
  notify: (notification) => notify(notification),
  onChosen: (listener) => {
    choose = listener;
    return () => {};
  },
};

function Probe({ entries, entriesRead, onChosen: chosen }: { entries: RemoteDaemonEntry[]; entriesRead: boolean; onChosen: (items: RemoteDaemonHandedOutcome[]) => void }) {
  useLaunchNotice(capability, { entries, entriesRead }, chosen);
  return null;
}

async function mount({ entries = [STAGING, LAB], entriesRead = true, notifications = NOTIFICATIONS }: { entries?: RemoteDaemonEntry[]; entriesRead?: boolean; notifications?: NotificationCapability | null } = {}) {
  const container = mountHost(null, { platform: platformWith(notifications ?? undefined) });
  const render = async (next: { entries: RemoteDaemonEntry[]; entriesRead: boolean }) => {
    await act(async () => container.render(<LanguageProvider><Probe {...next} onChosen={onChosen} /></LanguageProvider>));
  };
  await render({ entries, entriesRead });
  return render;
}

it("waits for the saved devices to be read before naming the devices of the notice, and raises it once", async () => {
  const render = await mount({ entries: [], entriesRead: false });
  await act(async () => announce!(["staging", "lab"]));
  expect(notify).not.toHaveBeenCalled();
  await render({ entries: [STAGING, LAB], entriesRead: true });
  expect(notify).toHaveBeenCalledOnce();
  expect(notify.mock.calls[0][0]).toEqual({
    title: format("en", "remoteDaemons.leftBehind.notification.title", { count: 2 }),
    body: format("en", "remoteDaemons.leftBehind.notification.body", { count: 2, names: "\u2068Staging\u2069 and \u2068Home lab\u2069" }),
    target: LAUNCH_NOTICE_TARGET,
  });
  // The list changing again does not raise it again.
  await render({ entries: [STAGING], entriesRead: true });
  expect(notify).toHaveBeenCalledOnce();
});

it("uses the singular for one device", async () => {
  await mount();
  await act(async () => announce!(["lab"]));
  expect(notify.mock.calls[0][0]).toMatchObject({ title: format("en", "remoteDaemons.leftBehind.notification.title", { count: 1 }), body: format("en", "remoteDaemons.leftBehind.notification.body", { count: 1, names: "\u2068Home lab\u2069" }) });
});

it("raises nothing where the system does not give the permission", async () => {
  ensurePermission.mockResolvedValue(false);
  await mount();
  await act(async () => announce!(["staging"]));
  expect(ensurePermission).toHaveBeenCalledOnce();
  expect(notify).not.toHaveBeenCalled();
});

it("raises nothing without a notification capability", async () => {
  await mount({ notifications: null });
  await act(async () => announce!(["staging"]));
  expect(notify).not.toHaveBeenCalled();
});

it("is best-effort: a failing permission or notification call neither throws nor leaves an alert", async () => {
  ensurePermission.mockRejectedValueOnce(new Error("no permission service"));
  await mount();
  await act(async () => announce!(["staging"]));
  expect(notify).not.toHaveBeenCalled();
  notify.mockRejectedValueOnce(new Error("could not show"));
  await act(async () => announce!(["staging"]));
  expect(notify).toHaveBeenCalledOnce();
  await afterQueuedWork();
});

it("hands the version mismatches still left behind to the page once the notice's notification is chosen, and nothing for any other target", async () => {
  leftBehind.mockResolvedValue([MISMATCH]);
  const chosen = vi.fn();
  const container = mountHost(null, { platform: platformWith(NOTIFICATIONS) });
  await act(async () => container.render(<LanguageProvider><Probe entries={[STAGING]} entriesRead onChosen={chosen} /></LanguageProvider>));
  await act(async () => choose!("session:s-1"));
  expect(leftBehind).not.toHaveBeenCalled();
  expect(chosen).not.toHaveBeenCalled();
  await act(async () => choose!(LAUNCH_NOTICE_TARGET));
  expect(chosen).toHaveBeenCalledOnce();
  expect(chosen).toHaveBeenCalledWith([MISMATCH]);
});

it("hands nothing over where no device is left behind by then, or where reading them fails", async () => {
  const chosen = vi.fn();
  const container = mountHost(null, { platform: platformWith(NOTIFICATIONS) });
  await act(async () => container.render(<LanguageProvider><Probe entries={[STAGING]} entriesRead onChosen={chosen} /></LanguageProvider>));
  await act(async () => choose!(LAUNCH_NOTICE_TARGET));
  expect(leftBehind).toHaveBeenCalledOnce();
  leftBehind.mockRejectedValueOnce(new Error("gone"));
  await act(async () => choose!(LAUNCH_NOTICE_TARGET));
  expect(leftBehind).toHaveBeenCalledTimes(2);
  expect(chosen).not.toHaveBeenCalled();
});
