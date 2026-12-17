/** The kinds of panel the right pane can stack, in the order they are stacked top to bottom and the
 * order F6 visits them, which is also the order of their toggles in the top bar. A later kind (a
 * browser) is one more entry here and one in `panels/panelRegistry.tsx`. */
export const PANEL_KINDS = ["questions", "report", "terminal", "files", "processes"] as const;
export type PanelKind = (typeof PANEL_KINDS)[number];

/** The kinds that are only ever shown maximized: over the conversation view's area, never in the pane's column. */
export const MAXIMIZED_ONLY_KINDS: readonly PanelKind[] = ["questions"];

export function isMaximizedOnly(kind: string | undefined): boolean {
  return MAXIMIZED_ONLY_KINDS.some((only) => only === kind);
}
