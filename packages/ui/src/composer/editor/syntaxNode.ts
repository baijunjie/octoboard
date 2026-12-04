import type { syntaxTree } from "@codemirror/language";

/** A node of the Markdown syntax tree (`@lezer/common`'s, reached through CodeMirror's language support). */
export type SyntaxNode = ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]>;
