import { createContext } from "react";

/**
 * Whether the Report panel is on screen, rather than only mounted: its pane hidden, or a page such as Remote devices
 * covering the window, still holds it. Only a page shown while this is true counts as seen (`ReportPanel.tsx`), so the
 * Report toggle's count keeps the pages the user has not looked at.
 */
export const ReportShownContext = createContext(false);
