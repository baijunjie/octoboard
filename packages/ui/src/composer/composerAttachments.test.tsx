// @vitest-environment jsdom
import { undo } from "@codemirror/commands";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { queuedMessage, sessionOf, snapshotState } from "../fixtures/builders";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { t } from "../i18n/language";
import { acknowledgeAllAlerts } from "../test/alertQueue";
import { AFTER_FOCUS_MOVE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { isolate } from "../i18n/isolate";
import { afterQueuedWork, fakeTimers } from "../test/clock";
import { MAX_PASTED_IMAGE_BYTES } from "../terminal/pastedImage";
import type { FileDragEvent, PlatformAdapter } from "../platform";
import type { ClientRequestBody } from "../protocol";
import type { Daemon } from "../store";
import { click } from "../test/dom";
import { MAC_HOST } from "../test/hosts";
import { mountHost } from "../test/mountHost";
import { editApart, editorCaret, editorField, editorOf, editorValue, setEditorSelection, typeInEditor } from "../test/composerEditor";
import { encodeBase64, fileRangeReply, sampleBytes } from "../test/fileRange";
import { testDaemon } from "../test/testDaemon";
import { editQueuedMessage } from "./composerActions";
import { composerDraft, setComposerDraft } from "./composerDrafts";
import { tokenMarker } from "./draftSegments";
import { sessionChoiceTitle } from "../sessions/sessionLabel";
import { sessionComposerEnabled } from "./composerSetting";
import { SessionComposer } from "./SessionComposer";
import { daemonError } from "../test/daemonError";
import type { ViewedFile } from "../viewer/viewedFile";

/** Waits until every attachment of `session`'s draft has its path (the uploads are over) and `count` are held. */
async function attached(store: Daemon["store"], count: number): Promise<void> {
  await act(async () => {
    await vi.waitFor(() => {
      const { attachments } = composerDraft(store, "s");
      expect(attachments).toHaveLength(count);
      expect(attachments.every((attachment) => attachment.path !== undefined)).toBe(true);
    });
  });
}

/** The attachment chips in the editor under `container`, in the order they stand in its text. */
const chips = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>("[data-attachment-chip]")];

function setUp({ platform, takesImages = true, refuseSend = false, refuseSave = false, saveGate, onViewFile, localFiles = {}, readGate, refuseImages = false, queue = [] }: { refuseSend?: boolean; saveGate?: Promise<void>; queue?: ReturnType<typeof queuedMessage>[]; refuseImages?: boolean; readGate?: Promise<void>; localFiles?: Record<string, Uint8Array>; platform?: PlatformAdapter; takesImages?: boolean; refuseSave?: boolean; onViewFile?: (file: ViewedFile, returnFocus?: () => boolean) => void } = {}) {
  const sent: ClientRequestBody[] = [];
  let savedImages = 0;
  const session = sessionOf("s", "c", "p", "Work", "idle");
  const state = snapshotState({ sessions: [session], messageQueues: { s: queue } });
  const providers = state.providers!.map((provider) => (provider.id === session.agent ? { ...provider, capabilities: { ...provider.capabilities, message_images: takesImages } } : provider));
  const daemon = testDaemon({
    state: { ...state, providers },
    request: async (body) => {
      sent.push(body);
      switch (body.type) {
        case "read_file_range": {
          await readGate;
          const bytes = localFiles[body.file.path];
          if (!bytes) throw daemonError("file_not_found", {});
          return fileRangeReply(bytes, body);
        }
        case "save_pasted_image":
          if (refuseImages) throw daemonError("limit_exceeded", { limit: "pasted_image_bytes", max: "1" });
          return { type: "pasted_image_saved", id: null, path: `/home/u/.octoboard/run/s/pasted/paste-${++savedImages}.png` };
        case "create_attachment_upload": return { type: "attachment_upload_created", id: null, upload: "up-1" };
        case "save_attachment":
          await saveGate;
          if (refuseSave) throw daemonError("limit_exceeded", { limit: "attachment_upload_bytes", max: "104857600" });
          return { type: "attachment_saved", id: null, path: "/home/u/.octoboard/run/s/attachments/notes.txt" };
        case "create_queued_message":
          if (refuseSend) throw daemonError("limit_exceeded", { limit: "queued_messages", max: "1" });
          return { type: "queued_message_created", id: null, message: "new" };
        default: return { type: "ack", id: null };
      }
    },
  });
  const container = mountHost(<SessionComposer session={session} onViewFile={onViewFile} />, { daemon, platform: platform ?? { kind: "browser", host: MAC_HOST } });
  const field = () => editorField(container);
  return { sent, daemon, container, field };
}

function paste(field: HTMLElement, files: File[], text = "") {
  const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, "clipboardData", { value: { files, getData: (type: string) => (type === "text/plain" ? text : "") } });
  act(() => {
    field.dispatchEvent(event);
  });
  return event;
}

beforeEach(() => sessionComposerEnabled.set(true));
afterEach(() => {
  sessionComposerEnabled.set(false);
  acknowledgeAllAlerts();
});

describe("SessionComposer attachments", () => {
  it("attaches a pasted image as an image of the message where the agent takes images, and another file as a file", async () => {
    const { sent, daemon, field, container } = setUp();
    paste(field(), [new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" }), new File(["hello"], "notes.txt", { type: "text/plain" })]);
    await attached(daemon.store, 2);
    expect(sent.map((body) => body.type)).toEqual(["save_pasted_image", "create_attachment_upload", "write_attachment_part", "save_attachment"]);
    expect(composerDraft(daemon.store, "s").attachments.map(({ name, image, path }) => ({ name, image, path }))).toEqual([
      { name: "shot.png", image: true, path: "/home/u/.octoboard/run/s/pasted/paste-1.png" },
      { name: "notes.txt", image: false, path: "/home/u/.octoboard/run/s/attachments/notes.txt" },
    ]);
    expect(chips(container).map((chip) => [chip.getAttribute("data-attachment-chip"), chip.textContent])).toEqual([["image", "/home/u/.octoboard/run/s/pasted/paste-1.png"], ["file", "/home/u/.octoboard/run/s/attachments/notes.txt"]]);
    const send = [...container.querySelectorAll("button")].find((b) => b.textContent === "Send")!;
    await click(send);
    expect(sent[sent.length - 1]).toEqual({
      type: "create_queued_message",
      session: "s",
      segments: [{ kind: "image", path: "/home/u/.octoboard/run/s/pasted/paste-1.png" }, { kind: "text", text: " " }, { kind: "file", path: "/home/u/.octoboard/run/s/attachments/notes.txt" }],
      mode: "now",
    });
  });

  describe("pasting chips copied from another session", () => {
    const image = "/Users/dev/.octoboard/run/other/pasted/paste-123-1.png";
    const file = "/home/u/notes.txt";
    const bytes = new Uint8Array([137, 80, 78, 71]);

    function copyInto(target: HTMLElement, paths = [image], imageOnly = false) {
      const session = sessionOf("other", "c", "p", "Source", "idle");
      const daemon = testDaemon({ state: snapshotState({ sessions: [session] }) });
      const images = paths.map((path, i) => ({ id: `shot-${i}`, image: true, name: `shot-${i}.png`, path }));
      const attachments = [...images, { id: "notes", image: false, name: "notes.txt", path: file }];
      const shot = images.map(({ id }) => tokenMarker({ kind: "attachment", id })).join("");
      const text = imageOnly ? shot : `see ${shot} and ${tokenMarker({ kind: "attachment", id: "notes" })}`;
      setComposerDraft(daemon.store, session.id, { text, attachments });
      const source = editorField(mountHost(<SessionComposer session={session} />, { daemon }));
      setEditorSelection(source, 0, text.length);
      const data = new Map<string, string>();
      const clipboardData = { files: [], getData: (kind: string) => data.get(kind) ?? "", setData: (kind: string, value: string) => data.set(kind, value) };
      for (const [element, type] of [[source, "copy"], [target, "paste"]] as const) {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", { value: clipboardData });
        act(() => { element.dispatchEvent(event); });
      }
    }

    it("waits for a copy saved for the destination and sends it in place among the text and file", async () => {
      let release!: () => void;
      const readGate = new Promise<void>((resolve) => (release = resolve));
      const { daemon, sent, field, container } = setUp({ localFiles: { [image]: bytes }, readGate });
      copyInto(field());
      const send = [...container.querySelectorAll("button")].find((button) => button.textContent === "Send")!;
      expect(send.disabled || send.getAttribute("aria-disabled") === "true").toBe(true);
      release();
      await attached(daemon.store, 2);
      expect(sent).toContainEqual({ type: "save_pasted_image", session: "s", data: encodeBase64(bytes) });
      await click(send);
      expect(sent.at(-1)).toMatchObject({
        type: "create_queued_message", session: "s",
        segments: [{ kind: "text", text: "see " }, { kind: "image", path: "/home/u/.octoboard/run/s/pasted/paste-1.png" }, { kind: "text", text: " and " }, { kind: "file", path: file }],
      });
    });

    it("saves an independent image for each paste from a queued message", async () => {
      const queued = "/Users/dev/.octoboard/composer/other/pasted/paste-123-1.png";
      const { daemon, field } = setUp({ localFiles: { [queued]: bytes } });
      copyInto(field(), [queued], true);
      copyInto(field(), [queued], true);
      await attached(daemon.store, 2);
      expect(composerDraft(daemon.store, "s").attachments.map((one) => one.path).sort()).toEqual(["/home/u/.octoboard/run/s/pasted/paste-1.png", "/home/u/.octoboard/run/s/pasted/paste-2.png"]);
    });

    it("reports several unreadable images in one alert", async () => {
      const { field, daemon } = setUp();
      copyInto(field(), [image, "/Users/dev/.octoboard/run/other/pasted/paste-123-2.png"], true);
      await act(async () => {
        await vi.waitFor(() => expect(errorAlerts.getSnapshot()).toHaveLength(1));
      });
      expect(errorAlerts.getSnapshot()[0]?.title).toBe(t("terminal.dropFilesFailedTitle"));
      expect(composerDraft(daemon.store, "s").attachments).toEqual([]);
      expect(editorValue(field())).toBe("");
    });

    it.each([image, "/Users/dev/private.png", "/tmp/.octoboard/run/other/pasted/paste-123-1.png"])("reports an unavailable image at %s and leaves the rest of the pasted message sendable", async (path) => {
      const { field, container, sent } = setUp();
      copyInto(field(), [path]);
      await act(async () => {
        await vi.waitFor(() => expect(errorAlerts.getSnapshot()).toHaveLength(1));
      });
      expect(errorAlerts.getSnapshot()[0]?.title).toBe(t("terminal.pasteImageFailedTitle"));
      if (path !== image) expect(sent).toEqual([]);
      acknowledgeAllAlerts();
      await click([...container.querySelectorAll("button")].find((button) => button.textContent === "Send"));
      expect(sent.at(-1)).toMatchObject({ type: "create_queued_message", segments: [{ kind: "text", text: "see  and " }, { kind: "file", path: file }] });
    });

    it("keeps the image as a file without uploading it where the target takes no images", async () => {
      const { field, sent, container } = setUp({ takesImages: false });
      copyInto(field());
      expect(sent).toEqual([]);
      await click([...container.querySelectorAll("button")].find((button) => button.textContent === "Send"));
      expect(sent.at(-1)).toMatchObject({ type: "create_queued_message", segments: expect.arrayContaining([{ kind: "file", path: image }]) });
    });
  });

  it("lists the attachment in the editor's text only, as its chip, not in the toolbar", async () => {
    const { daemon, container, field } = setUp();
    paste(field(), [new File(["hello"], "notes.txt", { type: "text/plain" })]);
    await attached(daemon.store, 1);
    expect(chips(container)).toHaveLength(1);
    expect(chips(container)[0]!.closest(".cm-content")).toBe(field());
    expect(container.querySelector("[data-attachments]")).toBeNull();
    expect(container.querySelector('[role="grid"], [role="row"]')).toBeNull();
  });

  it("places a pasted file's chip at the caret, and sends it there among the text", async () => {
    const { sent, daemon, field, container } = setUp();
    typeInEditor(field(), "see  now");
    setEditorSelection(field(), 4);
    paste(field(), [new File(["hello"], "notes.txt", { type: "text/plain" })]);
    await attached(daemon.store, 1);
    const [attachment] = composerDraft(daemon.store, "s").attachments;
    expect(editorValue(field())).toBe(`see ${tokenMarker({ kind: "attachment", id: attachment!.id })} now`);
    await click([...container.querySelectorAll("button")].find((b) => b.textContent === "Send"));
    expect(sent[sent.length - 1]).toMatchObject({ segments: [{ kind: "text", text: "see " }, { kind: "file", path: "/home/u/.octoboard/run/s/attachments/notes.txt" }, { kind: "text", text: " now" }] });
  });

  it("leaves an attachment whose chip was deleted out of the message", async () => {
    const { sent, daemon, field, container } = setUp();
    paste(field(), [new File(["hello"], "notes.txt", { type: "text/plain" })]);
    await attached(daemon.store, 1);
    typeInEditor(field(), "just text");
    expect(chips(container)).toEqual([]);
    await click([...container.querySelectorAll("button")].find((b) => b.textContent === "Send"));
    expect(sent[sent.length - 1]).toMatchObject({ segments: [{ kind: "text", text: "just text" }] });
  });

  it("attaches an image as a file where the agent takes no images", async () => {
    const { sent, daemon, field } = setUp({ takesImages: false });
    paste(field(), [new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" })]);
    await attached(daemon.store, 1);
    expect(sent.map((body) => body.type)).not.toContain("save_pasted_image");
    expect(composerDraft(daemon.store, "s").attachments[0]?.image).toBe(false);
  });

  it("attaches the image the platform clipboard holds when a paste carries no file and no text, and leaves a text paste to the field", async () => {
    const readImage = vi.fn(async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }));
    const platform: PlatformAdapter = { kind: "tauri", host: MAC_HOST, clipboard: { writeText: async () => {}, readImage } };
    const { sent, daemon, field } = setUp({ platform });
    paste(field(), [], "some text");
    expect(editorValue(field())).toBe("some text");
    expect(composerDraft(daemon.store, "s").attachments).toEqual([]);
    expect(readImage).not.toHaveBeenCalled();
    expect(paste(field(), []).defaultPrevented).toBe(true);
    await attached(daemon.store, 1);
    expect(sent.map((body) => body.type)).toEqual(["save_pasted_image"]);
    expect(composerDraft(daemon.store, "s").attachments[0]).toMatchObject({ name: "image.png", image: true, path: "/home/u/.octoboard/run/s/pasted/paste-1.png" });
  });

  it("attaches nothing for a paste with no file and no text where the platform clipboard holds no image", async () => {
    const platform: PlatformAdapter = { kind: "tauri", host: MAC_HOST, clipboard: { writeText: async () => {}, readImage: async () => undefined } };
    const { daemon, field } = setUp({ platform });
    paste(field(), []);
    await act(async () => {});
    expect(composerDraft(daemon.store, "s").attachments).toEqual([]);
  });

  /** A drop of `paths` in the desktop application's own window; `files` are what the daemon's host holds at them. */
  async function dropLocal(paths: string[], files: Record<string, Uint8Array>, takesImages = true, readGate?: Promise<void>, refuseImages = false) {
    let listener: ((event: FileDragEvent) => void) | undefined;
    const platform: PlatformAdapter = { kind: "browser", host: MAC_HOST, fileDrop: { listen: (handler) => { listener = handler; return () => {}; } } };
    const base = setUp({ platform, takesImages, localFiles: files, readGate, refuseImages });
    const section = base.container.querySelector("section")!;
    const elementFromPoint = document.elementFromPoint;
    document.elementFromPoint = () => section;
    try {
      await act(async () => listener!({ kind: "drop", position: { x: 1, y: 1 }, paths }));
    } finally {
      document.elementFromPoint = elementFromPoint;
    }
    return base;
  }

  it("attaches an image dropped in the desktop application's own window as an image of the message, as Attach files does, and another file by its own path", async () => {
    const { sent, daemon } = await dropLocal(["/Users/u/Desktop/shot.PNG", "/Users/u/Desktop/report.pdf"], { "/Users/u/Desktop/shot.PNG": new Uint8Array([137, 80, 78, 71]) });
    await attached(daemon.store, 2);
    expect(sent.map((body) => body.type)).toEqual(["read_file_range", "read_file_range", "save_pasted_image"]);
    expect(composerDraft(daemon.store, "s").attachments.map(({ name, image, path }) => ({ name, image, path }))).toEqual([
      { name: "shot.PNG", image: true, path: "/home/u/.octoboard/run/s/pasted/paste-1.png" },
      { name: "report.pdf", image: false, path: "/Users/u/Desktop/report.pdf" },
    ]);
  });

  it("shows a dropped image's tag with the wait indicator at once, before the file has been read", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { daemon, container } = await dropLocal(["/Users/u/Desktop/shot.png"], { "/Users/u/Desktop/shot.png": new Uint8Array([137, 80, 78, 71]) }, true, gate);
    const [tag] = composerDraft(daemon.store, "s").attachments;
    expect(tag).toMatchObject({ name: "shot.png", image: true });
    expect(tag!.path).toBeUndefined();
    expect(chips(container)[0]?.querySelector('[role="progressbar"], [aria-label*="shot.png"]')).not.toBeNull();
    release();
    await attached(daemon.store, 1);
    expect(composerDraft(daemon.store, "s").attachments[0]).toMatchObject({ id: tag!.id, image: true, path: "/home/u/.octoboard/run/s/pasted/paste-1.png" });
  });

  it("attaches a dropped image by its own path where the agent takes no images, or where it could not be read", async () => {
    const noImages = await dropLocal(["/Users/u/Desktop/shot.png"], { "/Users/u/Desktop/shot.png": new Uint8Array([1]) }, false);
    expect(noImages.sent).toEqual([]);
    expect(composerDraft(noImages.daemon.store, "s").attachments).toMatchObject([{ name: "shot.png", image: false, path: "/Users/u/Desktop/shot.png" }]);
    const unreadable = await dropLocal(["/Users/u/Desktop/gone.png"], {});
    await attached(unreadable.daemon.store, 1);
    expect(composerDraft(unreadable.daemon.store, "s").attachments).toMatchObject([{ name: "gone.png", image: false, path: "/Users/u/Desktop/gone.png" }]);
  });

  it("gives a file dropped in the desktop application's own window by its own path", async () => {
    const { daemon } = await dropLocal(["/Users/u/Desktop/report.pdf"], {});
    expect(composerDraft(daemon.store, "s").attachments.map(({ name, image, path }) => ({ name, image, path }))).toEqual([
      { name: "report.pdf", image: false, path: "/Users/u/Desktop/report.pdf" },
    ]);
  });

  describe("a paste with no file and no text", () => {
    const png = () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
    const withClipboard = (readImage: (() => Promise<Blob | undefined>) | undefined, options: { queue?: ReturnType<typeof queuedMessage>[]; takesImages?: boolean; kind?: "tauri" | "browser" } = {}) =>
      setUp({ ...options, platform: { kind: options.kind ?? "tauri", host: MAC_HOST, clipboard: { writeText: async () => {}, readImage } } });

    it("shows a pasted clipboard image as an image where the agent takes images", async () => {
      const { daemon, field, container } = withClipboard(async () => png());
      paste(field(), []);
      await attached(daemon.store, 1);
      expect(chips(container)[0]?.getAttribute("data-attachment-chip")).toBe("image");
    });

    it("is left to the field, nothing read, where the agent takes no images or the window is a browser's", () => {
      const readImage = vi.fn(async () => png());
      for (const composer of [withClipboard(readImage, { takesImages: false }), withClipboard(readImage, { kind: "browser" })]) {
        paste(composer.field(), []);
        expect(composerDraft(composer.daemon.store, "s").attachments).toEqual([]);
      }
      expect(readImage).not.toHaveBeenCalled();
    });

    it("shows the image's tag at once, before the clipboard has been read", async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const { daemon, field } = withClipboard(async () => {
        await gate;
        return png();
      });
      paste(field(), []);
      expect(composerDraft(daemon.store, "s").attachments).toMatchObject([{ name: "image.png", image: true }]);
      release();
      await attached(daemon.store, 1);
    });

    it("does not read the clipboard image for a paste that carries a file, which is attached as itself", async () => {
      const readImage = vi.fn(async () => png());
      const { daemon, field } = withClipboard(readImage);
      paste(field(), [new File(["hello"], "notes.txt", { type: "text/plain" })]);
      await attached(daemon.store, 1);
      expect(readImage).not.toHaveBeenCalled();
      expect(composerDraft(daemon.store, "s").attachments[0]?.name).toBe("notes.txt");
    });

    it("is left to the browser where the platform cannot read the clipboard's image", () => {
      const noRead = withClipboard(undefined);
      paste(noRead.field(), []);
      expect(composerDraft(noRead.daemon.store, "s").attachments).toEqual([]);
      const noClipboard = setUp({ platform: { kind: "browser", host: MAC_HOST } });
      paste(noClipboard.field(), []);
      expect(composerDraft(noClipboard.daemon.store, "s").attachments).toEqual([]);
    });

    it("takes the tag back and raises the clipboard paste alert where reading the clipboard image fails", async () => {
      const { daemon, field } = withClipboard(async () => {
        throw new Error("clipboard unavailable");
      });
      paste(field(), []);
      await act(async () => {
        await vi.waitFor(() => expect(errorAlerts.getSnapshot()).toHaveLength(1));
      });
      expect(errorAlerts.getSnapshot()[0]?.title).toBe(t("terminal.pasteFailedTitle"));
      expect(composerDraft(daemon.store, "s").attachments).toEqual([]);
    });

    it("takes the tag back, raising nothing, where the clipboard holds no image", async () => {
      const { daemon, field } = withClipboard(async () => undefined);
      paste(field(), []);
      await act(async () => {});
      expect(composerDraft(daemon.store, "s").attachments).toEqual([]);
      expect(errorAlerts.getSnapshot()).toEqual([]);
    });

    it("resolves a tag still on its way where a queued message's edit began meanwhile", async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const message = queuedMessage({ id: "m", text: "queued", mode: "manual" });
      const { daemon, field } = withClipboard(async () => {
        await gate;
        return png();
      }, { queue: [message] });
      paste(field(), []);
      const [pending] = composerDraft(daemon.store, "s").attachments;
      // As an edit begins, the composer's attachments go to the message set aside.
      act(() => editQueuedMessage({ store: daemon.store, request: daemon.request, t }, "s", message, "unix"));
      release();
      await act(async () => {
        await vi.waitFor(() => expect(composerDraft(daemon.store, "s").editing?.set.attachments[0]?.path).toBeDefined());
      });
      expect(composerDraft(daemon.store, "s").editing?.set.attachments[0]).toMatchObject({ id: pending!.id, image: true });
    });

    it("attaches a clipboard image to a message that already carries ten, and the message is still sent", async () => {
      const { sent, daemon, field, container } = withClipboard(async () => png());
      const held = Array.from({ length: 10 }, (_, index) => ({ id: `i${index}`, name: `shot-${index}.png`, image: true, path: `/home/u/shot-${index}.png` }));
      act(() => setComposerDraft(daemon.store, "s", { text: held.map(({ id }) => tokenMarker({ kind: "attachment", id })).join(""), attachments: held }));
      paste(field(), []);
      await attached(daemon.store, 11);
      expect(composerDraft(daemon.store, "s").attachments.filter((attachment) => attachment.image)).toHaveLength(11);
      await click([...container.querySelectorAll("button")].find((b) => b.textContent === "Send"));
      expect(sent.map((body) => body.type)).toContain("create_queued_message");
    });
  });

  describe("an image dropped in the desktop application's own window", () => {
    const PNG = new Uint8Array([137, 80, 78, 71]);

    it.each(["shot.gif", "shot.JPG", "shot.jpeg", "shot.webp"])("is attached as an image where it is %s", async (name) => {
      const path = `/Users/u/Desktop/${name}`;
      const { daemon } = await dropLocal([path], { [path]: PNG });
      await attached(daemon.store, 1);
      expect(composerDraft(daemon.store, "s").attachments[0]).toMatchObject({ name, image: true, path: "/home/u/.octoboard/run/s/pasted/paste-1.png" });
    });

    it.each(["shot.bmp", "shot.svg", "shot", "png"])("is given by its own path, with nothing read, where it is %s", async (name) => {
      const path = `/Users/u/Desktop/${name}`;
      const { sent, daemon } = await dropLocal([path], { [path]: PNG });
      expect(sent).toEqual([]);
      expect(composerDraft(daemon.store, "s").attachments).toMatchObject([{ name, image: false, path }]);
    });

    it("is sent with every byte the daemon gave it, read in as many parts as the daemon answers", async () => {
      const path = "/Users/u/Desktop/big.png";
      const bytes = sampleBytes(1.5 * 1024 * 1024);
      const { sent, daemon } = await dropLocal([path], { [path]: bytes });
      await attached(daemon.store, 1);
      expect(sent.filter((body) => body.type === "read_file_range").length).toBeGreaterThan(2);
      const saved = sent.find((body) => body.type === "save_pasted_image");
      expect(saved && "data" in saved && saved.data).toBe(encodeBase64(bytes));
    });

    it("is attached by its own path where the file is empty", async () => {
      const path = "/Users/u/Desktop/empty.png";
      const { sent, daemon } = await dropLocal([path], { [path]: new Uint8Array(0) });
      await act(async () => {
        await vi.waitFor(() => expect(composerDraft(daemon.store, "s").attachments[0]?.path).toBe(path));
      });
      expect(composerDraft(daemon.store, "s").attachments).toMatchObject([{ name: "empty.png", image: false, path }]);
      expect(sent.map((body) => body.type)).not.toContain("save_pasted_image");
    });

    it("is attached by its own path where the file is over the size an image may be, and not read", async () => {
      const path = "/Users/u/Desktop/huge.png";
      const { sent, daemon } = await dropLocal([path], { [path]: new Uint8Array(MAX_PASTED_IMAGE_BYTES + 1) });
      await act(async () => {
        await vi.waitFor(() => expect(composerDraft(daemon.store, "s").attachments[0]?.path).toBe(path));
      });
      expect(composerDraft(daemon.store, "s").attachments).toMatchObject([{ name: "huge.png", image: false, path }]);
      expect(sent.map((body) => body.type)).toEqual(["read_file_range"]);
    });

    it("is attached as an image where the file is as large as an image may be", async () => {
      const path = "/Users/u/Desktop/limit.png";
      const { daemon } = await dropLocal([path], { [path]: new Uint8Array(MAX_PASTED_IMAGE_BYTES) });
      await attached(daemon.store, 1);
      expect(composerDraft(daemon.store, "s").attachments[0]).toMatchObject({ name: "limit.png", image: true });
    });

    it("is told in one alert with the other images the daemon refused, as a picked set's are", async () => {
      const paths = ["/Users/u/Desktop/a.png", "/Users/u/Desktop/b.png"];
      const { daemon, sent } = await dropLocal(paths, { [paths[0]!]: PNG, [paths[1]!]: PNG }, true, undefined, true);
      await act(async () => {
        await vi.waitFor(() => expect(errorAlerts.getSnapshot()).toHaveLength(1));
      });
      expect(errorAlerts.getSnapshot()[0]?.title).toBe(t("terminal.dropFilesFailedTitle"));
      expect(sent.filter((body) => body.type === "save_pasted_image")).toHaveLength(2);
      expect(composerDraft(daemon.store, "s").attachments).toEqual([]);
    });

    it("is skipped, and nothing is sent, where the draft let it go while the file was being read", async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const path = "/Users/u/Desktop/shot.png";
      const { sent, daemon } = await dropLocal([path], { [path]: PNG }, true, gate);
      expect(composerDraft(daemon.store, "s").attachments).toHaveLength(1);
      act(() => setComposerDraft(daemon.store, "s", { text: "", attachments: [] }));
      expect(composerDraft(daemon.store, "s").attachments).toEqual([]);
      release();
      await act(async () => {
        await vi.waitFor(() => expect(sent.filter((body) => body.type === "read_file_range").length).toBeGreaterThanOrEqual(2));
        await afterQueuedWork();
      });
      expect(sent.map((body) => body.type)).not.toContain("save_pasted_image");
      expect(composerDraft(daemon.store, "s").attachments).toEqual([]);
    });

    it("keeps the order of the drop among the files dropped with it, as tags at once and as attachments once read", async () => {
      const paths = ["/Users/u/Desktop/one.png", "/Users/u/Desktop/two.pdf", "/Users/u/Desktop/three.jpg", "/Users/u/Desktop/four.txt"];
      const { daemon } = await dropLocal(paths, { [paths[0]!]: PNG, [paths[2]!]: PNG });
      expect(composerDraft(daemon.store, "s").attachments.map(({ name }) => name)).toEqual(["one.png", "two.pdf", "three.jpg", "four.txt"]);
      await attached(daemon.store, 4);
      expect(composerDraft(daemon.store, "s").attachments.map(({ name, image }) => [name, image])).toEqual([["one.png", true], ["two.pdf", false], ["three.jpg", true], ["four.txt", false]]);
    });

    it("shows a dropped image as an image with the wait indicator named for the file until it is read", async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const path = "/Users/u/Desktop/shot.png";
      const { daemon, container } = await dropLocal([path], { [path]: PNG }, true, gate);
      const chip = () => chips(container)[0]!;
      expect(chip().querySelector(`[aria-label="${t("composer.attaching", { name: isolate("shot.png") })}"]`)).not.toBeNull();
      expect(chip().getAttribute("data-attachment-chip")).toBe("image");
      release();
      await attached(daemon.store, 1);
      expect(chip().querySelector(`[aria-label="${t("composer.attaching", { name: isolate("shot.png") })}"]`)).toBeNull();
    });
  });

  it("opens an attachment's chip in the file viewer by its path, from the daemon's host, once the daemon holds it, giving focus back to the editor", async () => {
    const viewed: Array<{ file: unknown; returnFocus?: () => boolean }> = [];
    const { daemon, container, field } = setUp({ onViewFile: (file, returnFocus) => viewed.push({ file, returnFocus }) });
    paste(field(), [new File(["hello"], "notes.txt", { type: "text/plain" })]);
    // While it is being sent it opens nothing.
    expect(chips(container)[0]!.className).not.toContain("cursor-pointer");
    await click(chips(container)[0]);
    expect(viewed).toEqual([]);
    await attached(daemon.store, 1);
    expect(chips(container)[0]!.className).toContain("cursor-pointer");
    await click(chips(container)[0]);
    expect(viewed.map(({ file }) => file)).toEqual([{ link: "/home/u/.octoboard/run/s/attachments/notes.txt", project: "p" }]);
    expect(viewed[0]!.returnFocus!()).toBe(true);
    expect(document.activeElement).toBe(field());
  });

  describe("the chip the caret sits next to", () => {
    /** ⌘⇧O, the key that opens it (`OPEN_ATTACHMENT_BINDING`), pressed in the editor of a Mac host. */
    const pressOpen = (field: HTMLElement) => {
      const event = new KeyboardEvent("keydown", { key: "O", code: "KeyO", metaKey: true, shiftKey: true, bubbles: true, cancelable: true });
      act(() => {
        field.dispatchEvent(event);
      });
      return event;
    };
    /** What the composer's live regions say now. */
    const said = () => [...document.querySelectorAll("[aria-live], [role=status]")].map((region) => region.textContent).join(" ");

    it("opens in the file viewer with the shortcut, as a press on it does, once the daemon holds its file", async () => {
      const viewed: unknown[] = [];
      const { daemon, field } = setUp({ onViewFile: (file) => viewed.push(file) });
      act(() => field().focus());
      paste(field(), [new File(["hello"], "notes.txt", { type: "text/plain" })]);
      // While it is being sent it opens nothing, and the key goes no further.
      expect(pressOpen(field()).defaultPrevented).toBe(true);
      expect(viewed).toEqual([]);
      await attached(daemon.store, 1);
      pressOpen(field());
      expect(viewed).toEqual([{ link: "/home/u/.octoboard/run/s/attachments/notes.txt", project: "p" }]);
    });

    it("opens nothing where the caret is not next to a chip", async () => {
      const viewed: unknown[] = [];
      const { daemon, field } = setUp({ onViewFile: (file) => viewed.push(file) });
      act(() => field().focus());
      paste(field(), [new File(["hello"], "notes.txt", { type: "text/plain" })]);
      await attached(daemon.store, 1);
      typeInEditor(field(), `${editorValue(field())} more`);
      pressOpen(field());
      expect(viewed).toEqual([]);
    });

    /** Lets the composer say a chip the caret reached as focus came to the editor, once that focus move has been said. */
    const settleStatus = () => act(async () => void (await vi.advanceTimersByTimeAsync(AFTER_FOCUS_MOVE_DELAY_MS)));

    it("is said by its name and the key that opens it as the caret reaches it, after focus coming to the editor, and nothing once it leaves", async () => {
      fakeTimers();
      const { daemon, field } = setUp({ onViewFile: () => {} });
      act(() => field().focus());
      typeInEditor(field(), "see ");
      paste(field(), [new File(["hello"], "notes.txt", { type: "text/plain" })]);
      await attached(daemon.store, 1);
      const saying = t("composer.attachmentAtCaret", { name: isolate("notes.txt"), shortcut: "Shift+Command+O" });
      setEditorSelection(field(), 4);
      setEditorSelection(field(), editorValue(field()).length);
      // Focus has just come to the editor, which a screen reader says first.
      expect(said()).not.toContain(saying);
      await settleStatus();
      expect(said()).toContain(saying);
      setEditorSelection(field(), 1);
      expect(said()).not.toContain("notes.txt");
      // Long after focus came, the caret reaching it is said at once.
      setEditorSelection(field(), editorValue(field()).length);
      expect(said()).toContain(saying);
    });

    it("is said as being attached while its file is still being sent", async () => {
      fakeTimers();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const { daemon, field } = setUp({ onViewFile: () => {}, saveGate: gate });
      act(() => field().focus());
      paste(field(), [new File(["hello"], "notes.txt", { type: "text/plain" })]);
      setEditorSelection(field(), editorValue(field()).length);
      await settleStatus();
      expect(said()).toContain(t("composer.attaching", { name: isolate("notes.txt") }));
      release();
      await attached(daemon.store, 1);
    });

    it("is said by its name alone where nothing can view it", async () => {
      fakeTimers();
      const { daemon, field } = setUp();
      act(() => field().focus());
      paste(field(), [new File(["hello"], "plain.txt", { type: "text/plain" })]);
      await attached(daemon.store, 1);
      setEditorSelection(field(), editorValue(field()).length);
      await settleStatus();
      expect(said()).toContain("plain.txt");
      expect(said()).not.toContain("Shift+Command+O");
    });

    it("opens the one before the caret first, and the one after it where none is before", async () => {
      const viewed: unknown[] = [];
      const { daemon, field } = setUp({ onViewFile: (file) => viewed.push(file) });
      act(() => field().focus());
      paste(field(), [new File(["hello"], "notes.txt", { type: "text/plain" })]);
      await attached(daemon.store, 1);
      const marker = editorValue(field());
      typeInEditor(field(), `${marker}${marker}`);
      const at = marker.length;
      setEditorSelection(field(), at);
      pressOpen(field());
      expect(viewed).toHaveLength(1);
      setEditorSelection(field(), 0);
      pressOpen(field());
      expect(viewed).toHaveLength(2);
    });

    it("opens nothing with text selected, though the key is still taken", async () => {
      const viewed: unknown[] = [];
      const { daemon, field } = setUp({ onViewFile: (file) => viewed.push(file) });
      act(() => field().focus());
      paste(field(), [new File(["hello"], "notes.txt", { type: "text/plain" })]);
      await attached(daemon.store, 1);
      const length = editorValue(field()).length;
      setEditorSelection(field(), 0, length);
      expect(pressOpen(field()).defaultPrevented).toBe(true);
      expect(viewed).toEqual([]);
    });

    it("says a mention's chip by its name alone as the caret reaches it, after focus coming to the editor, and opens nothing with the key", async () => {
      fakeTimers();
      const viewed: unknown[] = [];
      const { field } = setUp({ onViewFile: (file) => viewed.push(file) });
      act(() => field().focus());
      const mention = tokenMarker({ kind: "mention", mention: "file", label: "app.ts", content: "src/app.ts" });
      typeInEditor(field(), `see ${mention}`);
      setEditorSelection(field(), editorValue(field()).length);
      // Focus has just come to the editor, which a screen reader says first.
      expect(said()).not.toContain("app.ts");
      await settleStatus();
      expect(said()).toContain("app.ts");
      expect(said()).not.toContain("Shift+Command+O");
      pressOpen(field());
      expect(viewed).toEqual([]);
      setEditorSelection(field(), 1);
      expect(said()).not.toContain("app.ts");
      // Long after focus came, the caret reaching it is said at once, from either side.
      setEditorSelection(field(), 4);
      expect(said()).toContain("app.ts");
    });

    it("says a directory's chip by its name", async () => {
      fakeTimers();
      const { field } = setUp();
      act(() => field().focus());
      typeInEditor(field(), tokenMarker({ kind: "mention", mention: "directory", label: "components", content: "src/components" }));
      setEditorSelection(field(), editorValue(field()).length);
      await settleStatus();
      expect(said()).toContain("components");
    });

    it("says a session's chip by the session's title while the session is known, else by the name it was given", async () => {
      fakeTimers();
      const { daemon, field } = setUp();
      act(() => field().focus());
      const known = tokenMarker({ kind: "mention", mention: "session", label: "Old name", content: "s" });
      const gone = tokenMarker({ kind: "mention", mention: "session", label: "Gone session", content: "gone" });
      typeInEditor(field(), `${known} and ${gone}`);
      setEditorSelection(field(), known.length);
      await settleStatus();
      const title = sessionChoiceTitle(t, daemon.store.getState().sessions.get("s")!);
      expect(said()).toContain(title);
      expect(said()).not.toContain("Old name");
      setEditorSelection(field(), editorValue(field()).length);
      expect(said()).toContain("Gone session");
    });

    it("says a session's chip once as the caret reaches it, not again as the session is renamed while the caret rests there", async () => {
      fakeTimers();
      const { daemon, field } = setUp();
      act(() => field().focus());
      const known = tokenMarker({ kind: "mention", mention: "session", label: "Old name", content: "s" });
      typeInEditor(field(), known);
      setEditorSelection(field(), known.length);
      await settleStatus();
      const before = said();
      expect(before).toContain(sessionChoiceTitle(t, daemon.store.getState().sessions.get("s")!));
      act(() => daemon.store.setState((state) => ({ sessions: new Map([["s", { ...state.sessions.get("s")!, title: "Renamed" }]]) })));
      await settleStatus();
      expect(said()).toBe(before);
      expect(said()).not.toContain("Renamed");
    });
  });

  /** A drop of `files` as the page reports it. */
  function drop(target: HTMLElement, files: Array<{ file: File; directory?: boolean }>, type = "drop") {
    const event = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
    const items = files.map(({ file, directory = false }) => ({ kind: "file", getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory: directory }) }));
    Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], items, dropEffect: "none" } });
    act(() => {
      target.dispatchEvent(event);
    });
    return event;
  }

  it("takes files dropped on the composer in a browser window, and marks the composer while a drag over it would be taken", async () => {
    const { daemon, container } = setUp();
    const section = container.querySelector("section")!;
    drop(section, [], "dragenter");
    expect(section.hasAttribute("data-file-drop")).toBe(true);
    drop(section, [], "dragleave");
    expect(section.hasAttribute("data-file-drop")).toBe(false);
    const event = drop(section, [{ file: new File(["hello"], "notes.txt", { type: "text/plain" }) }]);
    expect(event.defaultPrevented).toBe(true);
    await attached(daemon.store, 1);
    expect(composerDraft(daemon.store, "s").attachments[0]).toMatchObject({ name: "notes.txt", image: false, path: "/home/u/.octoboard/run/s/attachments/notes.txt" });
  });

  it("takes no drop while it is inert, behind the archive view, as the terminal takes none under its cover", () => {
    const { daemon, container } = setUp();
    const section = container.querySelector("section")!;
    container.setAttribute("inert", "");
    drop(section, [], "dragenter");
    expect(section.hasAttribute("data-file-drop")).toBe(false);
    const event = drop(section, [{ file: new File(["hello"], "notes.txt", { type: "text/plain" }) }]);
    expect(event.defaultPrevented).toBe(false);
    expect(composerDraft(daemon.store, "s").attachments).toEqual([]);
  });

  it("ignores a drag that carries no files", () => {
    const { container } = setUp();
    const section = container.querySelector("section")!;
    const event = new Event("dragenter", { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(event, "dataTransfer", { value: { types: ["text/plain"], items: [] } });
    act(() => {
      section.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(false);
    expect(section.hasAttribute("data-file-drop")).toBe(false);
  });

  async function pickFiles(container: HTMLElement, files: File[]) {
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: files });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  it.each([
    { suffix: " now", remaining: "now" },
    { suffix: "\nnow", remaining: "\nnow" },
  ])("adds a space after each picked attachment before $suffix", async ({ suffix, remaining }) => {
    const { daemon, container, sent, field } = setUp();
    typeInEditor(field(), `see selected${suffix}`);
    setEditorSelection(field(), 4, 12);
    await pickFiles(container, [
      new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" }),
      new File(["hello"], "notes.txt", { type: "text/plain" }),
    ]);
    await attached(daemon.store, 2);
    expect(sent.map((body) => body.type)).toEqual(["save_pasted_image", "create_attachment_upload", "write_attachment_part", "save_attachment"]);
    const { attachments } = composerDraft(daemon.store, "s");
    expect(attachments.map(({ name }) => name)).toEqual(["shot.png", "notes.txt"]);
    const inserted = attachments.map(({ id }) => tokenMarker({ kind: "attachment", id }) + " ").join("");
    expect(editorValue(field())).toBe(`see ${inserted}${remaining}`);
    expect(editorCaret(field())).toBe(4 + inserted.length);
  });

  it.each(["existing space", "no existing space"])("keeps only the original text after a picked attachment fails with %s", async (space) => {
    const { daemon, container, field } = setUp({ refuseSave: true });
    const text = space === "existing space" ? "see now" : "see\nnow";
    typeInEditor(field(), text);
    setEditorSelection(field(), 3);
    await pickFiles(container, [new File(["hello"], "notes.txt", { type: "text/plain" })]);
    await act(async () => {
      await vi.waitFor(() => expect(errorAlerts.getSnapshot()[0]?.title).toBe(t("terminal.dropFileFailedTitle")));
    });
    expect(composerDraft(daemon.store, "s").attachments).toEqual([]);
    expect(editorValue(field())).toBe(text);
  });

  it("leaves a file the daemon refused out of the message, and raises an alert for it", async () => {
    const { daemon, field } = setUp({ refuseSave: true });
    paste(field(), [new File(["hello"], "notes.txt", { type: "text/plain" })]);
    await act(async () => {
      await vi.waitFor(() => expect(errorAlerts.getSnapshot()).toHaveLength(1));
    });
    expect(errorAlerts.getSnapshot()[0]?.title).toBe(t("terminal.dropFileFailedTitle"));
    expect(composerDraft(daemon.store, "s").attachments).toEqual([]);
  });

  describe("the undo history", () => {

    it("keeps the user's earlier edits undoable when a refused file's chip leaves the text", async () => {
      const { field } = setUp({ refuseSave: true });
      act(() => field().focus());
      editApart(field(), 0, "hello world");
      editApart(field(), 5, "", 11);
      setEditorSelection(field(), 5);
      paste(field(), [new File(["hello"], "notes.txt", { type: "text/plain" })]);
      await act(async () => {
        await vi.waitFor(() => expect(errorAlerts.getSnapshot()).toHaveLength(1));
      });
      expect(editorValue(field())).toBe("hello");
      act(() => void undo(editorOf(field())));
      expect(editorValue(field())).toBe("hello world");
    });

    it("keeps the text and its undo history when the daemon refuses the send", async () => {
      const { container, field } = setUp({ refuseSend: true });
      act(() => field().focus());
      editApart(field(), 0, "hello world");
      editApart(field(), 5, "", 11);
      await click([...container.querySelectorAll("button")].find((button) => button.textContent === "Send")!);
      await act(async () => {
        await vi.waitFor(() => expect(errorAlerts.getSnapshot()).toHaveLength(1));
      });
      expect(editorValue(field())).toBe("hello");
      act(() => void undo(editorOf(field())));
      expect(editorValue(field())).toBe("hello world");
    });

    it("brings back nothing of a sent message on an undo after the send", async () => {
      const { container, field } = setUp();
      act(() => field().focus());
      editApart(field(), 0, "hello world");
      editApart(field(), 5, "", 11);
      await click([...container.querySelectorAll("button")].find((button) => button.textContent === "Send")!);
      expect(editorValue(field())).toBe("");
      act(() => void undo(editorOf(field())));
      expect(editorValue(field())).toBe("");
    });
  });

  it("refuses a dropped folder, as a drop on the terminal does, attaching nothing", async () => {
    const { daemon, container, sent } = setUp();
    drop(container.querySelector("section")!, [{ file: new File([""], "docs"), directory: true }]);
    await act(async () => {
      await vi.waitFor(() => expect(errorAlerts.getSnapshot()).toHaveLength(1));
    });
    expect(composerDraft(daemon.store, "s").attachments).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("cannot send while a file is still being sent, and can once it has arrived", async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => (finish = resolve));
    const sent: ClientRequestBody[] = [];
    const session = sessionOf("s", "c", "p", "Work", "idle");
    const daemon = testDaemon({
      state: snapshotState({ sessions: [session], messageQueues: {} }),
      request: async (body) => {
        sent.push(body);
        if (body.type === "create_attachment_upload") return { type: "attachment_upload_created", id: null, upload: "up-1" };
        if (body.type === "save_attachment") {
          await gate;
          return { type: "attachment_saved", id: null, path: "/home/u/notes.txt" };
        }
        return { type: "ack", id: null };
      },
    });
    const container = mountHost(<SessionComposer session={session} />, { daemon, platform: { kind: "browser", host: MAC_HOST } });
    paste(editorField(container), [new File(["hello"], "notes.txt", { type: "text/plain" })]);
    await act(async () => {
      await vi.waitFor(() => expect(sent.map((body) => body.type)).toContain("save_attachment"));
    });
    const send = () => [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Send")!;
    expect(container.textContent).toContain("notes.txt");
    expect(send().disabled || send().getAttribute("aria-disabled") === "true").toBe(true);
    finish();
    await attached(daemon.store, 1);
    expect(send().disabled || send().getAttribute("aria-disabled") === "true").toBe(false);
  });
});
