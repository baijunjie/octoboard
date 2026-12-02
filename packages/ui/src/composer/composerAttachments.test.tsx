// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { queuedMessage, sessionOf, snapshotState } from "../fixtures/builders";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { t } from "../i18n/language";
import { acknowledgeAllAlerts } from "../test/alertQueue";
import { afterQueuedWork } from "../test/clock";
import { MAX_PASTED_IMAGE_BYTES } from "../terminal/pastedImage";
import type { FileDragEvent, PlatformAdapter } from "../platform";
import type { ClientRequestBody } from "../protocol";
import type { Daemon } from "../store";
import { click } from "../test/dom";
import { MAC_HOST } from "../test/hosts";
import { mountHost } from "../test/mountHost";
import { encodeBase64, fileRangeReply, sampleBytes } from "../test/fileRange";
import { testDaemon } from "../test/testDaemon";
import { MAX_MESSAGE_IMAGES } from "./composerActions";
import { composerDraft, setComposerDraft } from "./composerDrafts";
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

function attachmentDescription(tag: Element): string {
  return (tag.getAttribute("aria-describedby") ?? "").split(/\s+/).map((id) => document.getElementById(id)?.textContent).join(" ");
}

function setUp({ platform, takesImages = true, refuseSave = false, onViewFile, localFiles = {}, readGate, refuseImages = false, queue = [] }: { queue?: ReturnType<typeof queuedMessage>[]; refuseImages?: boolean; readGate?: Promise<void>; localFiles?: Record<string, Uint8Array>; platform?: PlatformAdapter; takesImages?: boolean; refuseSave?: boolean; onViewFile?: (file: ViewedFile, returnFocus?: () => boolean) => void } = {}) {
  const sent: ClientRequestBody[] = [];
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
          return { type: "pasted_image_saved", id: null, path: "/home/u/.octoboard/run/s/pasted/paste-1.png" };
        case "create_attachment_upload": return { type: "attachment_upload_created", id: null, upload: "up-1" };
        case "save_attachment":
          if (refuseSave) throw daemonError("limit_exceeded", { limit: "attachment_upload_bytes", max: "104857600" });
          return { type: "attachment_saved", id: null, path: "/home/u/.octoboard/run/s/attachments/notes.txt" };
        case "create_queued_message": return { type: "queued_message_created", id: null, message: "new" };
        default: return { type: "ack", id: null };
      }
    },
  });
  const container = mountHost(<SessionComposer session={session} onViewFile={onViewFile} />, { daemon, platform: platform ?? { kind: "browser", host: MAC_HOST } });
  const field = () => container.querySelector<HTMLTextAreaElement>("textarea")!;
  return { sent, daemon, container, field };
}

function paste(field: HTMLTextAreaElement, files: File[], text = "") {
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
    const send = [...container.querySelectorAll("button")].find((b) => b.textContent === "Send")!;
    await click(send);
    expect(sent[sent.length - 1]).toEqual({
      type: "create_queued_message",
      session: "s",
      text: "",
      images: ["/home/u/.octoboard/run/s/pasted/paste-1.png"],
      files: ["/home/u/.octoboard/run/s/attachments/notes.txt"],
      mode: "now",
    });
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
    expect(paste(field(), [], "some text").defaultPrevented).toBe(false);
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
    expect(container.querySelector("[data-attachment]")?.querySelector('[role="progressbar"], [aria-label*="shot.png"]')).not.toBeNull();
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

    it("describes a pasted clipboard image as an image where the agent takes images", async () => {
      const { daemon, field, container } = withClipboard(async () => png());
      paste(field(), []);
      await attached(daemon.store, 1);
      expect(attachmentDescription(container.querySelector("[data-attachment]")!)).toContain(t("composer.image"));
    });

    it("is left to the field, nothing read, where the agent takes no images or the window is a browser's", () => {
      const readImage = vi.fn(async () => png());
      expect(paste(withClipboard(readImage, { takesImages: false }).field(), []).defaultPrevented).toBe(false);
      expect(paste(withClipboard(readImage, { kind: "browser" }).field(), []).defaultPrevented).toBe(false);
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
      expect(paste(noRead.field(), []).defaultPrevented).toBe(false);
      const noClipboard = setUp({ platform: { kind: "browser", host: MAC_HOST } });
      expect(paste(noClipboard.field(), []).defaultPrevented).toBe(false);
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
      const { daemon, field } = withClipboard(async () => {
        await gate;
        return png();
      }, { queue: [queuedMessage({ id: "m", text: "queued" })] });
      paste(field(), []);
      const [pending] = composerDraft(daemon.store, "s").attachments;
      // As an edit begins, the composer's attachments go to the message set aside.
      act(() => setComposerDraft(daemon.store, "s", { text: "", attachments: [], editing: { message: "m", images: [], files: [], set: { text: "", attachments: [pending!] } } }));
      release();
      await act(async () => {
        await vi.waitFor(() => expect(composerDraft(daemon.store, "s").editing?.set.attachments[0]?.path).toBeDefined());
      });
      expect(composerDraft(daemon.store, "s").editing?.set.attachments[0]).toMatchObject({ id: pending!.id, image: true });
    });

    it("counts the clipboard image among the message's images, so an eleventh one keeps the message from being sent", async () => {
      const { sent, daemon, field, container } = withClipboard(async () => png());
      const held = Array.from({ length: MAX_MESSAGE_IMAGES }, (_, index) => ({ id: `i${index}`, name: `shot-${index}.png`, image: true, path: `/home/u/shot-${index}.png` }));
      act(() => setComposerDraft(daemon.store, "s", { text: "", attachments: held }));
      paste(field(), []);
      await attached(daemon.store, MAX_MESSAGE_IMAGES + 1);
      expect(composerDraft(daemon.store, "s").attachments.filter((attachment) => attachment.image)).toHaveLength(MAX_MESSAGE_IMAGES + 1);
      await click([...container.querySelectorAll("button")].find((b) => b.textContent === "Send"));
      expect(sent.map((body) => body.type)).not.toContain("create_queued_message");
      expect(document.body.textContent).toContain(t("composer.tooManyImages", { count: MAX_MESSAGE_IMAGES }));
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

    it("is skipped, and nothing is sent, where its tag was removed while the file was being read", async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const path = "/Users/u/Desktop/shot.png";
      const { sent, daemon, container } = await dropLocal([path], { [path]: PNG }, true, gate);
      expect(composerDraft(daemon.store, "s").attachments).toHaveLength(1);
      await click(container.querySelector("[data-attachment] button"));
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

    it("describes a dropped image as an image while showing the wait indicator named for the file", async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const path = "/Users/u/Desktop/shot.png";
      const { daemon, container } = await dropLocal([path], { [path]: PNG }, true, gate);
      const tag = container.querySelector("[data-attachment]")!;
      expect(tag.querySelector(`[aria-label="${t("composer.attaching", { name: "shot.png" })}"]`)).not.toBeNull();
      expect(attachmentDescription(tag)).toContain(t("composer.image"));
      release();
      await attached(daemon.store, 1);
      expect(container.querySelector("[data-attachment]")!.querySelector(`[aria-label="${t("composer.attaching", { name: "shot.png" })}"]`)).toBeNull();
    });
  });

  describe("an attachment's remove button", () => {
    function attachedFile() {
      const base = setUp();
      act(() => setComposerDraft(base.daemon.store, "s", { text: "", attachments: [{ id: "a1", name: "report.pdf", image: false, path: "/Users/u/report.pdf" }] }));
      return { ...base, remove: () => base.container.querySelector<HTMLButtonElement>("[data-attachment] button")! };
    }

    it("is round and takes a fill on hover and while pressed", () => {
      const { remove } = attachedFile();
      expect(remove().className).toContain("rounded-full");
      expect(remove().className).toContain("hover:bg-");
      expect(remove().className).toContain("active:bg-");
    });

    it("has the bare Remove for its name and its tooltip, and nothing it is described by", async () => {
      const { remove } = attachedFile();
      act(() => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      });
      await act(async () => {});
      act(() => remove().focus());
      await act(async () => {});
      expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Remove");
      expect(remove().getAttribute("aria-label")).toBe("Remove");
      expect(remove().getAttribute("aria-describedby")).toBeFalsy();
      act(() => remove().blur());
      expect(document.querySelector('[role="tooltip"]')).toBeNull();
    });
  });

  it("removes an attachment", async () => {
    const { daemon, container, field } = setUp();
    paste(field(), [new File(["hello"], "notes.txt", { type: "text/plain" })]);
    await attached(daemon.store, 1);
    await click(container.querySelector("[data-attachment] button"));
    expect(composerDraft(daemon.store, "s").attachments).toEqual([]);
  });

  it("removes the focused attachment with Delete, keeping focus in the group, and hands focus to the text area when the last goes", async () => {
    const { daemon, container, field } = setUp();
    paste(field(), [new File(["a"], "a.txt", { type: "text/plain" }), new File(["b"], "b.txt", { type: "text/plain" })]);
    await attached(daemon.store, 2);
    const tag = (name: string) => [...container.querySelectorAll<HTMLElement>("[data-attachment]")].find((element) => element.textContent?.includes(name))!;
    const press = (element: HTMLElement, key: string) => act(() => {
      element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      element.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true }));
    });
    act(() => tag("a.txt").focus());
    press(tag("a.txt"), "Delete");
    expect(composerDraft(daemon.store, "s").attachments.map(({ name }) => name)).toEqual(["b.txt"]);
    expect(document.activeElement?.closest("[data-attachment]")?.textContent).toContain("b.txt");
    press(tag("b.txt"), "Delete");
    expect(composerDraft(daemon.store, "s").attachments).toEqual([]);
    expect(document.activeElement).toBe(field());
  });

  describe("in the bottom toolbar", () => {
    const three = [1, 2, 3].map((n) => ({ id: `a${n}`, name: `file${n}.txt`, image: false, path: `/Users/u/file${n}.txt` }));
    const tags = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>("[data-attachment]")];
    const attachButton = (container: HTMLElement) => container.querySelector<HTMLButtonElement>(`button[aria-label="${t("composer.attach")}"]`)!;
    const key = (element: HTMLElement, name: string) => act(() => {
      element.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
      element.dispatchEvent(new KeyboardEvent("keyup", { key: name, bubbles: true, cancelable: true }));
    });

    it("sits in the one row of Attach, after it and before the mode selector and the send button, which keep their size", () => {
      const { daemon, container } = setUp();
      act(() => setComposerDraft(daemon.store, "s", { text: "x", attachments: three }));
      const row = attachButton(container).parentElement!;
      const select = container.querySelector<HTMLElement>('[data-slot="select-trigger"]')!;
      const send = [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Send")!;
      for (const tag of tags(container)) expect(row.contains(tag)).toBe(true);
      expect(row.contains(select)).toBe(true);
      expect(row.contains(send)).toBe(true);
      const follows = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      expect(follows(attachButton(container), tags(container)[0]!)).toBe(true);
      expect(follows(tags(container).at(-1)!, select)).toBe(true);
      // The trailing group holds the selector and the send button and never shrinks.
      const group = send.parentElement!;
      expect(group.contains(select)).toBe(true);
      expect(group.className.split(" ")).toContain("shrink-0");
    });

    it("limits a tag's width so a long name is cut, and names the whole file where it is cut", () => {
      const { daemon, container } = setUp();
      const name = "a-very-long-attachment-file-name-that-will-not-fit.txt";
      act(() => setComposerDraft(daemon.store, "s", { text: "", attachments: [{ id: "a1", name, image: false, path: `/Users/u/${name}` }] }));
      expect(tags(container)[0]!.className.split(" ")).toContain("max-w-48");
      expect(tags(container)[0]!.textContent).toContain(name);
    });

    it("keeps one tab stop for the files, which the arrow keys move along", () => {
      const { daemon, container } = setUp();
      act(() => setComposerDraft(daemon.store, "s", { text: "", attachments: three }));
      const stops = () => tags(container).filter((tag) => (tag.closest<HTMLElement>('[role="row"]') ?? tag).tabIndex === 0);
      act(() => tags(container)[0]!.focus());
      key(tags(container)[0]!, "ArrowRight");
      expect(document.activeElement?.closest("[data-attachment]")?.getAttribute("data-attachment")).toBe("a2");
      key(document.activeElement as HTMLElement, "ArrowRight");
      expect(document.activeElement?.closest("[data-attachment]")?.getAttribute("data-attachment")).toBe("a3");
      key(document.activeElement as HTMLElement, "ArrowLeft");
      expect(document.activeElement?.closest("[data-attachment]")?.getAttribute("data-attachment")).toBe("a2");
      expect(stops()).toHaveLength(1);
    });

    it("opens the focused file in the viewer with Enter", () => {
      const viewed: unknown[] = [];
      const { daemon, container } = setUp({ onViewFile: (file) => viewed.push(file) });
      act(() => setComposerDraft(daemon.store, "s", { text: "", attachments: three }));
      act(() => tags(container)[1]!.focus());
      key(tags(container)[1]!, "Enter");
      expect(viewed).toHaveLength(1);
      expect(JSON.stringify(viewed[0])).toContain("file2.txt");
    });

    it("removes the focused file with Backspace as well as Delete", () => {
      const { daemon, container } = setUp();
      act(() => setComposerDraft(daemon.store, "s", { text: "", attachments: three }));
      act(() => tags(container)[1]!.focus());
      key(tags(container)[1]!, "Backspace");
      expect(composerDraft(daemon.store, "s").attachments.map(({ id }) => id)).toEqual(["a1", "a3"]);
    });
  });

  it("describes a tag that has its path from its first render, and keeps that once the keyboard is in use", () => {
    const { daemon, container } = setUp({ onViewFile: () => {} });
    // As a file dropped in the desktop window, or a message being edited, brings it: the path is there at once.
    act(() => setComposerDraft(daemon.store, "s", { text: "", attachments: [{ id: "a1", name: "report.pdf", image: false, path: "/Users/u/report.pdf" }] }));
    const row = () => container.querySelector<HTMLElement>('[data-attachment="a1"]')!.closest<HTMLElement>('[role="row"]') ?? container.querySelector<HTMLElement>('[data-attachment="a1"]')!;
    const description = () => attachmentDescription(row());
    expect(description()).toContain("Opens in the file viewer");
    // A key press puts React Aria in keyboard modality, where it writes the tag's own description (how to remove it).
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }));
    });
    act(() => row().focus());
    expect(description()).toContain("Press Delete to remove tag");
    expect(description()).toContain("Opens in the file viewer");
  });

  it("says that an attachment opens in the file viewer, and gives one still being sent no action, pointer or hover tint", async () => {
    const { daemon, container, field } = setUp({ onViewFile: () => {} });
    paste(field(), [new File(["hello"], "notes.txt", { type: "text/plain" })]);
    const tag = () => container.querySelector<HTMLElement>("[data-attachment]")!;
    const description = () => attachmentDescription(tag());
    // While it is being sent.
    expect(description()).not.toContain("Opens in the file viewer");
    expect(tag().className).toContain("cursor-default");
    await attached(daemon.store, 1);
    expect(description()).toContain("Opens in the file viewer");
    expect(tag().className).not.toContain("cursor-default");
  });

  it("opens an attachment in the file viewer by its path, from the daemon's host, and gives focus back to it", async () => {
    const viewed: Array<{ file: unknown; returnFocus?: () => boolean }> = [];
    const { daemon, container, field } = setUp({ onViewFile: (file, returnFocus) => viewed.push({ file, returnFocus }) });
    paste(field(), [new File(["hello"], "notes.txt", { type: "text/plain" })]);
    await attached(daemon.store, 1);
    const tag = container.querySelector<HTMLElement>("[data-attachment]")!;
    await click(tag);
    expect(viewed.map(({ file }) => file)).toEqual([{ link: "/home/u/.octoboard/run/s/attachments/notes.txt", project: "p" }]);
    act(() => field().focus());
    expect(viewed[0]!.returnFocus!()).toBe(true);
    expect(document.activeElement).toBe(container.querySelector("[data-attachment]"));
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

  it("takes the files picked with the attach button", async () => {
    const { daemon, container, sent } = setUp();
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["hello"], "notes.txt", { type: "text/plain" })] });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await attached(daemon.store, 1);
    expect(sent.map((body) => body.type)).toEqual(["create_attachment_upload", "write_attachment_part", "save_attachment"]);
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
    paste(container.querySelector("textarea")!, [new File(["hello"], "notes.txt", { type: "text/plain" })]);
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
