// @vitest-environment jsdom
import { act, useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { sessionOf, snapshotState } from "../fixtures/builders";
import type { ClientRequestBody } from "../protocol";
import { MAC_HOST } from "../test/hosts";
import { editorField, editorValue, typeInEditor } from "../test/composerEditor";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import type { ComposerAttachment } from "./composerDrafts";
import { tokenMarker } from "./draftSegments";
import type { DraftSlot } from "./draftSlot";
import { RichTextInput, type RichTextInputHandle } from "./RichTextInput";

/** An input over a draft held in component state, as a form field would hold it, not in the composer's drafts. */
function Field({ onKeyDown, disabled, handleRef, floatingList }: { onKeyDown?: (event: KeyboardEvent) => boolean; disabled?: boolean; floatingList?: boolean; handleRef?: { current: RichTextInputHandle | null } }) {
  const [draft, setDraft] = useState<{ text: string; attachments: readonly ComposerAttachment[] }>({ text: "", attachments: [] });
  const held = useRef(new Set<string>());
  const slot: DraftSlot = {
    session: "s",
    holds: (id) => held.current.has(id),
    add: (attachments) => {
      for (const one of attachments) held.current.add(one.id);
      setDraft((now) => ({ ...now, attachments: [...now.attachments, ...attachments] }));
    },
    place: (attachments) => {
      for (const one of attachments) held.current.add(one.id);
      setDraft((now) => ({ text: now.text + attachments.map((one) => tokenMarker({ kind: "attachment", id: one.id })).join(""), attachments: [...now.attachments, ...attachments] }));
    },
    change: (change) => setDraft((now) => ({ ...now, attachments: change(now.attachments) })),
    remove: () => {},
    removeWaiting: () => {},
  };
  return (
    <>
      <span id="name">Details</span>
      <span id="hint">Why it is needed</span>
      <p data-testid="text">{draft.text}</p>
      <RichTextInput
        ref={(value) => {
          if (handleRef) handleRef.current = value;
        }}
        session={sessionOf("s", "c", "p", "Work", "idle")}
        slot={slot}
        draft={draft}
        onTextChange={(text) => setDraft((now) => ({ ...now, text }))}
        labelledBy="name"
        describedBy="hint"
        required
        invalid
        height={120}
        historyKey="k"
        {...(onKeyDown && { onKeyDown })}
        {...(disabled !== undefined && { disabled })}
        {...(floatingList && { floatingList })}
      />
    </>
  );
}

function setUp(props: Parameters<typeof Field>[0] = {}) {
  const sent: ClientRequestBody[] = [];
  const daemon = testDaemon({
    state: snapshotState({ sessions: [sessionOf("s", "c", "p", "Work", "idle")] }),
    request: async (body) => {
      sent.push(body);
      if (body.type === "create_attachment_upload") return { type: "attachment_upload_created", id: null, upload: "up-1" };
      if (body.type === "save_attachment") return { type: "attachment_saved", id: null, path: "/home/u/.octoboard/run/s/attachments/a.txt" };
      return { type: "ack", id: null };
    },
  });
  const container = mountHost(<Field {...props} />, { daemon, platform: { kind: "browser", host: MAC_HOST } });
  return { container, field: () => editorField(container), sent };
}

describe("RichTextInput", () => {
  it("is named by a visible label and marked required and invalid", () => {
    const { field } = setUp();
    expect(field().getAttribute("aria-labelledby")).toBe("name");
    expect(field().getAttribute("aria-required")).toBe("true");
    expect(field().getAttribute("aria-invalid")).toBe("true");
  });

  it("is described by the elements its owner names, and draws its frame invalid", () => {
    const { container, field } = setUp();
    expect(field().getAttribute("aria-describedby")).toBe("hint");
    const frame = container.querySelector<HTMLElement>(".composer-editor")!;
    expect(frame.getAttribute("data-invalid")).toBe("true");
    expect(frame.hasAttribute("data-disabled")).toBe(false);
  });

  it("reports the user's edits to its owner", () => {
    const { container, field } = setUp();
    typeInEditor(field(), "hello");
    expect(container.querySelector("[data-testid=text]")?.textContent).toBe("hello");
  });

  it("offers a key to its owner after its own", () => {
    const onKeyDown = vi.fn(() => true);
    const { field } = setUp({ onKeyDown });
    act(() => {
      field().dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true }));
    });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });

  it("places an attached file's token in its owner's text", async () => {
    const { container, field, sent } = setUp();
    const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, "clipboardData", { value: { files: [new File(["x"], "a.txt")], getData: () => "" } });
    act(() => {
      field().dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(container.querySelector("[data-testid=text]")?.textContent).not.toBe("");
    expect(editorValue(field())).not.toBe("");
    // Let the upload finish inside act.
    await act(async () => {
      await vi.waitFor(() => expect(sent.map((body) => body.type)).toContain("save_attachment"));
    });
  });

  it("takes no edit, no paste and no tab stop while disabled", () => {
    const { container, field, sent } = setUp({ disabled: true });
    expect(field().getAttribute("aria-disabled")).toBe("true");
    expect(field().getAttribute("tabindex")).toBe("-1");
    // The frame is drawn as a disabled text area's, and the file picker takes nothing either.
    expect(container.querySelector(".composer-editor")?.getAttribute("data-disabled")).toBe("true");
    expect(container.querySelector<HTMLInputElement>("input[type=file]")?.disabled).toBe(true);
    const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, "clipboardData", { value: { files: [new File(["x"], "a.txt")], getData: () => "" } });
    act(() => {
      field().dispatchEvent(event);
    });
    expect(container.querySelector("[data-testid=text]")?.textContent).toBe("");
    expect(sent).toEqual([]);
    expect(container.querySelector("button")?.hasAttribute("disabled")).toBe(true);
  });

  it("hands its owner focus and place-at-caret", () => {
    const handle: { current: RichTextInputHandle | null } = { current: null };
    const { container, field } = setUp({ handleRef: handle });
    act(() => handle.current?.place("abc"));
    expect(editorValue(field())).toBe("abc");
    act(() => handle.current?.focus());
    expect(document.activeElement).toBe(field());
    expect(handle.current?.attachButton()).toBe(container.querySelector("button"));
  });

  it.each([false, true])("draws its mention list in its own box, or over the window clear of a scroller (floating: %s)", (floatingList) => {
    const handle: { current: RichTextInputHandle | null } = { current: null };
    const { container, field } = setUp({ handleRef: handle, floatingList });
    act(() => handle.current?.focus());
    typeInEditor(field(), "@");
    const list = document.querySelector<HTMLElement>("[role=listbox]")!.closest<HTMLElement>(".floating-surface")!;
    expect(container.contains(list)).toBe(!floatingList);
    expect(list.classList.contains("fixed")).toBe(floatingList);
  });
});
