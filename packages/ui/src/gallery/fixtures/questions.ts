import { tokenMarker } from "../../composer/draftSegments";
import type { QuestionImage } from "../../protocol";
import type { Preferences } from "../../fixtures/preferences";
import type { Ui } from "../../fixtures/interact";
import { consoleOf, markdownContent, pageOf, projectOf, questionSetContent, questionSetOf, sessionOf, shellTerminalOf, snapshotState, type QuestionSpec } from "../../fixtures/builders";
import type { Scenario } from "../scenario";
import { attachmentFiles } from "./composer";

const GROUP = "Questions panel";

const console_ = consoleOf("c-q", "Main");
const project = projectOf("p-q", console_.id, "Website");

/** An image as a question carries it, a flat coloured picture of the given size (the thumbnail keeps its proportions). */
function sketch(description: string, fill: string, accent: string, width: number, height: number): QuestionImage {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" rx="${height / 12}" fill="${fill}"/><circle cx="${width * 0.22}" cy="${height / 2}" r="${height * 0.26}" fill="${accent}"/><rect x="${width * 0.42}" y="${height * 0.34}" width="${width * 0.46}" height="${height * 0.1}" rx="${height * 0.05}" fill="#fff"/><rect x="${width * 0.42}" y="${height * 0.56}" width="${width * 0.3}" height="${height * 0.1}" rx="${height * 0.05}" fill="#fff" fill-opacity=".7"/></svg>`;
  return { url: `data:image/svg+xml;base64,${btoa(svg)}`, description };
}

/** The selected project session's Files panel, docked beside the card, needs a moment to read its folder. */
const openSession = (title: string) => async (ui: Ui) => {
  await ui.press(ui.session(title));
  await ui.wait(400);
};

// A set of three decision questions, the first single choice with a description, a recommended option and option
// descriptions; the second and the third are plain, the third a multiple choice.
const retryQuestions: QuestionSpec[] = [
  {
    name: "strategy",
    label: "Which retry strategy should the sync job use?",
    description: "The job calls the billing API, which limits bursts of requests and answers 429 when it is over its quota.",
    options: [
      { value: "backoff", label: "Exponential backoff with jitter", description: "Waits twice as long after each failure, plus a random delay so jobs do not retry together.", recommended: true },
      { value: "fixed", label: "Fixed delay", description: "Waits the same time between attempts. Simple, but retries can pile up behind a slow service." },
      { value: "none", label: "No retries", description: "Fails at the first error and leaves the next run to try again." },
    ],
  },
  {
    name: "attempts",
    label: "How many attempts before giving up?",
    options: [{ value: "3", label: "3 attempts" }, { value: "5", label: "5 attempts", recommended: true }, { value: "10", label: "10 attempts" }],
  },
  {
    name: "report",
    label: "Where should repeated failures be reported?",
    multiple: true,
    options: [{ value: "log", label: "The job log" }, { value: "email", label: "An email to the owner" }, { value: "chat", label: "The team channel" }],
  },
];

const retrySession = sessionOf("s-q-retry", console_.id, project.id, "Choose the retry strategy", "idle");
const retrySet = questionSetOf("qs-retry", retrySession.id, questionSetContent(retryQuestions));

// Two questions, the first showing three pictures of different shapes.
const illustrationSession = sessionOf("s-q-images", console_.id, project.id, "Pick the empty-state illustration", "idle");
const illustrationSet = questionSetOf(
  "qs-images",
  illustrationSession.id,
  questionSetContent([
    {
      name: "illustration",
      label: "Which illustration should an empty folder show?",
      description: "Each option is a mock-up of the same Files panel with the picture in it.",
      options: [{ value: "outline", label: "Outline", recommended: true }, { value: "filled", label: "Filled" }, { value: "photo", label: "Photograph" }],
    },
    { name: "caption", label: "Should the picture have a caption?", options: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }] },
  ]),
  {
    images: {
      illustration: [
        sketch("Outline illustration", "#4f7cff", "#ffd166", 480, 300),
        sketch("Filled illustration", "#2a9d8f", "#e9c46a", 300, 300),
        sketch("Photograph of an empty folder in warm light, wide crop", "#8d5a97", "#f4a261", 640, 240),
      ],
    },
  },
);

// Two questions, the first a multiple choice with Other chosen and its written answer left empty. The second is
// unanswered: Submit on the last page finds the first fault, which is back on the first question.
const environmentSession = sessionOf("s-q-invalid", console_.id, project.id, "Decide the test environments", "idle");
const environmentSet = questionSetOf(
  "qs-invalid",
  environmentSession.id,
  questionSetContent([
    {
      name: "environments",
      label: "Which environments should the end-to-end tests cover?",
      description: "Choose every one that applies, or choose Other to name something else.",
      multiple: true,
      options: [{ value: "chrome", label: "Chrome" }, { value: "firefox", label: "Firefox" }, { value: "safari", label: "Safari" }],
    },
    { name: "when", label: "When should they run?", options: [{ value: "push", label: "On every push" }, { value: "nightly", label: "Nightly" }] },
  ]),
);

// Two questions, both answered with a note on the last, so Submit can be pressed.
const rolloutSession = sessionOf("s-q-submit", console_.id, project.id, "Plan the rollout", "idle");
const rolloutSet = questionSetOf(
  "qs-submit",
  rolloutSession.id,
  questionSetContent([
    { name: "stage", label: "Which stage goes first?", options: [{ value: "canary", label: "Canary", recommended: true }, { value: "staging", label: "Staging" }] },
    { name: "pause", label: "Pause between stages?", options: [{ value: "yes", label: "Yes, wait for approval" }, { value: "no", label: "No, continue by itself" }] },
  ]),
);

// A written answer holding a mention, an image, a file and a file that is still being attached, on the last question.
const SCRATCH = "/Users/dev/.octoboard/scratch/s-q-attach";
const LOGIN_ERROR = `${SCRATCH}/login-error.png`;
const BUILD_LOG = `${SCRATCH}/build.log`;
const attachSession = sessionOf("s-q-attach", console_.id, project.id, "Write the migration notes", "idle");
const attachSet = questionSetOf(
  "qs-attach",
  attachSession.id,
  questionSetContent([
    { name: "endpoints", label: "How should the old endpoints be retired?", options: [{ value: "remove", label: "Remove them in this release" }, { value: "deprecate", label: "Deprecate them first" }] },
    { name: "notes", label: "Which version should the notes target?", options: [{ value: "next", label: "The next minor release", recommended: true }, { value: "major", label: "The next major release" }] },
  ]),
);
const attachNote =
  "Follow the layout of " + tokenMarker({ kind: "mention", mention: "file", label: "migration.md", content: "docs/migration.md" })
  + " and the error shown in " + tokenMarker({ kind: "attachment", id: "att-shot" })
  + ", whose log is " + tokenMarker({ kind: "attachment", id: "att-log" })
  + ". The stack trace " + tokenMarker({ kind: "attachment", id: "att-trace" }) + " is on its way.";

// One session whose panel the user closed.
const closedSession = sessionOf("s-q-closed", console_.id, project.id, "Rename the config keys", "idle");
const closedSet = questionSetOf("qs-closed", closedSession.id, questionSetContent(retryQuestions.slice(0, 2)));

// A set that arrives while the Terminal panel is maximized: the session is selected and the terminal maximized first, and the
// daemon then names the set on the session's record and sends it, as it does when the agent asks.
const terminalSession = sessionOf("s-q-terminal", console_.id, project.id, "Move the build to Vite", "idle");
const arrivingSet = questionSetOf("qs-terminal", terminalSession.id, questionSetContent(retryQuestions.slice(0, 2)));
const setArrives = (ui: Ui) =>
  ui.daemonEvents(
    (state) => ({ type: "session_upserted", session: { ...state.sessions.get(terminalSession.id)!, status: "waiting_user", pending_question_set: { id: arrivingSet.id, status_beneath: "idle" } } }),
    { type: "question_set", id: null, session: terminalSession.id, question_set: arrivingSet },
  );

const floatingSession = sessionOf("s-q-floating", console_.id, project.id, "Order the release steps", "idle");
const floatingSet = questionSetOf("qs-floating", floatingSession.id, questionSetContent(retryQuestions.slice(0, 2)));

const hub = sessionOf("s-q-hub", console_.id, undefined, "Release hub", "idle", { colour: "teal" });
const hubSet = questionSetOf("qs-hub", hub.id, questionSetContent(retryQuestions.slice(0, 2)));

const failedSession = sessionOf("s-q-failed", console_.id, project.id, "Trim the dependency list", "idle");
const failedSet = questionSetOf("qs-failed", failedSession.id, questionSetContent(retryQuestions.slice(0, 1)));

const stateOf = (sessions: ReturnType<typeof sessionOf>[], extra: Partial<Parameters<typeof snapshotState>[0]> = {}) =>
  snapshotState({ consoles: [console_], projects: [project], sessions, ...extra });

const FILES_ONLY: Preferences = { panelStacks: { project: { open: ["files"], shares: {} } } };
const TERMINAL_ONLY: Preferences = { panelStacks: { project: { open: ["terminal"], shares: {} } } };
const NO_PANELS: Preferences = { panelStacks: { project: { open: [], shares: {} } } };

export const questionsScenarios: Scenario[] = [
  {
    id: "questions-card",
    group: GROUP,
    category: "normal",
    title: "Questions panel over the conversation view, Files docked beside it",
    description:
      "The agent's questions came in while this session was open, so the Questions panel opened by itself, maximized over the whole conversation view's area, while the Files panel stays docked in the column beside it. It has no Maximize button; its header shows the name, the position (1 / 3) with no arrows, and Close. In the top bar its toggle is pressed and sits immediately before the toggle that docks or floats the pane, ahead of the other panel toggles. The question reads label, then description, then its options, each with its own description; one carries a Recommended badge. The recommended option is chosen, which shows the optional note field under the options (an editor with its default placeholder and an Attach button). Paging is in the footer only: Next alone on the first page. The sidebar row shows the raised hand. At Tablet portrait (768px) or narrower there is no docked column: the step opens Files as the one floating card above the Questions panel, which stays maximized beneath it, as an arriving set leaves it. In the dark theme the answer fields (the text fields, the note's editor and the radios) sit one step lighter than the card, at rest and on hover.",
    state: stateOf([retrySession]),
    questionSets: [retrySet],
    questionDrafts: { [retrySet.id]: { values: { strategy: "backoff" } } },
    preferences: FILES_ONLY,
    steps: [openSession(retrySession.title), (ui) => ui.showPanel("files")],
  },
  {
    id: "questions-images",
    group: GROUP,
    category: "normal",
    title: "A question with several pictures, one opened",
    description:
      "The first question shows three pictures of different shapes between its description and its options, in dark gray tiles of one size with a one-line caption under each (the third is too long and fades out at the end, its full text in a tooltip on hover or focus); a tile is a button named by its caption. The first is pressed: the image dialog lies over the panel showing the picture with its zoom and pan as in the file viewer, titled by the caption. Close it to see the tiles under it.",
    state: stateOf([illustrationSession]),
    questionSets: [illustrationSet],
    preferences: FILES_ONLY,
    steps: [openSession(illustrationSession.title), (ui) => ui.press("Outline illustration")],
  },
  {
    id: "questions-submitting",
    group: GROUP,
    category: "normal",
    title: "Last page with Submit pressed, the answers being sent",
    description:
      "The second and last question is on screen with Back at the start of the footer, and Submit pressed and waiting for the daemon: it shows its busy spinner. Every field is disabled outright and drawn under the disabled veil, with nothing of the locked look of a submitted report: the radios, the note's editor with its text and its Attach button. Back is disabled too while the answers are being submitted.",
    state: stateOf([rolloutSession]),
    questionSets: [rolloutSet],
    questionDrafts: {
      [rolloutSet.id]: { values: { stage: "canary", pause: "yes", pause_note: "Wait for the on-call engineer to approve each stage." }, index: 1 },
    },
    questionSetSubmit: "pending",
    preferences: FILES_ONLY,
    steps: [openSession(rolloutSession.title), (ui) => ui.press(ui.t("questions.submit"))],
  },
  {
    id: "questions-attachments",
    group: GROUP,
    category: "normal",
    title: "A written answer with chips and a file still being attached",
    description:
      "The note of the last question holds, among its text, a mention chip of a file, an image chip, a file chip and a file chip with a small spinner, the file still being attached. Pressing an attached chip opens it in the file viewer. Submit is unavailable while a file is attaching: rest the pointer on it, or focus it, for the reason. The editor, its Attach button and the chips are the message composer's own.",
    state: stateOf([attachSession]),
    questionSets: [attachSet],
    questionDrafts: {
      [attachSet.id]: {
        values: { endpoints: "deprecate", notes: "next", notes_note: attachNote },
        attachments: {
          notes_note: [
            { id: "att-shot", name: "login-error.png", image: true, path: LOGIN_ERROR },
            { id: "att-log", name: "build.log", image: false, path: BUILD_LOG },
            { id: "att-trace", name: "stack-trace.txt", image: false },
          ],
        },
        index: 1,
      },
    },
    pathLinks: attachmentFiles(LOGIN_ERROR, BUILD_LOG),
    preferences: FILES_ONLY,
    steps: [openSession(attachSession.title)],
  },
  {
    id: "questions-closed",
    group: GROUP,
    category: "normal",
    title: "Panel closed while the questions wait",
    description:
      "The user closed the panel without answering. The Questions toggle, before the float toggle, is not pressed and carries a waving hand at its top corner, named \"Show questions panel (waiting for your answer)\"; the session's row in the sidebar and its status in the top bar still show the raised hand. The conversation view is whole and usable, with Files docked beside it. Pressing the toggle brings the panel back on the page it was on, inside an accent frame that fades out within about a second. At 768px and narrower, open Files first, which floats as one card, then press the toggle: that card closes, the Questions panel shows beneath it and focus moves into the panel.",
    state: stateOf([closedSession]),
    questionSets: [closedSet],
    preferences: { ...FILES_ONLY, closedQuestionSets: [closedSet.id] },
    steps: [openSession(closedSession.title)],
  },
  {
    id: "questions-restores-terminal",
    group: GROUP,
    category: "normal",
    title: "A set arriving while the Terminal panel is maximized",
    // Maximize needs a docked one-column group beside the rail, sidebar and 400px terminal.
    minWidth: 984,
    description:
      "The Terminal panel was maximized over the conversation view's area, and then the agent asked: the Terminal panel is restored to the column at once, and the Questions panel takes the area the terminal covered. Both toggles are pressed. Maximizing the Terminal again closes the Questions panel for this set, and the Questions toggle then carries its waving hand.",
    state: stateOf([terminalSession], { shellTerminals: [shellTerminalOf("sh-q-1", project, "zsh", 0)] }),
    preferences: TERMINAL_ONLY,
    steps: [openSession(terminalSession.title), (ui) => ui.pressInPanel("terminal", ui.t("panel.maximize")), setArrives],
  },
  {
    id: "questions-floating-group",
    group: GROUP,
    category: "normal",
    title: "The floating group drawn over the Questions panel",
    // The group floating beside a still-wide window is the point; at 768px and narrower every panel floats over the card, which is `questions-card`'s view.
    minWidth: 984,
    description:
      "The right pane is set to float, and its group is revealed over the page, as resting on its toggle does: the Files panel's card lies above the Questions panel, which stays maximized beneath it, as wide as before, and shows at the card's side. Move the pointer away and the group hides, leaving the Questions panel on the whole area.",
    state: stateOf([floatingSession]),
    questionSets: [floatingSet],
    preferences: { ...FILES_ONLY, asideDocked: false },
    steps: [openSession(floatingSession.title), (ui) => ui.showPanel("files")],
  },
  {
    id: "questions-console-session",
    group: GROUP,
    category: "normal",
    title: "A console session's Questions panel beside its Report panel",
    description:
      "A console session asks: the Questions panel covers its conversation view's area, and the Report panel, the only other panel a console session has, stays docked beside it with its page readable (at 768px and narrower it floats as one card above the Questions panel). The Questions toggle, before the float toggle, is pressed.",
    state: stateOf([hub], { pages: { [hub.id]: [pageOf("p-q-hub", hub.id, markdownContent("Two sessions finished since the last report.", "Release status"), 20)] } }),
    questionSets: [hubSet],
    steps: [(ui) => ui.press(ui.session(hub.title)), (ui) => ui.showPanel("report")],
  },
  {
    id: "questions-environments-invalid",
    group: GROUP,
    category: "exceptional",
    title: "Submit found an unanswered question and went back to it",
    description:
      "Submit was pressed on the last page. The first question is shown again, because it is the first with a fault: Other is chosen on this multiple choice and its written answer is empty, so the answer's editor is outlined in red with the required message under it, and the position reads 1 / 2. The second question is unanswered too; its own error shows when you go to it.",
    state: stateOf([environmentSession]),
    questionSets: [environmentSet],
    questionDrafts: { [environmentSet.id]: { values: { environments: ["__other__"] }, index: 1 } },
    preferences: FILES_ONLY,
    steps: [openSession(environmentSession.title), (ui) => ui.press(ui.t("questions.submit"))],
  },
  {
    id: "questions-load-failed",
    group: GROUP,
    category: "exceptional",
    title: "Questions that could not be loaded",
    description:
      "The session's record names a pending set, but reading it failed, so the panel holds the failure in place of the questions: a danger glyph, the heading, and a sentence giving the cause (the connection to the daemon is closed), with Try again as the only button; Close stays in the header. No other panel is open in the right pane here, so the Questions panel reaches the window's end.",
    state: stateOf([failedSession]),
    questionSets: [failedSet],
    questionSetError: { code: "connection_closed", params: {}, message: "The daemon control connection is closed." },
    preferences: NO_PANELS,
    steps: [(ui) => ui.press(ui.session(failedSession.title))],
  },
];
