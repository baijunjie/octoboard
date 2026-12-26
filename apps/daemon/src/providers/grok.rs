//! Grok Build's descriptor, with its on-disk layout and the names in it only its own modules use.

use super::layout::{AgentLayout, ConfigDirVarNames};
use super::{
    agent_model_choice, agent_model_setting, AgentId, Capabilities, DeliveryQuirks,
    DetectionMarkers, InteractionKinds, ModelDisplay, NativeMemory, ProviderCode,
    ProviderDescriptor, QuotaWindowKind, QuotaWindowNaming, SessionWindowName, SettingChoice,
    SettingDescriptor, SettingKind, SwitchDefault, AGENT_MODEL_PARENT,
};

/// A Grok Build account's directory exists but Grok has never been run against it, so it carries
/// no login and no session history for the per-session home to link. A launch on it starts bare
/// against that directory, the code the reason; a switch to it is refused. `params` names `path`.
pub const HOME_NOT_INITIALIZED: ProviderCode =
    ProviderCode::error("provider.grok.home_not_initialized");
/// A Grok Build launch would run under Grok's sandbox, which the per-session home cannot
/// support, so it starts bare against the account's own home, the code the reason. `params` names
/// the `source` that sets the `profile`: an environment variable, or the file it is read from.
pub const SANDBOX_UNSUPPORTED: ProviderCode =
    ProviderCode::error("provider.grok.sandbox_unsupported");
/// A Grok Build launch left out `--no-leader`, which its release refused as it started, so where
/// the user's configuration turns leader mode on, a stop cuts off a running turn without Grok's
/// own shutdown. Standing, for the launch. No params.
pub const LEADER_NOT_OVERRIDDEN: ProviderCode =
    ProviderCode::notice("provider.grok.leader_not_overridden");

/// The settings of what an agent written for Claude Code runs on, one for each tier of Claude's models,
/// and for one written for Codex, one for each family of Codex's.
pub(crate) const AGENT_MODEL_HAIKU: &str = "agent_model_haiku";
pub(crate) const AGENT_MODEL_SONNET: &str = "agent_model_sonnet";
pub(crate) const AGENT_MODEL_OPUS: &str = "agent_model_opus";
pub(crate) const AGENT_MODEL_FABLE: &str = "agent_model_fable";
pub(crate) const AGENT_MODEL_LUNA: &str = "agent_model_luna";
pub(crate) const AGENT_MODEL_TERRA: &str = "agent_model_terra";
pub(crate) const AGENT_MODEL_SOL: &str = "agent_model_sol";
pub(crate) const AGENT_MODEL_ASTRA: &str = "agent_model_astra";

/// The newest of Grok's models, the newest of their faster variants, or the model of the agent that
/// starts it. Grok's models are versions of one family, no tiers, so neither of the first is a default.
const AGENT_MODEL_CHOICES: &[SettingChoice] = &[
    agent_model_choice("newest"),
    agent_model_choice("fast"),
    agent_model_choice(AGENT_MODEL_PARENT),
];

impl AgentId {
    pub const GROK: AgentId = AgentId(DESCRIPTOR.id);
}

/// The instruction file Grok Build reads from the working directory.
pub(crate) const GROK_INSTRUCTION_FILE: &str = "AGENTS.md";

/// Grok Build: `~/.grok`, a session's directory at
/// `sessions/<url-encoded working directory>/<id>/`, marked by its `usage.json`, holding the
/// conversation in `chat_history.jsonl` and its title in `summary.json`.
pub(crate) const LAYOUT: AgentLayout = AgentLayout {
    config_dir_var: "GROK_HOME",
    config_dir_var_names: ConfigDirVarNames::Directory,
    default_dir: ".grok",
    records_dir: GROK_RECORDS_DIR,
    archived_records_dir: None,
    record_level: 2,
    search_depth: 2,
    title_index: None,
    title_summary: Some(GROK_TITLE_SUMMARY),
};

/// Where Grok Build keeps its sessions' directories.
pub(crate) const GROK_RECORDS_DIR: &str = "sessions";

/// Grok Build's trust store, inside its configuration directory.
pub(crate) const GROK_TRUST_STORE: &str = "trusted_folders.toml";

/// The file inside a Grok Build session's directory that marks it as one.
pub(crate) const GROK_SESSION_MARKER: &str = "usage.json";

/// The file inside a Grok Build session's directory that holds the conversation.
pub(crate) const GROK_CONVERSATION_FILE: &str = "chat_history.jsonl";

/// The file inside a Grok Build session's directory that holds its title and how it was
/// configured.
pub(crate) const GROK_TITLE_SUMMARY: &str = "summary.json";

/// Grok Build's sign-in.
pub(crate) const GROK_SIGN_IN_FILE: &str = "auth.json";

/// Grok Build's own configuration file.
pub(crate) const GROK_CONFIG_FILE: &str = "config.toml";

/// Grok Build's cached model catalogue.
pub(crate) const GROK_MODELS_CACHE: &str = "models_cache.json";

pub(super) const DESCRIPTOR: ProviderDescriptor = ProviderDescriptor {
    id: "grok",
    label: "Grok Build",
    short_name: "Grok",
    install_url: "https://docs.x.ai/build/overview",
    binary: "grok",
    layout: &LAYOUT,
    detection: DetectionMarkers {
        own: &[".grok"],
        generic: &["AGENTS.md", ".agents"],
    },
    inherited_session_vars: &[
        "GROK_AGENT",
        "GROK_HOOK_EVENT",
        "GROK_HOOK_NAME",
        "GROK_SESSION_ID",
        "GROK_WORKSPACE_ROOT",
    ],
    command_environment: &[
        ("AWS_PAGER", ""),
        ("CARGO_TERM_PROGRESS_WHEN", "always"),
        ("CARGO_TERM_PROGRESS_WIDTH", "80"),
        ("CLICOLOR", "1"),
        ("CLICOLOR_FORCE", "1"),
        ("FORCE_COLOR", "1"),
        ("GH_PAGER", "cat"),
        ("GIT_EDITOR", "true"),
        ("GIT_PAGER", "cat"),
        ("GIT_SEQUENCE_EDITOR", "true"),
        ("GIT_TERMINAL_PROMPT", "0"),
        ("GPG_TTY", ""),
        ("GRADLE_OPTS", "-Dorg.gradle.console=rich"),
        ("MANPAGER", "cat"),
        ("MAVEN_OPTS", "-Dstyle.color=always"),
        ("NO_COLOR", "1"),
        ("NPM_CONFIG_PROGRESS", "true"),
        ("PAGER", "cat"),
        ("PIP_PROGRESS_BAR", "on"),
        ("SYSTEMD_PAGER", "cat"),
    ],
    instruction_file: GROK_INSTRUCTION_FILE,
    // A line `@AGENTS.md` reaches the model as written (Grok Build 1.0.77).
    instruction_import_prefix: None,
    // Grok Build presents an MCP tool as `<server>__<tool>`, with nothing before it.
    tool_name_prefix: "",
    tool_name_separator: "__",
    ask_question_tool: Some("ask_user_question"),
    quit_keys: None,
    capabilities: Capabilities {
        preallocates_session_id: true,
        hook_script: true,
        status_line: false,
        reset_credits: false,
        native_app_scheme: None,
        per_session_trust: true,
        // A hub session's launch writes the workspace's directory into the session's own copy
        // of the trust store (`crate::adapter::grok`), which Grok Build 1.0.92 takes without
        // asking and which goes with the session's home. Measured in
        // `docs/agent-cli-reference.md`, "Folder-trust confirmations".
        workspace_trust: super::HubDirectoryTrust::PerLaunch,
        config_sharing: true,
        owned_accounts: true,
        login_flow: true,
        mcp_inventory: true,
        // Read from the 1.0.89 binary, not measured: it runs each command in its own process group
        // (`posix_spawnattr_setpgroup`, `setpgid`) and kills child groups with `killpg`; headless
        // runs stop their background work on exit, an interactive exit was not tried.
        ends_command_groups_on_exit: true,
        helper_process_markers: &[],
        delivery: DeliveryQuirks {
            confirms_by_reported_prompt: false,
            holds_report_for_completion_notice: false,
            resume_instruction_as_launch_prompt: false,
        },
        interactions: InteractionKinds::ALL,
        message_images: true,
        slash_commands: true,
        skill_mention: None,
        extensions: super::ExtensionSupport::NATIVE,
        // An `[mcp_servers.<name>]` of the session's `config.toml` copy beats every other source
        // (1.0.100, measured).
        overrides_account_mcp_servers: true,
        connector_cwd: false,
    },
    quota_windows: QuotaWindowNaming {
        kinds: &[QuotaWindowKind::CreditPeriod],
        session_window: SessionWindowName::FiveHour,
        weekly_all_models: false,
        credit_period: None,
    },
    model_display: ModelDisplay::PLAIN,
    compatibility_source: false,
    native_memory: NativeMemory::Switchable,
    settings: &[
        SettingDescriptor {
            id: "approval_mode",
            kind: SettingKind::Choice {
                choices: &[
                    SettingChoice {
                        value: "ask",
                        confirm: false,
                    },
                    SettingChoice {
                        value: "auto",
                        confirm: false,
                    },
                    SettingChoice {
                        value: "always_approve",
                        confirm: true,
                    },
                ],
                default: None,
            },
            // A process-local permission flag travels with the settings, without changing the account's files.
            exported: true,
            shown_to_agents: false,
            compatibility_with: None,
        },
        SettingDescriptor {
            id: "claude_compatibility",
            kind: SettingKind::Switch {
                default: SwitchDefault::Off,
            },
            exported: true,
            shown_to_agents: true,
            compatibility_with: Some("claude"),
        },
        SettingDescriptor {
            id: "codex_compatibility",
            kind: SettingKind::Switch {
                default: SwitchDefault::Off,
            },
            exported: true,
            shown_to_agents: true,
            compatibility_with: Some("codex"),
        },
        agent_model_setting(AGENT_MODEL_HAIKU, AGENT_MODEL_CHOICES, "parent"),
        agent_model_setting(AGENT_MODEL_SONNET, AGENT_MODEL_CHOICES, "parent"),
        agent_model_setting(AGENT_MODEL_OPUS, AGENT_MODEL_CHOICES, "parent"),
        agent_model_setting(AGENT_MODEL_FABLE, AGENT_MODEL_CHOICES, "parent"),
        agent_model_setting(AGENT_MODEL_LUNA, AGENT_MODEL_CHOICES, "parent"),
        agent_model_setting(AGENT_MODEL_TERRA, AGENT_MODEL_CHOICES, "parent"),
        agent_model_setting(AGENT_MODEL_SOL, AGENT_MODEL_CHOICES, "parent"),
        agent_model_setting(AGENT_MODEL_ASTRA, AGENT_MODEL_CHOICES, "parent"),
    ],
    codes: &[
        HOME_NOT_INITIALIZED,
        SANDBOX_UNSUPPORTED,
        LEADER_NOT_OVERRIDDEN,
    ],
    extension_formats: super::ExtensionFormats::NONE,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn its_launch_overrides_are_these_compatibility_switches() {
        let overridable: Vec<_> = AgentId::GROK
            .descriptor()
            .overridable_settings()
            .map(|setting| setting.id)
            .collect();
        assert_eq!(overridable, ["claude_compatibility", "codex_compatibility"]);
    }

    #[test]
    fn the_layout_names_are_the_ones_grok_build_writes() {
        assert_eq!(AgentId::GROK.descriptor().layout, &LAYOUT);
        assert_eq!(
            LAYOUT,
            AgentLayout {
                config_dir_var: "GROK_HOME",
                config_dir_var_names: ConfigDirVarNames::Directory,
                default_dir: ".grok",
                records_dir: "sessions",
                archived_records_dir: None,
                record_level: 2,
                search_depth: 2,
                title_index: None,
                title_summary: Some("summary.json"),
            }
        );
        assert_eq!(GROK_RECORDS_DIR, "sessions");
        assert_eq!(GROK_TRUST_STORE, "trusted_folders.toml");
        assert_eq!(GROK_SESSION_MARKER, "usage.json");
        assert_eq!(GROK_CONVERSATION_FILE, "chat_history.jsonl");
        assert_eq!(GROK_TITLE_SUMMARY, "summary.json");
        assert_eq!(GROK_SIGN_IN_FILE, "auth.json");
        assert_eq!(GROK_CONFIG_FILE, "config.toml");
        assert_eq!(GROK_MODELS_CACHE, "models_cache.json");
    }

    /// Its session directories are matched by position (`RecordStore::indexed` on the last level
    /// of the walk), which is the record's own level only while the search goes exactly that deep.
    #[test]
    fn the_search_goes_exactly_as_deep_as_a_session_directory_sits() {
        assert_eq!(LAYOUT.search_depth, LAYOUT.record_level);
    }

    #[test]
    fn its_codes_are_of_the_kind_they_are_used_with() {
        use super::super::ProviderCodeKind::{Error, Notice};
        assert_eq!(
            (
                HOME_NOT_INITIALIZED.kind,
                SANDBOX_UNSUPPORTED.kind,
                LEADER_NOT_OVERRIDDEN.kind
            ),
            (Error, Error, Notice)
        );
        assert_eq!(
            DESCRIPTOR.codes,
            [
                HOME_NOT_INITIALIZED,
                SANDBOX_UNSUPPORTED,
                LEADER_NOT_OVERRIDDEN
            ]
        );
    }
}
