import type { Component, QuestionImage, QuestionSet } from "../protocol";
import { questionFields } from "../report/page/formModel";

type Of<K extends Component["type"]> = Extract<Component, { type: K }>;

/** One question of a set, drawn on a page of its own. */
export interface QuestionPage {
  /** The choice field, which names the question. */
  choice: Of<"radio" | "checkboxes">;
  /** The optional note, shown while a preset is chosen. */
  note?: Of<"textarea">;
  /** The written answer, shown and required while Other is chosen. */
  answer?: Of<"textarea">;
  images: readonly QuestionImage[];
  /** The names of the question's fields, which the form's issues are keyed by. */
  names: readonly string[];
}

/** The questions of `set` in the order asked. A question is a choice field with an Other option, whose note and written
 * answer are the textareas named for it (`questionFields`); what fits no question (the generated `submit`, anything a
 * later daemon adds) is not drawn. */
export function questionPages(set: Pick<QuestionSet, "content" | "images">): QuestionPage[] {
  const { notes } = questionFields(set.content);
  const textareas = new Map(set.content.body.flatMap((component) => (component.type === "textarea" ? [[component.name, component] as const] : [])));
  return [...notes.values()].map((choice) => {
    const note = textareas.get(`${choice.name}_note`);
    const answer = textareas.get(`${choice.name}_answer`);
    return {
      choice,
      note,
      answer,
      images: set.images?.[choice.name] ?? [],
      names: [choice.name, note?.name, answer?.name].filter((name): name is string => name !== undefined),
    };
  });
}
