// @vitest-environment jsdom
// The system notification of a session that starts waiting for the user, and the app icon's badge count: raised once per
// transition into waiting, after the first snapshot only, and choosing a notification opens the session it names. A
// notification is taken back once its session stops waiting or the window shows it to the user, and is not raised for a
// session that starts waiting while the window shows it to the user.
// Loaded first, as `main.tsx` loads it, so a guard that swallows the window's focus events fails these tests.
import "../input/focusGuard";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { workspaceOf, sessionOf } from "../fixtures/builders";
import { setLanguage, t } from "../i18n/language";
import type { NotificationWithdrawal, PlatformAdapter } from "../platform";
import type { Session, Settings } from "../protocol";
import { DEFAULT_SETTINGS } from "../store";
import { applyDaemonEvent } from "../store";
import { windowAttention } from "../components/announce/windowTestSupport";
import { withoutIsolates } from "../test/dom";
import { flushPromises } from "../test/clock";
import { BROWSER_HOST } from "../test/hosts";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { useWaitingNotifications } from "./useWaitingNotifications";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const main = workspaceOf("c-main", "Main");
const second = workspaceOf("c-second", "Second");
const fix = sessionOf("s-fix", main.id, undefined, "Fix header", "idle");
const triage = sessionOf("s-triage", second.id, undefined, "Triage", "working");
const waiting = (session: Session): Session => ({ ...session, status: "waiting_user" });

beforeEach(() => setLanguage("en"));

type ProbeProps = { ready: boolean; shown?: string; onOpen: (session: Session) => void };

function Probe({ ready, shown, onOpen }: ProbeProps): null {
  useWaitingNotifications(ready, shown, onOpen);
  return null;
}

type Notification = { title: string; body: string; target?: string };

type Withdraw = "resolves" | "rejects" | "absent";

function mount({ sessions = [fix, triage], ready = true, withChosen = true, settings = {}, shown, withdrawing = "resolves" }: { sessions?: Session[]; ready?: boolean; withChosen?: boolean; settings?: Partial<Settings>; shown?: string; withdrawing?: Withdraw } = {}) {
  const attend = windowAttention();
  let choose!: (target: string) => void;
  const unsubscribe = vi.fn();
  const notify = vi.fn((_: Notification) => Promise.resolve());
  const setBadge = vi.fn((_: number) => Promise.resolve());
  const withdraw = vi.fn((_: NotificationWithdrawal) => (withdrawing === "rejects" ? Promise.reject(new Error("cannot take back")) : Promise.resolve()));
  const platform: PlatformAdapter = {
    kind: "browser",
    host: BROWSER_HOST,
    notifications: {
      ensurePermission: () => Promise.resolve(true),
      notify,
      ...(withdrawing === "absent" ? {} : { withdraw }),
      ...(withChosen
        ? {
          onChosen: (listener: (target: string) => void) => {
            choose = listener;
            return unsubscribe;
          },
        }
        : {}),
    },
    badge: { set: setBadge },
  };
  const daemon = testDaemon({ state: { workspaces: new Map([main, second].map((c) => [c.id, c])), sessions: new Map(sessions.map((s) => [s.id, s])), settings: { ...DEFAULT_SETTINGS, ...settings } } });
  const onOpen = vi.fn<(session: Session) => void>();
  const host = mountHost(<Probe ready={ready} shown={shown} onOpen={onOpen} />, { daemon, platform });
  const settled = () => act(async () => void (await flushPromises()));
  return {
    daemon,
    notify,
    setBadge,
    withdraw,
    attend: (attended: boolean) => {
      attend(attended);
    },
    onOpen,
    unsubscribe,
    settled,
    render: (props: ProbeProps) => host.render(<Probe {...props} />),
    unmount: () => host.render(null),
    change: async (session: Session) => {
      await act(async () => applyDaemonEvent(daemon.store, { type: "session_upserted", session }));
      await settled();
    },
    remove: async (id: string) => {
      await act(async () => applyDaemonEvent(daemon.store, { type: "session_deleted", session: id }));
      await settled();
    },
    choose: (target: string) => act(async () => choose(target)),
  };
}

it("notifies a session that starts waiting, naming it and where it is, and carrying it as the target", async () => {
  const { notify, change, settled } = mount();
  await settled();
  expect(notify).not.toHaveBeenCalled();

  await change(waiting(triage));
  expect(notify).toHaveBeenCalledTimes(1);
  const [shown] = notify.mock.calls[0]!;
  expect(shown.title).toBe(t("notification.waiting.title"));
  expect(withoutIsolates(shown.body)).toContain(triage.title);
  expect(withoutIsolates(shown.body)).toContain(second.name);
  expect(shown.target).toBe(`session:${triage.id}`);
});

it("raises no notification while the daemon's switch is off, keeps the badge, and notifies a session that waits after it is turned on", async () => {
  const { notify, setBadge, change, settled, daemon } = mount({ settings: { notify_session_waiting: false } });
  await settled();
  await change(waiting(triage));
  expect(notify).not.toHaveBeenCalled();
  expect(setBadge).toHaveBeenLastCalledWith(1);

  await change(fix);
  await change(triage);
  daemon.store.setState({ settings: { ...DEFAULT_SETTINGS, notify_session_waiting: true } });
  await change(waiting(triage));
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify.mock.calls[0]![0].target).toBe(`session:${triage.id}`);
});

it("notifies as before for a daemon that sends no such setting", async () => {
  const { notify, change, settled, daemon } = mount();
  const { notify_session_waiting: _, ...older } = DEFAULT_SETTINGS;
  daemon.store.setState({ settings: older as Settings });
  await settled();
  await change(waiting(triage));
  expect(notify).toHaveBeenCalledTimes(1);
});

it("notifies once for each transition into waiting, so a session answered and waiting again notifies again", async () => {
  const { notify, change } = mount();
  await change(waiting(fix));
  await change({ ...waiting(fix), title: "Fix header again" });
  expect(notify).toHaveBeenCalledTimes(1);

  await change(fix);
  await change(waiting(fix));
  expect(notify).toHaveBeenCalledTimes(2);
  expect(notify.mock.calls.map(([shown]) => shown.target)).toEqual([`session:${fix.id}`, `session:${fix.id}`]);
});

it("notifies nothing for sessions already waiting when the first snapshot arrives, nor before it has", async () => {
  const { notify, setBadge, render, onOpen, change, settled } = mount({ sessions: [waiting(fix), triage], ready: false });
  await settled();
  expect(notify).not.toHaveBeenCalled();
  expect(setBadge).not.toHaveBeenCalled();
  // A session starting to wait before the snapshot is no transition against anything either.
  await change(waiting(triage));
  expect(notify).not.toHaveBeenCalled();

  render({ ready: true, onOpen });
  await settled();
  expect(notify).not.toHaveBeenCalled();
  expect(setBadge).toHaveBeenLastCalledWith(2);
});

it("keeps the badge at the number of waiting sessions", async () => {
  const { setBadge, change } = mount({ sessions: [waiting(fix), triage] });
  await change(waiting(triage));
  await change(fix);
  expect(setBadge.mock.calls.map(([count]) => count)).toEqual([1, 2, 1]);
});

it("opens the session whose notification is chosen, and nothing for another target or a session gone", async () => {
  const { onOpen, choose, change, remove } = mount();
  await change(waiting(triage));
  await choose("scheduled-task:t-1");
  // Another prefix of the same length, naming a session that is held.
  await choose(`project:${triage.id}`);
  await choose("something-else");
  expect(onOpen).not.toHaveBeenCalled();

  await choose(`session:${triage.id}`);
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: triage.id, workspace_id: second.id, status: "waiting_user" }));

  await remove(triage.id);
  await choose(`session:${triage.id}`);
  await choose("session:s-never-existed");
  expect(onOpen).toHaveBeenCalledTimes(1);
});

it("calls the latest onOpen it was given", async () => {
  const { onOpen: first, render, choose } = mount();
  const latest = vi.fn<(session: Session) => void>();
  render({ ready: true, onOpen: latest });
  await choose(`session:${fix.id}`);
  expect(latest).toHaveBeenCalledWith(expect.objectContaining({ id: fix.id }));
  expect(first).not.toHaveBeenCalled();
});

it("stops listening for chosen notifications when it unmounts", () => {
  const { unsubscribe, render, unmount } = mount();
  render({ ready: true, onOpen: () => {} });
  expect(unsubscribe).not.toHaveBeenCalled();
  unmount();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it("still notifies where the platform cannot hear a notification chosen", async () => {
  const { notify, change } = mount({ withChosen: false });
  await change(waiting(fix));
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify.mock.calls[0]![0].target).toBe(`session:${fix.id}`);
});

const targetOf = (session: Session) => `session:${session.id}`;
/** The withdrawal of the notifications carrying exactly these sessions' targets. */
const targetsOf = (...sessions: Session[]): NotificationWithdrawal => ({ kind: "targets", targets: sessions.map(targetOf) });

describe("a session that starts waiting while the window shows it to the user", () => {
  it("is not notified, but one the window does not show, or shows while it is not attended, is", async () => {
    const { notify, setBadge, change, attend } = mount({ shown: fix.id });
    await change(waiting(fix));
    expect(notify).not.toHaveBeenCalled();
    expect(setBadge).toHaveBeenLastCalledWith(1);
    await change(waiting(triage));
    expect(notify.mock.calls.map(([shownNotification]) => shownNotification.target)).toEqual([targetOf(triage)]);

    await change(fix);
    attend(false);
    await change(waiting(fix));
    expect(notify.mock.calls.map(([shownNotification]) => shownNotification.target)).toEqual([targetOf(triage), targetOf(fix)]);
  });
});

describe("taking back a notification", () => {
  /** Mounted with the first snapshot's own withdrawal already seen, so what a test asserts is what its steps caused. */
  async function mountSettled(options: Parameters<typeof mount>[0] = {}) {
    const mounted = mount(options);
    await mounted.settled();
    mounted.withdraw.mockClear();
    return mounted;
  }

  it.each(["answered", "removed"] as const)("withdraws a notified session's target once it is %s, and once only", async (how) => {
    const { withdraw, change, remove } = await mountSettled();
    await change(waiting(triage));
    expect(withdraw).not.toHaveBeenCalled();

    if (how === "answered") await change(triage);
    else await remove(triage.id);
    expect(withdraw).toHaveBeenCalledExactlyOnceWith(targetsOf(triage));
    await change({ ...fix, title: "Renamed" });
    expect(withdraw).toHaveBeenCalledOnce();
  });

  it("withdraws the sessions answered together in one call, and a session notified again is withdrawn again", async () => {
    const { withdraw, daemon, change, settled } = await mountSettled();
    await change(waiting(fix));
    await change(waiting(triage));
    await act(async () => {
      applyDaemonEvent(daemon.store, { type: "session_upserted", session: fix });
      applyDaemonEvent(daemon.store, { type: "session_upserted", session: triage });
    });
    await settled();
    expect(withdraw).toHaveBeenCalledExactlyOnceWith(targetsOf(fix, triage));

    await change(waiting(fix));
    await change(fix);
    expect(withdraw).toHaveBeenCalledTimes(2);
    expect(withdraw).toHaveBeenLastCalledWith(targetsOf(fix));
  });

  it("withdraws nothing for a session that stops waiting without having been notified", async () => {
    const { withdraw, change } = await mountSettled({ shown: fix.id });
    await change(waiting(fix));
    await change(fix);
    expect(withdraw).not.toHaveBeenCalled();
  });

  it("withdraws the shown session's notification once the window is attended, and not again", async () => {
    const { withdraw, change, render, onOpen, settled } = await mountSettled({ sessions: [fix, waiting(triage)] });
    await change(waiting(fix));
    render({ ready: true, shown: fix.id, onOpen });
    await settled();
    expect(withdraw).toHaveBeenCalledExactlyOnceWith(targetsOf(fix));

    // No longer pending: showing another session and coming back takes nothing back a second time.
    render({ ready: true, shown: undefined, onOpen });
    render({ ready: true, shown: fix.id, onOpen });
    await settled();
    expect(withdraw).toHaveBeenCalledOnce();
  });

  it("leaves the shown session's notification while the window is not attended, and withdraws it when the user comes back", async () => {
    const { withdraw, change, render, onOpen, attend, settled } = await mountSettled();
    await change(waiting(fix));
    attend(false);
    render({ ready: true, shown: fix.id, onOpen });
    await settled();
    expect(withdraw).not.toHaveBeenCalled();

    attend(true);
    await settled();
    expect(withdraw).toHaveBeenCalledExactlyOnceWith(targetsOf(fix));
  });

  it("leaves the notification of a session the window does not show", async () => {
    const { withdraw, change, render, onOpen, settled } = await mountSettled();
    await change(waiting(triage));
    render({ ready: true, shown: fix.id, onOpen });
    await settled();
    expect(withdraw).not.toHaveBeenCalled();
  });
});

describe("the first snapshot", () => {
  const other = sessionOf("s-other", second.id, undefined, "Other", "idle");

  it.each([
    ["some sessions wait", [waiting(fix), triage, waiting(other)], [fix, other]],
    ["every session waits", [waiting(fix), waiting(triage)], [fix, triage]],
    ["no session waits", [fix, triage], []],
    ["there are no sessions", [], []],
  ])("takes back every session notification but those of the sessions waiting, in one call, when %s", async (_, sessions, waitingNow) => {
    const { withdraw, notify, settled } = mount({ sessions });
    await settled();
    expect(notify).not.toHaveBeenCalled();
    expect(withdraw).toHaveBeenCalledExactlyOnceWith({ kind: "allBut", prefix: "session:", except: waitingNow.map(targetOf) });
  });

  it("withdraws nothing before the snapshot has arrived", async () => {
    const { withdraw, render, onOpen, settled } = mount({ sessions: [fix, triage], ready: false });
    await settled();
    expect(withdraw).not.toHaveBeenCalled();
    render({ ready: true, onOpen });
    await settled();
    expect(withdraw).toHaveBeenCalledOnce();
  });

  it("treats a session already waiting as one that may have a notification, withdrawing it when it is answered", async () => {
    const { withdraw, change, settled } = mount({ sessions: [waiting(fix), triage] });
    await settled();
    withdraw.mockClear();
    await change(fix);
    expect(withdraw).toHaveBeenCalledExactlyOnceWith(targetsOf(fix));
  });

  it("withdraws the notification an earlier window left for the session this one shows, once attended", async () => {
    const { withdraw, settled } = mount({ sessions: [waiting(fix), triage], shown: fix.id });
    await settled();
    expect(withdraw).toHaveBeenCalledWith(targetsOf(fix));
  });
});

describe("withdrawing is best-effort", () => {
  it.each<Withdraw>(["absent", "rejects"])("goes on notifying and badging where withdraw is %s", async (withdrawing) => {
    const { notify, setBadge, change, settled, remove } = mount({ sessions: [waiting(fix), triage], withdrawing });
    await settled();
    await change(waiting(triage));
    expect(notify).toHaveBeenCalledOnce();
    await change(triage);
    await remove(triage.id);
    expect(setBadge).toHaveBeenLastCalledWith(1);
  });
});
