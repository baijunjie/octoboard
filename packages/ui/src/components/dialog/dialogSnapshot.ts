import type { ClientDialogChoice, ClientDialogEffect } from "../../protocol";
import { DISABLED_CONTROL } from "../focus/selectors";
import { partSelector } from "../../primitives";

/** How a dialog is lent to the external applications that act for the user (`publish_client_dialog`):
 * `confirmable` with its text and every button it marks, `local` with no text of its own and only the buttons that
 * dismiss it, `readable` with its text and no button, `title` with neither, `none` not at all. */
export type DialogLending = "confirmable" | "local" | "readable" | "title" | "none";

/** What `publish_client_dialog` says of a dialog, besides its id and its client. */
export interface DialogSnapshot {
  title: string;
  message?: string;
  local_only: boolean;
  choices: ClientDialogChoice[];
}

/** What marks a button as a choice of its dialog: its id, and what pressing it does. */
export function dialogChoice(id: string, effect: ClientDialogEffect): { "data-dialog-choice": string; "data-dialog-effect": ClientDialogEffect } {
  return { "data-dialog-choice": id, "data-dialog-effect": effect };
}

/** The daemon's limits, in bytes of UTF-8 (`coordinator/client_dialogs.rs`). */
const MAX_TITLE = 2048;
const MAX_MESSAGE = 32 * 1024;
const MAX_LABEL = 1024;

export const DEVICE_ONLY_MESSAGE = "This dialog can only be confirmed on the device.";

/** What is left out of a dialog's text: what is not shown, decoration, and whatever holds what the user typed. */
const OMITTED = [
  "[hidden]", "[aria-hidden=true]", "[inert]", "[data-dialog-omit]", "[data-live-announcer]", "svg", "style", "script",
  "input", "textarea", "select", "[contenteditable]:not([contenteditable=false])", "[role=textbox]",
  // A disclosure's trigger; a select's, which also expands, shows the choice made.
  "button[aria-expanded]:not([aria-haspopup])",
].join(",");

const TYPED_INPUT = "input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=reset]):not([type=range]):not([type=color]):not([type=file]):not([type=image]):not([type=hidden]), textarea, [contenteditable]:not([contenteditable=false])";

/** `element`'s shown text, a line per block, a checkbox, radio button or switch as its label and whether it is on. */
export function dialogText(element: Element): string {
  let text = "";
  const visit = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) text += node.textContent;
    if (!(node instanceof Element) || node.matches(OMITTED)) return;
    const { display } = getComputedStyle(node);
    if (display === "none") return;
    const toggle = node.tagName === "LABEL" ? node.querySelector<HTMLInputElement>("input[type=checkbox], input[type=radio]") : null;
    const block = toggle !== null || !(display.startsWith("inline") || display === "contents");
    if (block) text += "\n";
    node.childNodes.forEach(visit);
    if (toggle) text += `: ${toggle.checked ? "on" : "off"}`;
    if (block) text += "\n";
  };
  visit(element);
  return text.split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
}

/** `text` cut to `limit` bytes of UTF-8, between two characters. */
export function truncateBytes(text: string, limit: number): string {
  const bytes = new TextEncoder().encode(text);
  // A streaming decode holds back the character the cut left incomplete.
  return bytes.length <= limit ? text : new TextDecoder().decode(bytes.subarray(0, limit), { stream: true });
}

/** Whether the dialog asks for something to be typed: a password, a token, the word that confirms it. */
function takesText(dialog: Element): boolean {
  return [...dialog.querySelectorAll(TYPED_INPUT)].some((field) => {
    // react-aria's hidden form controls stand in a hidden wrapper of their own.
    const hidden = field.closest("[aria-hidden=true]");
    return !hidden || !dialog.contains(hidden);
  });
}

const UNPRESSABLE = `${DISABLED_CONTROL}, ${partSelector.pendingButton}`;

/** The buttons an external application may press: those the dialog marks, and its close button where none of them
 * dismisses it. A disabled or pending one is left out. */
export function choiceButtons(dialog: Element, lending: DialogLending): Array<{ button: HTMLElement; choice: ClientDialogChoice }> {
  // What only the person at the device may close: typed work, their own unsent text.
  if (lending !== "confirmable" && lending !== "local") return [];
  const buttons = [...dialog.querySelectorAll<HTMLElement>("[data-dialog-choice]")];
  if (!buttons.some((button) => button.dataset.dialogEffect === "dismiss")) {
    const close = dialog.querySelector<HTMLElement>("[data-dialog-close]");
    if (close) buttons.push(close);
  }
  return buttons.filter((button) => !button.matches(UNPRESSABLE)).map((button) => ({
    button,
    choice: {
      id: button.dataset.dialogChoice ?? "close",
      label: truncateBytes((button.getAttribute("aria-label") ?? button.textContent ?? "").trim(), MAX_LABEL),
      effect: (button.dataset.dialogEffect ?? "dismiss") as ClientDialogEffect,
    },
  })).filter(({ choice }) => choice.label !== "" && (lending === "confirmable" || choice.effect === "dismiss"));
}

/** What is published of `dialog` as it stands, or nothing for one with no title to name it by. */
export function dialogSnapshot(dialog: Element, lending: Exclude<DialogLending, "none">, bodyId: string): DialogSnapshot | undefined {
  const heading = dialog.getAttribute("aria-labelledby")?.split(" ").map((id) => dialog.ownerDocument.getElementById(id));
  const title = truncateBytes(heading?.map((part) => (part ? dialogText(part) : "")).join(" ").replace(/\s+/g, " ").trim() ?? "", MAX_TITLE);
  if (!title) return undefined;
  const effective = lending === "confirmable" && takesText(dialog) ? "local" : lending;
  const body = effective === "confirmable" || effective === "readable" ? dialog.ownerDocument.getElementById(bodyId) : null;
  const message = effective === "local" ? DEVICE_ONLY_MESSAGE : body ? truncateBytes(dialogText(body), MAX_MESSAGE) : "";
  return {
    title,
    ...(message ? { message } : {}),
    local_only: effective !== "confirmable",
    choices: choiceButtons(dialog, effective).map(({ choice }) => choice),
  };
}
