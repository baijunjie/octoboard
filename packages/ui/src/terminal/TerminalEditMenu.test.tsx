// @vitest-environment jsdom
import { messageText } from "../i18n/catalog";
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import type { ClipboardCapability } from "../platform";
import type { TerminalController } from "./TerminalController";
import { TerminalEditMenu } from "./TerminalEditMenu";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { acknowledgeAllAlerts } from "../test/alertQueue";
import { BROWSER_HOST } from "../test/hosts";
import { testDaemon } from "../test/testDaemon";
import { settleFrames } from "../components/dialog/dialogTestSupport";
import { fakeTimers } from "../test/clock";
import { editorField, insertInEditor } from "../test/composerEditor";
import { mountHost } from "../test/mountHost";
import { SessionComposer } from "../composer/SessionComposer";
import { composerDraft } from "../composer/composerDrafts";
import { sessionComposerEnabled } from "../composer/composerSetting";
import { sessionOf, snapshotState } from "../fixtures/builders";
import type { Daemon } from "../store";
import { TestHost } from "../test/TestHost";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
let target: HTMLDivElement;
let input: HTMLTextAreaElement;
let controller: { selectedText: string; programCopiedText?: string; mouseReporting?: boolean; inputSessionId?: string; selectAll: () => void; pathLinkAt: ReturnType<typeof vi.fn>; revealPathLink: ReturnType<typeof vi.fn>; openPathLinkInDefaultApplication: ReturnType<typeof vi.fn>; paste: ReturnType<typeof vi.fn>; quoteBlock: ReturnType<typeof vi.fn>; quote: ReturnType<typeof vi.fn>; pasteImage: ReturnType<typeof vi.fn>; focus: () => void };
let clipboard: ClipboardCapability | undefined;
let sessionId: string;
let isLocal: boolean | undefined;
let platformKind: "tauri" | "browser";
let quoting: boolean;
let daemon: Daemon;
const controllerRef = { current: undefined as TerminalController | undefined };
const targetRef = createRef<HTMLDivElement>();
const render = () => act(() => root.render(
  <TestHost daemon={daemon} platform={{ kind: platformKind, host: BROWSER_HOST, clipboard }}>
    <TerminalEditMenu key={sessionId} sessionId={sessionId} quote={quoting} controllerRef={controllerRef} contextTargetRef={targetRef} />
  </TestHost>,
));
beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  target = document.body.appendChild(document.createElement("div"));
  input = target.appendChild(document.createElement("textarea"));
  targetRef.current = target;
  controller = {
    selectedText: "", inputSessionId: "s-1", paste: vi.fn(), quoteBlock: vi.fn(() => undefined), quote: vi.fn(), pasteImage: vi.fn(), pathLinkAt: vi.fn(), revealPathLink: vi.fn(async () => {}), openPathLinkInDefaultApplication: vi.fn(async () => {}), focus: () => input.focus(),
    selectAll: () => { controller.selectedText = "all terminal output"; },
  };
  controllerRef.current = controller as unknown as TerminalController;
  clipboard = { writeText: vi.fn(async () => {}), readText: vi.fn(async () => "clipboard text") };
  sessionId = "s-1";
  // The desktop application's own window on its local daemon, the one place the daemon host's actions are offered.
  platformKind = "tauri";
  isLocal = true;
  quoting = false;
  daemon = testDaemon({ isLocal });
  root = createRoot(container);
  render();
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});
const item = (name: string) => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((entry) => entry.textContent === name)!;
async function open() {
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 30, clientY: 40 });
  await act(async () => { input.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(true);
}
async function choose(name: string) {
  await act(async () => {
    const entry = item(name);
    entry.focus();
    entry.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    entry.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
  });
}

it("opens on the hidden input without a visible trigger or clipboard read", async () => {
  expect(container.querySelector("button:not([hidden])")).toBeNull();
  const native = vi.fn();
  input.addEventListener("contextmenu", native);
  await open();
  expect(native).not.toHaveBeenCalled();
  expect(clipboard!.readText).not.toHaveBeenCalled();
  expect(item("Copy").getAttribute("aria-disabled")).toBe("true");
  expect(item("Paste").getAttribute("aria-disabled")).not.toBe("true");
});

it.each([
  { mouseReporting: true, programCopiedText: undefined, hint: true },
  { mouseReporting: true, programCopiedText: "program copy", hint: false },
  { mouseReporting: false, programCopiedText: undefined, hint: false },
])("says how to select in the terminal only when a program's drag left nothing to copy (%o)", async ({ mouseReporting, programCopiedText, hint }) => {
  controller.mouseReporting = mouseReporting;
  controller.programCopiedText = programCopiedText;
  await open();
  const copy = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((entry) => entry.textContent?.startsWith("Copy"))!;
  expect(/(Option|Shift)-drag to select/.test(copy.textContent ?? "")).toBe(hint);
});

it("selects terminal output, then copies the selection captured at opening", async () => {
  await open();
  await choose("Select all");
  await open();
  controller.selectedText = "changed after menu opened";
  await choose("Copy");
  expect(clipboard!.writeText).toHaveBeenCalledWith("all terminal output");
});

it.each([
  { selected: "", expected: "program copy" },
  { selected: "terminal selection", expected: "terminal selection" },
])("copies what the program copied only while the terminal has nothing selected ($expected)", async ({ selected, expected }) => {
  controller.selectedText = selected;
  controller.programCopiedText = "program copy";
  await open();
  expect(item("Copy").getAttribute("aria-disabled")).not.toBe("true");
  await choose("Copy");
  expect(clipboard!.writeText).toHaveBeenCalledWith(expected);
});

it("reads the clipboard only for Paste and sends it to the captured session", async () => {
  await open();
  await choose("Paste");
  expect(clipboard!.readText).toHaveBeenCalledOnce();
  expect(controller.paste).toHaveBeenCalledWith("clipboard text", "s-1");
});

it("pastes the text and reads no image when the clipboard holds text", async () => {
  const readImage = vi.fn(async () => new Blob(["x"], { type: "image/png" }));
  clipboard = { ...clipboard!, readImage };
  render();
  await open();
  await choose("Paste");
  expect(readImage).not.toHaveBeenCalled();
  expect(controller.pasteImage).not.toHaveBeenCalled();
  expect(controller.paste).toHaveBeenCalledExactlyOnceWith("clipboard text", "s-1");
});

it("leaves a clipboard with no text to the controller, for the captured session, reading no image itself", async () => {
  const readImage = vi.fn(async () => new Blob(["x"], { type: "image/png" }));
  clipboard = { writeText: vi.fn(async () => {}), readText: vi.fn(async () => ""), readImage };
  render();
  await open();
  await choose("Paste");
  // The controller reads the image itself, and only if it takes images.
  expect(readImage).not.toHaveBeenCalled();
  expect(controller.pasteImage).toHaveBeenCalledExactlyOnceWith("s-1");
  expect(controller.paste).not.toHaveBeenCalled();
});

it("pastes no image into a session the menu was dismissed from while the text was read", async () => {
  let finish!: (text: string) => void;
  const readImage = vi.fn(async () => new Blob(["x"], { type: "image/png" }));
  clipboard = { writeText: vi.fn(async () => {}), readText: vi.fn(() => new Promise<string>((resolve) => { finish = resolve; })), readImage };
  render();
  await open();
  await choose("Paste");
  sessionId = "s-2";
  controller.inputSessionId = "s-2";
  render();
  await act(async () => finish(""));
  expect(readImage).not.toHaveBeenCalled();
  expect(controller.pasteImage).not.toHaveBeenCalled();
  expect(controller.paste).not.toHaveBeenCalled();
});

it("reads no clipboard for a Paste chosen after the controller stopped taking input", async () => {
  await open();
  controller.inputSessionId = undefined;
  await choose("Paste");
  expect(clipboard!.readText).not.toHaveBeenCalled();
  expect(controller.paste).not.toHaveBeenCalled();
});

it("dismisses on session switch and never redirects a pending clipboard read", async () => {
  let finish!: (text: string) => void;
  clipboard!.readText = vi.fn(() => new Promise<string>((resolve) => { finish = resolve; }));
  await open();
  await choose("Paste");
  sessionId = "s-2";
  controller.inputSessionId = "s-2";
  render();
  expect(document.querySelector("[role=menu]")).toBeNull();
  await act(async () => finish("old clipboard"));
  expect(controller.paste).not.toHaveBeenCalled();
});

it.each([
  ["read", "Clipboard unavailable"],
  ["input", ""],
  ["clipboard", "Clipboard unavailable"],
])("disables Paste without %s, giving a reason only for the clipboard", async (missing, reason) => {
  if (missing === "read") clipboard!.readText = undefined;
  if (missing === "input") controller.inputSessionId = undefined;
  if (missing === "clipboard") clipboard = undefined;
  render();
  await open();
  expect(item(`Paste${reason}`).getAttribute("aria-disabled")).toBe("true");
});

it("copies the selection through the document without a clipboard, keeping Copy enabled", async () => {
  const copied: string[] = [];
  const execCommand = vi.fn(() => copied.push(document.getSelection()!.toString()) > 0);
  Object.assign(document, { execCommand });
  onTestFinished(() => { Reflect.deleteProperty(document, "execCommand"); });
  clipboard = undefined;
  controller.selectedText = "selection";
  render();
  await open();
  expect(item("Copy").getAttribute("aria-disabled")).not.toBe("true");
  await choose("Copy");
  expect(execCommand).toHaveBeenCalledWith("copy");
  expect(copied).toEqual(["selection"]);
  expect(errorAlerts.getSnapshot()).toEqual([]);
});

it.each(["Copy", "Paste"])("reports %s failures with localized text", async (action) => {
  controller.selectedText = "selection";
  clipboard!.writeText = vi.fn(async () => { throw new Error("raw system error"); });
  clipboard!.readText = vi.fn(async () => { throw new Error("raw system error"); });
  await open();
  await choose(action);
  expect(errorAlerts.getSnapshot()).toHaveLength(1);
  expect(errorAlerts.getSnapshot()[0]).toMatchObject({
    // A failed copy is titled with what was not copied and says why; a failed paste likewise, with its own way out.
    title: action === "Copy" ? "Could not copy the selection" : "Could not paste",
    message: action === "Copy" ? "The clipboard could not be written to." : "The clipboard could not be read.",
    classification: { kind: "actionable", recovery: action === "Copy" ? "clipboardTerminalCopy" : "clipboardPaste" },
  });
  errorAlerts.acknowledge();
});

it.each([
  { key: "ContextMenu" },
  { key: "F10", shiftKey: true },
])("opens with the keyboard gesture $key before xterm receives it", async (gesture) => {
  const terminalKey = vi.fn();
  input.addEventListener("keydown", terminalKey);
  input.focus();
  const event = new KeyboardEvent("keydown", { ...gesture, bubbles: true, cancelable: true });
  await act(async () => { input.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(true);
  expect(terminalKey).not.toHaveBeenCalled();
  expect(document.querySelector("[role=menu]")).not.toBeNull();
});

it("intercepts only a secondary press, leaving ordinary terminal mouse input alone", () => {
  const terminalMouse = vi.fn();
  input.addEventListener("mousedown", terminalMouse);
  const primary = new MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true });
  input.dispatchEvent(primary);
  expect(primary.defaultPrevented).toBe(false);
  expect(terminalMouse).toHaveBeenCalledOnce();
  const secondary = new MouseEvent("mousedown", { button: 2, bubbles: true, cancelable: true });
  input.dispatchEvent(secondary);
  expect(secondary.defaultPrevented).toBe(true);
  expect(terminalMouse).toHaveBeenCalledOnce();
});

const closeMenu = () => act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });

const entriesOf = () => [...document.querySelectorAll<HTMLElement>("[role=menuitem], [role=separator]")].map((entry) => entry.getAttribute("role") === "separator" ? "-" : entry.textContent);

it("offers Open in first, then a separator, over a file path link, with File manager and Default application", async () => {
  await open();
  expect(item("Open in")).toBeUndefined();
  closeMenu();
  controller.pathLinkAt.mockReturnValue({ path: "/r/a.ts", kind: "file" });
  await open();
  expect(controller.pathLinkAt).toHaveBeenLastCalledWith(30, 40);
  expect(entriesOf()).toEqual(["Open in", "-", "Copy", "Paste", "Select all"]);
  await act(async () => { item("Open in").click(); });
  expect(entriesOf().slice(-2)).toEqual(["File manager", "Default application"]);
  await choose("File manager");
  expect(controller.revealPathLink).toHaveBeenCalledExactlyOnceWith({ path: "/r/a.ts", kind: "file" });
  expect(controller.openPathLinkInDefaultApplication).not.toHaveBeenCalled();
});

it("opens a file path link in the default application from Open in", async () => {
  controller.pathLinkAt.mockReturnValue({ path: "/r/a.ts", kind: "file" });
  await open();
  await act(async () => { item("Open in").click(); });
  await choose("Default application");
  expect(controller.openPathLinkInDefaultApplication).toHaveBeenCalledExactlyOnceWith({ path: "/r/a.ts", kind: "file" });
});

it("offers a folder link and a file the system could launch File manager alone", async () => {
  for (const link of [{ path: "/r/dir", kind: "directory" }, { path: "/r/run.sh", kind: "file", viewerOnly: true }]) {
    controller.pathLinkAt.mockReturnValue(link);
    await open();
    await act(async () => { item("Open in").click(); });
    expect(entriesOf().slice(-1)).toEqual(["File manager"]);
    expect(item("Default application")).toBeUndefined();
    closeMenu();
    closeMenu();
  }
});

it("offers no Open in to a menu opened with the keyboard, whatever was hovered", async () => {
  controller.pathLinkAt.mockReturnValue({ path: "/r/a.ts", kind: "file" });
  await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true, cancelable: true })); });
  expect(item("Copy")).toBeDefined();
  expect(item("Open in")).toBeUndefined();
});

it.each([
  ["a remote window of the desktop application", "tauri", false],
  ["a browser at a loopback address, which may be an SSH forward to another machine", "browser", true],
  ["a browser at another address", "browser", false],
  ["a daemon whose locality is unknown", "tauri", undefined],
] as const)("offers no Open in in %s", async (_window, kind, local) => {
  platformKind = kind;
  isLocal = local;
  daemon = testDaemon({ isLocal });
  render();
  controller.pathLinkAt.mockReturnValue({ path: "/r/a.ts", kind: "file" });
  await open();
  expect(item("Copy")).toBeDefined();
  expect(item("Open in")).toBeUndefined();
});

it("focuses the terminal when the menu opens, and takes focus into the menu when it is right-clicked open again", async () => {
  const focusTerminal = vi.spyOn(controller, "focus");
  await open();
  expect(focusTerminal).toHaveBeenCalledOnce();
  // What the inert terminal does to the focus in a browser.
  await act(async () => { (document.activeElement as HTMLElement).blur(); });
  // The press lands on <body> and closes the menu, and the `contextmenu` event that follows opens it again; both are batched
  // here, where a browser flushes between them.
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 30, clientY: 40 });
  await act(async () => {
    document.body.dispatchEvent(new MouseEvent("mousedown", { button: 2, bubbles: true, cancelable: true }));
    input.dispatchEvent(event);
  });
  expect(event.defaultPrevented).toBe(true);
  // The menu itself, as a pointer-opened menu focuses it: the reopened content took focus anew.
  await vi.waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("menu"));
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  expect(document.querySelector("[role=menu]")).toBeNull();
});

describe("Quote", () => {
  beforeEach(() => {
    quoting = true;
    controller.selectedText = "quoted words";
    render();
  });

  it("is not offered where the terminal does not ask for it, as for a shell", async () => {
    quoting = false;
    render();
    await open();
    expect(entriesOf()).toEqual(["Copy", "Paste", "Select all"]);
    expect(item("Quote")).toBeUndefined();
  });

  it("sits between Paste and Select all, enabled over a selection in a session that can take it", async () => {
    await open();
    expect(entriesOf()).toEqual(["Copy", "Paste", "Quote", "Select all"]);
    expect(item("Quote").getAttribute("aria-disabled")).not.toBe("true");
    expect(controller.quoteBlock).toHaveBeenCalledWith("s-1");
  });

  it("quotes the selection into the session the menu was opened for", async () => {
    await open();
    await choose("Quote");
    expect(controller.quote).toHaveBeenCalledExactlyOnceWith("quoted words", "s-1");
    expect(clipboard!.readText).not.toHaveBeenCalled();
    expect(controller.paste).not.toHaveBeenCalled();
  });

  it("is disabled, with no reason, while nothing is selected, even where the program blocks it", async () => {
    controller.selectedText = "";
    controller.quoteBlock.mockReturnValue("program");
    await open();
    expect(item("Quote").getAttribute("aria-disabled")).toBe("true");
    await choose("Quote");
    expect(controller.quote).not.toHaveBeenCalled();
  });

  it("is disabled, with no reason, where the session takes no input", async () => {
    controller.quoteBlock.mockReturnValue("input");
    await open();
    expect(item("Quote").getAttribute("aria-disabled")).toBe("true");
    await choose("Quote");
    expect(controller.quote).not.toHaveBeenCalled();
  });

  it("is disabled, saying the program does not accept pasted lines, where the program has no bracketed paste", async () => {
    controller.quoteBlock.mockReturnValue("program");
    await open();
    expect(item("QuoteProgram not accepting pasted lines").getAttribute("aria-disabled")).toBe("true");
    await choose("QuoteProgram not accepting pasted lines");
    expect(controller.quote).not.toHaveBeenCalled();
  });

  it.each([
    ["input", "This session is not taking input now, so nothing was written to the input box."],
    ["program", "The program is not accepting pasted lines now, so nothing was written to the input box."],
  ] as const)("writes nothing, telling why, where the %s blocks it by the time the item is chosen", async (block, message) => {
    onTestFinished(acknowledgeAllAlerts);
    await open();
    controller.quoteBlock.mockReturnValue(block);
    await choose("Quote");
    expect(controller.quoteBlock).toHaveBeenLastCalledWith("s-1");
    expect(controller.quote).not.toHaveBeenCalled();
    expect(errorAlerts.getSnapshot()).toHaveLength(1);
    expect(errorAlerts.getSnapshot()[0]).toMatchObject({ title: messageText("en", "common.quoteFailed"), message });
  });

  it("is offered what the program last copied while the terminal has nothing selected", async () => {
    controller.selectedText = "";
    controller.programCopiedText = "program copy";
    await open();
    expect(item("Quote").getAttribute("aria-disabled")).not.toBe("true");
    await choose("Quote");
    expect(controller.quote).toHaveBeenCalledExactlyOnceWith("program copy", "s-1");
  });

  it("prefers the terminal's own selection to what the program copied", async () => {
    controller.programCopiedText = "program copy";
    await open();
    await choose("Quote");
    expect(controller.quote).toHaveBeenCalledExactlyOnceWith("quoted words", "s-1");
  });

  it("goes by what blocked it as the menu opened: asked again on a reopen, and not by a render in between", async () => {
    await open();
    controller.quoteBlock.mockReturnValue("program");
    // A render of the menu, as any state change of the pane makes.
    render();
    expect(item("Quote").getAttribute("aria-disabled")).not.toBe("true");
    await closeMenu();
    await open();
    expect(item("QuoteProgram not accepting pasted lines").getAttribute("aria-disabled")).toBe("true");
  });
});

describe("Quote with the message composer on", () => {
  const session = sessionOf("s-1", "c", "p", "Work", "idle");
  beforeEach(() => {
    sessionComposerEnabled.set(true);
    quoting = true;
    controller.selectedText = "first line\nsecond line";
    daemon = testDaemon({ isLocal, state: snapshotState({ sessions: [session], messageQueues: {} }) });
    render();
  });
  afterEach(() => sessionComposerEnabled.set(false));

  it("writes the block quote at the end of the session's composer text, not into the terminal's input", async () => {
    await open();
    await choose("Quote");
    expect(composerDraft(daemon.store, "s-1").text).toBe("> first line\n> second line\n");
    expect(controller.quote).not.toHaveBeenCalled();
  });

  it("puts focus in the composer after the menu closes so typing continues below the quote", async () => {
    fakeTimers();
    const field = editorField(mountHost(<SessionComposer session={session} />, { daemon }));
    await open();
    await choose("Quote");
    await settleFrames();
    expect(document.querySelector("[role=menu]")).toBeNull();
    expect(document.activeElement).toBe(field);
    insertInEditor(field, "My reply");
    expect(composerDraft(daemon.store, sessionId).text).toBe("> first line\n> second line\nMy reply");
  });

  it("stays offered where the terminal could not take the quote, since the composer takes it", async () => {
    controller.quoteBlock.mockReturnValue("program");
    await open();
    expect(item("Quote").getAttribute("aria-disabled")).not.toBe("true");
    await choose("Quote");
    expect(composerDraft(daemon.store, "s-1").text).toBe("> first line\n> second line\n");
    expect(errorAlerts.getSnapshot()).toEqual([]);
  });

  it("writes into the terminal's input as before where the daemon keeps no composer queue", async () => {
    daemon = testDaemon({ isLocal, state: snapshotState({ sessions: [session], messageQueues: null }) });
    render();
    await open();
    await choose("Quote");
    expect(controller.quote).toHaveBeenCalledExactlyOnceWith("first line\nsecond line", "s-1");
    expect(composerDraft(daemon.store, "s-1").text).toBe("");
  });
});
