import { describe, expect, it } from "vitest";

import {
  draftOfShown,
  expandSegments,
  expandText,
  placedAttachmentIds,
  readsEverySegment,
  segmentsOfMessage,
  segmentsOfText,
  sessionIdSegments,
  textOfSegments,
  tokenAtCaret,
  TOKEN_CLOSE,
  TOKEN_OPEN,
  tokenMarker,
  wireSegments,
  type DraftSegment,
  type MentionChip,
} from "./draftSegments";

const file: MentionChip = { kind: "mention", mention: "file", label: "app.ts", content: "src/app.ts" };
const spaced: MentionChip = { kind: "mention", mention: "directory", label: "my docs", content: "'my docs'" };
const session: MentionChip = { kind: "mention", mention: "session", label: "Fix the build", content: "0b1c-22" };

describe("the draft's segments", () => {
  it("reads a plain-text draft as one text segment, and an empty one as none", () => {
    expect(segmentsOfText("just text")).toEqual([{ kind: "text", text: "just text" }]);
    expect(segmentsOfText("")).toEqual([]);
  });

  it("holds each token as one marker, the same chip always as the same one, and reads them back in order", () => {
    expect(tokenMarker(file)).toBe(tokenMarker({ ...file }));
    expect(tokenMarker(file)).not.toBe(tokenMarker(session));
    const segments: DraftSegment[] = [{ kind: "text", text: "see " }, file, { kind: "text", text: " and " }, session];
    const text = textOfSegments(segments);
    expect(text.startsWith(`see ${TOKEN_OPEN}`)).toBe(true);
    expect(segmentsOfText(text)).toEqual(segments);
    expect(segmentsOfText(`${tokenMarker(file)}${tokenMarker(spaced)}`)).toEqual([file, spaced]);
  });

  it("drops a marker this window never gave out", () => {
    expect(segmentsOfText(`a${TOKEN_OPEN}999999${TOKEN_CLOSE}b`)).toEqual([{ kind: "text", text: "ab" }]);
  });

  it("expands every token to the full content it sends: a path, quoted where it holds whitespace; a session's id alone", () => {
    expect(expandSegments([{ kind: "text", text: "look at " }, spaced, { kind: "text", text: " for " }, session])).toBe("look at 'my docs' for 0b1c-22");
    expect(expandText(`open ${tokenMarker(file)}`)).toBe("open src/app.ts");
  });

  it("carries the segments as the protocol does", () => {
    expect(wireSegments([{ kind: "text", text: "a " }, file])).toEqual([
      { kind: "text", text: "a " },
      { kind: "mention", mention: "file", label: "app.ts", content: "src/app.ts" },
    ]);
  });
});

describe("a queued message's segments", () => {
  it("are its text, mentions, images and files in order", () => {
    expect(segmentsOfMessage({ segments: [{ kind: "image", path: "/a.png" }, ...wireSegments([{ kind: "text", text: " see " }, file]), { kind: "file", path: "/b.md" }] })).toEqual([
      { kind: "image", path: "/a.png" },
      { kind: "text", text: " see " },
      file,
      { kind: "file", path: "/b.md" },
    ]);
  });

  it("leave out a segment of a kind this client does not know", () => {
    const newer = [{ kind: "text", text: "x" }, { kind: "video", path: "/a.mp4" }, { kind: "mention", mention: "url", label: "u", content: "x" }] as unknown as Parameters<typeof segmentsOfMessage>[0]["segments"];
    expect(segmentsOfMessage({ segments: newer })).toEqual([{ kind: "text", text: "x" }]);
  });

  it("tell whether every segment of a message is read, none left out", () => {
    expect(readsEverySegment({ segments: [{ kind: "text", text: "x" }, { kind: "file", path: "/a.md" }] })).toBe(true);
    const newer = [{ kind: "text", text: "x" }, { kind: "video", path: "/a.mp4" }] as unknown as Parameters<typeof readsEverySegment>[0]["segments"];
    expect(readsEverySegment({ segments: newer })).toBe(false);
    const newerMention = [{ kind: "mention", mention: "issue", label: "#12", content: "https://example.com/12" }] as unknown as Parameters<typeof readsEverySegment>[0]["segments"];
    expect(readsEverySegment({ segments: newerMention })).toBe(false);
  });

  it("leave out a segment that is not whole, as a clipboard written by anything may hold", () => {
    const malformed = [
      { kind: "mention", mention: "file" },
      { kind: "mention", mention: "file", label: 1, content: "src/a.ts" },
      { kind: "mention", mention: "session", label: "Work", content: null },
      { kind: "text", text: 3 },
      { kind: "text", text: "kept" },
    ] as unknown as Parameters<typeof segmentsOfMessage>[0]["segments"];
    expect(segmentsOfMessage({ segments: malformed })).toEqual([{ kind: "text", text: "kept" }]);
  });
});

describe("an attachment token", () => {
  const image = { id: "i1", name: "shot.png", image: true, path: "/tmp/shot.png" };
  const pending = { id: "f1", name: "notes.md", image: false };
  const text = `before ${tokenMarker({ kind: "attachment", id: "i1" })} after ${tokenMarker({ kind: "attachment", id: "f1" })}`;

  it("is placed in the text, read back by its id", () => {
    expect(placedAttachmentIds(text)).toEqual(["i1", "f1"]);
  });

  it("is the chip the caret sits next to, as the token itself: the one ending at the caret first, else the one starting there", () => {
    const image = tokenMarker({ kind: "attachment", id: "i1" });
    const second = tokenMarker({ kind: "attachment", id: "f1" });
    const mention = tokenMarker(file);
    expect(tokenAtCaret(`a ${image} b`, 2)).toEqual({ kind: "attachment", id: "i1" });
    expect(tokenAtCaret(`a ${image} b`, 2 + image.length)).toEqual({ kind: "attachment", id: "i1" });
    expect(tokenAtCaret(`${image}${second}`, image.length)).toEqual({ kind: "attachment", id: "i1" });
    expect(tokenAtCaret(`a ${image} b`, 1)).toBeUndefined();
    // A mention's chip is the mention, not an attachment, and wins where it ends at the caret.
    expect(tokenAtCaret(`a ${mention} b`, 2)).toEqual(file);
    expect(tokenAtCaret(`a ${mention} b`, 2 + mention.length)).toEqual(file);
    expect(tokenAtCaret(`${mention}${image}`, mention.length)).toEqual(file);
    expect(tokenAtCaret(`${mention}${image}`, mention.length + image.length)).toEqual({ kind: "attachment", id: "i1" });
  });

  it("goes as an image or a file by its path where it stands, left out while it has no path", () => {
    expect(wireSegments(segmentsOfText(text), [image, pending])).toEqual([
      { kind: "text", text: "before " },
      { kind: "image", path: "/tmp/shot.png" },
      { kind: "text", text: " after " },
    ]);
    expect(wireSegments(segmentsOfText(text), [image, { ...pending, path: "/my docs/notes.md" }]).at(-1)).toEqual({ kind: "file", path: "/my docs/notes.md" });
  });

  it("is written out as its path in copied text, its name while it has none", () => {
    expect(expandText(text, [image, pending])).toBe("before /tmp/shot.png after notes.md");
  });

  it("comes back from a queued message's images and files where they stood", () => {
    let count = 0;
    const draft = draftOfShown([{ kind: "file", path: "/a.md" }, { kind: "text", text: " and " }, { kind: "image", path: "/b.png" }], (path, isImage) => ({ id: `n${++count}`, name: path.slice(1), image: isImage, path }));
    expect(draft.attachments).toEqual([{ id: "n1", name: "a.md", image: false, path: "/a.md" }, { id: "n2", name: "b.png", image: true, path: "/b.png" }]);
    expect(placedAttachmentIds(draft.text)).toEqual(["n1", "n2"]);
    expect(segmentsOfText(draft.text)[1]).toEqual({ kind: "text", text: " and " });
  });
});

describe("session ids in sent text", () => {
  it("become chips of the sessions known, every other word staying text", () => {
    const titles: Record<string, string> = { "0b1c-22": "Fix the build" };
    expect(sessionIdSegments("ask 0b1c-22 about 0b1c-23", (id) => titles[id])).toEqual([
      { kind: "text", text: "ask " },
      session,
      { kind: "text", text: " about 0b1c-23" },
    ]);
    expect(sessionIdSegments("nothing here", () => undefined)).toEqual([{ kind: "text", text: "nothing here" }]);
  });
});
