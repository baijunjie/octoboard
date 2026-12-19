// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { mountHost } from "../../test/mountHost";
import { TextAreaInput } from "./TextAreaInput";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(ui: React.ReactElement) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(ui));
  return { container, unmount: () => act(() => root.unmount()) };
}

it("hands its form what is typed untrimmed, and tells it when the field is left", () => {
  const left = vi.fn();
  let held = "";
  const Form = () => {
    const [value, setValue] = useState("");
    return <TextAreaInput label="Prompt" value={value} onChange={(next) => { held = next; setValue(next); }} onBlur={left} />;
  };
  const { container, unmount } = mount(<Form />);
  const field = container.querySelector("textarea")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "  first\nsecond  ");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(held).toBe("  first\nsecond  ");
  expect(left).not.toHaveBeenCalled();
  act(() => field.focus());
  act(() => field.blur());
  expect(left).toHaveBeenCalledOnce();
  unmount();
});

it("marks the field invalid and shows the error only while there is one", () => {
  const { container, unmount } = mount(<TextAreaInput label="Prompt" value="" onChange={() => {}} errorMessage="Enter a prompt." />);
  expect(container.querySelector("textarea")!.getAttribute("aria-invalid")).toBe("true");
  expect(container.textContent).toContain("Enter a prompt.");
  unmount();
  const clean = mount(<TextAreaInput label="Prompt" value="" onChange={() => {}} />);
  expect(clean.container.querySelector("textarea")!.getAttribute("aria-invalid")).not.toBe("true");
  expect(clean.container.textContent).not.toContain("Enter a prompt.");
  clean.unmount();
});

it("seats a trailing control beside the area, level with its top, and keeps it out of the field's name", () => {
  const { container, unmount } = mount(<TextAreaInput label="Key" value="" onChange={() => {}} trailing={<button type="button">Paste</button>} />);
  const row = container.querySelector("textarea")!.closest(".items-start")!;
  expect(row.querySelector("button")?.textContent).toBe("Paste");
  expect(container.querySelector("textarea")!.labels?.[0].textContent).toBe("Key");
  unmount();
});

it("asks password managers to leave the field alone", () => {
  const { container, unmount } = mount(<TextAreaInput label="Key" value="" onChange={() => {}} />);
  expect(container.querySelector("textarea")!.hasAttribute("data-1p-ignore")).toBe(true);
  unmount();
});

it("keeps a read-only value focusable and selectable, while a disabled field cannot take focus", () => {
  const value = "first\nsecond";
  const root = mountHost(
    <>
      <TextAreaInput label="Source" value={value} onChange={() => {}} isReadOnly />
      <TextAreaInput label="Unavailable" value={value} onChange={() => {}} isDisabled />
    </>,
  );
  const [source, unavailable] = root.querySelectorAll("textarea");
  expect(source!.readOnly).toBe(true);
  expect(source!.disabled).toBe(false);
  act(() => source!.focus());
  expect(document.activeElement).toBe(source);
  source!.select();
  expect([source!.selectionStart, source!.selectionEnd]).toEqual([0, value.length]);
  expect(unavailable!.disabled).toBe(true);
  act(() => unavailable!.focus());
  expect(document.activeElement).toBe(source);
});

it("associates the lock reason with the field alongside its other descriptions, only when read-only and enabled", () => {
  const reason = "Supplied by a plugin.";
  const form = (isReadOnly: boolean, isDisabled: boolean) => (
    <TextAreaInput label="Source" value="Fixed" onChange={() => {}} description="Field note" isReadOnly={isReadOnly} isDisabled={isDisabled} readOnlyReason={reason} trailing={<button type="button">Copy</button>} />
  );
  const root = mountHost(form(true, false));
  const descriptions = () => root.querySelector("textarea")!.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)?.textContent);
  expect(descriptions()).toEqual(["Field note", reason]);
  expect(root.querySelector("svg")).not.toBeNull();
  root.render(form(true, true));
  expect(root.querySelector("svg")).toBeNull();
  expect(descriptions()).not.toContain(reason);
  root.render(form(false, false));
  expect(root.querySelector("svg")).toBeNull();
  expect(descriptions()).not.toContain(reason);
});

/** The eye toggle: the button named for showing or hiding the value. */
const revealButton = (container: HTMLElement) => [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) => /^(Show|Hide) value$/.test(button.getAttribute("aria-label") ?? ""))!;
const DOTS = (text: string) => text.replace(/[^\n]/g, "•");

/** Leaves `area` as the platform does after an edit: its text `edited`, the caret at `caret`, and an input event. */
function edit(area: HTMLTextAreaElement, edited: string, caret: number) {
  act(() => {
    area.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, edited);
    area.setSelectionRange(caret, caret);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** A secret field whose owner holds the text; `held()` is what the owner has. */
function mountSecret(initial: string) {
  let held = initial;
  const Form = () => {
    const [value, setValue] = useState(initial);
    return <TextAreaInput label="Key" value={value} onChange={(next) => { held = next; setValue(next); }} secret />;
  };
  const mounted = mount(<Form />);
  return { ...mounted, area: mounted.container.querySelector("textarea")!, held: () => held };
}

it("hides a secret field's text until its toggle, stacked beside the field below the trailing control, shows it", () => {
  const { container, unmount } = mount(<TextAreaInput label="Key" value="s3cret" onChange={() => {}} secret trailing={<button type="button">Paste</button>} />);
  const area = container.querySelector("textarea")!;
  const [paste, reveal] = [...container.querySelectorAll("button")];
  expect(area.value).toBe("••••••");
  expect(container.textContent).not.toContain("s3cret");
  expect(reveal!.getAttribute("aria-label")).toBe("Show value");
  expect(paste!.textContent).toBe("Paste");
  expect(area.compareDocumentPosition(paste!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  // One column beside the area, the paste button on top of the toggle.
  expect(paste!.parentElement!.contains(reveal!)).toBe(true);
  expect(paste!.parentElement!.classList.contains("flex-col")).toBe(true);
  expect(paste!.compareDocumentPosition(reveal!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  act(() => reveal!.click());
  expect(revealButton(container).getAttribute("aria-label")).toBe("Hide value");
  expect(area.value).toBe("s3cret");

  act(() => revealButton(container).click());
  expect(area.value).toBe("••••••");
  expect(revealButton(container).getAttribute("aria-label")).toBe("Show value");
  unmount();
});

it("never gives a hidden secret to the area, the owner getting the real text from each edit of the mask", () => {
  const { area, held, container, unmount } = mountSecret("abc\ndef");
  expect(area.value).toBe("•••\n•••");
  // Typing in the middle.
  edit(area, "•x••\n•••", 2);
  expect(held()).toBe("axbc\ndef");
  expect(area.value).toBe(DOTS("axbc\ndef"));
  expect(area.selectionStart).toBe(2);
  expect(area.selectionEnd).toBe(2);
  // Backspace, which removes the character before the caret though every dot looks alike.
  edit(area, "•••\n•••", 0);
  expect(held()).toBe("xbc\ndef");
  expect(area.selectionEnd).toBe(0);
  // Selecting all and pasting a key replaces the secret, the caret ending after it.
  edit(area, "-----BEGIN-----\nKEY\n", 20);
  expect(held()).toBe("-----BEGIN-----\nKEY\n");
  expect(area.value).toBe(DOTS("-----BEGIN-----\nKEY\n"));
  expect(area.selectionEnd).toBe(20);
  expect(container.textContent).not.toContain("KEY");
  unmount();
});

it("puts the caret back after a hidden edit that leaves the secret as it was, so that the next key lands there", () => {
  const changed = vi.fn();
  let held = "";
  const Form = () => {
    const [value, setValue] = useState("ABCDEF");
    return <TextAreaInput label="Key" value={value} onChange={(next) => { changed(next); held = next; setValue(next); }} secret />;
  };
  const { container, unmount } = mount(<Form />);
  const area = container.querySelector("textarea")!;
  act(() => {
    area.focus();
    area.setSelectionRange(1, 2);
  });
  // Typing "B" over the selected "B" changes nothing the owner holds.
  edit(area, "•B••••", 2);
  expect(changed).not.toHaveBeenCalled();
  expect(area.value).toBe("••••••");
  expect([area.selectionStart, area.selectionEnd]).toEqual([2, 2]);
  edit(area, "••X••••", 3);
  expect(held).toBe("ABXCDEF");
  unmount();
});

it("shows what the owner holds once the secret is revealed, and hands edits over as they are", () => {
  const { area, held, container, unmount } = mountSecret("abc");
  act(() => revealButton(container).click());
  expect(area.value).toBe("abc");
  edit(area, "abc•", 4);
  expect(held()).toBe("abc•");
  edit(area, "zz", 2);
  expect(held()).toBe("zz");
  expect(area.value).toBe("zz");
  act(() => revealButton(container).click());
  expect(area.value).toBe("••");
  unmount();
});

it("keeps the area's selection as its text is shown and hidden, the mask being as long as the secret", () => {
  const { area, container, unmount } = mountSecret("abcdef");
  act(() => {
    area.focus();
    area.setSelectionRange(2, 4);
  });
  act(() => revealButton(container).click());
  expect(area.value).toBe("abcdef");
  expect([area.selectionStart, area.selectionEnd]).toEqual([2, 4]);
  act(() => revealButton(container).click());
  expect(area.value).toBe("••••••");
  expect([area.selectionStart, area.selectionEnd]).toEqual([2, 4]);
  unmount();
});

it("keeps the selection and the focus where they are when the toggle is pressed by keyboard, with focus on the toggle", () => {
  const { area, container, unmount } = mountSecret("abcdef");
  act(() => area.setSelectionRange(2, 4));
  const toggle = revealButton(container);
  act(() => toggle.focus());
  const press = (key: string) => act(() => {
    toggle.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    toggle.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true }));
  });
  press(" ");
  expect(area.value).toBe("abcdef");
  expect([area.selectionStart, area.selectionEnd]).toEqual([2, 4]);
  expect(document.activeElement).toBe(toggle);
  press("Enter");
  expect(area.value).toBe("••••••");
  expect([area.selectionStart, area.selectionEnd]).toEqual([2, 4]);
  expect(document.activeElement).toBe(toggle);
  unmount();
});

it("refuses a secret field's undo and redo while its text is shown as well as while hidden, but not a plain field's", () => {
  const undo = (area: HTMLTextAreaElement, inputType: string) => {
    const event = new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true });
    act(() => void area.dispatchEvent(event));
    return event.defaultPrevented;
  };
  const secret = mountSecret("abc");
  for (const inputType of ["historyUndo", "historyRedo"]) expect(undo(secret.area, inputType)).toBe(true);
  act(() => revealButton(secret.container).click());
  for (const inputType of ["historyUndo", "historyRedo"]) expect(undo(secret.area, inputType)).toBe(true);
  expect(undo(secret.area, "insertText")).toBe(false);
  secret.unmount();
  const plain = mount(<TextAreaInput label="Prompt" value="abc" onChange={() => {}} />);
  expect(undo(plain.container.querySelector("textarea")!, "historyUndo")).toBe(false);
  plain.unmount();
});

it("seats a secret field's toggle beside the area when it has no trailing control", () => {
  const { container, unmount } = mount(<TextAreaInput label="Key" value="s3cret" onChange={() => {}} secret />);
  const area = container.querySelector("textarea")!;
  expect(container.querySelectorAll("button")).toHaveLength(1);
  expect(area.compareDocumentPosition(revealButton(container)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(area.closest(".items-start")!.contains(revealButton(container))).toBe(true);
  unmount();
});

it("keeps the browser's assistance off a secret field, before and after its text is shown, without asking for noAssist", () => {
  const { container, unmount } = mount(<TextAreaInput label="Key" value="s3cret" onChange={() => {}} secret />);
  const area = container.querySelector("textarea")!;
  const assistOff = () => [area.getAttribute("spellcheck"), area.getAttribute("autocomplete"), area.getAttribute("autocorrect"), area.getAttribute("autocapitalize")];
  expect(assistOff()).toEqual(["false", "off", "off", "off"]);
  act(() => revealButton(container).click());
  expect(area.value).toBe("s3cret");
  expect(assistOff()).toEqual(["false", "off", "off", "off"]);
  unmount();
});

it("gives a field that is not a secret no toggle and does not mask it", () => {
  const { container, unmount } = mount(<TextAreaInput label="Prompt" value="text" onChange={() => {}} />);
  expect(container.querySelector("button")).toBeNull();
  expect(container.querySelector("textarea")!.value).toBe("text");
  unmount();
});

it("takes no press of a secret field's toggle while the field is disabled", () => {
  const { container, unmount } = mount(<TextAreaInput label="Key" value="s3cret" onChange={() => {}} secret isDisabled />);
  expect(revealButton(container).disabled).toBe(true);
  unmount();
});
