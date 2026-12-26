import { tokenMarker } from "../../composer/draftSegments";
import type { QuestionImage } from "../../protocol";
import type { Preferences } from "../../fixtures/preferences";
import type { Ui } from "../../fixtures/interact";
import { workspaceOf, markdownContent, pageOf, projectOf, queuedMessage, questionSetContent, questionSetOf, sessionOf, shellTerminalOf, snapshotState, standingNoticeOf, type FieldsQuestionSpec, type QuestionSpec } from "../../fixtures/builders";
import type { Scenario } from "../scenario";
import { attachmentFiles } from "./composer";

const GROUP = "Questions";

const workspace_ = workspaceOf("c-q", "Main");
const project = projectOf("p-q", workspace_.id, "Website");

/** An image as a question carries it, a flat coloured picture of the given size (the thumbnail keeps its proportions). */
function sketch(description: string, fill: string, accent: string, width: number, height: number): QuestionImage {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" rx="${height / 12}" fill="${fill}"/><circle cx="${width * 0.22}" cy="${height / 2}" r="${height * 0.26}" fill="${accent}"/><rect x="${width * 0.42}" y="${height * 0.34}" width="${width * 0.46}" height="${height * 0.1}" rx="${height * 0.05}" fill="#fff"/><rect x="${width * 0.42}" y="${height * 0.56}" width="${width * 0.3}" height="${height * 0.1}" rx="${height * 0.05}" fill="#fff" fill-opacity=".7"/></svg>`;
  return { url: `data:image/svg+xml;base64,${btoa(svg)}`, description };
}

/** Selects the session whose pending set the card shows over its terminal. */
const openSession = (title: string) => (ui: Ui) => ui.press(ui.session(title));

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

const retrySession = sessionOf("s-q-retry", workspace_.id, project.id, "Choose the retry strategy", "idle");
const retrySet = questionSetOf("qs-retry", retrySession.id, questionSetContent(retryQuestions));

// One question with ten options, each with a description, to show scrolling when the window is too short for the page.
const longSession = sessionOf("s-q-long", workspace_.id, project.id, "Choose the rollout regions", "idle");
const longSet = questionSetOf(
  "qs-long",
  longSession.id,
  questionSetContent([
    {
      name: "regions",
      label: "Which regions should the rollout cover first?",
      description: "Choose every region that gets the new build in the first wave.",
      multiple: true,
      options: [
        ["us-east", "US East", "The largest region, with the most traffic."],
        ["us-west", "US West", "Shares its database with US East."],
        ["eu-west", "Europe West", "Must keep personal data inside the EU."],
        ["eu-central", "Europe Central", "Runs the billing service."],
        ["ap-south", "Asia Pacific South", "Has the longest round trip to the control plane."],
        ["ap-northeast", "Asia Pacific Northeast", "Peak traffic overlaps with US West's night."],
        ["sa-east", "South America East", "Served from one availability zone."],
        ["af-south", "Africa South", "The newest region."],
        ["me-central", "Middle East Central", "Under a regional change freeze until January."],
        ["ca-central", "Canada Central", "Read-only replica of US East."],
      ].map(([value, label, description]) => ({ value: value!, label: label!, description })),
    },
  ]),
);

// Two questions, the first showing three pictures of different shapes.
const illustrationSession = sessionOf("s-q-images", workspace_.id, project.id, "Pick the empty-state illustration", "idle");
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
        {
          ...sketch("Filled illustration", "#2a9d8f", "#e9c46a", 300, 300),
          source: { path: `${project.path}/art/filled.svg`, project: project.id, launchable: false },
        },
        sketch("Photograph of an empty folder in warm light, wide crop", "#8d5a97", "#f4a261", 640, 240),
      ],
    },
  },
);

// Two questions, the first a multiple choice with Other chosen and its written answer left empty. The second is
// unanswered: Submit on the last page finds the first fault, which is back on the first question.
const environmentSession = sessionOf("s-q-invalid", workspace_.id, project.id, "Decide the test environments", "idle");
const environmentSet = questionSetOf(
  "qs-invalid",
  environmentSession.id,
  questionSetContent([
    {
      name: "environments",
      label: "Which environments should the end-to-end tests cover?",
      description: "Choose every one that applies, or choose Other to name something else.",
      multiple: true,
      options: [{ value: "chrome", label: "Chrome", recommended: true }, { value: "firefox", label: "Firefox" }, { value: "safari", label: "Safari" }],
    },
    { name: "when", label: "When should they run?", options: [{ value: "push", label: "On every push" }, { value: "nightly", label: "Nightly" }] },
  ]),
);

// Two questions, both answered with a note on the last, so Submit can be pressed.
const rolloutSession = sessionOf("s-q-submit", workspace_.id, project.id, "Plan the rollout", "idle");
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
const attachSession = sessionOf("s-q-attach", workspace_.id, project.id, "Write the migration notes", "idle");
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

// One session whose card the user collapsed.
const collapsedSession = sessionOf("s-q-collapsed", workspace_.id, project.id, "Rename the config keys", "idle");
const collapsedSet = questionSetOf("qs-collapsed", collapsedSession.id, questionSetContent(retryQuestions.slice(0, 2)));

// A session with a standing notice, whose banner the expanded card is stacked below.
const noticeSession = sessionOf("s-q-notice", workspace_.id, project.id, "Check the lockfile", "idle", {
  standing_notices: [
    standingNoticeOf("hooks_not_received", { agent: "Claude Code" }, "Claude Code has not reported through its hooks, so the session runs as it would in a plain terminal: its status comes from what the program itself shows."),
  ],
});
const noticeSet = questionSetOf("qs-notice", noticeSession.id, questionSetContent(retryQuestions.slice(1)));

// A set that arrives while the Terminal panel is maximized: the session is selected and the terminal maximized first, and the
// daemon then names the set on the session's record and sends it, as it does when the agent asks.
const terminalSession = sessionOf("s-q-terminal", workspace_.id, project.id, "Move the build to Vite", "idle");
const arrivingSet = questionSetOf("qs-terminal", terminalSession.id, questionSetContent(retryQuestions.slice(0, 2)));
const setArrives = (ui: Ui) =>
  ui.daemonEvents(
    (state) => ({ type: "session_upserted", session: { ...state.sessions.get(terminalSession.id)!, status: "waiting_user", pending_question_set: { id: arrivingSet.id, status_beneath: "idle" } } }),
    { type: "question_set", id: null, session: terminalSession.id, question_set: arrivingSet },
  );

const hub = sessionOf("s-q-hub", workspace_.id, undefined, "Release hub", "idle", { colour: "teal" });
const hubSet = questionSetOf("qs-hub", hub.id, questionSetContent(retryQuestions.slice(0, 2)));

// A set whose question pages, between them, show every kind of field a question can hold: the first three pages the
// report form's input fields (text, text area, number, then date, time and date and time, then radio, select,
// checkboxes, toggle and slider), the last a decision among them (presets, Other, a note) and a short question after it.
// The first question carries a description and pictures, keyed by its first field.
const fieldsSession = sessionOf("s-q-fields", workspace_.id, project.id, "Prepare the 1.4.0 release", "idle");
const platforms = [{ value: "macos", label: "macOS", recommended: true }, { value: "windows", label: "Windows", recommended: true }, { value: "linux", label: "Linux", recommended: true }];
const fieldQuestions: Array<QuestionSpec | FieldsQuestionSpec> = [
  {
    title: "Describe the release",
    description: "The candidate passed its checks. **Name the version** and say what changed; the pictures show the dashboard as it looks now.\n\nThe notes go into the changelog as written.",
    fields: [
      { type: "text", name: "version", label: "Version", description: "The version the tag is cut as.", default: "1.4.0", placeholder: "1.4.0", required: true },
      { type: "textarea", name: "summary", label: "What changed?", description: "Mention anything users will notice.", rows: 4 },
      { type: "number", name: "retries", label: "Retries", description: "Between 0 and 10.", default: 3, min: 0, max: 10 },
    ],
  },
  {
    title: "Schedule the rollout",
    description: "Dates and times are in the local time zone.",
    fields: [
      { type: "date", name: "freeze", label: "Code freeze", description: "From the 8th to the 23rd of December.", default: "2026-12-15", min: "2026-12-08", max: "2026-12-23" },
      { type: "time", name: "window", label: "Daily window", default: "09:30" },
      { type: "datetime", name: "launch", label: "Launch", default: "2026-12-17T10:00" },
    ],
  },
  {
    title: "Choose how to ship",
    fields: [
      { type: "radio", name: "channel", label: "Channel", description: "Where the build is published first.", default: "beta", options: [{ value: "stable", label: "Stable", recommended: true }, { value: "beta", label: "Beta" }] },
      { type: "select", name: "region", label: "Region", placeholder: "Choose an option", options: [{ value: "eu", label: "Europe" }, { value: "us", label: "United States" }, { value: "ap", label: "Asia Pacific" }] },
      { type: "checkboxes", name: "platforms", label: "Platforms", description: "Choose one or two.", options: platforms, min_selected: 1, max_selected: 2 },
      { type: "toggle", name: "notify", label: "Notify subscribers", default: true },
      { type: "slider", name: "rollout", label: "Rollout", description: "Share of users reached first.", min: 0, max: 100, step: 5, default: 25 },
    ],
  },
  {
    title: "Plan the rollback",
    description: "Decide what happens if the release has to be pulled.",
    fields: [
      {
        type: "choice",
        name: "rollback",
        label: "How should a rollback be done?",
        description: "The previous build stays available for a week.",
        options: [
          { value: "automatic", label: "Automatically", description: "Roll back as soon as the error rate passes its limit.", recommended: true },
          { value: "manual", label: "By hand", description: "An engineer decides when to roll back." },
        ],
      },
      { type: "text", name: "contact", label: "On-call contact" },
      { type: "textarea", name: "instructions", label: "Rollback instructions", rows: 2 },
    ],
  },
  { name: "announce", label: "Should the release be announced?", options: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }] },
];
const fieldsSet = questionSetOf("qs-fields", fieldsSession.id, questionSetContent(fieldQuestions), {
  images: {
    version: [
      sketch("Dashboard before the release", "#4f7cff", "#ffd166", 480, 300),
      sketch("Dashboard after the release", "#2a9d8f", "#e9c46a", 480, 300),
    ],
  },
});

// Three questions in which later parts wait for an answer: a field under the first, and a whole question after the
// second. Nothing is chosen yet.
const conditionSession = sessionOf("s-q-conditions", workspace_.id, project.id, "Deploy the search index", "idle");
const conditionSet = questionSetOf(
  "qs-conditions",
  conditionSession.id,
  questionSetContent([
    {
      title: "Where should it go?",
      fields: [
        { type: "radio", name: "target", label: "Target", options: [{ value: "staging", label: "Staging" }, { value: "production", label: "Production" }] },
        { type: "text", name: "approver", label: "Approver", description: "Who signs off on a production deploy.", required: true, visible_when: { field: "target", equals: "production" } },
      ],
    },
    { name: "region", label: "Which region first?", options: [{ value: "eu", label: "Europe", recommended: true }, { value: "us", label: "United States" }] },
    {
      name: "rollback",
      label: "How should a production deploy roll back?",
      visible_when: { field: "target", equals: "production" },
      options: [{ value: "auto", label: "Automatically", recommended: true }, { value: "manual", label: "By hand" }],
    },
  ]),
);

// Texts written with the inline marks and lists every description takes: the short question's description in paragraphs with
// bold headings, one with lists, and an option's; then the labels and descriptions of the other fields.
const markdownSession = sessionOf("s-q-markdown", workspace_.id, project.id, "检查提交前的误报", "idle");
const markdownSet = questionSetOf(
  "qs-markdown",
  markdownSession.id,
  questionSetContent([
    {
      name: "check",
      label: "要不要在 **提交前** 加一道检查？",
      description: "**会拦下什么：** 含有密钥、令牌的文件，以及超过 `5 MB` 的二进制文件。\n\n**可能误报：**测试用的假密钥也会被拦下，需要在 `.scanignore` 里逐条放行；文件名如 snake_case.ts 和 *.lock 不受影响。\n\n**关掉的办法：** 随时可以在设置里停用，详见[说明文档](https://example.com/docs)。",
      options: [
        { value: "on", label: "**加上**，并拦截提交", description: "每次提交多等约 *2 秒*，~~不能跳过~~ 可以用 `--allow` 跳过。", recommended: true },
        { value: "warn", label: "只提示，不拦截", description: "适合刚接入的项目：\n- 提交照常完成\n- 问题列在终端里，**由你决定**改不改，说明较长时会折行，折行后的文字与上一行的文字对齐\n  - 同一个文件只提示一次" },
      ],
    },
    {
      name: "steps",
      label: "按这个顺序上线可以吗？",
      description: "**上线步骤：**\n1. 先在预发布环境跑一遍完整测试，确认没有新的失败，再把结果贴到发布记录里，方便之后回查\n2. 灰度 `10%` 的用户\n   - 观察错误率\n   - 观察响应时间\n3. 全量发布\n\n**不会改动的部分：**\n- 数据库结构\n- 已有的接口",
      options: [{ value: "yes", label: "可以", recommended: true }, { value: "no", label: "换个顺序" }],
    },
    {
      title: "填写 **发布信息**",
      fields: [
        { type: "text", name: "version", label: "**版本号**", description: "写成 `1.4.0` 这样的格式。\n不要带 **v**。" },
        { type: "select", name: "region", label: "**首发**地区", placeholder: "选择地区", options: [{ value: "eu", label: "欧洲（**推荐**）" }, { value: "us", label: "美国" }], default: "eu" },
        { type: "toggle", name: "notify", label: "**通知**订阅者", description: "只发给 *已验证* 的邮箱。", default: true },
        { type: "slider", name: "rollout", label: "首批 `rollout` 比例", min: 0, max: 100, step: 5, default: 25 },
      ],
    },
  ]),
);

// Descriptions with the blocks of a whole Markdown document: a short question's with a table wider than a narrow window, a
// field's with a small and a wide one, and one with headings, a quote, code and a task list.
const tableSession = sessionOf("s-q-table", workspace_.id, project.id, "选择迁移方案", "idle");
const tableSet = questionSetOf(
  "qs-table",
  tableSession.id,
  questionSetContent([
    {
      name: "plan",
      label: "用哪个方案迁移订单表？",
      description: "三个方案都在预发布环境跑过，数据量与线上相同：\n\n| 方案 | 停机时间 | 回滚 | 主要风险 | 需要的改动 |\n|---|---:|---|---|---|\n| **双写** | 0 分钟 | 随时可以 | 两边数据短时间不一致 | 改动 `OrderWriter` 和两个定时任务 |\n| 停机迁移 | 约 25 分钟 | 用备份恢复 | 超时后要重来 | 只改连接配置 |\n| 只读切换 | 约 5 分钟 | 切回旧库 | 期间不能下单 | 需要前端配合显示提示 |\n\n时间按 *120 万* 行估算，详见[测试记录](https://example.com/run)。",
      options: [
        { value: "dual", label: "双写", description: "不停机，改动最多。", recommended: true },
        { value: "stop", label: "停机迁移", description: "最简单，要提前通知用户。" },
      ],
    },
    {
      title: "填写切换参数",
      description: "按下表填写，**单位是毫秒**。\n没有把握时保留默认值。",
      fields: [
        { type: "number", name: "timeout", label: "超时", description: "各环境现在的值：\n\n| 环境 | 超时 |\n|---|---:|\n| 预发布 | 3000 |\n| 线上 | 5000 |\n\n超过 10000 会触发告警。", default: 5000 },
        { type: "radio", name: "window", label: "切换时段", description: "| 时段 | 平均订单 | 值班 | 能否回滚 | 备注 |\n|---|---:|---|---|---|\n| 凌晨 | 12 / 分 | 有 | 可以 | 与每日备份错开 |\n| 中午 | 480 / 分 | 有 | 需要审批 | 高峰，不建议 |", options: [{ value: "night", label: "凌晨", recommended: true }, { value: "noon", label: "中午" }] },
      ],
    },
    {
      name: "script",
      label: "可以执行这份脚本吗？",
      description: "# 会做什么\n先建新索引，再删旧索引。\n\n## 影响\n- 写入会变慢约 10%\n- 查询不受影响\n\n> 上次在线上执行用了 **8 分钟**，没有报错。\n\n```sql\nCREATE INDEX idx_orders_paid ON orders (paid_at);\nDROP INDEX idx_orders_old ON orders;\n```\n\n---\n\n- [x] 已备份\n- [ ] 已通知值班",
      options: [{ value: "yes", label: "可以", recommended: true }, { value: "no", label: "先不执行" }],
    },
  ]),
);

const failedSession = sessionOf("s-q-failed", workspace_.id, project.id, "Trim the dependency list", "idle");
const failedSet = questionSetOf("qs-failed", failedSession.id, questionSetContent(retryQuestions.slice(0, 1)));

const stateOf = (sessions: ReturnType<typeof sessionOf>[], extra: Partial<Parameters<typeof snapshotState>[0]> = {}) =>
  snapshotState({ workspaces: [workspace_], projects: [project], sessions, ...extra });

const TERMINAL_ONLY: Preferences = { panelStacks: { project: { open: ["terminal"], shares: {} } } };
// No panel beside the conversation: the card spans the terminal's width.
const NO_PANELS: Preferences = { panelStacks: { project: { open: [], shares: {} } } };
// The same with the message composer on, which the card may cover: for the scenarios that show the card's place.
const WITH_COMPOSER: Preferences = { ...NO_PANELS, sessionComposer: true };

export const questionsScenarios: Scenario[] = [
  {
    id: "questions-card",
    group: GROUP,
    category: "normal",
    title: "The Questions card over the top of the terminal",
    description:
      "The Questions card floats at the top of the conversation view, inset from the terminal's edges. It opens at the first page's full content height, over the terminal's input, and may cover the message composer too: at a preview height of 900 the composer is clear below the card, and at 700 the card covers its editor, still with no scrollbar. At 700, click in the card, then press F6 until the composer's editor has focus: the card shrinks to end 10 px above the composer (4 px at 768 px and narrower) and its content scrolls. Click the card again: it grows back. A height you dragged the grip to stays when the composer takes focus. The header shows the name, the position (1 / 3) with no arrows, and Collapse questions; there is no Questions toggle in the top bar, and the card is not a panel, so the other panels open beside it as usual. A short question like this one draws its text once, as the page heading (the same style as a general question's title), then its description in the muted text colour, one step quieter than the heading, then its options, each with its own description; the recommended retry strategy is selected from the start, with its badge and an optional note field below the options. Go to the next page to see 5 attempts selected even though it comes second. Paging is in the footer only: Next alone on the first page. The sidebar row shows the raised hand. The card is on the sidebar's colour, as every panel card is; the radios keep their outline on it in both themes. Right-click the heading for Select all, then select part of the description and open the menu again for Copy, Quote and Select all. Quote appends a block quote to the note, not to the message composer, and focuses it.",
    state: stateOf([retrySession]),
    questionSets: [retrySet],
    preferences: WITH_COMPOSER,
    steps: [openSession(retrySession.title)],
  },
  {
    id: "questions-card-scrolling",
    group: GROUP,
    category: "normal",
    title: "A long page scrolling inside the card in a short window",
    description:
      "At a preview height of 1050 the card opens with all ten options and no scrollbar, ending just above the composer; drag its bottom grip down over the composer. Choose the Short height to see it open over the composer at its maximum, 10 px above the bottom of the window (4 px at 768 px and narrower), with its content scrolling: check the edge fades, scrollbar and fixed header and footer through all ten options. Check that moving focus into the card keeps its height. Drag the grip up and back down: it stops at the same maximum. With the grip focused, try Up and Down to resize, Home for the minimum height and End for the maximum. Double-click the grip to restore automatic sizing.",
    state: stateOf([longSession]),
    questionSets: [longSet],
    preferences: WITH_COMPOSER,
    steps: [openSession(longSession.title)],
  },
  {
    id: "questions-images",
    group: GROUP,
    category: "normal",
    title: "A question with several pictures, one opened",
    description:
      "The first question is a short question: its text is the page heading, followed by its muted description, then three pictures of different shapes, then its options. The pictures are in dark gray tiles of one size with a one-line caption under each (the third is too long and fades out at the end, its full text in a tooltip on hover or focus); a tile is a button named by its caption. The second is pressed: the image dialog lies over the card showing the picture with its zoom and pan as in the file viewer, titled by the caption, with Previous and Next buttons beside its name (both enabled, since the picture has one on each side), and Left and Right step through the three as the file viewer steps through files; the first and the last disable their end. Only the second picture shows a source path and actions to copy the path, reveal the file and open it. The format, dimensions and size follow the picture on every step. Close the dialog to see the tiles under it.",
    hostActions: true,
    state: stateOf([illustrationSession]),
    questionSets: [illustrationSet],
    preferences: NO_PANELS,
    steps: [openSession(illustrationSession.title), (ui) => ui.press("Filled illustration")],
  },
  {
    id: "questions-submitting",
    group: GROUP,
    category: "normal",
    title: "Last page with Submit pressed, the answers being sent",
    description:
      "The second and last question is on screen with Back at the start of the footer, and Submit pressed and waiting for the daemon: it shows its busy spinner. Every field is disabled outright and drawn under the disabled veil, with nothing of the locked look of a submitted report: the radios, the note's editor with its text and its Attach button. Back is disabled too while the answers are being submitted. Select the heading and right-click it. The menu offers Copy and Select all while the editor is disabled.",
    state: stateOf([rolloutSession]),
    questionSets: [rolloutSet],
    questionDrafts: {
      [rolloutSet.id]: { values: { pause: "yes", pause_note: "Wait for the on-call engineer to approve each stage." }, index: 1 },
    },
    questionSetSubmit: "pending",
    preferences: NO_PANELS,
    steps: [openSession(rolloutSession.title), (ui) => ui.press(ui.t("questions.submit"))],
  },
  {
    id: "questions-attachments",
    group: GROUP,
    category: "normal",
    title: "A written answer with chips and a file still being attached",
    description:
      "The note of the last question holds, among its text, a mention chip of a file, an image chip, a file chip and a file chip with a small spinner, the file still being attached. Pressing an attached chip opens it in the file viewer. Submit is unavailable while a file is attaching: rest the pointer on it, or focus it, for the reason. The editor, its Attach files button, written out with its label, and the chips are the message composer's own.",
    state: stateOf([attachSession]),
    questionSets: [attachSet],
    questionDrafts: {
      [attachSet.id]: {
        values: { endpoints: "deprecate", notes_note: attachNote },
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
    preferences: NO_PANELS,
    steps: [openSession(attachSession.title)],
  },
  {
    id: "questions-fields",
    group: GROUP,
    category: "normal",
    title: "A set whose questions hold every kind of field",
    description:
      "Five questions, paged with Next. The first has a title, a Markdown description, two pictures and then its fields (text, text area, number); the second date, time and date and time; the third radio, select, checkboxes, toggle and slider. Beta is the explicit default even though Stable is recommended. All three platforms are recommended, but only the first two start checked because the limit is two. The fourth page shows a decision with its recommended rollback selected and its optional note visible, followed by the on-call contact and rollback instructions; the fifth is a short question, one decision with no title, whose text is the page heading. Look at each field's label, description, spacing and width under the question's title, description and pictures; check that the first question's Markdown description, like the second and the fourth's, reads in the muted text colour, one step quieter than the title, while a field's own description (Version, Retries, the rollback decision) keeps its usual colour; and that every field sits on the card's sidebar colour, as on every panel card, each with a clear outline in both themes except the rich-text answer field in dark, whose border has no visible edge on the card and which reads by its darker fill. The Version input keeps its editing menu. On page two, select the heading and press Shift+F10 for Copy and Select all. On page four, Quote initially writes to the note. Focus the rollback instructions, then quote part of the heading again to append it there.",
    state: stateOf([fieldsSession]),
    questionSets: [fieldsSet],
    preferences: NO_PANELS,
    steps: [openSession(fieldsSession.title)],
  },
  {
    id: "questions-text-markdown",
    group: GROUP,
    category: "normal",
    title: "Texts with bold, code, links and lists in a question",
    description:
      "Every text an agent writes draws its bold, italic, strikethrough, inline code and links in place, with no asterisks or backticks left on screen, at the size of the text around it. The lines of a description stand closer than the parts of the question, and a small gap stands only where a blank line was written, between paragraphs and around a list alike. The first question's description is three paragraphs, each opening with bold words, the second with no space after them; snake_case.ts and *.lock keep their characters. The link opens the browser. The second option's description holds a list with one nested in it, whose wrapped line starts under the item's text. Next shows a description with a numbered list, bullets nested in it and a second bulleted list; the third question has marks in its title, in the labels of a text field, a select, a switch and a slider, and in the select's options.",
    state: stateOf([markdownSession]),
    questionSets: [markdownSet],
    preferences: NO_PANELS,
    steps: [openSession(markdownSession.title)],
  },
  {
    id: "questions-description-table",
    group: GROUP,
    category: "normal",
    title: "Descriptions with tables, headings, a quote and code",
    description:
      "The first question, in the short form, is described by a table of five columns between two paragraphs. The table is never wider than the card: in a narrow window it scrolls sideways inside it, with a fade at the edge that has more, while the text around it stays, and Tab reaches it. Next shows a table of two columns under a number field and a wide one between a radio group's label and its options, at the size of a field's description; Left and Right scroll the wide one without changing the option. The last has two headings, no larger than the text and bold, bullets, a quote, highlighted code, a rule and a task list whose boxes cannot be pressed. A gap stands only at a blank line or beside such a block. The same holds in the dark theme.",
    state: stateOf([tableSession]),
    questionSets: [tableSet],
    preferences: NO_PANELS,
    steps: [openSession(tableSession.title)],
  },
  {
    id: "questions-date-calendar",
    group: GROUP,
    category: "normal",
    title: "Date field with its calendar open",
    description:
      "The calendar button of Code freeze, on the second question, was pressed: its popover opens over the Questions card on the floating surface, on December 2026, with the 15th marked as selected. The question asks for a day from the 8th to the 23rd: the days before and after are greyed out and struck through and cannot be picked, though the field itself takes a day typed outside the range, and both month arrows are disabled since the whole range lies in this month. The arrows show no tooltip while disabled.",
    state: stateOf([fieldsSession]),
    questionSets: [fieldsSet],
    questionDrafts: { [fieldsSet.id]: { values: {}, index: 1 } },
    preferences: NO_PANELS,
    steps: [openSession(fieldsSession.title), (ui) => ui.press(ui.t("calendar.open"))],
  },
  {
    id: "questions-conditions",
    group: GROUP,
    category: "normal",
    title: "A field and a question that wait for an answer",
    description:
      "The first question shows only its Target radios, with neither selected and no Approver field under them, and the position reads 1 / 2 because the third question, about rolling back a production deploy, is skipped. Press Production: the Approver field appears under the radios and the position reads 1 / 3; press Staging again and both go. Next reaches the rollback question only while Production is chosen. The second and the rollback question are short questions: their text is the page heading, with the options straight under it.",
    state: stateOf([conditionSession]),
    questionSets: [conditionSet],
    preferences: NO_PANELS,
    steps: [openSession(conditionSession.title)],
  },
  {
    id: "questions-collapsed",
    group: GROUP,
    category: "normal",
    title: "Questions collapsed into the banner",
    description:
      "The user collapsed the card without answering: the top of the terminal holds one compact bar, \"2 unanswered questions\" with a Show questions button, and the terminal's output and the composer are clear beneath it. The session's row in the sidebar and its status in the top bar still show the raised hand. Show questions expands the card again, inside an accent frame that fades out within about a second, on the page it was on.",
    state: stateOf([collapsedSession]),
    questionSets: [collapsedSet],
    preferences: { ...WITH_COMPOSER, collapsedQuestionSets: [collapsedSet.id] },
    steps: [openSession(collapsedSession.title)],
  },
  {
    id: "questions-below-notice",
    group: GROUP,
    category: "normal",
    title: "The Questions card with the other top bars stacked below it",
    description:
      "The card starts level with the panel cards. A standing notice with a dismiss button and the message queue line sit below it. At a preview height of 600 or less, the card's content scrolls to leave space for both bars, with 10 px below the lower one (4 px at 768 px and narrower). Drag its bottom grip as far down as it goes and check that both bars stay visible at their full height. Dismiss the notice to move the queue line up under the card.",
    state: stateOf([noticeSession], { messageQueues: { [noticeSession.id]: [queuedMessage({ id: "q-notice-1", text: "Then regenerate the lockfile." }), queuedMessage({ id: "q-notice-2", text: "Run the test suite afterwards.", mode: "manual" })] } }),
    questionSets: [noticeSet],
    preferences: { ...NO_PANELS, sessionComposer: false },
    steps: [openSession(noticeSession.title)],
  },
  {
    id: "questions-restores-terminal",
    group: GROUP,
    category: "normal",
    title: "A set arriving while the Terminal panel is maximized",
    // Maximize needs a docked one-column group beside the rail, sidebar and 400px terminal.
    minWidth: 984,
    description:
      "The Terminal panel was maximized over the conversation view's area, and then the agent asked: the Terminal panel is restored to the column at once, and the Questions card floats over the top of the conversation view's terminal, which the maximized panel had covered. Maximizing the Terminal panel again is allowed and covers the card with it; restoring it brings the card back, still expanded.",
    state: stateOf([terminalSession], { shellTerminals: [shellTerminalOf("sh-q-1", project, "zsh", 0)] }),
    preferences: TERMINAL_ONLY,
    steps: [openSession(terminalSession.title), (ui) => ui.pressInPanel("terminal", ui.t("panel.maximize")), setArrives],
  },
  {
    id: "questions-hub-session",
    group: GROUP,
    category: "normal",
    title: "A hub session's Questions card beside its Report panel",
    description:
      "In a wide window, the Questions card and the docked Report card start at the same height, with a 10 px gap between them. At 768 px and narrower, the Report card floats over the conversation area and covers the Questions card. In a wide window at a preview height of 700 the card covers the message composer's editor: select words of the report, right-click them and choose Quote. The card collapses into its banner and the composer, focused, holds the words as a block quote.",
    state: stateOf([hub], { pages: { [hub.id]: [pageOf("p-q-hub", hub.id, markdownContent("Two sessions finished since the last report.", "Release status"), 20)] } }),
    questionSets: [hubSet],
    preferences: { sessionComposer: true },
    steps: [(ui) => ui.press(ui.session(hub.title)), (ui) => ui.showPanel("report")],
  },
  {
    id: "questions-environments-invalid",
    group: GROUP,
    category: "exceptional",
    title: "Submit found an unanswered question and went back to it",
    description:
      "Submit was pressed on the last page. The first question is shown again, because it is the first with a fault: Other replaces the recommended browser on this multiple choice and its written answer is empty, so the answer's editor is outlined in red with the required message under it, and the position reads 1 / 2. The second question is unanswered too; its own error shows when you go to it.",
    state: stateOf([environmentSession]),
    questionSets: [environmentSet],
    questionDrafts: { [environmentSet.id]: { values: { environments: ["__other__"] }, index: 1 } },
    preferences: NO_PANELS,
    steps: [openSession(environmentSession.title), (ui) => ui.press(ui.t("questions.submit"))],
  },
  {
    id: "questions-load-failed",
    group: GROUP,
    category: "exceptional",
    title: "Questions that could not be loaded",
    description:
      "The session's record names a pending set, but reading it failed, so the card holds the failure in place of the questions: a danger glyph, the heading, and a sentence giving the cause (the connection to the daemon is closed), with Try again as the only button; Collapse questions stays in the header.",
    state: stateOf([failedSession]),
    questionSets: [failedSet],
    questionSetError: { code: "connection_closed", params: {}, message: "The daemon control connection is closed." },
    preferences: NO_PANELS,
    steps: [(ui) => ui.press(ui.session(failedSession.title))],
  },
];
