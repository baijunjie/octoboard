// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { sessionOf, snapshotState } from "../fixtures/builders";
import { testDaemon } from "../test/testDaemon";
import { tokenMarker } from "./draftSegments";
import {
  appendToComposer,
  composerDraft,
  composerSlot,
  type ComposerAttachment,
  EMPTY_DRAFT,
  focusComposer,
  placeInComposer,
  quoteIntoComposer,
  registerComposerEditor,
  setComposerDraft,
  updateComposerDraft,
} from "./composerDrafts";

function storeWith(...ids: string[]) {
  return testDaemon({ state: snapshotState({ sessions: ids.map((id) => sessionOf(id, "c", "p", id, "idle")), messageQueues: {} }) }).store;
}

describe("a session's draft", () => {
  it("is empty until something is held, and is kept per session", () => {
    const store = storeWith("a", "b");
    expect(composerDraft(store, "a")).toBe(EMPTY_DRAFT);
    setComposerDraft(store, "a", { text: "for a", attachments: [] });
    expect(composerDraft(store, "a").text).toBe("for a");
    expect(composerDraft(store, "b")).toBe(EMPTY_DRAFT);
  });

  it("is kept per daemon store, so another daemon starts with none", () => {
    const first = storeWith("a");
    const second = storeWith("a");
    setComposerDraft(first, "a", { text: "held", attachments: [] });
    expect(composerDraft(second, "a")).toBe(EMPTY_DRAFT);
  });

  it("is dropped once it holds no text, no attachment and no edit", () => {
    const store = storeWith("a");
    setComposerDraft(store, "a", { text: "x", attachments: [] });
    updateComposerDraft(store, "a", (draft) => ({ ...draft, text: "" }));
    expect(composerDraft(store, "a")).toBe(EMPTY_DRAFT);
  });

  it("is kept while it holds only an attachment", () => {
    const store = storeWith("a");
    const attachments = [{ id: "1", name: "a.txt", image: false, path: "/a.txt" }];
    setComposerDraft(store, "a", { text: "", attachments });
    expect(composerDraft(store, "a").attachments).toEqual(attachments);
  });

  it("is lost for a session the store no longer has, when another draft is set", () => {
    const store = storeWith("a", "b");
    setComposerDraft(store, "a", { text: "gone soon", attachments: [] });
    store.setState({ sessions: new Map([["b", sessionOf("b", "c", "p", "b", "idle")]]) });
    setComposerDraft(store, "b", { text: "kept", attachments: [] });
    expect(composerDraft(store, "a")).toBe(EMPTY_DRAFT);
    expect(composerDraft(store, "b").text).toBe("kept");
  });
});

describe("text put into the composer from elsewhere", () => {
  it("goes at the end of the draft on a line of its own, whether or not a composer is on screen", () => {
    const store = storeWith("a");
    appendToComposer(store, "a", "src/app.ts");
    expect(composerDraft(store, "a").text).toBe("src/app.ts");
    appendToComposer(store, "a", "README.md");
    expect(composerDraft(store, "a").text).toBe("src/app.ts\nREADME.md");
    setComposerDraft(store, "a", { text: "ends a line\n", attachments: [] });
    const editor = { focus: vi.fn(), place: vi.fn() };
    registerComposerEditor(store, "a", editor);
    appendToComposer(store, "a", "next");
    expect(composerDraft(store, "a").text).toBe("ends a line\nnext");
    expect(editor.focus).not.toHaveBeenCalled();
  });

  it("reaches the composer on screen again only once the one that left lets go, and not after a newer one took its place", () => {
    const store = storeWith("a");
    const first = { focus: vi.fn(), place: vi.fn() };
    const second = { focus: vi.fn(), place: vi.fn() };
    const letGoFirst = registerComposerEditor(store, "a", first);
    registerComposerEditor(store, "a", second);
    letGoFirst();
    expect(focusComposer(store, "a")).toBe(true);
    expect(second.focus).toHaveBeenCalledOnce();
    expect(first.focus).not.toHaveBeenCalled();
  });
});

describe("text put into an empty-looking composer", () => {
  it.each(["", "\n", "  \n "])("goes in with no leading line break when the draft is %j", (text) => {
    const store = storeWith("a");
    setComposerDraft(store, "a", { text, attachments: [] });
    appendToComposer(store, "a", "src/app.ts");
    expect(composerDraft(store, "a").text).toBe("src/app.ts");
    setComposerDraft(store, "a", { text, attachments: [] });
    quoteIntoComposer(store, "a", "quoted");
    expect(composerDraft(store, "a").text).toBe("> quoted\n");
  });

  it("goes on a new line after text without a trailing line break, and directly after one with it", () => {
    const store = storeWith("a");
    setComposerDraft(store, "a", { text: "see", attachments: [] });
    quoteIntoComposer(store, "a", "quoted");
    expect(composerDraft(store, "a").text).toBe("see\n> quoted\n");
    setComposerDraft(store, "a", { text: "see\n", attachments: [] });
    quoteIntoComposer(store, "a", "quoted");
    expect(composerDraft(store, "a").text).toBe("see\n> quoted\n");
  });
});

describe("placeInComposer", () => {
  it("places the text at the caret of the composer on screen, and at the end of the draft with none", () => {
    const store = storeWith("a");
    setComposerDraft(store, "a", { text: "see ", attachments: [] });
    placeInComposer(store, "a", "X");
    expect(composerDraft(store, "a").text).toBe("see X");
    const editor = { focus: vi.fn(), place: vi.fn() };
    registerComposerEditor(store, "a", editor);
    placeInComposer(store, "a", "Y");
    expect(editor.place).toHaveBeenCalledWith("Y");
    expect(composerDraft(store, "a").text).toBe("see X");
  });
});

describe("focusComposer", () => {
  it("says whether a composer was on screen to take focus", () => {
    const store = storeWith("a");
    expect(focusComposer(store, "a")).toBe(false);
    const editor = { focus: vi.fn(), place: vi.fn() };
    const letGo = registerComposerEditor(store, "a", editor);
    expect(focusComposer(store, "a")).toBe(true);
    letGo();
    expect(focusComposer(store, "a")).toBe(false);
  });
});

describe("quoteIntoComposer", () => {
  it("puts the text at the end of the draft as a block quote on a line of its own, and nothing for text that quotes to nothing", () => {
    const store = storeWith("a");
    setComposerDraft(store, "a", { text: "see", attachments: [] });
    quoteIntoComposer(store, "a", "first\nsecond");
    expect(composerDraft(store, "a").text).toBe("see\n> first\n> second\n");
    quoteIntoComposer(store, "a", " \n ");
    expect(composerDraft(store, "a").text).toBe("see\n> first\n> second\n");
  });
});

describe("a session's draft as a slot for the attachment pipeline", () => {
  const attachment = (id: string, path?: string): ComposerAttachment => ({ id, name: `${id}.txt`, image: false, ...(path !== undefined && { path }) });
  const mark = (id: string) => tokenMarker({ kind: "attachment", id });

  it("names the session, adds attachments with no token, and places them at the end of the draft's text with no editor on screen", () => {
    const store = storeWith("a");
    const slot = composerSlot(store, "a");
    expect(slot.session).toBe("a");
    setComposerDraft(store, "a", { text: "see ", attachments: [] });
    slot.add([attachment("x")]);
    expect(composerDraft(store, "a")).toMatchObject({ text: "see ", attachments: [attachment("x")] });
    slot.place([attachment("y"), attachment("z")]);
    expect(composerDraft(store, "a").text).toBe(`see ${mark("y")}${mark("z")}`);
    expect(composerDraft(store, "a").attachments.map((one) => one.id)).toEqual(["x", "y", "z"]);
  });

  it("places the tokens at the caret of the composer on screen, not at the end of the text", () => {
    const store = storeWith("a");
    const editor = { focus: vi.fn(), place: vi.fn() };
    registerComposerEditor(store, "a", editor);
    composerSlot(store, "a").place([attachment("y")]);
    expect(editor.place).toHaveBeenCalledWith(mark("y"));
    expect(composerDraft(store, "a").attachments).toEqual([attachment("y")]);
    expect(composerDraft(store, "a").text).toBe("");
  });

  it("holds an attachment of the draft or of the message an edit set aside, and no other", () => {
    const store = storeWith("a");
    const slot = composerSlot(store, "a");
    setComposerDraft(store, "a", { text: "", attachments: [attachment("x")], editing: { message: "m", base: { segments: [{ kind: "text", text: "original" }], command: false }, set: { text: "", attachments: [attachment("w")] } } });
    expect([slot.holds("x"), slot.holds("w"), slot.holds("nope")]).toEqual([true, true, false]);
  });

  it("changes the attachments of the draft and of the message set aside, and leaves the draft itself where nothing changes", () => {
    const store = storeWith("a");
    const slot = composerSlot(store, "a");
    setComposerDraft(store, "a", { text: "t", attachments: [attachment("x")], editing: { message: "m", base: { segments: [{ kind: "text", text: "original" }], command: false }, set: { text: "", attachments: [attachment("w")] } } });
    const before = composerDraft(store, "a");
    slot.change((list) => list);
    expect(composerDraft(store, "a")).toBe(before);
    slot.change((list) => list.map((one) => ({ ...one, path: `/${one.id}.txt` })));
    const after = composerDraft(store, "a");
    expect(after.attachments).toEqual([attachment("x", "/x.txt")]);
    expect(after.editing?.set.attachments).toEqual([attachment("w", "/w.txt")]);
  });

  it("takes attachments out with their tokens, from the draft and from the message set aside", () => {
    const store = storeWith("a");
    const slot = composerSlot(store, "a");
    setComposerDraft(store, "a", {
      text: `a${mark("x")}b${mark("k")}`,
      attachments: [attachment("x"), attachment("k")],
      editing: { message: "m", base: { segments: [{ kind: "text", text: "original" }], command: false }, set: { text: `c${mark("x")}`, attachments: [attachment("x")] } },
    });
    slot.remove(new Set(["x"]));
    const draft = composerDraft(store, "a");
    expect(draft.text).toBe(`ab${mark("k")}`);
    expect(draft.attachments.map((one) => one.id)).toEqual(["k"]);
    expect(draft.editing?.set).toEqual({ text: "c", attachments: [] });
  });

  it("takes out only those of the given attachments that have no path yet", () => {
    const store = storeWith("a");
    const slot = composerSlot(store, "a");
    setComposerDraft(store, "a", { text: `${mark("wait")}${mark("done")}`, attachments: [attachment("wait"), attachment("done", "/done.txt")] });
    slot.removeWaiting(new Set(["wait", "done"]));
    expect(composerDraft(store, "a").text).toBe(mark("done"));
    expect(composerDraft(store, "a").attachments).toEqual([attachment("done", "/done.txt")]);
    const settled = composerDraft(store, "a");
    slot.removeWaiting(new Set(["done"]));
    expect(composerDraft(store, "a")).toBe(settled);
  });
});
