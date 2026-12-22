// Screenshots of the automation features. Entry fields are described in `entries.mjs`.
/** @type {import("./manifest.d.mts").ScreenshotEntry[]} */
export default [
  { id: "extension-settings", scenario: "settings-extensions-connectors-empty", width: 1180, height: 760, clip: '[role=dialog][aria-label="Settings"]' },
  { id: "scheduled-tasks-page", scenario: "scheduled-tasks-list-plain", width: 1280, height: 800 },
  { id: "scheduled-task-new", scenario: "scheduled-tasks-new-plain", width: 1280, height: 1100 },
  { id: "scheduled-task-runs", scenario: "scheduled-tasks-runs-plain", width: 1280, height: 800 },
  { id: "scheduled-task-request", scenario: "session-request-create-task", width: 1100, height: 1100, clip: "[role=\"alertdialog\"]" },
  { id: "prevent-sleep-setting", scenario: "settings-general-browser-prevent-sleep", width: 1100, height: 800 },
];
