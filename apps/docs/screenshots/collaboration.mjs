// Screenshots of the collaboration features. Entry fields are described in `entries.mjs`.
/** @type {import("./manifest.d.mts").ScreenshotEntry[]} */
export default [
  { id: "console-sessions-sidebar", scenario: "console-sessions-section", width: 1100, height: 640, clip: { selector: "[data-region=\"sidebar\"]:visible >> nth=0", padding: 0 } },
  { id: "native-session-terminal", scenario: "terminal-native-session", width: 1100, height: 640, scale: 1 },
  { id: "project-launch-settings", scenario: "dialog-edit-project-launch-settings-unset", width: 1100, height: 1700, clip: "[role=\"dialog\"]" },
  { id: "keep-to-own-project-setting", scenario: "settings-agent-permissions", width: 1100, height: 800 },
  { id: "session-status-glyphs", scenario: "session-status-glyphs", width: 1100, height: 760, clip: { selector: "[data-region=\"sidebar\"]:visible >> nth=0", padding: 0 } },
  { id: "focus-mode-sessions", scenario: "focus-project", width: 1100, height: 760, clip: { selector: "[data-region=\"sidebar\"]:visible >> nth=0", padding: 0 } },
];
