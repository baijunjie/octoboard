import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { UpdaterError, type AvailableUpdate, type UpdateChannel, type UpdaterCapability, type UpdateProgress } from "../platform";
import { effectiveUpdateChannel } from "./updateChannel";
import { CHECK_INTERVAL_MS, CHECK_WAKE_MS, createUpdateStore, createUpdateStoreBase, FIRST_CHECK_DELAY_MS, type UpdateFailure, type UpdateState } from "./updateStore";
import { afterQueuedWork, fakeTimers } from "../test/clock";

const FOUND: AvailableUpdate = { version: "0.2.0" };

/** An updater whose calls the test settles itself. */
function fakeUpdater(currentVersion: () => Promise<string> = async () => "0.1.0") {
  const checks: Array<{ channel: UpdateChannel; settle: (result: AvailableUpdate | undefined | Error) => void }> = [];
  const installs: Array<{ progress: (progress: UpdateProgress) => void; settle: (error?: Error) => void }> = [];
  const updater: UpdaterCapability = {
    currentVersion,
    check: (channel) =>
      new Promise((resolve, reject) => {
        checks.push({ channel, settle: (result) => (result instanceof Error ? reject(result) : resolve(result)) });
      }),
    install: (onProgress) =>
      new Promise((resolve, reject) => {
        installs.push({ progress: onProgress, settle: (error) => (error ? reject(error) : resolve()) });
      }),
  };
  return { updater, checks, installs };
}

/** The store over a fake updater; `clock` is the wall clock it reads (a settable one that stands still, by default). */
function setup(initial: UpdateChannel = "beta", clock?: () => number) {
  const fake = fakeUpdater();
  const failures: UpdateFailure[] = [];
  let channel = initial;
  let autoCheck = true;
  let time = 1000;
  const store = createUpdateStore({ updater: fake.updater, getChannel: () => channel, setChannel: (next) => void (channel = next), getAutoCheck: () => autoCheck, setAutoCheck: (value) => void (autoCheck = value), reportFailure: (failure) => failures.push(failure), now: clock ?? (() => time) });
  return { ...fake, failures, store, switchTo: (next: UpdateChannel) => (channel = next), setTime: (next: number) => (time = next) };
}

/**
 * Presses install, then settles the look that press starts, the last check recorded (by default with the update on offer, so
 * the update installed is the one offered; `"nothing"` answers that the channel offers nothing newer) and lets what
 * follows run up to the install's own call or its end. The press is handed back in an object, since a bare promise
 * would be awaited along with it, and settles once the install does.
 */
async function pressInstall(context: ReturnType<typeof setup>, recheck: "offered" | "nothing" | AvailableUpdate | Error = "offered"): Promise<{ pressed: Promise<void> }> {
  const offered = context.store.getState().update;
  const pressed = context.store.install();
  context.checks[context.checks.length - 1].settle(recheck === "offered" ? offered : recheck === "nothing" ? undefined : recheck);
  await afterQueuedWork();
  return { pressed };
}

const flush = () => Promise.resolve().then(() => Promise.resolve());

describe("the channel", () => {
  it("is the chosen one, and choosing another looks again on it", async () => {
    const { store, checks } = setup("stable");
    await flush();
    expect(store.getState().channel).toBe("stable");
    store.setChannel("beta");
    expect(store.getState().channel).toBe("beta");
    expect(checks.map((check) => check.channel)).toEqual(["beta"]);
  });
});

describe("the channel with the automatic checks off", () => {
  it("is chosen without looking, as only the user's own check looks then", async () => {
    const { store, checks } = setup("stable");
    await flush();
    store.setAutoCheck(false);
    store.setChannel("beta");
    expect(store.getState().channel).toBe("beta");
    expect(checks).toHaveLength(0);
  });
});

describe("the channel with the automatic checks off and an update on the other", () => {
  it("withdraws the update the other channel offered, and its notice, without looking", async () => {
    const { store, checks } = setup("stable");
    const found = store.check("manual");
    checks[0].settle(FOUND);
    await found;
    store.dismissNotice();
    expect(store.getState()).toMatchObject({ update: { version: "0.2.0" }, noticeDismissed: true });
    store.setAutoCheck(false);
    store.setChannel("beta");
    expect(store.getState()).toMatchObject({ update: undefined, updateChannel: undefined, noticeDismissed: false, phase: "idle" });
    expect(checks).toHaveLength(1);
  });

  it("keeps an update being downloaded", async () => {
    const context = setup("stable");
    const { store, checks, installs } = context;
    const found = store.check("manual");
    checks[0].settle(FOUND);
    await found;
    store.setAutoCheck(false);
    const { pressed } = await pressInstall(context);
    store.setChannel("beta");
    expect(store.getState()).toMatchObject({ phase: "downloading", update: { version: "0.2.0" } });
    expect(installs).toHaveLength(1);
    installs[0].settle();
    await pressed;
  });

  it("keeps an update whose last look before downloading is still under way", async () => {
    const { store, checks, installs } = setup("stable");
    const found = store.check("manual");
    checks[0].settle(FOUND);
    await found;
    store.setAutoCheck(false);
    void store.install();
    store.setChannel("beta");
    expect(store.getState()).toMatchObject({ phase: "downloading", update: { version: "0.2.0" }, updateChannel: "stable" });
    expect(checks).toHaveLength(2);
    expect(installs).toHaveLength(0);
    checks[1].settle(FOUND);
    await afterQueuedWork();
    expect(installs).toHaveLength(1);
    installs[0].settle();
    await afterQueuedWork();
  });
});

describe("checking", () => {
  it("reads the running version and checks the chosen channel", async () => {
    const { store, checks } = setup("stable");
    await flush();
    expect(store.getState().currentVersion).toBe("0.1.0");
    void store.check("manual");
    expect(store.getState().phase).toBe("checking");
    expect(checks.map((check) => check.channel)).toEqual(["stable"]);
  });

  it("asks for the channel with the running version, once the shell has said it", async () => {
    const fake = fakeUpdater();
    const seen: Array<string | undefined> = [];
    const store = createUpdateStore({ updater: fake.updater, getChannel: (version) => (seen.push(version), "stable"), setChannel: () => {}, getAutoCheck: () => true, setAutoCheck: () => {}, reportFailure: () => {} });
    await flush();
    void store.check("manual");
    expect(seen.at(-1)).toBe("0.1.0");
  });

  it("drops a check started before the version was known when the build defaults elsewhere, and checks again there", async () => {
    let tell!: (version: string) => void;
    const fake = fakeUpdater(() => new Promise((resolve) => (tell = resolve)));
    const store = createUpdateStore({ updater: fake.updater, getChannel: (version) => effectiveUpdateChannel(undefined, version), setChannel: () => {}, getAutoCheck: () => true, setAutoCheck: () => {}, reportFailure: () => {} });
    void store.check("automatic");
    tell("0.1.0-beta.3");
    await flush();
    fake.checks[0].settle(FOUND);
    await flush();
    expect(fake.checks.map((check) => check.channel)).toEqual(["stable", "beta"]);
    expect(store.getState().update).toBeUndefined();
  });

  it("offers the update it found and remembers how the check ended", async () => {
    const { store, checks } = setup();
    const done = store.check("automatic");
    checks[0].settle(FOUND);
    await done;
    expect(store.getState()).toMatchObject({ phase: "idle", update: FOUND, lastCheck: { outcome: "available", at: 1000 } });
  });

  it("says up to date, and withdraws an update a later check no longer finds", async () => {
    const { store, checks } = setup();
    let done = store.check("automatic");
    checks[0].settle(FOUND);
    await done;
    done = store.check("automatic");
    checks[1].settle(undefined);
    await done;
    expect(store.getState()).toMatchObject({ update: undefined, lastCheck: { outcome: "upToDate" } });
  });

  it("does not start a second check while one is under way", async () => {
    const { store, checks } = setup();
    void store.check("manual");
    await store.check("automatic");
    expect(checks).toHaveLength(1);
  });

  it("reports a failed manual check and only records a failed automatic one", async () => {
    const { store, checks, failures } = setup();
    let done = store.check("automatic");
    checks[0].settle(new UpdaterError("failed", "offline"));
    await done;
    expect(failures).toEqual([]);
    expect(store.getState()).toMatchObject({ phase: "idle", lastCheck: { outcome: "failed" } });
    done = store.check("manual");
    checks[1].settle(new UpdaterError("failed", "offline"));
    await done;
    expect(failures).toEqual([{ action: "check", reason: "failed", detail: "offline" }]);
  });
});

describe("a channel change during a check", () => {
  it("drops the result for the old channel and checks the new one", async () => {
    const { store, checks, switchTo } = setup("beta");
    const done = store.check("automatic");
    switchTo("stable");
    checks[0].settle({ version: "0.3.0-beta.1" });
    await flush();
    expect(checks.map((check) => check.channel)).toEqual(["beta", "stable"]);
    expect(store.getState().phase).toBe("checking");
    expect(store.getState().update).toBeUndefined();
    expect(store.getState().lastCheck).toBeUndefined();
    checks[1].settle(undefined);
    await done;
    expect(store.getState()).toMatchObject({ phase: "idle", update: undefined, lastCheck: { outcome: "upToDate" } });
  });

  it("does not report the failure of a check that asked about the old channel", async () => {
    const { store, checks, failures, switchTo } = setup("beta");
    const done = store.check("manual");
    switchTo("stable");
    checks[0].settle(new UpdaterError("failed", "offline"));
    await flush();
    checks[1].settle(FOUND);
    await done;
    expect(failures).toEqual([]);
    expect(store.getState().update).toEqual(FOUND);
  });
});

describe("an update offered from another channel", () => {
  it("is withdrawn, with its notice, as soon as the channel changes, and stays withdrawn when the new check fails", async () => {
    const { store, checks, switchTo } = setup("beta");
    let done = store.check("automatic");
    checks[0].settle(FOUND);
    await done;
    store.dismissNotice();
    switchTo("stable");
    done = store.check("automatic");
    expect(store.getState()).toMatchObject({ phase: "checking", update: undefined, updateChannel: undefined, noticeDismissed: false });
    checks[1].settle(new UpdaterError("failed", "offline"));
    await done;
    expect(store.getState().update).toBeUndefined();
  });

  it("is withdrawn even while a check on the old channel is still running", async () => {
    const { store, checks, switchTo } = setup("beta");
    let done = store.check("automatic");
    checks[0].settle(FOUND);
    await done;
    done = store.check("automatic");
    switchTo("stable");
    void store.check("automatic");
    expect(store.getState().update).toBeUndefined();
    checks[1].settle(undefined);
    await flush();
    checks[2].settle(undefined);
    await done;
  });

  it("stays offered while it is being downloaded, and remembers the channel it came from", async () => {
    const context = setup("beta");
    const { store, checks, installs, switchTo } = context;
    const done = store.check("automatic");
    checks[0].settle(FOUND);
    await done;
    expect(store.getState().updateChannel).toBe("beta");
    const { pressed } = await pressInstall(context);
    switchTo("stable");
    await store.check("automatic");
    expect(store.getState()).toMatchObject({ phase: "downloading", update: FOUND, updateChannel: "beta" });
    installs[0].settle();
    await pressed;
  });
});

describe("what the shell refuses", () => {
  it("takes a check refused as already installed as waiting for a restart", async () => {
    const { store, checks, failures } = setup();
    const done = store.check("manual");
    checks[0].settle(new UpdaterError("installed"));
    await done;
    expect(store.getState()).toMatchObject({ phase: "installed", installedVersion: undefined });
    expect(failures).toEqual([]);
  });

  it("treats a check refused as busy as nothing learned, and reports nothing", async () => {
    const { store, checks, failures } = setup();
    const done = store.check("manual");
    checks[0].settle(new UpdaterError("busy"));
    await done;
    expect(store.getState().phase).toBe("idle");
    expect(store.getState().lastCheck).toBeUndefined();
    expect(failures).toEqual([]);
  });
});

describe("the notice", () => {
  it("stays dismissed for the version dismissed and comes back for another", async () => {
    const { store, checks } = setup();
    let done = store.check("automatic");
    checks[0].settle(FOUND);
    await done;
    store.dismissNotice();
    done = store.check("automatic");
    checks[1].settle(FOUND);
    await done;
    expect(store.getState().noticeDismissed).toBe(true);
    done = store.check("automatic");
    checks[2].settle({ version: "0.3.0" });
    await done;
    expect(store.getState().noticeDismissed).toBe(false);
  });
});

describe("installing", () => {
  async function found() {
    const context = setup();
    const done = context.store.check("automatic");
    context.checks[0].settle(FOUND);
    await done;
    return context;
  }

  it("does nothing without an update found", async () => {
    const { store, installs } = setup();
    await store.install();
    expect(installs).toEqual([]);
  });

  it("shows the download's progress, then waits for a restart", async () => {
    const context = await found();
    const { store, installs } = context;
    const { pressed: done } = await pressInstall(context);
    expect(store.getState()).toMatchObject({ phase: "downloading", progress: { downloaded: 0 } });
    installs[0].progress({ downloaded: 50, total: 100 });
    expect(store.getState().progress).toEqual({ downloaded: 50, total: 100 });
    installs[0].settle();
    await done;
    expect(store.getState()).toMatchObject({ phase: "installed", installedVersion: "0.2.0", update: undefined, progress: undefined });
  });

  it("neither installs twice nor checks while downloading", async () => {
    const context = await found();
    const { store, installs, checks } = context;
    const { pressed } = await pressInstall(context);
    await store.install();
    await store.check("manual");
    expect(installs).toHaveLength(1);
    expect(checks).toHaveLength(2);
    installs[0].settle();
    await pressed;
  });

  it("neither installs twice nor checks while it looks again before downloading", async () => {
    const { store, installs, checks } = await found();
    void store.install();
    await store.install();
    await store.check("manual");
    expect(checks).toHaveLength(2);
    expect(installs).toHaveLength(0);
    checks[1].settle(FOUND);
    await afterQueuedWork();
    expect(installs).toHaveLength(1);
    installs[0].settle();
    await afterQueuedWork();
  });

  it("offers nothing more once an update is installed", async () => {
    const context = await found();
    const { store, installs, checks } = context;
    const { pressed: done } = await pressInstall(context);
    installs[0].settle();
    await done;
    await store.check("manual");
    await store.install();
    expect(checks).toHaveLength(2);
    expect(installs).toHaveLength(1);
  });

  it("keeps the update on offer after a failed install, and reports it", async () => {
    const context = await found();
    const { store, installs, failures } = context;
    const { pressed: done } = await pressInstall(context);
    installs[0].settle(new UpdaterError("failed", "disk full"));
    await done;
    expect(store.getState()).toMatchObject({ phase: "idle", update: FOUND, progress: undefined });
    expect(failures).toEqual([{ action: "install", reason: "failed", detail: "disk full" }]);
  });

  it("takes an install the shell says is already done as waiting for a restart", async () => {
    const context = await found();
    const { store, installs, failures } = context;
    const { pressed: done } = await pressInstall(context);
    installs[0].settle(new UpdaterError("installed"));
    await done;
    expect(store.getState()).toMatchObject({ phase: "installed", installedVersion: "0.2.0" });
    expect(failures).toEqual([]);
  });
});

describe("looking again before installing", () => {
  const OFFERED: AvailableUpdate = { version: "0.2.0", holderFloor: "0.1.0" };
  const NEWER: AvailableUpdate = { version: "0.2.1", holderFloor: "0.2.0" };

  async function offered(initial: UpdateChannel = "beta") {
    const context = setup(initial);
    const done = context.store.check("automatic");
    context.checks[0].settle(OFFERED);
    await done;
    context.setTime(5000);
    return context;
  }

  it("goes into downloading at once and looks on the channel the update was found on, before anything is installed", async () => {
    const { store, checks, installs } = await offered("beta");
    void store.install();
    expect(store.getState()).toMatchObject({ phase: "downloading", progress: { downloaded: 0 }, update: OFFERED });
    expect(checks).toHaveLength(2);
    expect(checks[1].channel).toBe("beta");
    expect(installs).toHaveLength(0);
    checks[1].settle(OFFERED);
    await afterQueuedWork();
    expect(installs).toHaveLength(1);
    installs[0].settle();
    await afterQueuedWork();
  });

  it("looks on the channel the update was found on, not the one chosen since", async () => {
    const context = await offered("beta");
    context.switchTo("stable");
    const { pressed } = await pressInstall(context);
    expect(context.checks[1].channel).toBe("beta");
    context.installs[0].settle();
    await pressed;
  });

  it("installs the release published since the last check, and records that one", async () => {
    const context = await offered();
    const { store, installs } = context;
    const handler = vi.fn(async () => {});
    store.onRestartRequested(handler);
    const { pressed } = await pressInstall(context, NEWER);
    expect(store.getState()).toMatchObject({ phase: "downloading", update: NEWER, updateChannel: "beta" });
    expect(installs).toHaveLength(1);
    installs[0].settle();
    await pressed;
    expect(store.getState()).toMatchObject({ phase: "installed", installedVersion: "0.2.1", installedHolderFloor: "0.2.0", update: undefined, updateChannel: undefined, progress: undefined });
    expect(handler).toHaveBeenCalledExactlyOnceWith("0.2.0", "0.2.1");
  });

  it("records no check for the look that finds an update, which the download hides", async () => {
    const context = await offered();
    const before = context.store.getState().lastCheck;
    expect(before).toEqual({ outcome: "available", at: 1000 });
    const { pressed } = await pressInstall(context, NEWER);
    expect(context.store.getState().lastCheck).toEqual(before);
    context.installs[0].settle(new UpdaterError("failed", "disk full"));
    await pressed;
    expect(context.store.getState().lastCheck).toEqual(before);
  });

  it("brings the notice back for a different release than the one dismissed, even when the install then fails", async () => {
    const context = await offered();
    context.store.dismissNotice();
    const { pressed } = await pressInstall(context, NEWER);
    expect(context.store.getState().noticeDismissed).toBe(false);
    context.installs[0].settle(new UpdaterError("failed", "disk full"));
    await pressed;
    expect(context.store.getState()).toMatchObject({ phase: "idle", update: NEWER, noticeDismissed: false });
  });

  it("keeps the notice dismissed when the look finds the release dismissed", async () => {
    const context = await offered();
    context.store.dismissNotice();
    const { pressed } = await pressInstall(context, { ...OFFERED });
    expect(context.store.getState().noticeDismissed).toBe(true);
    context.installs[0].settle(new UpdaterError("failed", "disk full"));
    await pressed;
    expect(context.store.getState()).toMatchObject({ phase: "idle", update: OFFERED, noticeDismissed: true });
  });

  it("records the newer release when the shell says it is already installed", async () => {
    const context = await offered();
    const { pressed } = await pressInstall(context, NEWER);
    context.installs[0].settle(new UpdaterError("installed"));
    await pressed;
    expect(context.store.getState()).toMatchObject({ phase: "installed", installedVersion: "0.2.1", installedHolderFloor: "0.2.0" });
  });

  it("installs and records the same release when nothing newer has been published", async () => {
    const context = await offered();
    const { pressed } = await pressInstall(context, { ...OFFERED });
    context.installs[0].settle();
    await pressed;
    expect(context.store.getState()).toMatchObject({ phase: "installed", installedVersion: "0.2.0", installedHolderFloor: "0.1.0" });
    expect(context.installs).toHaveLength(1);
  });

  it("withdraws the update and says it is gone, without downloading, when the channel offers nothing newer now", async () => {
    const context = await offered();
    const { store, installs, failures } = context;
    const handler = vi.fn(async () => {});
    store.onRestartRequested(handler);
    const { pressed } = await pressInstall(context, "nothing");
    await pressed;
    expect(store.getState()).toMatchObject({ phase: "idle", update: undefined, updateChannel: undefined, progress: undefined, lastCheck: { outcome: "upToDate", at: 5000 } });
    expect(installs).toHaveLength(0);
    expect(failures).toEqual([{ action: "install", reason: "gone", detail: "" }]);
    expect(handler).not.toHaveBeenCalled();
  });

  it("leaves the last check alone and looks on the chosen channel when the look on another one finds nothing newer", async () => {
    const context = await offered("beta");
    const { store, checks, installs, failures, switchTo } = context;
    const before = store.getState().lastCheck;
    switchTo("stable");
    const { pressed } = await pressInstall(context, "nothing");
    await pressed;
    expect(checks[1].channel).toBe("beta");
    expect(store.getState()).toMatchObject({ update: undefined, updateChannel: undefined, progress: undefined, phase: "checking", lastCheck: before });
    expect(checks).toHaveLength(3);
    expect(checks[2].channel).toBe("stable");
    expect(installs).toHaveLength(0);
    expect(failures).toEqual([{ action: "install", reason: "gone", detail: "" }]);
    checks[2].settle(undefined);
    await afterQueuedWork();
    expect(store.getState()).toMatchObject({ phase: "idle", lastCheck: { outcome: "upToDate", at: 5000 } });
  });

  it("looks at nothing else when the look on another channel finds nothing newer and the automatic checks are off", async () => {
    const context = await offered("beta");
    const { store, checks, failures, switchTo } = context;
    const before = store.getState().lastCheck;
    store.setAutoCheck(false);
    switchTo("stable");
    const { pressed } = await pressInstall(context, "nothing");
    await pressed;
    expect(store.getState()).toMatchObject({ phase: "idle", update: undefined, updateChannel: undefined, progress: undefined, lastCheck: before });
    expect(checks).toHaveLength(2);
    expect(failures).toEqual([{ action: "install", reason: "gone", detail: "" }]);
  });

  it("takes a look refused as already installed as the offered update waiting for a restart, without installing", async () => {
    const context = await offered();
    const { store, installs, failures } = context;
    const handler = vi.fn(async () => {});
    store.onRestartRequested(handler);
    const { pressed } = await pressInstall(context, new UpdaterError("installed"));
    await pressed;
    expect(store.getState()).toMatchObject({ phase: "installed", installedVersion: "0.2.0", installedHolderFloor: "0.1.0", update: undefined, progress: undefined });
    expect(installs).toHaveLength(0);
    expect(failures).toEqual([]);
    expect(handler).toHaveBeenCalledExactlyOnceWith("0.1.0", "0.2.0");
  });

  it("leaves the update on offer without a report when the shell is busy with the look", async () => {
    const context = await offered();
    const { store, installs, failures } = context;
    const handler = vi.fn(async () => {});
    store.onRestartRequested(handler);
    const { pressed } = await pressInstall(context, new UpdaterError("busy"));
    await pressed;
    expect(store.getState()).toMatchObject({ phase: "idle", update: OFFERED, updateChannel: "beta", progress: undefined });
    expect(installs).toHaveLength(0);
    expect(failures).toEqual([]);
    expect(handler).not.toHaveBeenCalled();
  });

  it("can be pressed again after the shell was busy with the look", async () => {
    const context = await offered();
    const busy = await pressInstall(context, new UpdaterError("busy"));
    await busy.pressed;
    const { pressed } = await pressInstall(context, NEWER);
    expect(context.installs).toHaveLength(1);
    context.installs[0].settle();
    await pressed;
    expect(context.store.getState()).toMatchObject({ phase: "installed", installedVersion: "0.2.1" });
  });

  it.each([new UpdaterError("failed", "offline"), new UpdaterError("nothing_to_install"), new Error("network down")])("goes on to install the update offered when the look fails (%s), reporting nothing of the look", async (error) => {
    const context = await offered();
    const { store, installs, failures } = context;
    const { pressed } = await pressInstall(context, error);
    expect(store.getState()).toMatchObject({ phase: "downloading", update: OFFERED });
    expect(installs).toHaveLength(1);
    installs[0].settle();
    await pressed;
    expect(store.getState()).toMatchObject({ phase: "installed", installedVersion: "0.2.0", installedHolderFloor: "0.1.0" });
    expect(failures).toEqual([]);
  });

  it("still reports an install that fails after a look that failed, and keeps the offered update", async () => {
    const context = await offered();
    const { store, installs, failures } = context;
    const { pressed } = await pressInstall(context, new UpdaterError("failed", "offline"));
    installs[0].settle(new UpdaterError("failed", "disk full"));
    await pressed;
    expect(store.getState()).toMatchObject({ phase: "idle", update: OFFERED, progress: undefined });
    expect(failures).toEqual([{ action: "install", reason: "failed", detail: "disk full" }]);
  });

  it("keeps the newer release on offer after an install of it fails", async () => {
    const context = await offered();
    const { pressed } = await pressInstall(context, NEWER);
    context.installs[0].settle(new UpdaterError("failed", "disk full"));
    await pressed;
    expect(context.store.getState()).toMatchObject({ phase: "idle", update: NEWER });
  });
});

describe("automatically restarting after installation", () => {
  it.each([undefined, new UpdaterError("installed")])("asks the exit flow once after a completed install (%s), and leaves Later final", async (result) => {
    const context = setup();
    const { store, checks, installs } = context;
    const handler = vi.fn(async () => {});
    store.onRestartRequested(handler);
    const checked = store.check("manual");
    checks[0].settle({ ...FOUND, holderFloor: "0.1.0" });
    await checked;
    const { pressed: installed } = await pressInstall(context);
    expect(handler).not.toHaveBeenCalled();
    installs[0].settle(result);
    await installed;
    expect(handler).toHaveBeenCalledExactlyOnceWith("0.1.0", FOUND.version);
    store.hideRestartNotice();
    await store.check("manual");
    await store.install();
    expect(handler).toHaveBeenCalledOnce();
    expect(store.getState()).toMatchObject({ phase: "installed", restartNoticeHidden: true, restarting: false });
    await store.restart();
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it.each(["failed", "busy", "nothing_to_install"] as const)("does not restart after an install refused as %s", async (kind) => {
    const context = setup();
    const { store, checks, installs } = context;
    const handler = vi.fn(async () => {});
    store.onRestartRequested(handler);
    const checked = store.check("manual");
    checks[0].settle(FOUND);
    await checked;
    const { pressed: installed } = await pressInstall(context);
    installs[0].settle(new UpdaterError(kind));
    await installed;
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("an install the shell refuses", () => {
  async function found() {
    const context = setup();
    const done = context.store.check("automatic");
    context.checks[0].settle(FOUND);
    await done;
    const { pressed: install } = await pressInstall(context);
    return { ...context, install };
  }

  it("withdraws the update when the shell has nothing to install, and says so rather than blaming the connection", async () => {
    const { store, installs, failures, install } = await found();
    installs[0].settle(new UpdaterError("nothing_to_install"));
    await install;
    expect(store.getState()).toMatchObject({ phase: "idle", update: undefined, progress: undefined });
    expect(failures).toEqual([{ action: "install", reason: "gone", detail: "" }]);
  });

  it("keeps the update on offer without a report when the shell is busy", async () => {
    const { store, installs, failures, install } = await found();
    installs[0].settle(new UpdaterError("busy"));
    await install;
    expect(store.getState()).toMatchObject({ phase: "idle", update: FOUND });
    expect(failures).toEqual([]);
  });

  it("ignores progress that arrives once the install has settled", async () => {
    const { store, installs, install } = await found();
    installs[0].settle(new UpdaterError("failed", "disk full"));
    await install;
    installs[0].progress({ downloaded: 90, total: 100 });
    expect(store.getState().progress).toBeUndefined();
  });
});

describe("restarting", () => {
  async function installed() {
    const context = setup();
    const done = context.store.check("automatic");
    context.checks[0].settle(FOUND);
    await done;
    const { pressed } = await pressInstall(context);
    context.installs[0].settle();
    await pressed;
    return context;
  }

  it("asks the window's exit flow, which is the only thing that restarts", async () => {
    const { store } = await installed();
    const handler = vi.fn();
    store.onRestartRequested(handler);
    store.restart();
    expect(handler).toHaveBeenCalledExactlyOnceWith(null, FOUND.version);
  });

  it("never holds the restart back for an agent's update, which only a daemon that updates itself knows of", async () => {
    const { store } = await installed();
    expect(store.getState().restartBlocked).toBeUndefined();
  });

  it("hands the exit flow the installed update's holder floor and version", async () => {
    const context = setup();
    const done = context.store.check("automatic");
    context.checks[0].settle({ ...FOUND, holderFloor: "0.2.0" });
    await done;
    const { pressed } = await pressInstall(context);
    context.installs[0].settle();
    await pressed;
    const handler = vi.fn();
    context.store.onRestartRequested(handler);
    context.store.restart();
    expect(handler).toHaveBeenCalledExactlyOnceWith("0.2.0", FOUND.version);
  });

  it("asks for nothing before an update is installed, or once the handler is gone", async () => {
    const { store } = setup();
    const handler = vi.fn();
    const off = store.onRestartRequested(handler);
    store.restart();
    expect(handler).not.toHaveBeenCalled();
    const ready = await installed();
    const later = vi.fn();
    ready.store.onRestartRequested(later)();
    ready.store.restart();
    expect(later).not.toHaveBeenCalled();
    off();
  });

  it("is restarting from the ask until the exit flow has opened its confirmation or started the relaunch", async () => {
    const { store } = await installed();
    let answer: () => void = () => {};
    const handler = vi.fn(() => new Promise<void>((resolve) => (answer = resolve)));
    store.onRestartRequested(handler);
    expect(store.getState().restarting).toBe(false);
    const asked = store.restart();
    expect(store.getState().restarting).toBe(true);
    // A second press while the first is waiting asks for nothing more.
    await store.restart();
    expect(handler).toHaveBeenCalledOnce();
    answer();
    await asked;
    expect(store.getState().restarting).toBe(false);
    void store.restart();
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("stops restarting when the exit flow fails", async () => {
    const { store } = await installed();
    store.onRestartRequested(async () => { throw new Error("closed"); });
    await expect(store.restart()).resolves.toBeUndefined();
    expect(store.getState().restarting).toBe(false);
  });

  it("is not restarting when there is nothing to ask", async () => {
    const { store } = setup();
    void store.restart();
    expect(store.getState().restarting).toBe(false);
  });

  it("hides the restart notice with Later", async () => {
    const { store } = await installed();
    store.hideRestartNotice();
    expect(store.getState().restartNoticeHidden).toBe(true);
  });
});

describe("the schedule", () => {
  /** A fixed, arbitrary wall-clock start, so the times the tests reason about do not depend on when they run. */
  const START = Date.UTC(2026, 0, 1);

  beforeEach(() => fakeTimers({ now: START }));

  /** The store reading the faked wall clock, started with `firstCheckDelayMs`; the schedule is stopped when the test ends. */
  function scheduled(firstCheckDelayMs: number | null = FIRST_CHECK_DELAY_MS) {
    const context = setup("beta", () => Date.now());
    const stop = context.store.start(firstCheckDelayMs);
    onTestFinished(stop);
    return { ...context, stop };
  }

  /** Runs the first automatic check, answering with `answer` (by default that nothing newer is on offer), so a check
   * has ended at that moment. */
  async function firstCheckEnded(context: ReturnType<typeof scheduled>, answer: AvailableUpdate | undefined | Error = undefined) {
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    expect(context.checks).toHaveLength(1);
    context.checks[0].settle(answer);
    await vi.advanceTimersByTimeAsync(0);
  }

  it("checks shortly after it starts, and not before", async () => {
    const { checks } = scheduled();
    expect(checks).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS - 1);
    expect(checks).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(checks).toHaveLength(1);
  });

  it("looks every hour but checks again only once the interval has passed since the last check ended, until stopped", async () => {
    const context = scheduled();
    const { checks, stop } = context;
    await firstCheckEnded(context);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS - CHECK_WAKE_MS);
    expect(checks).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(CHECK_WAKE_MS);
    expect(checks).toHaveLength(2);
    stop();
    checks[1].settle(undefined);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 2);
    expect(checks).toHaveLength(2);
  });

  it("measures the interval from where the last check ended, not from where it started", async () => {
    const context = scheduled();
    const { checks } = context;
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    // The check takes a while; the clock keeps running meanwhile.
    await vi.advanceTimersByTimeAsync(CHECK_WAKE_MS);
    expect(checks).toHaveLength(1);
    checks[0].settle(undefined);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS - CHECK_WAKE_MS);
    expect(checks).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(CHECK_WAKE_MS);
    expect(checks).toHaveLength(2);
  });

  it("checks at the next hourly look once the wall clock has gone an interval ahead while the timers advanced less, as after a sleep", async () => {
    const context = scheduled();
    const { checks } = context;
    await firstCheckEnded(context);
    vi.setSystemTime(Date.now() + CHECK_INTERVAL_MS + 1);
    expect(checks).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(CHECK_WAKE_MS);
    expect(checks).toHaveLength(2);
  });

  it("checks at the next hourly look once the wall clock has gone back before the last check", async () => {
    const context = scheduled();
    const { checks } = context;
    await firstCheckEnded(context);
    vi.setSystemTime(Date.now() - 2 * CHECK_WAKE_MS);
    await vi.advanceTimersByTimeAsync(CHECK_WAKE_MS);
    expect(checks).toHaveLength(2);
  });

  it.each([
    ["a check the user made", (store: ReturnType<typeof setup>["store"]) => void store.check("manual")],
    ["the look a channel switch makes", (store: ReturnType<typeof setup>["store"]) => store.setChannel("stable")],
  ])("counts %s as the last check", async (_name, startCheck) => {
    const context = scheduled();
    const { checks, store } = context;
    await firstCheckEnded(context);
    await vi.advanceTimersByTimeAsync(3 * CHECK_WAKE_MS);
    startCheck(store);
    expect(checks).toHaveLength(2);
    checks[1].settle(undefined);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS - CHECK_WAKE_MS);
    expect(checks).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(CHECK_WAKE_MS);
    expect(checks).toHaveLength(3);
  });

  it("starts no first check when a check ended before the delay, and counts that one as the last", async () => {
    const { checks, store } = scheduled();
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS / 3);
    void store.check("manual");
    checks[0].settle(undefined);
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    expect(checks).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS - CHECK_WAKE_MS);
    expect(checks).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(CHECK_WAKE_MS);
    expect(checks).toHaveLength(2);
  });

  it("counts a failed check as the last one", async () => {
    const context = scheduled();
    const { checks, failures } = context;
    await firstCheckEnded(context, new UpdaterError("failed", "offline"));
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS - CHECK_WAKE_MS);
    expect(checks).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(CHECK_WAKE_MS);
    expect(checks).toHaveLength(2);
    expect(failures).toEqual([]);
  });

  it("tries again at the next hourly look after a check that ended without recording anything, as when the shell was busy", async () => {
    const context = scheduled();
    const { checks } = context;
    await firstCheckEnded(context, new UpdaterError("busy"));
    expect(context.store.getState().lastCheck).toBeUndefined();
    await vi.advanceTimersByTimeAsync(CHECK_WAKE_MS);
    expect(checks).toHaveLength(2);
    checks[1].settle(new UpdaterError("busy"));
    await vi.advanceTimersByTimeAsync(CHECK_WAKE_MS);
    expect(checks).toHaveLength(3);
  });

  it("makes no automatic check while they are switched off, and looks at once when they are switched back on", async () => {
    const { store, checks } = setup();
    store.setAutoCheck(false);
    expect(store.getState().autoCheck).toBe(false);
    expect(checks).toHaveLength(0);
    const stop = store.start();
    onTestFinished(stop);
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS + CHECK_INTERVAL_MS);
    expect(checks).toHaveLength(0);
    store.setAutoCheck(true);
    expect(checks).toHaveLength(1);
  });

  it("keeps looking while the automatic checks are off, and counts the check that switching them on makes", async () => {
    const context = scheduled();
    const { checks, store } = context;
    await firstCheckEnded(context);
    store.setAutoCheck(false);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS + CHECK_WAKE_MS);
    expect(checks).toHaveLength(1);
    store.setAutoCheck(true);
    expect(checks).toHaveLength(2);
    checks[1].settle(undefined);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS - CHECK_WAKE_MS);
    expect(checks).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(CHECK_WAKE_MS);
    expect(checks).toHaveLength(3);
  });

  it("starts the first check after the delay it is given", async () => {
    const { store, checks } = setup();
    const stop = store.start(1000);
    onTestFinished(stop);
    await vi.advanceTimersByTimeAsync(999);
    expect(checks).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(checks).toHaveLength(1);
  });

  it("checks automatically never when the delay is null", async () => {
    const { checks } = scheduled(null);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 2);
    expect(checks).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the part every update store shares", () => {
  const installedState = (change: Partial<UpdateState> = {}): UpdateState => ({
    phase: "installed",
    channel: "stable",
    autoCheck: true,
    noticeDismissed: false,
    restartNoticeHidden: false,
    restarting: false,
    installedVersion: "0.2.0",
    installedHolderFloor: "0.1.0",
    ...change,
  });

  function base(state: UpdateState = installedState()) {
    const current = { state };
    const setRestarting = vi.fn((restarting: boolean) => void (current.state = { ...current.state, restarting }));
    return { current, setRestarting, ...createUpdateStoreBase(() => current.state, setRestarting) };
  }

  it("tells the listeners that subscribed, until they unsubscribe", () => {
    const { subscribe, notify } = base();
    const first = vi.fn();
    const second = vi.fn();
    const off = subscribe(first);
    subscribe(second);
    notify();
    off();
    notify();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
  });

  it("hands the installed update's holder floor and version to the handler, holding the press pending until it answers", async () => {
    const { restart, onRestartRequested, setRestarting } = base();
    let finish!: () => void;
    const handler = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    onRestartRequested(handler);
    const pressed = restart();
    expect(handler).toHaveBeenCalledExactlyOnceWith("0.1.0", "0.2.0");
    expect(setRestarting).toHaveBeenLastCalledWith(true);
    finish();
    await pressed;
    expect(setRestarting).toHaveBeenLastCalledWith(false);
  });

  it("passes null for a floor or a version it never saw", async () => {
    const { restart, onRestartRequested } = base(installedState({ installedVersion: undefined, installedHolderFloor: undefined }));
    const handler = vi.fn(async () => {});
    onRestartRequested(handler);
    await restart();
    expect(handler).toHaveBeenCalledExactlyOnceWith(null, null);
  });

  it("asks for nothing without an installed update, while one is pending, or with no handler", async () => {
    const handler = vi.fn(async () => {});
    const idle = base(installedState({ phase: "idle" }));
    idle.onRestartRequested(handler);
    await idle.restart();
    const pending = base(installedState({ restarting: true }));
    pending.onRestartRequested(handler);
    await pending.restart();
    const none = base();
    await none.restart();
    expect(handler).not.toHaveBeenCalled();
    expect(idle.setRestarting).not.toHaveBeenCalled();
    expect(pending.setRestarting).not.toHaveBeenCalled();
    expect(none.setRestarting).not.toHaveBeenCalled();
  });

  it("stops being pending when the handler fails, and settles without throwing", async () => {
    const { restart, onRestartRequested, setRestarting } = base();
    onRestartRequested(async () => {
      throw new Error("cancelled");
    });
    await expect(restart()).resolves.toBeUndefined();
    expect(setRestarting).toHaveBeenLastCalledWith(false);
  });

  it("takes away only the handler its own unregister function was given for", async () => {
    const { restart, onRestartRequested } = base();
    const first = vi.fn(async () => {});
    const second = vi.fn(async () => {});
    const offFirst = onRestartRequested(first);
    onRestartRequested(second);
    offFirst();
    await restart();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
  });
});
