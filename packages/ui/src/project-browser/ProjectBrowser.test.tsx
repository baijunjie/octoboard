// @vitest-environment jsdom
import { format, messageText } from "../i18n/catalog";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { partSelector } from "../primitives";
import { MIN_SPIN_MS } from "../components/controls/useMinimumSpin";
import { FIRST_WRITE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { press as pressMark } from "../components/alerts/detailsTestSupport";
import { isolate } from "../i18n/isolate";
import { CodedError } from "../errors/codedError";
import { PanelFrameProvider } from "../components/panel/PanelHeader";
import { focusRegion } from "../components/focus/regionFocus";
import { PlatformProvider } from "../platform/react";
import type { ChangeEntry, Event, GitStatus, Project, ClientRequestBody } from "../protocol";
import { DaemonProvider } from "../store";
import { testDaemon } from "../test/testDaemon";
import { AUTO_REFRESH_MS } from "./autoRefresh";
import { useProjectBrowserState } from "./browserState";
import { ProjectBrowser } from "./ProjectBrowser";
import { SEARCH_DEBOUNCE_MS } from "./files/useFileSearch";
import { BROWSER_HOST } from "../test/hosts";
import { fakeTimers } from "../test/clock";
import { focusAtRemoval } from "../test/focusAtRemoval";
import { sizedElements } from "./browserTestSupport";
import { ROW_HEIGHT } from "./treeRow";

// These checks exercise the browser's reads and navigation; the viewer's rendering has its own suite.
vi.mock("../viewer/FileViewer", () => ({ FileViewer: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Pending = { body: ClientRequestBody; resolve: (event: Event) => void; reject: (err: Error) => void };
const pending: Pending[] = [];
const roots: Root[] = [];

beforeEach(() => {
  fakeTimers();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});

afterEach(async () => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  await act(async () => pending.splice(0).forEach((request) => request.reject(new Error("test over"))));
  vi.unstubAllGlobals();
});

const daemon = testDaemon({
  state: { connectionState: "open", snapshotEpoch: 1 },
  request: (body) => new Promise((resolve, reject) => pending.push({ body, resolve, reject })),
});

/** Answers the request of `type` still out with `event`. */
async function answer(type: ClientRequestBody["type"], event: Event): Promise<void> {
  const index = pending.findIndex((request) => request.body.type === type);
  expect(index, `a ${type} request out among ${pending.map((p) => p.body.type).join(", ")}`).not.toBe(-1);
  const [request] = pending.splice(index, 1);
  await act(async () => request.resolve(event));
}

const dir = (project: string): Event => ({ type: "project_dir", id: null, project, worktree: null, path: "", root_id: "r", entries: [], complete: true });
const source = (project: string): Event => ({
  type: "project_source",
  id: null,
  source: {
    project,
    root: "/r",
    resolved_root: "/r",
    root_id: "r",
    git_error: null,
    git: {
      repository: "repo",
      common_dir: "/r/.git",
      worktree: "w",
      scope: "",
      worktrees: [{ id: "w", root: "/r", main: true, head: "c1", branch: "main", scope_present: true }],
    },
  },
});
const branches = (project: string): Event => ({ type: "project_branches", id: null, project, branches: [], complete: true });
const changes = (project: string): Event => ({ type: "project_changes", id: null, project, worktree: null, head: null, changes: [], complete: true });

/** Mounts the browser of project `id` in `mode` and returns its Refresh button's icon. */
async function mount(id: string, mode: "files" | "git"): Promise<() => Element> {
  const Open = () => {
    const browser = useProjectBrowserState(id);
    useEffect(() => browser.setMode(mode), []);
    return <ProjectBrowser project={{ id, name: id } as Project} active selectedSessionId={undefined} onViewFile={() => {}} />;
  };
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  roots.push(root);
  await act(async () =>
    root.render(
      <DaemonProvider value={daemon}>
        <PlatformProvider value={{ kind: "browser", host: BROWSER_HOST }}>
          {/* The stack's frame, so the header has Close panel, as every panel on screen does. */}
          <PanelFrameProvider value={{ canMaximize: false, maximized: false, onToggleMaximized: () => {}, onClose: () => {} }}>
            <section data-region="panel-files"><Open /></section>
          </PanelFrameProvider>
        </PlatformProvider>
      </DaemonProvider>,
    ),
  );
  return () => document.querySelector(".lucide-refresh-cw")!;
}
/** The smallest element holding both: the row two controls share. */
function rowOf(a: Element, b: Element): Element {
  let row = a;
  while (!row.contains(b)) row = row.parentElement!;
  return row;
}
const selectedTab = () => document.querySelector('[role="tab"][aria-selected="true"]');
const press = (icon: Element) => act(async () => void icon.closest("button")!.click());
const spinning = (icon: Element) => icon.classList.contains("motion-safe:animate-spin-slow");
const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

it("keeps each selected tab linked to its mounted panel across repeated switches", async () => {
  await mount("panel-identity", "files");
  await answer("list_project_dir", dir("panel-identity"));
  const tab = (key: string) => document.querySelector<HTMLElement>(`[role="tab"][data-key="${key}"]`)!;
  const linkedPanel = (key: string) => {
    const selected = tab(key);
    expect(selected.getAttribute("aria-selected")).toBe("true");
    expect(document.querySelectorAll('[role="tab"][aria-selected="true"]')).toHaveLength(1);
    const panel = document.getElementById(selected.getAttribute("aria-controls")!);
    expect(panel?.isConnected).toBe(true);
    expect(panel?.getAttribute("role")).toBe("tabpanel");
    expect(panel?.getAttribute("aria-labelledby")).toBe(selected.id);
    expect(panel?.closest('[hidden], [inert], [aria-hidden="true"]')).toBeNull();
    expect(document.querySelectorAll('[role="tabpanel"]')).toHaveLength(1);
    return panel;
  };
  linkedPanel("files");
  await act(async () => tab("files").focus());
  for (const [key, arrow] of [["changes", "ArrowRight"], ["files", "ArrowLeft"], ["changes", "ArrowRight"]]) {
    const previous = document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!;
    await act(async () => previous.dispatchEvent(new KeyboardEvent("keydown", { key: arrow, bubbles: true })));
    expect(document.activeElement).toBe(tab(key));
    linkedPanel(key);
  }
});

it("spins the Files refresh icon while the listings it asked for are out, and for a moment at least", async () => {
  const icon = await mount("files-p", "files");
  await answer("list_project_dir", dir("files-p"));
  expect(spinning(icon())).toBe(false);

  await press(icon());
  expect(spinning(icon())).toBe(true);

  // Answered at once, it keeps spinning until the minimum has passed, then stops.
  await answer("list_project_dir", dir("files-p"));
  expect(spinning(icon())).toBe(true);
  await wait(MIN_SPIN_MS);
  expect(spinning(icon())).toBe(false);

  // Slower than the minimum, it spins until the listing is answered.
  await press(icon());
  await wait(MIN_SPIN_MS);
  expect(spinning(icon())).toBe(true);
  await answer("list_project_dir", dir("files-p"));
  expect(spinning(icon())).toBe(false);
});

it("does not spin the icon for the periodic refresh", async () => {
  const icon = await mount("files-bg", "files");
  await answer("list_project_dir", dir("files-bg"));
  await wait(AUTO_REFRESH_MS);
  expect(pending.some((request) => request.body.type === "list_project_dir")).toBe(true);
  expect(spinning(icon())).toBe(false);
  await answer("list_project_dir", dir("files-bg"));
  expect(spinning(icon())).toBe(false);
});

it("spins the Git refresh icon until the worktrees and the changes it asked for are answered", async () => {
  const icon = await mount("git-p", "git");
  await answer("get_project_source", source("git-p"));
  await answer("list_project_branches", branches("git-p"));
  await answer("list_project_changes", changes("git-p"));
  expect(spinning(icon())).toBe(false);

  await press(icon());
  expect(spinning(icon())).toBe(true);
  await wait(MIN_SPIN_MS);
  await answer("get_project_source", source("git-p"));
  await answer("list_project_branches", branches("git-p"));
  expect(spinning(icon())).toBe(true);
  await answer("list_project_changes", changes("git-p"));
  expect(spinning(icon())).toBe(false);
});

it("stops the Files icon after the minimum when the listing it asked for fails", async () => {
  const icon = await mount("files-fail", "files");
  await answer("list_project_dir", dir("files-fail"));

  await press(icon());
  const index = pending.findIndex((request) => request.body.type === "list_project_dir");
  const [request] = pending.splice(index, 1);
  await act(async () => request.reject(new Error("no answer")));
  expect(spinning(icon())).toBe(true);
  await wait(MIN_SPIN_MS);
  expect(spinning(icon())).toBe(false);
});

it("stops the Git icon after the minimum when the source request it asked for is rejected", async () => {
  const icon = await mount("git-fail", "git");
  await answer("get_project_source", source("git-fail"));
  await answer("list_project_branches", branches("git-fail"));
  await answer("list_project_changes", changes("git-fail"));

  await press(icon());
  const index = pending.findIndex((request) => request.body.type === "get_project_source");
  const [request] = pending.splice(index, 1);
  await act(async () => request.reject(new Error("rejected")));
  await answer("list_project_branches", branches("git-fail"));
  await answer("list_project_changes", changes("git-fail"));
  expect(spinning(icon())).toBe(true);
  await wait(MIN_SPIN_MS);
  expect(spinning(icon())).toBe(false);
});

it("keeps spinning after two quick presses until the last refresh settles", async () => {
  const icon = await mount("files-twice", "files");
  await answer("list_project_dir", dir("files-twice"));

  await press(icon());
  await wait(MIN_SPIN_MS / 2);
  await press(icon());
  await answer("list_project_dir", dir("files-twice"));
  await wait(MIN_SPIN_MS);
  // The first press is done, the second one is still out.
  expect(spinning(icon())).toBe(true);
  await answer("list_project_dir", dir("files-twice"));
  expect(spinning(icon())).toBe(false);
});

it("keeps the Changes tab's filter field open or closed apart from the Files tab's", async () => {
  await mount("git-filter", "git");
  await answer("get_project_source", source("git-filter"));
  await answer("list_project_changes", changes("git-filter"));
  const fields = () => document.querySelectorAll("input[aria-label='File name contains']");
  const toggle = (label: string) => document.querySelector<HTMLElement>(`button[aria-label='${label}']`)!;
  expect(fields()).toHaveLength(0);

  await act(async () => toggle("Filter by file name").click());
  expect(fields()).toHaveLength(1);
  expect(toggle("Hide the filter").getAttribute("aria-expanded")).toBe("true");

  await act(async () => document.querySelector<HTMLElement>('[role="tab"][data-key="files"]')!.click());
  expect(fields()).toHaveLength(0);
  await act(async () => document.querySelector<HTMLElement>('[role="tab"][data-key="changes"]')!.click());
  expect(fields()).toHaveLength(1);
  await act(async () => toggle("Hide the filter").click());
  expect(fields()).toHaveLength(0);
});

it("keeps grouping by commit out of the pane header", async () => {
  await mount("git-by-commit", "git");
  await answer("get_project_source", source("git-by-commit"));
  expect(document.querySelector("button[aria-label='Group by commit']")).toBeNull();
});

// A live region inserted already holding its text is not announced (WebKit, VoiceOver), so each
// status region is on the page empty and says its text a moment later, then follows the loading.
// The spinner is a `role=status` of HeroUI's, hidden from assistive technology here.
// The branch copy button keeps an empty region of its own right after it, for its "Copied"; it is not a loading
// announcement, so it is left out.
const statuses = () => [...document.querySelectorAll("[role=status]:not([aria-hidden])")].filter((region) => !region.previousElementSibling?.matches('button[aria-label="Copy branch name"], button[aria-label="Copied"]'));

it("says the files are loading from a status region that outlives the loading", async () => {
  await mount("files-live", "files");
  const [region] = statuses();
  expect(statuses()).toHaveLength(1);
  expect(region?.textContent).toBe("");
  await wait(FIRST_WRITE_DELAY_MS);
  expect(region?.textContent).toBe(format("en", "browser.loading"));

  await answer("list_project_dir", dir("files-live"));
  expect(region?.isConnected).toBe(true);
  expect(region?.textContent).toBe("");
});

it("says the changes are loading once, from one status region, across the source and the list", async () => {
  await mount("git-live", "git");
  const [region] = statuses();
  expect(statuses()).toHaveLength(1);
  expect(region?.textContent).toBe("");
  await wait(FIRST_WRITE_DELAY_MS);
  expect(region?.textContent).toBe(messageText("en", "git.loading"));

  // The source arrives and the change list starts loading: the same words, in the same region.
  await answer("get_project_source", source("git-live"));
  expect(statuses()).toEqual([region]);
  expect(region?.textContent).toBe(messageText("en", "git.loading"));

  await answer("list_project_changes", changes("git-live"));
  expect(statuses()).toEqual([region]);
  expect(region?.textContent).toBe("");
});


it("asks for the Git mode's source as a person's request on Refresh, and not on the refresh a branch change brings", async () => {
  const project = "git-refresh-person";
  const icon = await mount(project, "git");
  const asked = () => pending.filter((request) => request.body.type === "get_project_source").map((request) => "asked_by_person" in request.body && request.body.asked_by_person === true);
  expect(asked()).toEqual([false]);
  await answer("get_project_source", source(project));
  await answer("list_project_changes", changes(project));
  await answer("list_project_branches", branches(project));
  await press(icon());
  expect(asked()).toEqual([true]);
});

it.each(["files", "git"] as const)("refreshes the visible %s pane when a switched branch is published", async (mode) => {
  const project = `switch-${mode}`;
  const publish = async (branch: string) => act(async () => {
    daemon.store.setState((state) => ({ gitStatuses: new Map(state.gitStatuses).set(project, {
      project, branch, detached: false, repository: true, ahead: 0, behind: 0, activity: "idle", error: null,
    } as GitStatus) }));
  });
  await publish("main");
  await mount(project, mode);
  if (mode === "files") await answer("list_project_dir", dir(project));
  else {
    await answer("get_project_source", source(project));
    await answer("list_project_changes", changes(project));
    await answer("list_project_branches", branches(project));
  }
  if (pending.some((request) => request.body.type === "list_project_dir")) await answer("list_project_dir", dir(project));
  expect(pending).toHaveLength(0);
  await publish("feature");
  const types = pending.map((request) => request.body.type);
  expect(types).toContain(mode === "files" ? "list_project_dir" : "get_project_source");
  expect(types).not.toContain("pull_project_branch");
  expect(types).not.toContain("refresh_git_status");
});

it("opens the Files filter, narrows rows, and clears it when hidden", async () => {
  await mount("files-filter", "files");
  await answer("list_project_dir", {
    ...dir("files-filter"),
    entries: ["alpha.md", "beta.ts"].map((name) => ({ name, kind: "file", size: 1, version: "v1", target: null })),
  } as Event);
  const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  await act(async () => button("Filter by file name").click());
  const input = document.querySelector<HTMLInputElement>('input[aria-label="File name contains"]')!;
  expect(document.activeElement).toBe(input);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "ALPHA");
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await wait(SEARCH_DEBOUNCE_MS);
  expect(pending.find((request) => request.body.type === "search_project_files")?.body).toMatchObject({ query: "ALPHA", project: "files-filter" });
  await answer("search_project_files", { type: "project_file_matches", id: null, project: "files-filter", query: "ALPHA", paths: ["alpha.md", "nested/alpha.md"], complete: true });
  expect(document.querySelector('[data-key="path:nested/alpha.md"]')).not.toBeNull();
  // Results are in their folders, as the tree is without a filter.
  expect(document.querySelector('[data-key="path:beta.ts"]')).toBeNull();
  expect([...document.querySelectorAll('[role="row"][data-key]')].map((row) => row.getAttribute("data-key"))).toEqual(["path:nested", "path:nested/alpha.md", "path:alpha.md"]);
  await act(async () => button("Hide the filter").click());
  expect(document.querySelector('input[aria-label="File name contains"]')).toBeNull();
  expect(document.querySelector('[data-key="path:beta.ts"]')).not.toBeNull();
  expect(document.activeElement).toBe(button("Filter by file name"));
});

it("debounces whole-project searches and ignores an older query's reply", async () => {
  await mount("search-races", "files");
  await answer("list_project_dir", dir("search-races"));
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Filter by file name"]')!.click());
  const input = document.querySelector<HTMLInputElement>('input[aria-label="File name contains"]')!;
  const type = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await type("old");
  await wait(SEARCH_DEBOUNCE_MS - 1);
  expect(pending.some((request) => request.body.type === "search_project_files")).toBe(false);
  await wait(1);
  await type("new");
  await answer("search_project_files", { type: "project_file_matches", id: null, project: "search-races", query: "old", paths: ["old.ts"], complete: true });
  expect(document.querySelector('[data-key="path:old.ts"]')).toBeNull();
  await wait(SEARCH_DEBOUNCE_MS);
  await answer("search_project_files", { type: "project_file_matches", id: null, project: "search-races", query: "new", paths: [], complete: false });
  expect(document.body.textContent).toContain("No matching files");
  // The incomplete search is a warning mark inside the field, not a loose line in the pane.
  const mark = document.body.querySelector<HTMLElement>("button[aria-label='The search is incomplete']")!;
  expect(mark).not.toBeNull();
  expect(mark.closest("[role=row], ul, [role=tree]")).toBeNull();
  expect(document.body.textContent).not.toContain("not every match may be listed");
  pressMark(mark);
  expect(document.body.querySelector("[role=dialog][aria-label='The search is incomplete']")?.textContent).toContain(format("en", "browser.filter.partial.details"));
});

it("marks a cut-short project folder with a warning mark right after the pane's title, not a line under the tree", async () => {
  await mount("cut-root", "files");
  await answer("list_project_dir", { ...dir("cut-root"), entries: [{ name: "src", kind: "directory", size: null, version: null, target: null }], complete: false } as Event);
  const title = document.querySelector("h2")!;
  const mark = document.body.querySelector<HTMLElement>("button[aria-label='Not every entry of this folder is shown.']")!;
  expect(mark).not.toBeNull();
  expect(title.textContent).toBe("cut-root");
  expect(title.parentElement!.contains(mark)).toBe(true);
  expect(rowOf(title, document.querySelector('button[aria-label="Close panel"]')!).contains(mark)).toBe(true);
  expect(document.body.textContent).not.toContain("Not every entry");
});

it.each(["the mark", "its popover"])("hands focus to the selected tab, not Close panel, when the root's cut-short mark goes with a complete listing while %s holds it", async (holder) => {
  const id = `cut-root-focus-${holder.replaceAll(" ", "-")}`;
  const icon = await mount(id, "files");
  await answer("list_project_dir", { ...dir(id), entries: [folder("src")], complete: false } as Event);
  const mark = document.body.querySelector<HTMLElement>("button[aria-label='Not every entry of this folder is shown.']")!;
  act(() => mark.focus());
  expect(document.activeElement).toBe(mark);
  if (holder === "its popover") {
    pressMark(mark);
    const popover = document.body.querySelector<HTMLElement>("[role=dialog]")!;
    expect(popover.textContent).toContain(messageText("en", "browser.partial"));
    await act(async () => popover.focus());
    expect(popover.contains(document.activeElement)).toBe(true);
  }
  await press(icon());
  await answer("list_project_dir", { ...dir(id), entries: [folder("src")] } as Event);
  expect(document.body.querySelector("button[aria-label='Not every entry of this folder is shown.']")).toBeNull();
  await act(async () => {});
  expect(selectedTab()?.textContent).toBe("Files");
  expect(document.activeElement).toBe(selectedTab());
});

it("lands F6 on the selected tab in either mode, not on Close panel ahead of it", async () => {
  await mount("f6-landing", "files");
  await answer("list_project_dir", dir("f6-landing"));
  const f6 = () => {
    (document.activeElement as HTMLElement | null)?.blur();
    act(() => void focusRegion("panel-files", () => {}));
  };
  for (const [key, name] of [["files", "Files"], ["changes", "Changes"]]) {
    await act(async () => document.querySelector<HTMLElement>(`[role="tab"][data-key="${key}"]`)!.click());
    f6();
    expect(selectedTab()?.textContent).toBe(name);
    expect(document.activeElement).toBe(selectedTab());
  }
});

it("lists every ancestor of an unopened search match so its viewer can notice file changes", async () => {
  await mount("search-viewer", "files");
  await answer("list_project_dir", { ...dir("search-viewer"), entries: [{ name: "src", kind: "directory", size: null, version: null, target: null }] } as Event);
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Filter by file name"]')!.click());
  const input = document.querySelector<HTMLInputElement>('input[aria-label="File name contains"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "target");
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await wait(SEARCH_DEBOUNCE_MS);
  await answer("search_project_files", { type: "project_file_matches", id: null, project: "search-viewer", query: "target", paths: ["src/nested/target.txt"], complete: true });
  await act(async () => document.querySelector<HTMLElement>('[data-key="path:src/nested/target.txt"]')!.click());
  expect(pending.some((request) => request.body.type === "read_project_file")).toBe(true);
  expect(pending.filter((request) => request.body.type === "list_project_dir").map((request) => (request.body as { path: string }).path)).toEqual(["src", "src/nested"]);
  await answer("list_project_dir", { ...dir("search-viewer"), path: "src", entries: [{ name: "nested", kind: "directory", size: null, version: null, target: null }] } as Event);
  await answer("list_project_dir", { ...dir("search-viewer"), path: "src/nested", entries: [{ name: "target.txt", kind: "file", size: 5, version: "v1", target: null }] } as Event);
  await answer("read_project_file", { type: "project_file", id: null, project: "search-viewer", worktree: null, path: "src/nested/target.txt", source: { kind: "live", root_id: "r", version: "v1" }, file: { size: 5, kind: "text", text: "hello", data: null, media_type: null } });
  await wait(AUTO_REFRESH_MS);
  expect(pending.filter((request) => request.body.type === "list_project_dir").map((request) => (request.body as { path: string }).path)).toEqual(["", "src", "src/nested"]);
  await answer("list_project_dir", { ...dir("search-viewer"), entries: [{ name: "src", kind: "directory", size: null, version: null, target: null }] } as Event);
  await answer("list_project_dir", { ...dir("search-viewer"), path: "src", entries: [{ name: "nested", kind: "directory", size: null, version: null, target: null }] } as Event);
  await answer("list_project_dir", { ...dir("search-viewer"), path: "src/nested", entries: [{ name: "target.txt", kind: "file", size: 5, version: "v2", target: null }] } as Event);
  expect(pending.some((request) => request.body.type === "read_project_file")).toBe(true);
});

it("remembers independent keywords and open states for both tabs, and the Changes tab's layout", async () => {
  await mount("independent-filter", "files");
  await answer("list_project_dir", dir("independent-filter"));
  const toggle = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  const field = () => document.querySelector<HTMLInputElement>('input[aria-label="File name contains"]')!;
  const tab = (key: string) => act(async () => {
    const element = document.querySelector<HTMLElement>(`[role="tab"][data-key="${key}"]`)!;
    element.focus();
    element.click();
  });
  const type = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), value);
    field().dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await act(async () => toggle("Filter by file name").click());
  await type("server");
  // The Files tree is always by folder: there is no layout to choose.
  expect(toggle(messageText("en", "git.layout.flat"))).toBeNull();
  expect(toggle(messageText("en", "git.layout.tree"))).toBeNull();
  await tab("changes");
  await answer("get_project_source", source("independent-filter"));
  await answer("list_project_changes", changes("independent-filter"));
  expect(field()).toBeNull();
  await act(async () => toggle("Filter by file name").click());
  await type("alpha");
  await act(async () => toggle("Group by folder").click());
  await tab("files");
  expect(field().value).toBe("server");
  expect(document.activeElement).toBe(document.querySelector('[role="tab"][data-key="files"]'));
  expect(toggle(messageText("en", "git.layout.tree"))).toBeNull();
  await tab("changes");
  expect(field().value).toBe("alpha");
  expect(toggle(messageText("en", "git.layout.flat")).getAttribute("aria-pressed")).toBe("true");
  await act(async () => toggle("Hide the filter").click());
  await tab("files");
  expect(field().value).toBe("server");
});

it("keeps Files result folders collapsed through tab switches", async () => {
  await mount("files-folds", "files");
  await answer("list_project_dir", dir("files-folds"));
  const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  await act(async () => button("Filter by file name").click());
  const input = document.querySelector<HTMLInputElement>('input[aria-label="File name contains"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "target");
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await wait(SEARCH_DEBOUNCE_MS);
  await answer("search_project_files", { type: "project_file_matches", id: null, project: "files-folds", query: "target", paths: ["src/nested/target.txt"], complete: true });
  await act(async () => document.querySelector<HTMLElement>('[data-key="path:src"]')!.click());
  expect(document.querySelector('[data-key="path:src/nested/target.txt"]')).toBeNull();
  await act(async () => document.querySelector<HTMLElement>('[role="tab"][data-key="changes"]')!.click());
  await act(async () => document.querySelector<HTMLElement>('[role="tab"][data-key="files"]')!.click());
  expect(document.querySelector('[data-key="path:src/nested/target.txt"]')).toBeNull();
});

it.each([
  ["files", ["Filter by file name", "Find in files", "Collapse all folders"]],
  ["git", ["Filter by file name", "Group by folder"]],
] as const)("puts Refresh before Close panel in the %s mode's title row, with the tabs and then the other icon buttons in a row below", async (mode, icons) => {
  const id = `two-rows-${mode}`;
  await mount(id, mode);
  if (mode === "files") await answer("list_project_dir", dir(id));
  else {
    await answer("get_project_source", source(id));
    await answer("list_project_changes", changes(id));
  }
  // The strip's own scroll buttons are part of the tabs.
  const controls = (row: Element) => [...row.querySelectorAll('button, [role="tab"]')].filter((control) => !control.getAttribute("aria-label")?.startsWith("Scroll tabs"));
  const name = (control: Element) => control.getAttribute("aria-label") ?? control.textContent;
  const title = document.querySelector("h2")!;
  const tabs = document.querySelector('[role="tablist"]')!;
  const titleRow = rowOf(title, labelled("Close panel"));
  const toolRow = rowOf(tabs, labelled("Filter by file name"));
  expect(title.textContent).toBe(id);
  expect(controls(titleRow).map(name)).toEqual(["Refresh", "Close panel"]);
  expect(toolRow.contains(title)).toBe(false);
  expect(toolRow.contains(labelled("Close panel"))).toBe(false);
  expect(titleRow.compareDocumentPosition(toolRow)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(controls(toolRow).map(name)).toEqual(["Files", "Changes", ...icons]);
  // Past the tabs come icon buttons alone.
  expect(controls(toolRow).slice(2).map((button) => button.textContent)).toEqual(icons.map(() => ""));
});

it("scrolls the tab strip to the tab of the mode that is selected", async () => {
  await mount("tab-reveal", "files");
  await answer("list_project_dir", dir("tab-reveal"));
  const tab = (key: string) => document.querySelector<HTMLElement>(`[role="tab"][data-key="${key}"]`)!;
  const strip = document.querySelector<HTMLElement>(partSelector.tabScroller)!;
  // jsdom lays nothing out: a strip too narrow for both tabs, Files off its start and Changes off its end.
  Object.defineProperty(strip, "scrollLeft", { configurable: true, writable: true, value: 0 });
  strip.getBoundingClientRect = () => new DOMRect(100, 0, 100, 30);
  tab("files").getBoundingClientRect = () => new DOMRect(70, 0, 60, 30);
  tab("changes").getBoundingClientRect = () => new DOMRect(170, 0, 80, 30);

  await act(async () => tab("changes").click());
  expect(strip.scrollLeft).toBe(50);
  await act(async () => tab("files").click());
  expect(strip.scrollLeft).toBe(20);
});

it("announces a files failure that appears after the panel painted, but not one already there when the tab is switched back to", async () => {
  await mount("files-fail-announce", "files");
  const index = pending.findIndex((request) => request.body.type === "list_project_dir");
  const [request] = pending.splice(index, 1);
  await act(async () => request.reject(new CodedError("no access", "unexpected_error", {})));
  expect(document.querySelector(partSelector.emptyState)).not.toBeNull();
  expect(document.querySelector("[role=alert]")?.textContent).toContain(messageText("en", "error.unexpected.summary"));
  expect(document.querySelector("[role=alert]")?.textContent).not.toContain("no access");

  const tab = (key: string) => document.querySelector<HTMLElement>(`[role="tab"][data-key="${key}"]`)!;
  await act(async () => tab("changes").click());
  await act(async () => tab("files").click());
  expect(document.querySelector(partSelector.emptyState)?.textContent).toContain(messageText("en", "error.unexpected.summary"));
  expect(document.querySelector("[role=alert]")).toBeNull();
});

const labelled = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const typeKeyword = (value: string) => act(async () => {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="File name contains"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
});
const rowKeys = () => [...document.querySelectorAll('[role="row"][data-key]')].map((row) => row.getAttribute("data-key"));
const folder = (name: string) => ({ name, kind: "directory", size: null, version: null, target: null });

it("folds every expanded folder from the tab row, and is disabled while none is open", async () => {
  await mount("collapse-all", "files");
  await answer("list_project_dir", { ...dir("collapse-all"), entries: [folder("src"), folder("docs")] } as Event);
  expect(labelled(messageText("en", "browser.collapseAll")).disabled).toBe(true);
  await act(async () => document.querySelector<HTMLElement>('[data-key="path:src"]')!.click());
  await answer("list_project_dir", { ...dir("collapse-all"), path: "src", entries: [folder("nested")] } as Event);
  await act(async () => document.querySelector<HTMLElement>('[data-key="path:src/nested"]')!.click());
  await answer("list_project_dir", { ...dir("collapse-all"), path: "src/nested", entries: [{ name: "a.ts", kind: "file", size: 1, version: "v", target: null }] } as Event);
  expect(rowKeys()).toEqual(["path:docs", "path:src", "path:src/nested", "path:src/nested/a.ts"]);
  expect(labelled(messageText("en", "browser.collapseAll")).disabled).toBe(false);
  // Focus on a row that goes with the folding moves to the top-level folder it was under.
  await act(async () => document.querySelector<HTMLElement>('[data-key="path:src/nested/a.ts"]')!.focus());
  await act(async () => labelled("Collapse all folders").click());
  await act(async () => void vi.runOnlyPendingTimers());
  expect(rowKeys()).toEqual(["path:docs", "path:src"]);
  expect(document.activeElement).toBe(document.querySelector('[data-key="path:src"]'));
  expect(labelled(messageText("en", "browser.collapseAll")).disabled).toBe(true);
});

it("keeps the Collapse all button disabled when only folders hidden under a folded one stay expanded", async () => {
  await mount("collapse-hidden", "files");
  await answer("list_project_dir", { ...dir("collapse-hidden"), entries: [folder("src")] } as Event);
  await act(async () => document.querySelector<HTMLElement>('[data-key="path:src"]')!.click());
  await answer("list_project_dir", { ...dir("collapse-hidden"), path: "src", entries: [folder("nested")] } as Event);
  await act(async () => document.querySelector<HTMLElement>('[data-key="path:src/nested"]')!.click());
  await answer("list_project_dir", { ...dir("collapse-hidden"), path: "src/nested", entries: [{ name: "a.ts", kind: "file", size: 1, version: "v", target: null }] } as Event);
  expect(labelled(messageText("en", "browser.collapseAll")).disabled).toBe(false);
  // Folding the parent leaves `src/nested` expanded in the state, but nothing on screen is open.
  await act(async () => document.querySelector<HTMLElement>('[data-key="path:src"]')!.click());
  expect(rowKeys()).toEqual(["path:src"]);
  expect(labelled(messageText("en", "browser.collapseAll")).disabled).toBe(true);
});

it("hands focus to Refresh when Collapse all disables itself under a keyboard press", async () => {
  await mount("collapse-focus", "files");
  await answer("list_project_dir", { ...dir("collapse-focus"), entries: [folder("src")] } as Event);
  await act(async () => document.querySelector<HTMLElement>('[data-key="path:src"]')!.click());
  await answer("list_project_dir", { ...dir("collapse-focus"), path: "src", entries: [{ name: "a.ts", kind: "file", size: 1, version: "v", target: null }] } as Event);
  const button = labelled("Collapse all folders");
  await act(async () => button.focus());
  // WebKit blurs a control as it is disabled, before the render's effect: the `focusout` arrives
  // with the button already disabled and focus on `<body>`. jsdom never blurs a disabled element,
  // so both are reported by hand, the `focusout` as the attribute lands.
  const active = vi.spyOn(document, "activeElement", "get").mockReturnValue(document.body);
  const blur = new MutationObserver(() => button.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null })));
  blur.observe(button, { attributeFilter: ["disabled"] });
  try {
    await act(async () => button.click());
  } finally {
    blur.disconnect();
    active.mockRestore();
  }
  expect(button.disabled).toBe(true);
  expect(document.activeElement).toBe(labelled("Refresh"));
});

it("folds every folder of the filter's results, and keeps the button out of the Changes tab", async () => {
  await mount("collapse-results", "files");
  await answer("list_project_dir", dir("collapse-results"));
  await act(async () => labelled("Filter by file name").click());
  await typeKeyword("target");
  await wait(SEARCH_DEBOUNCE_MS);
  await answer("search_project_files", { type: "project_file_matches", id: null, project: "collapse-results", query: "target", paths: ["src/nested/target.txt", "docs/target.md"], complete: true });
  expect(rowKeys()).toEqual(["path:docs", "path:docs/target.md", "path:src", "path:src/nested", "path:src/nested/target.txt"]);
  await act(async () => labelled("Collapse all folders").click());
  expect(rowKeys()).toEqual(["path:docs", "path:src"]);
  expect(labelled(messageText("en", "browser.collapseAll")).disabled).toBe(true);
  await act(async () => document.querySelector<HTMLElement>('[data-key="path:src"]')!.click());
  expect(labelled(messageText("en", "browser.collapseAll")).disabled).toBe(false);
  await act(async () => document.querySelector<HTMLElement>('[role="tab"][data-key="changes"]')!.click());
  expect(labelled(messageText("en", "browser.collapseAll"))).toBeNull();
});

it("keeps Collapse all disabled over the filter's results when only a folder under a folded one is expanded", async () => {
  await mount("collapse-results-hidden", "files");
  await answer("list_project_dir", dir("collapse-results-hidden"));
  await act(async () => labelled("Filter by file name").click());
  await typeKeyword("target");
  await wait(SEARCH_DEBOUNCE_MS);
  await answer("search_project_files", { type: "project_file_matches", id: null, project: "collapse-results-hidden", query: "target", paths: ["src/nested/target.txt"], complete: true });
  expect(labelled(messageText("en", "browser.collapseAll")).disabled).toBe(false);
  await act(async () => document.querySelector<HTMLElement>('[data-key="path:src"]')!.click());
  expect(rowKeys()).toEqual(["path:src"]);
  expect(labelled(messageText("en", "browser.collapseAll")).disabled).toBe(true);
});

it("puts a fold button for the changes' folders left of the layout toggle in the tree layout only, and folds or unfolds them all", async () => {
  await mount("fold-changes", "files");
  await answer("list_project_dir", dir("fold-changes"));
  // The Files tab has its own Collapse all button and no Expand all.
  expect(labelled(messageText("en", "browser.collapseAll"))).not.toBeNull();
  expect(labelled(messageText("en", "browser.expandAll"))).toBeNull();
  await act(async () => document.querySelector<HTMLElement>('[role="tab"][data-key="changes"]')!.click());
  await answer("get_project_source", source("fold-changes"));
  const entry = (path: string): ChangeEntry => ({
    group: "unstaged",
    old: { state: "present", path, kind: "file", source: { kind: "index", worktree: "w", blob: "b" } },
    new: { state: "present", path, kind: "file", source: { kind: "live", root_id: "r", version: "1" } },
  });
  await answer("list_project_changes", { ...changes("fold-changes"), changes: [entry("src/a.ts"), entry("src/nested/b.ts")] } as Event);
  // The flat list has no folders to fold.
  expect(labelled(messageText("en", "browser.collapseAll"))).toBeNull();
  expect(labelled(messageText("en", "browser.expandAll"))).toBeNull();
  await act(async () => labelled("Group by folder").click());
  const headerLabels = () => [...document.querySelectorAll<HTMLButtonElement>("button[aria-label]")].map((button) => button.getAttribute("aria-label"));
  const order = (fold: string) => {
    const labels = headerLabels();
    return [labels.indexOf("Hide the filter") === -1 ? labels.indexOf("Filter by file name") : labels.indexOf("Hide the filter"), labels.indexOf(fold), labels.indexOf("Show as flat list")];
  };
  expect(labelled(messageText("en", "browser.collapseAll")).disabled).toBe(false);
  expect(labelled(messageText("en", "browser.collapseAll")).querySelector(".lucide-chevrons-down-up")).not.toBeNull();
  const positions = order("Collapse all folders");
  expect(positions.every((position) => position !== -1)).toBe(true);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));

  await act(async () => labelled("Collapse all folders").click());
  expect(labelled(messageText("en", "browser.collapseAll"))).toBeNull();
  expect(labelled(messageText("en", "browser.expandAll")).disabled).toBe(false);
  expect(labelled(messageText("en", "browser.expandAll")).querySelector(".lucide-chevrons-up-down")).not.toBeNull();
  const unfolded = order("Expand all folders");
  expect(unfolded.every((position) => position !== -1)).toBe(true);
  expect(unfolded).toEqual([...unfolded].sort((a, b) => a - b));

  await act(async () => labelled("Expand all folders").click());
  expect(labelled(messageText("en", "browser.collapseAll"))).not.toBeNull();
  expect(labelled(messageText("en", "browser.expandAll"))).toBeNull();

  // Back to the flat list, the button goes.
  await act(async () => labelled("Show as flat list").click());
  expect(labelled(messageText("en", "browser.collapseAll"))).toBeNull();
  expect(labelled(messageText("en", "browser.expandAll"))).toBeNull();
});

const changeEntry = (path: string): ChangeEntry => ({
  group: "unstaged",
  old: { state: "present", path, kind: "file", source: { kind: "index", worktree: "w", blob: "b" } },
  new: { state: "present", path, kind: "file", source: { kind: "live", root_id: "r", version: "1" } },
});

/** Mounts the Changes tab of project `id` in the tree layout, listing `paths`. */
async function mountChangeTree(id: string, paths: string[]): Promise<void> {
  await mount(id, "files");
  await answer("list_project_dir", dir(id));
  await act(async () => document.querySelector<HTMLElement>('[role="tab"][data-key="changes"]')!.click());
  await answer("get_project_source", source(id));
  await answer("list_project_changes", { ...changes(id), changes: paths.map(changeEntry) } as Event);
  await act(async () => labelled("Group by folder").click());
}
const changeRow = (needle: string) => [...document.querySelectorAll<HTMLElement>('[role="row"][data-key]')].find((row) => row.getAttribute("data-key")!.includes(needle))!;

it("hands focus to the outermost folder when the tab row's button folds a focused row away, and leaves focus that stays or sits outside the list alone", async () => {
  await mountChangeTree("fold-focus", ["src/a.ts", "src/nested/deep/b.ts", "z.ts"]);
  const src = "dir:unstaged:src";
  const fold = async () => {
    await act(async () => labelled("Collapse all folders").click());
    await act(async () => void vi.runOnlyPendingTimers());
  };
  const unfold = async () => {
    await act(async () => labelled("Expand all folders").click());
    await act(async () => void vi.runOnlyPendingTimers());
  };

  // A change deep inside goes with the folding: focus moves to the top-level folder it was under.
  await act(async () => changeRow("src/nested/deep/b.ts").focus());
  await fold();
  expect(document.activeElement).toBe(document.querySelector(`[data-key="${src}"]`));
  // Unfolding never moves focus.
  await unfold();
  expect(document.activeElement).toBe(document.querySelector(`[data-key="${src}"]`));

  // A nested folder row moves focus the same way.
  await act(async () => document.querySelector<HTMLElement>('[data-key="dir:unstaged:src/nested/deep"]')!.focus());
  await fold();
  expect(document.activeElement).toBe(document.querySelector(`[data-key="${src}"]`));
  await unfold();

  // A top-level folder row stays where it is.
  await act(async () => document.querySelector<HTMLElement>(`[data-key="${src}"]`)!.focus());
  await fold();
  expect(document.activeElement).toBe(document.querySelector(`[data-key="${src}"]`));
  await unfold();

  // A change at the root stays on screen, and focus with it.
  await act(async () => changeRow("z.ts").focus());
  await fold();
  expect(document.activeElement).toBe(changeRow("z.ts"));
  await unfold();

  // Focus outside the list, on the tab row's button itself, is not taken.
  const button = labelled("Collapse all folders");
  await act(async () => button.focus());
  await fold();
  expect(document.activeElement).toBe(labelled(messageText("en", "browser.expandAll")));
  expect(document.activeElement?.closest('[role="row"]')).toBeNull();
});

it("has focus on the outermost folder before the tab row's fold removes the focused row, so the git view's handoff never sees focus fall", async () => {
  await mountChangeTree("fold-focus-early", ["src/a.ts", "src/nested/deep/b.ts", "z.ts"]);
  const src = document.querySelector<HTMLElement>('[data-key="dir:unstaged:src"]')!;
  const focused = changeRow("src/nested/deep/b.ts");
  await act(async () => focused.focus());
  const focusWhenRemoved = focusAtRemoval(focused);
  // No timer or frame runs between the press and the checks: focus is already on the folder that stays, and
  // the removal of the row (which fires no blur here, as in WebKit) found it there.
  await act(async () => labelled("Collapse all folders").click());
  expect(focusWhenRemoved()).toBe(src);
  expect(document.activeElement).toBe(src);
  await act(async () => void vi.runOnlyPendingTimers());
  expect(document.activeElement).toBe(src);
});

it("brings an outermost folder the list has not rendered into view and focuses it before the tab row's fold, so the git view's handoff never takes focus", async () => {
  // Forty changes in a folder inside another, in a list a hundred pixels tall: scrolled to the end, the folder's row is far above
  // what the virtualizer renders.
  sizedElements({ width: 300, height: 100 });
  const paths = ["src/a.ts", ...Array.from({ length: 40 }, (_, i) => `src/deep/f${String(i).padStart(2, "0")}.ts`)];
  await mountChangeTree("fold-focus-far", paths);
  const list = changeRow("src/deep/f00.ts").closest<HTMLElement>("[role=treegrid]")!;
  const src = '[data-key="dir:unstaged:src"]';
  // jsdom lays nothing out, so the scroll goes past the end and the virtualizer keeps it to its content.
  await act(async () => {
    list.scrollTop = 100 * ROW_HEIGHT;
    list.dispatchEvent(new Event("scroll"));
  });
  await act(async () => changeRow("src/deep/f39.ts").focus());
  expect(document.querySelector(src)).toBeNull();
  // No timer or frame runs between the press and the check.
  await act(async () => labelled("Collapse all folders").click());
  expect(document.activeElement).toBe(document.querySelector(src));
  await act(async () => void vi.runOnlyPendingTimers());
  await act(async () => void vi.runOnlyPendingTimers());
  expect(document.activeElement).toBe(document.querySelector(src));
  // Folded, the folder's row is the list's second line, below the heading: scrolled back up into view.
  expect(list.scrollTop).toBeLessThanOrEqual(ROW_HEIGHT);
});

it("leaves ignored files out of the search until the toggle beside the field includes them", async () => {
  await mount("include-ignored", "files");
  await answer("list_project_dir", dir("include-ignored"));
  expect(labelled(messageText("en", "browser.filter.includeIgnored"))).toBeNull();
  await act(async () => labelled("Filter by file name").click());
  const toggle = () => labelled("Include ignored files") ?? labelled("Exclude ignored files");
  expect(toggle().getAttribute("aria-label")).toBe(messageText("en", "browser.filter.includeIgnored"));
  expect(toggle().getAttribute("aria-pressed")).toBe("false");
  await typeKeyword("app");
  await wait(SEARCH_DEBOUNCE_MS);
  expect(pending.find((request) => request.body.type === "search_project_files")?.body).not.toHaveProperty("include_ignored");
  await answer("search_project_files", { type: "project_file_matches", id: null, project: "include-ignored", query: "app", paths: ["src/app.ts"], complete: true });
  // The toggle repeats the search at once, with no debounce to wait out.
  await act(async () => toggle().click());
  await wait(0);
  expect(toggle().getAttribute("aria-label")).toBe(messageText("en", "browser.filter.excludeIgnored"));
  expect(toggle().getAttribute("aria-pressed")).toBe("true");
  expect(pending.find((request) => request.body.type === "search_project_files")?.body).toMatchObject({ query: "app", include_ignored: true });
  await answer("search_project_files", { type: "project_file_matches", id: null, project: "include-ignored", query: "app", paths: ["dist/app.js", "src/app.ts"], ignored: ["dist/app.js"], complete: true });
  const row = (path: string) => document.querySelector<HTMLElement>(`[data-key="path:${path}"]`)!;
  expect(row("dist/app.js").getAttribute("aria-label")).toBe(`${isolate("app.js")}, ignored`);
  expect(row("dist").getAttribute("aria-label")).toBe(`${isolate("dist")}, ignored`);
  expect(row("src/app.ts").getAttribute("aria-label")).toBe("app.ts");
  // The veil that dims a row is keyed off `data-ignored`, on the folder whose every result is ignored too and not on a row with any other.
  expect(row("dist/app.js").hasAttribute("data-ignored")).toBe(true);
  expect(row("dist").hasAttribute("data-ignored")).toBe(true);
  expect(row("src/app.ts").hasAttribute("data-ignored")).toBe(false);
  expect(row("src").hasAttribute("data-ignored")).toBe(false);
  // Closing the field drops the choice with the keyword.
  await act(async () => labelled("Hide the filter").click());
  await act(async () => labelled("Filter by file name").click());
  expect(toggle().getAttribute("aria-pressed")).toBe("false");
});
