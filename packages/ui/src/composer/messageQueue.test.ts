// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { excerptAsShown, excerptSegments, isLoneSlashCommand, queuedMode, SEND_MODES, sendModeOf } from "./messageQueue";

describe("the send modes", () => {
  it("lists now, when idle and manual", () => {
    expect([...SEND_MODES]).toEqual(["now", "when_idle", "manual"]);
  });

  it("reads a session's default mode, and a mode this client does not know as none, left to the daemon", () => {
    expect(sendModeOf("when_idle")).toBe("when_idle");
    expect(sendModeOf("manual")).toBe("manual");
    expect(sendModeOf("now")).toBe("now");
    expect(sendModeOf(undefined)).toBeUndefined();
    expect(sendModeOf("sometime")).toBeUndefined();
  });

  it("reads a queued message's mode as the one that never sends by itself where it is not one this client knows", () => {
    expect(queuedMode({ mode: "when_idle" })).toBe("when_idle");
    expect(queuedMode({ mode: "manual" })).toBe("manual");
    expect(queuedMode({ mode: "at_noon" as never })).toBe("manual");
  });
});

describe("isLoneSlashCommand", () => {
  it.each([
    ["/compact", true],
    ["  /compact  ", true],
    ["/compact keep the plan", true],
    ["/model\topus", true],
    ["/compact\nand more", false],
    ["look at /compact", false],
    ["/", false],
    ["// comment", false],
    ["/ space first", false],
    ["/usr/bin/env foo", false],
    ["/tmp/notes.txt", false],
    ["/review src/app.ts", true],
    ["", false],
  ])("reads %j as a command: %s", (text, expected) => {
    expect(isLoneSlashCommand(text)).toBe(expected);
  });
});

describe("excerptAsShown", () => {
  const show = { title: (chip: { label: string }) => `title of ${chip.label}`, path: (path: string) => path.replace("/home/me", "~") };

  it("is the text on one line, with runs of whitespace as one space", () => {
    expect(excerptAsShown([{ kind: "text", text: "  first\n\n  second\tthird  " }], show)).toBe("first second third");
    expect(excerptAsShown([], show)).toBe("");
  });

  it("writes its chips as they show: a session by its title, a mentioned path unquoted, an image or a file by its path as shown", () => {
    expect(
      excerptAsShown(
        [
          { kind: "image", path: "/home/me/a.png" },
          { kind: "text", text: " then " },
          { kind: "file", path: "/my docs/b.md" },
          { kind: "text", text: " ask " },
          { kind: "mention", mention: "session", label: "Fix", content: "s2" },
          { kind: "text", text: " see " },
          { kind: "mention", mention: "file", label: "c d.ts", content: "'src/c d.ts'" },
        ],
        show,
      ),
    ).toBe("~/a.png then /my docs/b.md ask title of Fix see src/c d.ts");
  });
});

describe("excerptSegments", () => {
  it("makes a message's segments one line, keeping its chips", () => {
    const chip = { kind: "mention", mention: "file", label: "a.ts", content: "a.ts" } as const;
    expect(excerptSegments([{ kind: "text", text: "  see\n\n " }, chip, { kind: "text", text: "  now \n" }])).toEqual([
      { kind: "text", text: "see " },
      chip,
      { kind: "text", text: " now" },
    ]);
    expect(excerptSegments([chip, { kind: "text", text: "  \n" }])).toEqual([chip]);
  });
});
