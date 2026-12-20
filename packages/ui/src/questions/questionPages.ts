import type { Component, PageContent, QuestionImage, QuestionSet } from "../protocol";
import { defaultValue, inputsOf, isInput, pageVisibility, questionFields, walkComponents, type FormValues, type InputComponent } from "../forms/formModel";

type Of<K extends Component["type"]> = Extract<Component, { type: K }>;

/** Recommendations seed unanswered questions only. Explicit defaults (including an empty list)
 * take precedence, and an edited draft never goes through this step again. */
export function questionDefaults(content: PageContent): FormValues {
  return Object.fromEntries(inputsOf(content).map((input) => {
    if (input.default === undefined && (input.type === "radio" || input.type === "checkboxes")) {
      const suggested = input.options.filter((option) => option.recommended && !option.other);
      if (input.type === "radio") return [input.name, suggested[0]?.value ?? ""];
      return [input.name, suggested.slice(0, input.max_selected).map((option) => option.value)];
    }
    return [input.name, defaultValue(input)];
  }));
}

/** A decision among a question's fields: its choice, with the note and the written answer the app generated for it. */
export interface QuestionChoice {
  kind: "choice";
  /** The choice field, which names the decision. */
  choice: Of<"radio" | "checkboxes">;
  /** The optional note, shown while a preset is chosen. */
  note?: Of<"textarea">;
  /** The written answer, shown and required while Other is chosen. */
  answer?: Of<"textarea">;
}

/** Any other field of a question: one of the report form's input fields. */
export interface QuestionInput {
  kind: "input";
  input: InputComponent;
}

export type QuestionField = QuestionChoice | QuestionInput;

/** One question of a set, drawn on a page of its own. */
export interface QuestionPage {
  /** The question's title, drawn as the page's heading; none for a question that is one decision, which its choice's label
   * names. */
  title?: string;
  /** The question's description, Markdown under the title. */
  description?: string;
  /** The question's fields, in order. */
  fields: QuestionField[];
  images: readonly QuestionImage[];
  /** The names of the question's fields, which the form's issues are keyed by. */
  names: readonly string[];
  /** The component whose being shown is the question's: its section, or the choice of a question that is one decision. A
   * question whose condition is not met (`visible_when`) is skipped. */
  anchor: Component;
}

/** The decision `choice` heads, with its note and written answer from `textareas`. */
function choiceOf(choice: Of<"radio" | "checkboxes">, textareas: ReadonlyMap<string, Of<"textarea">>): QuestionChoice {
  const note = textareas.get(`${choice.name}_note`);
  const answer = textareas.get(`${choice.name}_answer`);
  return { kind: "choice", choice, ...(note && { note }), ...(answer && { answer }) };
}

/** The names of the fields of `fields`, a decision's note and written answer included. */
function namesOf(fields: readonly QuestionField[]): string[] {
  return fields.flatMap((field) => (field.kind === "input" ? [field.input.name] : [field.choice, field.note, field.answer].flatMap((part) => (part ? [part.name] : []))));
}

/** The questions of `set` in the order asked. A question is either a choice field with an Other option at the top of the
 * set, whose note and written answer are the textareas named for it (`questionFields`), or a section at the top of the
 * set, whose heading is its title, whose leading Markdown is its description and whose input fields are its fields, a
 * choice among them grouped with its note and written answer in the same way. A question's images are under the name of
 * its first field. What fits no question (the generated `submit`, anything a later daemon adds) is not drawn. */
export function questionPages(set: Pick<QuestionSet, "content" | "images">): QuestionPage[] {
  const { notes } = questionFields(set.content);
  const choices = new Set(notes.values());
  const generated = new Set([...choices].flatMap((choice) => [`${choice.name}_note`, `${choice.name}_answer`]));
  const textareas = new Map<string, Of<"textarea">>();
  for (const component of walkComponents(set.content.body)) {
    if (component.type === "textarea") textareas.set(component.name, component);
  }
  const page = (anchor: Component, fields: QuestionField[], extra: Pick<QuestionPage, "title" | "description"> = {}): QuestionPage => {
    const names = namesOf(fields);
    return { ...extra, fields, images: set.images?.[names[0] ?? ""] ?? [], names, anchor };
  };
  return set.content.body.flatMap((component): QuestionPage[] => {
    if ((component.type === "radio" || component.type === "checkboxes") && choices.has(component)) return [page(component, [choiceOf(component, textareas)])];
    if (component.type !== "section" || component.heading === undefined) return [];
    const [first] = component.children;
    const description = first?.type === "markdown" ? first.text : undefined;
    const fields = component.children.flatMap((child): QuestionField[] => {
      if ((child.type === "radio" || child.type === "checkboxes") && choices.has(child)) return [choiceOf(child, textareas)];
      if (!isInput(child) || generated.has(child.name)) return [];
      return [{ kind: "input", input: child }];
    });
    if (fields.length === 0) return [];
    return [page(component, fields, { title: component.heading, ...(description !== undefined && { description }) })];
  });
}

/** The places among all of `pages` of the questions shown: one whose condition is not met is left out. The first question
 * names no earlier answer, so one is always shown. */
export function shownPageIndexes(pages: readonly QuestionPage[], isShown: (component: Component) => boolean): number[] {
  const kept = pages.flatMap((candidate, at) => (isShown(candidate.anchor) ? [at] : []));
  return kept.length > 0 ? kept : [0];
}

/** Which of `pages`, the questions of `content`, are shown with the answers `sent` (`sentValues`) so far: `isShown` for any
 * component, and `shown`, the places of the questions among all the set's. One place, for the card and its banner. */
export function visibleQuestions(content: PageContent, pages: readonly QuestionPage[], sent: FormValues, questions = questionFields(content)): { isShown: (component: Component) => boolean; shown: number[] } {
  const isShown = pageVisibility(content, sent, questions);
  return { isShown, shown: shownPageIndexes(pages, isShown) };
}

/** The question to show for the one the draft is on, `at`, among those `shown` (places among all the set's, in order): `at`
 * itself while it is shown, else the shown one nearest it, the earlier on a tie. */
export function nearestShown(shown: readonly number[], at: number): number {
  if (shown.includes(at)) return at;
  return shown.reduce((best, candidate) => (Math.abs(candidate - at) < Math.abs(best - at) ? candidate : best), shown[0]);
}
