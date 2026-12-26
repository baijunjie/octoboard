import { expect, it } from "vitest";

import type { ScheduledTask } from "../protocol";
import { taskName } from "./taskName";

function taskOf(prompt: string, title?: string): ScheduledTask {
  return {
    id: "t-1",
    workspace_id: "c-1",
    project_id: null,
    launch: { ...(title !== undefined && { title }), compatibility: {} },
    prompt,
    schedule: { kind: "manual" },
    enabled: true,
    created_at: 1,
    updated_at: 1,
    next_run_at: null,
    last_run_at: null,
    auto_archive: false,
    catch_up_hours: 0,
    script: null,
    script_running: false,
    run_sessions: [],
  };
}

it("goes by the name a task was given, trimmed", () => {
  expect(taskName(taskOf("Check the build", "  Nightly  "), "unix")).toBe("Nightly");
});

it("goes by the first line of the prompt where it has no name, or a blank one", () => {
  expect(taskName(taskOf("Check the build\nthen report"), "unix")).toBe("Check the build");
  expect(taskName(taskOf("  Check the build  \r\nthen report", "   "), "unix")).toBe("Check the build");
});

it("goes by what names the script where the prompt is blank and the task has no name", () => {
  const inline = (text: string): ScheduledTask["script"] => ({ source: { kind: "inline", text }, condition: "never", timeout_seconds: 600 });
  const file = (path: string): ScheduledTask["script"] => ({ source: { kind: "file", path, args: [] }, condition: "never", timeout_seconds: 600 });
  expect(taskName({ ...taskOf(""), script: inline("\n  backup --all\nrest") }, "unix")).toBe("backup --all");
  expect(taskName({ ...taskOf("  "), script: file("/opt/tools/check-disk.sh") }, "unix")).toBe("check-disk.sh");
  expect(taskName({ ...taskOf(""), script: file("C:\\tools\\check.cmd") }, "windows")).toBe("check.cmd");
  // The prompt and the name come first.
  expect(taskName({ ...taskOf("Check the build"), script: inline("backup") }, "unix")).toBe("Check the build");
  expect(taskName({ ...taskOf("", "Nightly"), script: inline("backup") }, "unix")).toBe("Nightly");
});
