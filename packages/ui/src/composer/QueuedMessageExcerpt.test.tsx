// @vitest-environment jsdom
import { messageText } from "../i18n/catalog";
import { act } from "react";
import { expect, it } from "vitest";

import { queuedMessage, sessionOf } from "../fixtures/builders";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { QueuedMessageExcerpt } from "./QueuedMessageExcerpt";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("keeps the chips in place and follows the mentioned session's title in a read-only preview", () => {
  const named = sessionOf("s", "c", "p", "Parser", "idle");
  const daemon = testDaemon({ state: { sessions: new Map([[named.id, named]]) } });
  const message = queuedMessage({
    id: "m1",
    segments: [
      { kind: "text", text: "Ask\nabout " },
      { kind: "mention", mention: "session", label: "Old title", content: named.id },
      { kind: "text", text: " in " },
      { kind: "file", path: "/notes.md" },
    ],
  });
  const container = mountHost(<QueuedMessageExcerpt message={message} />, { daemon });
  expect(container.textContent).toBe("Ask about Parser in /notes.md");
  act(() => daemon.store.setState({ sessions: new Map([[named.id, { ...named, title: "Compiler" }]]) }));
  expect(container.textContent).toBe("Ask about Compiler in /notes.md");
});

it("labels an unreadable message in a read-only preview and leaves its controlled row to show the reason", () => {
  const message = queuedMessage({ id: "m1", segments: [{ kind: "video", path: "/a.mp4" } as never] });
  const container = mountHost(<QueuedMessageExcerpt message={message} />);
  expect(container.textContent).toBe(messageText("en", "queue.editUnreadable.reason"));
  container.render(<QueuedMessageExcerpt message={message} controls />);
  expect(container.textContent).toBe("");
});
