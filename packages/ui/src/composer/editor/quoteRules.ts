/** One decision per level of a block quote, shared by rendering and Return. The Markdown parser can put a line
 * inside a quote without a mark at this level. Only the source line's own marks count, never its soft wraps.
 * The iOS generator runs this decision for every input and carries the prefix pattern over with it. */
export function quoteLevel(marked: boolean, pending: boolean): "outside" | "plain" | "quoted" {
  return !marked ? "outside" : pending ? "plain" : "quoted";
}

/** Prefix retained by Return on a lazy continuation, including the optional space or tab after each mark. */
export const quotePrefixPattern = /^(?:[ \t]*>[ \t]?)*/u;

/** A mark on the first line is pending until content or a spaced mark follows it. */
export const quoteContentPattern = /[^>\s]|> /u;
