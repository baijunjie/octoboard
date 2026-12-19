// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { errorAlerts } from "../components/alerts/errorAlerts";
import { sessionOf, snapshotState } from "../fixtures/builders";
import type { ClientRequestBody } from "../protocol";
import { acknowledgeAllAlerts } from "../test/alertQueue";
import { daemonError } from "../test/daemonError";
import { testDaemon } from "../test/testDaemon";
import { attachFiles, attachLocalPaths, draftsHeldBack, messageText, placedAttachments } from "./attachments";
import type { ComposerAttachment } from "./composerDrafts";
import { tokenMarker } from "./draftSegments";
import type { DraftSlot } from "./draftSlot";

afterEach(() => acknowledgeAllAlerts());

/** A slot that is no session's draft: a text and attachments held in memory, as a form field would hold them. */
function memorySlot(): { slot: DraftSlot; draft: { text: string; attachments: readonly ComposerAttachment[] } } {
  const draft = { text: "", attachments: [] as readonly ComposerAttachment[] };
  const withoutIds = (ids: ReadonlySet<string>) => {
    draft.attachments = draft.attachments.filter((one) => !ids.has(one.id));
    for (const id of ids) draft.text = draft.text.replaceAll(tokenMarker({ kind: "attachment", id }), "");
  };
  const slot: DraftSlot = {
    session: "s",
    holds: (id) => draft.attachments.some((one) => one.id === id),
    add: (attachments) => {
      draft.attachments = [...draft.attachments, ...attachments];
    },
    place: (attachments) => {
      slot.add(attachments);
      draft.text += attachments.map((one) => tokenMarker({ kind: "attachment", id: one.id })).join("");
    },
    change: (change) => {
      draft.attachments = change(draft.attachments);
    },
    remove: withoutIds,
    removeWaiting: (ids) => withoutIds(new Set(draft.attachments.filter((one) => ids.has(one.id) && one.path === undefined).map((one) => one.id))),
  };
  return { slot, draft };
}

function uploads(refuse = false) {
  const sent: ClientRequestBody[] = [];
  const daemon = testDaemon({
    state: snapshotState({ sessions: [sessionOf("s", "c", "p", "Work", "idle")] }),
    request: async (body) => {
      sent.push(body);
      if (body.type === "create_attachment_upload") return { type: "attachment_upload_created", id: null, upload: "up-1" };
      if (body.type === "save_attachment") {
        if (refuse) throw daemonError("limit_exceeded", { limit: "attachment_upload_bytes", max: "1" });
        return { type: "attachment_saved", id: null, path: "/home/u/.octoboard/run/s/attachments/notes.txt" };
      }
      return { type: "ack", id: null };
    },
  });
  const latest = () => ({ t: ((key: string) => key) as never, request: daemon.request, attachmentLimits: { max_bytes: 1024, max_part_bytes: 1024 }, takesImages: () => false });
  return { sent, latest };
}

describe("attachments against a slot that is no session's draft", () => {
  it("places a picked file at once, and gives it its path as it arrives", async () => {
    const { slot, draft } = memorySlot();
    const { latest } = uploads();
    attachFiles(slot, [{ file: new File(["hello"], "notes.txt"), folder: false }], latest);
    expect(draft.attachments.map(({ name, path }) => ({ name, path }))).toEqual([{ name: "notes.txt", path: undefined }]);
    expect(draft.text).toBe(tokenMarker({ kind: "attachment", id: draft.attachments[0]!.id }));
    await vi.waitFor(() => expect(draft.attachments[0]?.path).toBe("/home/u/.octoboard/run/s/attachments/notes.txt"));
  });

  it("takes a refused file and its token back out", async () => {
    const { slot, draft } = memorySlot();
    const { latest } = uploads(true);
    attachFiles(slot, [{ file: new File(["hello"], "notes.txt"), folder: false }], latest);
    await vi.waitFor(() => expect(draft.attachments).toEqual([]));
    expect(draft.text).toBe("");
    expect(errorAlerts.getSnapshot().length).toBeGreaterThan(0);
  });

  it("attaches files given by their own paths with no upload", () => {
    const { slot, draft } = memorySlot();
    const { sent, latest } = uploads();
    attachLocalPaths(slot, ["/Users/u/report.pdf"], "unix", latest);
    expect(draft.attachments.map(({ name, image, path }) => ({ name, image, path }))).toEqual([{ name: "report.pdf", image: false, path: "/Users/u/report.pdf" }]);
    expect(sent).toEqual([]);
  });

  it("carries the attachments a text holds the token of", () => {
    const image = { id: "a", name: "a.png", image: true, path: "/a.png" };
    const draft = { text: tokenMarker({ kind: "attachment", id: "a" }), attachments: [image, { ...image, id: "b" }] };
    expect(placedAttachments(draft).map((one) => one.id)).toEqual(["a"]);
    expect(messageText("\n  \nhi  ")).toBe("hi");
  });

  it("holds a message back only while a placed attachment has no path, whatever the number of images", () => {
    const images = Array.from({ length: 25 }, (_, index) => ({ id: `i${index}`, name: `${index}.png`, image: true, path: `/${index}.png` }));
    const text = (list: readonly { id: string }[]) => list.map(({ id }) => tokenMarker({ kind: "attachment", id })).join("");
    expect(draftsHeldBack([{ text: text(images), attachments: images }])).toBeUndefined();
    // Over several drafts together, as a question set's fields are.
    expect(draftsHeldBack([{ text: text(images.slice(0, 13)), attachments: images.slice(0, 13) }, { text: text(images.slice(13)), attachments: images.slice(13) }])).toBeUndefined();
    const waiting = [...images, { id: "w", name: "w.png", image: true, path: undefined }];
    expect(draftsHeldBack([{ text: text(waiting), attachments: waiting }])).toBe("attaching");
    // A pathless attachment whose token was deleted is not sent, so it holds nothing back.
    expect(draftsHeldBack([{ text: text(images), attachments: waiting }])).toBeUndefined();
  });
});
