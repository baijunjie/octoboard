// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { accessibleName } from "../dialog/dialogTestSupport";
import { mountHost } from "../../test/mountHost";
import { TextInput } from "./TextInput";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("hands its form the trimmed value, and shows what was typed until it loses focus", () => {
  let held = "";
  const Form = () => {
    const [value, setValue] = useState("");
    held = value;
    return <TextInput label="Name" value={value} onChange={setValue} />;
  };
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(<Form />));
  const field = container.querySelector("input")!;

  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "  my site ");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(held).toBe("my site");
  expect(field.value).toBe("  my site ");

  act(() => field.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  expect(field.value).toBe("my site");
  act(() => root.unmount());
});

it("shows a value set from outside as it is, surrounding whitespace included", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(<TextInput label="Name" value="My Folder " onChange={() => {}} />));
  expect(container.querySelector("input")!.value).toBe("My Folder ");
  act(() => root.unmount());
});

it("names what describes the field outside it, after the field's own description", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(<><TextInput label="Name" value="" onChange={() => {}} description="A note" describedBy="outside" /><div id="outside">Lookup failed</div></>));
  const described = container.querySelector("input")!.getAttribute("aria-describedby")!.split(" ");
  expect(described.at(-1)).toBe("outside");
  expect(described).toHaveLength(2);
  act(() => root.unmount());
});

it("names a field with a rich label by its plain label alone, and points its visible label at the field", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(<TextInput label="Directory for Notes" labelContent="Directory" value="" onChange={() => {}} />));
  const input = container.querySelector("input")!;
  const label = container.querySelector("label")!;
  expect(input.hasAttribute("aria-label")).toBe(false);
  expect(accessibleName(input)).toBe("Directory for Notes");
  expect(label.querySelector("[aria-hidden=true]")!.textContent).toBe("Directory");
  expect(label.htmlFor).toBe(input.id);
  act(() => root.unmount());
});

it("names a field without drawing a label row and describes its validation error", () => {
  const container = mountHost(<TextInput label="Header name" hideLabel value="" onChange={() => {}} errorMessage="Enter a name." />);
  const input = container.querySelector("input")!;
  expect(accessibleName(input) || input.getAttribute("aria-label")).toBe("Header name");
  expect(container.querySelector("label")).toBeNull();
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(input.getAttribute("aria-describedby")!)?.textContent).toBe("Enter a name.");
});

it("tells its form the field was left, and then shows the trimmed value", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const left = vi.fn();
  const Form = () => {
    const [value, setValue] = useState("");
    return <TextInput label="Name" value={value} onChange={setValue} onBlur={left} />;
  };
  act(() => root.render(<Form />));
  const field = container.querySelector("input")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "  my site ");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(left).not.toHaveBeenCalled();
  act(() => field.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  expect(left).toHaveBeenCalledOnce();
  expect(field.value).toBe("my site");
  act(() => root.unmount());
});

/** The button after the field of a password input, named by what pressing it does next. */
const revealButton = (container: HTMLElement) => container.querySelector<HTMLButtonElement>("button")!;

it("hides what a password field holds, and shows or hides it with a toggle named for what pressing it does next", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const Form = () => {
    const [value, setValue] = useState("s3cret");
    return <TextInput label="Token" type="password" value={value} onChange={setValue} />;
  };
  act(() => root.render(<Form />));
  const input = () => container.querySelector("input")!;
  expect(input().type).toBe("password");
  expect(revealButton(container).getAttribute("aria-label")).toBe("Show value");
  // The toggle comes after the field.
  expect(input().compareDocumentPosition(revealButton(container)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  act(() => revealButton(container).click());
  expect(input().type).toBe("text");
  expect(input().value).toBe("s3cret");
  expect(revealButton(container).getAttribute("aria-label")).toBe("Hide value");

  act(() => revealButton(container).click());
  expect(input().type).toBe("password");
  expect(revealButton(container).getAttribute("aria-label")).toBe("Show value");
  act(() => root.unmount());
});

it("gives no toggle to a field that is not a password", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(<TextInput label="Name" value="x" onChange={() => {}} />));
  expect(container.querySelector("button")).toBeNull();
  act(() => root.unmount());
});

it("disables the toggle with the field, and keeps a trailing control after it", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(<TextInput label="Token" type="password" isDisabled value="x" onChange={() => {}} trailing={<button type="button">Cancel replacing</button>} />));
  const buttons = [...container.querySelectorAll<HTMLButtonElement>("button")];
  expect(buttons.map((button) => button.getAttribute("aria-label") ?? button.textContent)).toEqual(["Show value", "Cancel replacing"]);
  expect(container.querySelector("input")!.disabled).toBe(true);
  expect(buttons[0]!.disabled).toBe(true);
  act(() => buttons[0]!.click());
  expect(container.querySelector("input")!.type).toBe("password");
  act(() => root.unmount());
});

it("sets `dir` on the input as given, and none for `ltrValue`, whose direction is a style", () => {
  mountHost(<><TextInput label="User" value="" onChange={() => {}} placeholder="Ex. me" ltrValue /><TextInput label="Port" value="" onChange={() => {}} dir="ltr" /></>);
  const [user, port] = Array.from(document.body.querySelectorAll("input"));
  expect(user.getAttribute("dir")).toBeNull();
  expect(port.getAttribute("dir")).toBe("ltr");
});

it("keeps a read-only value focusable and selectable, while a disabled field cannot take focus", () => {
  const value = "Authorization";
  const root = mountHost(
    <>
      <TextInput label="Source" value={value} onChange={() => {}} isReadOnly />
      <TextInput label="Unavailable" value={value} onChange={() => {}} isDisabled />
    </>,
  );
  const [source, unavailable] = root.querySelectorAll("input");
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
    <>
      <p id="external">External note</p>
      <TextInput label="Source" value="Fixed" onChange={() => {}} description="Field note" isReadOnly={isReadOnly} isDisabled={isDisabled} readOnlyReason={reason} describedBy="external" endAdornment={<span>Extra</span>} />
    </>
  );
  const root = mountHost(form(true, false));
  const descriptions = () => root.querySelector("input")!.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)?.textContent);
  expect(descriptions()).toEqual(["Field note", "External note", reason]);
  expect(root.querySelector("svg")).not.toBeNull();
  root.render(form(true, true));
  expect(root.querySelector("svg")).toBeNull();
  expect(descriptions()).not.toContain(reason);
  root.render(form(false, false));
  expect(root.querySelector("svg")).toBeNull();
  expect(descriptions()).not.toContain(reason);
});
