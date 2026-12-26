import { describe, expect, it } from "vitest";

import { sessionOf } from "../fixtures/builders";
import { applyMention, directoryMention, mentionAt, mentionPaths, mentionSessions, mentionSkills, skillMentionAt, pathMatchScore, splitMentionPath } from "./mentions";

describe("mentionAt", () => {
  it("finds an @ at the start of the text or after whitespace, up to the caret", () => {
    expect(mentionAt("@", 1)).toEqual({ start: 0, end: 1, query: "" });
    expect(mentionAt("see @src/ui", 11)).toEqual({ start: 4, end: 11, query: "src/ui" });
    expect(mentionAt("line\n@doc", 9)).toEqual({ start: 5, end: 9, query: "doc" });
  });

  it("runs the mention on to the end of its word past the caret", () => {
    expect(mentionAt("@readme more", 3)).toEqual({ start: 0, end: 7, query: "re" });
  });

  it("finds none for an @ inside a word, after whitespace before the caret, or with a second @", () => {
    expect(mentionAt("mail me@example.com", 19)).toBeUndefined();
    expect(mentionAt("@done and more", 14)).toBeUndefined();
    expect(mentionAt("@a@b", 4)).toBeUndefined();
    expect(mentionAt("no mention", 10)).toBeUndefined();
  });
});

describe("skillMentionAt", () => {
  const first = { prefix: "/", anywhere: false };
  const anywhere = { prefix: "$", anywhere: true };

  it("finds a prefix that is the first non-whitespace of the text, up to the caret", () => {
    expect(skillMentionAt("/", 1, first)).toEqual({ start: 0, end: 1, query: "", skillPrefix: "/" });
    expect(skillMentionAt("  /rev", 6, first)).toEqual({ start: 2, end: 6, query: "rev", skillPrefix: "/" });
    expect(skillMentionAt("/plugin:skill", 13, first)).toEqual({ start: 0, end: 13, query: "plugin:skill", skillPrefix: "/" });
  });

  it("finds none for a prefix that is not first where it must be", () => {
    expect(skillMentionAt("see /rev", 8, first)).toBeUndefined();
    expect(skillMentionAt("/review now", 11, first)).toBeUndefined();
    expect(skillMentionAt("no prefix", 9, first)).toBeUndefined();
  });

  it("finds a prefix after whitespace anywhere in the text where it may be", () => {
    expect(skillMentionAt("run $dep", 8, anywhere)).toEqual({ start: 4, end: 8, query: "dep", skillPrefix: "$" });
    expect(skillMentionAt("line\n$a", 7, anywhere)).toEqual({ start: 5, end: 7, query: "a", skillPrefix: "$" });
    expect(skillMentionAt("cost$5", 6, anywhere)).toBeUndefined();
    expect(skillMentionAt("$done and", 9, anywhere)).toBeUndefined();
  });

  it("runs the token on to the end of its word past the caret", () => {
    expect(skillMentionAt("/review more", 3, first)).toEqual({ start: 0, end: 7, query: "re", skillPrefix: "/" });
  });

  it("finds none with the caret before the prefix or after whitespace that follows it, and after leading blank lines still finds the first prefix", () => {
    expect(skillMentionAt("/review", 0, first)).toBeUndefined();
    expect(skillMentionAt("/ ", 2, first)).toBeUndefined();
    expect(skillMentionAt("\n\n/rev", 6, first)).toEqual({ start: 2, end: 6, query: "rev", skillPrefix: "/" });
    expect(skillMentionAt("$ ", 2, anywhere)).toBeUndefined();
  });

  it("takes a prefix with a regular-expression meaning literally", () => {
    expect(skillMentionAt("a.b", 3, { prefix: ".", anywhere: true })).toBeUndefined();
    expect(skillMentionAt("a .b", 4, { prefix: ".", anywhere: true })).toEqual({ start: 2, end: 4, query: "b", skillPrefix: "." });
  });
});

describe("mentionSkills", () => {
  const skills = [{ name: "deploy" }, { name: "plugin:redeploy" }, { name: "Review" }, { name: "build-deploy" }, { name: "dep" }];

  it("lists every skill, in name order, for an empty query", () => {
    expect(mentionSkills(skills, "").map((skill) => skill.name)).toEqual(["Review", "build-deploy", "dep", "deploy", "plugin:redeploy"]);
  });

  it("puts names starting with the query first, then names containing it, ignoring case", () => {
    expect(mentionSkills(skills, "DEP").map((skill) => skill.name)).toEqual(["dep", "deploy", "build-deploy", "plugin:redeploy"]);
  });

  it("offers none where nothing matches", () => {
    expect(mentionSkills(skills, "zzz")).toEqual([]);
  });
});

describe("applyMention", () => {
  it("replaces the mention with the inserted text and a space, leaving the caret after it", () => {
    expect(applyMention("see @sr", { start: 4, end: 7, query: "sr" }, "src/app.ts")).toEqual({ text: "see src/app.ts ", caret: 15 });
  });

  it("adds no space after a directory's slash, where the mention goes on", () => {
    expect(applyMention("see @sr", { start: 4, end: 7, query: "sr" }, "@src/")).toEqual({ text: "see @src/", caret: 9 });
  });

  it("adds no space where whitespace follows already", () => {
    expect(applyMention("@sr next", { start: 0, end: 3, query: "sr" }, "src")).toEqual({ text: "src next", caret: 3 });
  });
});

it("writes a directory as the mention of its entries, unless its path would not read back as one", () => {
  expect(directoryMention("src/ui")).toBe("@src/ui/");
  expect(directoryMention("my notes")).toBeUndefined();
  expect(directoryMention("a@b")).toBeUndefined();
});

describe("mentionSessions", () => {
  const current = sessionOf("me", "c1", "p1", "Me", "idle", { started_at: 50 });
  const title = (session: { title: string }) => session.title;
  const sessions = [
    current,
    sessionOf("other-workspace", "c2", "p9", "Elsewhere", "idle", { started_at: 90 }),
    sessionOf("workspace-older", "c1", undefined, "Workspace older", "idle", { started_at: 10 }),
    sessionOf("same-project", "c1", "p1", "Same project", "working", { started_at: 20 }),
    sessionOf("workspace-newer", "c1", "p2", "Workspace newer", "idle", { started_at: 30 }),
    sessionOf("archived", "c1", "p1", "Archived", "archived", { started_at: 99 }),
  ];

  it("offers every other unarchived session: same project, then same workspace, then other workspaces, newest first within each", () => {
    expect(mentionSessions(sessions, current, "", title).map((session) => session.id)).toEqual(["same-project", "workspace-newer", "workspace-older", "other-workspace"]);
  });

  it("keeps the sessions whose title contains the query, ignoring case", () => {
    expect(mentionSessions(sessions, current, "WORKSPACE", title).map((session) => session.id)).toEqual(["workspace-newer", "workspace-older"]);
  });

  it("puts no session first for a hub session, which has no project", () => {
    const hubSession = sessionOf("cs", "c1", undefined, "Workspace", "idle");
    expect(mentionSessions([hubSession, ...sessions.slice(1)], hubSession, "", title).map((session) => session.id)).toEqual(["workspace-newer", "same-project", "workspace-older", "other-workspace"]);
  });
});

describe("pathMatchScore", () => {
  it("matches the query's characters in order across the path's segments, ignoring case", () => {
    expect(pathMatchScore("packages/ui/src/composer/MentionPicker.tsx", "cmp/menpk")).toBeDefined();
    expect(pathMatchScore("composer/MentionPicker.tsx", "MENTIONPICKER")).toBeDefined();
    expect(pathMatchScore("composer/MentionPicker.tsx", "pkm")).toBeUndefined();
    expect(pathMatchScore("composer/MentionPicker.tsx", "x/")).toBeUndefined();
  });

  it("scores a match in the file name above one spread over the directories", () => {
    expect(pathMatchScore("src/button.ts", "but")!).toBeGreaterThan(pathMatchScore("bin/utils/tools.ts", "but")!);
  });

  it("scores a match at segment and word starts above one inside words", () => {
    expect(pathMatchScore("src/MentionPicker.tsx", "mp")!).toBeGreaterThan(pathMatchScore("src/campaign.tsx", "mp")!);
    expect(pathMatchScore("src/mention-picker.tsx", "mp")!).toBeGreaterThan(pathMatchScore("src/campaign.tsx", "mp")!);
  });

  it("scores a run of characters above the same characters apart", () => {
    expect(pathMatchScore("lib/apple.ts", "app")!).toBeGreaterThan(pathMatchScore("lib/a-pip.ts", "app")!);
  });
});

describe("mentionPaths", () => {
  const listed = [
    { path: "README.md", directory: false },
    { path: "src", directory: true },
    { path: "docs", directory: true },
  ];

  it("lists only the project's top entries for an empty query, directories first", () => {
    expect(mentionPaths("", { listed, files: ["src/main.ts"] }, 10)).toEqual([
      { path: "src", directory: true },
      { path: "docs", directory: true },
      { path: "README.md", directory: false },
    ]);
    expect(mentionPaths("", { listed }, 2)).toHaveLength(2);
  });

  it("lists a named directory's entries, directories first, for a query that ends at its slash", () => {
    const inSrc = [{ path: "src/zoo.ts", directory: false }, { path: "src/app", directory: true }];
    expect(mentionPaths("src/", { listed: inSrc, files: ["other/src/x.ts"] }, 10)).toEqual([{ path: "src/app", directory: true }, { path: "src/zoo.ts", directory: false }]);
  });

  it("matches the whole relative path of the entries listed, the files found and the directories above them, the best first", () => {
    const files = ["packages/ui/src/composer/MentionPicker.tsx", "packages/ui/src/composer/mentions.ts", "docs/campaign.md"];
    expect(mentionPaths("cmp/menpk", { listed, files }, 10)).toEqual([{ path: "packages/ui/src/composer/MentionPicker.tsx", directory: false }]);
    expect(mentionPaths("composer", { listed, files }, 10)[0]).toEqual({ path: "packages/ui/src/composer", directory: true });
    expect(mentionPaths("s", { listed, files: ["src/app/settings.ts"] }, 10).map((entry) => entry.path)).toEqual(["src", "src/app/settings.ts", "src/app", "docs"]);
  });

  it("puts a match in the name before one in the directories above it, and the shorter path first on a tie", () => {
    const files = ["lib/app/index.ts", "src/apple.ts", "src/app.ts"];
    expect(mentionPaths("app", { listed: [], files }, 10).map((entry) => entry.path)).toEqual(["lib/app", "src/app.ts", "src/apple.ts", "lib/app/index.ts"]);
  });

  it("stops at the limit", () => {
    expect(mentionPaths("a", { listed: [], files: ["a1", "a2", "a3"] }, 2)).toHaveLength(2);
  });

  it("splits a typed path into its directory and name parts", () => {
    expect(splitMentionPath("src/ui/Bu")).toEqual({ directory: "src/ui", name: "Bu" });
    expect(splitMentionPath("Bu")).toEqual({ directory: "", name: "Bu" });
  });
});
