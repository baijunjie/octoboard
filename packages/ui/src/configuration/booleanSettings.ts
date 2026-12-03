import type { PlainMessageKey } from "../i18n/catalog";
import type { DocumentAgentSettings, DocumentSettings, Settings } from "../protocol";
import type { ClientSettings } from "./clientSettings";

/** The fields of `T` that are a switch, picked by their type so a setting of another kind cannot be listed below. A
 * field a document from an older build may lack is optional and still a switch; the ones in `Held` are not the
 * daemon's. */
type SwitchFields<T, Held extends PropertyKey = never> = { [K in keyof T]-?: K extends Held ? never : NonNullable<T[K]> extends boolean ? K : never }[keyof T];

/** The application settings of a document that are a switch the daemon holds: those only the client holds
 * (`ClientSettings`) are carried beside them and not listed here. */
export type ApplicationBooleanField = SwitchFields<DocumentSettings, keyof ClientSettings>;

/** The settings of the Agent accounts section, which travel with the accounts, that are a switch. */
export type AgentBooleanField = SwitchFields<DocumentAgentSettings>;

/** The fields named that are a switch of the daemon's settings and not carried by a configuration document, so a name
 * the daemon does not hold, or one a document carries, fails to compile. */
type Untravelled<K extends Exclude<SwitchFields<Settings>, keyof DocumentSettings>> = K;

/** The application settings that are a switch the daemon holds but a configuration document does not carry: whether
 * Octoboard's memory is on, which the daemon keeps to the machine it runs on, and which sessions and outcomes of a
 * scheduled task's run raise a notification, which belong to the Notifications section. No import card lists them. */
export type UntravelledBooleanField = Untravelled<"memory_enabled" | "notify_session_waiting" | "notify_scheduled_task_failed" | "notify_scheduled_task_condition_not_met" | "notify_scheduled_task_started">;

export type BooleanField = ApplicationBooleanField | AgentBooleanField | UntravelledBooleanField;

/** The Settings dialog sections a switch is shown in: the four of the application settings that travel, Memory and
 * Notifications, whose switches do not, and the Agent accounts section, whose settings travel with the accounts. */
export type SwitchSection = "general" | "git" | "agentBehavior" | "cleanup" | "memory" | "notifications" | "agentAccounts";

/** One daemon setting that is a switch: its field (see `Settings.<field>` in protocol.generated.ts for what it
 * does), the Settings dialog section it is shown in and its place among that section's lines, the name and the two
 * descriptions the settings page gives it, the help tip some carry and what turning it on means in the import cards.
 * The keys are listed, not derived: their prefixes are irregular. */
export interface BooleanSetting<F extends BooleanField = BooleanField> {
  field: F;
  section: SwitchSection;
  /** The place among the switches of its section, from 1. */
  order: number;
  label: PlainMessageKey;
  description: { on: PlainMessageKey; off: PlainMessageKey };
  /** The help tip that ends the label's line: its accessible name and its text. */
  help?: { label: PlainMessageKey; text: PlainMessageKey };
  /** What turning it on means in the import cards; `null` for a setting whose line says no more than "turns on", and for
   * one a configuration document does not carry (`UntravelledBooleanField`), which no import card shows. */
  consequence: PlainMessageKey | null;
}

/** The entry of one switch, whose section is fixed by what kind of setting it is: an Agent accounts setting is shown
 * in that section, an application setting in one of the others. */
type Copy<F extends BooleanField> = Omit<BooleanSetting<F>, "field" | "section"> & {
  section: F extends AgentBooleanField ? "agentAccounts" : Exclude<SwitchSection, "agentAccounts">;
};

/** The copy and the place of each switch, complete by type: a boolean setting added to `DocumentSettings` or
 * `DocumentAgentSettings` fails to compile until it has an entry, which gives it its section and so its group below.
 * The settings page, the import review and the import result all render a switch from its entry, drawn by
 * `DaemonSwitchSetting`, never by a switch of its own; its `consequence` is a
 * `configuration.import.settings.consequence.<name>` message in every catalog. */
const COPY: { [F in BooleanField]: Copy<F> } = {
  auto_close_idle_shell_terminals: {
    section: "general",
    order: 3,
    label: "settings.closeIdleTerminals.label",
    description: { on: "settings.closeIdleTerminals.description.on", off: "settings.closeIdleTerminals.description.off" },
    consequence: "configuration.import.settings.consequence.closeIdleTerminals",
  },
  keep_awake: {
    section: "general",
    order: 2,
    label: "settings.keepAwake.label",
    description: { on: "settings.keepAwake.description.on", off: "settings.keepAwake.description.off" },
    consequence: null,
  },
  auto_pull_repositories: {
    section: "git",
    order: 1,
    label: "settings.git.autoPull.label",
    description: { on: "settings.git.autoPull.description.on", off: "settings.git.autoPull.description.off" },
    help: { label: "settings.git.autoPull.help", text: "settings.git.autoPull.remoteCheck" },
    consequence: "configuration.import.settings.consequence.autoPull",
  },
  resume_sessions_on_start: {
    section: "general",
    order: 1,
    label: "settings.resumeOnStart.label",
    description: { on: "settings.resumeOnStart.description.on", off: "settings.resumeOnStart.description.off" },
    consequence: "configuration.import.settings.consequence.resumeOnStart",
  },
  auto_delete_unresumable_archives: {
    section: "cleanup",
    order: 1,
    label: "settings.archiveCleanup.label",
    description: { on: "settings.archiveCleanup.description.on", off: "settings.archiveCleanup.description.off" },
    consequence: "configuration.import.settings.consequence.archiveCleanup",
  },
  memory_enabled: {
    section: "memory",
    order: 1,
    label: "settings.memory.enabled.label",
    description: { on: "settings.memory.enabled.sharedDescription.on", off: "settings.memory.enabled.sharedDescription.off" },
    // It does not travel in a configuration document, so no import card words it.
    consequence: null,
  },
  notify_session_waiting: {
    section: "notifications",
    order: 1,
    label: "settings.notifySessionWaiting.label",
    description: { on: "settings.notifySessionWaiting.description.on", off: "settings.notifySessionWaiting.description.off" },
    // It does not travel in a configuration document, so no import card words it.
    consequence: null,
  },
  notify_scheduled_task_failed: {
    section: "notifications",
    order: 2,
    label: "settings.notifyScheduledTaskFailed.label",
    description: { on: "settings.notifyScheduledTaskFailed.description.on", off: "settings.notifyScheduledTaskFailed.description.off" },
    // It does not travel in a configuration document, so no import card words it.
    consequence: null,
  },
  notify_scheduled_task_condition_not_met: {
    section: "notifications",
    order: 3,
    label: "settings.notifyScheduledTaskConditionNotMet.label",
    description: { on: "settings.notifyScheduledTaskConditionNotMet.description.on", off: "settings.notifyScheduledTaskConditionNotMet.description.off" },
    consequence: null,
  },
  notify_scheduled_task_started: {
    section: "notifications",
    order: 4,
    label: "settings.notifyScheduledTaskStarted.label",
    description: { on: "settings.notifyScheduledTaskStarted.description.on", off: "settings.notifyScheduledTaskStarted.description.off" },
    consequence: null,
  },
  auto_select_account: {
    section: "agentAccounts",
    order: 1,
    label: "settings.autoSelect.label",
    description: { on: "settings.autoSelect.description.on", off: "settings.autoSelect.description.off" },
    consequence: "configuration.import.settings.consequence.autoSelectAccount",
  },
  auto_switch_on_usage_limit: {
    section: "agentAccounts",
    order: 2,
    label: "settings.autoSwitch.label",
    description: { on: "settings.autoSwitch.description.on", off: "settings.autoSwitch.description.off" },
    consequence: "configuration.import.settings.consequence.autoSwitchOnUsageLimit",
  },
  auto_start_quota_windows: {
    section: "agentAccounts",
    order: 3,
    label: "settings.startQuotaWindows.label",
    description: { on: "settings.startQuotaWindows.requestDescription.on", off: "settings.startQuotaWindows.requestDescription.off" },
    help: { label: "settings.startQuotaWindows.help", text: "settings.startQuotaWindows.helpText" },
    consequence: "configuration.import.settings.consequence.autoStartQuotaWindows",
  },
  auto_approve_session_requests: {
    section: "agentBehavior",
    order: 1,
    label: "settings.autoApproveSession.label",
    description: { on: "settings.autoApproveSession.approvalDescription.on", off: "settings.autoApproveSession.approvalDescription.off" },
    consequence: "configuration.import.settings.consequence.autoApproveSession",
  },
  auto_approve_resume_requests: {
    section: "agentBehavior",
    order: 2,
    label: "settings.autoApproveResume.label",
    description: { on: "settings.autoApproveResume.approvalDescription.on", off: "settings.autoApproveResume.approvalDescription.off" },
    consequence: "configuration.import.settings.consequence.autoApproveResume",
  },
  auto_approve_branch_claims: {
    section: "agentBehavior",
    order: 3,
    label: "settings.autoApproveClaims.label",
    description: { on: "settings.autoApproveClaims.description.on", off: "settings.autoApproveClaims.description.off" },
    consequence: "configuration.import.settings.consequence.autoApproveClaims",
  },
  auto_approve_extension_changes: {
    section: "agentBehavior",
    order: 4,
    label: "settings.autoApproveExtensionChanges.label",
    description: { on: "settings.autoApproveExtensionChanges.description.on", off: "settings.autoApproveExtensionChanges.description.off" },
    consequence: "configuration.import.settings.consequence.autoApproveExtensionChanges",
  },
  auto_approve_account_switches: {
    section: "agentBehavior",
    order: 5,
    label: "settings.autoApproveAccountSwitches.label",
    description: { on: "settings.autoApproveAccountSwitches.description.on", off: "settings.autoApproveAccountSwitches.description.off" },
    consequence: "configuration.import.settings.consequence.autoApproveAccountSwitches",
  },
  auto_approve_handoffs: {
    section: "agentBehavior",
    order: 6,
    label: "settings.autoApproveHandoffs.label",
    description: { on: "settings.autoApproveHandoffs.description.on", off: "settings.autoApproveHandoffs.description.off" },
    consequence: "configuration.import.settings.consequence.autoApproveHandoffs",
  },
  auto_approve_scheduled_task_changes: {
    section: "agentBehavior",
    order: 7,
    label: "settings.autoApproveScheduledTaskChanges.label",
    description: { on: "settings.autoApproveScheduledTaskChanges.description.on", off: "settings.autoApproveScheduledTaskChanges.description.off" },
    consequence: "configuration.import.settings.consequence.autoApproveScheduledTaskChanges",
  },
  ask_questions_as_choices: {
    section: "agentBehavior",
    order: 8,
    label: "settings.askQuestionsAsChoices.label",
    description: { on: "settings.askQuestionsAsChoices.description.on", off: "settings.askQuestionsAsChoices.description.off" },
    consequence: "configuration.import.settings.consequence.askQuestionsAsChoices",
  },
  keep_sessions_in_own_project: {
    section: "agentBehavior",
    order: 9,
    label: "settings.keepSessionsInOwnProject.label",
    description: { on: "settings.keepSessionsInOwnProject.description.on", off: "settings.keepSessionsInOwnProject.description.off" },
    consequence: "configuration.import.settings.consequence.keepSessionsInOwnProject",
  },
};

/** The entry of `field`. */
export function booleanSetting<F extends BooleanField>(field: F): BooleanSetting<F> {
  return { field, ...COPY[field] } as BooleanSetting<F>;
}

/** The switches shown in `section`, in the order of that section's lines. */
function switchesIn<F extends BooleanField>(section: SwitchSection): readonly BooleanSetting<F>[] {
  return (Object.keys(COPY) as F[])
    .map(booleanSetting)
    .filter((setting) => setting.section === section)
    .sort((a, b) => a.order - b.order);
}

/** The switches of the Agent accounts section, in the order the import cards list them. */
export const AGENT_SWITCHES = switchesIn<AgentBooleanField>("agentAccounts");

/** The switches the Settings dialog's General section shows, in its order (the settings of it a client holds sit
 * around them in the import cards: the background run and the menu bar icon between the first and the second, the message composer between the
 * second (with when it holds) and the third). */
export const GENERAL_SWITCHES = switchesIn<ApplicationBooleanField>("general");

/** The switches of the Git section, in its order. */
export const GIT_SWITCHES = switchesIn<ApplicationBooleanField>("git");

/** The switches of the Agent behavior section, in its order. */
export const AGENT_BEHAVIOR_SWITCHES = switchesIn<ApplicationBooleanField>("agentBehavior");

/** The switches of the Cleanup section, in its order. */
export const CLEANUP_SWITCHES = switchesIn<ApplicationBooleanField>("cleanup");

/** The application settings that are a switch: those of the four groups above. */
export const APPLICATION_SWITCHES: readonly BooleanSetting<ApplicationBooleanField>[] = [
  ...GENERAL_SWITCHES,
  ...GIT_SWITCHES,
  ...AGENT_BEHAVIOR_SWITCHES,
  ...CLEANUP_SWITCHES,
];
