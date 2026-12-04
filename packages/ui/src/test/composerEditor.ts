// Helpers over the composer's editor (`ComposerEditor`, CodeMirror) for tests, which cannot type into it as a person does.
import { isolateHistory } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { act } from "react";

/** The editor whose text is typed in `element`, its content element. */
export function editorOf(element: Element): EditorView {
  const view = EditorView.findFromDOM(element as HTMLElement);
  if (!view) throw new Error("not the composer's editor");
  return view;
}

/** The composer's editor under `scope`: the element its text is typed in. */
export function editorField(scope: ParentNode = document.body): HTMLElement {
  return scope.querySelector<HTMLElement>(".cm-content")!;
}

/** The editor's text, each chip as its marker. */
export function editorValue(element: Element): string {
  return editorOf(element).state.doc.toString();
}

/** Where the editor's caret is (the selection's head). */
export function editorCaret(element: Element): number {
  return editorOf(element).state.selection.main.head;
}

/** Selects from `anchor` to `head` in the editor, as the user's selection. */
export function setEditorSelection(element: Element, anchor: number, head = anchor): void {
  act(() => editorOf(element).dispatch({ selection: { anchor, head }, userEvent: "select" }));
}

/** Replaces the editor's whole text with `text`, as typing does, the caret at its end. */
export function typeInEditor(element: Element, text: string): void {
  act(() => {
    const view = editorOf(element);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: text.length }, userEvent: "input.type" });
  });
}

/** One edit of the user's in the editor of `element`, from `from` to `to` replaced by `insert`, kept apart in the undo
 * history from the one before, as a pause between them would. */
export function editApart(element: Element, from: number, insert: string, to = from): void {
  act(() => editorOf(element).dispatch({ changes: { from, to, insert }, userEvent: to > from ? "delete" : "input.type", annotations: isolateHistory.of("full") }));
}

/** Types `text` at the editor's selection, as keys typed one after another do. */
export function insertInEditor(element: Element, text: string): void {
  act(() => {
    const view = editorOf(element);
    view.dispatch(view.state.replaceSelection(text), { userEvent: "input.type" });
  });
}
