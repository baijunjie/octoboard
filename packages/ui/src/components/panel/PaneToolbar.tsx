import type React from "react";

/** The strip of a right-pane panel that holds a field or controls under its header, over the content: the
 * file-name filter of the Files and Changes panels, the session filter of the Processes panel. One padding, one
 * gap and one divider, so a field is the same distance from the header and the content in every panel. */
export function PaneToolbar({ className, ...rest }: React.ComponentProps<"div">): React.ReactElement {
  return <div className={`flex shrink-0 items-center gap-2 groove-b px-(--pane-inset) py-2 ${className ?? ""}`} {...rest} />;
}

/** The row of a right-pane panel under its header that holds its tabs and, at the end, its controls: the Files and
 * Terminal panels'. One height, the groove included, so the rows line up where the panels stand side by side. */
export function PanelTabRow({ className, ...rest }: React.ComponentProps<"div">): React.ReactElement {
  return <div className={`flex min-h-[calc(--spacing(11)+1px)] min-w-0 shrink-0 items-center groove-b ${className ?? ""}`} {...rest} />;
}
