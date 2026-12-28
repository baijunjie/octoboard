// Everything imported here is imported statically by the gallery frame before it prepares storage, so none of it may
// read a stored preference (the language, say) at module load: see the note above the frame's dynamic imports.
import type { Scenario } from "../scenario";
import { aboutScenarios } from "./about";
import { activityScenarios } from "./activity";
import { archiveScenarios } from "./archive";
import { busyScenarios } from "./busy";
import { composerScenarios } from "./composer";
import { configurationScenarios } from "./configuration";
import { connectionScenarios } from "./connection";
import { workspaceMemoryScenarios } from "./workspaceMemory";
import { hubSessionsScenarios } from "./hubSessions";
import { dialogScenarios } from "./dialogs";
import { emptyScenarios } from "./empty";
import { filterScenarios } from "./filter";
import { focusScenarios } from "./focus";
import { gitScenarios } from "./git";
import { handoffScenarios } from "./handoff";
import { layoutScenarios } from "./layout";
import { processScenarios } from "./processes";
import { projectContentSearchScenarios } from "./projectContentSearch";
import { projectFilesScenarios } from "./projectFiles";
import { projectGitScenarios } from "./projectGit";
import { projectMemoryScenarios } from "./projectMemory";
import { noticeScenarios } from "./notices";
import { questionsScenarios } from "./questions";
import { quotaGatingScenarios } from "./quotaGating";
import { railQuotaScenarios } from "./railQuota";
import { directConnectionScenarios } from "./directConnection";
import { externalMcpScenarios } from "./externalMcp";
import { remoteAccessScenarios } from "./remoteAccess";
import { remoteDaemonsScenarios } from "./remoteDaemons";
import { remoteWindowScenarios } from "./remoteWindow";
import { scheduledTasksScenarios } from "./scheduledTasks";
import { trayFlyoutScenarios } from "./trayFlyout";
import { reportScenarios, reportVisualScenarios } from "./report";
import { reportChartScenarios } from "./reportCharts";
import { sessionHistoryScenarios } from "./sessionHistory";
import { sessionModelScenarios } from "./sessionModel";
import { settingsScenarios } from "./settings";
import { extensionsScenarios } from "./extensions";
import { shortcutsScenarios } from "./shortcuts";
import { structuredErrorScenarios } from "./structuredErrors";
import { updateScenarios } from "./updates";
import { startupScenarios } from "./startup";
import { terminalPanelScenarios } from "./terminalPanel";
import { viewerScenarios } from "./viewer";

export { GROUPS } from "./groups";

// Scenarios added only to show a change for review, kept untracked in `src/gallery/preview/` of the
// checkout that shows them. They import fixtures from their own modules: importing this one is a cycle
// the eager glob turns into an uninitialized `SCENARIOS`.
const PREVIEW_SCENARIOS = Object.values(
  import.meta.glob<Scenario[]>("../preview/*.{ts,tsx}", { eager: true, import: "default" }),
).flat();

/** The catalog keeps stable deep links; navigation orders each function by category. */
export const SCENARIOS: Scenario[] = [
  ...emptyScenarios,
  ...busyScenarios,
  ...activityScenarios,
  ...focusScenarios,
  ...hubSessionsScenarios,
  ...gitScenarios,
  ...filterScenarios,
  ...startupScenarios,
  ...connectionScenarios,
  ...sessionHistoryScenarios,
  ...composerScenarios,
  ...terminalPanelScenarios,
  ...updateScenarios,
  ...noticeScenarios,
  ...structuredErrorScenarios,
  ...archiveScenarios,
  ...processScenarios,
  ...reportScenarios,
  ...reportVisualScenarios,
  ...reportChartScenarios,
  ...questionsScenarios,
  ...projectFilesScenarios,
  ...projectContentSearchScenarios,
  ...projectGitScenarios,
  ...settingsScenarios,
  ...extensionsScenarios,
  ...remoteAccessScenarios,
  ...directConnectionScenarios,
  ...externalMcpScenarios,
  ...aboutScenarios,
  ...shortcutsScenarios,
  ...dialogScenarios,
  ...workspaceMemoryScenarios,
  ...projectMemoryScenarios,
  ...handoffScenarios,
  ...sessionModelScenarios,
  ...quotaGatingScenarios,
  ...configurationScenarios,
  ...viewerScenarios,
  ...layoutScenarios,
  ...railQuotaScenarios,
  ...scheduledTasksScenarios,
  ...remoteDaemonsScenarios,
  ...remoteWindowScenarios,
  ...trayFlyoutScenarios,
  {
    id: "code-colors",
    group: "Component colors",
    category: "normal",
    title: "Inline references, status badges, status marks and alert tones",
    description: "Names, labels, files, paths and italic confirmation words take their text's font at 12px, 14px and 16px, with long-path wrapping and right-to-left isolation. The inline reference sizes differ only in padding, and each copy style shows the steps that fit its line: 12px text on 16px lines xs; 14px on 20px xs and sm; 16px on 24px xs, sm and md; 14px Alert titles on 24px lines up to lg. Status badges cross five colours with the soft and bordered variants; compare their sm (default), md and lg sizes with check icons and single-character circles. Status marks show the danger and warning glyphs (tap one, or rest the mouse on it, for its reason; a mouse click opens nothing), a danger glyph without a reason that looks the same but whose popover is titled by the tone's word, a glyph with a word and no reason, which stays plain text and is not pressable, and the note glyph with its popover. Six colors outside alerts, every color inside the warning and danger alert tones, code blocks and nested tone priority follow; scroll to compare the complete palette.",
    codePalette: true,
  },
  {
    id: "semantic-colours",
    group: "Component colors",
    category: "normal",
    title: "Semantic colours: tokens, components and surfaces",
    description: "Each meaning (neutral, accent, success, warning, danger and help) as labelled swatches of its roles with their token names, then the roles that exist once (link, keyboard focus ring, selected toggle segment, solid buttons, +N/−M counts, secondary text), then the real components in each colour (status badges soft and bordered, chips in a sentence, activity and status marks, and Alerts, which exist only in warning and danger and are replaced by a line saying so for the other meanings) on a card, a dialog, a panel, a tooltip and a sidebar row resting and selected. Compare the same colour across surfaces; use the viewing controls for light and dark.",
    semanticColours: true,
  },
  {
    id: "pending-buttons",
    group: "Component colors",
    category: "normal",
    title: "Buttons while pending",
    description: "Each button size (xs, sm, md, lg) in the primary, secondary and danger variants, idle and then pending. The pending button keeps its width and shows a centered spinner. The button-styled links (xs and sm, secondary and outline) and text links show an idle example beside one that is opening. The link that is opening replaces the trailing external-link icon with a spinner and keeps its label and width. The workspace dialog's avatar field shows idle and while reading a picked image, with a centered spinner in the same width. Pending buttons also appear in the scenarios for their dialogs and rows, such as import progress, Updates while it checks and the Trash check of Remove account.",
    pendingButtons: true,
  },
  {
    id: "provider-marks",
    group: "Component colors",
    category: "normal",
    title: "Provider marks and colours, every built-in provider",
    description:
      "One row per provider in registry order. Marks at the two sizes the window draws them at (16px, 20px). The colour on the compact usage bar (drawn at its real 2rem width and wider) and on the quota meter, on a Settings or dialog surface and on a popover or menu surface; a provider without a colour draws its bars in the text colour. The mark as the menu's picture, on a light and on a dark menu: a mark in the text colour is a template picture the system tints, so it is black on the light menu and white on the dark one. Judge each against the others in light and in dark with the theme control.",
    sheet: () => import("../providerMarksGallery"),
  },
  ...PREVIEW_SCENARIOS,
];

/** A successful welcome view is the landing page, regardless of catalog ordering. */
export const DEFAULT_SCENARIO = SCENARIOS.find(({ id }) => id === "empty-no-workspaces")!;
