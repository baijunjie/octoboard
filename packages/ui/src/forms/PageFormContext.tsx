import type React from "react";
import { createContext, useContext } from "react";

import type { Component } from "../protocol";
import type { FieldIssue, FieldValue, FormValues } from "./formModel";

/** What the components of a form read of it and act on: the values the fields show, what is wrong with them, and
 * whether they may be edited. Two forms provide it: a stored page (`PageView`), which is always locked, and the
 * Questions card, which edits its fields and disables them while its answers are being sent. */
export interface PageFormState {
  values: FormValues;
  setValue: (name: string, value: FieldValue) => void;
  issues: ReadonlyMap<string, FieldIssue>;
  /** The form is a stored page's, its fields drawn as values to read: a stored page always is, and the Questions card
   * never. */
  locked: boolean;
  /** The form's fields are disabled outright: drawn as a disabled control is, dimmed and out of the tab order, with
   * nothing of the locked look. The Questions card sets it while its set is being sent and after; a stored page never
   * does. */
  disabled?: boolean;
  /** What a stored page was submitted with, if it was, for the submitter pressed to show as the one. */
  submission: Readonly<Record<string, unknown>> | null;
  isShown: (component: Component) => boolean;
  /** Textareas for written answers to the Other choice of a question. */
  answerNames: { has(name: string): boolean };
  /** Checks the field's value against its `pattern`, which is tested when the user leaves the field and when the form is
   * submitted, not as they type. */
  checkPattern: (name: string) => void;
  /** Draws a field's description, whose Markdown takes the renderer of `viewer/`, which the forms do not reach. It holds
   * blocks. */
  renderDescription: (text: string) => React.ReactNode;
}

export const PageFormContext = createContext<PageFormState | undefined>(undefined);

export function usePageForm(): PageFormState {
  const form = useContext(PageFormContext);
  if (!form) throw new Error("A page component is drawn outside a page's form");
  return form;
}
