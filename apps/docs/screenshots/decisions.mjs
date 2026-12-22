// Screenshots of the decisions features. Entry fields are described in `entries.mjs`.
/** @type {import("./manifest.d.mts").ScreenshotEntry[]} */
export default [
  { id: "report-panel", scenario: "report-charts", width: 1360, height: 1010, clip: { selector: "#panel-report", padding: 8 } },
  { id: "questions-panel", scenario: "questions-card", width: 1280, height: 800, clip: { selector: "#questions-card", padding: 8 } },
  { id: "message-composer", scenario: "composer-empty", width: 1100, height: 640, clip: { selector: "[data-region=composer]", padding: 0 } },
];
