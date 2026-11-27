import { expect, it } from "vitest";

import { argsOf, maxTimeout, scriptName } from "./scriptText";

it("bounds each unit's number so that no timeout is above a day", () => {
  expect([maxTimeout("seconds"), maxTimeout("minutes"), maxTimeout("hours")]).toEqual([86400, 1440, 24]);
});

it("takes a file script's arguments one to a line, leaving blank lines out and the lines themselves as written", () => {
  expect(argsOf("--verbose\n\n  spaced \r\n/var/data\n")).toEqual(["--verbose", "  spaced ", "/var/data"]);
  expect(argsOf("  \t\n-v")).toEqual(["-v"]);
  expect(argsOf("")).toEqual([]);
});

it("names a script by its first line of text, or its file", () => {
  expect(scriptName(null, "unix")).toBe("");
  expect(scriptName({ source: { kind: "inline", text: " \n  ls -la \n" }, condition: "always", timeout_seconds: 1 }, "unix")).toBe("ls -la");
  expect(scriptName({ source: { kind: "file", path: "/a/b.sh", args: [] }, condition: "always", timeout_seconds: 1 }, "unix")).toBe("b.sh");
  expect(scriptName({ source: { kind: "file", path: " C:\\tools\\check.cmd ", args: [] }, condition: "always", timeout_seconds: 1 }, "windows")).toBe("check.cmd");
  // A source of a kind this client does not know names nothing.
  expect(scriptName({ source: { kind: "from_a_newer_daemon" } as never, condition: "always", timeout_seconds: 1 }, "unix")).toBe("");
});
