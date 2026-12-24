// @vitest-environment jsdom
import { cursorCharLeft, cursorCharRight, deleteCharBackward, deleteCharForward, selectCharLeft, undo } from "@codemirror/commands";
import { Direction, EditorView } from "@codemirror/view";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, useState } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { sessionOf, snapshotState } from "../../fixtures/builders";
import { editApart, editorField, editorOf, setEditorSelection } from "../../test/composerEditor";
import { t } from "../../i18n/language";
import { fakeTimers, runOutTimers } from "../../test/clock";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { COMPOSER_MIN_HEIGHT, editorHeightOfRows } from "../composerHeight";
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

function focusedEditor(initial: string) {
  fakeEditorClock();
  const editor = setUp(initial);
  editor.view.focus();
  settle();
  return editor;
}

/** Each line's `[slot, indent]`: the digits' width its marker slot and its nested indent are widened by, empty where
 * not (`composerEditor.css`); the slot of a line with no mark drawn is `-`. */
function widenings(field: HTMLElement): [string, string][] {
  return [...field.querySelectorAll<HTMLElement>(".cm-line")].map((line) => [
    line.querySelector<HTMLElement>(".md-marker")?.style.getPropertyValue("--md-marker-wide") ?? "-",
    line.style.getPropertyValue("--md-indent-wide"),
  ]);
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

  describe("the caret when a text is appended from outside", () => {
    const quote = "> quoted\n";

    /** The editor starting from `initial`, with a way to give it another value as a Quote does. */
    function givenFrom(initial: string) {
      let give: (value: string) => void = () => {};
      function Given() {
        const [value, setValue] = useState(initial);
        give = setValue;
        return <ComposerEditor value={value} onChange={setValue} label="Message" height={80} />;
      }
      const container = mountHost(<Given />, { daemon: testDaemon() });
      const field = editorField(container);
      return { field, view: editorOf(field), give: (value: string) => act(() => give(value)) };
    }

    it("moves the caret of an empty text to the end of the text given, under the quote", () => {
      const { view, give } = givenFrom("");
      give(quote);
      expect(view.state.doc.toString()).toBe(quote);
      expect(view.state.selection.main.empty).toBe(true);
      expect(view.state.selection.main.head).toBe(quote.length);
    });

    it("keeps a caret at the end of a text at the end once something is appended", () => {
      const { field, view, give } = givenFrom("draft");
      setEditorSelection(field, 5);
      give(`draft\n${quote}`);
      expect(view.state.doc.toString()).toBe(`draft\n${quote}`);
      expect(view.state.selection.main.empty).toBe(true);
      expect(view.state.selection.main.head).toBe(`draft\n${quote}`.length);
    });

    it("does not move a caret in the middle of the text to its end", () => {
      const { field, view, give } = givenFrom("hello world");
      setEditorSelection(field, 5);
      give(`hello world\n${quote}`);
      expect(view.state.selection.main.empty).toBe(true);
      expect(view.state.selection.main.head).toBe(5);
    });

    it("does not collapse a selection that reaches the end of the text", () => {
      const { field, view, give } = givenFrom("hello world");
      setEditorSelection(field, 6, 11);
      give(`hello world\n${quote}`);
      expect(view.state.selection.main.empty).toBe(false);
      expect(view.state.selection.main.from).toBe(6);
    });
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
    // A line Markdown reads into the quote lazily, shown outside it, is not continued as the quote: the new line keeps
    // only the marks the line has.
    at("> quoted\nplain");
    key("Enter");
    expect(text()).toBe("> quoted\nplain\n");
    at("> quoted\nplain text", "> quoted\nplain".length);
    key("Enter");
    expect(text()).toBe("> quoted\nplain\n text");
    at("> > inner\n> outer");
    key("Enter");
    expect(text()).toBe("> > inner\n> outer\n> ");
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

  it("shows an inline element's marks while the selection is in it or at its edge, a fenced block's fences while in it", () => {
    const source = "# Title\n**bold** [link](https://x.y)\n```\nfenced\n```\nend";
    const { field, view, text } = focusedEditor(source);
    const lines = () => [...field.querySelectorAll(".cm-line")].map((line) => shownText(line));
    setEditorSelection(field, source.indexOf("bold"));
    expect(lines()).toEqual(["Title", "**bold** link", "fenced", "end"]);
    expect([...field.querySelectorAll(".md-mark")].map((element) => shownText(element))).toEqual(["**", "**"]);
    setEditorSelection(field, source.indexOf("link"));
    expect(lines()).toEqual(["Title", "bold [link](https://x.y)", "fenced", "end"]);
    setEditorSelection(field, source.indexOf("fenced"));
    expect(lines()).toEqual(["Title", "bold link", "```", "fenced", "```", "end"]);
    // A selection reaching an element's edge shows its marks; a heading's opening `#` stays hidden on its line.
    setEditorSelection(field, 0, source.indexOf("**bold"));
    expect(lines()).toEqual(["Title", "**bold** link", "fenced", "end"]);
    view.contentDOM.blur();
    settle();
    expect(lines()).toEqual(["Title", "bold link", "fenced", "end"]);
    expect(text()).toBe(source);
  });

  it("hides a quote's marks and a heading's opening `#`s once their space is typed, on the caret's line too, the text unchanged", () => {
    const { field, view, text } = focusedEditor("intro");
    const lines = () => [...field.querySelectorAll(".cm-line")].map((line) => shownText(line));
    const type = (typed: string) => act(() => view.dispatch(view.state.replaceSelection(typed)));
    setEditorSelection(field, "intro".length);
    // Before the space a lone `>` shows as typed; with it, the quote reads rendered, the mark gone.
    type("\n>");
    expect(lines()).toEqual(["intro", ">"]);
    type(" ");
    expect(lines()).toEqual(["intro", ""]);
    expect(field.querySelectorAll(".md-blockquote")).toHaveLength(1);
    type("quoted");
    expect(lines()).toEqual(["intro", "quoted"]);
    // A heading's `#` the same.
    type("\n\n#");
    expect(lines().at(-1)).toBe("#");
    type(" ");
    expect(lines().at(-1)).toBe("");
    type("Title");
    expect(lines().at(-1)).toBe("Title");
    expect(field.querySelectorAll(".md-h1")).toHaveLength(1);
    expect(text()).toBe("intro\n> quoted\n\n# Title");
  });

  it.each([
    ["a quote", "> a", "a"],
    ["nested quotes", "> > a", "a"],
    ["nested quotes with no space between", ">> a", "a"],
    ["a heading", "# Title", "Title"],
    ["a deeper heading", "### Title", "Title"],
    ["a `#` with no space after it", "#Title", "#Title"],
    ["a heading inside a quote", "> # Title", "Title"],
  ])("shows %s as %j on the caret's line, hidden marks and all", (_name, source, shown) => {
    const { field, text } = focusedEditor(source);
    setEditorSelection(field, source.length);
    expect(shownText([...field.querySelectorAll(".cm-line")].at(-1))).toBe(shown);
    expect(text()).toBe(source);
  });

  it("hides a list item's mark inside a quote, and shows a heading's closing `#`s, a setext underline and a rule on the lines the selection touches", () => {
    const source = "> - item\n\nTitle\n===\nx\n\n---\n## Head ##\ny";
    const { field, text } = focusedEditor(source);
    const lines = () => [...field.querySelectorAll(".cm-line")].map((line) => shownText(line));
    setEditorSelection(field, source.length);
    expect(lines()).toEqual(["•item", "", "Title", "x", "", "", "Head ", "y"]);
    // The underline's line appears while the selection is on it, and is gone elsewhere.
    setEditorSelection(field, source.indexOf("==="));
    expect(lines()).toEqual(["•item", "", "Title", "===", "x", "", "", "Head ", "y"]);
    setEditorSelection(field, source.indexOf("---"));
    expect(lines()).toEqual(["•item", "", "Title", "x", "", "---", "Head ", "y"]);
    setEditorSelection(field, source.indexOf("Head"));
    expect(lines()).toEqual(["•item", "", "Title", "x", "", "", "Head ##", "y"]);
    // A selection reaching into a heading's opening `#`s does not bring them back.
    setEditorSelection(field, source.indexOf("## Head"), source.indexOf("Head"));
    expect(lines()[6]).toBe("Head ##");
    setEditorSelection(field, 0, source.length);
    expect(lines()).toEqual(["•item", "", "Title", "===", "x", "", "---", "Head ##", "y"]);
    expect(text()).toBe(source);
  });

  it.each([
    ["a quote", "> a", [0, 1], 2],
    ["nested quotes", "> > a", [0, 1, 2, 3], 4],
    ["nested quotes with no space between", ">> a", [0, 1, 2], 3],
    ["a list item in a quote", "> - item", [0, 1, 2, 3], 4],
    ["a task in a quote", "> - [ ] item", [0, 1, 2, 3, 4, 5, 6, 7], 8],
    ["a heading", "## Title", [0, 1, 2], 3],
    ["a heading in a quote", "> # Title", [0, 1, 2, 3], 4],
    ["an indented quote", "  > a", [0, 1, 2, 3], 4],
    ["a quote with no space after its mark", ">a", [0], 1],
    ["a heading in a quote with no space after its mark", "># Title", [0, 1, 2], 3],
    ["a list item in a quote with no space after its mark", ">- item", [0, 1, 2], 3],
  ] as const)("keeps the caret off the marks of %s: put anywhere in them, it goes to the line's text", (_name, source, inside, start) => {
    const { field, view } = focusedEditor(`intro\n${source}`);
    const offset = "intro\n".length;
    for (const position of inside) {
      setEditorSelection(field, offset + position);
      expect(view.state.selection.main.head).toBe(offset + start);
    }
    // At the text's start and after it, a caret stays where it is.
    setEditorSelection(field, offset + start);
    expect(view.state.selection.main.head).toBe(offset + start);
    setEditorSelection(field, offset + source.length);
    expect(view.state.selection.main.head).toBe(offset + source.length);
    // A selection may still start or end in the marks.
    setEditorSelection(field, 0, offset + 1);
    expect([view.state.selection.main.from, view.state.selection.main.to]).toEqual([0, offset + 1]);
    setEditorSelection(field, offset + source.length, offset);
    expect([view.state.selection.main.anchor, view.state.selection.main.head]).toEqual([offset + source.length, offset]);
  });

  it("leaves a caret in a mark whose space is not yet typed, where it is", () => {
    const source = "intro\n>\n#";
    const { field, view } = focusedEditor(source);
    for (const position of [source.indexOf(">"), source.indexOf(">") + 1, source.indexOf("#"), source.length]) {
      setEditorSelection(field, position);
      expect(view.state.selection.main.head).toBe(position);
    }
  });

  it("moves a caret put on the marks' line by Home or a line up or down to the line's text", () => {
    const source = "plain\n> quoted\n## Title";
    const { field, view } = focusedEditor(source);
    const press = (key: string, keyCode: number) => act(() => view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key, keyCode, bubbles: true, cancelable: true })));
    setEditorSelection(field, source.indexOf("> quoted") + "> quoted".length);
    press("Home", 36);
    expect(view.state.selection.main.head).toBe(source.indexOf("quoted"));
    setEditorSelection(field, source.indexOf("## Title") + "## Title".length);
    press("Home", 36);
    expect(view.state.selection.main.head).toBe(source.indexOf("Title"));
  });

  it("takes Left from a quote's or heading's text start past its marks to the end of the line before", () => {
    const source = "intro\n> quoted\n## Title\n> - item";
    const { field, view } = focusedEditor(source);
    const head = () => view.state.selection.main.head;
    const left = () => act(() => view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", keyCode: 37, bubbles: true, cancelable: true })));
    for (const [text, before] of [["quoted", "intro"], ["Title", "intro\n> quoted"], ["item", "intro\n> quoted\n## Title"]] as const) {
      setEditorSelection(field, source.indexOf(text));
      left();
      expect(head()).toBe(before.length);
    }
    // Inside the text, Left moves one character as ever.
    setEditorSelection(field, source.indexOf("uoted"));
    left();
    expect(head()).toBe(source.indexOf("quoted"));
  });

  it("takes the arrow toward a right-to-left quote's start, Right, past its marks to the line before", () => {
    const source = "مقدمة\n> اقتباس";
    const { field, view } = focusedEditor(source);
    // The test has no layout to read a line's direction from.
    vi.spyOn(view, "textDirectionAt").mockReturnValue(Direction.RTL);
    setEditorSelection(field, source.indexOf("اقتباس"));
    act(() => view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", keyCode: 39, bubbles: true, cancelable: true })));
    expect(view.state.selection.main.head).toBe("مقدمة".length);
  });

  it.each([
    ["a heading", "# Title", "# ".length, "Title"],
    ["a deeper heading", "### Title", "### ".length, "Title"],
    ["an empty heading", "## ", "## ".length, ""],
    ["a closed heading", "# Title #", "# ".length, "Title #"],
  ])("takes %s's opening `#`s and space away on Backspace right after them, leaving a paragraph, in one undo step", (_name, source, caret, left) => {
    const { field, view, text, run } = focusedEditor(source);
    setEditorSelection(field, caret);
    act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })));
    expect(text()).toBe(left);
    expect(view.state.selection.main.head).toBe(0);
    expect(field.querySelector(".md-heading")).toBeNull();
    run(undo);
    expect(text()).toBe(source);
  });

  it("deletes a character as ever on Backspace elsewhere in a heading, from a selection, and where the `#` is code", () => {
    const { field, view, text } = focusedEditor("");
    const backspace = () => act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })));
    const at = (source: string, anchor: number, head = anchor) => {
      act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: source } }));
      setEditorSelection(field, anchor, head);
    };
    at("# Title", 5);
    backspace();
    expect(text()).toBe("# Tile");
    // A selection over the marks is deleted as a selection, not as the marks.
    at("# Title", 1, 4);
    backspace();
    expect(text()).toBe("#tle");
    at("```\n# ", "```\n# ".length);
    backspace();
    expect(text()).toBe("```\n#");
  });

  it("takes one level of quote marks away on Backspace at a quote line's text start", () => {
    const { field, view, text } = focusedEditor("> dasa");
    const backspace = () => act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })));
    setEditorSelection(field, 2);
    backspace();
    expect(text()).toBe("dasa");
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "> > dasa" } }));
    setEditorSelection(field, 4);
    backspace();
    expect(text()).toBe("> dasa");
  });

  it.each([
    ["> a\n> b", "> a\n> "],
    ["> a\n>b", "> a\n>"],
  ])("joins a quote's later line to the line before on Backspace at its text start, taking the marks and the line break away: %j", (source, caret) => {
    const { field, view, text } = focusedEditor(source);
    setEditorSelection(field, caret.length);
    act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })));
    expect(text()).toBe("> ab");
    expect(view.state.selection.main.head).toBe("> a".length);
  });

  it("continues a quote with no space after its mark on Enter, both lines quoted", () => {
    const { field, text } = focusedEditor(">dsa");
    setEditorSelection(field, ">dsa".length);
    act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
    // The new line carries the quote's mark on (CodeMirror's continuation, spaced as the line it continues is not).
    expect(text()).toMatch(/^>dsa\n> ?$/u);
    expect([...field.querySelectorAll<HTMLElement>(".cm-line")].map((line) => [line.classList.contains("md-blockquote"), shownText(line)])).toEqual([[true, "dsa"], [true, ""]]);
    expect(field.querySelector(".md-plain")).toBeNull();
  });

  it.each([
    ["a lone `>`", "intro\n\n>", ">"],
    ["a lone `>>`", "intro\n\n>>", ">>"],
    ["a lone `#`", "intro\n\n#", "#"],
    ["`#`s with no space after them", "intro\n\n###", "###"],
  ])("reads %s as typed plain text: no quote bar or heading size, the marks shown, with the caret on its line or off it", (_name, source, shown) => {
    fakeEditorClock();
    const { field, view, text } = setUp(source);
    const last = () => [...field.querySelectorAll<HTMLElement>(".cm-line")].at(-1)!;
    const check = () => {
      expect(shownText(last())).toBe(shown);
      expect(last().className).toBe("cm-line");
      expect(last().querySelector(".md-plain")?.textContent).toBe(shown);
    };
    check();
    view.focus();
    settle();
    setEditorSelection(field, source.length);
    check();
    setEditorSelection(field, 0);
    check();
    expect(field.querySelector("[class*=md-h]:not(.md-heading)")).toBeNull();
    expect(field.querySelector(".md-marker")).toBeNull();
    expect(text()).toBe(source);
  });

  it.each([
    ["text after it", "intro\n\n>text", "text", ""],
    ["a heading after it", "intro\n\n># Title", "Title", "md-h1"],
    ["a list item after it", "intro\n\n>- item", "\u2022item", ""],
    ["a list item it is in", "intro\n\n- >a", "\u2022a", ""],
  ])("renders a `>` with no space after it as the quote's mark, hidden, with %s", (_name, source, shown, heading) => {
    fakeEditorClock();
    const { field, view, text } = setUp(source);
    const check = () => {
      const lines = [...field.querySelectorAll<HTMLElement>(".cm-line")].slice(2);
      expect(shownText(lines[0])).toBe(shown);
      expect(lines.every((line) => line.classList.contains("md-blockquote"))).toBe(true);
      if (heading) expect(lines[0]!.classList.contains(heading)).toBe(true);
      expect(field.querySelector(".md-plain")).toBeNull();
    };
    check();
    view.focus();
    settle();
    setEditorSelection(field, source.length);
    check();
    expect(text()).toBe(source);
  });

  it("draws a `>` alone on a line after a quote's first as one of its blank lines, before and after a space is typed, the caret kept off it", () => {
    const { field, view, text } = focusedEditor("> a");
    const type = (typed: string) => act(() => view.dispatch(view.state.replaceSelection(typed)));
    const lines = () => [...field.querySelectorAll<HTMLElement>(".cm-line")].map((line) => [line.classList.contains("md-blockquote"), shownText(line)]);
    setEditorSelection(field, 3);
    type("\n>");
    expect(lines()).toEqual([[true, "a"], [true, ""]]);
    expect(field.querySelector(".md-plain")).toBeNull();
    // The caret put before the mark goes to the line's end.
    setEditorSelection(field, "> a\n".length);
    expect(view.state.selection.main.head).toBe("> a\n>".length);
    type(" ");
    expect(lines()).toEqual([[true, "a"], [true, ""]]);
    expect(field.querySelector(".md-plain")).toBeNull();
    expect(text()).toBe("> a\n> ");
  });

  it("keeps a quote's blank `>` line quoted when Backspace takes the empty quote line below it away", () => {
    const { field, text } = focusedEditor("> dsa\n>\n> ");
    setEditorSelection(field, text().length);
    act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })));
    expect(text()).toBe("> dsa\n>\n");
    const lines = [...field.querySelectorAll<HTMLElement>(".cm-line")].map((line) => [line.classList.contains("md-blockquote"), shownText(line)]);
    expect(lines.slice(0, 2)).toEqual([[true, "dsa"], [true, ""]]);
    expect(field.querySelector(".md-plain")).toBeNull();
  });

  it.each([
    ["a `>` with no space above a paragraph", ">dsa\nCheck the port", [[true, "dsa"], [false, "Check the port"]]],
    ["a `>` with no space above a paragraph of several lines", ">dsa\nCheck\nthe port", [[true, "dsa"], [false, "Check"], [false, "the port"]]],
    ["a `>` with no space after a quoted line", "> a\n>b\nlazy", [[true, "a"], [true, "b"], [false, "lazy"]]],
    ["a spaced quote above a paragraph", "> dsa\nCheck the port", [[true, "dsa"], [false, "Check the port"]]],
    ["a spaced quote above a paragraph of several lines", "> dsa\nCheck\nthe port", [[true, "dsa"], [false, "Check"], [false, "the port"]]],
  ])("draws the lazy lines after %s as ordinary lines, outside the quote and not as plain text", (_name, source, expected) => {
    fakeEditorClock();
    const { field, view, text } = setUp(source);
    const lines = () => [...field.querySelectorAll<HTMLElement>(".cm-line")];
    const check = () => {
      expect(lines().map((line) => [line.classList.contains("md-blockquote"), shownText(line)])).toEqual(expected);
      expect(field.querySelector(".md-plain")).toBeNull();
      expect(field.querySelector(".md-quote")).toBeNull();
    };
    check();
    view.focus();
    settle();
    setEditorSelection(field, 0);
    check();
    setEditorSelection(field, source.length);
    check();
    expect(text()).toBe(source);
  });

  it("colors a plain `>` or `#` as the text and weights the plain text normal, through the stylesheet", () => {
    const css = readFileSync(resolve(import.meta.dirname, "composerEditor.css"), "utf8").replace(/\/\*[\s\S]*?\*\//gu, "");
    expect(css).toMatch(/\.composer-editor \.md-plain \.md-mark:not\(\.md-link\),\s*\.composer-editor \.md-plain > \.md-heading\.md-mark \{[^}]*color: inherit;/u);
    expect(css).toMatch(/\.composer-editor \.md-plain,[^{]*\{[^}]*font-weight: normal;/u);
  });

  it("draws a lone `>` the quote goes on past as a blank line of the quote, its mark hidden and the caret kept off it", () => {
    const source = "> a\n>\n> b";
    const { field, view, text } = focusedEditor(source);
    const lines = () => [...field.querySelectorAll<HTMLElement>(".cm-line")].map((line) => [line.classList.contains("md-blockquote"), shownText(line)]);
    const check = () => {
      expect(lines()).toEqual([[true, "a"], [true, ""], [true, "b"]]);
      expect(field.querySelector(".md-plain")).toBeNull();
    };
    setEditorSelection(field, source.length);
    check();
    // The caret put at the marks' start goes to the line's end.
    const mark = source.indexOf("\n>\n") + 1;
    setEditorSelection(field, mark);
    expect(view.state.selection.main.head).toBe(mark + 1);
    check();
    view.contentDOM.blur();
    settle();
    check();
    expect(text()).toBe(source);
  });

  it.each([
    ["an unspaced quote after a list mark, its lazy line outside the quote", "intro\n\n- >a\nlazy", [[true, "•a", null], [false, "lazy", null]]],
    ["a lone `>` after a quote's `>`, which starts its own quote", "intro\n\n> >", [[true, ">", ">"]]],
    ["an unspaced quote in a spaced one", "intro\n\n> >a", [[true, "a", null]]],
  ])("reads each quote line by its own `>`: %s", (_name, source, expected) => {
    const { field } = focusedEditor(source);
    const lines = () => [...field.querySelectorAll<HTMLElement>(".cm-line")].slice(2).map((line) => [line.classList.contains("md-blockquote"), shownText(line), line.querySelector(".md-plain")?.textContent ?? null]);
    expect(lines()).toEqual(expected);
    setEditorSelection(field, source.length);
    expect(lines()).toEqual(expected);
  });

  it.each([
    ["one quote", "> a", [""]],
    ["two quotes with a space between", "> > a", ["md-quote-depth-2"]],
    ["two quotes with no space between", ">> a", ["md-quote-depth-2"]],
    ["three quotes", "> > > a", ["md-quote-depth-3"]],
    ["more than three quotes", "> > > > > a", ["md-quote-depth-3"]],
    ["a deeper quote after a single-level line", "> a\n> > b", ["", "md-quote-depth-2"]],
    ["an unspaced quote inside a quote", "> >a", ["md-quote-depth-2"]],
    ["an unspaced quote", ">a", [""]],
    ["an unspaced quote in a list item", "- >a", [""]],
    ["an unspaced quote in a list item, its lazy line outside the quote", "- >a\nlazy", ["", null]],
    ["a spaced quote, its lazy line outside the quote", "> a\nlazy", ["", null]],
    ["a nested quote, its lazy line outside every quote", "> > a\nlazy", ["md-quote-depth-2", null]],
    ["a nested quote, a line with only the outer mark in the outer quote", "> > a\n> b", ["md-quote-depth-2", ""]],
    ["a nested quote's line with only the outer mark, then a line with both", "> > a\n> b\n> > c", ["md-quote-depth-2", "", "md-quote-depth-2"]],
    ["marks alone on the quote's first line, read as plain text", ">>", [null]],
  ])("draws a rule per level of nested quotes, as the line class for %s", (_name, source, depth) => {
    fakeEditorClock();
    const { field, view } = setUp(`intro\n\n${source}`);
    const lines = () => [...field.querySelectorAll<HTMLElement>(".cm-line")].slice(2);
    const check = () => {
      expect(lines().map((line) => line.className.match(/md-quote-depth-\d/gu)?.join(" ") ?? "")).toEqual(depth.map((name) => name ?? ""));
      // A quoted line is quoted at every depth; one read as plain text has no rule.
      expect(lines().map((line) => line.classList.contains("md-blockquote"))).toEqual(depth.map((name) => name !== null));
    };
    check();
    view.focus();
    settle();
    setEditorSelection(field, 0);
    check();
    setEditorSelection(field, "intro\n\n".length + source.length);
    check();
  });

  it("draws the extra rules of a nested quote and its extra room through the stylesheet, mirrored in right-to-left lines", () => {
    const css = readFileSync(resolve(import.meta.dirname, "composerEditor.css"), "utf8").replace(/\/\*[\s\S]*?\*\//gu, "");
    expect(css).toMatch(/\.md-quote-depth-2 \{[^}]*background-image: [^;]+;[^}]*background-position: left 8px top 0;[^}]*padding-inline-start: 19px;/u);
    expect(css).toMatch(/\.md-quote-depth-3 \{[^}]*background-image: [^;]+,[^;]+;[^}]*left 8px top 0,\s*left 19px top 0;[^}]*padding-inline-start: 30px;/u);
    expect(css).toMatch(/\.md-quote-depth-2:dir\(rtl\) \{[^}]*background-position: right 8px top 0;/u);
    expect(css).toMatch(/\.md-quote-depth-3:dir\(rtl\) \{[^}]*right 8px top 0,\s*right 19px top 0;/u);
  });

  it.each([
    ["a nested `>` with no space yet", "> a\n>>", [[true, "a", null, ""], [true, ">", ">", ""]]],
    ["a nested `>` with text and no space", "> a\n>>dsa", [[true, "a", null, ""], [true, "dsa", null, "md-quote-depth-2"]]],
    ["a nested quote once its space is typed", "> a\n>> ", [[true, "a", null, ""], [true, "", null, "md-quote-depth-2"]]],
    ["a nested `>` alone on a line the quote goes on past", "> a\n>>\n> b", [[true, "a", null, ""], [true, ">", ">", ""], [true, "b", null, ""]]],
  ])("keeps the outer quote's bar and hides its `>` where a nested `>` is typed on a later line: %s", (_name, source, expected) => {
    fakeEditorClock();
    const { field, view, text } = setUp(source);
    const lines = () => [...field.querySelectorAll<HTMLElement>(".cm-line")].map((line) => [line.classList.contains("md-blockquote"), shownText(line), line.querySelector(".md-plain")?.textContent ?? null, line.className.match(/md-quote-depth-\d/u)?.[0] ?? ""]);
    expect(lines()).toEqual(expected);
    view.focus();
    settle();
    setEditorSelection(field, source.length);
    expect(lines()).toEqual(expected);
    setEditorSelection(field, 0);
    expect(lines()).toEqual(expected);
    expect(text()).toBe(source);
  });

  it("turns a nested `>` typed on a quote's later line into a nested quote as text follows it, the line staying the quote's all along", () => {
    const { field, view } = focusedEditor("> dasd\n");
    const type = (typed: string) => act(() => view.dispatch(view.state.replaceSelection(typed)));
    const last = () => {
      const line = [...field.querySelectorAll<HTMLElement>(".cm-line")].at(-1)!;
      return [line.classList.contains("md-blockquote"), shownText(line), line.className.match(/md-quote-depth-\d/u)?.[0] ?? ""];
    };
    setEditorSelection(field, "> dasd\n".length);
    type(">>");
    expect(last()).toEqual([true, ">", ""]);
    // The text after it makes the nested quote at once, as CommonMark reads it.
    type("dsa");
    expect(last()).toEqual([true, "dsa", "md-quote-depth-2"]);
    act(() => view.dispatch({ changes: { from: "> dasd\n>>".length, insert: " " } }));
    expect(last()).toEqual([true, "dsa", "md-quote-depth-2"]);
  });

  it.each([
    ["a quote", "> ```\n> code\n> ```", ""],
    ["nested quotes", "> > ```\n> > code\n> > ```", " md-quote-depth-2"],
  ])("hides the marks of %s on the lines of a fenced block in it, and its fences with the caret outside the block", (_name, quoted, depth) => {
    const source = `before\n\n${quoted}\nafter`;
    const { field, text } = focusedEditor(source);
    const lines = () => [...field.querySelectorAll<HTMLElement>(".cm-line")].map((line) => [line.className, shownText(line)]);
    setEditorSelection(field, 0);
    expect(lines()).toEqual([["cm-line", "before"], ["cm-line", ""], [`cm-line md-blockquote md-codeblock md-codeblock-first md-codeblock-last${depth}`, "code"], ["cm-line", "after"]]);
    // In the block the fences show, their quote marks hidden as the code's are.
    setEditorSelection(field, source.indexOf("code"));
    expect(lines()).toEqual([
      ["cm-line", "before"],
      ["cm-line", ""],
      [`cm-line md-blockquote md-codeblock md-codeblock-first${depth}`, "```"],
      [`cm-line md-blockquote md-codeblock${depth}`, "code"],
      [`cm-line md-blockquote md-codeblock md-codeblock-last${depth}`, "```"],
      ["cm-line", "after"],
    ]);
    expect(text()).toBe(source);
  });

  it("takes Backspace at the first code line's text start in a quoted fenced block to the end of the opening fence, the text unchanged", () => {
    const source = "> ```\n> code\n> ```";
    const { field, view, text } = focusedEditor(source);
    setEditorSelection(field, source.indexOf("code"));
    act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })));
    expect(text()).toBe(source);
    expect(view.state.selection.main.head).toBe("> ```".length);
  });

  it("joins a later code line of a quoted fenced block to the line before on Backspace at its text start", () => {
    const source = "> ```\n> a\n> b\n> ```";
    const { field, view, text } = focusedEditor(source);
    setEditorSelection(field, source.indexOf("b"));
    act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })));
    expect(text()).toBe("> ```\n> ab\n> ```");
    expect(view.state.selection.main.head).toBe("> ```\n> a".length);
  });

  it("shows a last line `> ```` of an unclosed fenced block as code, not as a closing fence, with the caret outside the block", () => {
    const source = "before\n\n```\ncode\n> ```";
    const { field } = focusedEditor(source);
    setEditorSelection(field, 0);
    const last = [...field.querySelectorAll<HTMLElement>(".cm-line")].at(-1)!;
    expect(shownText(last)).toBe("> ```");
    expect(last.classList.contains("md-codeblock")).toBe(true);
    expect(last.classList.contains("md-codeblock-last")).toBe(true);
  });

  it.each([
    ["`>> `", ">> ", "> "],
    ["`> > `", "> > ", "> "],
    ["`>>`", ">>", "> "],
    ["`> > > `", "> > > ", "> > "],
  ])("takes only the innermost mark and what follows it away on Backspace at the end of an empty nested quote line %s", (_name, line, once) => {
    const source = `> dsa\n${line}`;
    const { field, view, text } = focusedEditor(source);
    setEditorSelection(field, source.length);
    act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })));
    expect(text()).toBe(`> dsa\n${once}`);
    expect(view.state.selection.main.head).toBe(text().length);
  });

  it.each([
    ["a nested quote's only character", "> a\n>>d", "> a\n>> ", "md-quote-depth-2"],
    ["a quote's only character", ">d", "> ", ""],
    ["a quote's only emoji", ">\u{1F600}", "> ", ""],
    ["a quote's only character in a list item", "- >d", "- > ", ""],
  ])("keeps the quote as an empty quote on Backspace after %s typed with no space after its mark, a space put in the character's place", (_name, source, left, depth) => {
    const { field, view, text } = focusedEditor(source);
    setEditorSelection(field, source.length);
    act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })));
    expect(text()).toBe(left);
    expect(view.state.selection.main.head).toBe(left.length);
    const line = [...field.querySelectorAll<HTMLElement>(".cm-line")].at(-1)!;
    expect(line.classList.contains("md-blockquote")).toBe(true);
    expect(line.className.match(/md-quote-depth-\d/u)?.[0] ?? "").toBe(depth);
    expect(field.querySelector(".md-plain")).toBeNull();
  });

  it("takes `>>dsa` down as `>> dsa` goes: an empty nested quote, the outer blank line, then out of the quote", () => {
    const source = "> a\n>>dsa";
    const { field, text } = focusedEditor(source);
    setEditorSelection(field, source.length);
    for (const left of ["> a\n>>ds", "> a\n>>d", "> a\n>> ", "> a\n> ", "> a\n"]) {
      act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })));
      expect(text()).toBe(left);
    }
  });

  it.each([
    ["`>>dsa` down to nothing", ">>dsa", [[">>ds", "md-quote-depth-2"], [">>d", "md-quote-depth-2"], [">> ", "md-quote-depth-2"], ["> ", ""], ["", null]]],
    ["`>> ` down to nothing", ">> ", [["> ", ""], ["", null]]],
    ["`- >>d` down to nothing", "- >>d", [["- >> ", "md-quote-depth-2"], ["- > ", ""], ["- ", null], ["", null]]],
  ])("keeps the quote's bar at each Backspace on a first line: %s", (_name, source, steps) => {
    const { field, text } = focusedEditor(source);
    setEditorSelection(field, source.length);
    for (const [left, depth] of steps) {
      act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })));
      expect(text()).toBe(left);
      if (depth === null) continue;
      const line = [...field.querySelectorAll<HTMLElement>(".cm-line")].at(-1)!;
      expect(line.classList.contains("md-blockquote")).toBe(true);
      expect(line.className.match(/md-quote-depth-\d/u)?.[0] ?? "").toBe(depth);
      expect(field.querySelector(".md-plain")).toBeNull();
    }
  });

  it("deletes a character after a quote's spaced mark as ever on Backspace", () => {
    const { field, text } = focusedEditor("> d");
    setEditorSelection(field, text().length);
    act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })));
    expect(text()).toBe("> ");
  });

  it("takes an empty nested quote line down to the quote's blank line and out of the quote, one Backspace each", () => {
    const source = "> dsa\n>> ";
    const { field, text } = focusedEditor(source);
    const backspace = () => act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })));
    const last = () => {
      const element = [...field.querySelectorAll<HTMLElement>(".cm-line")].at(-1)!;
      return [element.classList.contains("md-blockquote"), shownText(element), element.className.match(/md-quote-depth-\d/u)?.[0] ?? ""];
    };
    setEditorSelection(field, source.length);
    expect(last()).toEqual([true, "", "md-quote-depth-2"]);
    backspace();
    expect(text()).toBe("> dsa\n> ");
    // The quote's blank line: still the quote's, its `>` hidden.
    expect(last()).toEqual([true, "", ""]);
    backspace();
    expect(text()).toBe("> dsa\n");
    expect(last()).toEqual([false, "", ""]);
  });

  it.each([
    ["a fenced block's code line", "```\n> > \n```", "```\n> >\n```", "```\n> > ".length],
    ["an indented code line", "    > > ", "    > >", "    > > ".length],
  ])("deletes one character on Backspace at the end of %s that only looks like quote marks", (_name, source, left, caret) => {
    const { field, view, text } = focusedEditor(source);
    setEditorSelection(field, caret);
    act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })));
    expect(text()).toBe(left);
    expect(view.state.selection.main.head).toBe(caret - 1);
  });

  it.each([
    ["right after a code line's own `> `", "> ```\n> a\n> > foo\n> ```", "> ```\n> a\n> > ".length, "> ```\n> a\n> >foo\n> ```"],
    ["at the end of a code line holding only its own `> `", "> ```\n> a\n> > \n> ```", "> ```\n> a\n> > ".length, "> ```\n> a\n> >\n> ```"],
  ])("deletes one character on Backspace %s in a quoted fenced block, joining nothing", (_name, source, caret, left) => {
    const { field, view, text } = focusedEditor(source);
    setEditorSelection(field, caret);
    act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })));
    expect(text()).toBe(left);
    expect(view.state.selection.main.head).toBe(caret - 1);
  });

  it("takes an empty code line of a quoted fenced block away on Backspace as any quoted code line, and goes to the fence's end from the first", () => {
    const { field, view, text } = focusedEditor("> ```\n> a\n> \n> ```");
    const backspace = () => act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })));
    setEditorSelection(field, "> ```\n> a\n> ".length);
    backspace();
    expect(text()).toBe("> ```\n> a\n> ```");
    expect(view.state.selection.main.head).toBe("> ```\n> a".length);
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "> ```\n> \n> ```" } }));
    setEditorSelection(field, "> ```\n> ".length);
    backspace();
    expect(text()).toBe("> ```\n> \n> ```");
    expect(view.state.selection.main.head).toBe("> ```".length);
  });

  it("takes one quote level away per Backspace inside a list item, then the empty item's mark, and all of a list item's marks in a quote at once", () => {
    const { field, view, text } = focusedEditor("- > > ");
    const backspace = () => act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })));
    setEditorSelection(field, text().length);
    for (const left of ["- > ", "- ", ""]) {
      backspace();
      expect(text()).toBe(left);
    }
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "> - " }, selection: { anchor: "> - ".length } }));
    backspace();
    expect(text()).toBe("");
  });

  it("takes a blank quote line away on Backspace at the text start of the quote line after it, keeping the line quoted", () => {
    const source = "> a\n>\n> b";
    const { field, view, text } = focusedEditor(source);
    setEditorSelection(field, source.indexOf("b"));
    act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })));
    expect(text()).toBe("> a\n> b");
    expect(view.state.selection.main.head).toBe("> a\n> ".length);
    expect([...field.querySelectorAll<HTMLElement>(".cm-line")].map((line) => [line.classList.contains("md-blockquote"), shownText(line)])).toEqual([[true, "a"], [true, "b"]]);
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
    const { field, view, text } = focusedEditor("");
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

  it("finishes composing immediately before an image without losing the text or the image", async () => {
    fakeEditorClock();
    const image = { id: "a1", name: "shot.png", image: true, path: "/run/s/pasted/shot.png" };
    const marker = tokenMarker({ kind: "attachment", id: image.id });
    const { field, view, text } = setUp(`${marker} after`, { attachments: [image] });
    view.focus();
    settle();
    // A real input method writes to the DOM. CodeMirror preserves that text node during composition and can
    // rebuild the adjacent widget each time it updates the view.
    act(() => void field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
    await act(async () => {
      const composed = document.createTextNode("字");
      field.querySelector(".cm-line")!.prepend(composed);
      document.getSelection()!.collapse(composed, composed.length);
    });
    act(() => void field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "字" })));
    settle();
    expect(text()).toBe(`字${marker} after`);
    expect(view.state.selection.main.head).toBe(1);
    expect(field.querySelector('[data-attachment-chip="image"]')?.textContent).toBe(image.path);
  });

  it("holds the rendering still while an input method composes, and renders once the composition ends", () => {
    const { field, view } = focusedEditor("**bold**");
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
    const source = "before\n\n```\ncode\nmore\n```\nafter";
    const { field, view } = focusedEditor(source);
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

  it.each<[string, string, [string, string][]]>([
    ["no list of one- and two-digit numbers or of bullets", "9. a\n10. b\n\n- c\n  - d", [["", ""], ["", ""], ["-", ""], ["", ""], ["", ""]]],
    ["every item of a list reaching three digits, alike", "99. a\n100. b", [["1", ""], ["1", ""]]],
    ["a list reaching four digits by two", "999. a\n1000. b", [["2", ""], ["2", ""]]],
    ["only the list that holds the long number, of two", "100. a\n\ntext\n\n1. b", [["1", ""], ["-", ""], ["-", ""], ["-", ""], ["", ""]]],
    ["no list by the number of a task, whose box is drawn instead", "99. a\n100. [ ] b", [["", ""], ["", ""]]],
    ["no list by a number with no space typed after it yet, not drawn as a mark", "1. a\n100.", [["", ""], ["-", ""]]],
    ["a task's box in a list another number widens", "1. [ ] a\n100. b", [["1", ""], ["1", ""]]],
    ["nested items' indents by the lists around them, not their own", "100. a\n     - b\n       1. c\n       1000. d\n             - e", [["1", ""], ["", "1"], ["2", "1"], ["2", "1"], ["", "3"]]],
  ])("widens %s", (_case, source, expected) => {
    const { field } = setUp(source);
    expect(widenings(field)).toEqual(expected);
  });

  it("widens a list as a long number is typed into it, and narrows it again as the number is taken out", () => {
    const source = "1. a\n   - b\n2. c";
    const { field, view } = setUp(source);
    const narrow = [["", ""], ["", ""], ["", ""]];
    expect(widenings(field)).toEqual(narrow);
    act(() => view.dispatch({ changes: { from: source.length, insert: "\n100. d" } }));
    expect(widenings(field)).toEqual([["1", ""], ["", "1"], ["1", ""], ["1", ""]]);
    act(() => view.dispatch({ changes: { from: source.length, to: view.state.doc.length } }));
    expect(widenings(field)).toEqual(narrow);
  });

  it("widens the slot of a number just typed under a paragraph's line, not yet a list, by its own digits", () => {
    const { field, view } = focusedEditor("intro");
    setEditorSelection(field, "intro".length);
    act(() => view.dispatch(view.state.replaceSelection("\n100. ")));
    expect(shownText(field.querySelector(".md-marker-number"))).toBe("100.");
    expect(widenings(field)).toEqual([["-", ""], ["1", ""]]);
  });

  it("keeps the caret off a drawn list mark: to the item's text, or left past it to the line before", () => {
    const source = "intro\n- [ ] task\n  - nested";
    const { field, view } = focusedEditor(source);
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
    const source = "مقدمة\n- بند";
    const { field, view } = focusedEditor(source);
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
    const { field, view, text } = focusedEditor("intro");
    const lines = () => [...field.querySelectorAll<HTMLElement>(".cm-line")].map((line) => shownText(line));
    const type = (typed: string) => act(() => view.dispatch(view.state.replaceSelection(typed)));
    setEditorSelection(field, "intro".length);
    type("\n-");
    expect(lines()).toEqual(["intro", "-"]);
    // A lone `-` just typed is a bullet's start, not yet a heading's underline.
    expect(field.querySelector(".md-h2")).toBeNull();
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

  it.each([
    ["a lone `-`", "intro\n-", "intro\n-".length],
    ["a lone `-` after indentation", "intro\n  -", "intro\n  -".length],
  ])("keeps the line above plain while %s is typed under it, and makes it a heading once the caret leaves or the editor blurs", (_name, source, end) => {
    const { field, view, text } = focusedEditor(source);
    const heading = () => field.querySelector(".md-h2");
    setEditorSelection(field, end);
    expect(heading()).toBeNull();
    // The `-` itself reads as typed text too, not as a heading's semibold underline.
    const dash = field.querySelectorAll(".cm-line")[1]!;
    expect(shownText(dash.querySelector(".md-plain"))).toBe(source.slice("intro\n".length));
    expect([...field.querySelectorAll(".md-heading")].filter((element) => !element.closest(".md-plain"))).toEqual([]);
    // A caret before the `-`, on the same line, gets no exemption: the underline is a heading's, shown while the caret is on it.
    setEditorSelection(field, "intro\n".length);
    expect(shownText(heading())).toBe("intro");
    expect([...field.querySelectorAll(".cm-line")[1]!.querySelectorAll(".md-heading")].map((element) => shownText(element)).join("")).toContain("-");
    // Back at the end, plain again; off the line, a heading as Markdown reads it.
    setEditorSelection(field, end);
    expect(heading()).toBeNull();
    setEditorSelection(field, 0);
    expect(shownText(heading())).toBe("intro");
    // The underline is hidden while the caret is not on its line.
    expect([...field.querySelectorAll(".cm-line")].map((line) => shownText(line))).toEqual(["intro"]);
    // The caret at the end, but the editor not focused: a heading too.
    setEditorSelection(field, end);
    expect(heading()).toBeNull();
    view.contentDOM.blur();
    settle();
    expect(shownText(heading())).toBe("intro");
    expect(text()).toBe(source);
  });

  it.each([
    ["a quote", "> "],
    ["nested quotes", "> > "],
  ])("keeps a quoted line plain while a bullet is typed under it in %s, the line's quote marks hidden", (_name, quote) => {
    const { field, view, text } = focusedEditor(`${quote}intro`);
    const lines = () => [...field.querySelectorAll<HTMLElement>(".cm-line")];
    const shown = () => lines().map((line) => shownText(line));
    const type = (typed: string) => act(() => view.dispatch(view.state.replaceSelection(typed)));
    const notHeading = () => {
      expect(field.querySelector(".md-h2")).toBeNull();
      expect([...field.querySelectorAll(".md-heading")].filter((element) => !element.closest(".md-plain"))).toEqual([]);
    };
    setEditorSelection(field, view.state.doc.length);
    // A lone `-` just typed is a bullet's start, not yet a heading's underline, in a quote too.
    type(`\n${quote}-`);
    expect(shown()).toEqual(["intro", "-"]);
    expect(lines().every((line) => line.classList.contains("md-blockquote"))).toBe(true);
    notHeading();
    // `- ` is a heading's underline in Markdown until the item has text; it reads as the bullet that is coming.
    type(" ");
    expect(shown()).toEqual(["intro", "\u2022"]);
    expect(lines()[1]!.classList.contains("md-blockquote")).toBe(true);
    expect(shownText(field.querySelector(".md-plain"))).toBe("intro");
    notHeading();
    // The caret does not rest before the drawn bullet, as with no quote: put at the line's start or inside its marks it goes
    // to the line's end, and Left from there goes to the end of the line above.
    const source = text();
    const head = () => view.state.selection.main.head;
    const left = () => act(() => view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", keyCode: 37, bubbles: true, cancelable: true })));
    const lineStart = `${quote}intro\n`.length;
    for (const position of [lineStart, lineStart + quote.length - 1, lineStart + quote.length]) {
      setEditorSelection(field, position);
      expect(head()).toBe(source.length);
    }
    left();
    expect(head()).toBe(`${quote}intro`.length);
    setEditorSelection(field, source.length);
    expect(head()).toBe(source.length);
    type("a");
    expect(shown()).toEqual(["intro", "\u2022a"]);
    expect(lines()[1]!.classList.contains("md-blockquote")).toBe(true);
    expect(text()).toBe(`${quote}intro\n${quote}- a`);
  });

  it.each([
    ["a quote", "> intro\n> -", "> "],
    ["nested quotes", "> > intro\n> > -", "> > "],
  ])("makes a quoted line above a typed `-` a level-2 heading in %s once the caret leaves or the editor blurs", (_name, source, quote) => {
    const { field, view, text } = focusedEditor(source);
    const heading = () => field.querySelector(".md-h2");
    setEditorSelection(field, source.length);
    expect(heading()).toBeNull();
    setEditorSelection(field, 0);
    expect(shownText(heading())).toBe("intro");
    expect(heading()!.closest(".cm-line")!.classList.contains("md-blockquote")).toBe(true);
    // The underline is hidden while the caret is not on its line.
    expect([...field.querySelectorAll(".cm-line")].map((line) => shownText(line))).toEqual(["intro"]);
    setEditorSelection(field, source.length);
    expect(heading()).toBeNull();
    view.contentDOM.blur();
    settle();
    expect(shownText(heading())).toBe("intro");
    expect(text()).toBe(`${quote}intro\n${quote}-`);
  });

  it("leaves a lazy `-` under a quoted line as the quote's text, no heading's underline, with the caret at its end or away", () => {
    const source = "> intro\n-";
    const { field, view } = focusedEditor(source);
    setEditorSelection(field, source.length);
    expect(field.querySelector(".md-h1, .md-h2")).toBeNull();
    setEditorSelection(field, 0);
    expect(field.querySelector(".md-h1, .md-h2")).toBeNull();
    view.contentDOM.blur();
    settle();
    expect(field.querySelector(".md-h1, .md-h2")).toBeNull();
  });

  it.each(["--", "=", "  --"])("makes the line above a heading at once under %s, the caret right there", (underline) => {
    const source = `intro\n${underline}`;
    const { field, view } = focusedEditor("intro");
    setEditorSelection(field, "intro".length);
    act(() => view.dispatch(view.state.replaceSelection(`\n${underline}`)));
    expect(view.state.doc.toString()).toBe(source);
    expect(view.state.selection.main.head).toBe(source.length);
    expect(shownText(field.querySelector(".md-h1, .md-h2"))).toBe("intro");
  });

  it("sizes the marker slot so every mark sits 6px before its item's text, a two-digit number reaching out of its start and each digit past two widening it", () => {
    const css = readFileSync(resolve(import.meta.dirname, "composerEditor.css"), "utf8").replace(/\/\*[\s\S]*?\*\//gu, "");
    expect(css).toMatch(/\.md-marker \{[^}]*display: inline-flex;[^}]*justify-content: flex-end;[^}]*align-items: center;[^}]*height: 28px;[^}]*vertical-align: top;[^}]*width: calc\(20px \+ var\(--md-marker-wide, 0\) \* 1ch\);[^}]*padding-inline-end: 6px;/u);
    expect(css).toMatch(/\.md-marker-number \{[^}]*font-variant-numeric: tabular-nums;/u);
    expect(css).toMatch(/\.md-marker-strut \{[^}]*width: 0;[^}]*overflow: hidden;/u);
    expect(css).toMatch(/\.md-task \{[^}]*position: relative;[^}]*top: 1px;/u);
    for (const level of [1, 2, 3, 4]) expect(css).toMatch(new RegExp(`\\.md-indent-${level} \\{[^}]*padding-inline-start: calc\\(${20 * level}px \\+ var\\(--md-indent-wide, 0\\) \\* 1ch / var\\(--md-heading-scale, 1\\)\\);`, "u"));
  });

  it("keeps a heading line's list mark at the text's own size, so its list's slots and indents stay as wide", () => {
    const { field } = setUp("100. # Title");
    // The rules below reach the mark by the heading's class on its line.
    expect(field.querySelector(".cm-line.md-h1 .md-marker-number")).not.toBeNull();
    const css = readFileSync(resolve(import.meta.dirname, "composerEditor.css"), "utf8").replace(/\/\*[\s\S]*?\*\//gu, "");
    for (const [level, scale] of [[1, 1.5], [2, 1.3], [3, 1.15]]) {
      expect(css).toMatch(new RegExp(`\\.md-h${level} \\{[^}]*--md-heading-scale: ${scale};[^}]*font-size: calc\\(1em \\* var\\(--md-heading-scale\\)\\);`, "u"));
    }
    expect(css).toMatch(/\.md-marker \{[^}]*font-size: calc\(1em \/ var\(--md-heading-scale, 1\)\);/u);
    // The caret is measured by the strut, in the heading's size, and a smaller number or bullet stands on its baseline.
    expect(css).toMatch(/\.md-marker-strut \{[^}]*font-size: calc\(1em \* var\(--md-heading-scale, 1\)\);/u);
    expect(css).toMatch(/:is\(\.md-h1, \.md-h2, \.md-h3\) :is\(\.md-marker-number, \.md-marker-bullet\) \{[^}]*align-items: baseline;/u);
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

  /** The stylesheet without its comments, and the px of the field's drawn border, block and inline padding and line. */
  function frameOfStylesheet() {
    const css = readFileSync(resolve(import.meta.dirname, "composerEditor.css"), "utf8").replace(/\/\*[\s\S]*?\*\//gu, "");
    const rule = /^\.composer-editor \{([^}]*)\}/mu.exec(css)![1]!;
    const [, block, inline] = /\bpadding: (\d+)px (\d+)px;/u.exec(rule)!;
    const border = /--border-width-field: (\d+)px;/u.exec(rule)![1];
    const line = /\.cm-scroller \{[^}]*line-height: (\d+)px;/u.exec(css)![1];
    return { css, rule, border: Number(border), block: Number(block), inline: Number(inline), line: Number(line) };
  }

  it("puts the first line's text where an Input puts its own, through the stylesheet", () => {
    const { border, block, inline, line } = frameOfStylesheet();
    // An Input: 8px of padding and 3px of its 20px line above the 14px text box, 12px of padding beside it, no border.
    expect(border + block + (line - 14) / 2).toBe(11);
    expect(border + inline).toBe(12);
  });

  it("is given the height of its rows as the stylesheet draws them", () => {
    const { border, block, line } = frameOfStylesheet();
    for (const rows of [1, 3, 5]) expect(editorHeightOfRows(rows)).toBe(rows * line + 2 * (border + block));
  });

  // The text area frame the editor wears has a smallest height of HeroUI's own (38px), over an Input's 36px; jsdom lays
  // nothing out, so this reads that the stylesheet lowers it.
  it("lets the field be as short as one line of the editor, through the stylesheet", () => {
    const smallest = /\bmin-height: (\d+)(?:px)?;/u.exec(frameOfStylesheet().rule)?.[1];
    expect(smallest).toBeDefined();
    expect(Number(smallest)).toBeLessThanOrEqual(COMPOSER_MIN_HEIGHT);
  });

  // The drawn caret's clipping needs layout (checked in WebKit: at a line's start it sat 0.6px outside the scroller's
  // edge, so an empty line's caret all but vanished), and so does a two-digit list number's; here, that on both sides
  // alike the scroller reaches past the text, by what the content is padded back, over room enough for that number.
  it("keeps a line's start, its caret and a two-digit list number, inside what the editor's scroller shows, on whichever side the line starts", () => {
    const { css, inline } = frameOfStylesheet();
    // A list's two-digit number reaches out of its slot at the line's start (measured in WebKit): 10px at the 16px text
    // of windows 768px and narrower, 7.3px at 14px text.
    expect(inline).toBeGreaterThanOrEqual(10);
    // Over the whole of the field's side padding, and padded back by the same, so the text stays where that puts it. One
    // value for both sides: a line takes its direction from its own text, so either side may be its start.
    expect(css).toMatch(new RegExp(`\\.cm-scroller \\{[^}]*margin-inline: -${inline}px;`, "u"));
    expect(css).toMatch(new RegExp(`\\.cm-content \\{[^}]*padding-block: 0;[^}]*padding-inline: ${inline}px;`, "u"));
  });

  it("is a multi-line text box named by its label", () => {
    const { field } = setUp("");
    expect(field.getAttribute("role")).toBe("textbox");
    expect(field.getAttribute("aria-multiline")).toBe("true");
    expect(field.getAttribute("aria-label")).toBe("Message");
  });
});

describe("ComposerEditor height", () => {
  /** The editor's frame, mounted with the given heights. */
  function frameOf(heights: { height: number; maxHeight?: number }): HTMLElement {
    const container = mountHost(<ComposerEditor value="" onChange={() => {}} label="Message" {...heights} />, { daemon: testDaemon() });
    return container.querySelector<HTMLElement>(".composer-editor")!;
  }

  it("keeps a fixed height without a maximum, not growing with its text", () => {
    const frame = frameOf({ height: 80 });
    expect(frame.style.height).toBe("80px");
    expect(frame.style.minHeight).toBe("");
    expect(frame.style.maxHeight).toBe("");
    expect(frame.hasAttribute("data-grow")).toBe(false);
  });

  it("grows with its text from its height up to the maximum, with a maximum", () => {
    const frame = frameOf({ height: 80, maxHeight: 200 });
    expect(frame.style.height).toBe("");
    expect(frame.style.minHeight).toBe("80px");
    expect(frame.style.maxHeight).toBe("200px");
    expect(frame.getAttribute("data-grow")).toBe("true");
  });

  it("never lets a maximum below its height make it smaller than its height", () => {
    const frame = frameOf({ height: 120, maxHeight: 50 });
    expect(frame.style.minHeight).toBe("120px");
    expect(frame.style.maxHeight).toBe("120px");
    expect(frame.getAttribute("data-grow")).toBe("true");
  });
});

describe("ComposerEditor measuring", () => {
  /** A ResizeObserver that records what each of its instances observes and lets a test fire its callback, in place of
   * layout, which jsdom does not do. */
  class RecordingResizeObserver {
    static instances: RecordingResizeObserver[] = [];
    observed: Element[] = [];
    disconnected = false;
    constructor(private readonly callback: ResizeObserverCallback) {
      RecordingResizeObserver.instances.push(this);
    }
    observe(target: Element): void {
      this.observed.push(target);
    }
    unobserve(): void {}
    disconnect(): void {
      this.disconnected = true;
    }
    fire(): void {
      this.callback([], this as unknown as ResizeObserver);
    }
  }

  /** The editor mounted under the recording observer, with the observer that watches its content element. */
  function mountObserved() {
    RecordingResizeObserver.instances = [];
    vi.stubGlobal("ResizeObserver", RecordingResizeObserver);
    onTestFinished(() => {
      vi.unstubAllGlobals();
      RecordingResizeObserver.instances = [];
    });
    const contentRef: { current: HTMLElement | null } = { current: null };
    const container = mountHost(<ComposerEditor value="text" onChange={() => {}} label="Message" height={80} contentRef={contentRef} />, { daemon: testDaemon() });
    const content = contentRef.current!;
    const observer = RecordingResizeObserver.instances.find((one) => one.observed.includes(content));
    return { container, content, observer, view: editorOf(content) };
  }

  it("has CodeMirror measure again when its content element changes size", () => {
    const { observer, view } = mountObserved();
    const requestMeasure = vi.spyOn(EditorView.prototype, "requestMeasure");
    onTestFinished(() => requestMeasure.mockRestore());
    requestMeasure.mockClear();
    act(() => observer!.fire());
    expect(requestMeasure.mock.contexts).toContain(view);
  });

  it("stops watching when it is destroyed", () => {
    const { container, observer } = mountObserved();
    expect(observer?.disconnected).toBe(false);
    container.render(null);
    expect(observer?.disconnected).toBe(true);
  });
});
