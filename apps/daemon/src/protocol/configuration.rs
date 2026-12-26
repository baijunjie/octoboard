//! The configuration document and the findings of its import, as they go on the wire: the
//! document an export builds and a client keeps, what an inspection says importing it would do,
//! and what an import then did. `apps/daemon/PROTOCOL.md` ("Configuration export" and
//! "Configuration import") is the specification.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::agents::{AgentId, Launch, PerAgent};
use super::codes::Code;
use super::errors::Params;
use super::extension_rules::ExtensionSessionKinds;
use super::extensions::ConnectorServer;
use super::git_workflow::{GitWorkflowOverride, GitWorkflowSettings};
use super::records::ProjectSource;
use super::settings::KeepAwakeWhen;
use crate::providers::SettingValue;

/// Names the kind of file, so one that is not a configuration document is told apart from one
/// whose version is unsupported.
pub const CONFIGURATION_FORMAT: &str = "octoboard-configuration";

/// Raised when a change makes a reader of a released version misread a document: a field removed
/// or given another meaning. A field added, which a reader that does not know it ignores, does not raise it.
///
/// A version is released once a `desktop-v*` tag is on a commit that carries it; prerelease tags count.
///
/// An import reads this version and, through the steps of `config_document::upgrade`, every older
/// one from the first released; it refuses any other. Version changes and upgrade steps are written
/// only between released versions: a change no release has carried is made in place, at this
/// version, and raising it past a released version adds the step that upgrades a document of that
/// version, so an export made by the release stays importable. Version 1 is what the beta releases
/// wrote; 2 moved the Agent accounts settings into the accounts region and dropped an account's
/// sharing flag; 3 dropped the sidebar order setting; 4 keeps the one language as
/// `interface_language`; 5 names a connector rule's consoles as the list `consoles` in place of
/// the one `console`. Version 6 names workspaces, hub sessions and their keyboard shortcuts.
pub const CONFIGURATION_VERSION: u32 = 6;

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConfigurationDocument {
    #[cfg_attr(
        test,
        ts(type = "\"octoboard-configuration\""),
        schemars(extend("const" = "octoboard-configuration"))
    )]
    pub format: String,
    pub version: u32,
    /// The Octoboard version that produced the document, for diagnosing one that misbehaves. An
    /// import never reads it; `null` when the producer did not record one.
    pub exported_by: Option<String>,
    /// The application settings that are not workspace-scoped. Present when at least one section
    /// of them was exported, whichever workspaces the export holds.
    pub settings: Option<DocumentSettings>,
    /// The account structure. Present exactly when the export included it; a reader that does not
    /// know the field ignores it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub accounts: Option<DocumentAccounts>,
    /// The connectors of the extension library, in name order, never a secret's value or a
    /// sign-in. Present exactly when the export included them, empty when the library has none; a
    /// reader that does not know the field ignores it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub connectors: Option<Vec<DocumentConnector>>,
    /// The workspaces exported, which may be none.
    pub workspaces: Vec<DocumentWorkspace>,
}

/// One connector of the extension library as a document carries it: its definition, whether it is
/// turned on and its assignment rules, without its id. A secret is written only as a secret that is
/// not set (`{"kind":"secret","set":false}`), an OAuth client secret included, and a sign-in not at
/// all, so an import creates the connector with every secret still to be filled in and signed out.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DocumentConnector {
    /// The name its MCP server is given, as `create_connector` takes it.
    pub name: String,
    /// What the server offers; absent for none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
    /// Whether it is turned on.
    pub enabled: bool,
    pub server: ConnectorServer,
    /// Its assignment rules, in order. The export leaves out of a rule a workspace the document does
    /// not carry, and a rule left with no workspace.
    pub rules: Vec<DocumentConnectorRule>,
}

/// One assignment rule of a document's connector: `ExtensionRule` with its workspaces named by their
/// places in the document's `workspaces` rather than by ids.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DocumentConnectorRule {
    /// The indices in `workspaces` of the workspaces whose sessions the rule matches; absent for every
    /// workspace.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub workspaces: Option<Vec<usize>>,
    pub session_kinds: ExtensionSessionKinds,
    /// The agents whose sessions the rule matches; absent for every agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub agents: Option<Vec<AgentId>>,
}

/// The account structure of this machine, never a credential: which agents the user has added and
/// each agent's accounts.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DocumentAccounts {
    /// The agents the user has added, in their order. Absent when the exporting machine had not
    /// yet decided the list (it was still finding out which agents are installed), which on import
    /// adds none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub added_agents: Option<Vec<AgentId>>,
    /// One entry for each agent that has an account of its own, a named default account or a
    /// turned-off default account, in `AgentId::ALL` order.
    pub agents: Vec<DocumentAgentAccounts>,
    /// The settings of the Agent accounts section that are not an account's own. `null` in a
    /// document upgraded from version 1 that had no `settings` region to take them from: importing
    /// it leaves them as they are.
    pub agent_settings: Option<DocumentAgentSettings>,
}

/// The settings of the Agent accounts section that are not an account's own: the three switches,
/// the tags of each agent and the user's choices for the agents' provider settings. They travel
/// with the accounts, since they only mean something to the agents and accounts of the machine
/// they are applied to.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DocumentAgentSettings {
    pub auto_select_account: bool,
    pub auto_switch_on_usage_limit: bool,
    pub auto_start_quota_windows: bool,
    /// The tags the user put on each agent (by wire name), for the agents that have any, removed
    /// agents' included. An agent the document does not list is left as it is on import.
    #[cfg_attr(test, ts(type = "Partial<Record<Agent, Array<string>>>"))]
    pub agent_tags: BTreeMap<String, Vec<String>>,
    /// The choices the user made for the settings of each provider (by provider id, then setting
    /// id) that a configuration export carries (`SettingDescriptor::exported`). A setting they
    /// never chose for is not listed, so the importing machine keeps following its own default for
    /// it, and a setting the document does not list is left as it is.
    #[cfg_attr(
        test,
        ts(type = "Partial<Record<Agent, Record<string, boolean | string>>>")
    )]
    pub provider_settings: BTreeMap<String, BTreeMap<String, SettingValue>>,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DocumentAgentAccounts {
    pub agent: AgentId,
    pub default_account: DocumentDefaultAccount,
    /// The accounts the user owns, in the agent's display order.
    pub accounts: Vec<DocumentAccount>,
}

/// What the document says of an agent's default account. Its directory is whatever the agent
/// resolves on the machine, so it is not carried.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DocumentDefaultAccount {
    /// The name the user gave it; `null` when it is unnamed.
    pub name: Option<String>,
    /// Its place in the display order: how many of the agent's accounts come before it.
    pub position: usize,
    /// Whether the user turned it off. `null` in a document upgraded from version 1, which did not
    /// carry the flag: importing it leaves this machine's flag as it is.
    pub disabled: Option<bool>,
}

/// An account the user owns. Its id, its login, everything the agent keeps in its directory and
/// whether it shares the agent's default configuration (which moves files outside Octoboard's own
/// directory, so it is turned on by hand) stay behind.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DocumentAccount {
    pub name: String,
    /// `~/<relative path>` for a directory under the exporting machine's home directory (also `~`
    /// for the home directory itself); otherwise the absolute path. Whatever the export's paths
    /// choice: an account cannot exist without its directory.
    pub directory: String,
    pub disabled: bool,
}

/// A section of Settings whose application settings an export can carry and an import apply on
/// its own; the Agent accounts section is the accounts region instead.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SettingsSection {
    General,
    Appearance,
    Git,
    AgentBehavior,
    KeyboardShortcuts,
    Cleanup,
}

impl SettingsSection {
    /// Every section, in the order Settings lists them. A new variant goes here too: neither the
    /// compiler nor the `wire_name` test notices one left out.
    pub const ALL: [SettingsSection; 6] = [
        Self::General,
        Self::Appearance,
        Self::Git,
        Self::AgentBehavior,
        Self::KeyboardShortcuts,
        Self::Cleanup,
    ];

    /// The name it has on the wire, which is what the serialization writes.
    pub const fn wire_name(self) -> &'static str {
        match self {
            Self::General => "general",
            Self::Appearance => "appearance",
            Self::Git => "git",
            Self::AgentBehavior => "agent_behavior",
            Self::KeyboardShortcuts => "keyboard_shortcuts",
            Self::Cleanup => "cleanup",
        }
    }

    /// `sections` without repeats, in Settings order.
    pub fn normalized(sections: &[SettingsSection]) -> Vec<SettingsSection> {
        Self::ALL
            .into_iter()
            .filter(|section| sections.contains(section))
            .collect()
    }
}

/// The client-held sorting choices of the General section: how sessions and projects are ordered.
/// Each part is the id of an order, which the daemon neither reads nor checks.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DocumentSessionOrder {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub sessions: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub active_projects: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub inactive_projects: Option<String>,
}

/// The application settings of a document, by Settings section. Every key is optional: a key
/// (absent or `null`) the document does not carry is left as this machine has it, and a section is
/// carried when any of its keys is. A field's position sets the key order of an exported file and
/// of the generated TypeScript, so within its section's group it follows the order of that
/// section's rows on the Settings page.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct DocumentSettings {
    // General.
    /// The interface language tag (see `Settings.interface_language`): the daemon writes the one it
    /// holds. An import applies it only when this build offers it. Absent when the daemon held
    /// none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub interface_language: Option<String>,
    /// Whether the daemon resumes the interrupted sessions when it starts (see
    /// `Settings.resume_sessions_on_start`). Absent in a document from a build that had no such
    /// setting, which an import then leaves as this machine has it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub resume_sessions_on_start: Option<bool>,
    /// Whether closing the window leaves the app running in the background, which only the client
    /// holds: the client adds it to a document it saves and applies it from an import's reply, so
    /// the daemon builds none, stores it nowhere and passes it through an import's reply as it
    /// came. Only a client that has the setting (the desktop app) writes it, and only such a
    /// client applies it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub run_in_background: Option<bool>,
    /// Whether the menu bar icon (the notification area icon on Windows) is shown, carried like
    /// `run_in_background`: only a client that has the icon (the desktop app) writes it, and only
    /// such a client applies it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub show_menu_bar_icon: Option<bool>,
    /// Whether the session composer is on (the message editor below a session's terminal), carried
    /// like `run_in_background`: the client holds it, the daemon builds none and passes it through
    /// an import's reply as it came, and only a client that has the composer applies it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub session_composer: Option<bool>,
    /// The key that sends a message from the session composer (`enter` or `primary_enter`, the
    /// latter ⌘ Enter on a Mac and Ctrl Enter elsewhere), carried like `session_composer`: the client
    /// holds it, the daemon passes it through as it came, and a value the importing client does not
    /// know is ignored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub composer_send_key: Option<String>,
    /// Whether the daemon holds its host awake (Prevent sleep, see `Settings.keep_awake`). The
    /// daemon builds it when the General section is exported and applies it from an import,
    /// whether or not this host can hold: the value is stored either way.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub keep_awake: Option<bool>,
    /// When Prevent sleep holds: `always`, or `working` (while a session is working; see
    /// `Settings.keep_awake_when`). Carried as text so that a name this build does not know is
    /// left out of an import rather than refusing the document.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub keep_awake_when: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub auto_close_idle_shell_terminals: Option<bool>,
    /// How sessions and projects are sorted, carried like `run_in_background`. The client writes all three
    /// parts, so an import sets the sort exactly, and applies each part whose value it knows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub session_order: Option<DocumentSessionOrder>,
    // Appearance.
    /// The window's appearance (`light`, `dark` or `system`), which only the client holds (in its
    /// `localStorage`), carried like `run_in_background`. A value the importing client does not
    /// know is ignored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub appearance: Option<String>,
    /// The window's accent colour preset, carried like `appearance`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub accent_color: Option<String>,
    /// How a rendered Markdown document is styled (the style's id), carried like `appearance`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub markdown_style: Option<String>,
    /// The terminals' font size in pixels, carried like `appearance`. The importing client
    /// keeps a value it knows within its own range. A fractional size reads rounded, and anything
    /// that is not a non-negative number is left out rather than refusing the document.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "lenient_pixel_size"
    )]
    #[cfg_attr(test, ts(optional))]
    pub terminal_font_size: Option<u32>,
    /// The multiplier of the terminals' wheel scroll speed, carried like `appearance`. The
    /// importing client keeps a value it knows within its own range and steps. Anything that is
    /// not a finite non-negative number is left out rather than refusing the document.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "lenient_scroll_speed"
    )]
    #[cfg_attr(test, ts(optional))]
    pub terminal_scroll_speed: Option<f64>,
    // Git.
    /// The default clone directory as `~/<relative path>` under the exporting machine's home
    /// directory (also `~` for the home directory itself), otherwise the absolute path, whatever
    /// the export's paths choice. An import applies it only when the user asks to, and it must be
    /// usable here (absolute, or starting with `~/`). Absent in a document upgraded from version
    /// 1, which did not carry it: importing it leaves this machine's as it is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub default_clone_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub auto_pull_repositories: Option<bool>,
    /// The application-wide git workflow settings; when present, all of its items are.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub git_workflow: Option<GitWorkflowSettings>,
    // Agent behavior.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub auto_approve_session_requests: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub auto_approve_resume_requests: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub auto_approve_branch_claims: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub auto_approve_extension_changes: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub auto_approve_account_switches: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub auto_approve_handoffs: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub auto_approve_scheduled_task_changes: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub ask_questions_as_choices: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub keep_sessions_in_own_project: Option<bool>,
    // Keyboard shortcuts.
    /// The keyboard shortcuts the exporting client has changed, by command id, which only the
    /// client reads and writes: the client adds them to a document it saves (an empty object when
    /// it has none changed, which on import means every shortcut at its default) and applies them
    /// from an import. The daemon builds none, stores them nowhere and does not read them, so
    /// they pass through an import's reply as they came. Absent in a document a client saved
    /// without them: importing it leaves the client's shortcuts as they are.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(type = "unknown", optional))]
    pub keyboard_shortcuts: Option<serde_json::Value>,
    // Cleanup.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub auto_delete_unresumable_archives: Option<bool>,
}

impl DocumentSettings {
    /// Whether the document carries `section`: any of its keys is present. Every field is named,
    /// so a new one cannot be added without being placed in a section.
    pub fn carries(&self, section: SettingsSection) -> bool {
        let Self {
            appearance,
            interface_language,
            accent_color,
            markdown_style,
            terminal_font_size,
            terminal_scroll_speed,
            session_order,
            resume_sessions_on_start,
            run_in_background,
            show_menu_bar_icon,
            session_composer,
            composer_send_key,
            keep_awake,
            keep_awake_when,
            auto_close_idle_shell_terminals,
            default_clone_dir,
            auto_pull_repositories,
            git_workflow,
            auto_approve_session_requests,
            auto_approve_resume_requests,
            auto_approve_branch_claims,
            auto_approve_extension_changes,
            auto_approve_account_switches,
            auto_approve_handoffs,
            auto_approve_scheduled_task_changes,
            ask_questions_as_choices,
            keep_sessions_in_own_project,
            keyboard_shortcuts,
            auto_delete_unresumable_archives,
        } = self;
        match section {
            SettingsSection::General => {
                interface_language.is_some()
                    || resume_sessions_on_start.is_some()
                    || run_in_background.is_some()
                    || show_menu_bar_icon.is_some()
                    || session_composer.is_some()
                    || composer_send_key.is_some()
                    || keep_awake.is_some()
                    || keep_awake_when.is_some()
                    || auto_close_idle_shell_terminals.is_some()
                    || session_order.is_some()
            }
            SettingsSection::Appearance => {
                appearance.is_some()
                    || accent_color.is_some()
                    || markdown_style.is_some()
                    || terminal_font_size.is_some()
                    || terminal_scroll_speed.is_some()
            }
            SettingsSection::Git => {
                default_clone_dir.is_some()
                    || auto_pull_repositories.is_some()
                    || git_workflow.is_some()
            }
            SettingsSection::AgentBehavior => {
                auto_approve_session_requests.is_some()
                    || auto_approve_resume_requests.is_some()
                    || auto_approve_branch_claims.is_some()
                    || auto_approve_extension_changes.is_some()
                    || auto_approve_account_switches.is_some()
                    || auto_approve_handoffs.is_some()
                    || auto_approve_scheduled_task_changes.is_some()
                    || ask_questions_as_choices.is_some()
                    || keep_sessions_in_own_project.is_some()
            }
            SettingsSection::KeyboardShortcuts => keyboard_shortcuts.is_some(),
            SettingsSection::Cleanup => auto_delete_unresumable_archives.is_some(),
        }
    }

    /// The sections the document carries, in Settings order.
    pub fn carried_sections(&self) -> Vec<SettingsSection> {
        SettingsSection::ALL
            .into_iter()
            .filter(|section| self.carries(*section))
            .collect()
    }

    /// The document's keys of `sections` only; every other key is dropped. Every field is named,
    /// so a new one cannot be added without being placed in a section.
    pub fn only(self, sections: &[SettingsSection]) -> Self {
        let keep = |section| sections.contains(&section);
        let general = keep(SettingsSection::General);
        let appearance_section = keep(SettingsSection::Appearance);
        let git = keep(SettingsSection::Git);
        let agent_behavior = keep(SettingsSection::AgentBehavior);
        let keyboard = keep(SettingsSection::KeyboardShortcuts);
        let cleanup = keep(SettingsSection::Cleanup);
        let Self {
            appearance,
            interface_language,
            accent_color,
            markdown_style,
            terminal_font_size,
            terminal_scroll_speed,
            session_order,
            resume_sessions_on_start,
            run_in_background,
            show_menu_bar_icon,
            session_composer,
            composer_send_key,
            keep_awake,
            keep_awake_when,
            auto_close_idle_shell_terminals,
            default_clone_dir,
            auto_pull_repositories,
            git_workflow,
            auto_approve_session_requests,
            auto_approve_resume_requests,
            auto_approve_branch_claims,
            auto_approve_extension_changes,
            auto_approve_account_switches,
            auto_approve_handoffs,
            auto_approve_scheduled_task_changes,
            ask_questions_as_choices,
            keep_sessions_in_own_project,
            keyboard_shortcuts,
            auto_delete_unresumable_archives,
        } = self;
        Self {
            appearance: appearance.filter(|_| appearance_section),
            interface_language: interface_language.filter(|_| general),
            accent_color: accent_color.filter(|_| appearance_section),
            markdown_style: markdown_style.filter(|_| appearance_section),
            terminal_font_size: terminal_font_size.filter(|_| appearance_section),
            terminal_scroll_speed: terminal_scroll_speed.filter(|_| appearance_section),
            session_order: session_order.filter(|_| general),
            resume_sessions_on_start: resume_sessions_on_start.filter(|_| general),
            run_in_background: run_in_background.filter(|_| general),
            show_menu_bar_icon: show_menu_bar_icon.filter(|_| general),
            session_composer: session_composer.filter(|_| general),
            composer_send_key: composer_send_key.filter(|_| general),
            keep_awake: keep_awake.filter(|_| general),
            keep_awake_when: keep_awake_when.filter(|_| general),
            auto_close_idle_shell_terminals: auto_close_idle_shell_terminals.filter(|_| general),
            default_clone_dir: default_clone_dir.filter(|_| git),
            auto_pull_repositories: auto_pull_repositories.filter(|_| git),
            git_workflow: git_workflow.filter(|_| git),
            auto_approve_session_requests: auto_approve_session_requests.filter(|_| agent_behavior),
            auto_approve_resume_requests: auto_approve_resume_requests.filter(|_| agent_behavior),
            auto_approve_branch_claims: auto_approve_branch_claims.filter(|_| agent_behavior),
            auto_approve_extension_changes: auto_approve_extension_changes
                .filter(|_| agent_behavior),
            auto_approve_account_switches: auto_approve_account_switches.filter(|_| agent_behavior),
            auto_approve_handoffs: auto_approve_handoffs.filter(|_| agent_behavior),
            auto_approve_scheduled_task_changes: auto_approve_scheduled_task_changes
                .filter(|_| agent_behavior),
            ask_questions_as_choices: ask_questions_as_choices.filter(|_| agent_behavior),
            keep_sessions_in_own_project: keep_sessions_in_own_project.filter(|_| agent_behavior),
            keyboard_shortcuts: keyboard_shortcuts.filter(|_| keyboard),
            auto_delete_unresumable_archives: auto_delete_unresumable_archives.filter(|_| cleanup),
        }
    }
}

/// A reference to an account: its name, which is unique within its agent. The agent is the one
/// whose entry holds the reference (`accounts.claude` is a Claude Code account), so it is not
/// repeated here, where a hand-edited document could contradict it. The importing machine rebinds
/// the reference to the account of that agent and name.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccountName {
    pub name: String,
}

/// A project's choice of account for one agent; `ProjectAccount` with the account named rather
/// than numbered.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectAccountRef {
    /// Take the workspace's reference for the agent.
    #[default]
    Inherit,
    /// The agent's default account, even where the workspace references a named one.
    Default,
    Account {
        name: String,
    },
}

/// A workspace's own settings and the projects associated with it.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DocumentWorkspace {
    pub name: String,
    pub icon: Option<String>,
    pub default_agent: AgentId,
    /// The agent a project session falls back to; absent or `null` follows `default_agent`.
    pub project_session_agent: Option<AgentId>,
    /// Each agent's account, by name; `null` is that agent's default account.
    pub accounts: PerAgent<Option<AccountName>>,
    /// Each agent's model and effort for a hub session.
    pub launch: PerAgent<Launch>,
    /// The model and effort a project session falls back to.
    pub project_session_launch: PerAgent<Launch>,
    /// The user's own addition to the hub session's instructions; absent is none.
    pub hub_session_prompt: Option<String>,
    /// The workspace's memory entries, the most recently updated first, without its local ones,
    /// which hold only on the exporting machine. Absent in a document written before memory
    /// travelled, which gives the workspace none. A project's place's memory never travels.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub memories: Option<Vec<DocumentMemoryEntry>>,
    pub projects: Vec<DocumentProject>,
}

/// One entry of a workspace's memory as a document carries it: what its writer gave, without its
/// id, who wrote it, when, or its version, which belong to the machine it was written on; an
/// import gives it a new id, not local.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DocumentMemoryEntry {
    /// One sentence summing up the content, the entry's label in the index.
    pub summary: String,
    /// Markdown.
    pub content: String,
}

/// One project's configuration. `path` is an absolute path of the exporting machine, or only the
/// directory's name when the export left paths out. `remote_url` is what was recorded for the
/// project, absent for a directory that is not a repository or a repository with no remote, and
/// also when the export left paths out and the remote is not one that can be cloned from (a local
/// path would reveal one).
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DocumentProject {
    pub name: String,
    pub path: String,
    pub source: ProjectSource,
    pub remote_url: Option<String>,
    pub default_agent: Option<AgentId>,
    pub pinned: bool,
    pub tags: Vec<String>,
    /// The user's own summary of the project; absent is none.
    pub description: Option<String>,
    /// Each agent's account choice.
    pub accounts: PerAgent<ProjectAccountRef>,
    /// Each agent's model and effort for the project's sessions.
    pub launch: PerAgent<Launch>,
    /// The project's own git workflow settings, each item `null` when it follows the
    /// application-wide value.
    pub git_workflow: GitWorkflowOverride,
}

/// Which workspaces an export holds. On the wire it is the request's `workspaces` field.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExportedWorkspaces {
    /// The workspace the request names.
    One,
    All,
    None,
}

/// Which directory a project is placed in. [`DirectoryChoice`] is the caller's pick of one, and
/// this is the bare name that results report.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DirectoryChoiceKind {
    /// The path the document records.
    ExportedPath,
    /// The last segment of the recorded path, under this machine's default clone directory.
    DefaultCloneDir,
    /// A fresh clone of the recorded remote, into the default clone directory.
    Clone,
    /// A directory the user pointed at.
    Directory,
}

impl DirectoryChoiceKind {
    /// The name it has on the wire, which is what the serialization writes.
    pub fn wire_name(self) -> String {
        match serde_json::to_value(self) {
            Ok(serde_json::Value::String(name)) => name,
            _ => unreachable!("a unit variant serializes as a string"),
        }
    }
}

/// The choice made for one project when applying.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DirectoryChoice {
    ExportedPath,
    DefaultCloneDir,
    Clone,
    Directory { path: String },
}

impl DirectoryChoice {
    pub fn kind(&self) -> DirectoryChoiceKind {
        match self {
            Self::ExportedPath => DirectoryChoiceKind::ExportedPath,
            Self::DefaultCloneDir => DirectoryChoiceKind::DefaultCloneDir,
            Self::Clone => DirectoryChoiceKind::Clone,
            Self::Directory { .. } => DirectoryChoiceKind::Directory,
        }
    }
}

/// The directory each choice would use for a project, present only for the choices its state
/// allows.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct DirectoryOffers {
    pub exported_path: Option<String>,
    pub default_clone_dir: Option<String>,
    pub clone: Option<String>,
}

impl DirectoryOffers {
    /// The recorded path wherever it exists, otherwise the derived one wherever that does,
    /// otherwise a clone; `None` leaves the project for the user to place or leave out.
    pub fn default_choice(&self) -> Option<DirectoryChoiceKind> {
        if self.exported_path.is_some() {
            Some(DirectoryChoiceKind::ExportedPath)
        } else if self.default_clone_dir.is_some() {
            Some(DirectoryChoiceKind::DefaultCloneDir)
        } else if self.clone.is_some() {
            Some(DirectoryChoiceKind::Clone)
        } else {
            None
        }
    }
}

/// The choice for the project at `project` of the document's workspace at `workspace`, both indexes
/// into the document as it was sent.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Deserialize)]
pub struct ProjectResolution {
    pub workspace: usize,
    pub project: usize,
    pub choice: DirectoryChoice,
}

/// An account reference of the document that names no account of its agent on this machine, and
/// so is bound to that agent's default account.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AccountFallback {
    pub agent: AgentId,
    pub name: String,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct InspectedProject {
    pub name: String,
    /// The path as the document records it.
    pub path: String,
    /// Whether `path` is absolute in the other operating system's style (a Windows path read on
    /// macOS or Linux, a Unix one read on Windows). Such a path names nothing on this machine, so
    /// no directory is derived from it and `exported_path` and `default_clone_dir` are never offered.
    pub foreign_path: bool,
    pub remote_url: Option<String>,
    pub offers: DirectoryOffers,
    #[cfg_attr(
        test,
        ts(type = "\"exported_path\" | \"default_clone_dir\" | \"clone\" | null"),
        schemars(extend("enum" = ["exported_path", "default_clone_dir", "clone", null]))
    )]
    pub default: Option<DirectoryChoiceKind>,
    /// What the clone-dependent choices (`default_clone_dir`, `clone`) come to under the document's
    /// own default clone directory, which an import takes when it applies the settings and is not
    /// told to keep this machine's. Absent unless the document carries a usable directory that
    /// differs from this machine's; `offers` and `default` are always this machine's.
    pub in_document_clone_dir: Option<OffersUnderCloneDir>,
    pub account_fallbacks: Vec<AccountFallback>,
}

/// The offers of a project, and the choice an import would preselect, with the clone-dependent
/// ones worked out against another default clone directory than this machine's.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct OffersUnderCloneDir {
    pub offers: DirectoryOffers,
    #[cfg_attr(
        test,
        ts(type = "\"exported_path\" | \"default_clone_dir\" | \"clone\" | null"),
        schemars(extend("enum" = ["exported_path", "default_clone_dir", "clone", null]))
    )]
    pub default: Option<DirectoryChoiceKind>,
}

/// The application settings a document carries, beside the value this machine has now, so a client
/// can show what applying them would change. A key the document does not carry is reported as this
/// machine's value, so its line reads as no change.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct InspectedSettings {
    pub auto_close_idle_shell_terminals: bool,
    pub auto_pull_repositories: bool,
    pub current_auto_close_idle_shell_terminals: bool,
    pub current_auto_pull_repositories: bool,
    pub auto_delete_unresumable_archives: bool,
    pub current_auto_delete_unresumable_archives: bool,
    pub auto_approve_session_requests: bool,
    pub current_auto_approve_session_requests: bool,
    pub auto_approve_resume_requests: bool,
    pub current_auto_approve_resume_requests: bool,
    pub auto_approve_branch_claims: bool,
    pub current_auto_approve_branch_claims: bool,
    pub auto_approve_extension_changes: bool,
    pub current_auto_approve_extension_changes: bool,
    pub auto_approve_account_switches: bool,
    pub current_auto_approve_account_switches: bool,
    pub auto_approve_handoffs: bool,
    pub current_auto_approve_handoffs: bool,
    pub auto_approve_scheduled_task_changes: bool,
    pub current_auto_approve_scheduled_task_changes: bool,
    pub ask_questions_as_choices: bool,
    pub current_ask_questions_as_choices: bool,
    pub keep_sessions_in_own_project: bool,
    pub current_keep_sessions_in_own_project: bool,
    /// The document's value, or this machine's own when the document carries none, so the line
    /// reads as no change.
    pub resume_sessions_on_start: bool,
    pub current_resume_sessions_on_start: bool,
    /// The document's Prevent sleep, or this machine's own when the document carries none.
    pub keep_awake: bool,
    pub current_keep_awake: bool,
    /// The document's choice of when it holds, or this machine's own when the document carries
    /// none or names one this build does not know.
    pub keep_awake_when: KeepAwakeWhen,
    pub current_keep_awake_when: KeepAwakeWhen,
    pub git_workflow: GitWorkflowSettings,
    pub current_git_workflow: GitWorkflowSettings,
    /// The document's default clone directory as it resolves on this machine (`~/` expanded);
    /// absent when the document carries none or it is not usable here (neither absolute nor
    /// starting with `~/`), which an import leaves out.
    pub default_clone_dir: Option<String>,
    /// Whether the document's default clone directory is absolute in the other operating system's
    /// style (a Windows path read on macOS or Linux, a Unix one read on Windows). It is then the
    /// reason `default_clone_dir` is absent, which a client can say.
    pub foreign_default_clone_dir: bool,
    /// This machine's default clone directory.
    pub current_default_clone_dir: String,
}

/// The settings of the Agent accounts section a document carries, beside the value this machine
/// has now, so a client can show what applying them would change.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct InspectedAgentSettings {
    pub auto_select_account: bool,
    pub current_auto_select_account: bool,
    pub auto_switch_on_usage_limit: bool,
    pub current_auto_switch_on_usage_limit: bool,
    pub auto_start_quota_windows: bool,
    pub current_auto_start_quota_windows: bool,
    /// The document's choices for the exported provider settings, those this build declares only
    /// (see `DocumentAgentSettings::provider_settings`).
    #[cfg_attr(
        test,
        ts(type = "Partial<Record<Agent, Record<string, boolean | string>>>")
    )]
    pub provider_settings: BTreeMap<String, BTreeMap<String, SettingValue>>,
    /// The values in effect on this machine of the exported provider settings.
    #[cfg_attr(
        test,
        ts(type = "Partial<Record<Agent, Record<string, boolean | string | null>>>")
    )]
    pub current_provider_settings: BTreeMap<String, BTreeMap<String, Option<SettingValue>>>,
    #[cfg_attr(test, ts(type = "Partial<Record<Agent, Array<string>>>"))]
    pub agent_tags: BTreeMap<String, Vec<String>>,
    #[cfg_attr(test, ts(type = "Partial<Record<Agent, Array<string>>>"))]
    pub current_agent_tags: BTreeMap<String, Vec<String>>,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct InspectedWorkspace {
    pub name: String,
    pub account_fallbacks: Vec<AccountFallback>,
    pub projects: Vec<InspectedProject>,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ImportStatus {
    Created,
    /// No resolution was given for it.
    LeftOut,
    /// Its directory could not be obtained, or the association was refused; of a workspace, that it
    /// could not be created.
    Failed,
    /// Its workspace could not be created, so it was never tried.
    NotAttempted,
}

/// Why something was not created or applied: an `error` reply's `code`, `params` and `message`.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct ImportFailure {
    pub code: Code,
    pub params: Params,
    pub message: String,
}

/// One thing an import creates or applies, named by its place in the document: the indices are
/// those of `resolutions` and `account_resolutions`.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ImportItem {
    Workspace {
        workspace: usize,
    },
    Project {
        workspace: usize,
        project: usize,
    },
    /// The `account`th account of `agent` in the document, the agent's parts read as one.
    Account {
        agent: AgentId,
        account: usize,
    },
    /// The default clone directory, written before anything else is created.
    CloneDir,
    /// The settings of the Agent accounts section, applied after the accounts.
    AgentSettings,
    /// The `connector`th connector of the document, created after the workspaces.
    Connector {
        connector: usize,
    },
    /// The application settings, without the default clone directory.
    Settings,
}

/// Where an item of a running import stands.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum ImportItemState {
    /// Not reached yet.
    Waiting,
    /// Being created or applied; for a workspace, only until it exists.
    Creating,
    /// A project being cloned, which may take minutes.
    Cloning,
    /// Created or applied, or an account that existed already and is used as it is. A workspace is
    /// done once it is created, before its projects are handled.
    Done,
    /// The same failure the result reports for it.
    Failed { error: ImportFailure },
    /// Its workspace could not be created, so it was never tried.
    NotAttempted,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct ImportedProject {
    pub name: String,
    pub status: ImportStatus,
    /// How its directory was obtained, for a created project.
    pub via: Option<DirectoryChoiceKind>,
    /// The id of the project created.
    pub project: Option<String>,
    pub error: Option<ImportFailure>,
    /// Empty unless the project was created.
    pub account_fallbacks: Vec<AccountFallback>,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct ImportedWorkspace {
    /// The id of the workspace created; absent when it could not be created.
    pub workspace: Option<String>,
    pub name: String,
    /// `created` or `failed`.
    #[cfg_attr(
        test,
        ts(type = "\"created\" | \"failed\""),
        schemars(extend("enum" = ["created", "failed"]))
    )]
    pub status: ImportStatus,
    pub error: Option<ImportFailure>,
    /// Empty unless the workspace was created.
    pub account_fallbacks: Vec<AccountFallback>,
    /// All `not_attempted` when the workspace could not be created.
    pub projects: Vec<ImportedProject>,
}

/// The choice made for one account of the document when applying: another directory, or leaving
/// the account out. Exactly one of the two is given.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Deserialize)]
pub struct AccountResolution {
    pub agent: AgentId,
    /// The account's index among the document's accounts of `agent`, in the order it lists them.
    pub account: usize,
    /// An absolute path or one starting with `~/`.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub directory: Option<String>,
    #[serde(default)]
    #[cfg_attr(test, ts(optional = nullable))]
    pub leave_out: bool,
}

/// What importing one account of the document would do.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AccountStatus {
    /// It would be created.
    New,
    /// An account of the same agent has its name already; it is used as it is and never modified.
    Existing,
    /// The proposed directory is already used by another account of the agent, the default account
    /// included.
    DirectoryInUse,
    /// The Add account form would refuse its name or directory.
    Invalid,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct InspectedAccount {
    pub name: String,
    /// The directory as the document records it.
    pub directory: String,
    /// Whether `directory` is absolute in the other operating system's style (a Windows path read
    /// on macOS or Linux, a Unix one read on Windows). It then names nothing on this machine, and
    /// `proposed_directory` is absent; a client can say why.
    pub foreign_directory: bool,
    /// The directory as it resolves on this machine (`~/` expanded); absent when the document's
    /// cannot be resolved.
    pub proposed_directory: Option<String>,
    pub status: AccountStatus,
    /// The name of the account that uses the proposed directory, for `directory_in_use`.
    pub in_use_by: Option<String>,
    /// Why it is `invalid`.
    pub error: Option<ImportFailure>,
    pub disabled: bool,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct InspectedAgentAccounts {
    pub agent: AgentId,
    pub accounts: Vec<InspectedAccount>,
    /// The name the document gives the agent's default account, when it gives one.
    pub default_name: Option<String>,
    /// Whether importing would apply `default_name`: this machine's default account has no name of
    /// its own and the name collides with no account of the agent, those the import creates
    /// included.
    pub default_name_applies: bool,
    /// Whether the document says the default account is turned off; absent when it does not say.
    pub default_disabled: Option<bool>,
    /// Whether importing would change this machine's default account's flag to `default_disabled`:
    /// the document says and this machine's differs.
    pub default_disabled_applies: bool,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct InspectedAccounts {
    /// The agents of the document not yet on this machine's added agents, which importing would
    /// add, in the document's order.
    pub agents_to_add: Vec<AgentId>,
    pub agents: Vec<InspectedAgentAccounts>,
    /// Absent when the document carries no settings of the Agent accounts section.
    pub agent_settings: Option<InspectedAgentSettings>,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AccountOutcome {
    Created,
    /// An account of the agent with the name was there; used as it is.
    Existing,
    /// A resolution said to leave it out.
    LeftOut,
    /// It could not be created; `error` says why.
    Failed,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct ImportedAccount {
    pub name: String,
    pub status: AccountOutcome,
    /// The id of the account created, or of the one that existed.
    pub account: Option<String>,
    pub error: Option<ImportFailure>,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct ImportedAgentAccounts {
    pub agent: AgentId,
    pub accounts: Vec<ImportedAccount>,
    /// Whether the document's name for the default account was applied.
    pub default_name_applied: bool,
    /// The flag this machine's default account was changed to, as the document says (`true`
    /// disabled, `false` enabled); `None` when the flag was not changed.
    pub default_disabled_applied: Option<bool>,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct ImportedAccounts {
    /// The agents appended to the added agents, in the order they were.
    pub agents_added: Vec<AgentId>,
    pub agents: Vec<ImportedAgentAccounts>,
    /// The settings of the Agent accounts section applied to this machine; absent when the document
    /// carries none, or they could not be applied (`agent_settings_error`).
    pub agent_settings_applied: Option<DocumentAgentSettings>,
    /// Why the settings of the Agent accounts section were not applied.
    pub agent_settings_error: Option<ImportFailure>,
}

/// What importing one connector of the document would do.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectorImportStatus {
    /// It would be created.
    New,
    /// A connector of the library has its name already, compared without regard to case; it is
    /// kept as it is and never modified.
    Existing,
    /// `create_connector` would refuse it, or an earlier connector of the document has its name.
    Invalid,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct InspectedConnector {
    pub name: String,
    pub description: Option<String>,
    pub status: ConnectorImportStatus,
    /// Why it is `invalid`.
    pub error: Option<ImportFailure>,
    /// Whether the document has it turned on.
    pub enabled: bool,
    /// How many secrets of its server, an OAuth client secret included, the user is to fill in
    /// once it is created.
    pub secrets_to_set: usize,
    /// Whether its server signs in with OAuth, which the user is to do once it is created.
    pub signs_in: bool,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectorOutcome {
    Created,
    /// A connector of the library had its name; kept as it is.
    Existing,
    /// It could not be created; `error` says why.
    Failed,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct ImportedConnector {
    pub name: String,
    pub status: ConnectorOutcome,
    /// The id of the connector created, or of the one that existed.
    pub extension: Option<String>,
    pub error: Option<ImportFailure>,
}

/// Reads a pixel size written by another build: a number rounds to the nearest whole pixel, and
/// a value that is no such number (negative, text, out of range) reads as absent.
fn lenient_pixel_size<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<u32>, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(value
        .as_f64()
        .filter(|size| size.is_finite() && *size >= 0.0 && *size <= f64::from(u32::MAX))
        .map(|size| size.round() as u32))
}

/// Reads a scroll speed multiplier written by another build: a finite non-negative number is
/// kept as it is, and a value that is no such number (negative or text) reads as absent.
fn lenient_scroll_speed<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<f64>, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(value
        .as_f64()
        .filter(|speed| speed.is_finite() && *speed >= 0.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A document that carries every key, so a key a section forgets shows up in its tests.
    fn full() -> DocumentSettings {
        DocumentSettings {
            interface_language: Some("de".to_string()),
            appearance: Some("dark".to_string()),
            accent_color: Some("purple".to_string()),
            markdown_style: Some("github".to_string()),
            terminal_font_size: Some(18),
            terminal_scroll_speed: Some(1.5),
            session_order: Some(DocumentSessionOrder {
                sessions: Some("recent".to_string()),
                active_projects: None,
                inactive_projects: None,
            }),
            resume_sessions_on_start: Some(true),
            auto_close_idle_shell_terminals: Some(true),
            run_in_background: Some(true),
            show_menu_bar_icon: Some(true),
            session_composer: Some(true),
            composer_send_key: Some("primary_enter".to_string()),
            keep_awake: Some(true),
            keep_awake_when: Some("always".to_string()),
            default_clone_dir: Some("~/code".to_string()),
            auto_pull_repositories: Some(true),
            git_workflow: Some(GitWorkflowSettings::default()),
            auto_approve_session_requests: Some(true),
            auto_approve_resume_requests: Some(true),
            auto_approve_branch_claims: Some(true),
            auto_approve_extension_changes: Some(true),
            auto_approve_account_switches: Some(true),
            auto_approve_handoffs: Some(true),
            auto_approve_scheduled_task_changes: Some(true),
            ask_questions_as_choices: Some(true),
            keep_sessions_in_own_project: Some(true),
            keyboard_shortcuts: Some(serde_json::json!({})),
            auto_delete_unresumable_archives: Some(true),
        }
    }

    #[test]
    fn a_section_keeps_only_its_own_keys_and_the_sections_make_up_the_document() {
        let document = full();
        assert_eq!(document.carried_sections(), SettingsSection::ALL);
        for section in SettingsSection::ALL {
            let only = document.clone().only(&[section]);
            assert_eq!(only.carried_sections(), [section]);
        }
        // Each key is in exactly one section's part: together the parts have as many keys as the
        // document, and putting them back gives it.
        let mut rebuilt = serde_json::Map::new();
        let mut parts = 0;
        for section in SettingsSection::ALL {
            let only = serde_json::to_value(document.clone().only(&[section])).unwrap();
            for (key, value) in only.as_object().unwrap() {
                parts += 1;
                rebuilt.insert(key.clone(), value.clone());
            }
        }
        let whole = serde_json::to_value(&document).unwrap();
        assert_eq!(parts, whole.as_object().unwrap().len());
        assert_eq!(serde_json::Value::Object(rebuilt), whole);
    }

    /// The keys a settings region writes, sorted.
    fn keys_of(settings: &DocumentSettings) -> Vec<String> {
        let mut keys: Vec<String> = serde_json::to_value(settings)
            .unwrap()
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        keys.sort();
        keys
    }

    #[test]
    fn general_and_appearance_carry_only_their_own_keys() {
        assert_eq!(
            keys_of(&full().only(&[SettingsSection::General])),
            [
                "auto_close_idle_shell_terminals",
                "composer_send_key",
                "interface_language",
                "keep_awake",
                "keep_awake_when",
                "resume_sessions_on_start",
                "run_in_background",
                "session_composer",
                "session_order",
                "show_menu_bar_icon",
            ]
        );
        assert_eq!(
            keys_of(&full().only(&[SettingsSection::Appearance])),
            [
                "accent_color",
                "appearance",
                "markdown_style",
                "terminal_font_size",
                "terminal_scroll_speed"
            ]
        );
    }

    #[test]
    fn an_unknown_accent_alone_round_trips_only_with_appearance() {
        let wire = serde_json::json!({ "accent_color": "future" });
        let settings: DocumentSettings = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(settings.carried_sections(), [SettingsSection::Appearance]);
        assert_eq!(
            serde_json::to_value(settings.clone().only(&[SettingsSection::Appearance])).unwrap(),
            wire
        );
        assert!(keys_of(&settings.only(&[SettingsSection::General])).is_empty());
    }

    #[test]
    fn the_send_key_travels_with_the_general_section_and_is_left_out_of_the_others() {
        let settings = DocumentSettings {
            composer_send_key: Some("primary_enter".to_string()),
            ..Default::default()
        };
        let general = settings.clone().only(&[SettingsSection::General]);
        assert_eq!(general.composer_send_key.as_deref(), Some("primary_enter"));
        for section in [
            SettingsSection::Appearance,
            SettingsSection::Git,
            SettingsSection::AgentBehavior,
            SettingsSection::KeyboardShortcuts,
            SettingsSection::Cleanup,
        ] {
            assert!(
                settings
                    .clone()
                    .only(&[section])
                    .composer_send_key
                    .is_none(),
                "{section:?}"
            );
        }
    }

    #[test]
    fn the_send_key_is_written_under_its_own_key_and_left_out_when_the_client_holds_none() {
        let held = DocumentSettings {
            composer_send_key: Some("primary_enter".to_string()),
            ..Default::default()
        };
        let written = serde_json::to_value(&held).unwrap();
        assert_eq!(written["composer_send_key"], "primary_enter");
        let read: DocumentSettings = serde_json::from_value(written).unwrap();
        assert_eq!(read.composer_send_key.as_deref(), Some("primary_enter"));
        let none = serde_json::to_value(DocumentSettings::default()).unwrap();
        assert!(none.get("composer_send_key").is_none());
    }

    #[test]
    fn a_document_holding_one_key_carries_the_section_that_key_belongs_to() {
        let general_keys: Vec<(&str, DocumentSettings)> = vec![
            (
                "interface_language",
                DocumentSettings {
                    interface_language: Some("de".to_string()),
                    ..Default::default()
                },
            ),
            (
                "session_order",
                DocumentSettings {
                    session_order: Some(DocumentSessionOrder {
                        sessions: Some("recent".to_string()),
                        active_projects: None,
                        inactive_projects: None,
                    }),
                    ..Default::default()
                },
            ),
            (
                "resume_sessions_on_start",
                DocumentSettings {
                    resume_sessions_on_start: Some(false),
                    ..Default::default()
                },
            ),
            (
                "run_in_background",
                DocumentSettings {
                    run_in_background: Some(false),
                    ..Default::default()
                },
            ),
            (
                "show_menu_bar_icon",
                DocumentSettings {
                    show_menu_bar_icon: Some(false),
                    ..Default::default()
                },
            ),
            (
                "session_composer",
                DocumentSettings {
                    session_composer: Some(false),
                    ..Default::default()
                },
            ),
            (
                "composer_send_key",
                DocumentSettings {
                    composer_send_key: Some("enter".to_string()),
                    ..Default::default()
                },
            ),
            (
                "keep_awake",
                DocumentSettings {
                    keep_awake: Some(false),
                    ..Default::default()
                },
            ),
            (
                "keep_awake_when",
                DocumentSettings {
                    keep_awake_when: Some("working".to_string()),
                    ..Default::default()
                },
            ),
            (
                "auto_close_idle_shell_terminals",
                DocumentSettings {
                    auto_close_idle_shell_terminals: Some(false),
                    ..Default::default()
                },
            ),
        ];
        for (key, settings) in general_keys {
            assert_eq!(
                settings.carried_sections(),
                [SettingsSection::General],
                "{key}"
            );
        }
        let appearance = DocumentSettings {
            appearance: Some("light".to_string()),
            ..Default::default()
        };
        assert_eq!(appearance.carried_sections(), [SettingsSection::Appearance]);
        let markdown = DocumentSettings {
            markdown_style: Some("github".to_string()),
            ..Default::default()
        };
        assert_eq!(markdown.carried_sections(), [SettingsSection::Appearance]);
        let font_size = DocumentSettings {
            terminal_font_size: Some(18),
            ..Default::default()
        };
        assert_eq!(font_size.carried_sections(), [SettingsSection::Appearance]);
        let scroll_speed = DocumentSettings {
            terminal_scroll_speed: Some(1.5),
            ..Default::default()
        };
        assert_eq!(
            scroll_speed.carried_sections(),
            [SettingsSection::Appearance]
        );
        assert!(DocumentSettings::default().carried_sections().is_empty());
    }

    #[test]
    fn a_document_holding_the_scheduled_task_approval_carries_the_agent_behavior_section() {
        let settings = DocumentSettings {
            auto_approve_scheduled_task_changes: Some(false),
            ..Default::default()
        };
        assert_eq!(
            settings.carried_sections(),
            [SettingsSection::AgentBehavior]
        );
        // Selecting another section leaves it out, and its own keeps it.
        let full = full();
        assert_eq!(
            full.clone()
                .only(&[SettingsSection::General])
                .auto_approve_scheduled_task_changes,
            None
        );
        assert_eq!(
            full.only(&[SettingsSection::AgentBehavior])
                .auto_approve_scheduled_task_changes,
            Some(true)
        );
    }

    /// What a document's `terminal_font_size` reads as, the rest of the document being absent.
    fn font_size_read_from(size: serde_json::Value) -> Option<u32> {
        serde_json::from_value::<DocumentSettings>(
            serde_json::json!({ "terminal_font_size": size }),
        )
        .expect("the document still parses")
        .terminal_font_size
    }

    #[test]
    fn a_terminal_font_size_reads_rounded_to_a_whole_pixel_and_is_not_clamped() {
        assert_eq!(font_size_read_from(serde_json::json!(15.6)), Some(16));
        assert_eq!(font_size_read_from(serde_json::json!(15.4)), Some(15));
        assert_eq!(font_size_read_from(serde_json::json!(18)), Some(18));
        assert_eq!(font_size_read_from(serde_json::json!(99)), Some(99));
        assert_eq!(font_size_read_from(serde_json::json!(0)), Some(0));
    }

    #[test]
    fn a_terminal_font_size_that_is_no_non_negative_number_in_range_reads_as_absent() {
        assert_eq!(font_size_read_from(serde_json::json!(-3)), None);
        assert_eq!(font_size_read_from(serde_json::json!(-0.4)), None);
        assert_eq!(font_size_read_from(serde_json::json!("big")), None);
        assert_eq!(font_size_read_from(serde_json::json!("18")), None);
        assert_eq!(font_size_read_from(serde_json::json!(null)), None);
        assert_eq!(font_size_read_from(serde_json::json!(true)), None);
        assert_eq!(
            font_size_read_from(serde_json::json!(5_000_000_000_u64)),
            None
        );
        assert_eq!(
            font_size_read_from(serde_json::json!(u64::from(u32::MAX))),
            Some(u32::MAX)
        );
    }

    #[test]
    fn a_missing_terminal_font_size_reads_as_absent() {
        let settings: DocumentSettings = serde_json::from_value(serde_json::json!({})).unwrap();
        assert_eq!(settings.terminal_font_size, None);
    }

    /// What a document's `terminal_scroll_speed` reads as, the rest of the document being absent.
    fn scroll_speed_read_from(speed: serde_json::Value) -> Option<f64> {
        serde_json::from_value::<DocumentSettings>(
            serde_json::json!({ "terminal_scroll_speed": speed }),
        )
        .expect("the document still parses")
        .terminal_scroll_speed
    }

    #[test]
    fn a_terminal_scroll_speed_reads_as_the_number_it_is_and_is_not_clamped() {
        assert_eq!(scroll_speed_read_from(serde_json::json!(1.5)), Some(1.5));
        assert_eq!(scroll_speed_read_from(serde_json::json!(1)), Some(1.0));
        assert_eq!(scroll_speed_read_from(serde_json::json!(0.25)), Some(0.25));
        assert_eq!(scroll_speed_read_from(serde_json::json!(40)), Some(40.0));
        assert_eq!(scroll_speed_read_from(serde_json::json!(0)), Some(0.0));
    }

    #[test]
    fn a_terminal_scroll_speed_that_is_no_finite_non_negative_number_reads_as_absent() {
        assert_eq!(scroll_speed_read_from(serde_json::json!(-1)), None);
        assert_eq!(scroll_speed_read_from(serde_json::json!(-0.5)), None);
        assert_eq!(scroll_speed_read_from(serde_json::json!("fast")), None);
        assert_eq!(scroll_speed_read_from(serde_json::json!("1.5")), None);
        assert_eq!(scroll_speed_read_from(serde_json::json!(null)), None);
        assert_eq!(scroll_speed_read_from(serde_json::json!(true)), None);
    }

    #[test]
    fn a_missing_terminal_scroll_speed_reads_as_absent() {
        let settings: DocumentSettings = serde_json::from_value(serde_json::json!({})).unwrap();
        assert_eq!(settings.terminal_scroll_speed, None);
    }

    #[test]
    fn the_sections_are_listed_in_settings_order_with_appearance_after_general() {
        assert_eq!(
            SettingsSection::ALL,
            [
                SettingsSection::General,
                SettingsSection::Appearance,
                SettingsSection::Git,
                SettingsSection::AgentBehavior,
                SettingsSection::KeyboardShortcuts,
                SettingsSection::Cleanup,
            ]
        );
        assert_eq!(SettingsSection::Appearance.wire_name(), "appearance");
        assert!(serde_json::from_str::<SettingsSection>("\"app_behavior\"").is_err());
    }

    #[test]
    fn a_section_is_written_on_the_wire_as_its_wire_name() {
        for section in SettingsSection::ALL {
            assert_eq!(
                serde_json::to_value(section).unwrap(),
                serde_json::Value::String(section.wire_name().to_string())
            );
        }
    }
}
