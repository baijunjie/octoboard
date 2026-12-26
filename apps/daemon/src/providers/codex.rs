//! Codex's descriptor, with its on-disk layout and the names in it only its own modules use.

use std::time::Duration;

use super::layout::{AgentLayout, ConfigDirVarNames};
use super::{
    agent_model_choice, agent_model_setting, AgentId, Capabilities, DeliveryQuirks,
    DetectionMarkers, InteractionKinds, ModelDisplay, NativeMemory, ProviderCode,
    ProviderDescriptor, QuotaWindowKind, QuotaWindowNaming, SessionWindowName, SettingChoice,
    SettingDescriptor, SettingKind, SwitchDefault, AGENT_MODEL_PARENT,
};
use crate::platform::term::{Input, QuitKeys};

/// A `start_account_login` for a Codex account while another Codex account is being signed in:
/// Codex's browser flow holds one fixed local port. No `params`.
pub const LOGIN_BUSY: ProviderCode = ProviderCode::error("provider.codex.login_busy");
/// Reopening a Codex session was refused because `codex unarchive` could not bring its archived
/// rollout back. The session is left as it was. `params` names `detail`.
pub const UNARCHIVE_FAILED: ProviderCode = ProviderCode::error("provider.codex.unarchive_failed");

/// Codex's binary is an npm shim whose package ships no native program to start in its place, so
/// the program that carries Octoboard's additions is not there. Raised as the reason the launch
/// started Codex bare, through its shim (`launch_enhancements_unavailable`). No `params`.
pub const NATIVE_PROGRAM_MISSING: ProviderCode =
    ProviderCode::error("provider.codex.native_program_missing");

/// Messages for a Codex session whose private app server takes them (into the running turn or
/// Codex's own queue) have waited a while for Codex to take them; the notice names no cause. Once
/// the session's conversation is known they are not written into the terminal, which may be
/// showing another task; they go in once Codex takes them, and the notice is withdrawn then, or
/// when the server ends. No `params`.
pub const MESSAGES_HELD: ProviderCode = ProviderCode::notice("provider.codex.messages_held");

/// Codex exited as it started with Octoboard's additions and was started again without its hooks
/// and its private app server: the version-sensitive part of the launch, left out where the exit
/// named no setting Codex refused. Standing for the launch. No `params`.
pub const HOOKS_LEFT_OUT: ProviderCode = ProviderCode::notice("provider.codex.hooks_left_out");
/// Codex exited as it started, refusing the value Octoboard set for one configuration key, and was
/// started again without that key's override. Standing for the launch. `params` names `key`.
pub const SETTING_LEFT_OUT: ProviderCode = ProviderCode::notice("provider.codex.setting_left_out");
/// Codex exited as it started, refusing one of the permission keys Octoboard sets for the
/// session's permission approval, and was started again without any of the three, so Codex's own
/// configuration decides what it may do. Standing for the launch. `params` names `key`.
pub const PERMISSIONS_LEFT_OUT: ProviderCode =
    ProviderCode::notice("provider.codex.permissions_left_out");

/// Relocation cannot read the target account's configuration. Params: path, stage, cause, detail.
pub const RELOCATION_CONFIG_UNREADABLE: ProviderCode =
    ProviderCode::error("provider.codex.relocation_config_unreadable");
/// Relocation cannot determine the thread database directory. Params: path, stage, cause, detail.
pub const RELOCATION_HOME_UNLOCATABLE: ProviderCode =
    ProviderCode::error("provider.codex.relocation_home_unlocatable");

impl AgentId {
    pub const CODEX: AgentId = AgentId(DESCRIPTOR.id);
}

/// The instruction file Codex reads from the working directory.
pub(crate) const CODEX_INSTRUCTION_FILE: &str = "AGENTS.md";

/// Codex: `~/.codex`, a thread's rollouts at
/// `sessions/<year>/<month>/<day>/rollout-<start>-<thread id>.jsonl` (`.jsonl.zst` once compressed;
/// a later history segment adds `_<segment id>`), moved under `archived_sessions/` by
/// `codex archive`; the thread names in `session_index.jsonl`, the thread state in
/// `state_<generation>.sqlite`.
pub(crate) const LAYOUT: AgentLayout = AgentLayout {
    config_dir_var: "CODEX_HOME",
    config_dir_var_names: ConfigDirVarNames::Directory,
    default_dir: ".codex",
    records_dir: CODEX_RECORDS_DIR,
    archived_records_dir: Some(CODEX_ARCHIVED_DIR),
    record_level: 4,
    search_depth: 6,
    title_index: Some(CODEX_TITLE_INDEX),
    title_summary: None,
};

/// Where Codex keeps a thread's rollouts.
pub(crate) const CODEX_RECORDS_DIR: &str = "sessions";

/// Where `codex archive` moves a thread's rollouts, filed as under `sessions/`.
pub(crate) const CODEX_ARCHIVED_DIR: &str = "archived_sessions";

/// Codex's index of thread names, one line per name given.
pub(crate) const CODEX_TITLE_INDEX: &str = "session_index.jsonl";

/// The start of every Codex rollout's name.
pub(crate) const CODEX_ROLLOUT_PREFIX: &str = "rollout-";

/// The end of a Codex rollout's name.
pub(crate) const CODEX_ROLLOUT_SUFFIX: &str = ".jsonl";

/// The end of a Codex rollout's name once Codex has compressed it (it does so for rollouts older
/// than a week).
pub(crate) const CODEX_COMPRESSED_ROLLOUT_SUFFIX: &str = ".jsonl.zst";

/// Codex's prompt history, one line per prompt.
pub(crate) const CODEX_PROMPT_HISTORY: &str = "history.jsonl";

/// What a Codex thread state database's name starts and ends with, around its schema generation,
/// which a newer Codex may raise.
pub(crate) const CODEX_STATE_DATABASE: (&str, &str) = ("state_", ".sqlite");

/// Codex's sign-in.
pub(crate) const CODEX_SIGN_IN_FILE: &str = "auth.json";

/// Codex's own configuration file.
pub(crate) const CODEX_CONFIG_FILE: &str = "config.toml";

/// Codex's cached model catalogue.
pub(crate) const CODEX_MODELS_CACHE: &str = "models_cache.json";

/// The settings that say which of Codex's model families an agent written for Claude Code runs on,
/// one for each tier of Claude's models. A family is what the last part of a model's id says
/// (`gpt-6-sol`); which of its versions is meant is for each launch to say (`crate::adapter::codex`),
/// so none is written here.
pub(crate) const AGENT_MODEL_HAIKU: &str = "agent_model_haiku";
pub(crate) const AGENT_MODEL_SONNET: &str = "agent_model_sonnet";
pub(crate) const AGENT_MODEL_OPUS: &str = "agent_model_opus";
pub(crate) const AGENT_MODEL_FABLE: &str = "agent_model_fable";

const AGENT_MODEL_CHOICES: &[SettingChoice] = &[
    agent_model_choice("luna"),
    agent_model_choice("terra"),
    agent_model_choice("sol"),
    agent_model_choice("astra"),
    agent_model_choice(AGENT_MODEL_PARENT),
];

pub(super) const DESCRIPTOR: ProviderDescriptor = ProviderDescriptor {
    id: "codex",
    label: "Codex",
    short_name: "Codex",
    install_url: "https://github.com/openai/codex",
    binary: "codex",
    layout: &LAYOUT,
    detection: DetectionMarkers {
        own: &[".codex"],
        generic: &["AGENTS.md", ".agents"],
    },
    // What 0.167.1 sets for the commands it runs that marks them as its session's; the colour,
    // pager and locale switches it sets beside them are `command_environment`.
    inherited_session_vars: &[
        "CODEX_APPLY_PATCH_PRESERVE_LINE_ENDINGS",
        "CODEX_CI",
        "CODEX_SANDBOX",
        "CODEX_SESSION_ID",
        "CODEX_THREAD_ID",
        "CODEX_TOOL_CALL_ID",
        "CODEX_VERSION",
    ],
    command_environment: &[
        ("GH_PAGER", "cat"),
        ("GIT_PAGER", "cat"),
        ("LC_ALL", "C.UTF-8"),
        ("LC_CTYPE", "C.UTF-8"),
        ("NO_COLOR", "1"),
        ("PAGER", "cat"),
    ],
    instruction_file: CODEX_INSTRUCTION_FILE,
    instruction_import_prefix: None,
    tool_name_prefix: "mcp__",
    tool_name_separator: "__",
    // Its structured-question features are off in the measured version.
    ask_question_tool: None,
    // Ending its console ends it at once, the turn lost and no `SessionEnd`; a Ctrl-C quits a turn
    // and the second Ctrl-C the CLI, which then finishes in up to about five seconds.
    quit_keys: Some(QuitKeys {
        key: &[Input::Ctrl('c')],
        presses: 2,
        apart: Duration::from_millis(650),
        wait: Duration::from_secs(6),
    }),
    capabilities: Capabilities {
        // Its id becomes known from the first hook payload.
        preallocates_session_id: false,
        hook_script: true,
        status_line: false,
        reset_credits: true,
        // The ChatGPT app, which hosts Codex and registers `codex:`.
        native_app_scheme: Some("codex"),
        per_session_trust: false,
        // Codex asks only inside a git repository, so a workspace's directory is asked about only
        // where a repository holds it (a home directory kept in git, say). There Codex 0.167.1
        // has no way for one launch: a `-c projects."<path>".trust_level="trusted"` override, for
        // the directory or for the repository's root, left the confirmation up. Measured in
        // `docs/agent-cli-reference.md`, "Folder-trust confirmations".
        workspace_trust: super::HubDirectoryTrust::Answered,
        config_sharing: true,
        owned_accounts: true,
        login_flow: true,
        mcp_inventory: true,
        // Measured: its commands still running as it exits have their groups killed, each led by
        // a direct child of the process that runs commands (its private app server where it has
        // one).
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
        // Codex invokes a skill named as `$name` anywhere a word starts.
        skill_mention: Some(super::SkillMention {
            prefix: "$",
            anywhere: true,
        }),
        // Skills through the private app server's runtime skill roots; a session without that server,
        // or whose server refuses them, has the skill index instead (`crate::adapter::codex`).
        // A plugin's agents as roles of the launch's configuration (`agents`), its commands as skills
        // only the user invokes (`commands`), its hooks not at all.
        extensions: super::ExtensionSupport {
            plugin_agents: super::ExtensionDelivery::Native,
            plugin_commands: super::ExtensionDelivery::Native,
            ..super::ExtensionSupport::NATIVE_SKILLS
        },
        // `-c mcp_servers.<name>` is merged into the account's entry key by key, so the account's
        // `env`, `cwd` and `enabled_tools` would stay (0.167.1, measured): the account's is kept.
        overrides_account_mcp_servers: false,
        connector_cwd: true,
    },
    quota_windows: QuotaWindowNaming {
        kinds: &[QuotaWindowKind::Session, QuotaWindowKind::Weekly],
        session_window: SessionWindowName::FiveHour,
        weekly_all_models: false,
        credit_period: None,
    },
    model_display: ModelDisplay::PLAIN,
    compatibility_source: true,
    native_memory: NativeMemory::Switchable,
    settings: &[
        SettingDescriptor {
            id: "approval_reviewer",
            kind: SettingKind::Choice {
                choices: &[
                    SettingChoice {
                        value: "user",
                        confirm: false,
                    },
                    SettingChoice {
                        value: "auto_review",
                        confirm: false,
                    },
                    SettingChoice {
                        value: "full_access",
                        confirm: true,
                    },
                ],
                default: None,
            },
            // Only a launch flag, like Claude Code's `approval_mode`: it travels, and an agent
            // never reads or changes it.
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
        agent_model_setting(AGENT_MODEL_HAIKU, AGENT_MODEL_CHOICES, "luna"),
        agent_model_setting(AGENT_MODEL_SONNET, AGENT_MODEL_CHOICES, "sol"),
        agent_model_setting(AGENT_MODEL_OPUS, AGENT_MODEL_CHOICES, "astra"),
        agent_model_setting(AGENT_MODEL_FABLE, AGENT_MODEL_CHOICES, "astra"),
    ],
    codes: &[
        RELOCATION_CONFIG_UNREADABLE,
        RELOCATION_HOME_UNLOCATABLE,
        LOGIN_BUSY,
        UNARCHIVE_FAILED,
        NATIVE_PROGRAM_MISSING,
        MESSAGES_HELD,
        HOOKS_LEFT_OUT,
        SETTING_LEFT_OUT,
        PERMISSIONS_LEFT_OUT,
    ],
    // `docs/agent-cli-reference.md`, "Plugin marketplaces".
    extension_formats: super::ExtensionFormats {
        plugin: Some(super::PluginFormat {
            manifest: ".codex-plugin/plugin.json",
        }),
        marketplace: Some(super::MarketplaceFormat {
            catalogue: ".agents/plugins/marketplace.json",
            plugin_root: false,
            // Nothing in `docs/agent-cli-reference.md` says a Codex entry can be the manifest.
            entry_manifest: false,
            catalogue_only_keys: &[],
        }),
    },
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn its_launch_overrides_are_these_compatibility_switches() {
        let overridable: Vec<_> = AgentId::CODEX
            .descriptor()
            .overridable_settings()
            .map(|setting| setting.id)
            .collect();
        assert_eq!(overridable, ["claude_compatibility"]);
    }

    #[test]
    fn the_layout_names_are_the_ones_codex_writes() {
        assert_eq!(AgentId::CODEX.descriptor().layout, &LAYOUT);
        assert_eq!(
            LAYOUT,
            AgentLayout {
                config_dir_var: "CODEX_HOME",
                config_dir_var_names: ConfigDirVarNames::Directory,
                default_dir: ".codex",
                records_dir: "sessions",
                archived_records_dir: Some("archived_sessions"),
                record_level: 4,
                search_depth: 6,
                title_index: Some("session_index.jsonl"),
                title_summary: None,
            }
        );
        assert_eq!(CODEX_RECORDS_DIR, "sessions");
        assert_eq!(CODEX_ARCHIVED_DIR, "archived_sessions");
        assert_eq!(CODEX_TITLE_INDEX, "session_index.jsonl");
        assert_eq!(CODEX_ROLLOUT_PREFIX, "rollout-");
        assert_eq!(CODEX_ROLLOUT_SUFFIX, ".jsonl");
        assert_eq!(CODEX_COMPRESSED_ROLLOUT_SUFFIX, ".jsonl.zst");
        assert_eq!(CODEX_PROMPT_HISTORY, "history.jsonl");
        assert_eq!(CODEX_STATE_DATABASE, ("state_", ".sqlite"));
        assert_eq!(CODEX_SIGN_IN_FILE, "auth.json");
        assert_eq!(CODEX_CONFIG_FILE, "config.toml");
        assert_eq!(CODEX_MODELS_CACHE, "models_cache.json");
    }

    #[test]
    fn its_codes_are_of_the_kind_they_are_used_with() {
        use super::super::ProviderCodeKind::{Error, Notice};
        assert_eq!(
            [
                RELOCATION_CONFIG_UNREADABLE.kind,
                RELOCATION_HOME_UNLOCATABLE.kind,
                LOGIN_BUSY.kind,
                UNARCHIVE_FAILED.kind,
                NATIVE_PROGRAM_MISSING.kind,
                MESSAGES_HELD.kind,
                HOOKS_LEFT_OUT.kind,
                SETTING_LEFT_OUT.kind,
                PERMISSIONS_LEFT_OUT.kind
            ],
            [Error, Error, Error, Error, Error, Notice, Notice, Notice, Notice]
        );
        assert_eq!(
            DESCRIPTOR.codes,
            [
                RELOCATION_CONFIG_UNREADABLE,
                RELOCATION_HOME_UNLOCATABLE,
                LOGIN_BUSY,
                UNARCHIVE_FAILED,
                NATIVE_PROGRAM_MISSING,
                MESSAGES_HELD,
                HOOKS_LEFT_OUT,
                SETTING_LEFT_OUT,
                PERMISSIONS_LEFT_OUT
            ]
        );
    }

    #[test]
    fn a_skill_is_named_with_a_dollar_sign_anywhere_a_word_starts() {
        assert_eq!(
            AgentId::CODEX.descriptor().capabilities.skill_mention,
            Some(super::super::SkillMention {
                prefix: "$",
                anywhere: true
            })
        );
    }
}
