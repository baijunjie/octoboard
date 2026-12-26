import { describe, expect, it } from "vitest";

import { accountOf, workspaceOf, projectOf, sessionOf } from "../fixtures/builders";
import { format } from "../i18n/catalog";
import type { Translate } from "../i18n/catalog";
import { isolate } from "../i18n/isolate";
import type { Account, AccountQuota, Agent, QuotaWindow, Session, SessionStatus } from "../protocol";
import { displayColumns } from "../i18n/displayColumns";
import { DEFAULT_SESSION_ORDER, NO_RANK_ENTRIES, type RankEntries, type SessionRanking, STATUS_RANK } from "../sessions/order";
import { delegatingSessionIds } from "../sessions/sessionStatus";
import { TEST_PROVIDERS } from "../test/testProviders";
import { iconKeysOf } from "./statusItemIcons";
import { buildStatusItemMenu, MAX_PER_SECTION, MAX_SESSION_LABEL_COLUMNS, statusItemAppLabels } from "./statusItemMenu";
import { buildQuotaSubmenus, type StatusItemQuotaSource } from "./statusItemQuota";

const t: Translate = ((key: string, ...args: unknown[]) => format("en", key as never, args[0] as never)) as Translate;

const workspaces = [workspaceOf("c", "Main")];
const projects = [projectOf("p", "c", "Alpha")];

const NOW = Date.UTC(2026, 9, 19, 12);
const MINUTE = 60_000;

const NO_QUOTA: StatusItemQuotaSource = { language: "en", now: NOW, accounts: [], addedAgents: null, agentAvailability: new Map(), accountQuotas: [], providers: TEST_PROVIDERS };

const NO_RANKING: SessionRanking = { delegating: new Set(), queuedSwitches: new Set(), entries: NO_RANK_ENTRIES };
const menuOf = (sessions: Session[], quota: StatusItemQuotaSource = NO_QUOTA, queuedSwitches: ReadonlySet<string> = new Set(), os?: "macos" | "windows" | "linux") =>
  buildStatusItemMenu(t, {
    os,
    quota,
    workspaces,
    projects,
    sessions,
    workspaceMap: new Map(workspaces.map((c) => [c.id, c])),
    projectMap: new Map(projects.map((p) => [p.id, p])),
    ranking: { delegating: delegatingSessionIds(sessions), queuedSwitches, entries: NO_RANK_ENTRIES },
    order: DEFAULT_SESSION_ORDER,
  });

const inProject = (id: string, status: SessionStatus, title = id, terminal_title?: string) =>
  sessionOf(id, "c", "p", title, status, { terminal_title, has_conversation: false });

describe("statusItemAppLabels", () => {
  it("names this computer in the words of the system the window runs on", () => {
    expect(statusItemAppLabels(t, "macos")).toEqual({ this_computer: "This Mac", open_in_browser: "Open in Browser" });
    expect(statusItemAppLabels(t, "windows").this_computer).toBe("This PC");
    expect(statusItemAppLabels(t).this_computer).toBe("This Mac");
  });

  it("goes with every menu a window sends, for the shell to take from the local daemon's window", () => {
    expect(menuOf([]).app).toEqual(statusItemAppLabels(t, "macos"));
  });
});

describe("buildStatusItemMenu", () => {
  it("says so when every session is archived, or there are none", () => {
    expect(menuOf([inProject("a", "archived")]).sections).toEqual([{ heading: "No Sessions to Show", items: [] }]);
    expect(menuOf([]).sections).toEqual([{ heading: "No Sessions to Show", items: [] }]);
  });

  it("lights the icon's dot only while a live session waits for the user or is dormant", () => {
    expect(menuOf([inProject("w", "working"), inProject("i", "idle")]).attention).toBe(false);
    expect(menuOf([inProject("a", "archived"), inProject("b", "interrupted")]).attention).toBe(false);
    expect(menuOf([inProject("w", "working"), inProject("h", "waiting_user")]).attention).toBe(true);
    expect(menuOf([inProject("w", "working"), inProject("d", "dormant")]).attention).toBe(true);
    expect(menuOf([]).attention).toBe(false);
  });

  it("leaves the hand down for a waiting session that sits in no workspace the source holds", () => {
    const orphan = sessionOf("o", "gone", "p", "o", "waiting_user");
    expect(menuOf([orphan]).attention).toBe(false);
  });

  it("lists only waiting, paused, done and awaiting-instructions sessions with their counts and agent marks", () => {
    const done = sessionOf("d", "c", "p", "d", "idle", { has_conversation: true, agent: "codex" });
    const owner = inProject("o", "idle");
    const child = { ...inProject("k", "working"), bound_to: "o" };
    const hidden = [
      child, owner, inProject("w", "working"), inProject("m", "dormant"),
      inProject("t", "starting"), inProject("n", "interrupted"), inProject("a", "archived"),
      sessionOf("b", "c", "p", "b", "idle", { background_tasks: [{ id: "t1" }] }),
      sessionOf("s", "c", "p", "s", "waiting_user", { switching_account: true }),
    ];
    const menu = menuOf([...hidden, inProject("i", "idle"), done, inProject("h", "waiting_user"), sessionOf("p", "c", "p", "p", "idle", { paused: true })]);
    expect(menu.sections.map((section) => [section.heading, section.icon, section.items.map((item) => [item.session, item.icon])])).toEqual([
      ["Waiting for You (1)", "status:waiting_user", [["h", "agent:claude"]]],
      ["Paused (1)", "status:paused", [["p", "agent:claude"]]],
      ["Done (1)", "status:done", [["d", "agent:codex"]]],
      ["Awaiting Instructions (1)", "status:idle", [["i", "agent:claude"]]],
    ]);
    expect(menuOf(hidden).sections).toEqual([{ heading: "No Sessions to Show", items: [] }]);
    expect([...iconKeysOf(menu)]).not.toContain("status:working");
  });

  it("orders each section on its own, so a waiting session bound to an idle owner stays where waiting sessions are ordered", () => {
    const owner = inProject("l", "idle");
    const bound = sessionOf("m", "c", "p", "m", "waiting_user", { bound_to: "l", started_at: NOW - MINUTE, status_changed_at: NOW });
    const older = sessionOf("x", "c", "p", "x", "waiting_user", { started_at: NOW - 60 * MINUTE, status_changed_at: NOW });
    const waiting = menuOf([older, bound, owner]).sections.find((section) => section.icon === "status:waiting_user");
    expect(waiting?.items.map((item) => item.session)).toEqual(["m", "x"]);
  });

  it("orders the sessions of one section by when each entered its status, the one that just arrived last", () => {
    const waiting = (id: string, status_changed_at: number) => sessionOf(id, "c", "p", id, "waiting_user", { status_changed_at, started_at: NOW });
    const sessions = [waiting("first", 10), waiting("middle", 20), waiting("arrived", 5)];
    const menuWith = (rankEntries: RankEntries) =>
      buildStatusItemMenu(t, {
        quota: NO_QUOTA, workspaces, projects, sessions, workspaceMap: new Map(workspaces.map((c) => [c.id, c])), projectMap: new Map(projects.map((p) => [p.id, p])),
        ranking: { delegating: new Set(), queuedSwitches: new Set(), entries: rankEntries }, order: DEFAULT_SESSION_ORDER,
      }).sections.find((section) => section.icon === "status:waiting_user")?.items.map((item) => item.session);
    expect(menuWith(NO_RANK_ENTRIES)).toEqual(["arrived", "first", "middle"]);
    expect(menuWith(new Map([["arrived", { rank: STATUS_RANK.waiting_user, since: NOW }]]))).toEqual(["first", "middle", "arrived"]);
  });

  it("keeps a reconnecting session out of the list and the attention dot even when its stored status is eligible", () => {
    for (const status of ["waiting_user", "idle", "dormant"] as const) {
      const pending = sessionOf("s", "c", "p", "s", status, { holder_link: "pending" });
      expect(menuOf([pending]).sections).toEqual([{ heading: "No Sessions to Show", items: [] }]);
      expect(menuOf([pending]).attention).toBe(false);
    }
  });

  it("keeps a switching session out of the list even when its underlying status is eligible", () => {
    for (const status of ["waiting_user", "idle"] as const) {
      const switching = sessionOf("s", "c", "p", "s", status, { switching_account: true });
      expect(menuOf([switching]).sections).toEqual([{ heading: "No Sessions to Show", items: [] }]);
      expect(menuOf([switching]).attention).toBe(false);
      const queued = sessionOf("q", "c", "p", "q", status);
      expect(menuOf([queued], NO_QUOTA, new Set(["q"])).sections).toEqual([{ heading: "No Sessions to Show", items: [] }]);
    }
  });

  it("names a session with its location unless it is titled after it", () => {
    const { sections } = menuOf([inProject("a", "idle", "Fix bug"), inProject("b", "idle", "Alpha")]);
    expect(sections[0].items.map((item) => item.label).sort()).toEqual(["Alpha", `${isolate("Fix bug")} — ${isolate("Alpha")}`]);
  });

  it("keeps a session's line to about 60 columns, the title giving way before the location", () => {
    const [{ items: [item] }] = menuOf([inProject("a", "idle", "Refactor ".repeat(30))]).sections;
    expect(displayColumns(item!.label)).toBeLessThanOrEqual(MAX_SESSION_LABEL_COLUMNS);
    expect(item!.label).toContain("…");
    expect(item!.label.endsWith(` — ${isolate("Alpha")}`)).toBe(true);
    // Left whole while it fits.
    expect(menuOf([inProject("b", "idle", "Fix bug")]).sections[0].items[0]!.label).toBe(`${isolate("Fix bug")} — ${isolate("Alpha")}`);
  });

  it("counts East Asian wide characters as two columns, so a Chinese line is no wider than a Latin one", () => {
    const [{ items: [item] }] = menuOf([inProject("a", "idle", "重构登录流程".repeat(10))]).sections;
    expect(displayColumns(item!.label)).toBeLessThanOrEqual(MAX_SESSION_LABEL_COLUMNS);
    expect(item!.label).toContain("…");
  });

  it("names the first ten of a longer section and sums up the rest in a line that cannot be chosen", () => {
    const many = Array.from({ length: MAX_PER_SECTION + 3 }, (_, i) => inProject(`s${i}`, "waiting_user"));
    const [section] = menuOf(many).sections;
    expect(section.heading).toBe(`Waiting for You (${many.length})`);
    expect(section.items).toHaveLength(MAX_PER_SECTION + 1);
    expect(section.items.at(-1)).toEqual({ label: "3 More…" });
  });

  it.each(["windows", "linux"] as const)("words the overflow line and the empty list of the %s menu in sentence case", (os) => {
    const many = Array.from({ length: MAX_PER_SECTION + 3 }, (_, i) => inProject(`s${i}`, "waiting_user"));
    expect(menuOf(many, NO_QUOTA, new Set(), os).sections[0].items.at(-1)).toEqual({ label: "3 more…" });
    expect(menuOf([], NO_QUOTA, new Set(), os).sections).toEqual([{ heading: "No sessions to show", items: [] }]);
  });
});

describe("buildStatusItemMenu footer labels", () => {
  it("words the macOS menu in Title Case, with Restart App beside Quit", () => {
    const menu = menuOf([]);
    expect(menu.restart).toBe("Restart App");
    expect([menu.open, menu.quit]).toEqual(["Open Board", "Quit Completely"]);
    expect(menu.app.open_in_browser).toBe("Open in Browser");
    expect(menu.restart).not.toBe(menu.quit);
  });

  it("words the Windows flyout and the Linux popup in sentence case", () => {
    for (const os of ["windows", "linux"] as const) {
      const menu = menuOf([], NO_QUOTA, new Set(), os);
      expect([menu.open, menu.restart, menu.quit]).toEqual(["Open board", "Restart app", "Quit completely"]);
      expect(menu.app.open_in_browser).toBe("Open in browser");
    }
    const waiting = [inProject("h", "waiting_user")];
    expect(menuOf(waiting, NO_QUOTA, new Set(), "windows").sections[0].heading).toBe("Waiting for you (1)");
    expect(menuOf(waiting, NO_QUOTA, new Set(), "macos").sections[0].heading).toBe("Waiting for You (1)");
  });
});

describe("buildStatusItemMenu quota submenus", () => {
  const available = (...agents: Agent[]): StatusItemQuotaSource["agentAvailability"] =>
    new Map(agents.map((agent) => [agent, { agent, availability: "available", default_config_dir: null } as never]));
  const window = (patch: Partial<QuotaWindow>): QuotaWindow => ({
    kind: "session",
    label: null,
    used_percent: 18,
    resets_at: NOW + 117 * MINUTE,
    window_minutes: 300,
    ...patch,
  });
  const quotaOf = (agent: Agent, account: string | null, patch: Partial<AccountQuota> = {}): AccountQuota => ({
    agent,
    account,
    fetched_at: NOW - MINUTE,
    plan: "max",
    windows: [window({}), window({ kind: "weekly", used_percent: 5, resets_at: null })],
    unavailable: null,
    email: null, ...patch,
  });
  const source = (patch: Partial<StatusItemQuotaSource>): StatusItemQuotaSource => ({ ...NO_QUOTA, ...patch });
  /** Each line as the text it shows: a header's title and detail, a window's name and detail, a note's text. */
  const labels = (menu: ReturnType<typeof menuOf>, index = 0) =>
    menu.submenus[index].items.map((item) => {
      switch (item.kind) {
        case "header": {
          const title = item.status ? `${item.title} · ${item.status.label}` : item.title;
          return item.detail ? `${title} | ${item.detail}` : title;
        }
        case "window":
          return `${item.name} | ${item.detail}`;
        case "meter":
          return `${item.session.name} | ${item.session.detail} / ${item.weekly.name} | ${item.weekly.detail}`;
        case "note":
          return item.text;
        case "separator":
          return "---";
      }
    });

  it.each([
    { kinds: ["weekly"], main: 95 },
    { kinds: ["credit_period"], main: 95 },
    { kinds: ["session", "weekly_model"], main: 82 },
  ] as const)("keeps a single opener bar for $kinds", ({ kinds, main }) => {
    const windows = kinds.map((kind) => window({ kind, used_percent: kind === "session" ? 18 : 5 }));
    const [submenu] = buildQuotaSubmenus(t, source({
      agentAvailability: available("claude"),
      accountQuotas: [quotaOf("claude", null, { windows })],
    }), workspaces[0]);
    expect(submenu!.quota_remaining).toBe(main);
    expect(submenu!.quota_weekly_remaining).toBeUndefined();
  });

  it("shortens account names in native menu headings by display columns", () => {
    const name = "長".repeat(60);
    const work = accountOf("work", "claude", `${name} Work`, "/work");
    const [submenu] = buildQuotaSubmenus(t, source({
      accounts: [work],
      defaultAccountNames: { claude: `${name} Default` },
      agentAvailability: available("claude"),
    }));
    const headers = submenu.items.filter((item) => item.kind === "header");
    expect(headers).toHaveLength(2);
    for (const header of headers) {
      expect(header.title).toContain("…");
      expect(displayColumns(header.title)).toBeLessThan(displayColumns(name));
      expect(header.label).toContain(name);
    }
    expect(headers.map((header) => header.label)).toEqual(expect.arrayContaining([
      expect.stringContaining(`${name} Default`),
      expect.stringContaining(`${name} Work`),
    ]));
  });

  it("lists quota accounts in the saved order with the default account movable", () => {
    const work: Account = accountOf("work", "claude", "Work", "/work");
    const [submenu] = buildQuotaSubmenus(t, source({ accounts: [work], accountOrder: { claude: ["work", null] }, agentAvailability: available("claude") }));
    expect(submenu.items.filter((item) => item.kind === "header").map((item) => item.title.replace(/[\u2068\u2069]/g, ""))).toEqual(["Work", "Default"]);
  });

  it("has no submenu for an agent that is not available", () => {
    expect(menuOf([], source({ agentAvailability: new Map([["codex", { agent: "codex", availability: "unavailable", default_account_dir: null } as never]]) })).submenus).toEqual([]);
    expect(menuOf([]).submenus).toEqual([]);
  });

  it("leaves out an account that is turned off, the default one by its agent, and the submenu of an agent with none left", () => {
    const work = accountOf("work", "claude", "Work", "/w", { disabled: true });
    const home = accountOf("home", "claude", "Home", "/h");
    const titles = (submenus: ReturnType<typeof buildQuotaSubmenus>) => submenus.flatMap((submenu) => submenu.items.filter((item) => item.kind === "header").map((item) => (item as { title: string }).title.replace(/[\u2068\u2069]/g, "")));
    const base = source({ accounts: [work, home], agentAvailability: available("claude") });
    expect(titles(buildQuotaSubmenus(t, base))).toEqual(expect.arrayContaining(["Default", "Home"]));
    expect(titles(buildQuotaSubmenus(t, base))).not.toContain("Work");
    expect(titles(buildQuotaSubmenus(t, { ...base, disabledDefaultAccounts: ["claude"] }))).not.toContain("Default");
    const none = buildQuotaSubmenus(t, source({ accounts: [{ ...home, disabled: true }], disabledDefaultAccounts: ["claude"], agentAvailability: available("claude") }));
    expect(none).toEqual([]);
  });

  it("has one submenu per available agent, in the agents' usual order", () => {
    const menu = menuOf([], source({ agentAvailability: available("grok", "claude") }));
    expect(menu.submenus.map((submenu) => submenu.title)).toEqual(["\u2068Claude\u2069 Usage", "\u2068Grok\u2069 Usage"]);
  });

  it("has a submenu only for added agents, in the order they were added", () => {
    const menu = menuOf([], source({ addedAgents: ["grok", "claude"], agentAvailability: available("claude", "codex", "grok") }));
    expect(menu.submenus.map((submenu) => submenu.title)).toEqual(["\u2068Grok\u2069 Usage", "\u2068Claude\u2069 Usage"]);
    expect(menuOf([], source({ addedAgents: [], agentAvailability: available("claude") })).submenus).toEqual([]);
  });

  it("has no submenu for an agent whose provider declares no plan quota, whatever its accounts read", () => {
    const menu = menuOf([], source({
      agentAvailability: available("claude", "test_agent"),
      accountQuotas: [quotaOf("claude", null), quotaOf("test_agent", null, { plan: null, windows: [], email: "dev@example.com" })],
    }));
    expect(menu.submenus.map((submenu) => submenu.title)).toEqual(["\u2068Claude\u2069 Usage"]);
    expect(menuOf([], source({ addedAgents: ["test_agent"], agentAvailability: available("test_agent") })).submenus).toEqual([]);
  });

  it("leaves the selected session's quota fields empty for an agent whose provider declares no plan quota, whatever its account reads", () => {
    const sessionsOf = [
      sessionOf("own", "c", undefined, "Own", "idle", { agent: "test_agent" }),
      sessionOf("home", "c", undefined, "Home", "idle", { agent: "claude" }),
    ];
    const quota = source({ agentAvailability: available("claude", "test_agent"), accountQuotas: [quotaOf("claude", null), quotaOf("test_agent", null)] });
    const menu = (selectedSessionId: string) => buildStatusItemMenu(t, {
      quota,
      workspaces,
      projects,
      sessions: sessionsOf,
      workspaceMap: new Map(workspaces.map((c) => [c.id, c])),
      projectMap: new Map(projects.map((p) => [p.id, p])),
      ranking: NO_RANKING,
      order: DEFAULT_SESSION_ORDER,
      selectedSessionId,
      currentWorkspaceId: "c",
    });
    const own = menu("own");
    expect(own.quota_remaining).toBeUndefined();
    expect(own.quota_weekly_remaining).toBeUndefined();
    expect(own.quota_label).toBeUndefined();
    expect(own.keep_awake_label).toBe("Octoboard is keeping the computer awake");
    expect(menu("home").quota_remaining).toBe(82);
  });

  it("still leaves out an added agent that is not available", () => {
    const menu = menuOf([], source({ addedAgents: ["codex", "claude"], agentAvailability: available("claude") }));
    expect(menu.submenus.map((submenu) => submenu.title)).toEqual(["\u2068Claude\u2069 Usage"]);
  });

  it("names each submenu's mark by the key a session line of that agent uses", () => {
    const menu = menuOf([], source({ agentAvailability: available("grok", "claude") }));
    expect(menu.submenus.map((submenu) => submenu.icon)).toEqual(["agent:claude", "agent:grok"]);
  });

  it("draws the submenus' marks", () => {
    const menu = menuOf([], source({ agentAvailability: available("grok", "claude") }));
    expect([...iconKeysOf(menu)]).toEqual(expect.arrayContaining(["agent:claude", "agent:grok"]));
  });

  it("lists an account's plan with its age at the right, then a row per window with its fraction, agent and whole line", () => {
    const reading = quotaOf("claude", null, { windows: [window({}), window({ kind: "weekly_model", label: "Fable", used_percent: 5, resets_at: null })] });
    const menu = menuOf([], source({ agentAvailability: available("claude"), accountQuotas: [reading] }));
    expect(menu.submenus[0].items).toEqual([
      { kind: "header", title: "Default · Max", detail: "Updated 1 minute ago", label: "Default · Max · updated 1 minute ago" },
      {
        kind: "window",
        name: "Session",
        detail: "82% Remaining · Resets in 1h 57m",
        label: "Session 82% remaining · resets in 1h 57m",
        fraction: 0.82,
        time_left: expect.closeTo(117 / 300, 10),
        agent: "claude",
      },
      {
        kind: "window",
        name: `${isolate("Fable")} Weekly`,
        detail: "95% Remaining",
        label: `${isolate("Fable")} weekly 95% remaining`,
        fraction: 0.95,
        agent: "claude",
      },
    ]);
  });

  it("words the Windows flyout's and the Linux popup's quota rows in sentence case, and the macOS menu's in Title Case", () => {
    const fresh = quotaOf("claude", null, { windows: [window({}), window({ kind: "weekly_model", label: "Fable", used_percent: 5, resets_at: null })] });
    const usedUp = quotaOf("claude", "a1", { windows: [window({ used_percent: 100, resets_at: null })], unavailable: { code: "quota_timed_out", params: {}, message: "" } });
    const unavailable = quotaOf("codex", null, { plan: null, windows: [], unavailable: { code: "quota_timed_out", params: {}, message: "" } });
    const quota = source({ accounts: [accountOf("a1", "claude", "Work", "/w")], agentAvailability: available("claude", "codex"), accountQuotas: [fresh, usedUp, unavailable] });
    const linesOf = (os: "macos" | "windows" | "linux") => {
      const menu = menuOf([], quota, new Set(), os);
      return menu.submenus.map((_, index) => labels(menu, index));
    };
    expect(linesOf("macos")).toEqual([
      [
        "Default · Max | Updated 1 minute ago",
        "Session | 82% Remaining · Resets in 1h 57m",
        `${isolate("Fable")} Weekly | 95% Remaining`,
        "---",
        `${isolate("Work")} · Max · Limit Reached | Updated 1 minute ago`,
        "⚠︎ Out of Date: The Last Read Failed",
        "Session | 0% Remaining",
      ],
      ["Default", "Usage Unavailable"],
    ]);
    for (const os of ["windows", "linux"] as const) {
      expect(linesOf(os)).toEqual([
        [
          "Default · Max | Updated 1 minute ago",
          "Session | 82% remaining · resets in 1h 57m",
          `${isolate("Fable")} weekly | 95% remaining`,
          "---",
          `${isolate("Work")} · Max · Limit reached | Updated 1 minute ago`,
          "⚠︎ Out of date: the last read failed",
          "Session | 0% remaining",
        ],
        ["Default", "Usage unavailable"],
      ]);
    }
    const loading = menuOf([], source({ agentAvailability: available("claude") }), new Set(), "windows");
    expect(labels(loading)).toEqual(["Default", "Reading usage…"]);
  });

  it("joins the session and the account-wide weekly window into one two-layer item read once", () => {
    const menu = menuOf([], source({ agentAvailability: available("claude"), accountQuotas: [quotaOf("claude", null)] }));
    expect(menu.submenus[0].items).toEqual([
      { kind: "header", title: "Default · Max", detail: "Updated 1 minute ago", label: "Default · Max · updated 1 minute ago" },
      {
        kind: "meter",
        session: { name: "Session", detail: "82% Remaining · Resets in 1h 57m", fraction: 0.82, time_left: expect.closeTo(117 / 300, 10) },
        weekly: { name: "Weekly", detail: "95% Remaining", fraction: 0.95 },
        label: "Session 82% remaining · resets in 1h 57m, Weekly 95% remaining",
        agent: "claude",
      },
    ]);
  });

  describe("the time left until a window resets", () => {
    const DAY = 24 * 60 * MINUTE;
    const WEEK_MINUTES = 7 * 24 * 60;
    const itemsOf = (windows: QuotaWindow[], now = NOW) =>
      buildQuotaSubmenus(t, source({ now, agentAvailability: available("claude"), accountQuotas: [quotaOf("claude", null, { windows, fetched_at: now - MINUTE })] }))[0].items;

    it("rides a window's row as the share of its length still ahead, from 0 to 1", () => {
      const [, half, week] = itemsOf([window({ resets_at: NOW + 150 * MINUTE }), window({ kind: "weekly_model", label: "Fable", resets_at: NOW + 4 * DAY, window_minutes: WEEK_MINUTES })]);
      expect(half).toMatchObject({ kind: "window", time_left: 0.5 });
      expect(week).toMatchObject({ kind: "window", time_left: expect.closeTo(4 / 7, 10) });
    });

    it("moves with the clock", () => {
      const window5h = window({ resets_at: NOW + 150 * MINUTE });
      const at = (now: number) => (itemsOf([window5h, window({ kind: "weekly_model", label: "Fable" })], now)[1] as { time_left?: number }).time_left;
      expect(at(NOW)).toBe(0.5);
      expect(at(NOW + 75 * MINUTE)).toBe(0.25);
    });

    it("leaves the key off a window row where the time left is unknown", () => {
      const [, , row] = itemsOf([window({}), window({ kind: "weekly_model", label: "Fable", resets_at: null })]);
      expect(row).toMatchObject({ kind: "window" });
      expect(row).not.toHaveProperty("time_left");
    });

    it("rides a layer of a two-layer item only where known, the layers carrying only name, detail, fraction and it", () => {
      const [, meter] = itemsOf([window({ resets_at: NOW + 150 * MINUTE }), window({ kind: "weekly", used_percent: 5, resets_at: null })]);
      expect(meter).toMatchObject({ kind: "meter" });
      const { session, weekly } = meter as { session: object; weekly: object };
      expect(session).toEqual({ name: "Session", detail: "82% Remaining · Resets in 2h 30m", fraction: 0.82, time_left: 0.5 });
      expect(Object.keys(weekly).sort()).toEqual(["detail", "fraction", "name"]);
    });
  });

  it("says a reading under a minute old was taken just now", () => {
    const reading = quotaOf("claude", null, { fetched_at: NOW - 10_000 });
    const menu = menuOf([], source({ agentAvailability: available("claude"), accountQuotas: [reading] }));
    expect(menu.submenus[0].items[0]).toEqual({ kind: "header", title: "Default · Max", detail: "Updated Just Now", label: "Default · Max · updated just now" });
  });

  it("keeps a lone weekly window, or a model's, as a row of its own", () => {
    const reading = quotaOf("claude", null, { windows: [window({ kind: "weekly", resets_at: null }), window({ kind: "weekly_model", label: "Fable" })] });
    const menu = menuOf([], source({ agentAvailability: available("claude"), accountQuotas: [reading] }));
    expect(menu.submenus[0].items.map((item) => item.kind)).toEqual(["header", "window", "window"]);
  });

  it("orders native quota details by account-wide priority while preserving model order and the reading", () => {
    const reading = quotaOf("claude", null, { windows: [
      window({ kind: "weekly_model", label: "Fable" }),
      window({ kind: "credit_period", window_minutes: null }),
      window({ kind: "weekly_model", label: "Sonnet" }),
      window({ kind: "weekly" }),
      window({ kind: "session" }),
    ] });
    const original = structuredClone(reading.windows);
    const menu = menuOf([], source({ agentAvailability: available("claude"), accountQuotas: [reading] }));
    expect(menu.submenus[0].items.flatMap((item) => item.kind === "window" ? [item.name] : item.kind === "meter" ? [item.session.name, item.weekly.name] : [])).toEqual([
      "Session", "Weekly · All Models", "Credits", `${isolate("Fable")} Weekly`, `${isolate("Sonnet")} Weekly`,
    ]);
    expect(reading.windows).toEqual(original);
  });

  it("groups the owned accounts after the default one, each set off by a separator", () => {
    const owned: Account[] = [accountOf("a1", "codex", "Work", "/w")];
    const menu = menuOf([], source({
      accounts: owned,
      agentAvailability: available("codex"),
      accountQuotas: [quotaOf("codex", null, { plan: null, windows: [window({})] }), quotaOf("codex", "a1", { plan: "pro_lite", windows: [window({ used_percent: 100 })] })],
    }));
    expect(labels(menu)).toEqual([
      "Default | Updated 1 minute ago",
      "5h | 82% Remaining · Resets in 1h 57m",
      "---",
      `${isolate("Work")} · Pro Lite · Limit Reached | Updated 1 minute ago`,
      "5h | 0% Remaining · Resets in 1h 57m",
    ]);
  });

  it.each(["session", "weekly", "credit_period"] as const)("marks an exhausted %s window used up even if the other windows have quota", (kind) => {
    const reading = quotaOf("claude", null, { windows: [window({ kind, used_percent: 100 }), window({ kind: "weekly_model", used_percent: 0 })] });
    const sourceState = source({ agentAvailability: available("claude"), accountQuotas: [reading] });
    const [header, ...rows] = buildQuotaSubmenus(t, sourceState)[0].items;
    expect(header).toMatchObject({ title: "Default · Max", status: { label: "Limit Reached" }, label: "Default · Max · Limit reached · updated 1 minute ago" });
    expect(rows.map((row) => row.kind)).toEqual(["window", "window"]);
    expect(rows.every((row) => "used_up" in row && row.used_up === true)).toBe(true);
    const later = buildQuotaSubmenus(t, { ...sourceState, now: NOW + 118 * MINUTE })[0].items;
    expect(later[0]).toMatchObject({ title: "Default · Max" });
    expect(later[0]).not.toHaveProperty("status");
    expect(later.some((row) => "used_up" in row)).toBe(false);
  });

  it("marks a used-up account's two-layer item used up, and no other account's", () => {
    const used = quotaOf("claude", null, { windows: [window({ used_percent: 100 }), window({ kind: "weekly", used_percent: 5, resets_at: null })] });
    const other = quotaOf("claude", "a1", {});
    const owned: Account[] = [accountOf("a1", "claude", "Work", "/w")];
    const items = menuOf([], source({ agentAvailability: available("claude"), accounts: owned, accountQuotas: [used, other] })).submenus[0].items;
    expect(items.filter((row) => row.kind === "meter").map((row) => "used_up" in row && row.used_up)).toEqual([true, false]);
  });

  it("does not mark an account used up for a model-specific limit", () => {
    const reading = quotaOf("claude", null, { windows: [window({ used_percent: 10 }), window({ kind: "weekly_model", used_percent: 100 })] });
    expect(menuOf([], source({ agentAvailability: available("claude"), accountQuotas: [reading] })).submenus[0].items[0]).toMatchObject({ title: "Default · Max" });
  });

  it("keeps a stale exhausted reading used up, matching session gating", () => {
    const reading = quotaOf("claude", null, { windows: [window({ used_percent: 100, resets_at: null })], unavailable: { code: "quota_timed_out", params: {}, message: "" } });
    expect(menuOf([], source({ agentAvailability: available("claude"), accountQuotas: [reading] })).submenus[0].items[0]).toMatchObject({ title: "Default · Max", status: { label: "Limit Reached" } });
  });

  it("localizes the exhausted account tag in Chinese", () => {
    const translate: Translate = ((key: string, ...args: unknown[]) => format("zh-CN", key as never, args[0] as never)) as Translate;
    const state = source({ language: "zh-CN", agentAvailability: available("claude"), accountQuotas: [quotaOf("claude", null, { windows: [window({ used_percent: 100 })] })] });
    expect(buildQuotaSubmenus(translate, state)[0].items[0]).toMatchObject({ title: "默认 · Max", status: { label: "已达上限" } });
  });

  it("says so in one line when an account's quota is unavailable or not read yet", () => {
    const unavailable = quotaOf("claude", null, { plan: null, windows: [], unavailable: { code: "quota_timed_out", params: {}, message: "" } });
    expect(labels(menuOf([], source({ agentAvailability: available("claude"), accountQuotas: [unavailable] })))).toEqual(["Default", "Usage Unavailable"]);
    expect(labels(menuOf([], source({ agentAvailability: available("claude") })))).toEqual(["Default", "Reading Usage…"]);
    // An entry with no windows and no failure to explain still gets the line, rather than a bare header.
    const empty = quotaOf("claude", null, { plan: null, windows: [] });
    expect(labels(menuOf([], source({ agentAvailability: available("claude"), accountQuotas: [empty] })))).toEqual(["Default", "Usage Unavailable"]);
  });

  it("says only that an account is not logged in, which is a state and not a failed reading", () => {
    for (const code of ["quota_not_signed_in", "quota_config_dir_missing"]) {
      const unauthenticated = quotaOf("claude", null, { plan: null, windows: [], unavailable: { code, params: {}, message: "" } });
      expect(labels(menuOf([], source({ agentAvailability: available("claude"), accountQuotas: [unauthenticated] })))).toEqual(["Default", "Not Logged In"]);
    }
  });

  it("keeps the last windows of an out-of-date reading under a line saying so", () => {
    const stale = quotaOf("claude", null, { fetched_at: NOW - 12 * MINUTE, windows: [window({})], unavailable: { code: "quota_timed_out", params: {}, message: "" } });
    const staleMenu = menuOf([], source({ agentAvailability: available("claude"), accountQuotas: [stale] }));
    expect(staleMenu.submenus[0].items[0]).not.toHaveProperty("status");
    const lines = labels(staleMenu);
    expect(lines.slice(0, 3)).toEqual(["Default · Max | Updated 12 minutes ago", "⚠︎ Out of Date: The Last Read Failed", "Session | 82% Remaining · Resets in 1h 57m"]);
  });

  it("counts the countdown from the moment given and says so once the reset has passed, the window drawn full", () => {
    const quota = quotaOf("claude", null, { windows: [window({ resets_at: NOW - MINUTE })] });
    const menu = menuOf([], source({ agentAvailability: available("claude"), accountQuotas: [quota] }));
    expect(labels(menu)[1]).toBe("Session | 100% Remaining · Resets Now");
    expect(menu.submenus[0].items[1]).toMatchObject({ fraction: 1, label: "Session 100% remaining · resets now" });
    const [opener] = buildQuotaSubmenus(t, source({ agentAvailability: available("claude"), accountQuotas: [quota] }), workspaces[0]);
    expect(opener!.quota_remaining).toBe(100);
    expect(opener!.quota_label).toContain("Session 100% remaining");
  });

  it("draws no bar or account name on the opener when the current workspace's account is turned off", () => {
    const home = accountOf("home", "claude", "Home", "/h");
    const work = accountOf("work", "claude", "Work", "/w");
    const accountQuotas = [quotaOf("claude", null), quotaOf("claude", "home"), quotaOf("claude", "work")];
    const onWork = workspaceOf("c", "Main", { accounts: { claude: "work" } });
    const [on] = buildQuotaSubmenus(t, source({ accounts: [home, work], agentAvailability: available("claude"), accountQuotas }), onWork);
    expect(on!.quota_label).toContain("Work");
    const [off] = buildQuotaSubmenus(t, source({ accounts: [home, { ...work, disabled: true }], agentAvailability: available("claude"), accountQuotas }), onWork);
    expect(off!.quota_remaining).toBeUndefined();
    expect(off!.quota_weekly_remaining).toBeUndefined();
    expect(off!.quota_label).toBeUndefined();
    // The agent's default account likewise.
    const [defaultOff] = buildQuotaSubmenus(t, source({ accounts: [home], disabledDefaultAccounts: ["claude"], agentAvailability: available("claude"), accountQuotas }), workspaces[0]);
    expect(defaultOff!.quota_label).toBeUndefined();
    expect(defaultOff!.items.length).toBeGreaterThan(0);
    // Unless the selected running session is on it: the submenu then lists it, so the opener heads it again.
    const [inUse] = buildQuotaSubmenus(t, source({ accounts: [home, { ...work, disabled: true }], agentAvailability: available("claude"), accountQuotas }), onWork, { agent: "claude", account: "work" });
    expect(inUse!.quota_label).toContain("Work");
  });

  it("lists a turned-off account in the submenu, marked Disabled, only while the selected session runs on it", () => {
    const work = accountOf("work", "claude", "Work", "/w", { disabled: true });
    const quota = source({ accounts: [work], disabledDefaultAccounts: ["claude"], agentAvailability: available("claude"), accountQuotas: [quotaOf("claude", null), quotaOf("claude", "work")] });
    const on = (status: SessionStatus) => ({ ...inProject("s", status), account_id: "work", config_dir: "/w" });
    const menu = (status: SessionStatus) => buildStatusItemMenu(t, {
      quota, workspaces, projects, sessions: [on(status)], selectedSessionId: "s", ranking: NO_RANKING, order: DEFAULT_SESSION_ORDER,
      workspaceMap: new Map(workspaces.map((c) => [c.id, c])), projectMap: new Map(projects.map((p) => [p.id, p])),
    });
    const headers = (status: SessionStatus) => menu(status).submenus.flatMap((submenu) => submenu.items.filter((item) => item.kind === "header").map((item) => (item as { title: string }).title.replace(/[\u2068\u2069]/g, "")));
    expect(headers("working")).toEqual(["Work · Max"]);
    expect(menu("working").submenus[0].items[0]).toMatchObject({ suffix: "Disabled", label: expect.stringContaining("Max · Disabled") });
    expect(headers("idle")).toEqual(["Work · Max"]);
    expect(menu("interrupted").submenus).toEqual([]);
    expect(menu("archived").submenus).toEqual([]);
  });

  it("draws the icon capsule for a turned-off account only while the selected session runs on it", () => {
    const work = accountOf("work", "claude", "Work", "/w", { disabled: true });
    const quota = source({ accounts: [work], agentAvailability: available("claude"), accountQuotas: [quotaOf("claude", null), quotaOf("claude", "work")] });
    const on = (status: SessionStatus) => ({ ...inProject("s", status), account_id: "work", config_dir: "/w" });
    const menu = (status: SessionStatus) => buildStatusItemMenu(t, {
      quota, workspaces, projects, sessions: [on(status)], selectedSessionId: "s", ranking: NO_RANKING, order: DEFAULT_SESSION_ORDER,
      workspaceMap: new Map(workspaces.map((c) => [c.id, c])), projectMap: new Map(projects.map((p) => [p.id, p])),
    });
    expect(menu("idle").quota_label).toContain("Work");
    expect(menu("working").quota_remaining).toBe(82);
    expect(menu("interrupted").quota_remaining).toBeUndefined();
    expect(menu("interrupted").quota_label).toBeUndefined();
    expect(menu("archived").quota_remaining).toBeUndefined();
  });
});
