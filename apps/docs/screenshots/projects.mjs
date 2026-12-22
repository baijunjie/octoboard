// Screenshots of the projects features. Entry fields are described in `entries.mjs`.
/** @type {import("./manifest.d.mts").ScreenshotEntry[]} */
export default [
  { id: "git-workflow", scenario: "dialog-edit-project-launch-settings-unset", width: 1100, height: 1700, clip: 'role=group[name="Git workflow"s]' },
  { id: "processes-of-session", scenario: "processes-session-plain", width: 1280, height: 800, clip: { selector: "#panel-processes", padding: 8 } },
  { id: "processes-on-rail", scenario: "processes-rail-overview", width: 1100, height: 760 },
  { id: "processes-stop-confirm", scenario: "processes-stop-confirmation-plain", width: 900, height: 700, clip: "[role=alertdialog]" },
  { id: "git-changes-list", scenario: "git-changes-by-commit-plain", width: 1280, height: 800, clip: { selector: "#panel-files", padding: 0 } },
  { id: "git-change-diff", scenario: "git-change-viewer", width: 1280, height: 800 },
  { id: "files-tree-viewer", scenario: "files-viewer", width: 1280, height: 800 },
  { id: "files-tree", scenario: "files-tree-plain", width: 1280, height: 800, clip: { selector: "#panel-files", padding: 0 } },
];
