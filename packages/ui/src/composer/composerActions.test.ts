// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { errorAlerts } from "../components/alerts/errorAlerts";
import { queuedMessage, sessionOf, snapshotState } from "../fixtures/builders";
import { t } from "../i18n/language";
import { agentStatus } from "../sessions/sessionStatus";
import type { ClientRequestBody, QueuedMessageBase } from "../protocol";
import { acknowledgeAllAlerts } from "../test/alertQueue";
import { testDaemon } from "../test/testDaemon";
import { onSendNowRefused } from "./queueRefusals";
import {
  canSendDraft,
  chooseEditedMode,
  editedModeOf,
  editQueuedMessage,
  endEdit,
  keepEditAsNew,
  messageOfDraft,
  moveQueued,
  saveEdit,
  sendDraft,
  sendQueuedNow,
  setQueuedMode,
  sendModeForStatus,
  setSendMode,
  transferQueued,
  withdrawQueued,
} from "./composerActions";
import { attachLocalPaths, messageText } from "./attachments";
import { appendToComposer, composerDraft, composerSlot, setComposerDraft, updateComposerDraft, type ComposerAttachment, type ComposerDraft } from "./composerDrafts";
import { tokenMarker, type MentionChip } from "./draftSegments";
import { daemonError } from "../test/daemonError";
import { flushPromises } from "../test/clock";

afterEach(() => acknowledgeAllAlerts());

const file = (name: string, path?: string): ComposerAttachment => ({ id: `id-${name}`, name, image: false, ...(path !== undefined && { path }) });
const image = (name: string, path?: string): ComposerAttachment => ({ id: `id-${name}`, name, image: true, ...(path !== undefined && { path }) });
const draftOf = (text: string, attachments: ComposerAttachment[] = []): ComposerDraft => ({ text, attachments });
/** An attachment's token in a draft's text. */
const mark = (attachment: ComposerAttachment) => tokenMarker({ kind: "attachment", id: attachment.id });
/** A draft whose `attachments` are placed after its `text`, in order. */
const placed = (text: string, attachments: ComposerAttachment[]): ComposerDraft => draftOf(text + attachments.map(mark).join(""), attachments);

function setUp(reply: (body: ClientRequestBody) => void | Promise<void> = () => {}, stored?: QueuedMessageBase) {
  const sent: ClientRequestBody[] = [];
  const daemon = testDaemon({
    state: snapshotState({ sessions: [sessionOf("s", "c", "p", "Work", "idle")], messageQueues: {} }),
    request: async (body) => {
      sent.push(body);
      await reply(body);
      if (body.type === "update_queued_message" && stored) return { type: "queued_message_updated", id: null, content: stored };
      if (body.type === "create_queued_message") return { type: "queued_message_created", id: null, message: "new" };
      return { type: "ack", id: null };
    },
  });
  const context = { store: daemon.store, request: daemon.request, t };
  return { sent, store: daemon.store, context };
}

const refusing = () => {
  throw daemonError("limit_exceeded", { limit: "queued_messages", max: "100" });
};

describe("the message a draft stands for", () => {
  it("drops leading blank lines and trailing whitespace, and keeps the first line's indentation", () => {
    expect(messageText("\n \n  indented\nsecond  \n\n")).toBe("  indented\nsecond");
    expect(messageText(" \n\t")).toBe("");
  });

  it("has something to send with text or a placed attachment, and nothing while a placed file is still being sent", () => {
    expect(canSendDraft(draftOf(""))).toBe(false);
    expect(canSendDraft(draftOf(" \n "))).toBe(false);
    expect(canSendDraft(draftOf("hi"))).toBe(true);
    expect(canSendDraft(placed("", [file("a.txt", "/a.txt")]))).toBe(true);
    expect(canSendDraft(placed("hi", [file("a.txt")]))).toBe(false);
  });

  it("counts only the attachments whose token is in the text", () => {
    // Deleted from the text (kept for an undo), an attachment is neither sent nor waited for.
    expect(canSendDraft(draftOf("", [file("a.txt", "/a.txt")]))).toBe(false);
    expect(canSendDraft(draftOf("hi", [file("a.txt")]))).toBe(true);
    expect(messageOfDraft(draftOf("hi", [file("a.txt", "/a.txt")]), true).segments).toEqual([{ kind: "text", text: "hi" }]);
  });

  it("carries its images and files where they were placed among the text", () => {
    const a = image("a.png", "/a.png");
    const b = file("b.txt", "/b.txt");
    const { segments } = messageOfDraft(draftOf(`${mark(a)} look at ${mark(b)} then`, [b, a]), true);
    expect(segments).toEqual([{ kind: "image", path: "/a.png" }, { kind: "text", text: " look at " }, { kind: "file", path: "/b.txt" }, { kind: "text", text: " then" }]);
  });

  it("is a command only for one slash command on one line with nothing attached, sent trimmed", () => {
    expect(messageOfDraft(draftOf("  /compact keep the plan \n"), true)).toEqual({ segments: [{ kind: "text", text: "/compact keep the plan" }], command: true });
    expect(messageOfDraft(draftOf("/compact\nmore"), true).command).toBe(false);
    expect(messageOfDraft(placed("/compact ", [file("a.txt", "/a.txt")]), true).command).toBe(false);
    expect(messageOfDraft(draftOf("explain /compact"), true).command).toBe(false);
  });

  it("sends a slash command as text to an agent that takes no slash commands", () => {
    expect(messageOfDraft(draftOf("/compact"), false)).toEqual({ segments: [{ kind: "text", text: "/compact" }], command: false });
  });

  it("sends a message of any number of images", () => {
    const images = (count: number) => Array.from({ length: count }, (_, i) => image(`${i}.png`, `/${i}.png`));
    for (const count of [10, 11, 50]) expect(canSendDraft(placed("", images(count)))).toBe(true);
  });
});

describe("sending a draft", () => {
  it("queues the message in the mode given, and clears the draft once taken", async () => {
    const { sent, store, context } = setUp();
    setComposerDraft(store, "s", placed("read this ", [file("b.txt", "/b.txt")]));
    expect(await sendDraft(context, "s", "manual", true)).toBe(true);
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", segments: [{ kind: "text", text: "read this " }, { kind: "file", path: "/b.txt" }], mode: "manual" }]);
    expect(composerDraft(store, "s").text).toBe("");
    expect(composerDraft(store, "s").attachments).toEqual([]);
  });

  it("sends an attachment with no text", async () => {
    const { sent, store, context } = setUp();
    setComposerDraft(store, "s", placed("", [image("a.png", "/a.png")]));
    await sendDraft(context, "s", "now", true);
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", segments: [{ kind: "image", path: "/a.png" }], mode: "now" }]);
  });

  it("sends nothing for an empty draft, one with a file still being sent, or one that edits a queued message", async () => {
    const { sent, store, context } = setUp();
    expect(await sendDraft(context, "s", "now", true)).toBe(false);
    setComposerDraft(store, "s", placed("hi", [file("a.txt")]));
    expect(await sendDraft(context, "s", "now", true)).toBe(false);
    setComposerDraft(store, "s", { ...draftOf("hi"), editing: { message: "m1", base: { segments: [{ kind: "text", text: "original" }], command: false }, set: draftOf("") } });
    expect(await sendDraft(context, "s", "now", true)).toBe(false);
    expect(sent).toEqual([]);
  });

  it("keeps the draft and raises an alert when the daemon refuses it", async () => {
    const { store, context } = setUp(refusing);
    setComposerDraft(store, "s", draftOf("keep me"));
    expect(await sendDraft(context, "s", "now", true)).toBe(false);
    expect(composerDraft(store, "s").text).toBe("keep me");
    expect(errorAlerts.getSnapshot()[0]?.title).toBe(t("composer.sendFailedTitle"));
  });

  it("leaves the mode to the daemon where the session's is one this client does not know", async () => {
    const { sent, store, context } = setUp();
    setComposerDraft(store, "s", draftOf("hello"));
    await sendDraft(context, "s", undefined, true);
    expect(sent).toEqual([{ type: "create_queued_message", session: "s", segments: [{ kind: "text", text: "hello" }] }]);
  });

  it("takes only what was sent out of the draft, keeping a file attached while the message was out", async () => {
    const { store, context } = setUp(() => updateComposerDraft(store, "s", (draft) => ({ ...draft, attachments: [...draft.attachments, image("late.png", "/late.png")] })));
    setComposerDraft(store, "s", placed("sent", [file("a.txt", "/a.txt")]));
    await sendDraft(context, "s", "now", true);
    expect(composerDraft(store, "s")).toEqual(draftOf("", [image("late.png", "/late.png")]));
  });

  it("keeps only what was quoted into the draft while the message was out, so nothing goes twice", async () => {
    const { store, context } = setUp(() => updateComposerDraft(store, "s", (draft) => ({ ...draft, text: `${draft.text}\n> quoted\n` })));
    setComposerDraft(store, "s", draftOf("hello"));
    await sendDraft(context, "s", "now", true);
    expect(composerDraft(store, "s").text).toBe("> quoted\n");
  });

  it("keeps what was typed while the message was out", async () => {
    const { store, context } = setUp(() => updateComposerDraft(store, "s", (draft) => ({ ...draft, text: "typed meanwhile" })));
    setComposerDraft(store, "s", draftOf("sent"));
    await sendDraft(context, "s", "now", true);
    expect(composerDraft(store, "s").text).toBe("typed meanwhile");
  });
});

describe("editing a queued message in the composer", () => {
  const queued = queuedMessage({ id: "m1", segments: [{ kind: "image", path: "/home/u/a.png" }, { kind: "text", text: "queued text " }, { kind: "file", path: "/home/u/b.txt" }], mode: "manual" });

  it("keeps an edit as a new draft if Save races the editor's handling of a queue change", async () => {
    const { store, context, sent } = setUp();
    editQueuedMessage(context, "s", queued, "unix");
    updateComposerDraft(store, "s", (draft) => ({ ...draft, ...draftOf("mine") }));
    const changed = queuedMessage({ id: queued.id, text: "theirs", mode: "manual" });
    store.setState({ messageQueues: new Map([["s", [changed]]]) });
    expect(await saveEdit(context, "s", true)).toBe(false);
    expect(sent).toEqual([]);
    expect(composerDraft(store, "s")).toEqual(draftOf("mine"));
    expect(store.getState().messageQueues?.get("s")).toEqual([changed]);
  });

  it.each([
    ["another client's change", false, "set aside\nmine"],
    ["the pending save's own broadcast", true, "set aside"],
  ] as const)("switches directly to another edit after %s without losing or duplicating text", async (_, saving, expected) => {
    const { context, sent, store } = setUp();
    setComposerDraft(store, "s", draftOf("set aside"));
    const first = queuedMessage({ id: "first", text: "original", mode: "when_idle" });
    const second = queuedMessage({ id: "second", text: "next", mode: "manual" });
    editQueuedMessage(context, "s", first, "unix");
    updateComposerDraft(store, "s", (draft) => ({ ...draft, text: "mine" }));
    const pending = saving ? saveEdit(context, "s", true) : undefined;
    const changed = queuedMessage({ id: first.id, text: saving ? "mine" : "theirs", mode: "manual" });
    store.setState({ messageQueues: new Map([["s", [changed, second]]]) });
    editQueuedMessage(context, "s", second, "unix");
    if (pending) expect(await pending).toBe(true);
    expect(composerDraft(store, "s").editing?.message).toBe(second.id);
    expect(composerDraft(store, "s").text).toBe("next");
    endEdit(context, "s");
    expect(composerDraft(store, "s")).toEqual(draftOf(expected));
    expect(sent.filter((body) => body.type === "set_queued_message_mode").map((body) => body.mode)).toEqual(saving ? ["manual", "when_idle"] : ["manual"]);
  });

  it.each(["close", "switch"] as const)("keeps the local edit and the other client's manual mode when a pending save conflicts after %s", async (action) => {
    let refuse!: (error: unknown) => void;
    const { context, sent, store } = setUp((body) => {
      if (body.type === "update_queued_message") return new Promise<void>((_, reject) => { refuse = reject; });
    });
    setComposerDraft(store, "s", draftOf("set aside"));
    const first = queuedMessage({ id: "first", text: "original", mode: "when_idle" });
    const second = queuedMessage({ id: "second", text: "next", mode: "manual" });
    editQueuedMessage(context, "s", first, "unix");
    updateComposerDraft(store, "s", (draft) => ({ ...draft, text: "mine" }));
    const pending = saveEdit(context, "s", true);
    appendToComposer(store, "s", "added during save");
    const changed = queuedMessage({ id: first.id, text: "theirs", mode: "manual" });
    store.setState({ messageQueues: new Map([["s", [changed, second]]]) });
    if (action === "close") {
      endEdit(context, "s");
      appendToComposer(store, "s", "added after closing");
    } else {
      editQueuedMessage(context, "s", second, "unix");
      updateComposerDraft(store, "s", (draft) => ({ ...draft, text: "another edit" }));
    }
    refuse(daemonError("write_conflict", { fields: "segments", versions: "{}" }));
    expect(await pending).toBe(false);
    if (action === "switch") {
      expect(composerDraft(store, "s")).toMatchObject({ text: "another edit", editing: { message: second.id } });
      endEdit(context, "s");
    }
    expect(sent).toMatchObject([
      { type: "set_queued_message_mode", message: first.id, mode: "manual" },
      { type: "update_queued_message", message: first.id, segments: [{ kind: "text", text: "mine" }] },
    ]);
    const extra = action === "close" ? "\nadded after closing" : "";
    expect(composerDraft(store, "s")).toEqual(draftOf("set aside\nmine\nadded during save" + extra));
    expect(store.getState().messageQueues?.get("s")).toEqual([changed, second]);
  });

  it.each(["success", "conflict"] as const)("keeps a quote added to a reopened edit exactly once after closing it before save %s", async (outcome) => {
    const conflict = outcome === "conflict";
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => { answer = resolve; });
    const stored: QueuedMessageBase = { segments: [{ kind: "text", text: "mine" }], command: false };
    const { context, sent, store } = setUp(async (body) => {
      if (body.type !== "update_queued_message") return;
      await gate;
      if (conflict) throw daemonError("write_conflict", { fields: "segments", versions: "{}" });
    }, stored);
    setComposerDraft(store, "s", draftOf("set aside"));
    const original = queuedMessage({ id: "m1", text: "original", mode: "when_idle" });
    editQueuedMessage(context, "s", original, "unix");
    updateComposerDraft(store, "s", (draft) => ({ ...draft, text: "mine" }));
    const pending = saveEdit(context, "s", true);
    endEdit(context, "s");
    editQueuedMessage(context, "s", { ...original, mode: "manual" }, "unix");
    appendToComposer(store, "s", "> quoted");
    const changed = queuedMessage({ id: original.id, text: conflict ? "theirs" : "mine", mode: "manual" });
    store.setState({ messageQueues: new Map([["s", [changed]]]) });
    endEdit(context, "s");
    expect(sent).toMatchObject([{ type: "set_queued_message_mode", mode: "manual" }, { type: "update_queued_message", segments: stored.segments }]);
    answer();
    expect(await pending).toBe(!conflict);
    expect(composerDraft(store, "s")).toEqual(draftOf(conflict ? "set aside\nmine\n> quoted" : "set aside\n> quoted"));
    expect(sent.slice(2)).toEqual(conflict ? [] : [{ type: "set_queued_message_mode", session: "s", message: original.id, mode: "when_idle", base: stored }]);
  });

  it("does not release a conflicting message when Cancel precedes the other client's broadcast", async () => {
    const conflict = daemonError("write_conflict", { fields: "segments", versions: "{}" });
    const { context, sent, store } = setUp((body) => {
      if (body.type === "update_queued_message") throw conflict;
    });
    const original = queuedMessage({ id: "first", text: "original", mode: "when_idle" });
    editQueuedMessage(context, "s", original, "unix");
    store.setState({ messageQueues: new Map([["s", [{ ...original, mode: "manual" as const }]]]) });
    updateComposerDraft(store, "s", (draft) => ({ ...draft, text: "mine" }));
    expect(await saveEdit(context, "s", true)).toBe(false);
    expect(errorAlerts.getSnapshot()[0]?.message).toBe(conflict.message);
    appendToComposer(store, "s", "added after refusal");
    endEdit(context, "s");
    expect(composerDraft(store, "s")).toEqual(draftOf("mine\nadded after refusal"));
    expect(sent).toMatchObject([
      { type: "set_queued_message_mode", message: original.id, mode: "manual" },
      { type: "update_queued_message", message: original.id },
    ]);
  });

  it.each([
    ["before", "unchanged"],
    ["after", "unchanged"],
    ["before", "manual"],
    ["after", "manual"],
  ] as const)("cancels the reopened edit %s the first save is confirmed, with the mode %s", async (cancel, choice) => {
    let confirm!: () => void;
    const gate = new Promise<void>((resolve) => { confirm = resolve; });
    const { context, sent, store } = setUp((body) => body.type === "update_queued_message" ? gate : undefined);
    const modes = () => sent.filter((body) => body.type === "set_queued_message_mode").map((body) => body.mode);
    const original = queuedMessage({ id: "first", text: "original", mode: "when_idle" });
    editQueuedMessage(context, "s", original, "unix");
    updateComposerDraft(store, "s", (draft) => ({ ...draft, text: "mine" }));
    const pending = saveEdit(context, "s", true);
    endEdit(context, "s");
    const saved = queuedMessage({ id: original.id, text: "mine", mode: "manual" });
    store.setState({ messageQueues: new Map([["s", [saved]]]) });
    editQueuedMessage(context, "s", saved, "unix");
    if (choice === "manual") chooseEditedMode(store, "s", "manual");
    if (cancel === "before") endEdit(context, "s");
    expect(modes()).toEqual(["manual"]);
    confirm();
    expect(await pending).toBe(true);
    if (cancel === "after") {
      expect(modes()).toEqual(["manual"]);
      expect(composerDraft(store, "s").editing?.message).toBe(saved.id);
      endEdit(context, "s");
    }
    expect(modes()).toEqual(choice === "manual" ? ["manual"] : ["manual", "when_idle"]);
    expect(composerDraft(store, "s")).toEqual(draftOf(""));
  });

  it.each(["open", "closed"] as const)("leaves a newer replacement manual when the save succeeds with the edit %s", async (state) => {
    const { context, sent, store } = setUp();
    const original = queuedMessage({ id: "first", text: "original", mode: "when_idle" });
    editQueuedMessage(context, "s", original, "unix");
    updateComposerDraft(store, "s", (draft) => ({ ...draft, text: "mine" }));
    const pending = saveEdit(context, "s", true);
    if (state === "closed") endEdit(context, "s");
    for (const text of ["mine", "theirs"]) {
      const changed = queuedMessage({ id: original.id, text, mode: "manual" });
      store.setState({ messageQueues: new Map([["s", [changed]]]) });
    }
    expect(await pending).toBe(true);
    expect(sent).toMatchObject([
      { type: "set_queued_message_mode", message: original.id, mode: "manual" },
      { type: "update_queued_message", message: original.id, segments: [{ kind: "text", text: "mine" }] },
    ]);
    expect(store.getState().messageQueues?.get("s")).toMatchObject([{ mode: "manual", segments: [{ kind: "text", text: "theirs" }] }]);
  });

  it.each(["report-2.pdf", "report-3.pdf"])("checks the exact stored attachment before releasing %s", async (name) => {
    const directory = "/home/u/.octoboard/composer/s/attachments/";
    const stored: QueuedMessageBase = { segments: [{ kind: "file", path: directory + "report-2.pdf" }], command: false };
    const { context, sent, store } = setUp(undefined, stored);
    const original = queuedMessage({ id: "first", text: "original", mode: "when_idle" });
    editQueuedMessage(context, "s", original, "unix");
    const upload = file("report.pdf", "/home/u/.octoboard/run/s/attachments/report.pdf");
    updateComposerDraft(store, "s", (draft) => ({ ...draft, ...placed("", [upload]) }));
    const pending = saveEdit(context, "s", true);
    const current = queuedMessage({ id: original.id, mode: "manual", segments: [{ kind: "file", path: directory + name }] });
    store.setState({ messageQueues: new Map([["s", [current]]]) });
    expect(await pending).toBe(true);
    expect(sent[1]).toMatchObject({ type: "update_queued_message", segments: [{ kind: "file", path: upload.path }] });
    expect(sent.slice(2)).toEqual(name === "report-2.pdf"
      ? [{ type: "set_queued_message_mode", session: "s", message: original.id, mode: "when_idle", base: stored }]
      : []);
  });

  it("blocks a save during a send in the same session, even before a render, without blocking another daemon", async () => {
    const { store, context, sent } = setUp();
    const other = setUp();
    setComposerDraft(store, "s", draftOf("sending"));
    const sending = sendDraft(context, "s", "now", true);
    editQueuedMessage(context, "s", queued, "unix");
    editQueuedMessage(other.context, "s", queued, "unix");
    const results = await Promise.all([sending, saveEdit(context, "s", true), saveEdit(other.context, "s", true)]);
    expect(results).toEqual([true, false, true]);
    expect(sent.map((body) => body.type)).toEqual(["create_queued_message"]);
    expect(other.sent.map((body) => body.type)).toEqual(["update_queued_message"]);
    expect(composerDraft(store, "s").editing?.message).toBe(queued.id);
    expect(await saveEdit(context, "s", true)).toBe(true);
    expect(composerDraft(store, "s").text).toBe("");
  });

  it("puts its text and attachments in the editor where they stood, naming them by their file names, and sets the new message aside", () => {
    const { store, context } = setUp();
    setComposerDraft(store, "s", draftOf("new message", [file("n.txt", "/n.txt")]));
    editQueuedMessage(context, "s", queued, "unix");
    const draft = composerDraft(store, "s");
    expect(draft.text).toBe(`${mark(draft.attachments[0]!)}queued text ${mark(draft.attachments[1]!)}`);
    expect(draft.attachments.map(({ name, image, path }) => ({ name, image, path }))).toEqual([
      { name: "a.png", image: true, path: "/home/u/a.png" },
      { name: "b.txt", image: false, path: "/home/u/b.txt" },
    ]);
    expect(draft.editing?.message).toBe("m1");
  });

  it("brings the new message back when the edit ends, even after switching to another message", () => {
    const { store, context } = setUp();
    setComposerDraft(store, "s", draftOf("new message", [file("n.txt", "/n.txt")]));
    editQueuedMessage(context, "s", queued, "unix");
    editQueuedMessage(context, "s", queuedMessage({ id: "m2", text: "second", mode: "manual" }), "unix");
    endEdit(context, "s");
    expect(composerDraft(store, "s")).toEqual(draftOf("new message", [file("n.txt", "/n.txt")]));
  });

  it("ends an edit with nothing to bring back as an empty draft, and leaves a draft that is no edit alone", () => {
    const { store, context } = setUp();
    editQueuedMessage(context, "s", queued, "unix");
    endEdit(context, "s");
    expect(composerDraft(store, "s")).toEqual(draftOf(""));
    setComposerDraft(store, "s", draftOf("plain"));
    endEdit(context, "s");
    expect(composerDraft(store, "s").text).toBe("plain");
  });

  it("saves the segments and the command flag, and ends the edit", async () => {
    const { sent, store, context } = setUp();
    setComposerDraft(store, "s", draftOf("new message"));
    editQueuedMessage(context, "s", queued, "unix");
    // The file's token deleted from the text: it is no longer sent.
    updateComposerDraft(store, "s", (draft) => ({ ...draft, text: `better ${mark(draft.attachments[0]!)}` }));
    expect(await saveEdit(context, "s", true)).toBe(true);
    expect(sent).toEqual([{ type: "update_queued_message", session: "s", message: "m1", base: { segments: queued.segments, command: false }, segments: [{ kind: "text", text: "better " }, { kind: "image", path: "/home/u/a.png" }], command: false }]);
    expect(composerDraft(store, "s")).toEqual(draftOf("new message"));
  });

  it("keeps the edit and raises an alert when the daemon refuses it", async () => {
    const { store, context } = setUp(refusing);
    editQueuedMessage(context, "s", queued, "unix");
    expect(await saveEdit(context, "s", true)).toBe(false);
    expect(composerDraft(store, "s").editing?.message).toBe("m1");
    expect(errorAlerts.getSnapshot()[0]?.title).toBe(t("queue.changeFailedTitle"));
  });

  it("saves nothing where no edit is under way or nothing is left to send", async () => {
    const { sent, store, context } = setUp();
    setComposerDraft(store, "s", draftOf("plain"));
    expect(await saveEdit(context, "s", true)).toBe(false);
    editQueuedMessage(context, "s", queuedMessage({ id: "m1", text: "x", mode: "manual" }), "unix");
    updateComposerDraft(store, "s", (draft) => ({ ...draft, text: "" }));
    expect(await saveEdit(context, "s", true)).toBe(false);
    expect(sent).toEqual([]);
  });

  it("keeps what the editor holds as a new message after the one it edited left the queue, after what was set aside", () => {
    const { store, context } = setUp();
    setComposerDraft(store, "s", draftOf("set aside", [file("n.txt", "/n.txt")]));
    editQueuedMessage(context, "s", queued, "unix");
    keepEditAsNew(store, "s");
    const draft = composerDraft(store, "s");
    expect(draft.editing).toBeUndefined();
    expect(draft.text).toBe(`set aside\n${mark(draft.attachments[1]!)}queued text ${mark(draft.attachments[2]!)}`);
    expect(draft.attachments.map(({ name }) => name)).toEqual(["n.txt", "a.png", "b.txt"]);
  });

  it("keeps only the editor's text where nothing was set aside", () => {
    const { store, context } = setUp();
    editQueuedMessage(context, "s", queuedMessage({ id: "m1", text: "queued text", mode: "manual" }), "unix");
    keepEditAsNew(store, "s");
    expect(composerDraft(store, "s").text).toBe("queued text");
  });

  it("ends the edit once saved, keeping what was typed or attached while the save was out after the message set aside", async () => {
    const { store, context } = setUp((body) => {
      if (body.type === "update_queued_message") updateComposerDraft(store, "s", (draft) => ({ ...draft, text: "added meanwhile", attachments: [...draft.attachments, file("late.txt", "/late.txt")] }));
    });
    setComposerDraft(store, "s", draftOf("set aside"));
    editQueuedMessage(context, "s", queued, "unix");
    expect(await saveEdit(context, "s", true)).toBe(true);
    const draft = composerDraft(store, "s");
    expect(draft.editing).toBeUndefined();
    expect(draft.text).toBe("set aside\nadded meanwhile");
    expect(draft.attachments.map(({ name }) => name)).toEqual(["late.txt"]);
  });

  it("keeps only what was quoted while a save was out, after the message set aside", async () => {
    const { store, context } = setUp((body) => {
      if (body.type === "update_queued_message") updateComposerDraft(store, "s", (draft) => ({ ...draft, text: `${draft.text}\n> quoted` }));
    });
    setComposerDraft(store, "s", draftOf("set aside"));
    editQueuedMessage(context, "s", queued, "unix");
    await saveEdit(context, "s", true);
    expect(composerDraft(store, "s").text).toBe("set aside\n> quoted");
  });

  it("records a mode picked during the edit instead of sending it, and applies it as the edit ends", () => {
    const { sent, store, context } = setUp();
    const idle = queuedMessage({ id: "m1", text: "waits", mode: "when_idle" });
    editQueuedMessage(context, "s", idle, "unix");
    sent.length = 0;
    chooseEditedMode(store, "s", "manual");
    expect(sent).toEqual([]);
    endEdit(context, "s");
    // Manual chosen: it stays as the edit held it.
    expect(sent).toEqual([]);
    // A manual message given When idle during its edit goes on waiting for the agent once the edit ends.
    editQueuedMessage(context, "s", queued, "unix");
    chooseEditedMode(store, "s", "when_idle");
    expect(sent).toEqual([]);
    endEdit(context, "s");
    expect(sent).toEqual([{ type: "set_queued_message_mode", session: "s", message: "m1", mode: "when_idle", base: { segments: queued.segments, command: false } }]);
  });

  it("tells no refusal of holding back a message the daemon sent meanwhile, but tells any other", async () => {
    const gone = setUp((body) => {
      if (body.type === "set_queued_message_mode") throw daemonError("queued_message_not_found", { session: "s", message: body.message });
    });
    editQueuedMessage(gone.context, "s", queuedMessage({ id: "m1", text: "waits", mode: "when_idle" }), "unix");
    await flushPromises();
    expect(errorAlerts.getSnapshot()).toEqual([]);
    const refused = setUp((body) => {
      if (body.type === "set_queued_message_mode") throw daemonError("queued_message_sending", { session: "s", message: body.message });
    });
    editQueuedMessage(refused.context, "s", queuedMessage({ id: "m1", text: "waits", mode: "when_idle" }), "unix");
    await flushPromises();
    expect(errorAlerts.getSnapshot()[0]?.title).toBe(t("queue.changeFailedTitle"));
  });

  it("holds a message waiting for the agent to be idle back as manual while it is edited, and puts its mode back after", async () => {
    const { sent, store, context } = setUp();
    const idle = queuedMessage({ id: "m1", text: "waits", mode: "when_idle" });
    editQueuedMessage(context, "s", idle, "unix");
    expect(sent).toEqual([{ type: "set_queued_message_mode", session: "s", message: "m1", mode: "manual" }]);
    endEdit(context, "s");
    expect(sent[1]).toEqual({ type: "set_queued_message_mode", session: "s", message: "m1", mode: "when_idle", base: { segments: idle.segments, command: false } });
    sent.length = 0;
    editQueuedMessage(context, "s", idle, "unix");
    updateComposerDraft(store, "s", (draft) => ({ ...draft, text: "waits, changed" }));
    await saveEdit(context, "s", true);
    expect(sent.map((body) => [body.type, "mode" in body ? body.mode : undefined])).toEqual([
      ["set_queued_message_mode", "manual"],
      ["update_queued_message", undefined],
      ["set_queued_message_mode", "when_idle"],
    ]);
  });

  it("leaves a manual message's mode alone around its edit", () => {
    const { sent, context } = setUp();
    editQueuedMessage(context, "s", queued, "unix");
    endEdit(context, "s");
    expect(sent).toEqual([]);
  });
});

describe("attachments", () => {
  /** The context of an agent that takes no images, so a dropped image goes by its path with nothing read. */
  const noImages = () => ({ t, request: () => Promise.reject(new Error("no daemon")), attachmentLimits: null, takesImages: () => false });
  it("adds files given by their own paths, each named by its file name and as a file", () => {
    const { store } = setUp();
    attachLocalPaths(composerSlot(store, "s"), ["/Users/u/Desktop/report.pdf", "/Users/u/shot.png"], "unix", noImages);
    expect(composerDraft(store, "s").attachments.map(({ name, image, path }) => ({ name, image, path }))).toEqual([
      { name: "report.pdf", image: false, path: "/Users/u/Desktop/report.pdf" },
      { name: "shot.png", image: false, path: "/Users/u/shot.png" },
    ]);
    const before = composerDraft(store, "s");
    attachLocalPaths(composerSlot(store, "s"), [], "unix", noImages);
    expect(composerDraft(store, "s")).toBe(before);
  });

  it("names a file by a Windows path's last part where the host is Windows", () => {
    const { store } = setUp();
    attachLocalPaths(composerSlot(store, "s"), ["C:\\Users\\u\\report.pdf"], "windows", noImages);
    expect(composerDraft(store, "s").attachments[0]?.name).toBe("report.pdf");
  });

  it("places each one's token in the text, after the text where no composer is on screen", () => {
    const { store } = setUp();
    setComposerDraft(store, "s", draftOf("see "));
    attachLocalPaths(composerSlot(store, "s"), ["/a.txt", "/b.txt"], "unix", noImages);
    const draft = composerDraft(store, "s");
    expect(draft.text).toBe(`see ${mark(draft.attachments[0]!)}${mark(draft.attachments[1]!)}`);
  });
});

describe("the requests on the queue", () => {
  it.each([
    ["sets the session's default mode", (c: ReturnType<typeof setUp>["context"]) => setSendMode(c, "s", "manual"), { type: "set_session_send_mode", session: "s", mode: "manual" }, "composer.modeFailedTitle"],
    ["sends a message now", (c: ReturnType<typeof setUp>["context"]) => sendQueuedNow(c, "s", "m1"), { type: "send_queued_message", session: "s", message: "m1" }, "composer.sendFailedTitle"],
    ["withdraws a message", (c: ReturnType<typeof setUp>["context"]) => withdrawQueued(c, "s", "m1"), { type: "withdraw_queued_message", session: "s", message: "m1" }, "queue.withdrawFailedTitle"],
    ["transfers a message", (c: ReturnType<typeof setUp>["context"]) => transferQueued(c, "s", "m1", "t"), { type: "transfer_queued_message", session: "s", message: "m1", to: "t" }, "queue.transferFailedTitle"],
    ["sets a message's mode", (c: ReturnType<typeof setUp>["context"]) => setQueuedMode(c, "s", "m1", "when_idle"), { type: "set_queued_message_mode", session: "s", message: "m1", mode: "when_idle" }, "queue.changeFailedTitle"],
    ["moves a message", (c: ReturnType<typeof setUp>["context"]) => moveQueued(c, "s", "m1", 2), { type: "move_queued_message", session: "s", message: "m1", position: 2 }, "queue.changeFailedTitle"],
  ] as const)("%s, and raises an alert titled for it when refused", async (_name, run, body, title) => {
    const ok = setUp();
    await run(ok.context);
    expect(ok.sent).toEqual([body]);
    expect(errorAlerts.getSnapshot()).toEqual([]);
    const failing = setUp(refusing);
    await run(failing.context);
    expect(errorAlerts.getSnapshot()[0]?.title).toBe(t(title));
  });
});

describe("a refused send now", () => {
  // The daemon marks the row it put back with the refusal and says so (`queue: "back"`): the row is the only signal.
  it("raises no alert for a refusal that left the message marked back in its queue", async () => {
    const { context } = setUp(() => {
      throw daemonError("session_waiting_for_user", { queue: "back" });
    });
    await sendQueuedNow(context, "s", "m1");
    expect(errorAlerts.getSnapshot()).toEqual([]);
  });

  it("hands that refusal to its session's queue announcer instead, with its reason", async () => {
    const told: [string, string, Record<string, string>][] = [];
    const stop = onSendNowRefused((session, failure) => void told.push([session, failure.code, failure.params]));
    const { context } = setUp(() => {
      throw daemonError("session_waiting_for_user", { queue: "back" });
    });
    await sendQueuedNow(context, "s", "m1");
    expect(told).toEqual([["s", "session_waiting_for_user", { queue: "back" }]]);
    stop();
  });

  it("raises its alert for a refusal that left no mark, as one before the message was found", async () => {
    const { context } = setUp(() => {
      throw daemonError("queued_message_not_found", {});
    });
    await sendQueuedNow(context, "s", "m1");
    expect(errorAlerts.getSnapshot()[0]?.title).toBe(t("composer.sendFailedTitle"));
  });
});

describe("a refused transfer", () => {
  const refusedWith = async (code: string, params: Record<string, string>) => {
    const { context } = setUp(() => {
      throw daemonError(code, params);
    });
    await transferQueued(context, "s", "m1", "t");
    return errorAlerts.getSnapshot()[0]?.session;
  };

  it.each([
    ["the target is archived", "session_archived", { session: "t" }],
    ["the target's queue is full", "limit_exceeded", { limit: "queued_messages", max: "100" }],
    ["the target's agent cannot take it", "provider_unsupported", { agent: "grok", operation: "other" }],
  ])("names the target in the alert when %s", async (_name, code, params) => {
    expect(await refusedWith(code, params)).toBe("t");
  });

  it("names the source in the alert for a refusal about the message", async () => {
    expect(await refusedWith("queued_message_sending", { session: "s", message: "m1" })).toBe("s");
  });
});

describe("the mode a message is sent in for a session's status", () => {
  it("queues a message sent now for when idle while the session waits for the user", () => {
    expect(sendModeForStatus("now", "waiting_user")).toBe("when_idle");
  });

  it.each(["when_idle", "manual", undefined] as const)("leaves %s as chosen while the session waits for the user", (mode) => {
    expect(sendModeForStatus(mode, "waiting_user")).toBe(mode);
  });

  it.each(["idle", "running", "interrupted", "starting"])("leaves a message sent now as it is while the session is %s", (status) => {
    expect(sendModeForStatus("now", status)).toBe("now");
  });

  it("is given the agent's status, so a session whose hand only questions raise sends now as one that is not waiting", () => {
    const asking = sessionOf("s", "c", "p", "T", "waiting_user", { pending_question_set: { id: "q", status_beneath: "idle" } });
    expect(sendModeForStatus("now", agentStatus(asking))).toBe("now");
  });
});

describe("the mode an edited message waits in", () => {
  it("is Manual for a message that stays held back, and When idle for one held back from it or given it", () => {
    const fresh = setUp();
    editQueuedMessage(fresh.context, "s", queuedMessage({ id: "m1", text: "x", mode: "manual" }), "unix");
    expect(editedModeOf(composerDraft(fresh.store, "s").editing!)).toBe("manual");
    chooseEditedMode(fresh.store, "s", "when_idle");
    expect(editedModeOf(composerDraft(fresh.store, "s").editing!)).toBe("when_idle");
    chooseEditedMode(fresh.store, "s", "manual");
    expect(editedModeOf(composerDraft(fresh.store, "s").editing!)).toBe("manual");
    const idle = setUp();
    editQueuedMessage(idle.context, "s", queuedMessage({ id: "m2", text: "y", mode: "when_idle" }), "unix");
    expect(editedModeOf(composerDraft(idle.store, "s").editing!)).toBe("when_idle");
  });
});

describe("a draft with chips", () => {
  const fileChip: MentionChip = { kind: "mention", mention: "file", label: "a b.md", content: "'docs/a b.md'" };
  const sessionChip: MentionChip = { kind: "mention", mention: "session", label: "Fix the build", content: "0b1c-22" };
  const withChips = () => `  \nsee ${tokenMarker(fileChip)} and ${tokenMarker(sessionChip)}  \n`;

  it("sends its segments, trimmed, each chip a mention", async () => {
    const { sent, store, context } = setUp();
    setComposerDraft(store, "s", draftOf(withChips()));
    expect(await sendDraft(context, "s", "manual", true)).toBe(true);
    expect(sent).toEqual([{
      type: "create_queued_message",
      session: "s",
      segments: [
        { kind: "text", text: "see " },
        { kind: "mention", mention: "file", label: "a b.md", content: "'docs/a b.md'" },
        { kind: "text", text: " and " },
        { kind: "mention", mention: "session", label: "Fix the build", content: "0b1c-22" },
      ],
      mode: "manual",
    }]);
    expect(composerDraft(store, "s").text).toBe("");
  });

  it("sends a slash command naming a chip as a command of its segments, trimmed", () => {
    const message = messageOfDraft(draftOf(` /review ${tokenMarker(fileChip)} `), true);
    expect(message).toEqual({ segments: [{ kind: "text", text: "/review " }, { kind: "mention", mention: "file", label: "a b.md", content: "'docs/a b.md'" }], command: true });
  });

  it("brings a queued message's chips back into the editor, and saves them with its text", async () => {
    const { sent, store, context } = setUp();
    const queued = queuedMessage({
      id: "m1",
      text: "see 0b1c-22",
      mode: "manual",
      segments: [{ kind: "text", text: "see " }, { kind: "mention", mention: "session", label: "Fix the build", content: "0b1c-22" }],
    });
    editQueuedMessage(context, "s", queued, "unix");
    expect(composerDraft(store, "s").text).toBe(`see ${tokenMarker(sessionChip)}`);
    updateComposerDraft(store, "s", (draft) => ({ ...draft, text: `${draft.text} now` }));
    expect(await saveEdit(context, "s", true)).toBe(true);
    expect(sent).toEqual([{
      type: "update_queued_message",
      session: "s",
      message: "m1",
      base: { segments: queued.segments, command: false },
      segments: [{ kind: "text", text: "see " }, { kind: "mention", mention: "session", label: "Fix the build", content: "0b1c-22" }, { kind: "text", text: " now" }],
      command: false,
    }]);
  });
});
