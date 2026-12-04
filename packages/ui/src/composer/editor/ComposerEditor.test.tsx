// @vitest-environment jsdom
import { cursorCharLeft, cursorCharRight, deleteCharBackward, deleteCharForward, selectCharLeft, undo } from "@codemirror/commands";
import { Direction } from "@codemirror/view";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { sessionOf, snapshotState } from "../../fixtures/builders";
import { editApart, editorField, editorOf, setEditorSelection } from "../../test/composerEditor";
import { t } from "../../i18n/language";
import { fakeTimers, runOutTimers } from "../../test/clock";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { tokenMarker, type MentionChip, type PlacedAttachment, type PlacedPath } from "../draftSegments";
import { COMPOSER_CLIPBOARD_TYPE } from "./chips";
import { ComposerEditor, type ComposerEditorHandle } from "./ComposerEditor";

const file: MentionChip = { kind: "mention", mention: "file", label: "app.ts", content: "src/app.ts" };
const session: MentionChip = { kind: "mention", mention: "session", label: "Old title", content: "s2" };

/** The editor, its text held as a composer holds it: each edit becomes the value it is given back. */
function setUp(initial: string, { onKeyDown, attachments, onAttachPaths, clipboardOrigin }: { onKeyDown?: (event: KeyboardEvent) => boolean; attachments?: readonly PlacedAttachment[]; onAttachPaths?: (paths: readonly PlacedPath[]) => readonly PlacedAttachment[]; clipboardOrigin?: string } = {}) {
  const changes: string[] = [];
  const handle: { current: ComposerEditorHandle | null } = { current: null };
  function Held() {
    const [value, setValue] = useState(initial);
    return (
      <ComposerEditor
        ref={(current) => {
          handle.current = current;
        }}
        value={value}
        onChange={(text) => {
          changes.push(text);
          setValue(text);
        }}
        onKeyDown={onKeyDown}
        {...(attachments && { attachments })}
        {...(onAttachPaths && { onAttachPaths })}
        {...(clipboardOrigin !== undefined && { clipboardOrigin })}
        label="Message"
        placeholder="Write"
        height={80}
      />
    );
  }
  const daemon = testDaemon({ state: snapshotState({ sessions: [sessionOf("s2", "c", "p", "New title", "idle")] }) });
  const container = mountHost(<Held />, { daemon });
  const field = editorField(container);
  const view = editorOf(field);
  const run = (command: (target: typeof view) => boolean) => act(() => void command(view));
  return { container, field, view, changes, handle, run, text: () => view.state.doc.toString() };
}

/** The text a node shows: without what the editor adds only to measure the caret by (a list mark's strut, inline code's
 * edges), which takes no room and is hidden from assistive technology. */
function shownText(node: Node | null | undefined): string | null | undefined {
  if (!node) return node === null ? null : undefined;
  const copy = node.cloneNode(true) as Element;
  for (const measure of copy.querySelectorAll?.(".md-marker-strut, .md-edge") ?? []) measure.remove();
  return copy.textContent;
}

/** Fakes the clock the editor tells a focus change (a moment after it happens) and a composition's end by; called
 * before mounting. */
function fakeEditorClock(): void {
  fakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
}

/** Lets the editor tell what it tells a moment later: a focus change, a composition's end. */
function settle(): void {
  runOutTimers();
}

function clipboardEvent(type: "copy" | "cut" | "paste", data: Record<string, string> = {}) {
  const event = new Event(type, { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, "clipboardData", {
    value: { files: [], getData: (kind: string) => data[kind] ?? "", setData: (kind: string, value: string) => (data[kind] = value) },
  });
  return { event, data };
}

describe("the composer's editor", () => {
  it("shows a chip in a token's place by its short name, the text keeping the token's marker", () => {
    const { container, text } = setUp(`see ${tokenMarker(file)} now`);
    const chip = container.querySelector<HTMLElement>(".cm-chip [data-mention=file]");
    expect(chip?.textContent).toBe("app.ts");
    expect(text()).toBe(`see ${tokenMarker(file)} now`);
  });

  it("fades the edge of its scroller that hides text, through the shared fade", () => {
    const { container } = setUp("text");
    const scroller = container.querySelector<HTMLElement>(".cm-scroller");
    expect(scroller?.classList).toContain("scroll-shadow");
    expect(scroller?.classList).toContain("overflow-y-auto");
    expect(scroller?.getAttribute("data-scroll-shadow-mode")).toBe("auto");
  });

  it("shows a session chip by the session's title as it now reads", () => {
    const { container } = setUp(tokenMarker(session));
    expect(container.querySelector("[data-mention=session]")?.textContent).toBe("New title");
  });

  it("moves the caret over a chip, deletes it and selects it as one character", () => {
    const marked = `see ${tokenMarker(file)}`;
    const { field, run, text, view, changes } = setUp(marked);
    setEditorSelection(field, marked.length);
    run(cursorCharLeft);
    expect(view.state.selection.main.head).toBe("see ".length);
    setEditorSelection(field, marked.length);
    run(selectCharLeft);
    expect(view.state.selection.main.from).toBe("see ".length);
    setEditorSelection(field, marked.length);
    run(deleteCharBackward);
    expect(text()).toBe("see ");
    expect(changes.at(-1)).toBe("see ");
    setEditorSelection(field, 0);
    run(deleteCharForward);
    expect(text()).toBe("ee ");
  });

  it("undoes a chip put in its place, and one deleted, in one step each", () => {
    const { field, handle, run, text } = setUp("ask @Old");
    act(() => handle.current!.edit(`ask ${tokenMarker(session)} `, `ask ${tokenMarker(session)} `.length));
    expect(text()).toBe(`ask ${tokenMarker(session)} `);
    run(undo);
    expect(text()).toBe("ask @Old");
    act(() => handle.current!.edit(`ask ${tokenMarker(session)}`, `ask ${tokenMarker(session)}`.length));
    setEditorSelection(field, text().length);
    run(deleteCharBackward);
    expect(text()).toBe("ask ");
    run(undo);
    expect(text()).toBe(`ask ${tokenMarker(session)}`);
  });

  it("starts each session's text with a history of its own, so an undo never brings back another's", () => {
    const drafts: Record<string, string> = { a: "shared", b: "shared prefix" };
    let show: (session: string) => void = () => {};
    function Switching() {
      const [session, setSession] = useState("a");
      const [, rerender] = useState(0);
      show = setSession;
      return (
        <ComposerEditor
          value={drafts[session]!}
          historyKey={session}
          onChange={(text) => {
            drafts[session] = text;
            rerender((count) => count + 1);
          }}
          label="Message"
          height={80}
        />
      );
    }
    const container = mountHost(<Switching />, { daemon: testDaemon() });
    const field = editorField(container);
    const view = editorOf(field);
    setEditorSelection(field, "shared".length);
    act(() => view.dispatch({ changes: { from: "shared".length, insert: " typed" }, userEvent: "input.type" }));
    expect(view.state.doc.toString()).toBe("shared typed");
    act(() => show("b"));
    expect(view.state.doc.toString()).toBe("shared prefix");
    act(() => void undo(view));
    expect(view.state.doc.toString()).toBe("shared prefix");
    act(() => show("a"));
    act(() => void undo(view));
    expect(view.state.doc.toString()).toBe("shared typed");
  });

  it("keeps the user's edits undoable through a text given from outside, and starts afresh with a new history key", () => {
    const changes: string[] = [];
    let give: (value: string, key?: string) => void = () => {};
    function Given() {
      const [state, setState] = useState({ value: "", key: "s" });
      give = (value, key = state.key) => setState({ value, key });
      return (
        <ComposerEditor
          value={state.value}
          historyKey={state.key}
          onChange={(next) => {
            changes.push(next);
            setState((current) => ({ ...current, value: next }));
          }}
          label="Message"
          height={80}
        />
      );
    }
    const container = mountHost(<Given />, { daemon: testDaemon() });
    const view = editorOf(editorField(container));
    const field = editorField(container);
    const type = (from: number, insert: string, to = from) => editApart(field, from, insert, to);
    // A Quote, or a chip taken back, changes the text from outside: the user's own edit before it is still undone.
    type(0, "note");
    act(() => give("note\n> quoted"));
    act(() => void undo(view));
    expect(view.state.doc.toString()).toBe("\n> quoted");
    // A send empties the text under a new key: an undo has nothing of the sent text's to bring back.
    type(0, "hello world");
    type(5, "", 11);
    act(() => give("", "s 1"));
    changes.length = 0;
    act(() => void undo(view));
    expect(view.state.doc.toString()).toBe("");
    expect(changes).toEqual([]);
  });

  it("copies a chip as its full content in plain text, and pastes it back as a chip from its own copy", () => {
    const marked = `see ${tokenMarker(file)} now`;
    const { field, view, text } = setUp(marked);
    setEditorSelection(field, 0, marked.length);
    const copy = clipboardEvent("copy");
    act(() => void field.dispatchEvent(copy.event));
    expect(copy.event.defaultPrevented).toBe(true);
    expect(copy.data["text/plain"]).toBe("see src/app.ts now");
    expect(JSON.parse(copy.data[COMPOSER_CLIPBOARD_TYPE]!)).toEqual({ segments: [{ kind: "text", text: "see " }, file, { kind: "text", text: " now" }] });
    const cut = clipboardEvent("cut");
    act(() => void field.dispatchEvent(cut.event));
    expect(text()).toBe("");
    const paste = clipboardEvent("paste", { [COMPOSER_CLIPBOARD_TYPE]: copy.data[COMPOSER_CLIPBOARD_TYPE]!, "text/plain": "see src/app.ts now" });
    act(() => void field.dispatchEvent(paste.event));
    expect(text()).toBe(marked);
    expect(view.state.selection.main.head).toBe(marked.length);
  });

  it("copies an attachment chip by its path, and pastes it as an attachment of the draft it lands in", () => {
    const image: PlacedAttachment = { id: "a1", name: "shot.png", image: true, path: "/run/s/pasted/shot.png" };
    const waiting: PlacedAttachment = { id: "a2", name: "notes.md", image: false };
    const imageMarker = tokenMarker({ kind: "attachment", id: "a1" });
    const marked = `${imageMarker} and ${tokenMarker({ kind: "attachment", id: "a2" })}`;
    const source = setUp(marked, { attachments: [image, waiting] });
    setEditorSelection(source.field, 0, marked.length);
    const copy = clipboardEvent("copy");
    act(() => void source.field.dispatchEvent(copy.event));
    // One still on its way has no path to be pasted by.
    expect(JSON.parse(copy.data[COMPOSER_CLIPBOARD_TYPE]!)).toEqual({ segments: [{ kind: "image", path: image.path }, { kind: "text", text: " and " }] });
    const attached: PlacedPath[] = [];
    const target = setUp("", {
      onAttachPaths: (paths) => {
        attached.push(...paths);
        return paths.map((placed) => ({ id: "b1", name: "shot.png", image: placed.kind === "image", path: placed.path }));
      },
    });
    act(() => void target.field.dispatchEvent(clipboardEvent("paste", { [COMPOSER_CLIPBOARD_TYPE]: copy.data[COMPOSER_CLIPBOARD_TYPE]! }).event));
    expect(attached).toEqual([{ kind: "image", path: image.path }]);
    expect(target.text()).toBe(`${tokenMarker({ kind: "attachment", id: "b1" })} and `);
  });

  it("pastes chips copied where their paths do not hold (another daemon or host) as their plain text, attaching nothing", () => {
    const image: PlacedAttachment = { id: "a1", name: "shot.png", image: true, path: "/run/s/pasted/shot.png" };
    const marked = `${tokenMarker({ kind: "attachment", id: "a1" })} and ${tokenMarker(file)}`;
    const source = setUp(marked, { attachments: [image], clipboardOrigin: "daemon-a" });
    setEditorSelection(source.field, 0, marked.length);
    const copy = clipboardEvent("copy");
    act(() => void source.field.dispatchEvent(copy.event));
    expect(JSON.parse(copy.data[COMPOSER_CLIPBOARD_TYPE]!)).toMatchObject({ origin: "daemon-a" });
    const attached: PlacedPath[] = [];
    const onAttachPaths = (paths: readonly PlacedPath[]) => {
      attached.push(...paths);
      return paths.map((placed) => ({ id: "b1", name: "shot.png", image: true, path: placed.path }));
    };
    const elsewhere = setUp("", { onAttachPaths, clipboardOrigin: "daemon-b" });
    act(() => void elsewhere.field.dispatchEvent(clipboardEvent("paste", { [COMPOSER_CLIPBOARD_TYPE]: copy.data[COMPOSER_CLIPBOARD_TYPE]!, "text/plain": copy.data["text/plain"]! }).event));
    expect(attached).toEqual([]);
    expect(elsewhere.text()).toBe(copy.data["text/plain"]);
    // Data that names no origin (written by anything else) is not taken to hold where this editor's chips do.
    const unnamed = JSON.stringify({ segments: JSON.parse(copy.data[COMPOSER_CLIPBOARD_TYPE]!).segments });
    const named = setUp("", { onAttachPaths, clipboardOrigin: "daemon-a" });
    act(() => void named.field.dispatchEvent(clipboardEvent("paste", { [COMPOSER_CLIPBOARD_TYPE]: unnamed, "text/plain": copy.data["text/plain"]! }).event));
    expect(attached).toEqual([]);
    expect(named.text()).toBe(copy.data["text/plain"]);
    const same = setUp("", { onAttachPaths, clipboardOrigin: "daemon-a" });
    act(() => void same.field.dispatchEvent(clipboardEvent("paste", { [COMPOSER_CLIPBOARD_TYPE]: copy.data[COMPOSER_CLIPBOARD_TYPE]! }).event));
    expect(attached).toEqual([{ kind: "image", path: image.path }]);
  });

  it("reads a paste of chips by what they are, never by a window's marker numbers, and leaves data it cannot read to the editor", () => {
    const { field, text } = setUp("");
    // A marker in the data is text, not a chip: its number means nothing outside the window that gave it out.
    // A segment that is not whole (a mention with no label or content) is left out rather than drawn as a broken chip.
    const segments = [{ kind: "text", text: "a" }, { kind: "image", path: "/x.png" }, { kind: "future", value: 1 }, { kind: "mention", mention: "file" }, file];
    act(() => void field.dispatchEvent(clipboardEvent("paste", { [COMPOSER_CLIPBOARD_TYPE]: JSON.stringify({ segments }) }).event));
    // Without a draft to attach to, an image is left out.
    expect(text()).toBe(`a${tokenMarker(file)}`);
    const unreadable = clipboardEvent("paste", { [COMPOSER_CLIPBOARD_TYPE]: tokenMarker(file), "text/plain": "plain" });
    act(() => void field.dispatchEvent(unreadable.event));
    expect(text()).toBe(`a${tokenMarker(file)}plain`);
  });

  it("leaves plain text without chips to the editor's own copy", () => {
    const { field } = setUp("plain");
    setEditorSelection(field, 0, 5);
    const copy = clipboardEvent("copy");
    act(() => void field.dispatchEvent(copy.event));
    expect(copy.data[COMPOSER_CLIPBOARD_TYPE]).toBeUndefined();
  });

  it("starts a plain new line on Enter, and leaves a key an input method is composing with to the method", () => {
    const keys: string[] = [];
    const { field, text } = setUp("line", { onKeyDown: (event) => (keys.push(event.key), false) });
    setEditorSelection(field, 4);
    const composing = new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true });
    act(() => void field.dispatchEvent(composing));
    expect(composing.defaultPrevented).toBe(false);
    expect(text()).toBe("line");
    const committing = new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true });
    act(() => void field.dispatchEvent(committing));
    expect(text()).toBe("line");
    act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    expect(text()).toBe("line\n");
    expect(keys).toEqual(["Enter", "Enter", "Enter"]);
  });

  it("continues a Markdown list item or quote on a new line, and ends the list on an empty item", () => {
    const { field, view, text, run } = setUp("");
    const key = (name: string, init: KeyboardEventInit = {}) => act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init })));
    const at = (source: string, caret = source.length) => {
      act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: source } }));
      setEditorSelection(field, caret);
    };
    at("- one");
    key("Enter");
    expect(text()).toBe("- one\n- ");
    // An empty item ends the list, its mark taken away.
    key("Enter");
    expect(text()).toBe("- one\n");
    at("1. one\n2. two", "1. one".length);
    key("Enter", { shiftKey: true });
    expect(text()).toBe("1. one\n2. \n3. two");
    at("- [x] done");
    key("Enter");
    expect(text()).toBe("- [x] done\n- [ ] ");
    at("> quoted");
    key("Enter");
    expect(text()).toBe("> quoted\n> ");
    // A break inside an item continues it with the rest of its text.
    at("- one two", "- one".length);
    key("Enter");
    expect(text()).toBe("- one\n-  two");
    // One Backspace right after a continued, still empty mark takes it all away, back to the item's own indentation.
    at("- one");
    key("Enter");
    key("Backspace");
    expect(text()).toBe("- one\n");
    at("- one\n  - two");
    key("Enter");
    expect(text()).toBe("- one\n  - two\n  - ");
    key("Backspace");
    expect(text()).toBe("- one\n  - two\n  ");
    at("- [ ] task");
    key("Enter");
    key("Backspace");
    expect(text()).toBe("- [ ] task\n");
    at("> quoted");
    key("Enter");
    key("Backspace");
    expect(text()).toBe("> quoted\n");
    // Elsewhere Backspace deletes as ever: a character after a mark, and a dash that is code.
    at("- a");
    key("Backspace");
    expect(text()).toBe("- ");
    at("```\n- ");
    key("Backspace");
    expect(text()).toBe("```\n-");
    // One undo takes back a continued item whole.
    at("- one");
    key("Enter");
    run(undo);
    expect(text()).toBe("- one");
    // Plain text, and a key an input method is composing with, start no list.
    at("plain");
    key("Enter");
    expect(text()).toBe("plain\n");
    at("- one");
    key("Enter", { isComposing: true });
    expect(text()).toBe("- one");
  });

  describe("Tab in a list item", () => {
    const key = (view: ReturnType<typeof setUp>["view"], name: string, shift = false) => {
      const event = new KeyboardEvent("keydown", { key: name, keyCode: name === "Tab" ? 9 : 27, shiftKey: shift, bubbles: true, cancelable: true });
      act(() => void view.contentDOM.dispatchEvent(event));
      // A key not prevented is the browser's: Tab moves focus on.
      return event.defaultPrevented;
    };

    it("moves the item a level in under the item before it, its mark under that item's text, and Shift Tab back out", () => {
      const { view, field, text } = setUp("- a\n- b\n- c");
      setEditorSelection(field, "- a\n- b".length);
      expect(key(view, "Tab")).toBe(true);
      expect(text()).toBe("- a\n  - b\n- c");
      expect(view.state.selection.main.head).toBe("- a\n  - b".length);
      expect(key(view, "Tab", true)).toBe(true);
      expect(text()).toBe("- a\n- b\n- c");
      // One step to undo each.
      key(view, "Tab");
      act(() => void undo(view));
      expect(text()).toBe("- a\n- b\n- c");
    });

    it("takes the item's own lines and children with it, and leaves one with no item before it, or at the top, in place", () => {
      const { view, field, text } = setUp("- a\n- b\n  more\n  - child\n- c");
      setEditorSelection(field, "- a\n- b".length);
      key(view, "Tab");
      expect(text()).toBe("- a\n  - b\n    more\n    - child\n- c");
      setEditorSelection(field, 2);
      expect(key(view, "Tab")).toBe(true);
      expect(key(view, "Tab", true)).toBe(true);
      expect(text()).toBe("- a\n  - b\n    more\n    - child\n- c");
    });

    it("renumbers ordered lists, a nested one from 1, and indents by the width of the item's number", () => {
      const { view, field, text } = setUp("1. a\n2. b\n3. c\n4. d");
      setEditorSelection(field, "1. a\n2. b".length);
      key(view, "Tab");
      expect(text()).toBe("1. a\n   1. b\n2. c\n3. d");
      setEditorSelection(field, text().indexOf("c"));
      key(view, "Tab");
      expect(text()).toBe("1. a\n   1. b\n   2. c\n2. d");
      key(view, "Tab", true);
      expect(text()).toBe("1. a\n   1. b\n2. c\n3. d");
    });

    it("moves every item a selection touches, those in a row under the same item, and items in a quote", () => {
      const { view, field, text } = setUp("- a\n- b\n- c\n- d");
      setEditorSelection(field, "- a\n- ".length + 1, "- a\n- b\n- c".length);
      key(view, "Tab");
      expect(text()).toBe("- a\n  - b\n  - c\n- d");
      key(view, "Tab", true);
      expect(text()).toBe("- a\n- b\n- c\n- d");
      const quoted = setUp("> - a\n> - b");
      setEditorSelection(quoted.field, "> - a\n> - b".length);
      key(quoted.view, "Tab");
      expect(quoted.text()).toBe("> - a\n>   - b");
    });

    it("leaves Tab to move focus outside a list item, after Escape, to a key `onKeyDown` takes, and while composing", () => {
      const { view, field, text } = setUp("plain\n- a\n- b");
      setEditorSelection(field, 2);
      expect(key(view, "Tab")).toBe(false);
      expect(key(view, "Tab", true)).toBe(false);
      expect(text()).toBe("plain\n- a\n- b");
      // Escape, then Tab within the moment after it, moves focus out of a list item too.
      setEditorSelection(field, text().length);
      key(view, "Escape");
      expect(key(view, "Tab")).toBe(false);
      expect(text()).toBe("plain\n- a\n- b");
      // The picker's Tab picks its choice (`onKeyDown` takes it first).
      const picking = setUp("- a\n- b", { onKeyDown: (event) => event.key === "Tab" });
      setEditorSelection(picking.field, "- a\n- b".length);
      key(picking.view, "Tab");
      expect(picking.text()).toBe("- a\n- b");
      // A Tab an input method is composing with is the method's.
      const composing = new KeyboardEvent("keydown", { key: "Tab", keyCode: 229, isComposing: true, bubbles: true, cancelable: true });
      act(() => void picking.view.contentDOM.dispatchEvent(composing));
      expect(picking.text()).toBe("- a\n- b");
    });
  });

  it("gives a key it was handed first to `onKeyDown`, and does nothing more with one it takes", () => {
    const { field, text } = setUp("line", { onKeyDown: (event) => event.key === "Enter" });
    setEditorSelection(field, 4);
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    act(() => void field.dispatchEvent(enter));
    expect(text()).toBe("line");
    expect(enter.defaultPrevented).toBe(true);
  });

  it("renders Markdown with its marks hidden while the editor has no focus, the text unchanged", () => {
    const source = "# Title\n**bold** _it_ ~~gone~~ `code` [link](https://x.y)\n> quote\n- item\n```\nfenced\n```";
    const { field, text } = setUp(source);
    expect(text()).toBe(source);
    expect(shownText(field)).toBe("Titlebold it gone code linkquote•itemfenced");
    const classed = (name: string) => [...field.querySelectorAll(`.${name}`)].map((element) => shownText(element));
    expect(classed("md-h1")).toEqual(["Title"]);
    expect(classed("md-heading").join("")).toContain("Title");
    expect(classed("md-strong").join("")).toContain("bold");
    expect(classed("md-em").join("")).toContain("it");
    expect(classed("md-strike").join("")).toContain("gone");
    expect(classed("md-inline-code")).toEqual(["code"]);
    expect(classed("md-codeblock")).toEqual(["fenced"]);
    expect(classed("md-link").join("")).toContain("link");
    expect(classed("md-blockquote")).toEqual(["quote"]);
    expect(classed("md-mark")).toEqual([]);
  });

  it("shows an inline element's marks while the selection is in it or at its edge, a block's on its lines, a fenced block's fences while in it", () => {
    fakeEditorClock();
    const source = "# Title\n**bold** [link](https://x.y)\n```\nfenced\n```\nend";
    const { field, view, text } = setUp(source);
    view.focus();
    settle();
    const lines = () => [...field.querySelectorAll(".cm-line")].map((line) => shownText(line));
    setEditorSelection(field, source.indexOf("bold"));
    expect(lines()).toEqual(["Title", "**bold** link", "fenced", "end"]);
    expect([...field.querySelectorAll(".md-mark")].map((element) => shownText(element))).toEqual(["**", "**"]);
    setEditorSelection(field, source.indexOf("link"));
    expect(lines()).toEqual(["Title", "bold [link](https://x.y)", "fenced", "end"]);
    setEditorSelection(field, source.indexOf("fenced"));
    expect(lines()).toEqual(["Title", "bold link", "```", "fenced", "```", "end"]);
    // A selection reaching an element's edge shows its marks; a heading's show on its line.
    setEditorSelection(field, 0, source.indexOf("**bold"));
    expect(lines()).toEqual(["# Title", "**bold** link", "fenced", "end"]);
    view.contentDOM.blur();
    settle();
    expect(lines()).toEqual(["Title", "bold link", "fenced", "end"]);
    expect(text()).toBe(source);
  });

  it("marks inline code's outer edges outside its tint and the inside of its closing mark within it, rendered and shown", () => {
    fakeEditorClock();
    // The caret is measured by these: each edge position gets a box on the right side of the tint's padding.
    const source = "`ab` mid `cd`\nend";
    const { field, view } = setUp(source);
    const edges = () =>
      [...field.querySelectorAll<HTMLElement>(".cm-line")[0]!.querySelectorAll(".md-edge")].map(
        (edge) => `${view.posAtDOM(edge)}:${edge.closest(".md-inline-code") ? "in" : "out"}`,
      );
    const expected = ["0:out", "3:in", "4:out", "9:out", "12:in", "13:out"];
    expect(edges()).toEqual(expected);
    expect(shownText(field.querySelectorAll(".cm-line")[0]!)).toBe("ab mid cd");
    for (const edge of field.querySelectorAll(".md-edge")) expect([edge.getAttribute("aria-hidden"), edge.textContent]).toEqual(["true", "\u200b"]);
    view.focus();
    settle();
    setEditorSelection(field, source.length);
    expect(edges()).toEqual(expected);
    // The marks of the code the caret is at show; the other code on its line stays rendered.
    setEditorSelection(field, 13);
    expect(shownText(field.querySelectorAll(".cm-line")[0]!)).toBe("ab mid `cd`");
    expect(edges()).toEqual(expected);
    // The edges hold no text and take no position: the text and the caret's steps are the source's.
    cursorCharLeft(view);
    expect(view.state.selection.main.head).toBe(12);
  });

  it("renders an inline element as soon as the caret leaves it, the caret staying at its place in the text", () => {
    fakeEditorClock();
    const { field, view, text } = setUp("");
    view.focus();
    settle();
    const line = () => shownText(field.querySelector(".cm-line"));
    const type = (typed: string) => act(() => view.dispatch(view.state.replaceSelection(typed)));
    type("say **dadasd**");
    // At the closing mark's edge: shown.
    expect(line()).toBe("say **dadasd**");
    type(" on");
    expect(line()).toBe("say dadasd on");
    expect(view.state.selection.main.head).toBe("say **dadasd** on".length);
    // Back to its edge, shown again; into a nested element, both shown; the escape and the struck text, each by itself.
    setEditorSelection(field, "say **dadasd**".length);
    expect(line()).toBe("say **dadasd** on");
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "**a _b_ c** ~~d~~ \\*e" } }));
    setEditorSelection(field, text().indexOf("b"));
    expect(line()).toBe("**a _b_ c** d *e");
    setEditorSelection(field, text().indexOf("c"));
    expect(line()).toBe("**a b c** d *e");
    setEditorSelection(field, text().indexOf("d"));
    expect(line()).toBe("a b c ~~d~~ *e");
    setEditorSelection(field, text().indexOf("*e"));
    expect(line()).toBe("a b c d \\*e");
  });

  it("holds the rendering still while an input method composes, and renders once the composition ends", () => {
    fakeEditorClock();
    const { field, view } = setUp("**bold**");
    view.focus();
    settle();
    const line = () => shownText(field.querySelector(".cm-line"));
    setEditorSelection(field, "**bold**".length);
    expect(line()).toBe("**bold**");
    act(() => void view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
    // The composed text leaves the element, which would render without the composition.
    act(() => view.dispatch({ changes: { from: "**bold**".length, insert: " 字" }, selection: { anchor: "**bold** 字".length }, userEvent: "input.type.compose" }));
    expect(line()).toBe("**bold** 字");
    act(() => void view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "字" })));
    settle();
    expect(line()).toBe("bold 字");
  });

  it("tells nothing of a composition's end once the editor is gone", () => {
    fakeEditorClock();
    const { container, view } = setUp("text");
    act(() => void view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
    act(() => void view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "字" })));
    const dispatch = vi.spyOn(view, "dispatch");
    container.render(null);
    settle();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("adds no room around a rendered block, which stands apart only by the text's own blank lines", () => {
    const { field } = setUp("intro\n# Title\n\n- a\n> quote\n```\ncode\n```\nend");
    const lines = [...field.querySelectorAll<HTMLElement>(".cm-line")];
    expect(lines.map((line) => shownText(line))).toEqual(["intro", "Title", "", "•a", "quote", "code", "end"]);
    expect(lines.filter((line) => /md-space/u.test(line.className))).toEqual([]);
  });

  it("leaves a fenced block rendered with the caret on the line above or below it, and shows its fences once the caret is in it", () => {
    fakeEditorClock();
    const source = "before\n\n```\ncode\nmore\n```\nafter";
    const { field, view } = setUp(source);
    view.focus();
    settle();
    const lines = () => [...field.querySelectorAll(".cm-line")].map((line) => `${shownText(line)}${line.classList.contains("md-codeblock") ? "#" : ""}`);
    const rendered = ["before", "", "code#", "more#", "after"];
    setEditorSelection(field, "before\n".length);
    expect(lines()).toEqual(rendered);
    setEditorSelection(field, source.indexOf("after"));
    expect(lines()).toEqual(rendered);
    // The blank line holds none of the block: the hidden opening fence starts the block's own line, so a click on the
    // blank line lands on it, not in the block.
    expect(view.lineBlockAt("before\n".length)).toMatchObject({ from: "before\n".length, to: "before\n".length });
    expect(view.lineBlockAt(source.indexOf("after"))).toMatchObject({ from: source.indexOf("after"), to: source.length });
    const editing = ["before", "", "```#", "code#", "more#", "```#", "after"];
    setEditorSelection(field, source.indexOf("code"));
    expect(lines()).toEqual(editing);
    // Arrowing out of the block, onto the blank line, renders it again; arrowing back in shows the fences. (Line motion
    // needs layout, which the test has not; a step left from the fence's start is the same move.)
    setEditorSelection(field, source.indexOf("```"));
    act(() => void cursorCharLeft(view));
    expect(view.state.selection.main.head).toBe("before\n".length);
    expect(lines()).toEqual(rendered);
    act(() => void cursorCharRight(view));
    expect(lines()).toEqual(editing);
  });

  it("draws every list item's mark in one marker slot, the space after it taken in, a nested item at its level's indent", () => {
    fakeEditorClock();
    const source = "- [ ] open\n- [x] done\n- top\n  - nested\n    - deeper\n\n9. nine\n10. ten";
    const { field, view } = setUp(source);
    const lines = () => [...field.querySelectorAll<HTMLElement>(".cm-line")];
    const markers = () => lines().map((line) => {
      const marker = line.querySelector<HTMLElement>(".md-marker");
      return marker ? `${marker.className.replace("md-marker md-marker-", "")}:${shownText(marker)}|${shownText(line)!.slice(shownText(marker)!.length)}` : shownText(line);
    });
    expect(markers()).toEqual(["task:|open", "done:✓|done", "bullet:•|top", "bullet:•|nested", "bullet:•|deeper", "", "number:9.|nine", "number:10.|ten"]);
    // Each mark carries the digit its caret is measured by (`pnpm gallery:caret` checks the caret in WebKit), hidden.
    for (const marker of field.querySelectorAll(".md-marker")) expect(marker.querySelector(".md-marker-strut[aria-hidden=true]")?.textContent).toBe("0");
    // A task's box, which shows no text of its own, is named as done or not.
    const box = (line: number) => lines()[line]!.querySelector(".md-marker .md-task[role=img]");
    expect([box(0)?.className, box(0)?.getAttribute("aria-label")]).toEqual(["md-task", t("composer.task.open")]);
    expect([box(1)?.className, box(1)?.getAttribute("aria-label")]).toEqual(["md-task md-task-done", t("composer.task.done")]);
    expect(lines().map((line) => line.className.match(/md-indent-\d/u)?.[0] ?? "")).toEqual(["", "", "", "md-indent-1", "md-indent-2", "", "", ""]);
    // Drawn on the caret's line too, so the text does not move as the caret comes and goes.
    view.focus();
    settle();
    setEditorSelection(field, source.indexOf("nested"));
    expect(markers()[3]).toBe("bullet:•|nested");
    expect(lines()[3]!.className).toMatch(/md-indent-1/u);
    setEditorSelection(field, source.indexOf("done"));
    expect(markers()[1]).toBe("done:✓|done");
  });

  it("keeps the caret off a drawn list mark: to the item's text, or left past it to the line before", () => {
    fakeEditorClock();
    const source = "intro\n- [ ] task\n  - nested";
    const { field, view } = setUp(source);
    view.focus();
    settle();
    const head = () => view.state.selection.main.head;
    const left = () => act(() => view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", keyCode: 37, bubbles: true, cancelable: true })));
    // Put anywhere in the mark (a click on it, Home), the caret goes to the text after it.
    for (const position of [source.indexOf("- ["), source.indexOf("[ ]"), source.indexOf("] ")]) {
      setEditorSelection(field, position);
      expect(head()).toBe(source.indexOf("task"));
    }
    setEditorSelection(field, source.indexOf("  - nested"));
    expect(head()).toBe(source.indexOf("nested"));
    // Left from the text's start goes to the end of the line before, as from any line's start.
    left();
    expect(head()).toBe(source.indexOf("\n  - nested"));
    setEditorSelection(field, source.indexOf("task"));
    left();
    expect(head()).toBe("intro".length);
    // A selection may still start or end in it.
    setEditorSelection(field, 0, source.length);
    expect([view.state.selection.main.from, view.state.selection.main.to]).toEqual([0, source.length]);
  });

  it("takes the arrow toward a right-to-left line's start, Right, past a list mark to the line before", () => {
    fakeEditorClock();
    const source = "مقدمة\n- بند";
    const { field, view } = setUp(source);
    view.focus();
    settle();
    // The test has no layout to read a line's direction from.
    vi.spyOn(view, "textDirectionAt").mockReturnValue(Direction.RTL);
    const arrow = (key: string, keyCode: number) => act(() => view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key, keyCode, bubbles: true, cancelable: true })));
    setEditorSelection(field, source.indexOf("بند"));
    arrow("ArrowLeft", 37);
    expect(view.state.selection.main.head).not.toBe("مقدمة".length);
    setEditorSelection(field, source.indexOf("بند"));
    arrow("ArrowRight", 39);
    expect(view.state.selection.main.head).toBe("مقدمة".length);
  });

  it("gives each line its direction from its own text, and a fenced code block's lines left to right", () => {
    const { field } = setUp("שלום\nhello\n```\ncode\n```");
    expect([...field.querySelectorAll(".cm-line")].map((line) => line.getAttribute("dir"))).toEqual(["auto", "auto", "ltr"]);
  });

  it("takes a list item's direction from its text, which the mark's hidden measuring character does not decide", () => {
    const { field } = setUp("- مرحبا\n1. שלום\n- hello");
    // `dir="auto"` as the browser resolves it: from the first strong character, skipping what has a `dir` of its own;
    // the test has no layout to ask. Letters are strong, digits and marks are not.
    const resolved = (line: Element): string => {
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
        acceptNode: (node) => (node !== line && node instanceof Element && node.hasAttribute("dir") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
      });
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const strong = node.nodeType === Node.TEXT_NODE ? /\p{L}/u.exec(node.textContent ?? "")?.[0] : undefined;
        if (strong) return /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(strong) ? "rtl" : "ltr";
      }
      return "ltr";
    };
    const lines = [...field.querySelectorAll(".cm-line")];
    expect(lines.every((line) => line.getAttribute("dir") === "auto")).toBe(true);
    expect(lines.map(resolved)).toEqual(["rtl", "rtl", "ltr"]);
  });

  it("draws a list mark as soon as its space is typed, an empty item under a paragraph's line too, the line above plain", () => {
    fakeEditorClock();
    const { field, view, text } = setUp("intro");
    view.focus();
    settle();
    const lines = () => [...field.querySelectorAll<HTMLElement>(".cm-line")].map((line) => shownText(line));
    const type = (typed: string) => act(() => view.dispatch(view.state.replaceSelection(typed)));
    setEditorSelection(field, "intro".length);
    type("\n-");
    expect(lines()).toEqual(["intro", "-"]);
    // `- ` under a line of text is a heading's underline in Markdown, until the item has text.
    type(" ");
    expect(lines()).toEqual(["intro", "•"]);
    expect(field.querySelector(".md-h2")).toBeNull();
    expect(shownText(field.querySelector(".md-plain"))).toBe("intro");
    type("a");
    expect(lines()).toEqual(["intro", "•a"]);
    expect(text()).toBe("intro\n- a");
    // A number's mark the same; off the caret's line an empty mark is the text Markdown takes it for.
    type("\n1. ");
    expect(lines()).toEqual(["intro", "•a", "1."]);
    view.contentDOM.blur();
    settle();
    expect(lines()).toEqual(["intro", "•a", "1. "]);
    expect(text()).toBe("intro\n- a\n1. ");
  });

  it("sizes the marker slot so every mark sits 6px before its item's text, a two-digit number reaching out of its start", () => {
    const css = readFileSync(resolve(import.meta.dirname, "composerEditor.css"), "utf8").replace(/\/\*[\s\S]*?\*\//gu, "");
    expect(css).toMatch(/\.md-marker \{[^}]*display: inline-flex;[^}]*justify-content: flex-end;[^}]*align-items: center;[^}]*height: 28px;[^}]*vertical-align: top;[^}]*width: 20px;[^}]*padding-inline-end: 6px;/u);
    expect(css).toMatch(/\.md-marker-number \{[^}]*font-variant-numeric: tabular-nums;/u);
    expect(css).toMatch(/\.md-marker-strut \{[^}]*width: 0;[^}]*overflow: hidden;/u);
    expect(css).toMatch(/\.md-task \{[^}]*position: relative;[^}]*top: 1px;/u);
    for (const level of [1, 2, 3, 4]) expect(css).toMatch(new RegExp(`\\.md-indent-${level} \\{[^}]*padding-inline-start: ${20 * level}px;`, "u"));
  });

  it("sets inline code's text 4px inside its tint and the tint 2px off its neighbours, a rule across its line's middle", () => {
    const css = readFileSync(resolve(import.meta.dirname, "composerEditor.css"), "utf8").replace(/\/\*[\s\S]*?\*\//gu, "");
    // The backticks in the code's face too, so a caret anywhere inside the tint is the code's height.
    expect(css).toMatch(/\.md-inline-code \{[^}]*font-mono;[^}]*font-size: 0\.95em;[^}]*padding-inline: 4px;[^}]*margin-inline: 2px;/u);
    expect(css).toMatch(/\.md-inline-code \.md-code \{[^}]*font-size: inherit;/u);
    expect(css).toMatch(/\.md-hr \{[^}]*center \/ 100% 1px no-repeat;/u);
  });

  it("keeps a chip whole inside rendered Markdown, its label plain text, and renders the text around it", () => {
    const starred: MentionChip = { kind: "mention", mention: "file", label: "**a**_b_`c`.md", content: "x/**a**_b_`c`.md" };
    const { container, field, text } = setUp(`**bold ${tokenMarker(starred)} still** and \`code ${tokenMarker(file)}\``);
    const chip = container.querySelector<HTMLElement>(".cm-chip [data-mention=file]")!;
    expect(chip.textContent).toBe("**a**_b_`c`.md");
    expect(chip.querySelector("[class*=md-]")).toBeNull();
    expect(chip.closest("[class*=md-]")?.className ?? "").not.toMatch(/md-(code|em)/);
    expect([...field.querySelectorAll(".md-strong")].map((element) => shownText(element)).join("")).toContain("bold");
    expect([...field.querySelectorAll(".md-inline-code")].map((element) => shownText(element)).join("")).toContain("code");
    expect(field.querySelector(".md-inline-code .cm-chip")).toBeNull();
    expect(shownText(field)).toBe("bold **a**_b_`c`.md still and code app.ts");
    expect(text()).toBe(`**bold ${tokenMarker(starred)} still** and \`code ${tokenMarker(file)}\``);
  });

  // How tall the caret beside a chip is can only be measured in a browser with layout (checked in WebKit: as tall as the
  // text, 16.5px, before and after a chip at either end of a line); here, that the editor draws it, not the browser.
  it("draws its own caret, not the browser's, beside a chip as beside text", () => {
    const { container, field } = setUp(`- see ${tokenMarker(file)}`);
    setEditorSelection(field, `- see ${tokenMarker(file)}`.length);
    expect(container.querySelector(".cm-cursorLayer")).not.toBeNull();
  });

  // The drawn caret's clipping needs layout (checked in WebKit: at a line's start it sat 0.6px outside the scroller's
  // edge, so an empty line's caret all but vanished); here, that the scroller reaches past the text by what the content
  // is padded back.
  it("keeps the caret at a line's start inside what the editor's scroller shows", () => {
    const css = readFileSync(resolve(import.meta.dirname, "composerEditor.css"), "utf8").replace(/\/\*[\s\S]*?\*\//gu, "");
    expect(css).toMatch(/\.cm-scroller \{[^}]*margin-inline: -12px -2px;/u);
    // On the line's start and end sides, whichever way its text runs.
    expect(css).toMatch(/\.cm-content \{[^}]*padding-block: 0;[^}]*padding-inline: 12px 2px;/u);
  });

  it("is a multi-line text box named by its label", () => {
    const { field } = setUp("");
    expect(field.getAttribute("role")).toBe("textbox");
    expect(field.getAttribute("aria-multiline")).toBe("true");
    expect(field.getAttribute("aria-label")).toBe("Message");
  });
});
