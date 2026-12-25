import { selectionEnds, type SelectionEnds } from "./textSelection";

const held = new Set<SelectionEnds>();
const watchers = new Set<() => void>();

/** Counts `ends` as selected although the document's own selection is cleared, until the returned release: what
 * `KeptSelection` draws, which is put back once its menu has closed. */
export function holdSelection(ends: SelectionEnds): () => void {
  held.add(ends);
  return () => {
    held.delete(ends);
    // Later, as the next ends may be held within the same commit.
    queueMicrotask(() => { for (const watcher of [...watchers]) watcher(); });
  };
}

/** Whether a selection starts or ends inside `element`, so that taking the element away would lose it. A caret does not
 * count. */
export function holdsSelectionEnd(element: Element): boolean {
  const selection = element.ownerDocument.getSelection();
  return [...held, ...(selection ? selectionEnds(selection) : [])].some(({ startContainer, startOffset, endContainer, endOffset }) =>
    (startContainer !== endContainer || startOffset !== endOffset) && (element.contains(startContainer) || element.contains(endContainer)));
}

/** Calls `onChange` whenever `holdsSelectionEnd` may have another answer. */
export function watchSelection(doc: Document, onChange: () => void): () => void {
  watchers.add(onChange);
  doc.addEventListener("selectionchange", onChange);
  return () => {
    watchers.delete(onChange);
    doc.removeEventListener("selectionchange", onChange);
  };
}
