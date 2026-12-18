import { draftsHeldBack, segmentsOfDraft, type RichDraft } from "../composer/attachments";
import { expandText, TOKEN_MARKER } from "../composer/draftSegments";
import type { Component, MessageSegment, PageContent } from "../protocol";
import { inputsOf, issuesOf, type FieldIssue, type FormValues, type PatternFinding } from "../report/page/formModel";
import type { ComposerAttachment } from "../composer/composerDrafts";

/** The files of each written field of a set, by the field's name (`QuestionDraft.attachments`). */
type AttachmentsByField = Readonly<Record<string, readonly ComposerAttachment[]>>;

/** The names of the written fields of `content`: its text areas, the only text a question set takes. */
export function writtenFields(content: PageContent): string[] {
  return inputsOf(content).flatMap((input) => (input.type === "textarea" ? [input.name] : []));
}

/** The draft of the written field `name`: the editor's text and its files. */
function draftOf(name: string, values: FormValues, attachments: AttachmentsByField): RichDraft {
  const text = values[name];
  return { text: typeof text === "string" ? text : "", attachments: attachments[name] ?? [] };
}

/** `values` with each written field as the text it sends (`expandText`), which the form is checked and submitted by: an
 * attachment alone answers a required field. */
export function sentValues(content: PageContent, values: FormValues, attachments: AttachmentsByField): FormValues {
  const sent = { ...values };
  for (const name of writtenFields(content)) {
    if (typeof values[name] === "string") sent[name] = expandText(values[name], attachments[name] ?? []);
  }
  return sent;
}

/** What is wrong with each shown field of the answers, by name, in the order the fields are drawn (`issuesOf`), each
 * written field checked as the text it sends (`sentValues`), so that an attachment alone answers a required one, and its
 * length limits counting its text alone, without its chips (files, images, mentions), as the daemon counts them. */
export function answerIssues(
  content: PageContent,
  values: FormValues,
  attachments: AttachmentsByField,
  isShown: (component: Component) => boolean,
  findings?: ReadonlyMap<string, PatternFinding>,
): Map<string, FieldIssue> {
  const written = new Set(writtenFields(content));
  // A written field's text without its chips: what it holds in the editor, less the markers its chips stand at.
  const ownLength = (name: string) => {
    const own = values[name];
    return written.has(name) && typeof own === "string" ? Array.from(own.replaceAll(TOKEN_MARKER, "")).length : undefined;
  };
  return issuesOf(content, sentValues(content, values, attachments), isShown, findings, ownLength);
}

/** The written fields that are shown, as drafts. */
function shownDrafts(content: PageContent, values: FormValues, attachments: AttachmentsByField, isShown: (component: Component) => boolean): Array<{ name: string; draft: RichDraft }> {
  return inputsOf(content).flatMap((input) => (input.type === "textarea" && isShown(input) ? [{ name: input.name, draft: draftOf(input.name, values, attachments) }] : []));
}

/** Why the answers cannot be submitted yet, over the shown written fields together: a file is still being sent to the
 * daemon, or they carry more images than a message takes. */
export function answersHeldBack(content: PageContent, values: FormValues, attachments: AttachmentsByField, isShown: (component: Component) => boolean): "attaching" | "tooManyImages" | undefined {
  return draftsHeldBack(shownDrafts(content, values, attachments, isShown).map(({ draft }) => draft));
}

/** The segments each shown written field that holds anything goes as, by the field's name, as a composer message is built;
 * none where no field holds anything. */
export function answerSegments(content: PageContent, values: FormValues, attachments: AttachmentsByField, isShown: (component: Component) => boolean): Record<string, MessageSegment[]> | undefined {
  const segments: Record<string, MessageSegment[]> = {};
  for (const { name, draft } of shownDrafts(content, values, attachments, isShown)) {
    const wire = segmentsOfDraft(draft);
    if (wire.length > 0) segments[name] = wire;
  }
  return Object.keys(segments).length > 0 ? segments : undefined;
}
