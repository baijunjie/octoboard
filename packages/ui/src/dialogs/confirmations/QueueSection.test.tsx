// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { queuedMessage, sessionOf } from "../../fixtures/builders";
import { mountHost } from "../../test/mountHost";
import { defaultDaemonReply, testDaemon } from "../../test/testDaemon";
import { ArchiveSessionDialog } from "./ArchiveSessionDialog";
import { OpenSessionInAppDialog } from "./OpenSessionInAppDialog";
import { QueueSection } from "./QueueSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it.each(["archive", "open in app"])("lists live previews in queue order only for sessions archived together on %s", async (action) => {
  const owner = sessionOf("owner", "c", "p", "Owner", "idle");
  const child = sessionOf("child", "c", "p", "Child", "working", { bound_to: owner.id });
  const nested = sessionOf("nested", "c", "p", "Nested", "idle", { bound_to: child.id });
  const other = sessionOf("other", "c", "p", "Other", "working");
  const daemon = testDaemon({
    state: { sessions: new Map([owner, child, nested, other].map((s) => [s.id, s])) },
    request: async (body) => defaultDaemonReply(body),
  });
  const props = { requested: owner, onClose: vi.fn() };
  mountHost(action === "archive" ? <ArchiveSessionDialog {...props} /> : <OpenSessionInAppDialog {...props} label="Open in app" />, { daemon });
  const dialog = document.querySelector("[role=alertdialog]")!;
  const heading = () => [...dialog.querySelectorAll("h3")].find((h) => h.textContent === "Queued messages");
  const section = () => heading()!.closest('[role="group"]')!;
  const previews = () => [...section().querySelectorAll("li")].map((item) => item.textContent);
  expect(heading()).toBeUndefined();
  const elsewhere = [queuedMessage({ id: "other", text: "Unrelated" })];
  const first = queuedMessage({ id: "m2", text: "Review\nthe patch", mode: "manual" });
  const second = queuedMessage({ id: "m1", text: "Run tests" });
  const queues = new Map([
    [other.id, elsewhere],
    [nested.id, [queuedMessage({ id: "nested", text: "Report progress" })]],
    [owner.id, [first, second]],
  ]);
  await act(async () => daemon.store.setState({ messageQueues: queues }));
  expect(section().getAttribute("aria-labelledby")).toBe(heading()!.id);
  expect(section().textContent).toContain("3 queued messages will be discarded without being sent.");
  expect(previews()).toEqual(["Review the patch", "Run tests", "Report progress"]);
  expect(section().querySelector("button")).toBeNull();
  act(() => daemon.store.setState({ messageQueues: new Map(queues).set(owner.id, [second, first]) }));
  expect(previews()).toEqual(["Run tests", "Review the patch", "Report progress"]);
  await act(async () => daemon.store.setState({ sessions: new Map([[owner.id, owner], [other.id, other]]) }));
  expect(previews()).toEqual(["Run tests", "Review the patch"]);
  act(() => daemon.store.setState({ messageQueues: new Map([[other.id, elsewhere]]) }));
  expect(heading()).toBeUndefined();
  expect(dialog.textContent).not.toContain("queued message");
  expect(dialog.textContent).not.toContain("Unrelated");
});

it("keeps each attachment count outside the clipped preview and omits it for text alone", () => {
  const longText = "Review the changes in this patch. ".repeat(20);
  const messages = [
    queuedMessage({
      id: "with-files",
      segments: [
        { kind: "image", path: "/shot.png" },
        { kind: "text", text: longText },
        { kind: "file", path: "/notes.md" },
      ],
    }),
    queuedMessage({ id: "plain", text: "Run tests" }),
  ];
  const container = mountHost(<QueueSection messages={messages} divided={false} />);
  const [withFiles, plain] = container.querySelectorAll("li");
  const preview = withFiles.querySelector(".overflow-hidden")!;
  expect(preview.textContent).toContain(longText);
  expect(preview.querySelector('[data-attachment-chip="file"]')?.textContent).toBe("/notes.md");
  const count = [...withFiles.querySelectorAll("span")].find((span) => span.textContent === "2 files");
  expect(count).toBeDefined();
  expect(count!.closest(".overflow-hidden")).toBeNull();
  expect(count!.classList.contains("shrink-0")).toBe(true);
  expect(plain.textContent).toBe("Run tests");
});
