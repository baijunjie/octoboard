/** The `localStorage` key of every persisted user preference, kept apart from the modules that
 * read them so that a key can be named without loading the module that reads it, which reads its
 * preference as it is evaluated. */
export const PREFERENCE_KEYS = {
  // The key HeroUI's own `useTheme` kept the appearance under, which the app's own theme preference took over, so a
  // choice made then still applies.
  theme: "heroui-theme",
  accentColor: "octoboard.accentColor",
  language: "octoboard.language",
  sidebarVisible: "octoboard.sidebarVisible",
  asideDocked: "octoboard.asideDocked",
  // The aside's keys keep the names they had while the pane only ever held the report panel, so a
  // choice made then still applies. The visibility key is no longer written: the open panels
  // (`panelStacks`) say whether the pane shows, and a hidden pane found here is carried over as
  // no panel open.
  asideVisible: "octoboard.reportVisible",
  sidebarWidth: "octoboard.sidebarWidth",
  asideWidth: "octoboard.reportWidth",
  panelStacks: "octoboard.panelStacks",
  closedReportPanels: "octoboard.closedReportPanels",
  collapsedQuestionSets: "octoboard.collapsedQuestionSets",
  // Read only by `collapsedQuestionSets`, which takes over what the earlier Questions panel's closed sets were while it has none of its own.
  closedQuestionSets: "octoboard.closedQuestionSets",
  activeShellTerminals: "octoboard.activeShellTerminals",
  sidebarConsole: "octoboard.sidebarConsole",
  projectFocusIncludeConsoleSessions: "octoboard.projectFocusIncludeConsoleSessions",
  sidebarFocus: "octoboard.sidebarFocus",
  remoteDevice: "octoboard.remoteDevice",
  scheduledTask: "octoboard.scheduledTask",
  sessionOrder: "octoboard.sessionOrder",
  projectBrowsers: "octoboard.projectBrowsers",
  diffLayout: "octoboard.diffLayout",
  wordWrap: "octoboard.wordWrap",
  contentSearchSplit: "octoboard.contentSearchSplit",
  markdownView: "octoboard.markdownView",
  svgView: "octoboard.svgView",
  markdownStyle: "octoboard.markdownStyle",
  terminalFontSize: "octoboard.terminalFontSize",
  terminalScrollSpeed: "octoboard.terminalScrollSpeed",
  sessionComposer: "octoboard.sessionComposer",
  composerSendKey: "octoboard.composerSendKey",
  composerHeight: "octoboard.composerHeight",
  // Read only by the one-time carry-over (`migrateLegacyShellSettings`), which then removes them: the
  // desktop shell keeps these two settings in `settings.json` (`lifecycle/shellSettings.ts`).
  runInBackground: "octoboard.runInBackground",
  showMenuBarIcon: "octoboard.showMenuBarIcon",
  updateChannel: "octoboard.updateChannel",
  updateAutoCheck: "octoboard.updateAutoCheck",
  daemonUpdatedNoticeVersion: "octoboard.daemonUpdatedNoticeVersion",
  keyboardShortcuts: "octoboard.keyboardShortcuts",
} as const;
