import { inputsOf, questionFields, type FieldValue, type FormValues, type InputComponent } from "../forms/formModel";
import type { QuestionSet } from "../protocol";
import type { QuestionDraft } from "./questionDrafts";
import { questionDefaults, questionPages } from "./questionPages";

/** `value` as the new `input` holds it: kept when it is a value the field takes, with a choice's options that no longer
 * exist dropped; `undefined` when it is not (another shape, an option that is gone), which leaves the field its default. */
function validFor(input: InputComponent, value: FieldValue | undefined): FieldValue | undefined {
  switch (input.type) {
    case "checkboxes":
      return Array.isArray(value) ? value.filter((item) => input.options.some((option) => option.value === item)) : undefined;
    case "radio":
    case "select":
      return typeof value === "string" && (value === "" || input.options.some((option) => option.value === value)) ? value : undefined;
    case "toggle":
      return typeof value === "boolean" ? value : undefined;
    case "slider":
      return typeof value === "number" && value >= input.min && value <= input.max ? value : undefined;
    default:
      return typeof value === "string" ? value : undefined;
  }
}

/** The name of the first field of the question `draft` is on among the pages of `set`, which identifies the question across
 * sets. */
function anchorOf(set: Pick<QuestionSet, "content" | "images">, index: number): string | undefined {
  const pages = questionPages(set);
  return pages[Math.min(index, pages.length - 1)]?.names[0];
}

/**
 * What the user entered into the set that `held` is the draft of, as the set `next`, which replaced it, takes it: a field
 * of the same name and the same input kind keeps its value (a choice only the selected options that still exist; a field
 * of another kind, or a value its field no longer takes, goes back to its default), a choice's note and written answer
 * only while the choice itself is kept, and a written field's attachments with the field. A field the old set did not
 * have has its default, which a draft stands for as `questionDefaults`. The question shown is the one the same first field
 * names, else the same place as before, clamped. `previous` is the replaced set, which tells the kind of each field; without
 * it a value is kept when its shape fits the new field.
 */
export function carryDraft(held: QuestionDraft, previous: Pick<QuestionSet, "content" | "images"> | undefined, next: Pick<QuestionSet, "content" | "images">): QuestionDraft {
  const pages = questionPages(next);
  const anchor = previous === undefined ? undefined : anchorOf(previous, held.index);
  const found = anchor === undefined ? -1 : pages.findIndex((page) => page.names[0] === anchor);
  const index = found >= 0 ? found : Math.max(0, Math.min(held.index, pages.length - 1));
  if (held.values === undefined) return { values: undefined, attachments: {}, index, phase: "editing" };
  const kinds = new Map(previous === undefined ? [] : inputsOf(previous.content).map((input) => [input.name, input.type]));
  const { notes, answers } = questionFields(next.content);
  const values: FormValues = questionDefaults(next.content);
  const kept = new Set<string>();
  const carry = (input: InputComponent) => {
    const before = kinds.get(input.name);
    if ((before !== undefined && before !== input.type) || !(input.name in held.values!)) return;
    const value = validFor(input, held.values![input.name]);
    if (value === undefined) return;
    values[input.name] = value;
    kept.add(input.name);
  };
  const inputs = inputsOf(next.content);
  const generated = (input: InputComponent) => notes.has(input.name) || answers.has(input.name);
  // The choices and plain fields first, so that a note or written answer finds whether its choice was kept.
  for (const input of inputs) if (!generated(input)) carry(input);
  for (const input of inputs) {
    if (generated(input) && kept.has((notes.get(input.name) ?? answers.get(input.name))!.name)) carry(input);
  }
  const attachments = Object.fromEntries(Object.entries(held.attachments).filter(([name]) => kept.has(name)));
  return { values, attachments, index, phase: "editing" };
}
