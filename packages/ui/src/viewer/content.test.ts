import { describe, expect, it } from "vitest";

import type { FileContent } from "../protocol";
import { bodiesFailure, bodyFromFileContent, ChangeBodiesError, changePresentation, changeStatus, imageMediaTypeOfName, textBody, tooLargeBody, type ViewerChange, type ViewerChangeSide } from "./content";

const textFile = (text: string): FileContent => ({ size: text.length, kind: "text", media_type: null, text, data: null });
const binaryFile = (media_type: string | null): FileContent => ({ size: 3, kind: "binary", media_type, text: null, data: "AAEC" });

it.each([
  ["a text body is code", "src/a.ts", textFile("x"), { kind: "text", text: "x", size: 1 }],
  ["a recognised image is an image", "a.png", binaryFile("image/png"), { kind: "image", mediaType: "image/png", url: "data:image/png;base64,AAEC", size: 3 }],
  ["any other binary body is unsupported", "a.wasm", binaryFile(null), { kind: "binary", size: 3 }],
])("%s", (_, path, file, body) => {
  expect(bodyFromFileContent(path, file)).toEqual(body);
});

it("treats a body of a kind this build does not know as binary, an image among them where it names one", () => {
  const future = (media_type: string | null): FileContent => ({ size: 3, kind: "from_a_newer_daemon", media_type, text: null, data: "AAEC" });
  expect(bodyFromFileContent("a.wasm", future(null))).toEqual({ kind: "binary", size: 3 });
  expect(bodyFromFileContent("a.png", future("image/png"))).toMatchObject({ kind: "image", mediaType: "image/png" });
});

it("shows an SVG, which arrives as text, as an image that keeps its text", () => {
  const body = bodyFromFileContent("logo.SVG", textFile("<svg/>"));
  expect(body).toMatchObject({ kind: "image", mediaType: "image/svg+xml", text: "<svg/>" });
  expect(body.kind === "image" && body.url).toBe("data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E");
});

const TYPE_CHANGE = "diff --git a/t b/t\ndeleted file mode 100644\n@@ -1 +0,0 @@\n-x\ndiff --git a/t b/t\nnew file mode 120000\n@@ -0,0 +1 @@\n+y\n";

const text = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "file", body: { kind: "text", text: "x", size: 1 } });
const image = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "file", body: { kind: "image", mediaType: "image/png", url: "data:", size: 1 } });
const binary = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "file", body: { kind: "binary", size: 1 } });
const svg = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "file", body: textBody(path, "<svg/>") });
const link = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "symlink" });
const absent: ViewerChangeSide = { state: "absent" };
const outside: ViewerChangeSide = { state: "out_of_scope", repositoryPath: "lib/a.ts" };

it.each<[string, ViewerChange, string, string]>([
  ["an added file", { old: absent, new: text("a.ts"), patch: "@@" }, "added", "text"],
  ["a deleted file", { old: text("a.ts"), new: absent, patch: "@@" }, "deleted", "text"],
  ["a text change without a patch", { old: text("a.ts"), new: text("a.ts") }, "modified", "unreadable"],
  ["a renamed file with a patch", { old: link("a.ts"), new: link("b.ts"), patch: "@@ -1 +1 @@\n-a\n+b\n" }, "renamed", "text"],
  ["a file that became a link", { old: text("a.ts"), new: link("a.ts"), patch: TYPE_CHANGE }, "typeChanged", "text"],
  ["an untracked file, alone", { old: absent, new: text("a.ts") }, "added", "single"],
  ["an untracked link, alone", { old: absent, new: link("a.ts") }, "added", "notFile"],
  ["a rename with the same content on both sides", { old: text("a.ts"), new: text("b.ts"), patch: "" }, "renamed", "renamedUnchanged"],
  ["a rename that is only a rename header", { old: text("a.ts"), new: text("b.ts"), patch: "diff --git a/a.ts b/b.ts\nsimilarity index 100%\nrename from a.ts\nrename to b.ts\n" }, "renamed", "renamedUnchanged"],
  ["a rename git calls binary, over text bodies", { old: text("a.ts"), new: text("b.ts"), patch: "diff --git a/a.ts b/b.ts\nBinary files a/a.ts and b/b.ts differ\n" }, "renamed", "text"],
  ["a rename that only changed the mode", { old: text("a.ts"), new: text("b.ts"), patch: "diff --git a/a.ts b/b.ts\nold mode 100644\nnew mode 100755\n" }, "renamed", "text"],
  ["a change committed since it was listed", { old: text("a.ts"), new: text("a.ts"), patch: "" }, "modified", "identical"],
  ["a change that could not be read", { old: link("a.ts"), new: link("a.ts"), patch: "@@", unavailable: "Too large." }, "modified", "unreadable"],
  ["a link without a patch", { old: link("a.ts"), new: link("a.ts") }, "modified", "unreadable"],
  ["a changed image", { old: image("a.png"), new: image("a.png") }, "modified", "image"],
  ["an added image", { old: absent, new: image("a.png") }, "added", "image"],
  ["an added image with a patch", { old: absent, new: image("a.png"), patch: "Binary files differ" }, "added", "image"],
  ["a changed binary", { old: binary("a.bin"), new: binary("a.bin") }, "modified", "binary"],
  ["an added binary with a patch", { old: absent, new: binary("a.bin"), patch: "Binary files differ" }, "added", "binary"],
  ["an untracked SVG, alone", { old: absent, new: svg("a.svg") }, "added", "single"],
  ["an untracked binary, alone", { old: absent, new: binary("a.bin") }, "added", "single"],
  ["a deleted SVG, alone", { old: svg("a.svg"), new: absent }, "deleted", "single"],
  ["an SVG added with a patch", { old: absent, new: svg("a.svg"), patch: "Binary files differ" }, "added", "image"],
  ["an image that became text", { old: image("a.svg"), new: text("a.svg") }, "modified", "binary"],
])("presents %s", (_, change, status, presentation) => {
  expect(changeStatus(change)).toBe(status);
  expect(changePresentation(change).kind).toBe(presentation);
});

// A file alone, with no patch to draw, is a whole file shown as a file read for itself is; the body it holds is what the
// viewer then draws.
it.each<[string, ViewerChangeSide]>([
  ["a text file", text("a.ts")],
  ["an SVG", svg("a.svg")],
  ["a binary file", binary("a.bin")],
])("shows %s that is untracked as its own body", (_, side) => {
  const body = side.state === "present" ? side.body : undefined;
  expect(changePresentation({ old: absent, new: side })).toEqual({ kind: "single", body });
});

it("keeps a raster image that is untracked an image change, so its absent side is said", () => {
  expect(changePresentation({ old: absent, new: image("a.png") })).toEqual({ kind: "image" });
  expect(changePresentation({ old: image("a.png"), new: absent })).toEqual({ kind: "image" });
});

// A side outside the project is never shown as empty or patched against: only the permitted side
// is shown, with the restriction named.
it.each<[ViewerChange, "old" | "new"]>([
  [{ old: outside, new: text("a.ts") }, "old"],
  [{ old: text("a.ts"), new: outside, patch: "@@" }, "new"],
])("restricts a change with a side outside the project", (change, hidden) => {
  expect(changePresentation(change)).toMatchObject({ kind: "restricted", hidden, repositoryPath: "lib/a.ts" });
  expect(changeStatus(change)).toBe("renamed");
});

it("carries the wording of a failed read apart from its error message, and none for a failure with no words", () => {
  const failure = { code: "path_not_found", params: { path: "/p" } };
  expect(bodiesFailure(new ChangeBodiesError("failed", "It is gone.", "raw", failure))).toEqual({ message: "It is gone.", detail: "raw", failure });
  expect(bodiesFailure(new ChangeBodiesError("failed", undefined, "raw"))).toEqual({ message: undefined, detail: "raw", failure: undefined });
  expect(bodiesFailure(new TypeError("boom"))).toEqual({ detail: "boom" });
});

describe("textBody", () => {
  it("classifies the text of an SVG path as an image that carries it, as a body the daemon read is", () => {
    expect(textBody("art/logo.svg", "<svg/>")).toEqual(bodyFromFileContent("art/logo.svg", textFile("<svg/>")));
    expect(textBody("art/LOGO.SVG", "<svg/>")).toMatchObject({ kind: "image", mediaType: "image/svg+xml", text: "<svg/>" });
  });

  it.each(["src/a.ts", "README.md", "logo.svg.txt", "svg"])("classifies the text of %s as text", (path) => {
    expect(textBody(path, "x\ny")).toEqual({ kind: "text", text: "x\ny", size: 3 });
  });
});

describe("tooLargeBody", () => {
  it("is the stand-in body of a file the daemon would not read, with the size it named or none", () => {
    expect(tooLargeBody(9_000_000)).toEqual({ kind: "tooLarge", size: 9_000_000 });
    expect(tooLargeBody(0)).toEqual({ kind: "tooLarge", size: 0 });
    expect(tooLargeBody(undefined)).toEqual({ kind: "tooLarge", size: null });
  });
});

describe("imageMediaTypeOfName", () => {
  it.each([
    ["a.png", "image/png"],
    ["a.jpg", "image/jpeg"],
    ["a.jpeg", "image/jpeg"],
    ["a.gif", "image/gif"],
    ["a.webp", "image/webp"],
    ["a.bmp", "image/bmp"],
    ["a.ico", "image/x-icon"],
    ["a.avif", "image/avif"],
    ["dir.d/sub/Photo.PNG", "image/png"],
    ["/tmp/shot.JpEg", "image/jpeg"],
    ["archive.tar.png", "image/png"],
  ])("types %s as %s", (name, mediaType) => {
    expect(imageMediaTypeOfName(name)).toBe(mediaType);
  });

  it.each(["vector.svg", "VECTOR.SVG", "data.bin", "notes.txt", "photo", "png", "dir.png/file", "photo.png.bak", ""])("has no type for %j", (name) => {
    expect(imageMediaTypeOfName(name)).toBeUndefined();
  });
});
