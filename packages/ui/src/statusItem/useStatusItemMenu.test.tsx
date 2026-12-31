// @vitest-environment jsdom
import { format, messageText } from "../i18n/catalog";
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { accountOf, workspaceOf, projectOf, sessionOf } from "../fixtures/builders";
import type { AccountQuota, Event, ClientRequestBody } from "../protocol";
import type { PlatformAdapter, StatusItemCapability } from "../platform";
import type { HostFacts } from "../platform/host";
import { DEFAULT_SESSION_ORDER } from "../sessions/order";
import { sessionOrderPreference, type State } from "../store";
import { joinPhrases } from "../i18n/joinPhrases";
import { isolate } from "../i18n/isolate";
import { BROWSER_HOST, MAC_HOST, WINDOWS_HOST } from "../test/hosts";
import { TestHost } from "../test/TestHost";
import { testDaemon } from "../test/testDaemon";
import type { StatusItemMenuDraft } from "./statusItemMenu";
import { useStatusItemMenu } from "./useStatusItemMenu";
import { DEFAULT_GIT_WORKFLOW } from "../git/gitWorkflow";
import { DEFAULT_SETTINGS } from "../store/defaultSettings";
import { UpdatesProvider, useUpdateStore } from "../updates/UpdatesProvider";
import { menuKeyOf } from "./macosMenuKeys";
import { useUpdateMenuLabel } from "../updates/useUpdateMenuLabel";
import type { UpdateStore } from "../updates/updateStore";
import { fakeTimers } from "../test/clock";

const withIcons = vi.hoisted(() => vi.fn(async (draft: StatusItemMenuDraft, _appearance: "light" | "dark") => ({ ...draft, icons: {} })));
vi.mock("./statusItemIcons", () => ({ withIcons }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Host({ selectedSessionId, currentWorkspaceId, updatesLabel }: { selectedSessionId?: string; currentWorkspaceId?: string; updatesLabel?: string }) {
  useStatusItemMenu({ ready: true, selectedSessionId, currentWorkspaceId, updatesLabel, onSessionChosen: () => {} });
  return null;
}

function mount(statusItem: StatusItemCapability, request: (body: ClientRequestBody) => Promise<Event>, initial: Partial<State> = {}, host: HostFacts = MAC_HOST) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  const daemon = testDaemon({ state: initial, request });
  const select = (selectedSessionId?: string, currentWorkspaceId?: string) => act(() =>
    root.render(
      <TestHost daemon={daemon} platform={{ statusItem, host } as PlatformAdapter}>
        <Host selectedSessionId={selectedSessionId} currentWorkspaceId={currentWorkspaceId} />
      </TestHost>,
    ),
  );
  select();
  return { store: daemon.store, select };
}

it("asks the daemon to refresh the quotas that are due each time the menu begins to open", () => {
  let opened: () => void = () => {};
  const undo = vi.fn();
  const statusItem: StatusItemCapability = {
    setMenu: () => Promise.resolve(),
    setVisible: async () => {},
    onSessionChosen: () => () => {},
    onOpened(handler) {
      opened = handler;
      return undo;
    },
  };
  const request = vi.fn(() => Promise.reject(new Error("offline")));
  mount(statusItem, request);
  expect(request).not.toHaveBeenCalled();
  opened();
  opened();
  expect(request.mock.calls).toEqual([[{ type: "refresh_account_quotas" }], [{ type: "refresh_account_quotas" }]]);
});

it("updates the native icon on session selection, quota changes and cleared selection", async () => {
  const setMenu = vi.fn<StatusItemCapability["setMenu"]>(() => Promise.resolve());
  const statusItem: StatusItemCapability = { setMenu, setVisible: async () => {}, onSessionChosen: () => () => {}, onOpened: () => () => {} };
  const codex = sessionOf("codex", "workspace", undefined, "Codex", "idle", { agent: "codex" });
  const claude = sessionOf("claude", "workspace", undefined, "Claude", "idle", { account_id: "work", config_dir: "/work" });
  const reading = (agent: "claude" | "codex", account: string | null, used: number): AccountQuota => ({
    agent, account, fetched_at: 1, plan: null, unavailable: null,
    windows: [{ kind: agent === "codex" ? "session" : "weekly", label: null, used_percent: used, resets_at: null, window_minutes: null }], email: null,
  });
  const { store, select } = mount(statusItem, vi.fn(), {
    sessions: new Map([[codex.id, codex], [claude.id, claude]]),
    settings: { ...DEFAULT_SETTINGS, auto_pull_repositories: false, auto_delete_unresumable_archives: true, added_agents: ["claude", "codex"], default_clone_dir: "", git_workflow: DEFAULT_GIT_WORKFLOW, accounts: [accountOf("work", "claude", "Work", "/work")] },
    agentAvailability: new Map([["codex", { agent: "codex", availability: "available", default_account_dir: null }], ["claude", { agent: "claude", availability: "available", default_account_dir: null }]]),
    accountQuotas: [reading("codex", null, 100), reading("claude", "work", 35)],
  });
  const settle = () => act(async () => {});
  const last = () => setMenu.mock.lastCall![0];
  await settle();
  expect(last().quota_remaining).toBeUndefined();
  expect(last().keep_awake_label).toBe(format("en", "statusItem.keepAwake"));
  select(codex.id);
  await settle();
  expect(last().quota_remaining).toBe(0);
  expect(last().quota_label).toContain(format("en", "quota.remaining", { window: messageText("en", "quota.window.fiveHour"), percent: 0 }));
  expect(last().keep_awake_label).toBe(joinPhrases("en", [last().quota_label!, format("en", "statusItem.keepAwake")]));
  expect(last().quota_weekly_remaining).toBeUndefined();
  act(() => store.setState({
    accountQuotas: [{ ...reading("codex", null, 20), windows: [
      { kind: "weekly", label: null, used_percent: 70, resets_at: null, window_minutes: null },
      { kind: "session", label: null, used_percent: 20, resets_at: null, window_minutes: null },
    ] }, reading("claude", "work", 35)],
  }));
  await settle();
  expect(last().quota_remaining).toBe(80);
  expect(last().quota_weekly_remaining).toBe(30);
  expect(last().quota_label).toContain(format("en", "quota.usageSummary", { main: format("en", "quota.remaining", { window: messageText("en", "quota.window.fiveHour"), percent: 80 }), thin: format("en", "quota.remaining", { window: messageText("en", "quota.window.weekly"), percent: 30 }) }));
  act(() => store.setState({ accountQuotas: [reading("codex", null, 100), reading("claude", "work", 35)] }));
  await settle();
  select(claude.id);
  await settle();
  expect(last().quota_remaining).toBe(65);
  expect(last().quota_weekly_remaining).toBeUndefined();
  expect(last().quota_label).toContain("Work");
  expect(last().quota_label).toContain(format("en", "quota.remaining", { window: messageText("en", "quota.window.weekly"), percent: 65 }));
  act(() => store.setState({ accountQuotas: [reading("claude", "work", 50)] }));
  await settle();
  expect(last().quota_remaining).toBe(50);
  act(() => store.setState({ accountQuotas: [] }));
  await settle();
  expect(last().quota_remaining).toBeUndefined();
  expect(last().quota_label).toBeUndefined();
  act(() => store.setState({ accountQuotas: [reading("claude", "work", 50)] }));
  await settle();
  expect(last().quota_remaining).toBe(50);
  select();
  await settle();
  expect(last().quota_remaining).toBeUndefined();
});

it("shows each submenu's current-workspace default account and follows workspace switches and edits", async () => {
  const setMenu = vi.fn<StatusItemCapability["setMenu"]>(() => Promise.resolve());
  const statusItem: StatusItemCapability = { setMenu, setVisible: async () => {}, onSessionChosen: () => () => {}, onOpened: () => () => {} };
  const work = workspaceOf("work", "Work", { accounts: { claude: "work-account" } });
  const personal = workspaceOf("personal", "Personal");
  const reading = (agent: "claude" | "codex", account: string | null, used: number): AccountQuota => ({
    agent, account, fetched_at: 1, plan: null, unavailable: null,
    windows: [{ kind: "session", label: null, used_percent: used, resets_at: null, window_minutes: 300 }], email: null,
  });
  const quotas = [reading("claude", "work-account", 35), reading("claude", null, 0), reading("codex", null, 100)];
  quotas[0]!.windows.push({ kind: "weekly", label: null, used_percent: 70, resets_at: null, window_minutes: 10080 });
  quotas[2]!.windows.push({ kind: "weekly", label: null, used_percent: 100, resets_at: null, window_minutes: 10080 });
  const { store, select } = mount(statusItem, vi.fn(), {
    workspaces: new Map([[work.id, work], [personal.id, personal]]),
    settings: { ...DEFAULT_SETTINGS, auto_pull_repositories: false, auto_delete_unresumable_archives: true, added_agents: ["claude", "codex"], default_clone_dir: "", git_workflow: DEFAULT_GIT_WORKFLOW, accounts: [accountOf("work-account", "claude", "Team", "/team")] },
    agentAvailability: new Map([["codex", { agent: "codex", availability: "available", default_account_dir: null }], ["claude", { agent: "claude", availability: "available", default_account_dir: null }]]),
    accountQuotas: quotas,
  });
  const settle = () => act(async () => {});
  const rows = () => setMenu.mock.lastCall![0].submenus;
  await settle();
  expect(rows().map((row) => row.quota_remaining)).toEqual([undefined, undefined]);
  expect(rows().map((row) => row.quota_weekly_remaining)).toEqual([undefined, undefined]);
  select(undefined, work.id);
  await settle();
  expect(rows().map((row) => row.quota_remaining)).toEqual([65, 0]);
  expect(rows().map((row) => row.quota_weekly_remaining)).toEqual([30, 0]);
  expect(rows()[0]!.quota_label).toContain(format("en", "quota.remaining", { window: messageText("en", "quota.window.weekly"), percent: 30 }));
  expect(rows()[0]!.quota_label).toContain("Team");
  select(undefined, personal.id);
  await settle();
  expect(rows().map((row) => row.quota_remaining)).toEqual([100, 0]);
  expect(rows().map((row) => row.quota_weekly_remaining)).toEqual([undefined, 0]);
  expect(rows()[0]!.quota_label).toContain("Default");
  act(() => store.setState({ workspaces: new Map([[work.id, work], [personal.id, { ...personal, accounts: { ...personal.accounts, claude: "work-account" } }]]) }));
  await settle();
  expect(rows()[0]!.quota_remaining).toBe(65);
  act(() => store.setState({ accountQuotas: [{ ...quotas[0]!, unavailable: { code: "quota_timed_out", params: {}, message: "timeout" } }, ...quotas.slice(1)] }));
  await settle();
  expect(rows()[0]!.quota_remaining).toBeUndefined();
  expect(rows()[0]!.quota_weekly_remaining).toBeUndefined();
  expect(rows()[0]!.quota_label).toBeUndefined();
  select();
  await settle();
  expect(rows().map((row) => row.quota_remaining)).toEqual([undefined, undefined]);
  expect(rows().map((row) => row.quota_weekly_remaining)).toEqual([undefined, undefined]);
});

it("pushes the menu again when a held window's reset time passes, drawing it full", async () => {
  fakeTimers();
  const start = Date.UTC(2026, 9, 19, 12);
  vi.setSystemTime(start);
  const setMenu = vi.fn<StatusItemCapability["setMenu"]>(() => Promise.resolve());
  const statusItem: StatusItemCapability = { setMenu, setVisible: async () => {}, onSessionChosen: () => () => {}, onOpened: () => () => {} };
  const session = sessionOf("s", "workspace", undefined, "S", "idle", { agent: "codex" });
  const reading: AccountQuota = {
    agent: "codex", account: null, fetched_at: start - 30_000, plan: null, unavailable: null,
    windows: [{ kind: "session", label: null, used_percent: 100, resets_at: start + 10_000, window_minutes: 300 }], email: null,
  };
  mount(statusItem, vi.fn(), {
    sessions: new Map([[session.id, session]]),
    agentAvailability: new Map([["codex", { agent: "codex", availability: "available", default_account_dir: null }]]),
    accountQuotas: [reading],
  });
  await act(async () => {});
  expect(setMenu).toHaveBeenCalledTimes(1);
  const untilReset = reading.windows[0].resets_at! - start;
  await act(async () => void vi.advanceTimersByTime(untilReset - 1));
  expect(setMenu).toHaveBeenCalledTimes(1);
  await act(async () => void vi.advanceTimersByTime(1));
  expect(setMenu).toHaveBeenCalledTimes(2);
  expect(setMenu.mock.lastCall![0].submenus[0].items).toContainEqual(expect.objectContaining({ kind: "window", fraction: 1 }));
});

it("pushes the menu again at each whole minute of a reading's age, so the age in its header stays current", async () => {
  fakeTimers();
  const start = Date.UTC(2026, 9, 19, 12);
  vi.setSystemTime(start);
  const setMenu = vi.fn<StatusItemCapability["setMenu"]>(() => Promise.resolve());
  const statusItem: StatusItemCapability = { setMenu, setVisible: async () => {}, onSessionChosen: () => () => {}, onOpened: () => () => {} };
  const reading: AccountQuota = {
    agent: "codex", account: null, fetched_at: start - 30_000, plan: null, unavailable: null,
    windows: [{ kind: "session", label: null, used_percent: 10, resets_at: null, window_minutes: 300 }], email: null,
  };
  mount(statusItem, vi.fn(), {
    agentAvailability: new Map([["codex", { agent: "codex", availability: "available", default_account_dir: null }]]),
    accountQuotas: [reading],
  });
  await act(async () => {});
  expect(setMenu).toHaveBeenCalledTimes(1);
  const minute = 60_000;
  await act(async () => void vi.advanceTimersByTime(reading.fetched_at + minute - start));
  expect(setMenu).toHaveBeenCalledTimes(2);
  expect(setMenu.mock.lastCall![0].submenus[0].items[0]).toMatchObject({ kind: "header", detail: format("en", "quota.updated", { age: "1 minute ago" }) });
  await act(async () => void vi.advanceTimersByTime(minute));
  expect(setMenu).toHaveBeenCalledTimes(3);
  expect(setMenu.mock.lastCall![0].submenus[0].items[0]).toMatchObject({ kind: "header", detail: format("en", "quota.updated", { age: "2 minutes ago" }) });
});

it("draws the pictures in the colour scheme the page sees, not the page's theme, where the shell reports no menu appearance, and pushes the menu again when it changes", async () => {
  let dark = false;
  const listeners = new Set<() => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() { return query.includes("dark") && dark; },
    addEventListener: (_type: string, listener: () => void) => void listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => void listeners.delete(listener),
  }));
  onTestFinished(() => void vi.unstubAllGlobals());
  document.documentElement.dataset.theme = "light";
  onTestFinished(() => void delete document.documentElement.dataset.theme);
  withIcons.mockClear();
  const setMenu = vi.fn<StatusItemCapability["setMenu"]>(() => Promise.resolve());
  const statusItem: StatusItemCapability = { setMenu, setVisible: async () => {}, onSessionChosen: () => () => {}, onOpened: () => () => {} };
  mount(statusItem, vi.fn());
  await act(async () => {});
  expect(withIcons.mock.lastCall![1]).toBe("light");
  expect(setMenu).toHaveBeenCalledTimes(1);
  dark = true;
  await act(async () => listeners.forEach((listener) => listener()));
  // Nothing in the menu's own content changed, but its pictures are drawn in other colours.
  expect(withIcons.mock.lastCall![1]).toBe("dark");
  expect(setMenu).toHaveBeenCalledTimes(2);
  await act(async () => listeners.forEach((listener) => listener()));
  expect(setMenu).toHaveBeenCalledTimes(2);
});


it("keeps the tray update entry in sync even after the update notice is dismissed", async () => {
  const setMenu = vi.fn<StatusItemCapability["setMenu"]>(() => Promise.resolve());
  const statusItem: StatusItemCapability = { setMenu, setVisible: async () => {}, onSessionChosen: () => () => {}, onOpened: () => () => {} };
  let updates: UpdateStore | undefined;
  let available = true;
  const check = vi.fn(async () => available ? { version: "99.0.0" } : undefined);
  function UpdatedHost() {
    const store = useUpdateStore();
    useEffect(() => { updates = store; }, [store]);
    const updatesLabel = useUpdateMenuLabel();
    return <Host updatesLabel={updatesLabel} />;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  await act(async () => root.render(
    <TestHost daemon={testDaemon()} platform={{
      kind: "tauri", host: BROWSER_HOST, statusItem,
      updater: { currentVersion: async () => "1.0.0", check, install: async () => {} },
    }}>
      <UpdatesProvider firstCheckDelayMs={null}><UpdatedHost /></UpdatesProvider>
    </TestHost>,
  ));
  expect(setMenu.mock.lastCall![0].updates).toBe(format("en", "statusItem.updatesCheckVersion", { version: isolate("1.0.0") }));
  await act(async () => updates!.check("manual"));
  expect(setMenu.mock.lastCall![0].updates).toContain("99.0.0");
  const sent = setMenu.mock.calls.length;
  await act(async () => updates!.dismissNotice());
  expect(setMenu.mock.calls).toHaveLength(sent);
  expect(setMenu.mock.lastCall![0].updates).toContain("99.0.0");
  available = false;
  await act(async () => updates!.check("manual"));
  expect(setMenu.mock.lastCall![0].updates).toBe(format("en", "statusItem.updatesCheckVersion", { version: isolate("1.0.0") }));
  expect(check).toHaveBeenCalledTimes(2);
  available = true;
  await act(async () => updates!.check("manual"));
  await act(async () => updates!.install());
  expect(setMenu.mock.lastCall![0].updates).toBe(messageText("en", "settings.updates.version.label"));
});

it.each([
  ["macOS", MAC_HOST, format("en", "statusItem.macos.updatesCheckVersion", { version: isolate("1.0.0") }), format("en", "statusItem.macos.updateAvailable", { version: isolate("99.0.0") })],
  ["Windows", WINDOWS_HOST, format("en", "statusItem.updatesCheckVersion", { version: isolate("1.0.0") }), format("en", "statusItem.updateAvailable", { version: isolate("99.0.0") })],
])("words the tray's update entry in the case of the %s menu", async (_system, host, check, available) => {
  const setMenu = vi.fn<StatusItemCapability["setMenu"]>(() => Promise.resolve());
  const statusItem: StatusItemCapability = { setMenu, setVisible: async () => {}, onSessionChosen: () => () => {}, onOpened: () => () => {} };
  let updates: UpdateStore | undefined;
  function UpdatedHost() {
    const store = useUpdateStore();
    useEffect(() => { updates = store; }, [store]);
    return <Host updatesLabel={useUpdateMenuLabel(menuKeyOf(host.os === "macos"))} />;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  await act(async () => root.render(
    <TestHost daemon={testDaemon()} platform={{
      kind: "tauri", host, statusItem,
      updater: { currentVersion: async () => "1.0.0", check: async () => ({ version: "99.0.0" }), install: async () => {} },
    }}>
      <UpdatesProvider firstCheckDelayMs={null}><UpdatedHost /></UpdatesProvider>
    </TestHost>,
  ));
  expect(setMenu.mock.lastCall![0].updates).toBe(check);
  await act(async () => updates!.check("manual"));
  expect(setMenu.mock.lastCall![0].updates).toBe(available);
});

it("pushes the menu again when the session order changes, listing the projects' sessions in the new order", async () => {
  onTestFinished(() => sessionOrderPreference.set(DEFAULT_SESSION_ORDER));
  const setMenu = vi.fn<StatusItemCapability["setMenu"]>(() => Promise.resolve());
  const statusItem: StatusItemCapability = { setMenu, setVisible: async () => {}, onSessionChosen: () => () => {}, onOpened: () => () => {} };
  const main = workspaceOf("main", "Main");
  const alpha = projectOf("alpha", main.id, "Alpha");
  const beta = projectOf("beta", main.id, "Beta");
  const first = sessionOf("first", main.id, alpha.id, "First", "waiting_user", { started_at: 1 });
  const second = sessionOf("second", main.id, beta.id, "Second", "waiting_user", { started_at: 2 });
  mount(statusItem, vi.fn(), {
    workspaces: new Map([[main.id, main]]),
    projects: new Map([[alpha.id, alpha], [beta.id, beta]]),
    sessions: new Map([[first.id, first], [second.id, second]]),
  });
  await act(async () => {});
  const listed = () => setMenu.mock.lastCall![0].sections[0]!.items.map((item) => item.session);
  expect(setMenu).toHaveBeenCalledTimes(1);
  expect(listed()).toEqual(["first", "second"]);
  await act(async () => sessionOrderPreference.set({ ...DEFAULT_SESSION_ORDER, activeProjects: "used" }));
  expect(setMenu).toHaveBeenCalledTimes(2);
  expect(listed()).toEqual(["second", "first"]);
});

it("names this computer in the words of the system the window runs on", async () => {
  const pushed = async (host: HostFacts) => {
    const setMenu = vi.fn<StatusItemCapability["setMenu"]>(() => Promise.resolve());
    mount({ setMenu, setVisible: async () => {}, onSessionChosen: () => () => {}, onOpened: () => () => {} }, vi.fn(), {}, host);
    await act(async () => {});
    return setMenu.mock.lastCall![0].app;
  };
  expect(await pushed(MAC_HOST)).toEqual({ this_computer: messageText("en", "statusItem.thisMac"), open_in_browser: messageText("en", "statusItem.macos.openInBrowser") });
  expect(await pushed(WINDOWS_HOST)).toMatchObject({ this_computer: messageText("en", "statusItem.thisPc") });
});

it("pushes its daemon's menu from the window of another daemon too, whose icon has no switch of its own", async () => {
  const setMenu = vi.fn<StatusItemCapability["setMenu"]>(() => Promise.resolve());
  mount({ setMenu, onSessionChosen: () => () => {}, onOpened: () => () => {} }, vi.fn());
  await act(async () => {});
  expect(setMenu).toHaveBeenCalled();
  expect(setMenu.mock.lastCall![0]).toMatchObject({ disconnect: messageText("en", "statusItem.macos.disconnect"), restart: messageText("en", "menu.restart"), quit: messageText("en", "statusItem.macos.quit") });
});

it("leaves the icon's bars and the submenus empty for a session of an agent whose provider declares no plan quota", async () => {
  const setMenu = vi.fn<StatusItemCapability["setMenu"]>(() => Promise.resolve());
  const statusItem: StatusItemCapability = { setMenu, setVisible: async () => {}, onSessionChosen: () => () => {}, onOpened: () => () => {} };
  const own = sessionOf("own", "workspace", undefined, "Own", "idle", { agent: "test_agent" });
  const claude = sessionOf("claude", "workspace", undefined, "Claude", "idle");
  const reading = (agent: "claude" | "test_agent"): AccountQuota => ({
    agent, account: null, fetched_at: 1, plan: null, unavailable: null,
    windows: [{ kind: "session", label: null, used_percent: 20, resets_at: null, window_minutes: null }], email: null,
  });
  const available = (agent: "claude" | "test_agent") => [agent, { agent, availability: "available" as const, default_account_dir: null }] as const;
  const { select } = mount(statusItem, vi.fn(), {
    workspaces: new Map([["workspace", workspaceOf("workspace", "Main")]]),
    sessions: new Map([[own.id, own], [claude.id, claude]]),
    settings: { ...DEFAULT_SETTINGS, auto_pull_repositories: false, auto_delete_unresumable_archives: true, added_agents: ["claude", "test_agent"], default_clone_dir: "", git_workflow: DEFAULT_GIT_WORKFLOW, accounts: [] },
    agentAvailability: new Map([available("claude"), available("test_agent")]),
    accountQuotas: [reading("claude"), reading("test_agent")],
  });
  const settle = () => act(async () => {});
  const last = () => setMenu.mock.lastCall![0];
  select(own.id, "workspace");
  await settle();
  expect(last().quota_remaining).toBeUndefined();
  expect(last().quota_weekly_remaining).toBeUndefined();
  expect(last().quota_label).toBeUndefined();
  expect(last().submenus.map((submenu) => submenu.title)).toEqual(["\u2068Claude\u2069 Usage"]);
  select(claude.id, "workspace");
  await settle();
  expect(last().quota_remaining).toBe(80);
});

it("draws the pictures in the menu's appearance as the shell reports it, not the page's own, and again when it changes", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("dark"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  onTestFinished(() => void vi.unstubAllGlobals());
  withIcons.mockClear();
  let heard: (appearance: "light" | "dark" | undefined) => void = () => {};
  const undo = vi.fn();
  const setMenu = vi.fn<StatusItemCapability["setMenu"]>(() => Promise.resolve());
  const statusItem: StatusItemCapability = {
    setMenu,
    setVisible: async () => {},
    onSessionChosen: () => () => {},
    onOpened: () => () => {},
    onMenuAppearance: (handler) => {
      heard = handler;
      handler("light");
      return undo;
    },
  };
  mount(statusItem, vi.fn());
  await act(async () => {});
  // A window pinned to dark reads dark from the page, while the menu's appearance, as the shell reports it, is light.
  expect(withIcons.mock.lastCall![1]).toBe("light");
  expect(setMenu).toHaveBeenCalledTimes(1);
  await act(async () => heard("dark"));
  expect(withIcons.mock.lastCall![1]).toBe("dark");
  expect(setMenu).toHaveBeenCalledTimes(2);
});

it("sends nothing before the shell has told the menu's appearance", async () => {
  let answer: (appearance: "light" | "dark" | undefined) => void = () => {};
  const setMenu = vi.fn<StatusItemCapability["setMenu"]>(() => Promise.resolve());
  const statusItem: StatusItemCapability = {
    setMenu,
    setVisible: async () => {},
    onSessionChosen: () => () => {},
    onOpened: () => () => {},
    onMenuAppearance: (handler) => {
      answer = handler;
      return () => {};
    },
  };
  mount(statusItem, vi.fn());
  await act(async () => {});
  expect(setMenu).not.toHaveBeenCalled();
  await act(async () => answer("dark"));
  expect(setMenu).toHaveBeenCalledTimes(1);
});

it("falls back to the page's appearance where the shell does not tell the menu's", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("dark"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  onTestFinished(() => void vi.unstubAllGlobals());
  withIcons.mockClear();
  const statusItem: StatusItemCapability = {
    setMenu: () => Promise.resolve(),
    setVisible: async () => {},
    onSessionChosen: () => () => {},
    onOpened: () => () => {},
    onMenuAppearance: (handler) => {
      handler(undefined);
      return () => {};
    },
  };
  mount(statusItem, vi.fn());
  await act(async () => {});
  expect(withIcons.mock.lastCall![1]).toBe("dark");
});
