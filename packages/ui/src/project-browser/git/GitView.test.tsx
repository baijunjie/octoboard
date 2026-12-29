// @vitest-environment jsdom
import { act, useState } from "react";
import { expect, it, onTestFinished, vi } from "vitest";

import { partSelector } from "../../primitives";
import { CodedError } from "../../errors/codedError";
import { errorAlerts } from "../../components/alerts/errorAlerts";
import type { ProjectSourceInfo } from "../../protocol";
import { press } from "../../components/alerts/detailsTestSupport";
import { FIRST_WRITE_DELAY_MS } from "../../components/announce/StatusAnnouncer";
import { framesAsTimers, settleFrames } from "../../components/dialog/dialogTestSupport";
import { change, changeViewFixture, committedChange, mountRows } from "../browserTestSupport";
import { changeItem, commitItems } from "./changes";
import { GitView, type ChangesViewProps } from "./GitView";
import { fakeTimers } from "../../test/clock";
import { daemonError } from "../../test/daemonError";
import { selectorButtonIn } from "../focusRow";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const source = (root: string, resolvedRoot: string): ProjectSourceInfo => ({
  project: "p",
  root,
  resolved_root: resolvedRoot,
  root_id: "r",
  git: {
    repository: "/r",
    common_dir: "/r/.git",
    worktree: "w",
    scope: "",
    worktrees: [],
  },
  git_error: null,
});

const LISTED_BRANCHES = {
  state: "loaded", branches: [{ name: "feature", commit: "c1" }], complete: true, sentAt: 0,
} satisfies ChangesViewProps["branches"];
const BRANCH_REFRESH_ERROR_LABEL = "Could not list this repository's branches";
const BRANCH_REFRESH_ERROR_DETAIL = "fatal: not a git repository (or any of the parent directories): .git";
const BRANCHES_WITH_REFRESH_ERROR = { ...LISTED_BRANCHES, error: daemonError("git_failed", { detail: BRANCH_REFRESH_ERROR_DETAIL }) };

/** The Changes view of a branch checked out in another worktree, rooted at `worktreeRoot`. */
function mountWorktreeNotice(
  worktreeRoot: string, project: ProjectSourceInfo,
  { own = false, complete = true, branches = LISTED_BRANCHES }: { own?: boolean; complete?: boolean; branches?: ChangesViewProps["branches"] } = {},
) {
  const writeText = vi.fn(async () => {});
  const props: ChangesViewProps = {
    branches,
    branch: "feature",
    onBranchChange: () => {},
    uncommitted: {
      state: "listed",
      list: { state: "loaded", head: "c1", items: [], complete, refreshing: false },
      worktree: { id: "w2", root: worktreeRoot, main: false, head: "c1", branch: "feature", scope_present: true },
      own,
    },
    committed: { state: "none" },
    items: [],
    selectedChange: undefined,
    onOpen: () => {},
    onRetry: () => {},
    listRef: () => {},
    selectorsRef: { current: null },
    changeView: changeViewFixture(),
    selectedSessionId: undefined,
  };
  let uncheck = () => {};
  let finish = () => {};
  function Host() {
    const [uncommitted, setUncommitted] = useState(props.uncommitted);
    uncheck = () => setUncommitted({ state: "notCheckedOut", branch: "feature" });
    finish = () => setUncommitted((current) => (current.state === "listed" ? { ...current, list: { state: "loaded", head: "c1", items: [], complete: true, refreshing: false } } : current));
    return <GitView source={{ state: "loaded", source: project, sentAt: 0 }} {...props} uncommitted={uncommitted} />;
  }
  const container = mountRows(<Host />, { clipboard: { writeText } });
  const button = container.querySelector<HTMLButtonElement>('button[aria-label="Copy worktree path"]');
  return { container, button, writeText, uncheck: () => uncheck(), finish: () => finish(), selector: props.selectorsRef };
}

async function copied(button: HTMLButtonElement | null): Promise<void> {
  button!.click();
  await act(async () => {});
}

it.each([
  ["a worktree inside the project's folder as the path relative to it", "/work/app/.worktrees/feature", source("/work/app", "/work/app"), ".worktrees/feature"],
  ["a worktree inside the folder the project resolves to as the path relative to it", "/real/app/.worktrees/feature", source("/link/app", "/real/app"), ".worktrees/feature"],
  ["the absolute path of a worktree outside the project's folder", "/work/app-2/feature", source("/work/app", "/work/app"), "/work/app-2/feature"],
])("copies %s", async (_name, worktreePath, project, expected) => {
  const { button, writeText } = mountWorktreeNotice(worktreePath, project);
  await copied(button);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(expected);
});

it("shows a separate Worktree label and keeps the complete name and copy path for a long worktree name", async () => {
  const name = "feature-with-a-worktree-name-too-long-for-the-narrow-project-pane";
  const path = `/work/app/.worktrees/${name}`;
  const { selector, button, writeText } = mountWorktreeNotice(path, source("/work/app", "/work/app"));
  const texts = [...selector.current!.querySelectorAll("*")].map((element) => element.textContent);
  expect(texts).toContain("Worktree");
  expect(texts).toContain(name);
  await copied(button);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(`.worktrees/${name}`);
});

it.each([
  ["with a current branch list", LISTED_BRANCHES],
  ["with a branch list refresh error", BRANCHES_WITH_REFRESH_ERROR],
])("returns keyboard focus to the branch selector when its worktree row disappears %s", (_state, branches) => {
  const { button, uncheck, selector } = mountWorktreeNotice("/work/app/.worktrees/feature", source("/work/app", "/work/app"), { branches });
  act(() => button!.focus());
  expect(document.activeElement).toBe(button);
  act(() => uncheck());
  expect(button!.isConnected).toBe(false);
  expect(document.activeElement).toBe(selector.current?.querySelector(partSelector.selectTrigger));
});

it("returns keyboard focus to the branch selector when the own working copy's cut-short mark goes with its line", () => {
  const { container, finish, selector } = mountWorktreeNotice("/work/app", source("/work/app", "/work/app"), { own: true, complete: false });
  const mark = container.querySelector<HTMLButtonElement>('button[aria-label="Not every uncommitted change is listed"]')!;
  act(() => mark.focus());
  expect(document.activeElement).toBe(mark);
  act(() => finish());
  expect(mark.isConnected).toBe(false);
  expect(document.activeElement).toBe(selector.current?.querySelector(partSelector.selectTrigger));
});

it("retains source Git stderr as structured diagnostics in the pane, which opens no error alert dialog", () => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  onTestFinished(() => report.mockRestore());
  const detail = "fatal: unable to read /tmp/مراجعة\n    indented reason";
  const { container } = mountWorktreeNotice("/r", { ...source("/r", "/r"), git: null, git_error: detail });
  expect(report).not.toHaveBeenCalled();
  // The diagnostics are on the panel's details surface, not in its lines.
  const details = container.querySelector(`${partSelector.emptyState} > ${partSelector.surface}`)!;
  expect(details.querySelector("pre")?.textContent).toBe(detail);
  expect(details.querySelector("pre")?.getAttribute("dir")).toBe("ltr");
  expect(container.querySelectorAll("pre")).toHaveLength(1);
  expect(container.querySelector("[role=alert]")).toBeNull();
});


it("words a repository with no Git to read it as Git missing, with the install remedy as text, the download link and Try again", () => {
  const raw = "`git` was not found on PATH in the snapshotted shell environment";
  const onRetry = vi.fn();
  const container = mountRows(
    <GitView
      source={{ state: "loaded", source: { ...source("/r", "/r"), git: null, git_error: raw, git_error_code: "binary_not_found" }, sentAt: 0 }}
      branches={{ state: "loading" }}
      branch={undefined}
      onBranchChange={() => {}}
      uncommitted={{ state: "none" }}
      committed={{ state: "none" }}
      items={[]}
      selectedChange={undefined}
      onOpen={() => {}}
      onRetry={onRetry}
      listRef={() => {}}
      selectorsRef={{ current: null }}
      changeView={changeViewFixture()}
      selectedSessionId={undefined}
    />,
  );
  const panel = container.querySelector(partSelector.emptyState)!;
  expect(panel.textContent).toContain("Git review unavailable");
  expect(panel.textContent).toContain("Git is not installed, or it is not on PATH.");
  expect(panel.textContent).toContain("Install Git in the environment where sessions run and make sure it is on PATH, then try again.");
  // The download page is linked before Try again, which is last.
  expect(panel.querySelector("a")!.getAttribute("href")).toBe("https://git-scm.com/downloads");
  expect([...panel.querySelectorAll("a, button")].map((control) => control.textContent)).toEqual([expect.stringContaining("Download Git"), "Try again"]);
  press([...panel.querySelectorAll("button")].find((button) => button.textContent === "Try again")!);
  expect(onRetry).toHaveBeenCalledTimes(1);
});

it("keeps a pending comparison rich in visible prose and isolated plain text in its announcement", async () => {
  fakeTimers();
  const branch = "feature/مراجعة-中文(2)";
  const base = "origin/أساس-中文(1)";
  const onBranchChange = vi.fn();
  const container = mountRows(
    <GitView
      source={{ state: "loaded", source: source("/r", "/r"), sentAt: 0 }}
      branches={{ state: "loaded", branches: [{ name: branch, commit: "c1" }], complete: true, sentAt: 0 }}
      branch={branch}
      onBranchChange={onBranchChange}
      uncommitted={{ state: "notCheckedOut", branch }}
      committed={{ state: "compare", branch, base, baseKind: "remote", comparison: { state: "loading" }, commits: undefined }}
      items={[changeItem(change("unstaged", "readme.md"))]}
      selectedChange={undefined}
      onOpen={() => {}}
      onRetry={() => {}}
      listRef={() => {}}
      selectorsRef={{ current: null }}
      changeView={changeViewFixture()}
      selectedSessionId={undefined}
    />,
  );
  const notice = [...container.querySelectorAll("p")].find((node) => node.textContent === `Comparing with ${base}…`)!;
  expect(notice).toBeDefined();
  const chip = notice.querySelector("[data-inline-reference]")!;
  expect(chip.textContent).toBe(base);
  expect(chip.getAttribute("dir")).toBe("ltr");
  expect(chip.querySelector("code")?.textContent).toBe(base);
  expect(chip.getAttribute("data-size")).toBe("xs");
  expect(chip.classList.contains("inline-reference--wrap")).toBe(true);
  const selector = container.querySelector('button[aria-haspopup="listbox"]')!;
  expect(selector.textContent).toContain(branch);
  expect(selector.textContent).not.toMatch(/[\u2066-\u2069]/u);
  expect(selector.querySelector("[data-inline-reference]")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(FIRST_WRITE_DELAY_MS));
  const announcement = container.querySelector('[role="status"].sr-only')!;
  expect(announcement.textContent).toBe(`Comparing with \u2068${base}\u2069…`);
  expect(announcement.children).toHaveLength(0);
  expect(onBranchChange).not.toHaveBeenCalled();
});

/** The Changes view with one part failed and the others listed. */
function mountPartFailure(props: Partial<ChangesViewProps>, onRetry = vi.fn()) {
  const container = mountRows(
    <GitView
      source={{ state: "loaded", source: source("/r", "/r"), sentAt: 0 }}
      branches={{ state: "loaded", branches: [{ name: "feature", commit: "c1" }], complete: true, sentAt: 0 }}
      branch="feature"
      onBranchChange={() => {}}
      uncommitted={{
        state: "listed",
        list: { state: "error", message: "Unable to read the index", unavailable: false, refreshing: false },
        worktree: { id: "w", root: "/r", main: true, head: "c1", branch: "feature", scope_present: true },
        own: true,
      }}
      committed={{ state: "none" }}
      items={[changeItem(change("staged", "readme.md"))]}
      selectedChange={undefined}
      onOpen={() => {}}
      onRetry={onRetry}
      listRef={() => {}}
      selectorsRef={{ current: null }}
      changeView={changeViewFixture()}
      selectedSessionId={undefined}
      {...props}
    />,
  );
  return { container, onRetry };
}

/** The uncommitted changes listed, and the comparison behind the Committed section failed: the failure that is a mark on a heading. */
const COMMITTED_FAILED: Partial<ChangesViewProps> = {
  uncommitted: {
    state: "listed",
    list: { state: "loaded", head: "c1", items: [], complete: true, refreshing: false },
    worktree: { id: "w", root: "/r", main: true, head: "c1", branch: "feature", scope_present: true },
    own: true,
  },
  committed: { state: "compare", branch: "feature", base: "main", baseKind: "remote", comparison: { state: "error", message: "Unable to read the base" }, commits: undefined },
};

const committedHeading = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>("[data-section-heading]")].find((heading) => heading.textContent?.startsWith("Committed"))!;

it("marks a part that could not be listed on the heading of its section, with no Alert and no standalone glyph", () => {
  const { container, onRetry } = mountPartFailure(COMMITTED_FAILED);
  expect(container.querySelector(partSelector.alert)).toBeNull();
  const heading = committedHeading(container);
  const mark = heading.parentElement!.querySelector<HTMLButtonElement>("button[aria-label]:not([data-section-heading])")!;
  expect(mark.getAttribute("aria-label")).toBe("Could not compare this branch");
  press(mark);
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("Unable to read the base");
  act(() => [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Try again")!.click());
  expect(onRetry).toHaveBeenCalledOnce();
});

/** The heading's band and the failure mark it carries, in a view with one part failed. */
function headingWithMark(onRetry = vi.fn()) {
  const { container } = mountPartFailure(COMMITTED_FAILED, onRetry);
  const band = committedHeading(container);
  const mark = band.parentElement!.querySelector<HTMLButtonElement>("[data-section-heading-control]")!;
  const key = (target: HTMLElement, name: string) => act(() => void target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })));
  // Focus put on a heading from outside the list is sent to the first row, as the list does for anything
  // that is no row; from a row the walk's Up reaches it, as it does for the keyboard.
  const focusBand = () => {
    const row = container.querySelector<HTMLElement>('[role="row"][aria-label]')!;
    act(() => row.focus());
    // The Committed heading has no rows, so the walk reaches it from the last row of the section above.
    key(row, "ArrowDown");
    expect(document.activeElement).toBe(band);
  };
  return { container, band, mark, key, focusBand, onRetry };
}

it("reaches the mark on a heading with Right from its band and goes back with Left, the mark being no tab stop", () => {
  const { band, mark, key, focusBand } = headingWithMark();
  expect(mark.tabIndex).toBe(-1);
  focusBand();
  key(band, "ArrowRight");
  expect(document.activeElement).toBe(mark);
  key(mark, "ArrowLeft");
  expect(document.activeElement).toBe(band);
  // Left from the band and Right from the mark have nowhere to go along the heading.
  key(band, "ArrowLeft");
  expect(document.activeElement).toBe(band);
  key(band, "ArrowRight");
  key(mark, "ArrowRight");
  expect(document.activeElement).toBe(mark);
});

it("does not take focus from a mouse press on the mark, which the list would answer by sending it to its first row", () => {
  const { band, mark, focusBand } = headingWithMark();
  focusBand();
  // The press down: a control without `focusOnPress={false}` takes focus here.
  act(() => void mark.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: "mouse" })));
  expect(document.activeElement).toBe(band);
});

it("gives focus back to the heading's band when the mark's popover closes with Escape or with Try again", async () => {
  framesAsTimers("pointer");
  const { band, mark, key, focusBand, onRetry } = headingWithMark();
  focusBand();
  key(band, "ArrowRight");
  act(() => void mark.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  press(mark);
  const dialog = document.querySelector('[role="dialog"]')!;
  act(() => void dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await settleFrames();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(band);
  press(mark);
  act(() => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) => button.textContent === "Try again")!.click());
  await settleFrames();
  expect(onRetry).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(band);
});

it("offers no Try again on a failure that is the state of the repository, where a retry gives the same answer", () => {
  const { container } = mountPartFailure({
    items: [changeItem(change("unstaged", "a.ts"))],
    uncommitted: { state: "notCheckedOut", branch: "feature" },
    committed: { state: "compare", branch: "feature", base: "main", baseKind: "remote", comparison: { state: "error", message: new CodedError("no common commit", "no_merge_base", { left: "main", right: "feature" }) }, commits: undefined },
  });
  const mark = container.querySelector<HTMLButtonElement>("[data-section-heading-control]")!;
  press(mark);
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog).not.toBeNull();
  expect([...dialog.querySelectorAll("button")].map((button) => button.textContent)).not.toContain("Try again");
});

it("puts both failed parts into one empty-state failure with one Try again and each part's words on its details surface, when nothing is listed", () => {
  const onRetry = vi.fn();
  const { container } = mountPartFailure({
    items: [],
    committed: { state: "compare", branch: "feature", base: "main", baseKind: "remote", comparison: { state: "error", message: "Unable to compare" }, commits: undefined },
  }, onRetry);
  const panel = container.querySelector(partSelector.emptyState)!;
  expect(panel.querySelector("h2")?.textContent).toBe("Could not list the changes");
  expect(container.querySelector("[data-section-heading-control]")).toBeNull();
  expect([...panel.querySelectorAll("button")].map((button) => button.textContent)).toEqual(["Try again"]);
  const details = panel.querySelector(`:scope > ${partSelector.surface}`)!;
  expect(details.textContent).toContain("The uncommitted changes could not be listed");
  expect(details.textContent).toContain("This branch's commits could not be compared");
  act(() => [...panel.querySelectorAll("button")].find((button) => button.textContent === "Try again")!.click());
  expect(onRetry).toHaveBeenCalledOnce();
});

it("keeps the heading of a section with no rows to carry the mark of its failure", () => {
  const { container } = mountPartFailure(COMMITTED_FAILED);
  expect(container.querySelector(partSelector.alert)).toBeNull();
  const headings = [...container.querySelectorAll("[data-section-heading]")].map((heading) => heading.textContent);
  expect(headings).toEqual(["Staged1", "Committed0"]);
  const controls = container.querySelectorAll("[data-section-heading-control]");
  expect(controls).toHaveLength(1);
  expect(committedHeading(container).parentElement!.contains(controls[0])).toBe(true);
});

it("shows an uncommitted listing failure with other changes as an Alert above the sections, with no mark and no alert role", () => {
  const { container, onRetry } = mountPartFailure({});
  const alert = [...container.querySelectorAll<HTMLElement>(partSelector.alert)].find((element) => element.textContent?.includes("Could not list the changes in this worktree"))!;
  expect(alert).toBeDefined();
  expect(alert.textContent).toContain("Unable to read the index");
  // Above the list, not inside it, and not announced by itself: the view's status region speaks it.
  expect(alert.closest('[role="treegrid"], [role="grid"], [role="tree"]')).toBeNull();
  expect(alert.getAttribute("role")).not.toBe("alert");
  expect(alert.querySelector('[role="alert"]')).toBeNull();
  const list = container.querySelector('[role="treegrid"], [role="grid"], [role="tree"]')!;
  expect(alert.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(container.querySelector('button[aria-label="Could not list the changes in this worktree"]')).toBeNull();
  expect(container.querySelector("[data-section-heading-control]")).toBeNull();
  expect([...container.querySelectorAll("[data-section-heading]")].map((heading) => heading.textContent)).toEqual(["Staged1"]);
  act(() => [...alert.querySelectorAll("button")].find((button) => button.textContent === "Try again")!.click());
  expect(onRetry).toHaveBeenCalledOnce();
});

it("speaks the title of an uncommitted listing failure once through the status region when it appears after paint", async () => {
  fakeTimers();
  const listed = COMMITTED_FAILED.uncommitted!;
  const failed: ChangesViewProps["uncommitted"] = { ...(listed as Extract<typeof listed, { state: "listed" }>), list: { state: "error", message: "Unable to read the index", unavailable: false, refreshing: false } };
  let fail = () => {};
  function Host() {
    const [uncommitted, setUncommitted] = useState(listed);
    fail = () => setUncommitted(failed);
    return (
      <GitView
        source={{ state: "loaded", source: source("/r", "/r"), sentAt: 0 }}
        branches={{ state: "loaded", branches: [{ name: "feature", commit: "c1" }], complete: true, sentAt: 0 }}
        branch="feature"
        onBranchChange={() => {}}
        uncommitted={uncommitted}
        committed={{ state: "none" }}
        items={[changeItem(change("staged", "readme.md"))]}
        selectedChange={undefined}
        onOpen={() => {}}
        onRetry={() => {}}
        listRef={() => {}}
        selectorsRef={{ current: null }}
        changeView={changeViewFixture()}
        selectedSessionId={undefined}
      />
    );
  }
  const container = mountRows(<Host />);
  const announcement = () => container.querySelector('[role="status"].sr-only')?.textContent ?? "";
  await act(() => vi.advanceTimersByTimeAsync(FIRST_WRITE_DELAY_MS));
  expect(announcement()).toBe("");
  act(() => fail());
  await act(() => vi.advanceTimersByTimeAsync(FIRST_WRITE_DELAY_MS));
  expect(announcement()).toBe("Could not list the changes in this worktree");
});

/** The text of the mark with `label` on a heading of the view, and whether the mark stands in the heading's own row. */
function openCutMark(container: HTMLElement, label: string): { text: string; heading: string } {
  const mark = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  expect(mark).not.toBeNull();
  const heading = mark.closest("[role=row]")!.querySelector("[data-section-heading]")!.textContent!;
  press(mark);
  const dialog = document.querySelector('[role="dialog"]')!;
  // The popover is named by the mark's label, which is not its first sentence.
  expect(dialog.getAttribute("aria-label")).toBe(label);
  const text = dialog.textContent ?? "";
  return { text, heading };
}

function expectWorktreeWarningBesideLabel(mark: HTMLButtonElement, worktreeName: string) {
  const line = mark.closest("p")!;
  const warning = [...line.children].find((child) => child.contains(mark));
  expect(warning?.previousElementSibling?.textContent).toBe("Worktree");
  expect(warning?.nextElementSibling?.textContent).toBe(worktreeName);
}

it("marks uncommitted changes cut short next to the Worktree label, naming the project's own working copy for it, with no Alert", () => {
  const { container } = mountPartFailure({
    uncommitted: {
      state: "listed",
      list: { state: "loaded", head: "c1", items: [], complete: false, refreshing: false },
      worktree: { id: "w", root: "/r", main: true, head: "c1", branch: "feature", scope_present: true },
      own: true,
    },
  });
  expect(container.querySelector(partSelector.alert)).toBeNull();
  const marks = container.querySelectorAll<HTMLButtonElement>('button[aria-label="Not every uncommitted change is listed"]');
  expect(marks).toHaveLength(1);
  expectWorktreeWarningBesideLabel(marks[0], "r");
  press(marks[0]);
  expect(document.querySelector('[role="dialog"]')!.textContent).toBe(
    "This worktree has more uncommitted changes than the list can show, often because generated files are not ignored."
      + "Add files that should not be tracked to .gitignore, or commit or discard some of the changes, then refresh.",
  );
});

it("marks the committed changes and the commits that were cut short on the Committed heading, in one popover", () => {
  const { container } = mountPartFailure({
    uncommitted: {
      state: "listed",
      list: { state: "loaded", head: "c1", items: [], complete: true, refreshing: false },
      worktree: { id: "w", root: "/r", main: true, head: "c1", branch: "feature", scope_present: true },
      own: true,
    },
    items: [changeItem(change("staged", "readme.md"))],
    committed: {
      state: "compare",
      branch: "feature",
      base: "main",
      baseKind: "local",
      comparison: { state: "loaded", left: { branch: "main", commit: "c1" }, right: { branch: "feature", commit: "c2" }, base: "c1000000000", items: [], complete: true, receivedAt: 0 },
      commits: { state: "loaded", base: "c1", tip: "c2", items: [], count: 100, complete: false, commitsComplete: false },
    },
  });
  const { text, heading } = openCutMark(container, "Committed changes are cut short");
  expect(heading).toContain("Committed");
  expect(text).toContain("Not every change is shown.");
  expect(text).toContain("Only the 100 newest commits are listed.");
  expect(container.querySelector("p.groove-t")).toBeNull();
});

it("shows the fork commit just once when the selected branch is still at the fork", () => {
  const fork = "a12a0940000";
  const { container } = mountPartFailure({
    uncommitted: { state: "notCheckedOut", branch: "feature" },
    items: [],
    committed: {
      state: "compare", branch: "feature", base: "main", baseKind: "local",
      comparison: { state: "loaded", left: { branch: "main", commit: "c1" }, right: { branch: "feature", commit: fork }, base: fork, items: [], complete: true, receivedAt: 0 },
      commits: undefined,
    },
  });
  const line = Array.from(container.querySelectorAll("p")).find((p) => p.textContent?.includes("a12a094"));
  expect(line?.textContent).toBe("At the fork point with main (a12a094)");
  expect(Array.from(line!.querySelectorAll("[data-inline-reference]"), (ref) => ref.textContent)).toEqual(["main", "a12a094"]);
});

/** A comparison of `feature` with `main` made at time 0, shown while the branch list is read again at time 1. */
function mountGoneComparison() {
  const both = [{ name: "main", commit: "c1" }, { name: "feature", commit: "c2" }];
  const list = (branches: typeof both, error?: CodedError): ChangesViewProps["branches"] => ({ state: "loaded", branches, complete: true, sentAt: 1, error });
  let read = (_branches: typeof both, _error?: CodedError) => {};
  const selectorsRef = { current: null as HTMLDivElement | null };
  function Host() {
    const [branches, setBranches] = useState(list(both));
    read = (next, error) => setBranches(list(next, error));
    return (
      <GitView
        source={{ state: "loaded", source: source("/r", "/r"), sentAt: 0 }}
        branches={branches}
        branch="feature"
        onBranchChange={() => {}}
        uncommitted={{ state: "notCheckedOut", branch: "feature" }}
        committed={{
          state: "compare",
          branch: "feature",
          base: "main",
          baseKind: "local",
          comparison: { state: "loaded", left: { branch: "main", commit: "c1" }, right: { branch: "feature", commit: "c2" }, base: "c1000000000", items: [], complete: true, receivedAt: 0 },
          commits: undefined,
        }}
        items={[changeItem(change("staged", "readme.md"))]}
        selectedChange={undefined}
        onOpen={() => {}}
        onRetry={() => {}}
        listRef={() => {}}
        selectorsRef={selectorsRef}
        changeView={changeViewFixture()}
        selectedSessionId={undefined}
      />
    );
  }
  const container = mountRows(<Host />);
  return { container, both, read: (next: typeof both, error?: CodedError) => act(() => read(next, error)), selectorsRef };
}

const GONE_MARK = 'button[aria-label$=" deleted"]';
const MAIN_GONE = "\u2068main\u2069 deleted";

it("marks a deleted base branch at its name in the Forked-from line, with no loose text, Alert or status line, and says it once when found gone", async () => {
  fakeTimers();
  const { container, both, read } = mountGoneComparison();
  expect(container.querySelector(GONE_MARK)).toBeNull();
  read([both[1]]);
  const mark = container.querySelector<HTMLButtonElement>(GONE_MARK)!;
  expect(mark).not.toBeNull();
  const line = mark.closest("p")!;
  expect(line.textContent).toContain("Forked from main");
  expect(mark.getAttribute("aria-label")).toBe(MAIN_GONE);
  // Right after the base's name, before the commit it forked at.
  const [baseName, baseCommit] = line.querySelectorAll("[data-inline-reference]");
  expect(baseName.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(baseCommit.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  expect(container.textContent).not.toContain("no longer exists");
  expect(container.querySelector(partSelector.alert)).toBeNull();
  expect(container.querySelectorAll('[role="status"]:not(.sr-only)')).toHaveLength(0);
  press(mark);
  expect(document.querySelector('[role="dialog"]')!.textContent).toBe("main no longer exists. The comparison still uses the commits it was made at.");
  await act(() => vi.advanceTimersByTimeAsync(FIRST_WRITE_DELAY_MS));
  expect(container.querySelector('[role="status"].sr-only')!.textContent).toBe(MAIN_GONE);
});

it("leaves a comparison whose branches are all listed unmarked, and gives focus on the mark to the branch selector when it goes", () => {
  const { container, both, read, selectorsRef } = mountGoneComparison();
  read([both[1]]);
  const mark = container.querySelector<HTMLButtonElement>(GONE_MARK)!;
  act(() => mark.focus());
  expect(document.activeElement).toBe(mark);
  read(both);
  expect(mark.isConnected).toBe(false);
  expect(container.querySelector(GONE_MARK)).toBeNull();
  expect(document.activeElement).toBe(selectorsRef.current!.querySelector("button"));
});

it("puts no mark beside the Branch select for a compared branch that is gone, the select's own badge saying so", () => {
  const { container, both, read, selectorsRef } = mountGoneComparison();
  read([both[0]]);
  expect(container.querySelector(GONE_MARK)).toBeNull();
  expect(selectorsRef.current!.querySelector("[data-status-mark]")).toBeNull();
  expect(selectorsRef.current!.textContent).toContain("No longer exists");
});

it("marks a worktree whose copy of the project's folder is a link next to the Worktree label, saying why and what to do, with no loose text", () => {
  const { container } = mountPartFailure({
    uncommitted: {
      state: "listed",
      list: { state: "loaded", head: "c1", items: [], complete: true, refreshing: false },
      worktree: { id: "w2", root: "/r-2", main: false, head: "c1", branch: "feature", scope_present: false, scope_cause: "link" },
      own: false,
    },
  });
  const marks = container.querySelectorAll<HTMLButtonElement>('button[aria-label="The project\'s folder is unavailable in this worktree"]');
  expect(marks).toHaveLength(1);
  expectWorktreeWarningBesideLabel(marks[0], "r-2");
  expect(container.textContent).not.toContain("symbolic link");
  press(marks[0]);
  expect(document.querySelector('[role="dialog"]')!.textContent).toBe(
    "The path to the project's folder in this worktree goes through a symbolic link, which is not followed here."
      + "Replace the link with a real folder, then refresh.",
  );
});

it("says changes cut short and an unreadable folder in one mark on the worktree's line, never two side by side", () => {
  const { container } = mountPartFailure({
    uncommitted: {
      state: "listed",
      list: { state: "loaded", head: "c1", items: [], complete: false, refreshing: false },
      worktree: { id: "w2", root: "/r-2", main: false, head: "c1", branch: "feature", scope_present: false, scope_cause: "permission_denied" },
      own: false,
    },
  });
  const line = container.querySelector<HTMLButtonElement>('p button[aria-label="Copy worktree path"]')!.closest("p")!;
  const marks = line.querySelectorAll<HTMLButtonElement>("button[aria-label]:not([aria-label='Copy worktree path'])");
  expect(marks).toHaveLength(1);
  expect(marks[0].getAttribute("aria-label")).toBe("Not every uncommitted change is listed, and the project's folder is unavailable in this worktree");
  press(marks[0]);
  expect(document.querySelectorAll('[role="dialog"] p')).toHaveLength(4);
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain("The app is not allowed to read the project's folder in this worktree.");
});

it.each(["together", "loading", "failed"] as const)("keeps the commit grouping control with no change rows while %s", (state) => {
  const onChange = vi.fn();
  const { container } = mountPartFailure({
    uncommitted: { state: "notCheckedOut", branch: "feature" },
    items: [],
    committed: {
      state: "compare", branch: "feature", base: "main", baseKind: "local",
      comparison: { state: "loaded", left: { branch: "main", commit: "c1" }, right: { branch: "feature", commit: "c2" }, base: "c1", items: [], complete: true, receivedAt: 0 },
      commits: state === "together" ? undefined : state === "loading" ? { state: "loading" } : { state: "error", message: "Unable to read commits" },
    },
    changeView: changeViewFixture({ byCommit: { value: state !== "together", onChange } }),
  });
  expect(committedHeading(container)?.textContent).toBe("Committed0");
  const toggle = container.querySelector<HTMLButtonElement>(`button[aria-label="${state === "together" ? "Group by commit" : "Show commits together"}"]`)!;
  expect(toggle).not.toBeNull();
  if (state !== "together") expect(container.querySelector<HTMLButtonElement>('button[aria-label="Expand all commits"]')?.disabled).toBe(true);
  const tree = container.querySelector<HTMLElement>("[role=treegrid]")!;
  act(() => tree.focus());
  const arrow = (key: string) => act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
  const heading = committedHeading(container);
  const mark = heading.closest("[role=row]")!.querySelector<HTMLButtonElement>("[data-status-mark]");
  expect(mark !== null).toBe(state === "failed");
  arrow("ArrowDown");
  expect(document.activeElement).toBe(heading);
  if (state === "failed") {
    arrow("ArrowRight");
    expect(document.activeElement).toBe(mark);
  }
  arrow("ArrowRight");
  expect(document.activeElement).toBe(toggle);
  arrow("ArrowLeft");
  expect(document.activeElement).toBe(mark ?? heading);
  if (state === "failed") {
    arrow("ArrowLeft");
    expect(document.activeElement).toBe(heading);
  }
  act(() => toggle.click());
  expect(onChange).toHaveBeenCalledExactlyOnceWith(state === "together");
});

it.each([
  { layout: "flat", count: 2, filter: "", expected: "Committed2 (2+)" },
  { layout: "tree", count: 2, filter: "", expected: "Committed2 (2+)" },
  { layout: "flat", count: 3, filter: "", expected: "Committed2 (2)" },
  { layout: "tree", count: 2, filter: ".ts", expected: "Committed2 (2)" },
] as const)("places the warning after $expected and before the commit controls in $layout with limit $count and filter '$filter'", ({ layout, count, filter, expected }) => {
  const items = commitItems([
    { commit: "3333333333", parent: "2222222222", subject: "Rework the parser", changes: [committedChange("src/parse.ts")] },
    { commit: "2222222222", parent: "1111111111", subject: "Add the lexer", changes: [committedChange("src/lex.ts")] },
  ]);
  const { container } = mountPartFailure({
    uncommitted: { state: "notCheckedOut", branch: "feature" },
    items,
    committed: {
      state: "compare", branch: "feature", base: "main", baseKind: "local",
      comparison: { state: "loaded", left: { branch: "main", commit: "c1" }, right: { branch: "feature", commit: "c2" }, base: "c1", items: [], complete: true, receivedAt: 0 },
      commits: { state: "loaded", base: "c1", tip: "c2", items, count, complete: true, commitsComplete: false },
    },
    changeView: changeViewFixture({ layout, filter, byCommit: { value: true, onChange: () => {} } }),
  });
  const heading = committedHeading(container);
  expect(heading.textContent).toBe(expected);
  const row = heading.closest("[role=row]")!;
  expect([...row.querySelectorAll("button")].map((button) => button.getAttribute("aria-label") ?? button.textContent)).toEqual([
    expected, "Committed changes are cut short", "Collapse all commits", "Show commits together",
  ]);
});

/** The Changes view with `branch` shown (or none) and the branch list as given, mounted with a clipboard to copy to. */
function mountBranchCopy(branch: string | undefined, branches: ChangesViewProps["branches"], clipboard: { writeText: (text: string) => Promise<void> }) {
  const selectorsRef = { current: null as HTMLDivElement | null };
  const container = mountRows(
    <GitView
      source={{ state: "loaded", source: source("/r", "/r"), sentAt: 0 }}
      branches={branches}
      branch={branch}
      onBranchChange={() => {}}
      uncommitted={{ state: "none" }}
      committed={{ state: "none" }}
      items={[]}
      selectedChange={undefined}
      onOpen={() => {}}
      onRetry={() => {}}
      listRef={() => {}}
      selectorsRef={selectorsRef}
      changeView={changeViewFixture()}
      selectedSessionId={undefined}
    />,
    { clipboard },
  );
  const copyButton = () => selectorsRef.current!.querySelector<HTMLButtonElement>('button[aria-label="Copy branch name"], button[aria-label="Copied"]');
  return { container, selectorsRef, copyButton };
}

const LISTED_FEATURE: ChangesViewProps["branches"] = { state: "loaded", branches: [{ name: "feat/sign-as-owner-auth", commit: "c1" }], complete: true, sentAt: 0 };

it("copies the shown branch's name from a button beside the branch selector, which says Copied afterwards", async () => {
  const writeText = vi.fn(async () => {});
  const { copyButton, selectorsRef } = mountBranchCopy("feat/sign-as-owner-auth", LISTED_FEATURE, { writeText });
  const button = copyButton()!;
  expect(button).not.toBeNull();
  expect(button.textContent).toBe("");
  // Beside the selector, after it, in the selector row.
  const selector = selectorsRef.current!.querySelector(partSelector.selectTrigger)!;
  expect(selector.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await copied(button);
  expect(writeText).toHaveBeenCalledExactlyOnceWith("feat/sign-as-owner-auth");
  expect(button.getAttribute("aria-label")).toBe("Copied");
});

it("copies the name of the branch the view shows, not of another one in the list", async () => {
  const writeText = vi.fn(async () => {});
  const branches: ChangesViewProps["branches"] = {
    state: "loaded",
    branches: [{ name: "main", commit: "c1" }, { name: "feature", commit: "c2" }],
    complete: true,
    sentAt: 0,
  };
  const { copyButton } = mountBranchCopy("feature", branches, { writeText });
  await copied(copyButton());
  expect(writeText).toHaveBeenCalledExactlyOnceWith("feature");
});

it("copies a branch name in its display form, the escaped percent of its wire name decoded", async () => {
  const writeText = vi.fn(async () => {});
  const branches: ChangesViewProps["branches"] = { state: "loaded", branches: [{ name: "fix%25rate", commit: "c1" }], complete: true, sentAt: 0 };
  const { copyButton } = mountBranchCopy("fix%25rate", branches, { writeText });
  await copied(copyButton());
  expect(writeText).toHaveBeenCalledExactlyOnceWith("fix%rate");
});

it("draws no copy button when no branch is shown", () => {
  const { container, selectorsRef } = mountBranchCopy(undefined, { state: "loading" }, { writeText: async () => {} });
  expect(container.querySelector('button[aria-label="Copy branch name"]')).toBeNull();
  expect(selectorsRef.current!.querySelector("button[aria-label^='Cop']")).toBeNull();
});

it("alerts with the branch-name title when the clipboard cannot be written to", async () => {
  const execCommand = vi.fn(() => false);
  const original = document.execCommand;
  Object.assign(document, { execCommand });
  onTestFinished(() => void Object.assign(document, { execCommand: original }));
  const { copyButton } = mountBranchCopy("feat/sign-as-owner-auth", LISTED_FEATURE, { writeText: async () => Promise.reject(new Error("denied")) });
  const button = copyButton()!;
  await copied(button);
  expect(errorAlerts.getSnapshot()[0]).toMatchObject({ title: "Could not copy the branch name" });
  expect(button.getAttribute("aria-label")).toBe("Copy branch name");
});

it("keeps the branch name copyable when the branch is gone from the list", async () => {
  const writeText = vi.fn(async () => {});
  const gone: ChangesViewProps["branches"] = { state: "loaded", branches: [{ name: "main", commit: "c1" }], complete: true, sentAt: 1 };
  const { copyButton, selectorsRef } = mountBranchCopy("feature", gone, { writeText });
  expect(selectorsRef.current!.textContent).toContain("No longer exists");
  await copied(copyButton());
  expect(writeText).toHaveBeenCalledExactlyOnceWith("feature");
});

it("shows the branch refresh error beside the Branch label, with its own details and retry", () => {
  const selectorsRef: ChangesViewProps["selectorsRef"] = { current: null };
  const { onRetry } = mountPartFailure({ branches: BRANCHES_WITH_REFRESH_ERROR, selectorsRef });
  const controls = selectorsRef.current!;
  const label = controls.querySelector(partSelector.fieldLabel)!;
  const mark = controls.querySelector(`button[aria-label="${BRANCH_REFRESH_ERROR_LABEL}"]`)!;
  const selector = controls.querySelector(partSelector.selectTrigger)!;
  const copy = controls.querySelector('button[aria-label="Copy branch name"]')!;

  expect(label.textContent).toBe("Branch");
  expect(selector.textContent).toContain("feature");
  expect(copy.parentElement?.contains(mark)).toBe(true);
  expect(label.parentElement?.contains(mark)).toBe(true);
  expect(label.contains(mark)).toBe(false);
  expect(label.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(mark.compareDocumentPosition(selector) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(selector.compareDocumentPosition(copy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(selector.contains(mark)).toBe(false);

  press(mark);
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.getAttribute("aria-label")).toBe(BRANCH_REFRESH_ERROR_LABEL);
  expect(dialog.textContent).toContain(BRANCH_REFRESH_ERROR_DETAIL);
  act(() => [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Try again")!.click());
  expect(onRetry).toHaveBeenCalledExactlyOnceWith(null);
});

it.each([
  ["the branch refresh error", BRANCHES_WITH_REFRESH_ERROR, BRANCH_REFRESH_ERROR_LABEL],
  ["no button", LISTED_BRANCHES, undefined],
] as const)("chooses %s as the focus fallback when no branch is available", (_target, branches, targetLabel) => {
  const { selectorsRef } = mountBranchCopy(undefined, { ...branches, branches: [] }, { writeText: async () => {} });
  const controls = selectorsRef.current!;
  const selector = controls.querySelector<HTMLButtonElement>(partSelector.selectTrigger)!;
  expect(selector.disabled).toBe(true);

  const target = targetLabel === undefined ? undefined : controls.querySelector(`button[aria-label="${targetLabel}"]`);
  if (targetLabel !== undefined) expect(target).not.toBeNull();
  expect(selectorButtonIn(controls)).toBe(target);
});

it("puts a pending branch list's loading state inside its selector", () => {
  const container = mountRows(
    <GitView
      source={{ state: "loaded", source: source("/r", "/r"), sentAt: 0 }}
      branches={{ state: "loading" }}
      branch={undefined}
      onBranchChange={() => {}}
      uncommitted={{ state: "none" }}
      committed={{ state: "none" }}
      items={[]}
      selectedChange={undefined}
      onOpen={() => {}}
      onRetry={() => {}}
      listRef={() => {}}
      selectorsRef={{ current: null }}
      changeView={changeViewFixture()}
      selectedSessionId={undefined}
    />,
  );
  const trigger = container.querySelector<HTMLButtonElement>(partSelector.selectTrigger)!;
  expect(trigger.textContent).toBe("Loading…");
  expect(trigger.disabled).toBe(true);
  expect(trigger.querySelector(partSelector.spinner)).not.toBeNull();
});
