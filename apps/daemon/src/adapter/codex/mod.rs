//! Codex adapter. Configuration is injected through repeated per-invocation `-c` overrides,
//! without changing the user's configuration files. A resume repeats them, the permission preset
//! included. Every enhanced launch runs the session with a private app server that the terminal
//! attaches to with `--remote` ([`private_server`]): the server takes the overrides, hooks and model
//! execution being its, and the terminal takes them as well, rendering and startup notices being
//! its, except that a remote resume refuses permission overrides, which the server then applies to
//! the thread before the terminal connects. A launch whose server fails to come up runs the
//! terminal on its own with every override on its command line. A launch that exits as it starts
//! is started again with less ([`reduced`]): without the one setting whose value Codex refused, or
//! without the hooks and the private server.
//!
//! `CODEX_HOME` must not be used to *inject* anything: it makes Codex ignore the user's entire
//! global setup (`~/.codex/AGENTS.md`, model choice, approval policy, skills, plugins), not just add
//! to it, which is the same objection as modifying their configuration. The one time it is set is
//! when the user has pointed a workspace at a Codex home of their own: that directory then *is* their
//! global setup, login and transcripts included, and a resume has to find it in the same place.
//!
//! The role description goes in `developer_instructions`, which adds a developer message and
//! leaves the rest of the prompt byte-identical. Not `instructions`, which *replaces* the system
//! prompt.
//!
//! The host's command line holds only so much (Windows'). Where the arguments would outgrow it, the
//! skill index is shortened first; where that is not enough, the memory section and the
//! compatibility section leave the developer instructions and are given by hooks as model context
//! ([`context_hook`]), or, for a launch without hooks or a user whose configuration turns them off,
//! are cut to what names where to look. A launch whose arguments are still past what the host starts
//! a program with is refused, and starts without Octoboard's additions.
//!
//! Codex's update check is turned off for each launch (`check_for_update_on_startup=false`): its
//! "Update now / Skip" prompt would otherwise sit in front of the trust screen Octoboard watches
//! for. Only the launch is affected; the user's own setting is left as it is.
//!
//! Every launch also overrides four things, for this launch only. Three would otherwise put a
//! screen in front of the session that no hook or terminal title announces, and that a message's
//! paste and Enter would answer destructively: a resume asks which of two working directories to
//! use (`tui.resume_cwd` starts it in the current one); the model-migration prompt is shown for a
//! model that has an upgrade (`model_migrations` suppresses it for every model the models cache
//! lists one for); and the rate-limit "switch model" nudge appears after a turn, once a limit is
//! near (hidden). The fourth restores the start signal rather than removing a screen: the terminal
//! title is pinned to a fixed set of items (`TERMINAL_TITLE`), since the trust watch ends at the
//! first title and a configuration that draws none (a project's own `[tui] terminal_title = []`, or
//! items that are empty at the start) would hold messages for good; overrides outrank project
//! configuration.
//!
//! Two kinds of trust are involved, and they are handled differently:
//!
//! - **Project trust** is not passed. In a git repository Codex has not been told to trust, it
//!   shows its own "Trust this folder?" confirmation, which Octoboard presses under the user's
//!   permission (`crate::session::trust`); Codex then records `trust_level = "trusted"` for the
//!   repository root in its own `config.toml`, so a later launch is trusted from the start. A
//!   per-launch `projects` override would be saved nowhere, and would mark the folder trusted on
//!   the user's behalf.
//! - **Hook trust** is a launch prerequisite. Codex gates any new or changed hook behind a
//!   persisted trust hash. Without it an interactive session raises a blocking review modal and no
//!   hook runs, and a headless one hangs indefinitely with no output at all.
//!   `--dangerously-bypass-hook-trust` is the verified way through; despite the name it weakens
//!   neither the sandbox nor the approval policy, it only skips the review of hooks Octoboard
//!   generated itself. The cost — two warning lines on every launch — is permanent short of
//!   redesigning the injection so the hook command is session-independent: the hash is taken over
//!   the handler definition, which includes the hook command, and that command is the session's
//!   own hook script path, so seeding `hooks.state` with hashes shipped with the adapter cannot
//!   work — no hash captured once could ever match a different session's.
//!
//! A permission preset selects the built-in permission profile, approval policy and reviewer.
//! Without a preset, Codex uses account configuration on a fresh launch and saved thread
//! permissions on a resume.
//!
//! The effective `approvals_reviewer` changes what Octoboard may promise: with it set to auto review,
//! the `PermissionRequest` hook fires for requests resolved without showing a modal. The adapter
//! resolves the account override or reads the user's setting so those events do not raise a hand.
//! Actual action prompts are observed separately from the terminal activity title, since automatic
//! review does not rule out manual approvals.
//!
//! Codex allocates its own thread ids, so the conversation id arrives through the hooks; thread id
//! and session id match. A private server reports the thread it starts before the first submission
//! ([`transport`]), so automatic messages can go into its queue while the user is still composing
//! the first prompt.

pub(crate) mod accounts;
mod agents;
mod app_server;
mod claude_compatibility;
mod claude_mcp;
mod commands;
mod compatibility;
mod compatibility_agents;
mod config;
mod context_hook;
mod conversation;
mod feed;
mod given_skills;
mod home;
mod hooks;
mod instructions;
mod interaction;
mod login;
mod mcp_auth;
mod mcp_inventory;
pub(crate) mod models;
mod native_app;
mod native_binary;
mod private_server;
pub(crate) mod quota;
pub(crate) mod records;
mod reduced;
mod reset_credit;
mod role_fields;
mod role_models;
mod role_sources;
mod rollout_files;
pub(crate) mod rollout_watch;
pub(crate) mod screen;
mod shared_config;
mod skills;
mod switch_continue;
#[cfg(test)]
mod tests;
pub(crate) mod threads;
pub(crate) mod transport;
mod unarchive;

use serde_json::json;

use super::files::{canonical_project, read_regular_text, SMALL_FILE_LIMIT};
use super::{
    AgentProvider, LaunchPlan, LaunchSpec, COMMAND_HOOK_TIMEOUT_SECS, GUARD_HOOK_TIMEOUT_SECS,
};
use crate::platform::shell::{self, ResolvedBinary};
use crate::protocol::{error_code, AgentId, CodedError, ServerOverrideSource};
use crate::providers::{codex, ProviderDescriptor};
use crate::session::screen::ScreenReader;
use crate::session_tools;
use claude_compatibility::reserved_env;
use config::{
    hooks_turned_off, model_migrations, project_server_names, read_config, server_names, ConfigFile,
};
use context_hook::LaunchContext;
use instructions::{Instructions, Parts};
use private_server::{
    instructions_override, without_overrides_of, NativeSkills, PrivateServerPlan, ResumePermissions,
};
use reduced::LeftOut;

/// The permission preset held under `approval_reviewer`. Unset leaves permission selection to
/// Codex's native launch or resume behavior.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PermissionMode {
    User,
    AutoReview,
    FullAccess,
}

impl PermissionMode {
    /// The built-in permission profile, approval policy and reviewer the preset selects. Built-in
    /// profiles keep a preset from inheriting legacy writable roots or network access.
    fn preset(self) -> ResumePermissions {
        let (profile, approval_policy, reviewer) = match self {
            Self::User => (":workspace", "on-request", "user"),
            Self::AutoReview => (":workspace", "on-request", "auto_review"),
            Self::FullAccess => (":danger-full-access", "never", "user"),
        };
        ResumePermissions {
            profile,
            approval_policy,
            reviewer,
        }
    }

    fn of(settings: &crate::providers::ProviderSettings) -> Option<Self> {
        match settings.choice("approval_reviewer")? {
            "user" => Some(Self::User),
            "auto_review" => Some(Self::AutoReview),
            "full_access" => Some(Self::FullAccess),
            _ => None,
        }
    }
}

/// The override that makes Codex keep MCP OAuth tokens in `$CODEX_HOME/.credentials.json` rather
/// than its default store, passed on every Codex start Octoboard makes for a non-default account
/// that could read or write those tokens, and on none for the default account.
///
/// On macOS the default store is the keychain, under a key computed from the server's name and URL
/// alone, not from `CODEX_HOME`, so without it every account would share one token per server —
/// one identity at the server, with uncoordinated refreshes. It cannot be set in the account's
/// `config.toml`, which a sharing account has in common with the default account (and which
/// Octoboard never writes), so it goes per launch. The default account keeps Codex's default store,
/// matching `codex` run in a terminal.
pub(crate) const MCP_FILE_CREDENTIALS_STORE: &str = "mcp_oauth_credentials_store=\"file\"";

/// Both phases of Codex's blinking activity title identify a visible user interaction.
pub(crate) fn action_required_title(title: &str) -> bool {
    matches!(
        title.split(" | ").next().map(str::trim),
        Some("[ ! ] Action Required" | "[ . ] Action Required")
    )
}

/// The option that lets Octoboard's generated hooks run without Codex's hook review.
const HOOK_TRUST_BYPASS: &str = "--dangerously-bypass-hook-trust";

/// What the command line keeps free beside the overrides, in the host's units: for the program's
/// path, the working directory (`--cd`), the private server's endpoint and token, and the trust of
/// the hooks a resume states (about 170 for each hook).
const COMMAND_LINE_ROOM: usize = 3 * 1024;

/// The events Octoboard's session states are derived from. `Interrupt` is included because it is
/// mutually exclusive with `Stop` and is the only signal of a cancelled turn Claude Code, Codex or
/// Grok Build gives. `SubagentStart` / `SubagentStop` are deliberately not injected for a status:
/// they are noise here, and their payloads' ids cannot be joined back to the parent turn (a
/// [`context_hook`] of `SubagentStart` reports nothing). `PreToolUse` is kept
/// although Codex's mapping reads no status from it, so that the deliberate `None` arm in
/// `crate::hooks` has an event to be about: drop the event and the arm goes with it, and with it
/// the only written record that the event races the same call's `PermissionRequest`. The other
/// adapters map it, so injecting it for Codex is the natural thing to do next, and the race would
/// come back silently. The cost is one hook process per tool call, and the event still reaches
/// `trust::on_hook` and `set_agent_session_id` as every event does.
const HOOK_EVENTS: &[&str] = &[
    "SessionStart",
    PROMPT_SUBMIT,
    "PreToolUse",
    "PostToolUse",
    "PermissionRequest",
    "Interrupt",
    "Stop",
];

const PROMPT_SUBMIT: &str = "UserPromptSubmit";

/// Timeout registered for `event`'s hook, in seconds. `Interrupt` keeps 3 s on every host: Codex
/// is recorded to clamp it to 3 s and warn visibly about a longer one (from an earlier comment, not
/// verified), and it is never the cold first hook of a launch. The rest take the host's allowance.
fn hook_timeout_secs(event: &str) -> u32 {
    if event == "Interrupt" {
        COMMAND_HOOK_TIMEOUT_SECS.min(3)
    } else {
        COMMAND_HOOK_TIMEOUT_SECS
    }
}

pub struct CodexProvider;

/// What the user typed, from one parsed line of a rollout: the `user_message` event of older Codex,
/// or the `item_completed` event of a `UserMessage` item of newer. The user-role response items
/// beside them include the environment context and `AGENTS.md` instructions Codex adds itself.
pub(crate) fn typed_text(value: &serde_json::Value) -> Option<String> {
    if value.get("type")?.as_str()? != "event_msg" {
        return None;
    }
    let payload = value.get("payload")?;
    match payload.get("type")?.as_str()? {
        "user_message" => Some(payload.get("message")?.as_str()?.to_owned()),
        "item_completed" => {
            let item = payload.get("item")?;
            if item.get("type")?.as_str()? != "UserMessage" {
                return None;
            }
            let text: Vec<&str> = item
                .get("content")?
                .as_array()?
                .iter()
                .filter(|part| part.get("type").and_then(|kind| kind.as_str()) == Some("text"))
                .filter_map(|part| part.get("text")?.as_str())
                .collect();
            (!text.is_empty()).then(|| text.join("\n"))
        }
        _ => None,
    }
}

impl AgentProvider for CodexProvider {
    #[cfg(test)]
    fn launch_fixture_version(&self) -> Option<super::AgentVersion> {
        Some((0, 166, 0))
    }

    fn descriptor(&self) -> &'static ProviderDescriptor {
        AgentId::CODEX.descriptor()
    }

    fn run_helper(&self, name: &str, args: &[String]) -> Option<i32> {
        (name == context_hook::HELPER).then(|| context_hook::run_helper(args))
    }

    fn screen(&self) -> &'static dyn ScreenReader {
        &screen::CodexScreen
    }

    fn hooks(&self) -> &'static dyn crate::hooks::HookInterpreter {
        &hooks::CodexHooks
    }

    fn has_status_integration(&self) -> bool {
        true
    }

    /// A launch that carries Octoboard's hooks takes its status from them; one whose reduced plan
    /// left them out takes it from the reports Codex makes through OSC 7501 by itself (`idle`,
    /// `working`, `done`; measured on 0.167.1 and 0.166.0).
    fn launch_has_status_integration(&self, _spec: &LaunchSpec<'_>, plan: &LaunchPlan) -> bool {
        carries_hooks(plan)
    }

    /// With its first turn, for a launch that carries Octoboard's hooks: Codex runs no hook before
    /// its first prompt is submitted, on a new conversation (`SessionStart` with `source:
    /// "startup"` comes with that prompt's `UserPromptSubmit`) and on a resume alike (nothing in
    /// 12 s of an idle resumed session; measured on 0.167.1). Never for one whose reduced plan left
    /// them out.
    fn first_hook_due(&self, _spec: &LaunchSpec<'_>, plan: &LaunchPlan) -> super::FirstHook {
        if carries_hooks(plan) {
            super::FirstHook::WithFirstTurn
        } else {
            super::FirstHook::Never
        }
    }

    fn interactions(&self) -> Option<&'static dyn crate::session::interaction::InteractionReader> {
        Some(&interaction::CodexInteractions)
    }

    fn accounts(&self) -> Option<&'static dyn crate::accounts::AccountOps> {
        Some(&accounts::CodexAccounts)
    }

    fn catalogue(&self) -> &'static dyn crate::agents::models::ModelCatalogue {
        &models::CodexCatalogue
    }

    fn native_app(&self) -> Option<&'static dyn super::NativeApp> {
        Some(&native_app::CodexApp)
    }

    fn compatibility_source(&self) -> Option<&'static dyn super::CompatibilitySource> {
        Some(&compatibility::CodexCompatibility)
    }

    fn skills(&self, scope: &super::SkillScope<'_>) -> Vec<crate::protocol::SessionSkill> {
        skills::list(scope)
    }

    fn records(&self) -> &'static dyn crate::records::RecordStore {
        &records::CodexRecords
    }

    /// The transport to the private server the holder runs with the adopted terminal; the plan
    /// records nothing else to rebuild.
    fn rebuild_launch(&self, launch: super::AdoptedLaunch<'_>) -> super::RebuiltLaunch {
        super::RebuiltLaunch {
            transport: private_server::adopt(launch),
            ..Default::default()
        }
    }

    /// The standalone install is what Codex's own installer leaves under `~/.codex/packages`; the
    /// package is `@openai/codex`, and Homebrew has a formula and a cask, both named `codex`.
    /// `codex update` updates a standalone install.
    fn cli_packaging(&self) -> &'static super::CliPackaging {
        &super::CliPackaging {
            native_layouts: &[&[".codex", "packages", "standalone"]],
            native_markers: &[],
            native_update: &["update"],
            native_latest: None,
            native_manifest: None,
            npm_packages: &["@openai/codex"],
            homebrew_formula: Some("codex"),
            homebrew_cask: Some("codex"),
        }
    }

    fn native_binary(&self, binary: &ResolvedBinary) -> anyhow::Result<Option<ResolvedBinary>> {
        native_binary::of(binary)
    }

    /// Read from the package metadata above the program: `codex-package.json` in a standalone
    /// release and beside a package's native program, the `package.json` of `@openai/codex` (or of
    /// a platform package published under its name, whose version carries the platform after a
    /// `-`) in a package install. A file that cannot be read for a version is passed over.
    fn installed_version(&self, binary: &str) -> Option<super::AgentVersion> {
        let binary = crate::hostfs::canonical(binary).ok()?;
        for directory in binary.ancestors().skip(1).take(4) {
            for name in ["codex-package.json", "package.json"] {
                let Ok(text) = read_regular_text(&directory.join(name), SMALL_FILE_LIMIT) else {
                    continue;
                };
                let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
                    continue;
                };
                if name == "package.json"
                    && value.get("name").and_then(|value| value.as_str()) != Some("@openai/codex")
                {
                    continue;
                }
                let version = value.get("version").and_then(|value| value.as_str());
                let release = version.and_then(|version| version.split(['-', '+']).next());
                if let Some(version) = release.and_then(super::parse_version) {
                    return Some(version);
                }
            }
        }
        None
    }

    /// Codex's title is a list of items joined by ` | `: a spinner, a status such as `[ ! ] Action
    /// Required`, the conversation's title once it has one, and the project last. An unnamed
    /// conversation is left with the project alone, which says nothing. Codex cuts a project name
    /// longer than 24 graphemes to its first 21 and `...`, as it does a workspace's directory,
    /// named by the workspace's id.
    ///
    /// The terminal title reaches here without the spinner it starts with, which leaves the
    /// separator after it at the front.
    fn task_title(&self, raw: &str, project_names: &[String]) -> Option<String> {
        let raw = raw.strip_prefix('|').unwrap_or(raw);
        let mut items: Vec<&str> = raw
            .split(" | ")
            .map(str::trim)
            .filter(|item| {
                !item.is_empty() && !super::is_spinner(item) && !action_required_title(item)
            })
            .collect();
        if items
            .last()
            .is_some_and(|last| project_names.iter().any(|name| is_project_item(last, name)))
        {
            items.pop();
        }
        (!items.is_empty()).then(|| items.join(" | "))
    }

    fn names_project(&self) -> bool {
        true
    }

    /// A line of `session_index.jsonl`, which names every conversation of the account that has a
    /// title, whether Codex generated it or the user renamed it.
    fn indexed_title(&self, line: &str) -> Option<(String, String)> {
        if !line.contains("\"thread_name\"") {
            return None;
        }
        let value: serde_json::Value = serde_json::from_str(line).ok()?;
        Some((
            value.get("id")?.as_str()?.to_owned(),
            value.get("thread_name")?.as_str()?.to_owned(),
        ))
    }

    /// What the user typed, from the rollout's event of it: `user_message` in older Codex, an
    /// `item_completed` of a `UserMessage` item in newer. The user-role response items beside them
    /// include the environment context and `AGENTS.md` instructions Codex adds itself.
    ///
    /// TODO(openai/codex#53087, <https://github.com/openai/codex/issues/53087>): Codex's own thread
    /// titles fail while an MCP server is supplied through `-c`, as Octoboard must, so its Codex
    /// sessions stay unnamed and this first prompt is the only title they get. Once it is fixed,
    /// Codex names threads again and the `session_index.jsonl` title (`indexed_title`) takes over;
    /// then reconsider whether this fallback is still wanted.
    fn prompt_text(&self, line: &str) -> Option<String> {
        if !line.contains("\"user_message\"") && !line.contains("\"UserMessage\"") {
            return None;
        }
        typed_text(&serde_json::from_str(line).ok()?)
    }

    /// Unlike Claude Code, Codex refuses a `CODEX_HOME` that does not exist rather than creating
    /// it, so an account pointed at a directory the user has yet to create is created here, for
    /// every tier; one that cannot be created refuses, as Codex itself would in a plain terminal.
    /// A resume that needs the directory's conversation has already been refused
    /// ([`super::pinned_config_dir`]).
    fn launch_refusal(&self, spec: &LaunchSpec<'_>) -> anyhow::Result<()> {
        let Some(dir) = super::pinned_config_dir(spec, AgentId::CODEX)? else {
            return Ok(());
        };
        home::create_missing(dir).map_err(|err| {
            CodedError::raised(
                error_code::CONFIG_DIR_UNREACHABLE,
                format!(
                    "could not create the Codex config directory `{}`: {err}",
                    dir.display()
                ),
                &[
                    ("agent", AgentId::CODEX.label()),
                    ("path", &dir.to_string_lossy()),
                ],
            )
        })
    }

    /// `resume <id>` for a resume, the model as the configuration override every version takes,
    /// and a new conversation's task after a bare `--` where it fits ([`place_task`]).
    fn bare_plan(&self, spec: &LaunchSpec<'_>) -> super::BarePlan {
        let mut args = Vec::new();
        if let Some(id) = spec.resume_agent_session_id {
            args.push("resume".to_string());
            args.push(id.to_string());
        }
        if let Some(model) = spec.model {
            args.push("-c".to_string());
            args.push(format!("model={}", toml_string(model)));
        }
        let first_message = place_task(&mut args, spec);
        super::BarePlan {
            args,
            first_message,
            ..super::BarePlan::default()
        }
    }

    fn overridden_servers(
        &self,
        check: &super::ServerOverrideCheck,
    ) -> Vec<(String, ServerOverrideSource)> {
        let project = project_server_names(&canonical_project(&check.cwd), &check.config_home);
        let account = match read_config(&check.config_home) {
            ConfigFile::Parsed(config) => server_names(&config),
            ConfigFile::Absent | ConfigFile::Unreadable => Default::default(),
        };
        check
            .names
            .iter()
            .filter_map(|name| {
                let source = if project.as_ref().is_some_and(|names| names.contains(name)) {
                    ServerOverrideSource::ProjectConfig
                } else if account.contains(name) {
                    ServerOverrideSource::AccountConfig
                } else {
                    return None;
                };
                Some((name.clone(), source))
            })
            .collect()
    }

    fn plan(&self, spec: &LaunchSpec<'_>) -> anyhow::Result<LaunchPlan> {
        planned(spec, None)
    }

    /// The enhanced plan less what the early exit says Codex did not take ([`reduced`]), with a
    /// standing notice of it. Nothing where the exit names a key Octoboard set no override for, so
    /// leaving nothing out would only exit again, and the launch goes bare.
    fn reduced_plan(&self, spec: &LaunchSpec<'_>, exit: &super::EarlyExit) -> Option<LaunchPlan> {
        let left_out = LeftOut::after(exit);
        let mut plan = planned(spec, Some(&left_out)).ok()?;
        plan.notice = Some(left_out.notice());
        Some(plan)
    }
}

/// Whether `plan` carries Octoboard's hooks, which every plan that lets them past Codex's hook
/// review does ([`HOOK_TRUST_BYPASS`]).
fn carries_hooks(plan: &LaunchPlan) -> bool {
    plan.args.iter().any(|arg| arg == HOOK_TRUST_BYPASS)
}

/// The launch with Octoboard's additions, less what `left_out` names for a reduced launch. Fails
/// for a reduced launch whose setting to leave out is not one this launch sets.
fn planned(spec: &LaunchSpec<'_>, left_out: Option<&LeftOut>) -> anyhow::Result<LaunchPlan> {
    let hooks = left_out != Some(&LeftOut::Hooks);
    let pinned = super::pinned_config_dir(spec, AgentId::CODEX)?;
    let mut args = Vec::new();

    // `resume` is a subcommand, so it comes before the overrides.
    if let Some(id) = spec.resume_agent_session_id {
        args.push("resume".to_string());
        args.push(id.to_string());
    }
    if hooks {
        args.push(HOOK_TRUST_BYPASS.to_string());
    }

    // Codex runs the command through the host's own shell, whose language it is written in.
    let command = shell::script_command(spec.hook_script, shell::hook_dialect());
    // The cross-project guard blocks only from a synchronous hook, so it is a group of its
    // own beside the asynchronous status hook of the same event.
    let guard_command = spec
        .guard
        .as_ref()
        .map(|guard| shell::script_command(guard.script, shell::hook_dialect()));
    // The status group of `SessionStart`, beside which a context hook goes.
    let mut start_group = String::new();
    for event in HOOK_EVENTS.iter().filter(|_| hooks) {
        // Prompt context must reach this turn before inference starts.
        let background = *event != PROMPT_SUBMIT;
        let mut groups = format!(
            "{{hooks=[{{type=\"command\",command={},timeout={},async={background}}}]}}",
            toml_string(&command),
            hook_timeout_secs(event)
        );
        if *event == "SessionStart" {
            start_group.clone_from(&groups);
        }
        if let (Some(guard), "PreToolUse") = (&guard_command, *event) {
            groups.push_str(&format!(
                ",{{matcher=\"apply_patch\",hooks=[{{type=\"command\",command={},timeout={}}}]}}",
                toml_string(guard),
                GUARD_HOOK_TIMEOUT_SECS
            ));
        }
        args.push("-c".to_string());
        args.push(format!("hooks.{event}=[{groups}]"));
    }

    let (mcp_command, mcp_args) = super::mcp_server_command(spec);
    let key = session_tools::catalogue::SERVER_KEY;
    args.push("-c".to_string());
    args.push(format!(
        "mcp_servers.{key}.command={}",
        toml_string(&mcp_command)
    ));
    args.push("-c".to_string());
    args.push(format!(
        "mcp_servers.{key}.args=[{}]",
        mcp_args
            .iter()
            .map(|arg| toml_string(arg))
            .collect::<Vec<_>>()
            .join(",")
    ));
    // Octoboard's own tools are not a decision to put to the user: every one of them is
    // something the hub session was told to do, and a modal for each would make
    // orchestration unusable. `approve` is the one value that runs them unasked. `auto` leaves
    // the decision to Codex, which asks for a tool carrying no annotations, as Octoboard's own
    // do — and under an approval policy of `never` it does not even ask, it refuses the call
    // outright without sending it. The key is per server, so nothing else the session may need
    // approval for is widened.
    args.push("-c".to_string());
    args.push(format!(
        "mcp_servers.{key}.default_tools_approval_mode=\"approve\""
    ));
    // Codex abandons a tool call at a limit of its own and sends the server nothing when it
    // does, so a call that outlasts it never returns its result — and a call Octoboard holds
    // for the user (`session_request::ANSWER_TIME_LIMIT`) alone outlasts Codex's default.
    // Hence `super::MCP_TOOL_TIMEOUT_SECS`, where the reasoning for the value is.
    args.push("-c".to_string());
    args.push(format!(
        "mcp_servers.{key}.tool_timeout_sec={}",
        super::MCP_TOOL_TIMEOUT_SECS
    ));
    // A non-default account keeps its MCP OAuth tokens in its own home. See
    // `MCP_FILE_CREDENTIALS_STORE` for why the default account is left alone.
    if pinned.is_some() {
        args.push("-c".to_string());
        args.push(MCP_FILE_CREDENTIALS_STORE.to_string());
    }

    // Read from the launch environment rather than the daemon's: the daemon's own `CODEX_HOME`
    // may belong to an agent session it was started from.
    let home = super::account_dir(AgentId::CODEX, pinned, spec.shell_env);
    let config = read_config(&home);
    // `CODEX_HOME` is set only for a pinned directory; otherwise the shell snapshot's own value,
    // if any, stands.
    let mut env = pinned
        .map(|dir| {
            let (var, value) = codex::LAYOUT
                .config_dir_export(dir)
                .expect("Codex's variable names its configuration directory itself");
            vec![(var.to_string(), value.to_string_lossy().into_owned())]
        })
        .unwrap_or_default();
    // Codex copies a selection or `/copy` to the clipboard of the machine it runs on, and sends it
    // to the terminal as OSC 52 too only inside SSH, tmux or Herdr (0.167.1, measured), so the copy
    // of a session on another machine's daemon would never reach the window's clipboard, where
    // Octoboard's terminal puts an OSC 52 copy. Herdr's marker has no other use in Codex's source at
    // rust-v0.167.1, whereas the SSH variables there also change its sign-in and pasting. Set ahead
    // of the MCP servers below, which must not ask for another value of it.
    env.push((HERDR_MARKER.0.to_string(), HERDR_MARKER.1.to_string()));
    // The extension library's connectors and plugin servers, settled and in the common format,
    // and the compatibility source's MCP servers (Claude Code's), for the session's working
    // directory; the library's wins over a source's of the same name. A server of the same name
    // in the account's own `config.toml` or the project's `.codex/config.toml` stays as it is:
    // Codex merges a `-c` override into the entry of the name key by key and cannot replace it
    // (0.167.1, probed), and an unreadable one leaves nothing to compare with, so then none is
    // added. One call for all, so that the variables carrying their values are numbered once.
    let source = spec.compatibility_source(AgentId::CLAUDE);
    let library = super::launch_servers::launch_servers(spec);
    let mut server_override_check = None;
    if source.is_some() || !library.is_empty() {
        let mut offered = std::collections::BTreeMap::new();
        let library_names: Vec<String> = library.iter().map(|(name, _)| name.clone()).collect();
        for (name, server) in library {
            match server.common() {
                Some(server) => {
                    offered.insert(name, server);
                }
                None => {
                    tracing::warn!(server = %name, "an MCP server with a value Codex would read as a reference is not given to Codex");
                }
            }
        }
        for (name, server) in source
            .map(|source| source.mcp_servers(spec.shell_env, spec.cwd))
            .unwrap_or_default()
        {
            offered.entry(name).or_insert(server);
        }
        let project_names = project_server_names(&canonical_project(spec.cwd), &home);
        // Where Codex's own configuration defines a server of the name, nearest first.
        let account_names = match &config {
            ConfigFile::Absent => Some(std::collections::BTreeSet::new()),
            ConfigFile::Unreadable => None,
            ConfigFile::Parsed(parsed) => Some(server_names(parsed)),
        };
        let taken = |name: &str| {
            project_names
                .as_ref()
                .is_none_or(|names| names.contains(name))
                || account_names
                    .as_ref()
                    .is_none_or(|names| names.contains(name))
        };
        if !library_names.is_empty() {
            server_override_check = Some(super::ServerOverrideCheck {
                config_home: home.clone(),
                cwd: spec.cwd.to_path_buf(),
                names: library_names,
            });
        }
        let servers =
            claude_mcp::codex_servers(offered, spec.shell_env, &env, &reserved_env, &taken);
        for server_override in servers.overrides {
            args.push("-c".to_string());
            args.push(server_override);
        }
        env.extend(servers.env);
    }

    // Codex's own update prompt ("Update now / Skip") would otherwise come up before its trust
    // screen, unrecognised and in the way of it. Off for this launch only.
    args.push("-c".to_string());
    args.push("check_for_update_on_startup=false".to_string());

    // Codex's memories off for this launch: neither the summary injected into the
    // instructions nor anything written under the home's `memories/` (0.167.1, measured). Off
    // by default, but the user's `config.toml` can turn it on. Set as configuration rather
    // than `--disable memories`, which refuses a feature name an older Codex does not know.
    // Before the private server's plan below, which starts its server with these arguments.
    if spec.native_memory_off {
        args.push("-c".to_string());
        args.push(MEMORIES_OFF.to_string());
    }

    args.push("-c".to_string());
    args.push(format!("tui.terminal_title={TERMINAL_TITLE}"));
    if spec.resume_agent_session_id.is_some() {
        args.push("-c".to_string());
        args.push("tui.resume_cwd=\"current\"".to_string());
    }
    args.push("-c".to_string());
    args.push("notice.hide_rate_limit_model_nudge=true".to_string());
    if let Some(upgrades) = model_migrations(&home) {
        args.push("-c".to_string());
        args.push(format!("notice.model_migrations={upgrades}"));
    }

    // What the source has, its agents before those of the library's plugins, which are written in Claude
    // Code's format whether or not Codex reads Claude Code's own configuration. No agent is told of
    // to a launch that leaves them out.
    let without_agents = left_out.is_some_and(LeftOut::is_agents);
    let mut found = source
        .map(|source| source.extensions(spec.shell_env, spec.cwd))
        .unwrap_or_default();
    let of_source = found.agents.len();
    let mut found_agents = std::mem::take(&mut found.agents);
    if let Some(format) = super::provider(AgentId::CLAUDE).compatibility_source() {
        for plugin in &spec.extensions.agent_plugins {
            found_agents.extend(format.plugin_agents(plugin));
        }
    }

    let instructions = Instructions::new(spec);
    // The ordinary arguments, for a launch without the private server, hold the index of the
    // library's skills and send Codex to look for the source's.
    let mut options_with_index = spec.role_options();
    let library = if spec.extensions.skills.is_empty() {
        options_with_index.skills
    } else {
        &spec.extensions.skills
    };
    let index: Vec<_> = library
        .iter()
        .cloned()
        .map(|skill| private_server::indexed(skill, &spec.extensions.command_plugins))
        .collect();
    options_with_index.skills = &index;
    // Taken for given until it is known whether one of them is.
    let mut ordinary = super::GivenNatively {
        agents: of_source > 0 && !without_agents,
        ..Default::default()
    };
    args.push("-c".to_string());
    args.push(instructions_override(&instructions.text(
        &options_with_index,
        ordinary,
        Parts::Whole,
    )));

    // Codex has no effort flag; the effort is reachable only as a config override, so the
    // model goes the same way to keep the two consistent. Both come before the positional
    // task, which Codex takes last, after `--`. A model that does not advertise the effort is
    // refused by Codex itself, at launch.
    if let Some(model) = spec.model {
        args.push("-c".to_string());
        args.push(format!("model={}", toml_string(model)));
    }
    if let Some(effort) = spec.effort {
        args.push("-c".to_string());
        args.push(format!("model_reasoning_effort={}", toml_string(effort)));
    }

    let mut mode = PermissionMode::of(spec.settings);
    if let Some(preset) = mode.map(PermissionMode::preset) {
        // Explicit per-launch choices also replace a resumed thread's saved choices.
        for (key, value) in [
            ("default_permissions", preset.profile),
            ("approval_policy", preset.approval_policy),
            ("approvals_reviewer", preset.reviewer),
        ] {
            args.push("-c".to_string());
            args.push(format!("{key}={}", toml_string(value)));
        }
    }

    // The skills the private server is to be given, the commands among them.
    let mut natively = super::GivenNatively {
        skills: !found.skills.is_empty(),
        commands: !found.commands.is_empty(),
        ..ordinary
    };
    let skills = if hooks {
        given_skills::assemble(spec, found.skills, found.commands)
    } else {
        Vec::new()
    };
    // The private server's arguments, where it is given skills: the ordinary ones, its
    // instructions taking those skills for given, and its context hook.
    let served = |args: &[String], natively, parts, context: Option<&LaunchContext>| {
        (!skills.is_empty()).then(|| {
            let mut served = args.to_vec();
            if let Some(context) = context {
                context.set_server(&mut served);
            }
            instructions.fit(&mut served, spec.role_options(), natively, parts);
            served
        })
    };
    let fits = |args: &[String]| super::fits_beside(args, COMMAND_LINE_ROOM);

    // The skill index gives way where the whole would outgrow the host's command line (Windows'),
    // which the longest role text comes near by itself: a launch that lists fewer skills runs, one
    // past the limit does not start. Where that is not enough, the parts leave the instructions.
    let mut parts = Parts::Whole;
    let mut ordinary_instructions =
        instructions.fit(&mut args, options_with_index, ordinary, parts);
    let mut context = None;
    if !fits(&args) || served(&args, natively, parts, None).is_some_and(|served| !fits(&served)) {
        // A hook the user has turned off gives nothing, so the parts are cut for them too.
        let turned_off =
            hooks && matches!(&config, ConfigFile::Parsed(config) if hooks_turned_off(config));
        if turned_off {
            tracing::info!(session = %spec.session_id, "hooks are off in the user's Codex configuration");
        }
        let hooked = hooks && !turned_off;
        parts = if hooked { Parts::InContext } else { Parts::Cut };
        tracing::info!(session = %spec.session_id, ?parts, "Codex's instructions do not fit the command line whole");
        let memory =
            session_tools::role::memory_section(spec.kind, AgentId::CODEX, &spec.role_options());
        if hooked && (memory.is_some() || source.is_some()) {
            let launch_context = LaunchContext::new(
                spec,
                start_group,
                memory,
                !skills.is_empty(),
                instructions.source_rules.is_some(),
            )?;
            launch_context.set_ordinary(&mut args);
            context = Some(launch_context);
        }
        ordinary_instructions = instructions.fit(&mut args, options_with_index, ordinary, parts);
    }

    // Last of the overrides, as they take what room the others leave on the command line, the
    // longer of the two launches'.
    let longest = match served(&args, natively, parts, context.as_ref()) {
        Some(served)
            if crate::platform::term::argument_length(&served)
                > crate::platform::term::argument_length(&args) =>
        {
            served
        }
        _ => args.clone(),
    };
    let roles = agents::give(
        spec,
        &home,
        &config,
        &canonical_project(spec.cwd),
        &longest,
        found_agents,
        instructions.source_rules.as_deref(),
    )?;
    if let Some(roles) = roles.override_arg {
        args.push("-c".to_string());
        args.push(roles);
    }
    // Worded again beside the roles, which keep their room: the skill index gives way to them.
    if ordinary.agents && !roles.first_given.is_some_and(|place| place < of_source) {
        ordinary.agents = false;
        natively.agents = false;
        ordinary_instructions = instructions.fit(&mut args, options_with_index, ordinary, parts);
    }
    let mut server_args = served(&args, natively, parts, context.as_ref());

    // Nothing is left to give way, as for the MCP servers, which have no limit of their own. A
    // launch past what the host itself takes fails; one that only leaves less room than is kept
    // free starts.
    let all = std::iter::once(&args).chain(&server_args);
    if all.clone().any(|args| super::past_host_limit(args)) {
        anyhow::bail!(
            "the arguments of the app's additions are longer than a command line of this computer \
             holds; with fewer or shorter MCP servers they may fit"
        );
    }
    if all.clone().any(|args| !fits(args)) {
        tracing::warn!(session = %spec.session_id, "Codex's arguments leave less room on the command line than a launch keeps free");
    }

    // What each context hook gives.
    let mut fallback_context = None;
    if let Some(context) = &context {
        fallback_context = context.write(
            instructions.compatibility(ordinary),
            instructions.compatibility(natively),
            instructions.source_rules.as_deref(),
            &roles.names,
        )?;
    }
    let context_commands = context
        .as_ref()
        .map(LaunchContext::commands)
        .unwrap_or_default();

    let left_keys = left_out.map(LeftOut::keys).unwrap_or_default();
    if !left_keys.is_empty() {
        let kept = without_overrides_of(&args, &left_keys);
        if kept.len() == args.len() {
            anyhow::bail!("the launch sets no override for the key Codex refused");
        }
        args = kept;
        server_args = server_args.map(|args| without_overrides_of(&args, &left_keys));
    }
    // A preset left out is neither applied to a resumed thread nor read as the user's choice.
    if matches!(left_out, Some(LeftOut::Permissions(_))) {
        mode = None;
    }
    let preset = mode.map(PermissionMode::preset);

    let server_args = server_args.unwrap_or_else(|| args.clone());
    let first_message = place_task(&mut args, spec);
    // The private server runs the hooks, and a resume through it trusts them by their
    // fingerprints, so a launch without them goes without it too; an exit that names no setting
    // may as well be a refusal of `--remote` as of the hook-trust bypass. Its terminal is given
    // the task as the ordinary one is, on its command line unless that cannot take it.
    let private_server = hooks.then(|| {
        // Its skills go through it.
        let skills = (!skills.is_empty()).then(|| NativeSkills {
            skills,
            links: spec.scratch.join(super::extension_dirs::SKILLS_DIR),
            fallback_instructions: ordinary_instructions,
            fallback_context,
        });
        Box::new(
            PrivateServerPlan::new(
                &server_args,
                spec.cwd,
                spec.task
                    .filter(|_| spec.resume_agent_session_id.is_none() && first_message.is_none()),
                command.clone(),
                guard_command.clone(),
                spec.resume_agent_session_id,
                preset,
            )
            .with_skills(skills)
            .with_context_commands(context_commands),
        ) as Box<dyn crate::session::term::PrivateServer>
    });

    Ok(LaunchPlan {
        args,
        private_server,
        first_message,
        env,
        resolves_approvals_itself: resolves_approvals_itself(mode, &config),
        server_override_check,
        given: (roles.outcome != Default::default() && !without_agents).then_some(roles.outcome),
        ..LaunchPlan::default()
    })
}

/// A new conversation's task, the plan and the bare plan alike, put last on `args`, or the
/// session's first message where the command line cannot take it beside them
/// ([`super::place_first_task`]), which the role text the plan passes there too, in its developer
/// instructions, takes much of on Windows: after a bare `--`, which Codex takes only
/// after every option, since a task that starts with `-` is otherwise refused as an unexpected
/// argument, or read as an option. A resume is given no task.
fn place_task(args: &mut Vec<String>, spec: &LaunchSpec<'_>) -> Option<String> {
    let task = spec.task.filter(|_| spec.resume_agent_session_id.is_none());
    let task_args = task
        .map(|task| vec!["--".to_string(), task.to_string()])
        .unwrap_or_default();
    super::place_first_task(spec, args, task_args, task)
}

/// Whether Codex handles permission-request hooks without asking the user.
///
/// The permission preset the launch applies (`mode`) takes precedence; otherwise read the user's
/// own `config.toml`, never written to. The setting's shape is not pinned down (it has been seen
/// as a plain value and as a table), so the whole value is searched for the auto-review marker
/// rather than one key path being assumed. Unreadable or absent means "the user
/// will be asked", which is the safe way to be wrong: a hand raised needlessly is visible, while
/// one never raised leaves a session looking busy while it waits.
fn resolves_approvals_itself(mode: Option<PermissionMode>, config: &ConfigFile) -> bool {
    if let Some(mode) = mode {
        return mode != PermissionMode::User;
    }
    const AUTO_REVIEW: &str = "auto_review";
    let ConfigFile::Parsed(parsed) = config else {
        return false;
    };
    parsed
        .get("approvals_reviewer")
        .is_some_and(|value| mentions(value, AUTO_REVIEW))
}

/// The configuration override that turns Codex's memories off for one launch.
const MEMORIES_OFF: &str = "features.memories=false";

/// The variable the Herdr terminal multiplexer sets, by which Codex also sends what it copies to
/// the terminal as OSC 52.
const HERDR_MARKER: (&str, &str) = ("HERDR_ENV", "1");

/// The terminal title items every launch is given, in the order Codex's default title draws them.
/// `thread-title` is left out: until a thread is named it falls back to the thread id.
const TERMINAL_TITLE: &str = "[\"activity\",\"thread-name\",\"project-name\"]";

/// Whether `wanted` appears as a string anywhere inside this value.
fn mentions(value: &toml::Value, wanted: &str) -> bool {
    match value {
        toml::Value::String(text) => text == wanted,
        toml::Value::Array(items) => items.iter().any(|item| mentions(item, wanted)),
        toml::Value::Table(table) => table.values().any(|item| mentions(item, wanted)),
        _ => false,
    }
}

/// Whether a title item is the project `name`, whole or cut short with `...`. Any shorter prefix is
/// taken, rather than exactly the first 21 graphemes Codex keeps, which would take grapheme
/// segmentation to count.
fn is_project_item(item: &str, name: &str) -> bool {
    item == name
        || item.strip_suffix("...").is_some_and(|head| {
            !head.is_empty() && name.len() > head.len() && name.starts_with(head)
        })
}

/// A TOML basic string. JSON string escaping is a subset of TOML's, so serde_json produces a valid
/// one and spares us a second escaping implementation, but for U+007F, which JSON leaves as it is and
/// TOML does not allow.
pub(super) fn toml_string(value: &str) -> String {
    json!(value).to_string().replace('\u{7f}', "\\u007f")
}
