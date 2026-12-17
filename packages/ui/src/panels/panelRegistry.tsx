import type { LucideIcon } from "lucide-react";
import type React from "react";

import { LazyProjectBrowser } from "../project-browser/LazyProjectBrowser";
import type { ViewedFile } from "../viewer/viewedFile";
import type { PlainMessageKey, Translate } from "../i18n/catalog";
import { isolate } from "../i18n/isolate";
import type { AsideOwner } from "../layout/asideOwner";
import { ProcessesPanel } from "../process/ProcessesPanel";
import type { Project } from "../protocol";
import { QuestionsPanel } from "../questions/QuestionsPanel";
import { ReportPanel } from "../report/ReportPanel";
import { useDaemonStore } from "../store";
import { ShellTerminalPanel } from "../terminal/shell/ShellTerminalPanel";
import type { ShellTerminalScope } from "../terminal/shell/shellTerminalScope";
import { PANEL_META } from "./panelMeta";
import type { PanelKind } from "../layout/panelKind";

/** What a panel's content is given: who owns the pane, which the stack follows the way the file
 * browser follows a project, and the state the panes share. */
export interface PanelContentProps {
  owner: AsideOwner;
  /** The project a project owner names, once the store has it. */
  project: Project | undefined;
  /** Whose terminals the Terminal panel holds: the owner's project, or its console (`useOwnerTerminalScope`). */
  terminalScope: ShellTerminalScope | undefined;
  /** Whether the panel is on screen (docked or floating in), so only then does it refresh on its
   * own. */
  active: boolean;
  /** The session selected in the sidebar. */
  selectedSessionId: string | undefined;
  /** The session whose pages the Report panel shows: the console session that owns the pane, or the
   * selected project session while it has pages. */
  reportSessionId: string | undefined;
  /** The id of the pending question set the Questions panel shows for the selected session; `undefined` while none is
   * offered. */
  questionSet: string | undefined;
  /** The panel appears in a pane that is already on screen, as the content's key changes under it; not when
   * the pane itself docks or floats in. */
  switching: boolean;
  /** Where keyboard focus goes when what held it in the panel goes away. */
  focusTerminal: () => void;
  /** The panel is being resized every frame (a maximized card while the sidebar's dock eases): a
   * terminal keeps its size until this ends, then fits once. */
  resizing: boolean;
  /** Shows a project file in the file viewer over the window: one a path in a terminal's output named, or a result of
   * the Files panel's Find in files. `returnFocus`
   * puts focus back where the click came from once the viewer closes, and says whether it took
   * it; the agent terminal takes it when `returnFocus` is absent or returns false. */
  onViewFile: (file: ViewedFile, returnFocus?: () => boolean) => void;
}

/** One kind of panel. The content starts with a `PanelHeader`, which supplies the stack's own
 * controls and puts the kind's title and actions in it. */
export interface PanelEntry {
  /** The kind's icon, on its toggle in the top bar. */
  icon: LucideIcon;
  /** What the kind is called in a sentence, as in a handle's name. */
  name: PlainMessageKey;
  /** The labels of the kind's toggle in the top bar, for what pressing it does. */
  toggle: { show: PlainMessageKey; hide: PlainMessageKey };
  /** The panel's accessible name as a region. `consoleName` is the name of the console whose
   * terminals the Terminal panel holds, when it holds a console's rather than a project's. */
  label: (t: Translate, owner: AsideOwner, project: Project | undefined, consoleName: string | undefined) => string;
  /** Whether its header offers Maximize panel, which makes the docked card cover the agent terminal's
   * area (the sidebar and the other panels stay as they are) until it is restored. */
  maximizable?: boolean;
  Content: React.ComponentType<PanelContentProps>;
}

function FilesContent({ project, active, selectedSessionId, switching, focusTerminal, onViewFile }: PanelContentProps): React.ReactElement | null {
  return project ? <LazyProjectBrowser project={project} active={active} selectedSessionId={selectedSessionId} switching={switching} focusTerminal={focusTerminal} onViewFile={onViewFile} /> : null;
}

function TerminalContent({ terminalScope: scope, project, switching, resizing, onViewFile }: PanelContentProps): React.ReactElement | null {
  // A project owner's panel waits for the store to hold the project, as the file browser does.
  if (!scope || (scope.kind === "project" && !project)) return null;
  return <ShellTerminalPanel scope={scope} switching={switching} resizing={resizing} onViewFile={onViewFile} />;
}

function QuestionsContent({ selectedSessionId, questionSet, onViewFile }: PanelContentProps): React.ReactElement | null {
  const session = useDaemonStore((s) => (selectedSessionId === undefined ? undefined : s.sessions.get(selectedSessionId)));
  // The panel keys what it shows by both, so another session's set, or a replacing one, starts afresh.
  return session && questionSet !== undefined ? <QuestionsPanel session={session} setId={questionSet} onViewFile={onViewFile} /> : null;
}

function ReportContent({ reportSessionId }: PanelContentProps): React.ReactElement | null {
  // Keyed by the session, so another session's panel starts afresh, on its newest page.
  return reportSessionId ? <ReportPanel key={reportSessionId} sessionId={reportSessionId} /> : null;
}

/** Every kind of panel the stack can hold, in the order they stack: a later kind is one more entry here and in
 * `PANEL_KINDS`. `ProcessesPanel` reads its list from `ProcessPanelContext`, not from `PanelContentProps`: the
 * list is polled by `App`, which has to know whether it is empty to decide what a swipe opens. */
export const PANEL_ENTRIES: Record<PanelKind, PanelEntry> = {
  // Only ever shown maximized: its card above 768 px is `QuestionsCard`, and at 768 px and below the floating stack
  // draws this entry, with no Maximize as every kind has there.
  questions: {
    ...PANEL_META.questions,
    toggle: { show: "titleBar.questions.show", hide: "titleBar.questions.hide" },
    label: (t) => t("panel.questions.name"),
    Content: QuestionsContent,
  },
  report: {
    ...PANEL_META.report,
    toggle: { show: "titleBar.report.show", hide: "titleBar.report.hide" },
    label: (t) => t("panel.report.name"),
    maximizable: true,
    Content: ReportContent,
  },
  files: {
    ...PANEL_META.files,
    toggle: { show: "titleBar.files.show", hide: "titleBar.files.hide" },
    label: (t, _owner, project) => t("browser.label", { project: isolate(project?.name ?? "") }),
    Content: FilesContent,
  },
  processes: {
    ...PANEL_META.processes,
    toggle: { show: "titleBar.processes.show", hide: "titleBar.processes.hide" },
    label: (t) => t("panel.processes.name"),
    Content: ProcessesPanel,
  },
  terminal: {
    ...PANEL_META.terminal,
    toggle: { show: "titleBar.terminal.show", hide: "titleBar.terminal.hide" },
    label: (t, owner, project, consoleName) =>
      owner.kind === "project" ? t("panel.terminal.label", { project: isolate(project?.name ?? "") }) : t("panel.terminal.label.console", { console: isolate(consoleName ?? "") }),
    maximizable: true,
    Content: TerminalContent,
  },
};
