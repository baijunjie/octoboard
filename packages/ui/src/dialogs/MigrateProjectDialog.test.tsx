// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { projectOf, sessionOf } from "../fixtures/builders";
import type { Event, Session } from "../protocol";
import type { RequestHandler } from "../requests";
import { DaemonProvider } from "../store";
import { fakeTimers } from "../test/clock";
import { daemonError } from "../test/daemonError";
import { buttons, click, inputLabelled, type } from "../test/dom";
import { testDaemon } from "../test/testDaemon";
import { MigrateProjectDialog } from "./MigrateProjectDialog";
import { DETECT_DELAY_MS } from "./ProjectDialog";

const project = projectOf("p-1", "c-1", "Site");
const button = (label: string) => {
  const match = buttons().find((candidate) => candidate.textContent === label);
  expect(match).toBeDefined();
  return match!;
};

function render(sessions: Session[] = []) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  fakeTimers({ beforeDrain: () => { root.unmount(); container.remove(); } });
  const pending: { resolve: (event: Event) => void; reject: (error: Error) => void }[] = [];
  const request = vi.fn<RequestHandler>((body) => {
    if (body.type === "detect_directory_agent") {
      return new Promise((resolve, reject) => pending.push({ resolve, reject }));
    }
    if (body.type === "update_project") return Promise.resolve({ type: "ack", id: null });
    return Promise.reject(daemonError("connection_closed", {}));
  });
  const onClose = vi.fn();
  const daemon = testDaemon({ request, state: { sessions: new Map(sessions.map((session) => [session.id, session])) } });
  act(() =>
    root.render(
      <DaemonProvider value={daemon}>
        <MigrateProjectDialog project={project} onClose={onClose} />
      </DaemonProvider>,
    ),
  );
  return { request, onClose, pending, store: daemon.store };
}

const advance = () => act(async () => void (await vi.advanceTimersByTimeAsync(DETECT_DELAY_MS.local)));
type Migration = "same" | "matched" | "occupied" | "different" | "unknown" | "empty" | "missing" | "unavailable" | "copy" | "copy_empty";
const directoryAnswer = (migration: Migration): Event => ({
  type: "agent_detected",
  id: null,
  agent: null,
  directory_exists: migration !== "missing" && migration !== "unavailable" && migration !== "copy",
  migration,
});
const detect = (path: string) => ({ type: "detect_directory_agent", path, migration_project: project.id });
const update = (path: string, migration: Migration, carriesFiles = false) => ({
  type: "update_project",
  project: project.id,
  path,
  base_versions: { path: project.versions.path },
  migration_check: migration,
  ...(carriesFiles && { move_from: project.path }),
});

it("shows the current directory and leaves the target empty until chosen", async () => {
  const { request } = render();
  const input = inputLabelled("Target directory");
  expect(input.value).toBe("");
  const markedPath = document.body.querySelector("svg.lucide-folder")?.parentElement;
  expect(markedPath?.textContent).toContain(project.path);
  expect(markedPath?.parentElement?.firstChild?.textContent).toBe("Current directory");
  type(input, project.path);
  await advance();
  expect(button("Migrate directory").disabled).toBe(true);
  expect(request).not.toHaveBeenCalled();
});

it.each([
  ["/Users/dev/projects/physical", "same", "Update path", false],
  ["/Users/dev/projects/existing", "matched", "Update path", false],
  ["/Users/dev/projects/another/parent/new", "missing", "Move files", true],
  ["/Users/dev/projects/empty", "empty", "Move files", true],
  ["/Volumes/new-volume/projects/new", "copy", "Copy and migrate", true],
  ["/Volumes/new-volume/projects/empty", "copy_empty", "Copy and migrate", true],
] as const)("checks %s and submits a %s destination with %s", async (path, migration, action, carriesFiles) => {
  const { request, onClose, pending } = render();
  const input = inputLabelled("Target directory");
  expect(button("Migrate directory").disabled).toBe(true);

  type(input, path);
  await advance();
  expect(request).toHaveBeenCalledExactlyOnceWith(detect(path));
  await advance();
  expect(button("Migrate directory").disabled).toBe(true);

  await act(async () => pending[0]!.resolve(directoryAnswer(migration)));
  if (migration === "copy" || migration === "copy_empty") {
    const text = document.body.textContent;
    expect(text).toContain(migration === "copy_empty"
      ? "This directory is empty. Move the project files directly into it."
      : "Create any missing directories, then move the project files here.");
    expect(text).toContain("Across volumes, files are copied and verified before the original directory goes to");
  }
  const submit = button(action);
  expect(submit.disabled).toBe(false);
  await click(submit);
  expect(request).toHaveBeenLastCalledWith(update(path, migration, carriesFiles));
  expect(onClose).toHaveBeenCalledOnce();
});

it("waits for the current destination when a stale check says the directory is missing", async () => {
  const { request, pending } = render();
  const input = inputLabelled("Target directory");
  const existing = "/Users/dev/projects/existing";
  type(input, "/Users/dev/projects/new");
  await advance();
  type(input, existing);
  await advance();

  await act(async () => pending[0]!.resolve(directoryAnswer("missing")));
  expect(button("Migrate directory").disabled).toBe(true);
  expect(buttons().map((candidate) => candidate.textContent)).not.toContain("Move files");

  await act(async () => pending[1]!.resolve(directoryAnswer("matched")));
  await click(button("Update path"));
  expect(request).toHaveBeenLastCalledWith(update(existing, "matched"));
});

it.each(["occupied", "unavailable"] as const)("keeps submission disabled for a %s destination", async (migration) => {
  const { request, onClose, pending } = render();
  const destination = "/Users/dev/projects/destination";
  type(inputLabelled("Target directory"), destination);
  await advance();
  await act(async () => pending[0]!.resolve(directoryAnswer(migration)));

  const submit = button("Migrate directory");
  expect(submit.disabled).toBe(true);
  await click(submit);
  expect(request).toHaveBeenCalledExactlyOnceWith(detect(destination));
  expect(onClose).not.toHaveBeenCalled();
});

const confirmation = () => {
  const box = document.body.querySelector<HTMLInputElement>('input[type="checkbox"]');
  expect(box).not.toBeNull();
  return box!;
};

it.each(["different", "unknown"] as const)("asks for confirmation before associating a %s directory", async (migration) => {
  const { request, pending } = render();
  const destination = "/Users/dev/projects/destination";
  type(inputLabelled("Target directory"), destination);
  await advance();
  await act(async () => pending[0]!.resolve(directoryAnswer(migration)));

  expect(confirmation().checked).toBe(false);
  const submit = button("Update path");
  expect(submit.disabled).toBe(true);
  await click(submit);
  expect(request).toHaveBeenCalledExactlyOnceWith(detect(destination));

  await click(confirmation());
  expect(button("Update path").disabled).toBe(false);
  await click(button("Update path"));
  expect(request).toHaveBeenLastCalledWith(update(destination, migration));
});

it("requires new confirmation after the destination has changed", async () => {
  const { request, pending } = render();
  const input = inputLabelled("Target directory");
  type(input, "/Users/dev/projects/original-choice");
  await advance();
  await act(async () => pending[0]!.resolve(directoryAnswer("unknown")));
  await click(confirmation());
  expect(button("Update path").disabled).toBe(false);

  type(input, "/Users/dev/projects/other-choice");
  await advance();
  await act(async () => pending[1]!.resolve(directoryAnswer("unknown")));
  expect(confirmation().checked).toBe(false);
  expect(button("Update path").disabled).toBe(true);
  expect(request.mock.calls.map(([body]) => body.type)).toEqual(["detect_directory_agent", "detect_directory_agent"]);
});

it.each(["idle", "starting"] as const)("waits for the project's %s session to stop before moving files", async (status) => {
  const blocking = sessionOf("live", project.workspace_id, project.id, "Project session", status);
  const unrelated = sessionOf("other", project.workspace_id, "another", "Another project", "working");
  const { request, pending, store } = render([blocking, unrelated]);
  const path = "/Users/dev/projects/new";
  type(inputLabelled("Target directory"), path);
  await advance();
  await act(async () => pending[0]!.resolve(directoryAnswer("missing")));

  expect(document.body.textContent).toContain("This project still has sessions that are running or starting.");
  const submit = button("Move files");
  expect(submit.disabled).toBe(true);
  await click(submit);
  expect(request).toHaveBeenCalledExactlyOnceWith(detect(path));

  act(() => store.setState({ sessions: new Map([[blocking.id, { ...blocking, status: "interrupted" }], [unrelated.id, unrelated]]) }));
  expect(button("Move files").disabled).toBe(false);
  await click(button("Move files"));
  expect(request).toHaveBeenLastCalledWith(update(path, "missing", true));
});

it("shows the destination check's refusal without enabling a move", async () => {
  const { request, pending } = render();
  const file = "/Users/dev/code/file.txt";
  const failure = daemonError("path_not_a_directory", { path: file });
  const input = inputLabelled("Target directory");
  type(input, file);
  await advance();
  await act(async () => pending[0]!.reject(failure));

  expect(input.getAttribute("aria-invalid")).toBe("true");
  const error = input.getAttribute("aria-describedby")?.split(" ").map((id) => document.getElementById(id)?.textContent).join(" ");
  expect(error).toContain(file);
  expect(error).toContain("is not a directory");
  const submit = button("Migrate directory");
  expect(submit.disabled).toBe(true);
  await click(submit);
  expect(request).toHaveBeenCalledExactlyOnceWith(detect(file));
});
