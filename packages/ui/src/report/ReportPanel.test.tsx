// @vitest-environment jsdom
import { messageText } from "../i18n/catalog";
import "../input/focusGuard";
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { setInteractionModality } from "react-aria";
import { getInteractionModality } from "react-aria/private/interactions/useFocusVisible";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { partSelector } from "../primitives";
import { windowAttention } from "../components/announce/windowTestSupport";
import { AFTER_FOCUS_MOVE_DELAY_MS, FIRST_WRITE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { markdownContent, pageOf } from "../fixtures/builders";
import { press } from "../components/alerts/detailsTestSupport";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { PanelFrameProvider } from "../components/panel/PanelHeader";
import { focusLanding, focusLandingWithoutText } from "../components/focus/regionFocus";
import { QuoteTargetContext, type QuoteTarget } from "../components/host/quoteTarget";
import type { ClipboardCapability } from "../platform";
import { chooseItem, menuEntries, recordSelections, rightClick } from "../viewer/viewerTestSupport";
import { PlatformProvider } from "../platform/react";
import type { Event, Page, PageContent } from "../protocol";
import { applyDaemonEvent, createStateStore, DaemonProvider, type Daemon } from "../store";
import { click, type, withoutIsolates } from "../test/dom";
import { testDaemon } from "../test/testDaemon";
import { ReportPanel } from "./ReportPanel";
import { ReportShownContext } from "./reportShown";
import { BROWSER_HOST, IS_MAC } from "../test/hosts";
import { fakeTimers } from "../test/clock";

vi.mock("../preferences/theme", () => ({ useOctoboardTheme: () => ({ resolved: "light" }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  const modality = getInteractionModality();
  onTestFinished(() => act(() => Reflect.apply(setInteractionModality, undefined, [modality])));
});

/** A page stored with a form: a text field to hold focus in, and a submit button, which is not drawn. */
const formContent = (label: string): PageContent => ({
  body: [
    { type: "markdown", text: label },
    { type: "text", name: "note", label: "Note" },
    { type: "submit" },
  ],
});

/** Mounts the report panel of `sessionId` over `daemon`, in the providers and strict mode the app renders it in, in a
 * section of its own that is removed when the test finishes. `close` unmounts it sooner, as closing the panel or
 * switching to another session does. `shown` is whether the panel is on screen (`ReportShownContext`), which `show`
 * changes while it stays mounted, as hiding or revealing its pane does. */
function mountPanel(daemon: Daemon, sessionId: string, shown = false, menu?: { clipboard: ClipboardCapability; target: QuoteTarget }) {
  const container = document.body.appendChild(document.createElement("section"));
  container.dataset.region = "panel-report";
  const root = createRoot(container);
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    act(() => root.unmount());
    container.remove();
  };
  onTestFinished(close);
  const render = (onScreen: boolean) => act(() => root.render(
    <StrictMode>
      <PlatformProvider value={{ kind: "browser", host: BROWSER_HOST, clipboard: menu?.clipboard }}>
        <DaemonProvider value={daemon}>
          <ReportShownContext.Provider value={onScreen}>
            <PanelFrameProvider value={{ canMaximize: false, maximized: false, onToggleMaximized: () => {}, onClose: () => {} }}>
              <QuoteTargetContext.Provider value={menu?.target}>
                <ReportPanel key={sessionId} sessionId={sessionId} />
              </QuoteTargetContext.Provider>
            </PanelFrameProvider>
          </ReportShownContext.Provider>
        </DaemonProvider>
      </PlatformProvider>
    </StrictMode>,
  ));
  render(shown);
  return { container, close, show: render };
}

function reportMenu() {
  const pages = ["Earlier", "Latest"].map((title, i) => pageOf(title, "session", { title, body: [{ type: "stat", label: "Users", value: "Four" }] }, i));
  const store = createStateStore({ pages: new Map([["session", pages]]) });
  const request = vi.fn();
  const writeText = vi.fn(async () => {});
  const quote = vi.fn();
  const revealInput = vi.fn();
  const { container } = mountPanel(testDaemon({ store, request }), "session", true, {
    clipboard: { writeText, readText: async () => "" },
    target: { blocked: () => undefined, quote, revealInput, project: () => undefined, contextBlocked: () => false, addContext: () => {} },
  });
  return { title: container.querySelector("h3")!, writeText, quote, revealInput, request };
}

it("offers only Select all without a report selection and confines it to the current page", async () => {
  const { title } = reportMenu();
  document.getSelection()!.removeAllRanges();
  const selections = recordSelections();
  expect((await rightClick(title)).defaultPrevented).toBe(true);
  expect(menuEntries()).toEqual(["Select all"]);
  await chooseItem("Select all");
  expect(selections).toEqual(["LatestUsersFour"]);
});

it("copies only the current page with the keyboard after Select all", () => {
  const { title } = reportMenu();
  const select = new KeyboardEvent("keydown", { key: "a", metaKey: IS_MAC, ctrlKey: !IS_MAC, bubbles: true, cancelable: true });
  act(() => void title.dispatchEvent(select));
  expect(select.defaultPrevented).toBe(true);
  const setData = vi.fn();
  const copy = Object.assign(new window.Event("copy", { bubbles: true, cancelable: true }), { clipboardData: { setData } });
  act(() => void title.dispatchEvent(copy));
  expect(copy.defaultPrevented).toBe(true);
  expect(setData).toHaveBeenCalledExactlyOnceWith("text/plain", "LatestUsersFour");
});

it.each(["Copy", "Quote"])("offers %s for selected report text without sending it", async (action) => {
  const { title, writeText, quote, revealInput, request } = reportMenu();
  document.getSelection()!.selectAllChildren(title);
  await rightClick(title);
  expect(menuEntries()).toEqual(["Copy", "Quote", "Select all"]);
  await chooseItem(action);
  if (action === "Copy") {
    expect(writeText).toHaveBeenCalledExactlyOnceWith("Latest");
    expect(quote).not.toHaveBeenCalled();
    expect(revealInput).not.toHaveBeenCalled();
  } else {
    expect(quote).toHaveBeenCalledExactlyOnceWith("Latest");
    expect(revealInput).toHaveBeenCalledOnce();
    expect(writeText).not.toHaveBeenCalled();
  }
  expect(request).not.toHaveBeenCalled();
});

function renderReport(pageCount = 2) {
  const pages = Array.from({ length: pageCount }, (_, i) => pageOf(`page-${i}`, "hub-session", formContent(`Page ${i}`), pageCount - i));
  const store = createStateStore({ pages: new Map([["hub-session", pages]]) });
  const daemon = testDaemon({ store, request: vi.fn(), showNotice: vi.fn() });
  const { container } = mountPanel(daemon, "hub-session", true);
  return {
    container,
    append: (session = "hub-session") => act(async () => {
      applyDaemonEvent(store, {
        type: "page_created", page: pageOf("new-page", session, formContent("New page"), 0),
      });
    }),
    remove: (...ids: string[]) => act(async () => {
      applyDaemonEvent(store, { type: "pages_deleted", session_id: "hub-session", pages: ids });
    }),
  };
}

const noteField = (container: ParentNode) => container.querySelector<HTMLInputElement>('[data-page-field="note"] input')!;

it.each([1, 2])("hands a focused field of a page that goes to a surviving report control with keyboard modality (%i prior pages)", async (count) => {
  const { container, append, remove } = renderReport(count);
  const oldField = noteField(container);
  // The last input was a hardware key, which is what shows a ring on the control that takes the focus.
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  act(() => {
    setInteractionModality("pointer");
    oldField.focus();
  });
  expect(document.activeElement).toBe(oldField);
  await append();
  expect(noteField(container)).toBe(oldField);
  expect(document.activeElement).toBe(oldField);
  await remove(`page-${count - 1}`);
  expect(oldField.isConnected).toBe(false);
  expect(noteField(container)).not.toBe(oldField);
  const active = document.activeElement as HTMLButtonElement;
  expect(active.tagName).toBe("BUTTON");
  expect(active.disabled).toBe(false);
  expect(container.contains(active)).toBe(true);
  expect(active.getAttribute("data-focus-visible")).toBe("true");
});

it("leaves focus on a surviving pager or outside control, including a modal", async () => {
  for (const location of ["pager", "elsewhere", "modal"] as const) {
    const { container, append } = renderReport();
    const holder = document.body.appendChild(document.createElement("div"));
    if (location === "modal") {
      holder.setAttribute("role", "dialog");
      holder.setAttribute("aria-modal", "true");
    }
    const outside = holder.appendChild(document.createElement("button"));
    onTestFinished(() => holder.remove());
    const target = location === "pager" ? container.querySelector("button")! : outside;
    act(() => target.focus());
    await append();
    expect(document.activeElement).toBe(target);
  }
});

it("ignores another session's new page without replacing the current page or moving focus", async () => {
  const { container, append } = renderReport();
  const field = noteField(container);
  act(() => field.focus());
  await append("other-session");
  expect(noteField(container)).toBe(field);
  expect(document.activeElement).toBe(field);
});

it("lands a tap's focus on a control that is not a text field, and F6's or a pointer's on the header's first enabled control", () => {
  const { container } = renderReport();
  expect(focusLandingWithoutText(container)).toBe(true);
  expect(document.activeElement).not.toBe(noteField(container));
  expect(document.activeElement?.tagName).toBe("BUTTON");
  expect(focusLanding(container)).toBe(true);
  expect(document.activeElement?.tagName).toBe("BUTTON");
  expect(container.contains(document.activeElement)).toBe(true);
});

it("shows a failed page listing in the panel with its reason and Try again, and opens no error alert dialog", async () => {
  const request = vi.fn().mockRejectedValueOnce(new Error("Daemon busy")).mockResolvedValue({ type: "ack", id: null });
  const store = createStateStore({ connectionState: "open" });
  const daemon = testDaemon({ store, request, showNotice: vi.fn() });
  const container = document.body.appendChild(document.createElement("section"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  await act(async () => root.render(
    <PlatformProvider value={{ kind: "browser", host: BROWSER_HOST }}>
      <DaemonProvider value={daemon}>
        <PanelFrameProvider value={{ canMaximize: false, maximized: false, onToggleMaximized: () => {}, onClose: () => {} }}>
          <ReportPanel sessionId="hub-session" />
        </PanelFrameProvider>
      </DaemonProvider>
    </PlatformProvider>,
  ));
  const panel = container.querySelector(partSelector.emptyState)!;
  expect(panel.querySelector("h2")?.textContent).toBe(messageText("en", "report.listFailed"));
  expect(panel.textContent).toContain(messageText("en", "error.unexpected.summary"));
  expect(container.querySelector("[role=alert]")).not.toBeNull();
  expect(errorAlerts.getSnapshot()).toEqual([]);
  const retry = [...panel.querySelectorAll("button")].find((button) => button.textContent === "Try again")!;
  await act(async () => retry.click());
  expect(request).toHaveBeenCalledTimes(2);
  expect(container.querySelector(partSelector.emptyState)).toBeNull();
});

const MARK = 'button[aria-label="Could not load the pages of this session"]';

/** The panel with two pages in hand, whose first listing is answered by `request`'s first reply. */
async function renderListed(request: Daemon["request"]) {
  const pages = [pageOf("page-0", "hub-session", markdownContent("Page 0"), 0), pageOf("page-1", "hub-session", markdownContent("Page 1"), 1)];
  return renderWith(request, createStateStore({ connectionState: "open", pages: new Map([["hub-session", pages]]) }));
}

async function renderWith(request: Daemon["request"], store: ReturnType<typeof createStateStore>) {
  const daemon = testDaemon({ store, request, showNotice: vi.fn() });
  const container = document.body.appendChild(document.createElement("section"));
  container.dataset.region = "panel-report";
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  await act(async () => root.render(
    <PlatformProvider value={{ kind: "browser", host: BROWSER_HOST }}>
      <DaemonProvider value={daemon}>
        <PanelFrameProvider value={{ canMaximize: false, maximized: false, onToggleMaximized: () => {}, onClose: () => {} }}>
          <ReportPanel sessionId="hub-session" />
        </PanelFrameProvider>
      </DaemonProvider>
    </PlatformProvider>,
  ));
  return container;
}

const popoverRetry = () => [...document.querySelectorAll('[role="dialog"] button')].find((button) => button.textContent === "Try again") as HTMLButtonElement;
const announcement = (container: HTMLElement) => container.querySelector('[role="status"].sr-only')?.textContent ?? "";

it("marks a failed refresh of the listed pages at the panel title with its reason and Try again in the popover, with no Alert or loose text", async () => {
  const request = vi.fn().mockRejectedValueOnce(new Error("Daemon busy")).mockResolvedValue({ type: "ack", id: null });
  const container = await renderListed(request);
  const mark = container.querySelector<HTMLButtonElement>(MARK)!;
  expect(mark).not.toBeNull();
  expect(container.querySelector(partSelector.alert)).toBeNull();
  expect(container.querySelector("[role=alert]")).toBeNull();
  expect(container.textContent).not.toContain(messageText("en", "error.unexpected.summary"));
  const heading = container.querySelector("h2")!;
  expect(heading.textContent).toBe("Report");
  expect(heading.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(mark.closest("h2")).toBeNull();
  press(mark);
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain(messageText("en", "error.unexpected.summary"));
  expect(popoverRetry()).toBeDefined();
  await act(async () => popoverRetry().click());
  expect(request).toHaveBeenCalledTimes(2);
  expect(container.querySelector(MARK)).toBeNull();
});

it("says a failed refresh of the listed pages once through the panel's status region", async () => {
  fakeTimers();
  const request = vi.fn().mockRejectedValueOnce(new Error("Daemon busy")).mockResolvedValue({ type: "ack", id: null });
  const container = await renderListed(request);
  await act(() => vi.advanceTimersByTimeAsync(FIRST_WRITE_DELAY_MS));
  expect(announcement(container)).toBe(messageText("en", "report.listFailed"));
  expect([...container.querySelectorAll('[role="status"]')].filter((region) => region.textContent)).toHaveLength(1);
});

it("does not say the listing failure again when pages arrive after the whole card announced it, and says a new failure", async () => {
  fakeTimers();
  const request = vi.fn().mockRejectedValueOnce(new Error("Daemon busy")).mockRejectedValueOnce(new Error("Daemon busy"));
  const store = createStateStore({ connectionState: "open" });
  const container = await renderWith(request, store);
  expect(container.querySelector(partSelector.emptyState)).not.toBeNull();
  expect(container.querySelector(MARK)).toBeNull();
  await act(async () => store.setState({ pages: new Map([["hub-session", [pageOf("page-0", "hub-session", markdownContent("Page 0"), 0)]]]) }));
  expect(container.querySelector(MARK)).not.toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(FIRST_WRITE_DELAY_MS));
  expect(announcement(container)).toBe("");
  // A failure after that, with the pages in hand, is a new one.
  await act(async () => store.setState({ snapshotEpoch: store.getState().snapshotEpoch + 1 }));
  await act(() => vi.advanceTimersByTimeAsync(FIRST_WRITE_DELAY_MS));
  expect(announcement(container)).toBe(messageText("en", "report.listFailed"));
});

/** Fake time the retried listing stays out for: past the status region's waits, so what it says of the earlier failure
 * has been said before the listing answers. */
const LISTING_OUT_MS = FIRST_WRITE_DELAY_MS;

it("hands focus on from the mark to a header control when the listing succeeds and the mark goes", async () => {
  fakeTimers();
  let answer!: (event: { type: "ack"; id: null }) => void;
  const request = vi
    .fn()
    .mockRejectedValueOnce(new Error("Daemon busy"))
    .mockReturnValueOnce(new Promise((resolve) => void (answer = resolve)));
  const container = await renderListed(request);
  const mark = container.querySelector<HTMLButtonElement>(MARK)!;
  press(mark);
  act(() => popoverRetry().focus());
  await act(async () => popoverRetry().click());
  // The mark stays while the listing is out, and focus is on it when the listing answers.
  await act(() => vi.advanceTimersByTimeAsync(LISTING_OUT_MS));
  act(() => mark.focus());
  expect(document.activeElement).toBe(mark);
  await act(async () => answer({ type: "ack", id: null }));
  expect(container.querySelector(MARK)).toBeNull();
  expect(document.activeElement).not.toBe(document.body);
  expect(container.contains(document.activeElement)).toBe(true);
  expect(document.activeElement?.tagName).toBe("BUTTON");
});

it("keeps focus on the header's button when the first listing arrives and the pages replace the bare header", async () => {
  const store = createStateStore({ connectionState: "open" });
  const container = await renderWith(vi.fn().mockReturnValue(new Promise(() => {})), store);
  const button = container.querySelector("button")!;
  act(() => button.focus());
  await act(async () => {
    applyDaemonEvent(store, { type: "page_created", page: pageOf("page-0", "hub-session", markdownContent("Page 0"), 0) });
  });
  expect(button.isConnected).toBe(true);
  expect(document.activeElement).toBe(button);
});

it("keeps the mark while Try again's listing is out and across a second failure, which is not said again", async () => {
  fakeTimers();
  let finish!: (error: Error) => void;
  const request = vi
    .fn()
    .mockRejectedValueOnce(new Error("Daemon busy"))
    .mockReturnValueOnce(new Promise((_, reject) => void (finish = reject)));
  const container = await renderListed(request);
  const mark = container.querySelector<HTMLButtonElement>(MARK)!;
  await act(() => vi.advanceTimersByTimeAsync(FIRST_WRITE_DELAY_MS));
  press(mark);
  await act(async () => popoverRetry().click());
  expect(request).toHaveBeenCalledTimes(2);
  expect(container.querySelector(MARK)).toBe(mark);
  await act(async () => finish(new Error("Daemon busy")));
  expect(container.querySelector(MARK)).toBe(mark);
  expect(container.querySelector("[role=alert]")).toBeNull();
  expect(announcement(container)).toBe(messageText("en", "report.listFailed"));
});

const position = (container: HTMLElement) => container.querySelector("[dir=ltr]")?.textContent;

it("adjusts the pager when pages are deleted: the total shrinks, and the page paged to going falls back to the newest", async () => {
  const { container, remove } = renderReport(3);
  expect(position(container)).toBe("3 / 3");
  const previous = () => container.querySelector<HTMLButtonElement>('[aria-label="Previous page"]')!;
  await act(async () => previous().click());
  await act(async () => previous().click());
  expect(position(container)).toBe("1 / 3");

  // A page other than the one on screen goes: the view stays where it is.
  await remove("page-2");
  expect(position(container)).toBe("1 / 2");
  expect(container.textContent).toContain("Page 0");

  // The page on screen goes: the newest remaining page takes its place.
  await remove("page-0");
  expect(position(container)).toBe("1 / 1");
  expect(container.textContent).toContain("Page 1");
});

it("shows the empty panel once every page is deleted", async () => {
  const { container, remove } = renderReport(2);
  await remove("page-0", "page-1");
  expect(noteField(container)).toBeNull();
  expect(container.textContent).toContain(messageText("en", "report.empty"));
});

const SURVEY: PageContent = { body: [{ type: "text", name: "note", label: "Note" }, { type: "submit", label: "Send" }] };
const sendButton = (container: ParentNode) => [...container.querySelectorAll("button")].find((candidate) => candidate.textContent === "Send");

it("shows the newest page stored with a form read-only, with no submitter, and sends nothing", async () => {
  const request = vi.fn<Daemon["request"]>();
  const daemon = testDaemon({ state: { pages: new Map([["hub-session", [pageOf("page-0", "hub-session", SURVEY, 0)]]]) }, request });
  const { container } = mountPanel(daemon, "hub-session");
  await act(async () => {});
  expect(noteField(container).readOnly).toBe(true);
  expect(sendButton(container)).toBeUndefined();
  expect(container.querySelector("form")).toBeNull();
  expect(container.textContent).not.toContain("Submitted");
  act(() => noteField(container).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  expect(request.mock.calls.filter(([body]) => body.type === "submit_page")).toEqual([]);
});

it("shows a page submitted before pages became read-only with what it was submitted with, marked Submitted", () => {
  const daemon = testDaemon({ state: { pages: new Map([["hub-session", [pageOf("page-0", "hub-session", SURVEY, 0, { note: "Ada" })]]]) } });
  const { container } = mountPanel(daemon, "hub-session");
  expect(noteField(container).value).toBe("Ada");
  expect(noteField(container).readOnly).toBe(true);
  expect(sendButton(container)?.disabled).toBe(true);
  expect(container.textContent).toContain("Submitted");
});

it("leaves the table filter its native editing menu and Select all shortcut", async () => {
  const page = pageOf("table", "s", { body: [{ type: "table", columns: [{ label: "Name" }], rows: [["Ada"]] }] }, 0);
  const { container } = mountPanel(testDaemon({ state: { pages: new Map([["s", [page]]]) } }), "s", true);
  const filter = container.querySelector<HTMLInputElement>('input[aria-label="Filter rows"]')!;
  act(() => filter.focus());
  type(filter, "Ada");
  expect((await rightClick(filter)).defaultPrevented).toBe(false);
  for (const gesture of [{ key: "ContextMenu" }, { key: "F10", shiftKey: true }, { key: "a", metaKey: IS_MAC, ctrlKey: !IS_MAC }]) {
    const event = new KeyboardEvent("keydown", { ...gesture, bubbles: true, cancelable: true });
    act(() => void filter.dispatchEvent(event));
    expect(event.defaultPrevented, gesture.key).toBe(false);
  }
  expect(menuEntries()).toEqual([]);
});

it("shows all rows when an update disables filtering and leaves the query empty when filtering returns", async () => {
  const table = (filterable: boolean, rows: string[][]): PageContent => ({
    body: [{ type: "table", columns: [{ label: "Name" }], rows, filterable }],
  });
  const page = pageOf("table", "s", table(true, [["Ada"], ["Grace"]]), 0);
  const daemon = testDaemon({ state: { pages: new Map([["s", [page]]]) } });
  const { container } = mountPanel(daemon, "s");
  const filter = () => container.querySelector<HTMLInputElement>('input[aria-label="Filter rows"]')!;
  const rows = () => [...container.querySelectorAll("tbody tr")].map((row) => row.textContent);
  const update = (revision: number, filterable: boolean) => act(async () => applyDaemonEvent(daemon.store, {
    type: "page_updated", page: { ...page, content: table(filterable, [["Ada"], ["Grace"], ["Alan"]]), content_revision: revision },
  }));
  type(filter(), "Ada");
  expect(rows()).toEqual(["Ada"]);
  await update(1, true);
  expect(rows()).toEqual(["Ada"]);
  await update(2, false);
  expect(filter()).toBeNull();
  expect(rows()).toEqual(["Ada", "Grace", "Alan"]);
  await update(3, true);
  expect(filter().value).toBe("");
  expect(rows()).toEqual(["Ada", "Grace", "Alan"]);
});

it("announces a new report once and a revision of the page in view separately", async () => {
  fakeTimers();
  windowAttention();
  const daemon = testDaemon({ state: { pages: new Map([["hub-session", [pageOf("page-0", "hub-session", SURVEY, 0)]]]) } });
  const { container } = mountPanel(daemon, "hub-session", true);
  const spoken = async () => {
    await act(() => vi.advanceTimersByTimeAsync(AFTER_FOCUS_MOVE_DELAY_MS));
    return [...container.querySelectorAll('[role="status"]')].map((region) => withoutIsolates(region.textContent)).filter(Boolean);
  };
  expect(await spoken()).toEqual([]);
  const page = pageOf("page-1", "hub-session", SURVEY, 0);
  await act(async () => applyDaemonEvent(daemon.store, { type: "page_created", page }));
  expect(position(container)).toBe("1 / 2");
  expect(await spoken()).toEqual([messageText("en", "report.pageArrived")]);
  await click(container.querySelector('[aria-label="Next page"]'));
  expect(await spoken()).toEqual([]);
  const changed: PageContent = { title: "Correction", body: [{ type: "text", name: "note", label: "Note", default: "Replacement" }] };
  await act(async () => applyDaemonEvent(daemon.store, { type: "page_updated", page: { ...page, content: changed, content_revision: 1 } }));
  expect(noteField(container).value).toBe("Replacement");
  expect(await spoken()).toEqual([messageText("en", "report.pageUpdated")]);
});

it("keeps the announcement when paging through history and cancels it when the new page goes", async () => {
  fakeTimers();
  windowAttention();
  const pages = ["a", "b"].map((id) => pageOf(id, "s", SURVEY, 2));
  const daemon = testDaemon({ state: { pages: new Map([["s", pages]]) } });
  const { container } = mountPanel(daemon, "s", true);
  const push = (id: string) => act(async () => applyDaemonEvent(daemon.store, { type: "page_created", page: pageOf(id, "s", SURVEY, 0) }));
  await push("c");
  await click(container.querySelector('[aria-label="Previous page"]'));
  await act(() => vi.advanceTimersByTimeAsync(AFTER_FOCUS_MOVE_DELAY_MS));
  expect(container.textContent).toContain(messageText("en", "report.pageArrived"));
  await push("d");
  await act(async () => applyDaemonEvent(daemon.store, { type: "pages_deleted", session_id: "s", pages: ["d"] }));
  await act(() => vi.advanceTimersByTimeAsync(AFTER_FOCUS_MOVE_DELAY_MS));
  expect(container.textContent).not.toContain(messageText("en", "report.pageArrived"));
});

it("puts the page's timestamp and its Submitted badge after the pager in the panel header", async () => {
  fakeTimers({ now: new Date(2026, 10, 11, 22, 30) });
  const stamped = (id: string, at: Date, submission: Page["submission"] = null): Page => ({ ...pageOf(id, "hub-session", SURVEY, 0, submission), created_at: at.getTime() });
  const pages = [stamped("page-0", new Date(2026, 10, 10, 21, 7)), stamped("page-1", new Date(2026, 10, 11, 9, 5), { note: "Ada" })];
  const store = createStateStore({ pages: new Map([["hub-session", pages]]) });
  const daemon = testDaemon({ store, request: vi.fn(), showNotice: vi.fn() });
  const container = document.body.appendChild(document.createElement("section"));
  container.dataset.region = "panel-report";
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  act(() => root.render(
    <PlatformProvider value={{ kind: "browser", host: BROWSER_HOST }}>
      <DaemonProvider value={daemon}>
        <PanelFrameProvider value={{ canMaximize: false, maximized: false, onToggleMaximized: () => {}, onClose: () => {} }}>
          <ReportPanel sessionId="hub-session" />
        </PanelFrameProvider>
      </DaemonProvider>
    </PlatformProvider>,
  ));
  const header = container.querySelector("h2")!.parentElement!;
  const follows = (earlier: Element, later: Element) => Boolean(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING);
  const next = container.querySelector('[aria-label="Next page"]')!;
  // Some ICU versions separate the time from AM/PM with a narrow no-break space.
  const find = (text: string) => [...header.querySelectorAll("*")].find((element) => element.children.length === 0 && element.textContent?.replace(/\u202f/g, " ") === text)!;

  // The newest page was pushed today, so it shows the time alone, and is submitted.
  expect(find("9:05 AM")).toBeTruthy();
  expect(follows(next, find("9:05 AM"))).toBe(true);
  expect(follows(find("9:05 AM"), find("Submitted"))).toBe(true);
  expect(header.textContent).not.toContain("11/10/2026");

  // The older page was pushed on another day, and never submitted: its date and time, and no badge.
  await click(container.querySelector('[aria-label="Previous page"]'));
  expect(follows(next, find("11/10/2026, 9:07 PM"))).toBe(true);
  expect(header.textContent).not.toContain("Submitted");
});

describe("seen pages", () => {
  const SESSION = "seen-session";
  /** A panel over a session whose pages were all listed (so none is unseen), shown or not. Pages pushed afterwards are
   * what the user has not seen. */
  function mountSeen(shown: boolean) {
    const store = createStateStore({ pages: new Map([[SESSION, [pageOf("old", SESSION, markdownContent("Old"), 9)]]]) });
    const daemon = testDaemon({ store, request: vi.fn(), showNotice: vi.fn() });
    let panel = mountPanel(daemon, SESSION, shown);
    const show = (onScreen: boolean) => panel.show(onScreen);
    /** Closes the panel, and opens it again as a fresh one. */
    const close = () => panel.close();
    const reopen = () => { panel = mountPanel(daemon, SESSION, true); };
    const send = (event: Event) => act(async () => { applyDaemonEvent(store, event); });
    /** Pushes pages `ids` in order, each newer than the last. */
    let pushed = 0;
    const push = async (...ids: string[]) => {
      for (const id of ids) await send({ type: "page_created", page: pageOf(id, SESSION, markdownContent(id), 8 - pushed++) });
    };
    const revise = (id: string, revision: number, minutes: number) =>
      send({ type: "page_updated", page: { ...pageOf(id, SESSION, markdownContent(`${id} ${revision}`), minutes), content_revision: revision } });
    const unseen = () => store.getState().unseenPages.get(SESSION) ?? new Set<string>();
    const previous = () => click(panel.container.querySelector('[aria-label="Previous page"]'));
    const next = () => click(panel.container.querySelector('[aria-label="Next page"]'));
    const position = () => panel.container.querySelector("[dir=ltr]")?.textContent;
    return { show, close, reopen, send, push, revise, unseen, previous, next, position };
  }

  it("starts at the oldest unseen page and marks only the pages it shows", async () => {
    const { push, show, unseen, next, position } = mountSeen(false);
    await push("a", "b", "c");
    show(true);
    expect(position()).toBe("2 / 4");
    expect(unseen()).toEqual(new Set(["b", "c"]));
    await next();
    expect(position()).toBe("3 / 4");
    expect(unseen()).toEqual(new Set(["c"]));
    await next();
    expect(position()).toBe("4 / 4");
    expect(unseen()).toEqual(new Set());

    await push("d");
    expect(position()).toBe("4 / 5");
    expect(unseen()).toEqual(new Set(["d"]));
  });

  it.each(["closed", "hidden"])("starts at the oldest page still unseen each time it is reopened after being %s", async (how) => {
    const { push, show, close, reopen, unseen, position } = mountSeen(true);
    const away = () => (how === "closed" ? close() : show(false));
    const back = () => (how === "closed" ? reopen() : show(true));
    away();
    await push("a", "b", "c", "d", "e");
    for (const [at, left] of [[2, 4], [3, 3], [4, 2], [5, 1], [6, 0]]) {
      back();
      expect(position()).toBe(`${at} / 6`);
      expect(unseen().size).toBe(left);
      away();
    }
    // With none left, it shows the newest page.
    back();
    expect(position()).toBe("6 / 6");
    await push("f");
    expect(position()).toBe("6 / 7");
  });

  it("goes by the pages' order in the history, over gaps and a revised older page", async () => {
    const { push, revise, close, reopen, unseen, position, next } = mountSeen(true);
    for (const id of ["a", "b", "c"]) { await push(id); await next(); }
    close();
    await push("d");
    await revise("b", 1, 7);
    await revise("old", 1, 9);
    reopen();
    expect(position()).toBe("1 / 5");
    expect(unseen()).toEqual(new Set(["b", "d"]));
    close();
    reopen();
    expect(position()).toBe("3 / 5");
    close();
    reopen();
    expect(position()).toBe("5 / 5");
    expect(unseen()).toEqual(new Set());
  });

  it("keeps the page in view when all later pages are withdrawn", async () => {
    const { push, send, close, reopen, unseen, position } = mountSeen(true);
    close();
    await push("a", "b", "c");
    await send({ type: "page_list", id: null, session_id: SESSION, pages: [pageOf("old", SESSION, markdownContent("Old"), 9)] });
    await send({ type: "pages_deleted", session_id: SESSION, pages: ["a"] });
    reopen();
    expect(position()).toBe("2 / 3");
    expect(unseen()).toEqual(new Set(["c"]));
    await send({ type: "pages_deleted", session_id: SESSION, pages: ["c"] });
    expect(position()).toBe("2 / 2");
    await push("d");
    expect(position()).toBe("2 / 3");
    expect(unseen()).toEqual(new Set(["d"]));
  });

  it("counts nothing for a page paged to while the panel is not on screen, until it comes on screen", async () => {
    const { push, show, unseen, next, position } = mountSeen(true);
    await push("a", "b");
    await next();
    await next();
    expect(unseen()).toEqual(new Set());
    show(false);
    await push("c", "d");
    await next();
    expect(position()).toBe("4 / 5");
    expect(unseen()).toEqual(new Set(["c", "d"]));
    show(true);
    expect(unseen()).toEqual(new Set(["d"]));
  });

  it("starts with the first live page when several reach an empty panel together", () => {
    const store = createStateStore({ pages: new Map([[SESSION, []]]) });
    const { container } = mountPanel(testDaemon({ store }), SESSION, true);
    act(() => {
      for (const id of ["a", "b"]) {
        applyDaemonEvent(store, { type: "page_created", page: pageOf(id, SESSION, markdownContent(id), 0) });
      }
    });
    expect(position(container)).toBe("1 / 2");
    expect(store.getState().unseenPages.get(SESSION)).toEqual(new Set(["b"]));
  });

  it("shows the first page in an empty panel, leaving later arrivals unread", async () => {
    const { push, send, unseen, position } = mountSeen(true);
    await send({ type: "pages_deleted", session_id: SESSION, pages: ["old"] });
    await push("a");
    expect(position()).toBe("1 / 1");
    expect(unseen()).toEqual(new Set());
    await push("b", "c");
    expect(position()).toBe("1 / 3");
    expect(unseen()).toEqual(new Set(["b", "c"]));
  });

  it("keeps a page pushed while the user reads an older page counted, until they page to it", async () => {
    const { push, unseen, previous, next, position } = mountSeen(true);
    await push("a");
    await next();
    await previous();
    expect(position()).toBe("1 / 2");
    await push("b", "c");
    // Still on the first page.
    expect(position()).toBe("1 / 4");
    expect(unseen()).toEqual(new Set(["b", "c"]));
    await next();
    expect(unseen()).toEqual(new Set(["b", "c"]));
    await next();
    expect(position()).toBe("3 / 4");
    expect(unseen()).toEqual(new Set(["c"]));
    await next();
    expect(unseen()).toEqual(new Set());
  });

  it("does not leave a revision of the page it shows counted, but counts a revision of one it does not show", async () => {
    const { push, revise, unseen, previous, next } = mountSeen(true);
    await push("a", "b");
    await next();
    await next();
    await previous();
    expect(unseen()).toEqual(new Set());
    // `b` (the newest) is revised while `a` is read.
    await revise("b", 1, 7);
    expect(unseen()).toEqual(new Set(["b"]));
    // `a` is the page shown: revised, it is seen again at once.
    await revise("a", 1, 8);
    expect(unseen()).toEqual(new Set(["b"]));
  });

  it("counts a revision of the page it shows as unseen only while the panel is not on screen", async () => {
    const { push, revise, show, unseen, next } = mountSeen(true);
    await push("a");
    await next();
    show(false);
    await revise("a", 1, 8);
    expect(unseen()).toEqual(new Set(["a"]));
    show(true);
    expect(unseen()).toEqual(new Set());
  });
});
