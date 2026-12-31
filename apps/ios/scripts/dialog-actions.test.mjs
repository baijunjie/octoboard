import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { swiftFiles } from "./swift-format.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const features = "Packages/OctoboardKit/Sources/OctoboardFeatures/";

const sources = swiftFiles(root, ["App", "Packages/OctoboardKit/Sources"])
  .map((file) => [relative(root, file), readFileSync(file, "utf8")]);

/** The files besides the helpers' own whose source matches `pattern`, sorted. */
function filesMatching(pattern) {
  return sources
    .filter(([path, source]) => pattern.test(source) && !path.endsWith("/DecisionSheet.swift"))
    .map(([path]) => path).sort();
}

/** The source of the struct `name` declared at the top level of the feature file `path`, up to its closing brace. */
function struct(path, name) {
  const source = readFileSync(root + features + path, "utf8");
  const start = source.search(new RegExp(`^(?:private |public )?struct ${name}\\b`, "m"));
  assert.notEqual(start, -1, `${name} is gone`);
  return source.slice(start, source.indexOf("\n}\n", start));
}

test("every form sheet that asks for a decision takes the shared heights and the navigation bar's buttons", () => {
  const sheets = {
    "ConfirmSheet.swift": ["ConfirmSheet"],
    "Devices/ConnectionPrompts.swift": ["ConnectionQuestion"],
    // The heights are around the prompts, which the sheet shows in turn.
    "Prompts/DevicePrompts.swift": ["TrustPromptView", "SessionRequestView"],
  };
  for (const [path, names] of Object.entries(sheets)) {
    for (const name of names) {
      const body = struct(path, name);
      for (const placement of ["cancellationAction", "confirmationAction"]) {
        assert.match(body, new RegExp(`placement: \\.${placement}\\b`), `${name} has no ${placement}`);
      }
    }
  }
  // A new one joins the list above; one without these heights is found by the test of the pages with a confirming button.
  assert.deepEqual(filesMatching(/\.decisionSheet\(/), Object.keys(sheets).map((path) => features + path).sort());
});

test("a question of a sentence or two is not a sheet", () => {
  assert.deepEqual(filesMatching(/ConfirmSheet\([^{]*extra: \{\s*EmptyView\(\)\s*\}/), []);
});

test("every dialog that opens by itself holds both its buttons as it comes up", () => {
  assert.deepEqual(filesMatching(/\.holdingDialogActions\(/), [
    features + "Devices/ConnectionPrompts.swift",
    features + "Prompts/DevicePrompts.swift",
  ]);
  for (const [path, name] of [
    ["Devices/ConnectionPrompts.swift", "ConnectionQuestion"],
    ["Prompts/DevicePrompts.swift", "TrustPromptView"],
    ["Prompts/DevicePrompts.swift", "SessionRequestView"],
  ]) {
    assert.equal(struct(path, name).match(/\.disabled\(held\b/g)?.length, 2, `${name} has a button that is not held`);
  }
});

/** The files with `pattern` in them and how many times, sorted. */
function countsOf(pattern) {
  return Object.fromEntries(
    sources.filter(([path]) => !path.endsWith("/LentDialog.swift"))
      .map(([path, source]) => [path.replace(features, ""), source.match(pattern)?.length ?? 0])
      .filter(([, count]) => count > 0).sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

// What a new dialog is found by: one that is not here fails the tests below until it is entered where it belongs.

/** The questions a device's screen asks outside its one sheet, which what opens by itself waits for. */
const screenQuestions = {
  "Projects/ProjectConfirmations.swift": { confirmationDialog: 1, alert: 1 },
  "Sessions/SessionActionDialogs.swift": { confirmationDialog: 1 },
  "Terminal/TerminalPanel.swift": { confirmationDialog: 1 },
  "TypeToConfirm.swift": { alert: 1 },
};
/** The others: in a sheet, over the devices or on another tab, where no prompt of a device comes up. */
const otherQuestions = {
  "Devices/ConnectionPrompts.swift": { alert: 2 },
  "Devices/DeviceForm.swift": { alert: 3 },
  "Devices/PairDeviceView.swift": { alert: 1 },
  // One of its alerts only tells where a device's own settings are changed; the file is entered once, here.
  "Devices/DeviceListView.swift": { alert: 5, confirmationDialog: 1 },
  "Memory/MemoryScreen.swift": { confirmationDialog: 1 },
  "ScheduledTasks/ScheduledTasksScreen.swift": { confirmationDialog: 1 },
  "Sessions/BindSessionSheet.swift": { confirmationDialog: 1 },
  "Sessions/SessionChangeDialogs.swift": { confirmationDialog: 2 },
  "Sessions/SessionDialog.swift": { confirmationDialog: 1 },
  "UnsavedChanges.swift": { confirmationDialog: 1 },
};
/** The alerts that only tell something. */
const notices = {
  "DevicesRoot.swift": { alert: 1 },
  "Devices/DirectNotices.swift": { alert: 1 },
  "DialogFailures.swift": { alert: 1 },
  "Questions/QuestionsPanel.swift": { alert: 1 },
  "Viewer/FileViewerScreen.swift": { alert: 1 },
  "Viewer/ViewerSelection.swift": { alert: 1 },
};
/** The pages with a confirming button, by how many decide and how many are filled in. */
const confirmingPages = {
  "ConfirmSheet.swift": { decisions: 1 },
  "Devices/ConnectionPrompts.swift": { decisions: 1, forms: 2 },
  "Devices/DeviceForm.swift": { forms: 1 },
  "Devices/PairDeviceView.swift": { forms: 1 },
  "Devices/PasteView.swift": { forms: 1 },
  "Memory/MemoryScreen.swift": { forms: 1 },
  "Projects/WorkspaceDialogs.swift": { forms: 1 },
  "Projects/ProjectConfirmations.swift": { forms: 1 },
  "Projects/ProjectDialog.swift": { forms: 2 },
  "Prompts/DevicePrompts.swift": { decisions: 2 },
  "Questions/QuestionContent.swift": { forms: 1 },
  "ScheduledTasks/ScheduledTaskDetail.swift": { forms: 2 },
  "Sessions/SessionActionDialogs.swift": { forms: 1 },
  "Sessions/SessionChangeDialogs.swift": { forms: 3 },
  "Sessions/SessionDialog.swift": { forms: 1 },
  "Terminal/TerminalPanel.swift": { forms: 1 },
};

test("every confirmation and alert is entered with what it asks", () => {
  const entered = { ...screenQuestions, ...otherQuestions, ...notices };
  // Each kind with its helper that also lends the dialog to external applications.
  for (const [kind, lent] of [["confirmationDialog", "lentConfirmationDialog"], ["alert", "lentAlert"]]) {
    const expected = Object.fromEntries(
      Object.entries(entered).filter(([, counts]) => counts[kind]).map(([path, counts]) => [path, counts[kind]])
        .sort(([a], [b]) => (a < b ? -1 : 1)),
    );
    assert.deepEqual(countsOf(new RegExp(`\\.(?:${kind}|${lent})\\(`, "g")), expected);
  }
});

test("a dialog is drawn through the helpers that lend it", () => {
  // These draw their own alert and lend it themselves: its field, or what closing it does, is theirs.
  assert.deepEqual(filesMatching(/\.alert\(/), [
    features + "Devices/DeviceListView.swift",
    features + "Devices/PairDeviceView.swift",
    features + "TypeToConfirm.swift",
  ]);
  assert.deepEqual(filesMatching(/\.confirmationDialog\(/), []);
});

test("a request waits for every question of a device's screen", () => {
  // The merge question is counted by the queue it is shown from (`ScreenQuestions.showNextMerge`).
  const counted = Object.fromEntries(
    Object.keys(screenQuestions).sort((a, b) => (a < b ? -1 : 1)).map((path) => [path, 1]),
  );
  const { "ScreenQuestionViews.swift": _, ...found } = countsOf(/\.countedAsQuestion\(/g);
  assert.deepEqual(found, counted);
});

test("every page with a confirming button is entered as a decision or a form", () => {
  assert.deepEqual(
    countsOf(/placement: \.confirmationAction\b/g),
    Object.fromEntries(
      Object.entries(confirmingPages).map(([path, { decisions = 0, forms = 0 }]) => [path, decisions + forms]),
    ),
  );
  assert.deepEqual(
    Object.entries(confirmingPages).filter(([, { decisions }]) => decisions).map(([path]) => features + path),
    filesMatching(/\.decisionSheet\(/),
  );
});
