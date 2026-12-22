// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { installPreviewKeyboardGuard } from "./keyboard";

let remove = () => {};
afterEach(() => {
  remove();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function pointer(coarse: boolean) {
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: coarse })));
}

it("protects a newly mounted terminal before synchronous focus and later dialog fields", async () => {
  pointer(true);
  remove = installPreviewKeyboardGuard();
  const terminal = document.createElement("textarea");
  document.body.append(terminal);
  terminal.focus();
  expect(terminal.readOnly).toBe(true);
  expect(terminal.inputMode).toBe("none");
  expect(document.activeElement).toBe(terminal);

  const dialog = document.createElement("div");
  dialog.innerHTML = '<input type="search"><input type="checkbox"><button>Browse</button>';
  document.body.append(dialog);
  await Promise.resolve();
  expect(dialog.querySelector("input")!.readOnly).toBe(true);
  const checkbox = dialog.querySelector<HTMLInputElement>('[type="checkbox"]')!;
  expect(checkbox.readOnly).toBe(false);
  checkbox.click();
  expect(checkbox.checked).toBe(true);
  dialog.querySelector("button")!.focus();
  expect(document.activeElement).toBe(dialog.querySelector("button"));
});

it("allows touch input in the Questions editor while protecting other editors", async () => {
  pointer(true);
  remove = installPreviewKeyboardGuard();
  const card = document.createElement("div");
  card.innerHTML = '<div data-question-editor><div contenteditable="true" tabindex="0"></div></div><div contenteditable="true"></div>';
  const [answer, outside] = card.querySelectorAll<HTMLElement>("[contenteditable]");
  // jsdom does not derive isContentEditable from the attribute.
  for (const editor of [answer, outside]) {
    editor.contentEditable = "true";
    Object.defineProperty(editor, "isContentEditable", { value: true });
  }
  document.body.append(card);
  answer.focus();
  expect(answer.contentEditable).toBe("true");
  await Promise.resolve();
  expect(outside.contentEditable).toBe("false");
  expect(answer.contentEditable).toBe("true");
});

it("keeps desktop preview inputs editable", async () => {
  pointer(false);
  remove = installPreviewKeyboardGuard();
  const field = document.createElement("textarea");
  document.body.append(field);
  field.focus();
  await Promise.resolve();
  expect(window.matchMedia).toHaveBeenCalledWith("(pointer: coarse)");
  expect(field.readOnly).toBe(false);
  expect(field.inputMode).toBe("");
});

it("removes observation and focus handling on disposal", async () => {
  pointer(true);
  remove = installPreviewKeyboardGuard();
  remove();
  const field = document.createElement("textarea");
  document.body.append(field);
  field.focus();
  await Promise.resolve();
  expect(field.readOnly).toBe(false);
});
