/** How the items of a list in an agent's text are marked: `width` is the room the markers take, with `start`, the first
 * number of an ordered list, that of its longest; `mark` is an item's marker as text, so that it is copied with it. */
export function listMarks(count: number, start: number | undefined): { width: string; mark: (index: number) => string } {
  if (start === undefined) return { width: "1.1em", mark: () => "• " };
  return { width: `calc(${String(start + count - 1).length}ch + 0.65em)`, mark: (index) => `${start + index}. ` };
}
