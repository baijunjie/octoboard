import { RefreshCw } from "lucide-react";
import React, { useEffect, useId, useRef, useState } from "react";

import { StatusMark } from "../components/status/StatusMark";
import { handFocusOff } from "../components/focus/handFocusOff";
import { HandoffOnUnmount } from "../components/focus/HandoffOnUnmount";
import { handFocusToRegionLanding } from "../components/focus/modalFocus";
import { Button, Tab, TabList, TabListContainer, TabPanel, Tabs } from "../primitives";
import { ROW_ICON_BUTTON_CLASS, RowIconGroup } from "../components/controls/RowControls";
import { useMinimumSpin } from "../components/controls/useMinimumSpin";
import { useFocusHandoff } from "../components/focus/useFocusHandoff";
import { useT } from "../i18n/react";
import { PanelHeader } from "../components/panel/PanelHeader";
import { PanelTabRow } from "../components/panel/PaneToolbar";
import { useRevealedTab } from "../components/tabs/useRevealedTab";
import { useLatest } from "../components/hooks/useLatest";
import type { Project } from "../protocol";
import { useDaemonStore } from "../store";
import { FileViewer } from "../viewer/FileViewer";
import type { ViewedFile } from "../viewer/viewedFile";
import { useProjectBrowserState } from "./browserState";
import { setGitModeWorktree } from "./gitModeWorktree";
import { FileFilterField, useFileFilterState } from "./FileFilterField";
import { BrowserViewControls } from "./BrowserViewControls";
import { FilesPanel } from "./files/FilesPanel";
import { useFilesMode } from "./files/useFilesMode";
import { GitView } from "./git/GitView";
import { AddAsContextOffered, FindInDirectory, RowPathScope } from "./RowActions";
import { useGitReview } from "./git/useGitReview";
import { ContentSearchDialog } from "./files/contentSearch/ContentSearchDialog";
import { findInFilesLauncher } from "./files/contentSearch/findInFilesLauncher";
import { useContentSearchState } from "./files/contentSearch/useContentSearchState";

/**
 * A project's browser, the content of the Files panel (`panels/panelRegistry.tsx`) in the right pane
 * while the project owns it (`layout/asideOwner.ts`), in two
 * modes: Files, the project's files live from its directory, and Git, the changes of one of its
 * repository's branches, uncommitted and committed (`useGitReview`); the read-only viewer opens
 * over any of them. It reads only the project, bar the selected session,
 * which the Git mode marks the branches of that it created and, when it is one of this project's,
 * follows in its selector.
 * The caller mounts one per project (keyed by its id), so nothing read for one project can land in
 * another's; what belongs to the project across mounts — the mode, the expanded directories, the
 * selections — is in `browserState.ts`. Only the mode on screen is refreshed on its own.
 *
 * This is the shell: the header with its Refresh, the tab row and the viewers. The Files mode is
 * `useFilesMode` and `FilesPanel`, the Git mode `useGitReview` and `GitView`.
 */
export function ProjectBrowser({
  project,
  active,
  selectedSessionId,
  switching = false,
  onViewFile,
}: {
  project: Project;
  /** Whether the browser is on screen, docked or floating in; only then is it refreshed on its own. */
  active: boolean;
  /** The session selected in the sidebar: the Git mode's branch lists mark the branches it
   * created, and its newest one fills the Git mode's selector. Nothing else here reads a
   * session. */
  selectedSessionId: string | undefined;
  /** The browser appears in a right pane that is already on screen, because the user switched
   * projects: it fades in where it stands. Read once, as it mounts, so a pane that docks or floats
   * in with it, or one it stays in, plays nothing. */
  switching?: boolean;
  /** Shows a file over the window, at a line with ranges of it marked: where a result of Find in files opens. */
  onViewFile: (file: ViewedFile, returnFocus?: () => boolean) => void;
}): React.ReactElement {
  const t = useT();
  const [fadesIn] = useState(switching);
  const browser = useProjectBrowserState(project.id);
  const mode = browser.mode;

  const filters = { files: useFileFilterState(), changes: useFileFilterState() };
  const tab = mode === "files" ? "files" : "changes";
  const activeFilter = filters[tab];
  const files = useFilesMode(project.id, browser, filters.files, active, mode === "files");
  // The selected session sets the Git mode's selector, when it is one of this project's.
  const sessionHere = useDaemonStore((s) => (selectedSessionId !== undefined && s.sessions.get(selectedSessionId)?.project_id === project.id ? selectedSessionId : undefined));
  const git = useGitReview(project.id, browser, active && mode === "git", sessionHere, filters.changes);
  // Where a new shell terminal of the project starts: the worktree the Git mode shows.
  useEffect(() => setGitModeWorktree(project.id, mode === "git" ? git.worktree : undefined), [project.id, mode, git.worktree]);
  const refreshRef = useRef<HTMLButtonElement>(null);
  const partialMarkId = useId();
  // The handoff covers the tab row's controls too: Collapse all disables itself as it is pressed,
  // which blurs it to `<body>`, and it hands focus to Refresh in the header.
  const filesFocus = useFocusHandoff(() => refreshRef.current?.focus());
  useEffect(() => browser.touch(), []);

  // Find in files: the tab row's button, a folder's Find in folder and the window's shortcut open it; what it searched
  // for last is kept while the browser is mounted.
  const contentSearch = useContentSearchState();
  const findButtonRef = useRef<HTMLButtonElement>(null);
  // The shortcut in the Git mode switches to the Files mode first, whose tab row holds the button focus comes back to
  // once a result is opened.
  const showFromShortcut = useLatest(() => {
    if (mode !== "files") browser.setMode("files");
    contentSearch.show();
  });
  useEffect(() => (active ? findInFilesLauncher.register(() => showFromShortcut.current()) : undefined), [active]);

  // A document link replaces the file on screen. Closing the change viewer here does not move
  // focus to its row: that would take focus out of the file viewer that is about to show.
  const openLinkedFile = (path: string, fragment?: string) => {
    git.dismissViewer();
    browser.setMode("files");
    files.openFile(path, fragment);
  };

  // `askedByPerson` for the Refresh button and Try again, not for the refresh a branch change brings.
  const refresh = (askedByPerson = false) => (mode === "files" ? files.refresh() : git.refresh(askedByPerson));

  const branch = useDaemonStore((state) => {
    const status = state.gitStatuses.get(project.id);
    return status ? `${status.detached}:${status.branch ?? ""}` : undefined;
  });
  const refreshedBranch = useRef({ files: branch, git: branch });
  useEffect(() => {
    if (!active || refreshedBranch.current[mode] === branch) return;
    refreshedBranch.current[mode] = branch;
    refresh();
  }, [active, branch, mode]);

  const [filesTab, setFilesTab] = useState<HTMLDivElement | null>(null);
  const [changesTab, setChangesTab] = useState<HTMLDivElement | null>(null);
  useRevealedTab(mode === "files" ? filesTab : changesTab);

  // Only the button's own refreshes spin its icon (`useMinimumSpin`): the periodic ones would keep it turning.
  const { spinning, spin } = useMinimumSpin();
  const pressRefresh = () => spin(refresh(true));

  return (
    <>
      <div className={`${fadesIn ? "panel-switch " : ""}relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden`}>
        <Tabs
          selectedKey={tab}
          onSelectionChange={(key) => browser.setMode(key === "changes" ? "git" : "files")}
          className="flex min-h-0 flex-1 flex-col gap-0"
        >
          <PanelHeader
            title={project.name}
            titleMark={mode === "files" && !files.searching && files.root?.state === "loaded" && !files.root.complete ? (
              <>
                {/* The mark goes when the root lists completely; focus it or its popover held goes to the selected tab. */}
                <HandoffOnUnmount from={`[data-status-mark-id="${partialMarkId}"]`} to={() => handFocusToRegionLanding("panel-files")} />
                <StatusMark tone="warning" markId={partialMarkId} label={t("browser.partial")} />
              </>
            ) : undefined}
            actions={
              <Button tooltip={t("browser.refresh")} ref={refreshRef} iconOnly size="xs" variant="ghost" className={ROW_ICON_BUTTON_CLASS} label={t("browser.refresh")} focusOnPress={false} onPress={pressRefresh}>
                <RefreshCw className={spinning ? "size-4 motion-safe:animate-spin-slow" : "size-4"} />
              </Button>
            }
          />
          {/* The selected tab's pill starts at the title's edge, past the list's own 4px padding, which also sets the tabs
              apart from the icons. The icons stay whole, in line with the title bar's; the tabs scroll when they do not fit. */}
          <PanelTabRow className="justify-between ps-[calc(var(--pane-inset)-4px)] pe-(--pane-inset)">
            <TabListContainer className="min-w-0 flex-initial rounded-none bg-transparent">
              <TabList label={t("browser.modes")} fit="content">
                <Tab ref={setFilesTab} id="files" size="compact" data-region-landing={mode === "files" ? "" : undefined}>{t("browser.mode.files")}</Tab>
                <Tab ref={setChangesTab} id="changes" size="compact" data-region-landing={mode === "git" ? "" : undefined}>{t("git.view.changes")}</Tab>
              </TabList>
            </TabListContainer>
            <div className="contents" onFocus={filesFocus.onFocus} onBlur={filesFocus.onBlur}>
              <RowIconGroup>
                <BrowserViewControls
                  filter={activeFilter}
                  findInFiles={mode === "files" ? () => contentSearch.show() : undefined}
                  findInFilesRef={findButtonRef}
                  collapseAll={mode === "files" ? { disabled: !files.canCollapseAll, onPress: files.collapseAll } : undefined}
                  foldDirectories={mode === "git" ? git.foldDirectories : undefined}
                  layout={mode === "git" ? { value: browser.layout, onChange: browser.setLayout } : undefined}
                />
              </RowIconGroup>
            </div>
          </PanelTabRow>
          <FileFilterField contextKey={tab} state={activeFilter} ignoredToggle={mode === "files"} incomplete={mode === "files" && files.searchIncomplete} label={t("browser.filter.label")} />
          {mode === "files" ? <TabPanel key="files" id="files" className="mt-0 flex min-h-0 flex-1 flex-col p-0">
            <FindInDirectory.Provider value={contentSearch.show}>
              <AddAsContextOffered.Provider value>
                <FilesPanel project={project.id} files={files} refreshRef={refreshRef} focusHandoff={filesFocus} />
              </AddAsContextOffered.Provider>
            </FindInDirectory.Provider>
          </TabPanel> : <TabPanel key="changes" id="changes" className="mt-0 flex min-h-0 flex-1 flex-col p-0">
            <RowPathScope.Provider value={{ project: project.id, worktree: git.worktree }}>
              <GitView
                {...git.view}
                selectedSessionId={selectedSessionId}
                onRetry={(from) => {
                  // The failure and its button go as the request starts again; focus on it moves to
                  // the header's Refresh, which stays.
                  handFocusOff(from, refreshRef.current, true);
                  refresh(true);
                }}
              />
            </RowPathScope.Provider>
          </TabPanel>}
        </Tabs>
      </div>
      {contentSearch.open && (
        <ContentSearchDialog
          project={project.id}
          projectName={project.name}
          directory={contentSearch.open.directory}
          query={contentSearch.query}
          options={contentSearch.options}
          onQueryChange={contentSearch.setQuery}
          onOptionsChange={contentSearch.setOptions}
          onClose={contentSearch.close}
          onOpen={(match) => {
            contentSearch.close();
            // The viewer gives focus back to the tab row's button as it closes, while the browser still shows it.
            onViewFile({ project: project.id, path: match.path, line: match.line, marks: match.ranges }, () => {
              const button = findButtonRef.current;
              if (!button?.isConnected) return false;
              button.focus();
              return true;
            });
          }}
        />
      )}
      {files.viewer && (
        <FileViewer
          subject={files.viewer.subject}
          onClose={files.viewer.onClose}
          navigation={files.viewer.navigation}
          location={{
            project: project.id,
            anchor: files.viewer.anchor,
            onOpenFile: openLinkedFile,
            isDirectory: files.isDirectory,
          }}
        />
      )}
      {git.viewer && (
        <FileViewer
          {...git.viewer}
          location={{
            project: project.id,
            onOpenFile: openLinkedFile,
            isDirectory: files.isDirectory,
          }}
        />
      )}
    </>
  );
}
