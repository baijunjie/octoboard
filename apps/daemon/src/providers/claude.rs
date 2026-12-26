//! Claude Code's descriptor, with its on-disk layout and the names in it only its own modules use.

use super::layout::{AgentLayout, ConfigDirVarNames};
use super::{
    agent_model_choice, agent_model_setting, AgentId, Capabilities, DeliveryQuirks,
    DetectionMarkers, InteractionKinds, ModelDisplay, NativeMemory, ProviderCode,
    ProviderDescriptor, QuotaWindowKind, QuotaWindowNaming, SessionWindowName, SettingChoice,
    SettingDescriptor, SettingKind, SwitchDefault, AGENT_MODEL_PARENT,
};

/// The settings that say which of Claude's models an agent written for Codex runs on, one for each of
/// Codex's model families. A choice is the alias of a tier's newest model, never a version.
pub(crate) const AGENT_MODEL_LUNA: &str = "agent_model_luna";
pub(crate) const AGENT_MODEL_TERRA: &str = "agent_model_terra";
pub(crate) const AGENT_MODEL_SOL: &str = "agent_model_sol";
pub(crate) const AGENT_MODEL_ASTRA: &str = "agent_model_astra";

const AGENT_MODEL_CHOICES: &[SettingChoice] = &[
    agent_model_choice("haiku"),
    agent_model_choice("sonnet"),
    agent_model_choice("opus"),
    agent_model_choice("fable"),
    agent_model_choice(AGENT_MODEL_PARENT),
];

/// Claude Code is not yet trusted with the session's directory, so the project's own `allow`
/// rules are ignored until its trust prompt is answered. No `params`.
pub const WORKSPACE_UNTRUSTED: ProviderCode =
    ProviderCode::notice("provider.claude.workspace_untrusted");

impl AgentId {
    pub const CLAUDE: AgentId = AgentId(DESCRIPTOR.id);
}

/// The instruction file Claude Code reads from the working directory.
pub(crate) const CLAUDE_INSTRUCTION_FILE: &str = "CLAUDE.md";

/// Claude Code's plugin format: the manifest `.claude-plugin/plugin.json`, which names the plugin
/// (one without it is named after its directory), and which GitHub Copilot CLI reads too
/// (`docs/agent-cli-reference.md`, "Skills and plugins per launch").
pub(crate) const PLUGIN_FORMAT: super::PluginFormat = super::PluginFormat {
    manifest: ".claude-plugin/plugin.json",
};

/// Where Claude Code keeps its transcripts, one directory per working directory.
pub(crate) const CLAUDE_RECORDS_DIR: &str = "projects";

/// Claude Code: `~/.claude`, a session's transcript at
/// `projects/<working directory slug>/<id>.jsonl` with the directory `<id>` beside it holding its
/// subagents' transcripts and tool results, and its rewind checkpoints in `file-history/<id>`. No
/// sign-in file of it is read; the account's email is in `.claude.json`, which lies outside the
/// directory unless one is exported (`crate::adapter::claude::settings::global_config_file`).
pub(crate) const LAYOUT: AgentLayout = AgentLayout {
    config_dir_var: "CLAUDE_CONFIG_DIR",
    config_dir_var_names: ConfigDirVarNames::Directory,
    default_dir: ".claude",
    records_dir: CLAUDE_RECORDS_DIR,
    archived_records_dir: None,
    record_level: 2,
    search_depth: 2,
    title_index: None,
    title_summary: None,
};

/// Claude Code's user settings, inside its configuration directory.
pub(crate) const CLAUDE_SETTINGS_FILE: &str = "settings.json";

/// Claude Code's key bindings, inside its configuration directory.
pub(crate) const CLAUDE_KEY_BINDINGS: &str = "keybindings.json";

/// What follows the session id in the name of Claude Code's transcript.
pub(crate) const CLAUDE_TRANSCRIPT_SUFFIX: &str = ".jsonl";

/// Claude Code's rewind checkpoints, a directory per session id.
pub(crate) const CLAUDE_CHECKPOINTS_DIR: &str = "file-history";

/// Claude Code's prompt history, one line per prompt.
pub(crate) const CLAUDE_PROMPT_HISTORY: &str = "history.jsonl";

/// Where Claude Code caches the model catalogue of each account that has used this configuration
/// directory, inside it: one `<organization>-<account hash>-cc.json` file per account.
pub(crate) const CLAUDE_MODEL_CATALOGUE_DIR: &str = "cache/model-catalog";

pub(super) const DESCRIPTOR: ProviderDescriptor = ProviderDescriptor {
    id: "claude",
    label: "Claude Code",
    short_name: "Claude",
    install_url: "https://code.claude.com/docs/en/setup",
    binary: "claude",
    layout: &LAYOUT,
    detection: DetectionMarkers {
        own: &["CLAUDE.md", ".claude"],
        generic: &[],
    },
    // Claude Code reads only this spelling, not `AGENTS.md`.
    inherited_session_vars: &[
        "AI_AGENT",
        "CLAUDECODE",
        "CLAUDE_CODE_BRIDGE_MCP_CARRIER",
        "CLAUDE_CODE_BRIDGE_OWNER_ACCOUNT_UUID",
        "CLAUDE_CODE_BRIDGE_OWNER_ORG_UUID",
        "CLAUDE_CODE_CHILD_NOTES_DIR",
        "CLAUDE_CODE_CHILD_SESSION",
        "CLAUDE_CODE_ENTRYPOINT",
        "CLAUDE_CODE_ENVIRONMENT_KIND",
        "CLAUDE_CODE_EXECPATH",
        "CLAUDE_CODE_MESSAGING_SOCKET",
        "CLAUDE_CODE_MESSAGING_TOKEN",
        "CLAUDE_CODE_SESSION_ATTENDED",
        "CLAUDE_CODE_SESSION_ID",
        "CLAUDE_CODE_SSE_PORT",
        "CLAUDE_CODE_WORKER_EPOCH",
        "CLAUDE_EFFORT",
        "CLAUDE_PID",
        "CLAUDE_PROJECT_DIR",
    ],
    command_environment: &[
        ("COREPACK_ENABLE_AUTO_PIN", "0"),
        ("GIT_EDITOR", "true"),
        ("NoDefaultCurrentDirectoryInExePath", "1"),
    ],
    instruction_file: CLAUDE_INSTRUCTION_FILE,
    // A line `@AGENTS.md` loads that file's text, with no confirmation for a file inside the
    // working directory (Claude Code 2.1.319).
    instruction_import_prefix: Some("@"),
    tool_name_prefix: "mcp__",
    tool_name_separator: "__",
    ask_question_tool: Some("AskUserQuestion"),
    quit_keys: None,
    capabilities: Capabilities {
        preallocates_session_id: true,
        hook_script: false,
        status_line: true,
        reset_credits: false,
        // The Claude app, which registers `claude:`.
        native_app_scheme: Some("claude"),
        per_session_trust: false,
        // Claude Code 2.1.330 documents no way to trust a folder for one interactive launch: its
        // help names none, and `--trust-workspace` belongs to `claude ultrareview` alone. The one
        // measured to skip the screen and record nothing, the undocumented
        // `CLAUDE_CODE_SANDBOXED`, declares the whole process sandboxed and so trusts every folder
        // the session reaches, not the workspace's alone; it is not used. Measured in
        // `docs/agent-cli-reference.md`, "Folder-trust confirmations".
        workspace_trust: super::HubDirectoryTrust::Answered,
        config_sharing: true,
        owned_accounts: true,
        login_flow: true,
        mcp_inventory: true,
        // Measured: on exit it kills the group of each shell it still runs, a shell that leads a
        // group of its own as a direct child of the agent.
        ends_command_groups_on_exit: true,
        // Claude Code starts a git file-system monitor daemon per session through a wrapper that
        // leads a session of its own and ends its group when the agent's pipe on fd 3 closes, so
        // it always ends with the agent: `/bin/sh -c exec 3<&0; "$@" & watcher=$!; (read -r _
        // <&3; kill 0) & stopper=$!; wait $watcher; kill $stopper sh /usr/bin/git -c ...
        // fsmonitor--daemon run`, a direct child of the agent (measured on 2.1.345). The marker is
        // the wrapper's script, which no command of the user's holds: a background command of
        // theirs runs under the `eval '<command>'` shell, so `git fsmonitor--daemon run` typed by
        // the user is not matched.
        helper_process_markers: &["exec 3<&0; \"$@\" & watcher=$!; (read -r _ <&3; kill 0)"],
        delivery: DeliveryQuirks {
            confirms_by_reported_prompt: true,
            holds_report_for_completion_notice: true,
            resume_instruction_as_launch_prompt: true,
        },
        interactions: InteractionKinds::ALL,
        message_images: true,
        slash_commands: true,
        // Claude Code runs a skill, or a custom command, typed as `/name` at the start of a message.
        skill_mention: Some(super::SkillMention {
            prefix: "/",
            anywhere: false,
        }),
        extensions: super::ExtensionSupport::NATIVE,
        // `--mcp-config` takes the place of the account's server of the same name, and a plugin
        // loaded whole has its server denied in `--settings` (2.1.337, measured).
        overrides_account_mcp_servers: true,
        connector_cwd: false,
    },
    quota_windows: QuotaWindowNaming {
        kinds: &[
            QuotaWindowKind::Session,
            QuotaWindowKind::Weekly,
            QuotaWindowKind::WeeklyModel,
        ],
        session_window: SessionWindowName::Session,
        weekly_all_models: true,
        credit_period: None,
    },
    model_display: ModelDisplay {
        family_version: true,
        id_prefix: Some("claude-"),
        aliases: &["fable", "opus", "sonnet", "haiku"],
        // The alias Claude Code accepted before its list stopped offering it.
        retired: &["best"],
    },
    compatibility_source: true,
    native_memory: NativeMemory::Switchable,
    settings: &[
        SettingDescriptor {
            id: "approval_mode",
            kind: SettingKind::Choice {
                choices: &[
                    SettingChoice {
                        value: "auto",
                        confirm: false,
                    },
                    SettingChoice {
                        value: "manual",
                        confirm: false,
                    },
                    SettingChoice {
                        value: "accept_edits",
                        confirm: false,
                    },
                    SettingChoice {
                        value: "plan",
                        confirm: false,
                    },
                    SettingChoice {
                        value: "bypass",
                        confirm: true,
                    },
                ],
                default: None,
            },
            // The choice only becomes a launch flag, and no file is written to enable it, so it travels
            // like any other setting; an agent never reads or changes it.
            exported: true,
            shown_to_agents: false,
            compatibility_with: None,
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
        SettingDescriptor {
            id: "simple_shell_commands",
            kind: SettingKind::Switch {
                default: SwitchDefault::Off,
            },
            // Only adds a line to the session's system prompt: it travels, and as no permission
            // setting, agents may read it.
            exported: true,
            shown_to_agents: true,
            compatibility_with: None,
        },
        agent_model_setting(AGENT_MODEL_LUNA, AGENT_MODEL_CHOICES, "haiku"),
        agent_model_setting(AGENT_MODEL_TERRA, AGENT_MODEL_CHOICES, "sonnet"),
        agent_model_setting(AGENT_MODEL_SOL, AGENT_MODEL_CHOICES, "sonnet"),
        agent_model_setting(AGENT_MODEL_ASTRA, AGENT_MODEL_CHOICES, "opus"),
    ],
    codes: &[WORKSPACE_UNTRUSTED],
    extension_formats: super::ExtensionFormats {
        plugin: Some(PLUGIN_FORMAT),
        // `docs/agent-cli-reference.md`, "Plugin marketplaces".
        marketplace: Some(super::MarketplaceFormat {
            catalogue: ".claude-plugin/marketplace.json",
            plugin_root: true,
            entry_manifest: true,
            catalogue_only_keys: &["category", "tags"],
        }),
    },
};

#[cfg(test)]
mod tests {
    use super::*;

    /// The git monitor wrapper is matched by its script, as the command line shows it; a user's
    /// background command that runs the same git command under the shell Claude Code runs
    /// commands in is not.
    #[test]
    fn the_git_monitor_wrapper_is_a_helper_and_a_users_command_is_not() {
        let wrapper = concat!(
            "/bin/sh -c exec 3<&0; \"$@\" & watcher=$!; (read -r _ <&3; kill 0) & stopper=$!; ",
            "wait $watcher; kill $stopper sh /usr/bin/git -c core.hooksPath=/dev/null ",
            "fsmonitor--daemon run"
        );
        let users = concat!(
            "/bin/zsh -c source /Users/u/.claude/shell-snapshots/snapshot-zsh.sh 2>/dev/null || true ",
            "&& setopt NO_EXTENDED_GLOB && eval 'git fsmonitor--daemon run' < /dev/null ",
            "&& pwd -P >| /tmp/claude-cwd"
        );
        let matches = |line: &str| {
            AgentId::CLAUDE
                .descriptor()
                .capabilities
                .helper_process_markers
                .iter()
                .any(|marker| line.contains(marker))
        };
        assert!(matches(wrapper));
        assert!(!matches(users));
    }

    #[test]
    fn its_launch_overrides_are_these_compatibility_switches() {
        let overridable: Vec<_> = AgentId::CLAUDE
            .descriptor()
            .overridable_settings()
            .map(|setting| setting.id)
            .collect();
        assert_eq!(overridable, ["codex_compatibility"]);
    }

    #[test]
    fn the_layout_names_are_the_ones_claude_code_writes() {
        assert_eq!(AgentId::CLAUDE.descriptor().layout, &LAYOUT);
        assert_eq!(
            LAYOUT,
            AgentLayout {
                config_dir_var: "CLAUDE_CONFIG_DIR",
                config_dir_var_names: ConfigDirVarNames::Directory,
                default_dir: ".claude",
                records_dir: "projects",
                archived_records_dir: None,
                record_level: 2,
                search_depth: 2,
                title_index: None,
                title_summary: None,
            }
        );
        assert_eq!(CLAUDE_RECORDS_DIR, "projects");
        assert_eq!(CLAUDE_SETTINGS_FILE, "settings.json");
        assert_eq!(CLAUDE_KEY_BINDINGS, "keybindings.json");
        assert_eq!(CLAUDE_TRANSCRIPT_SUFFIX, ".jsonl");
        assert_eq!(CLAUDE_CHECKPOINTS_DIR, "file-history");
        assert_eq!(CLAUDE_PROMPT_HISTORY, "history.jsonl");
        assert_eq!(CLAUDE_MODEL_CATALOGUE_DIR, "cache/model-catalog");
    }

    /// Its records are matched by position (`RecordStore::indexed` on the last level of the
    /// walk), which is the record's own level only while the search goes exactly that deep.
    #[test]
    fn the_search_goes_exactly_as_deep_as_a_transcript_sits() {
        assert_eq!(LAYOUT.search_depth, LAYOUT.record_level);
    }

    #[test]
    fn its_codes_are_of_the_kind_they_are_used_with() {
        assert_eq!(
            WORKSPACE_UNTRUSTED.kind,
            super::super::ProviderCodeKind::Notice
        );
        assert_eq!(DESCRIPTOR.codes, [WORKSPACE_UNTRUSTED]);
    }

    #[test]
    fn a_skill_is_named_with_a_slash_at_the_start_of_the_message() {
        assert_eq!(
            AgentId::CLAUDE.descriptor().capabilities.skill_mention,
            Some(super::super::SkillMention {
                prefix: "/",
                anywhere: false
            })
        );
    }
}
