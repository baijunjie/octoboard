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
    held = value;
    return <TextAreaInput label="Prompt" value={value} onChange={setValue} onBlur={left} />;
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
const SECRET_CLASS = "[-webkit-text-security:disc]";

it("hides a secret field's text until its toggle, stacked beside the field below the trailing control, shows it", () => {
  const { container, unmount } = mount(<TextAreaInput label="Key" value="s3cret" onChange={() => {}} secret trailing={<button type="button">Paste</button>} />);
  const area = container.querySelector("textarea")!;
  const [paste, reveal] = [...container.querySelectorAll("button")];
  expect(area.className).toContain(SECRET_CLASS);
  expect(reveal!.getAttribute("aria-label")).toBe("Show value");
  expect(paste!.textContent).toBe("Paste");
  expect(area.compareDocumentPosition(paste!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  // One column beside the area, the paste button on top of the toggle.
  expect(paste!.parentElement!.contains(reveal!)).toBe(true);
  expect(paste!.parentElement!.classList.contains("flex-col")).toBe(true);
  expect(paste!.compareDocumentPosition(reveal!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  act(() => reveal!.click());
  expect(area.className).not.toContain(SECRET_CLASS);
  expect(revealButton(container).getAttribute("aria-label")).toBe("Hide value");
  expect(area.value).toBe("s3cret");

  act(() => revealButton(container).click());
  expect(area.className).toContain(SECRET_CLASS);
  expect(revealButton(container).getAttribute("aria-label")).toBe("Show value");
  unmount();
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
  expect(area.className).not.toContain(SECRET_CLASS);
  expect(assistOff()).toEqual(["false", "off", "off", "off"]);
  unmount();
});

it("gives a field that is not a secret no toggle and does not mask it", () => {
  const { container, unmount } = mount(<TextAreaInput label="Prompt" value="text" onChange={() => {}} />);
  expect(container.querySelector("button")).toBeNull();
  expect(container.querySelector("textarea")!.className).not.toContain(SECRET_CLASS);
  unmount();
});

it("takes no press of a secret field's toggle while the field is disabled", () => {
  const { container, unmount } = mount(<TextAreaInput label="Key" value="s3cret" onChange={() => {}} secret isDisabled />);
  expect(revealButton(container).disabled).toBe(true);
  unmount();
});
