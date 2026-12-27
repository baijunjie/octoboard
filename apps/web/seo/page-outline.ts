import { docsPages } from "./site-seo.ts";

// Sections the homepage, the privacy page, and the agent Markdown all walk.
// Adding a visible section means adding it here; the pages iterate these lists.

export const featureGroups = [
  { id: "feature-collaboration", key: "featureCollaborationTitle", icon: "tree-structure", features: [
    "crossProjectWork", "nativeProjectSessions", "sessionIntervention",
  ] },
  { id: "feature-decisions", key: "featureDecisionsTitle", icon: "chat-circle-dots", features: [
    "questions", "reports", "messageComposer",
  ] },
  { id: "feature-projects", key: "featureProjectsTitle", icon: "terminal-window", features: [
    "parallel", "reviewChanges", "processMonitoring",
  ] },
  { id: "feature-context", key: "featureContextTitle", icon: "chat-circle-dots", features: [
    "sharedMemory", "freshSession", "agentHandoff", "openAgentApp",
  ] },
  { id: "feature-accounts", key: "featureAccountsTitle", icon: "terminal-window", features: [
    "managedAccounts", "accountContinuity", "quotaScheduling", "usageMonitor", "startUsageWindows", "sharedConfiguration",
  ] },
  { id: "feature-automation", key: "featureAutomationTitle", icon: "plugs-connected", features: [
    "workspaceExtensions", "scheduledTasks", "keepAwake",
  ] },
] as const;

export const previewScenarios = [
  { id: "questions", label: "questionsFeatureTitle" },
  { id: "reports", label: "reportsFeatureTitle" },
  { id: "collaboration", label: "navHow" },
  { id: "overview", label: "previewScenarioOverview" },
  { id: "parallel", label: "parallelFeatureTitle" },
  { id: "changes", label: "previewScenarioChanges" },
  { id: "focus", label: "previewScenarioFocus" },
] as const;

export const homeFeatures = featureGroups.flatMap((group) => group.features.map((key) => ({ key })));

export const homeSections = [
  { id: "overview", key: "navOverview" },
  { id: "how-it-works", key: "navHow" },
  { id: "product-preview", key: "previewEyebrow" },
  { id: "benefits", key: "navFeatures" },
  { id: "remote-connections", key: "remoteEyebrow" },
  { id: "developer-intent", key: "developerEyebrow" },
  { id: "local-workspace", key: "localEyebrow" },
  { id: "platforms", key: "platformsTitle" },
  { id: "questions", key: "navFaq" },
  { id: "download", key: "downloadCta" },
] as const;

export const homeSteps = ["One", "Two", "Three"] as const;

// The docs page that "Read the setup guide" opens from the homepage, that "Read how to connect over SSH" opens from the
// download page, and that the former remote connections addresses lead to.
export const remoteGuidePage = docsPages.remoteConnections;

export const developerSections = ["Shift", "Context", "Quality"] as const;

export const homeQuestions = [
  "Setup",
  "DataFlow",
  "Subagents",
  "Providers",
  "Participation",
  "SetupCosts",
  "RemoteHosts",
  "ParallelWork",
  "CliResume",
] as const;

export function homeQuestionAnswerKey(question: typeof homeQuestions[number]): string {
  if (question === "Subagents") return "faqProjectIsolationAnswer";
  if (question === "Providers") return "faqAgentChoiceAnswer";
  return `faq${question}Answer`;
}

export const availablePlatforms = [
  { name: "macOS", icon: "apple-logo", status: "platformsDesktopStatus" },
  { name: "Windows", icon: "windows-logo", status: "platformsDesktopStatus" },
  { name: "Linux", icon: "linux-logo", status: "platformsServerStatus" },
  { name: "iOS", icon: "apple-logo", status: "platformsIosStatus" },
] as const;

export const plannedPlatforms = [
  { name: "Android", icon: "android-logo", status: "remoteBadge" },
] as const;

// Names shown beside the mascot. They are product names, not translated labels.
// icon is the agent's key in `AGENT_MARKS` (`@octoboard/ui/agent-marks`).
export const heroAgents = [
  { name: "Claude Code", icon: "claude" },
  { name: "Codex", icon: "codex" },
  { name: "Grok Build", icon: "grok" },
  { name: "Antigravity CLI", icon: "antigravity" },
  { name: "GitHub Copilot CLI", icon: "copilot" },
  { name: "OpenCode", icon: "opencode" },
  { name: "Qwen Code", icon: "qwen" },
  { name: "Pi", icon: "pi" },
] as const;

// The illustrative workflow in WorkflowDemo.vue. Paths and agent names are
// example content, not a live session.
export const workflowProjects = [
  { key: "Admin", agent: "Codex", icon: "codex", path: "apps/admin-web" },
  {
    key: "Merchant",
    agent: "Claude Code",
    icon: "claude",
    path: "apps/merchant-web",
  },
  {
    key: "Customer",
    agent: "Grok Build",
    icon: "grok",
    path: "apps/customer-web",
  },
  { key: "Server", agent: "Codex", icon: "codex", path: "services/orders" },
  { key: "Mobile", agent: "Claude Code", icon: "claude", path: "apps/mobile" },
  { key: "Tablet", agent: "Grok Build", icon: "grok", path: "apps/waiter-pad" },
  { key: "Pos", agent: "Codex", icon: "codex", path: "apps/cashier-pos" },
  {
    key: "Kitchen",
    agent: "Claude Code",
    icon: "claude",
    path: "apps/kitchen-display",
  },
] as const;

// The constellation and its readable copy describe the same participating repositories.
export const workflowNodes = workflowProjects.map((project) => ({
  project,
  path: project.path,
}));

export const privacySections = [
  "Local",
  "RemoteHosts",
  "Mobile",
  "Direct",
  "Push",
  "Retention",
  "Agents",
  "Sharing",
  "Website",
  "Contact",
] as const;

export function privacyValues(language: string) {
  const numbers = new Intl.NumberFormat(language);
  return {
    directHost: "direct.octoboard.dev",
    host: "push.octoboard.dev",
    days: numbers.format(30),
    recoveryDays: numbers.format(30),
    hours: numbers.format(24),
    minutes: numbers.format(10),
  };
}

export const githubPrivacyUrl =
  "https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement";
