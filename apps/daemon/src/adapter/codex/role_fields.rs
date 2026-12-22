//! The fields a role file may hold: every top-level one of Codex's `config.toml`, beside the role's own
//! three. Taken from the schema of 0.175.0 (`codex-rs/core/config.schema.json`). Codex passes a role over
//! whose file has one of these with a value of the wrong type, and is followed in that; a value's
//! inside is not checked. It passes over one with any other field too, but which it knows changes
//! with its release: such a role is taken, and told of the field.

/// Those that hold text.
const STRINGS: [&str; 25] = [
    "apps_mcp_product_sku",
    "chatgpt_base_url",
    "compact_prompt",
    "default_permissions",
    "experimental_compact_prompt_file",
    "experimental_realtime_start_instructions",
    "experimental_realtime_webrtc_call_base_url",
    "experimental_realtime_ws_backend_prompt",
    "experimental_realtime_ws_base_url",
    "experimental_realtime_ws_model",
    "experimental_realtime_ws_startup_context",
    "instructions",
    "log_dir",
    "mcp_oauth_callback_url",
    "model",
    "model_catalog_json",
    "model_instructions_file",
    "model_provider",
    "openai_base_url",
    "oss_provider",
    "plan_mode_reasoning_effort",
    "profile",
    "review_model",
    "service_tier",
    "sqlite_home",
];

/// Those that are on or off.
const BOOLEANS: [&str; 14] = [
    "allow_login_shell",
    "allow_symlinked_codex_home",
    "check_for_update_on_startup",
    "daybreak",
    "disable_paste_burst",
    "experimental_use_unified_exec_tool",
    "hide_agent_reasoning",
    "include_apps_instructions",
    "include_collaboration_mode_instructions",
    "include_environment_context",
    "include_environment_context_time",
    "include_permissions_instructions",
    "show_raw_agent_reasoning",
    "suppress_unstable_features_warning",
];

/// Those that hold a whole number.
const INTEGERS: [&str; 9] = [
    "background_terminal_max_timeout",
    "mcp_oauth_callback_port",
    "mcp_optional_startup_grace_ms",
    "model_auto_compact_token_limit",
    "model_context_window",
    "model_post_turn_compact_threshold_percent",
    "project_doc_max_bytes",
    "thread_unload_delay_secs",
    "tool_output_token_limit",
];

/// Those that are tables.
const TABLES: [&str; 38] = [
    "agents",
    "analytics",
    "apps",
    "audio",
    "auto_review",
    "browser_use",
    "cloud",
    "code_mode",
    "computer_use",
    "desktop",
    "features",
    "feedback",
    "ghost_snapshot",
    "goals",
    "history",
    "hooks",
    "marketplaces",
    "mcp_enterprise_managed_auth",
    "mcp_servers",
    "memories",
    "model_providers",
    "notice",
    "orchestrator",
    "otel",
    "permissions",
    "plugins",
    "profiles",
    "projects",
    "realtime",
    "responses",
    "responses_api_metadata",
    "rollout_trace",
    "sandbox_workspace_write",
    "skills",
    "tool_suggest",
    "tools",
    "tui",
    "windows",
];

/// Those of another form, or of several, whose value is taken as it is.
const OTHERS: [&str; 16] = [
    "approval_policy",
    "approvals_reviewer",
    "cli_auth_credentials_store",
    "experimental_thread_store",
    "file_opener",
    "forced_chatgpt_workspace_id",
    "forced_login_method",
    "mcp_oauth_credentials_store",
    "model_auto_compact_token_limit_scope",
    "model_reasoning_summary",
    "model_verbosity",
    "notify",
    "personality",
    "project_doc_fallback_filenames",
    "project_root_markers",
    "shell_environment_policy",
];

/// The name of a field of `settings` whose value is not one Codex takes; `None` where there is none.
pub(super) fn malformed(settings: &toml::Table) -> Option<&str> {
    settings
        .iter()
        .find(|(key, value)| is_taken(key, value) == Some(false))
        .map(|(key, _)| key.as_str())
}

/// The fields of `settings` that are not among those a role file may hold.
pub(super) fn unknown(settings: &toml::Table) -> Vec<&str> {
    settings
        .iter()
        .filter(|(key, value)| is_taken(key, value).is_none())
        .map(|(key, _)| key.as_str())
        .collect()
}

/// Whether Codex takes `value` for the field `key`; `None` for a field that is not known.
fn is_taken(key: &str, value: &toml::Value) -> Option<bool> {
    let one_of = |choices: &[&str]| {
        value
            .as_str()
            .is_some_and(|chosen| choices.contains(&chosen))
    };
    Some(match key {
        "name" => value.is_str(),
        "description" | "developer_instructions" => {
            value.as_str().is_some_and(|text| !text.trim().is_empty())
        }
        "model_reasoning_effort" => value.as_str().is_some_and(|effort| !effort.is_empty()),
        "nickname_candidates" => are_nicknames(value),
        "sandbox_mode" => one_of(&["read-only", "workspace-write", "danger-full-access"]),
        "web_search" => one_of(&["disabled", "cached", "indexed", "live"]),
        _ if STRINGS.contains(&key) => value.is_str(),
        _ if BOOLEANS.contains(&key) => value.is_bool(),
        _ if INTEGERS.contains(&key) => value.is_integer(),
        _ if TABLES.contains(&key) => value.is_table(),
        _ if OTHERS.contains(&key) => true,
        _ => return None,
    })
}

/// Whether `value` is a list of nicknames Codex takes: at least one, none blank or twice, of ASCII
/// letters, digits, spaces, hyphens and underscores.
pub(super) fn are_nicknames(value: &toml::Value) -> bool {
    let mut seen = std::collections::BTreeSet::new();
    value.as_array().is_some_and(|names| {
        !names.is_empty()
            && names.iter().all(|name| {
                name.as_str().map(str::trim).is_some_and(|name| {
                    !name.is_empty()
                        && seen.insert(name.to_string())
                        && name
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '-' | '_'))
                })
            })
    })
}
