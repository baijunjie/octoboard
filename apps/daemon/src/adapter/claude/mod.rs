//! Claude Code adapter. Injection is by flags only, and `--settings` takes JSON, in a file the
//! launch writes owner-only because the daemon's key is in it, whose `hooks` merge with the
//! project's `.claude/settings.json` rather than replacing them.
//!
//! Two flags must never be passed, both of which silently drop the *project's* own configuration —
//! the exact failure Octoboard's "project configuration must not be overridden" rule exists to
//! prevent: `--setting-sources` (drops the project's permission rules and its hooks) and
//! `--strict-mcp-config` (drops the project's and the user's MCP servers). The injected MCP
//! server's key must not collide with one the project defines either, or the project's own
//! definition is silently never spawned.
//!
//! In a workspace the user has not trusted, Claude Code ignores the project's own `allow` rules
//! while still applying its `deny` rules, so the session is only ever more restrictive and nothing
//! breaks — but the user has no way to learn why their project's permissions are not applying. It
//! says so on stderr, which on a PTY is the same stream as the rendered UI, so the trust state is
//! read out of Claude Code's global config file instead of matched in terminal text. Read, never
//! written: Octoboard does not edit that file. The trust screen itself, which a fresh directory
//! raises, is recognised from terminal text and answered with keystrokes once the user has agreed
//! to that — see `crate::session::trust`.
//!
//! An approval mode chosen for the account is passed as `--permission-mode` on every launch and
//! resume, and none is passed for an account that follows its own configuration. Bypass permissions
//! also adds `skipDangerousModePermissionPrompt` to the `--settings` JSON: Octoboard asks the user
//! for that consent in Settings, and the flag-borne key keeps Claude Code's own blocking warning
//! from appearing without writing anything into the account's configuration files. Whatever the
//! mode, the `--settings` JSON also allows the injected MCP server's own tools, and nothing else.
//!
//! A workspace can pin its sessions to another Claude Code configuration directory
//! (`CLAUDE_CONFIG_DIR`). That directory holds the conversation transcripts as well as the global
//! config file, so everything here that reads or relaunches follows it: the variable is set for the
//! launch, and the trust state is read from the file inside it.
//!
//! Claude Code's transcript records no context window; only the input of its status line carries
//! one. So the `--settings` JSON also sets `statusLine`, to a command that hands the window to the
//! daemon and then runs the user's own status line, resolved afresh on every run, with the same
//! input, its output and exit status passed on unchanged (`status_line`). A
//! `statusLine` from the flags outranks the user's and the project's, so carrying theirs out is
//! this command's job, and their layout fields (`padding`, `refreshInterval`,
//! `hideVimModeIndicator`) are carried into the injected one when well-typed. What cannot be carried over is the status line's absence: with any status
//! line configured Claude Code drops its "? for shortcuts" footer hint, and in fullscreen keeps a
//! blank row for the line (read out of Claude Code 2.1.306), so a user with none of their own sees
//! those two changes. That is accepted as the price of the window. A managed `statusLine` outranks
//! the flags, and then this one never runs and the session reports no window.

pub(crate) mod accounts;
mod background_sessions;
mod compatibility;
mod compatibility_agents;
mod compatibility_commands;
mod compatibility_consumer;
mod compatibility_files;
mod compatibility_skills;
mod conversation;
mod feed;
mod hooks;
mod interaction;
mod library_servers;
mod login;
mod mcp_inventory;
pub(crate) mod models;
mod native_app;
mod native_binary;
mod places;
pub(crate) mod quota;
pub(crate) mod records;
pub(crate) mod screen;
pub mod settings;
mod shared_config;
mod skills;
mod stash;
mod status_line;
pub(crate) mod switch_continue;
pub(crate) mod transcript_watch;

use std::collections::HashMap;
use std::path::Path;

use anyhow::Context;
use serde_json::json;

use super::files::{canonical_project, read_regular_text, SMALL_FILE_LIMIT};
use super::{
    add_guard_group, guard_command, hook_command, hook_url, AgentProvider, AgentVersion,
    LaunchPlan, LaunchSpec, NamedTitle, COMMAND_HOOK_TIMEOUT_SECS, HTTP_HOOK_TIMEOUT_SECS,
};
use crate::extensions::outcome::GivenExtensions;
use crate::hostfs::replace::{replace_beside, Permissions};
use crate::platform::shell::{self, Arg, ResolvedBinary, Stderr};
use crate::protocol::{AgentId, BackgroundTask};
use crate::providers::{claude, ProviderDescriptor};
use crate::session::screen::ScreenReader;
use crate::session_tools;
use settings::{http_hooks_allowed, settings_files, untrusted_workspace_notice, user_status_line};

/// The events that carry the session states Octoboard shows. `StopFailure` is registered next to
/// `Stop` because the two are mutually exclusive — a turn ending in an API error fires only
/// `StopFailure`, and a daemon keying "finished" on `Stop` alone leaves that session looking busy
/// forever. `PostToolBatch` is here because a tool call rejected by Claude Code's own
/// pre-execution guard fires only that one, skipping `PreToolUse` and both post events.
/// `SubagentStart` and `SubagentStop` keep the background tasks current while the session is idle
/// and a subagent works (see `crate::hooks::HookInterpreter::background_tasks_change`).
const HOOK_EVENTS: &[&str] = &[
    "SessionStart",
    "UserPromptSubmit",
    "PreToolUse",
    "PostToolUse",
    "PostToolUseFailure",
    "PostToolBatch",
    "PermissionRequest",
    "Notification",
    "Stop",
    "StopFailure",
    "SubagentStart",
    "SubagentStop",
];

/// The first Claude Code that takes a `"type": "http"` hook handler, which posts the event's JSON
/// to a URL from inside the agent's own process: its changelog's 2.1.63 entry reads "Added HTTP
/// hooks". Older ones only run commands. A version that cannot be read counts as taking them.
const HTTP_HOOKS_SINCE: AgentVersion = (2, 1, 63);

/// The registered events Claude Code skips an HTTP handler for (it runs only commands on
/// `SessionStart` and `Setup`; measured on 2.1.307), so they keep the command handler whatever the
/// rest use. `SessionStart` is the only hook a launch or resume with no prompt sends, and the
/// daemon holds every write into the session until a first hook arrives (see
/// `crate::session::trust`), so without it such a session would hold its messages until the user
/// typed a prompt.
const COMMAND_ONLY_EVENTS: &[&str] = &["SessionStart"];

/// The tools the cross-project guard looks at: the ones that write a file.
const GUARD_MATCHER: &str = "Edit|Write|MultiEdit|NotebookEdit";

/// The first Claude Code that runs a `statusLine` command: its changelog's 1.0.71 entry reads
/// "Customizable status line". The status line is injected from it, and where the version cannot
/// be read; one whose input carries no context window still passes the user's own status line
/// through and reports nothing.
const STATUS_LINE_SINCE: AgentVersion = (1, 0, 71);

/// The file in the session's scratch directory that holds the `--settings` JSON, owner-only.
const SETTINGS_FILE: &str = "claude-settings.json";

/// Appended to the role text while the `simple_shell_commands` switch is on. Claude Code asks the
/// user to approve a Bash command its parser cannot fully read (a heredoc, a compound `cd … &&`),
/// since it cannot check every part of it against the permission rules; commands kept simple pass
/// without asking.
const SIMPLE_SHELL_COMMANDS_HINT: &str = "Keep Bash commands simple enough for Claude Code's \
permission check to read: write scripts and multi-line content to a file with the Write tool \
instead of a heredoc, run them by absolute path, and avoid `cd … &&` chains.";

pub struct ClaudeProvider;

impl ClaudeProvider {
    /// The `--settings` JSON, which `plan` writes to an owner-only file. A Claude Code that takes
    /// HTTP hooks posts each event to the daemon itself, so a hook costs no process at all, except
    /// for [`COMMAND_ONLY_EVENTS`]; with an older version, or when a settings file's
    /// `allowedHttpHookUrls` leaves the daemon's URL out (Claude Code then skips every HTTP hook
    /// silently), each event runs a command instead.
    /// `async` keeps a slow command off the turn's critical path (a 30 s hook took a turn from
    /// 6.8 s to 36.7 s without it) and `timeout` bounds it regardless; an HTTP hook has no `async`,
    /// and is kept off the critical path by the route answering before the event is applied (see
    /// `server::callbacks::hook_callback`). Claude Code runs a command through a shell, so the
    /// daemon is exec'd by the command itself rather than through the per-session hook script,
    /// which would be one more process to start per event.
    ///
    /// A daemon that cannot be reached, or does not answer within the timeout, shows a
    /// non-blocking error notice in Claude Code for an HTTP hook, where the command form swallows
    /// it. That is accepted: the daemon owns the session's terminal, so one that is gone has taken
    /// the session with it.
    /// The `--settings` JSON. `denied` are the `deniedMcpServers` entries that let the extension
    /// library's servers win over others of the same name (`library_servers`).
    fn settings_json(
        spec: &LaunchSpec<'_>,
        pinned: Option<&Path>,
        denied: &[serde_json::Value],
    ) -> String {
        let url = hook_url(
            spec.session_id,
            spec.launch_id,
            spec.daemon_port,
            spec.daemon_key,
        );
        let http = spec.agent_version.is_none_or(|v| v >= HTTP_HOOKS_SINCE) && {
            let project = canonical_project(spec.cwd);
            http_hooks_allowed(&url, &settings_files(spec, pinned, &project), &project)
        };
        let command = json!({
            "type": "command",
            "command": hook_command(
                spec.self_exe,
                spec.session_id,
                spec.launch_id,
                spec.daemon_port,
                spec.key_file,
                None,
            ),
            "async": true,
            "timeout": COMMAND_HOOK_TIMEOUT_SECS,
        });
        let http_handler = json!({
            "type": "http",
            "url": url,
            "timeout": HTTP_HOOK_TIMEOUT_SECS,
        });
        let mut hooks = serde_json::Map::new();
        for event in HOOK_EVENTS {
            let handler = if http && !COMMAND_ONLY_EVENTS.contains(event) {
                &http_handler
            } else {
                &command
            };
            let mut group = json!({ "hooks": [handler] });
            // Only `idle_prompt` is read (see `crate::hooks`); the matcher keeps the other
            // notifications from being delivered for nothing.
            if *event == "Notification" {
                group["matcher"] = json!("idle_prompt");
            }
            hooks.insert((*event).to_string(), json!([group]));
        }
        // The cross-project guard decides a file-edit call before it runs, so it is synchronous
        // and always a command, since it reads the list in the scratch directory and calls no
        // daemon, whatever form the status hooks take. Like their command form it is a command
        // line for the POSIX shell Claude Code runs commands through (Git Bash on Windows), and a
        // group of its own beside theirs: Claude Code runs every matching group, and the status
        // hooks must see every tool call.
        if let Some(guard) = &spec.guard {
            add_guard_group(
                &mut hooks,
                "PreToolUse",
                GUARD_MATCHER,
                &guard_command(guard),
            );
        }
        // Octoboard's own tools are not a decision to put to the user: each is something the
        // session was told to do, and a prompt for every one would make orchestration unusable.
        // A rule naming the server alone allows every tool of that server and no other; injected
        // rules merge with the user's and the project's, and a `deny` or `ask` of theirs still
        // outranks this `allow`, so nothing else the session may need approval for is widened.
        let mut settings = json!({
            "hooks": hooks,
            "permissions": { "allow": [format!("mcp__{}", session_tools::catalogue::SERVER_KEY)] },
        });
        if spec.settings.choice("approval_mode") == Some("bypass") {
            settings["skipDangerousModePermissionPrompt"] = json!(true);
        }
        // Claude Code merges a list setting of the flag with the user's own, so their denials hold
        // beside these.
        if !denied.is_empty() {
            settings["deniedMcpServers"] = json!(denied);
        }
        if spec.agent_version.is_none_or(|v| v >= STATUS_LINE_SINCE) {
            settings["statusLine"] = Self::status_line(spec, pinned);
        }
        settings.to_string()
    }

    /// The injected `statusLine`: the command that runs `octoboardd status-line`, with the layout
    /// fields of the user's own status line as they stand at launch. Only the fields Claude Code
    /// 2.1.306 knows are carried, each only with a value of the type its schema takes, so nothing
    /// in the user's files can make the flag's settings, hooks and all, fail to validate. The
    /// command is given the directories the user's settings files are in, worked out here as for
    /// the rest of this launch, and reads the files themselves again on every run.
    fn status_line(spec: &LaunchSpec<'_>, pinned: Option<&Path>) -> serde_json::Value {
        let user_dir = super::account_dir(AgentId::CLAUDE, pinned, spec.shell_env);
        let own = user_status_line(&user_dir, spec.cwd).unwrap_or_default();
        let (port, cwd, user_dir, key_file) = (
            spec.daemon_port.to_string(),
            spec.cwd.to_string_lossy(),
            user_dir.to_string_lossy(),
            spec.key_file.to_string_lossy(),
        );
        let command = shell::command_line(
            Path::new(spec.self_exe),
            &[
                Arg::Word("status-line"),
                Arg::Word("--provider"),
                Arg::Word(AgentId::CLAUDE.descriptor().id),
                Arg::Word("--session"),
                Arg::Value(spec.session_id),
                Arg::Word("--port"),
                Arg::Word(&port),
                Arg::Word("--key-file"),
                Arg::Value(&key_file),
                Arg::Word("--cwd"),
                Arg::Value(&cwd),
                Arg::Word("--config-dir"),
                Arg::Value(&user_dir),
            ],
            Stderr::Keep,
        );
        let mut line = serde_json::Map::new();
        line.insert("type".to_owned(), json!("command"));
        line.insert("command".to_owned(), json!(command));
        for key in ["padding", "refreshInterval", "hideVimModeIndicator"] {
            let valid = |value: &serde_json::Value| match key {
                "padding" => value.is_number(),
                "refreshInterval" => value.as_f64().is_some_and(|seconds| seconds >= 1.0),
                _ => value.is_boolean(),
            };
            if let Some(value) = own.get(key).filter(|value| valid(value)) {
                line.insert(key.to_owned(), value.clone());
            }
        }
        serde_json::Value::Object(line)
    }

    /// The `--mcp-config` JSON. Merged with the project's and the user's servers, which is why
    /// `--strict-mcp-config` must never be passed alongside it. `source_servers` are a
    /// compatibility source's, none of which may take Octoboard's own key.
    fn mcp_config_json(
        spec: &LaunchSpec<'_>,
        mut source_servers: serde_json::Map<String, serde_json::Value>,
    ) -> String {
        let (command, args) = super::mcp_server_command(spec);
        source_servers.insert(
            session_tools::catalogue::SERVER_KEY.to_string(),
            json!({
                "type": "stdio",
                "command": command,
                "args": args,
            }),
        );
        json!({ "mcpServers": source_servers }).to_string()
    }
}

impl AgentProvider for ClaudeProvider {
    #[cfg(test)]
    fn launch_fixture_version(&self) -> Option<super::AgentVersion> {
        Some((2, 1, 306))
    }

    fn descriptor(&self) -> &'static ProviderDescriptor {
        AgentId::CLAUDE.descriptor()
    }

    fn screen(&self) -> &'static dyn ScreenReader {
        &screen::ClaudeScreen
    }

    fn hooks(&self) -> &'static dyn crate::hooks::HookInterpreter {
        &hooks::ClaudeHooks
    }

    fn task_process_marker(&self, task: &BackgroundTask) -> Option<String> {
        task.command.as_deref().map(hooks::task_process_marker)
    }

    fn interactions(&self) -> Option<&'static dyn crate::session::interaction::InteractionReader> {
        Some(&interaction::ClaudeInteractions)
    }

    fn has_status_integration(&self) -> bool {
        true
    }

    fn accounts(&self) -> Option<&'static dyn crate::accounts::AccountOps> {
        Some(&accounts::ClaudeAccounts)
    }

    fn catalogue(&self) -> &'static dyn crate::agents::models::ModelCatalogue {
        &models::ClaudeCatalogue
    }

    fn records(&self) -> &'static dyn crate::records::RecordStore {
        &records::ClaudeRecords
    }

    fn compatibility_source(&self) -> Option<&'static dyn super::CompatibilitySource> {
        Some(&compatibility::ClaudeCompatibility)
    }

    fn skills(&self, scope: &super::SkillScope<'_>) -> Vec<crate::protocol::SessionSkill> {
        skills::list(scope)
    }

    fn status_line(&self) -> Option<&'static dyn super::StatusLine> {
        Some(&status_line::ClaudeStatusLine)
    }

    fn native_app(&self) -> Option<&'static dyn super::NativeApp> {
        Some(&native_app::ClaudeApp)
    }

    /// The program a package manager's shim of `@anthropic-ai/claude-code` starts, in the shim's
    /// place: a batch shim's `cmd` cannot carry the line breaks of the role description. `None`
    /// starts the shim itself, as a plain terminal would ([`native_binary::of`]).
    fn native_binary(&self, binary: &ResolvedBinary) -> anyhow::Result<Option<ResolvedBinary>> {
        Ok(native_binary::of(binary))
    }

    /// A native install keeps each release under `versions` (also `claude.exe` itself in
    /// `.local/bin` on Windows, which is no link); the package is `@anthropic-ai/claude-code` and
    /// the Homebrew cask `claude-code`. `claude update` updates a native install.
    fn cli_packaging(&self) -> &'static super::CliPackaging {
        &super::CliPackaging {
            native_layouts: &[
                &[".local", "share", "claude", "versions"],
                &[".local", "bin", "claude.exe"],
            ],
            native_markers: &[],
            native_update: &["update"],
            native_latest: None,
            native_manifest: None,
            npm_packages: &["@anthropic-ai/claude-code"],
            homebrew_formula: None,
            homebrew_cask: Some("claude-code"),
        }
    }

    /// Two layouts, each matched exactly, since a guess that is wrong switches hook mechanisms on
    /// a Claude Code that cannot take them. A native install keeps each release as a file named
    /// for its version in a directory called `versions` (`~/.local/share/claude/versions/2.1.301`,
    /// which `~/.local/bin/claude` links to). A package install keeps the version in the
    /// `package.json` of the nearest `claude-code` directory the binary resolves into, looked for
    /// no further out than the enclosing `node_modules`. Any other layout, or a path that cannot be
    /// followed, is `None`.
    fn installed_version(&self, binary: &str) -> Option<AgentVersion> {
        let resolved = crate::hostfs::canonical(binary).ok()?;
        let parent = resolved.parent()?;
        if parent.file_name().is_some_and(|name| name == "versions") {
            return super::parse_version(resolved.file_name()?.to_str()?);
        }
        for dir in parent.ancestors() {
            let name = dir.file_name()?;
            if name == "node_modules" {
                return None;
            }
            if name == "claude-code" {
                let manifest =
                    read_regular_text(&dir.join("package.json"), SMALL_FILE_LIMIT).ok()?;
                let manifest: serde_json::Value = serde_json::from_str(&manifest).ok()?;
                return super::parse_version(manifest.get("version")?.as_str()?);
            }
        }
        None
    }

    /// Claude Code leads its title with a status glyph that changes as it works, and shows its own
    /// name until the conversation has a title.
    fn task_title(&self, raw: &str, _project_names: &[String]) -> Option<String> {
        let raw = raw.trim();
        let mut chars = raw.chars();
        let title = match chars.next() {
            Some(glyph) if !glyph.is_ascii() && !glyph.is_alphanumeric() => chars.as_str().trim(),
            _ => raw,
        };
        (!title.is_empty() && title != "Claude Code").then(|| title.to_owned())
    }

    /// The transcript's `custom-title` line is the user's own rename and outranks the `ai-title`
    /// line Claude Code writes itself.
    fn named_title(&self, line: &str) -> Option<NamedTitle> {
        let (kind, key, precedence) = if line.contains("\"custom-title\"") {
            ("custom-title", "customTitle", 2)
        } else if line.contains("\"ai-title\"") {
            ("ai-title", "aiTitle", 1)
        } else {
            return None;
        };
        let value: serde_json::Value = serde_json::from_str(line).ok()?;
        (value.get("type")?.as_str()? == kind).then_some(())?;
        Some(NamedTitle {
            text: value.get(key)?.as_str()?.to_owned(),
            precedence,
        })
    }

    /// What the user typed, from a transcript `user` line that only the user sent: not one Claude
    /// Code added itself, nor one with an `origin.kind` other than `human`. A slash command is
    /// written in tags and reads back as typed, `/name args`, when it was sent as a prompt (the
    /// line carries a `promptId`); a local command such as `/clear` is written in the same tags
    /// without one, and like any other tagged line (shell input, a local command's output) is no
    /// prompt.
    ///
    /// Claude Code writes no `ai-title` for a conversation that opens with a slash command, so
    /// such a session would have no title until the user types a prompt of their own.
    fn prompt_text(&self, line: &str) -> Option<String> {
        if !line.contains("\"type\":\"user\"") {
            return None;
        }
        let value: serde_json::Value = serde_json::from_str(line).ok()?;
        let flag = |key| value.get(key).and_then(|v| v.as_bool()) == Some(true);
        let sent_by_other = value
            .pointer("/origin/kind")
            .is_some_and(|kind| kind.as_str() != Some("human"));
        if value.get("type")?.as_str()? != "user"
            || flag("isMeta")
            || flag("isCompactSummary")
            || sent_by_other
        {
            return None;
        }
        let text = match value.get("message")?.get("content")? {
            serde_json::Value::String(text) => text.clone(),
            serde_json::Value::Array(blocks) => blocks
                .iter()
                .filter(|block| block.get("type").and_then(|t| t.as_str()) == Some("text"))
                .filter_map(|block| block.get("text")?.as_str())
                .collect::<Vec<_>>()
                .join("\n"),
            _ => return None,
        };
        let text = text.trim();
        if !text.starts_with('<') {
            return (!text.is_empty()).then(|| text.to_owned());
        }
        if !text.starts_with("<command-") || value.get("promptId").is_none() {
            return None;
        }
        let tag = |name: &str| {
            let open = format!("<{name}>");
            let start = text.find(&open)? + open.len();
            let end = start + text[start..].find(&format!("</{name}>"))?;
            Some(text[start..end].trim())
        };
        let name = tag("command-name")?;
        let args = tag("command-args").unwrap_or_default();
        Some(format!("{name} {args}").trim_end().to_owned())
    }

    fn plan(&self, spec: &LaunchSpec<'_>) -> anyhow::Result<LaunchPlan> {
        let pinned = super::pinned_config_dir(spec, AgentId::CLAUDE)?;
        let mut args = Vec::new();

        match spec.resume_agent_session_id {
            Some(id) => {
                args.push("--resume".to_string());
                args.push(id.to_string());
            }
            None => {
                args.push("--session-id".to_string());
                args.push(spec.new_agent_session_id.to_string());
            }
        }
        // A path, not the JSON: the HTTP hook's URL in it carries the daemon's key, and arguments
        // can be listed by every user of the machine. `--settings` takes either.
        let library = library_servers::library_servers(spec);
        let settings_file = spec.scratch.join(SETTINGS_FILE);
        replace_beside(
            &settings_file,
            Self::settings_json(spec, pinned, &library.denied).as_bytes(),
            Permissions::Private,
        )
        .context("writing the session's settings file")?;
        args.push("--settings".to_string());
        args.push(settings_file.to_string_lossy().into_owned());
        // What the compatibility source (Codex's) gives: its servers beside Octoboard's own, its
        // skills, prompts and agents as a plugin directory built afresh for every launch, and its
        // instructions after the role text.
        let source = spec.compatibility_source(AgentId::CODEX);
        let mut source_servers = source
            .map(|source| compatibility_consumer::servers(source, spec, pinned))
            .unwrap_or_default();
        // The extension library's connectors take the place of a source's servers of their names,
        // and a name denied for a plugin's server to win is no source's either.
        source_servers
            .servers
            .retain(|name, _| !library.denied_names.contains(name));
        source_servers.servers.extend(library.servers);
        source_servers.env.extend(library.env);
        args.push("--mcp-config".to_string());
        args.push(Self::mcp_config_json(spec, source_servers.servers));
        let plugin = source
            .map(|source| compatibility_consumer::plugin(source, spec))
            .unwrap_or_default();
        if let Some(dir) = plugin.dir {
            args.push("--plugin-dir".to_string());
            args.push(dir.to_string_lossy().into_owned());
        }
        // The extension library's skills as one plugin, and each of its plugins loaded whole,
        // its hooks, agents, commands and MCP servers with it: `--plugin-dir` is taken once per
        // directory (Claude Code 2.1.335).
        let manifest = crate::providers::claude::PLUGIN_FORMAT.manifest;
        let extension_dirs = crate::adapter::extension_dirs::skills_plugin(spec, manifest)
            .into_iter()
            .chain(crate::adapter::extension_dirs::plugins_with_manifest(
                spec, manifest,
            ));
        for dir in extension_dirs {
            args.push("--plugin-dir".to_string());
            args.push(dir.to_string_lossy().into_owned());
        }
        let mut role = session_tools::role::role_description(
            spec.kind,
            spec.owner.as_ref(),
            AgentId::CLAUDE,
            &spec.role_options(),
        );
        if let Some(source) = source {
            role.push_str("\n\n");
            role.push_str(&source.instructions_beside(
                AgentId::CLAUDE.label(),
                spec.shell_env,
                super::GivenNatively {
                    agents: plugin.agents_given,
                    ..Default::default()
                },
            ));
        }
        if spec.settings.switch("simple_shell_commands") {
            role.push_str("\n\n");
            role.push_str(SIMPLE_SHELL_COMMANDS_HINT);
        }
        args.push("--append-system-prompt".to_string());
        args.push(role);
        // Last, after every list-valued flag has closed. All are global flags, so they sit
        // alongside `--resume` too.
        let permission_mode = match spec.settings.choice("approval_mode") {
            Some("auto") => Some("auto"),
            // `default` rather than `manual`: every Claude Code version accepts it, and it is what
            // the hooks and the transcript report; `manual` exists only from 2.1.200.
            Some("manual") => Some("default"),
            Some("accept_edits") => Some("acceptEdits"),
            Some("plan") => Some("plan"),
            Some("bypass") => Some("bypassPermissions"),
            _ => None,
        };
        if let Some(mode) = permission_mode {
            args.push("--permission-mode".to_string());
            args.push(mode.to_string());
        }
        if let Some(model) = spec.model {
            args.push("--model".to_string());
            args.push(model.to_string());
        }
        // Claude Code quietly lowers `max` and `xhigh` to `high` on a model that does not support
        // them. No floor, by decision: a release without the flag refuses it before it draws
        // anything (`error: unknown option '<option>'`, status 1, measured on 2.1.332), and with
        // no `reduced_plan` that early exit relaunches bare, without the effort.
        if let Some(effort) = spec.effort {
            args.push("--effort".to_string());
            args.push(effort.to_string());
        }
        // The prompt, a new session's task or a resume's instruction, comes last, after a bare
        // `--`: Claude Code refuses a prompt that starts with `-` anywhere else ("unknown
        // option"), and the `--` also closes the list-valued flags before it (`--mcp-config`
        // reads a prompt left after it as another config path) ([`place_task`]).
        let (first_message, shaped_prompt) = place_task(&mut args, spec);

        let mut env = source_servers.env;
        // Octoboard resumes a conversation under whichever account the session is switched to,
        // and Claude Code answers a transcript that another login started with a dialog that has
        // Exit focused (from 2.1.337, behind a server flag; the screens measured on 2.1.340): the
        // next queued message's paste and Enter would pick it and end the session. Octoboard
        // handles the transcript itself, so the dialog is never wanted. The variable's effect is
        // read from the 2.1.337 gate in the executable and its name found in 2.1.339 and 2.1.340;
        // it was not run with the variable set (`ACCOUNT_DIALOG_OFF`).
        env.push((
            ACCOUNT_DIALOG_OFF.0.to_string(),
            ACCOUNT_DIALOG_OFF.1.to_string(),
        ));
        if let Some(dir) = pinned {
            let (var, value) = claude::LAYOUT
                .config_dir_export(dir)
                .expect("Claude Code's variable names its configuration directory itself");
            env.push((var.to_string(), value.to_string_lossy().into_owned()));
        }
        // Claude Code writes auto memory into `projects/<key>/memory/` without asking only while
        // the path is spelled inside the account's own directory, so through a linked
        // `projects/` it asks, or refuses outright in a headless run. Moving the memory root to
        // the resolved shared directory restores that, and keeps memory where the default
        // account keeps it. An undocumented internal variable, set for this launch only and
        // never in the user's settings.
        if let Some(dir) = spec.shared_default_dir {
            env.push((
                "CLAUDE_CODE_REMOTE_MEMORY_DIR".to_string(),
                dir.to_string_lossy().into_owned(),
            ));
        }
        // Auto memory off for this launch, its instructions to the model and its directory
        // included (2.1.274 and 2.1.328, measured). The variable outranks every setting of the
        // user's, `autoMemoryEnabled` included, and a user's own `0` loses to it because the plan's
        // environment is layered over the shell's. The shared memory root above stays set, without
        // effect on auto memory (see "Each agent's own memory" in `docs/agent-cli-reference.md`).
        if spec.native_memory_off {
            env.push((AUTO_MEMORY_OFF.0.to_string(), AUTO_MEMORY_OFF.1.to_string()));
        }

        Ok(LaunchPlan {
            args,
            env,
            notice: untrusted_workspace_notice(spec, pinned),
            shaped_prompt,
            first_message,
            given: (plugin.outcome != GivenExtensions::default()).then_some(plugin.outcome),
            ..LaunchPlan::default()
        })
    }

    /// `--resume <id>` for a resume, `--model`, and the task after a bare `--` as the plan gives
    /// it ([`place_task`]); a new conversation is Claude Code's own, given no id.
    fn bare_plan(&self, spec: &LaunchSpec<'_>) -> super::BarePlan {
        let mut args = Vec::new();
        if let Some(id) = spec.resume_agent_session_id {
            args.push("--resume".to_string());
            args.push(id.to_string());
        }
        if let Some(model) = spec.model {
            args.push("--model".to_string());
            args.push(model.to_string());
        }
        let (first_message, shaped_prompt) = place_task(&mut args, spec);
        // The one entry a bare launch keeps (see `ACCOUNT_DIALOG_OFF`): an account switch whose
        // relaunch exits once as it starts is relaunched one tier down, which for Claude Code is
        // this one, and the dialog about whose the conversation is would otherwise come up there
        // with Exit focused. An environment entry, no argument, so it cannot make the launch fail.
        super::BarePlan {
            args,
            env: vec![(
                ACCOUNT_DIALOG_OFF.0.to_string(),
                ACCOUNT_DIALOG_OFF.1.to_string(),
            )],
            shaped_prompt,
            first_message,
        }
    }

    /// Every enhanced plan registers `SessionStart` as a command hook, which Claude Code runs as it
    /// starts a session, a resume with no prompt included, once any trust screen is answered (see
    /// `docs/agent-cli-reference.md`, "`SessionStart` and `Setup` run no HTTP handler"). A launch
    /// whose hooks are switched off by the user's or a managed configuration, or a release that no
    /// longer runs them, is then read as one without hooks once the bound runs out, and releases
    /// what it holds at its input box.
    fn first_hook_due(&self, _spec: &LaunchSpec<'_>, _plan: &LaunchPlan) -> super::FirstHook {
        super::FirstHook::AtStart
    }

    /// Stops the background session that holds a conversation being resumed (see
    /// `background_sessions`).
    fn before_launch(
        &self,
        spec: &LaunchSpec<'_>,
        binary: &ResolvedBinary,
        environment: &HashMap<String, String>,
    ) {
        let Some(conversation) = spec.resume_agent_session_id else {
            return;
        };
        if spec
            .agent_version
            .is_none_or(|v| v >= background_sessions::BACKGROUND_SESSIONS_SINCE)
        {
            background_sessions::stop_holders(binary, environment, conversation);
        }
    }
}

/// The environment entry that stops Claude Code asking whose a resumed conversation is (the
/// "This session belongs to another account" dialog; see `docs/agent-cli-reference.md`).
const ACCOUNT_DIALOG_OFF: (&str, &str) = ("CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG", "1");

/// The environment entry that turns Claude Code's auto memory off for one launch.
const AUTO_MEMORY_OFF: (&str, &str) = ("CLAUDE_CODE_DISABLE_AUTO_MEMORY", "1");

/// Gives Claude Code the task of `spec`, a new session's task or a resume's instruction, last on
/// `args`: a bare `--`, then the prompt ([`prompt_argument`]); and answers that prompt where it is
/// not the task as written ([`LaunchPlan::shaped_prompt`]). Where the command line cannot take
/// it beside `args` (the role text takes much of it on Windows; a script shim takes none), it
/// answers the task as the session's first message instead ([`super::place_first_task`]), which
/// a resume's dialog holds until it is answered (`claude_resume_at_launch`). The plan and the
/// bare plan alike: `(first_message, shaped_prompt)`.
///
/// The text is passed as it was written, invisible characters included: Claude Code removes those
/// it takes for invisible itself and keeps the ones a script's spelling needs (2.1.330, measured),
/// and the prompt it then reports is matched with them ignored
/// (`screen::ClaudeScreen::same_as_submitted`). Nothing is passed of a prompt that is blank
/// without them.
fn place_task(args: &mut Vec<String>, spec: &LaunchSpec<'_>) -> (Option<String>, Option<String>) {
    let Some(prompt) = spec
        .task
        .filter(|prompt| !crate::session::term::is_blank_once_stripped(prompt))
        .map(prompt_argument)
    else {
        return (None, None);
    };
    let shaped = (Some(prompt.as_str()) != spec.task).then(|| prompt.clone());
    match super::place_first_task(spec, args, vec!["--".to_string(), prompt], spec.task) {
        Some(first_message) => (Some(first_message), None),
        None => (None, shaped),
    }
}

/// `text` as the prompt argument after the bare `--`: as it is, except that one word shaped like
/// a command's name (ASCII letters, digits, `-` and `_`) gets a leading space. Claude Code still
/// runs an argument after `--` that names one of its subcommands (`claude <flags> -- update`
/// updates the CLI, 2.1.330, measured), a prompt of several words never names one, and with the
/// space the word is the prompt, which the model and the hooks get with the space kept. Any such
/// word is guarded, not a list of today's subcommands, so that a later release's are covered.
fn prompt_argument(text: &str) -> String {
    let command_like = !text.is_empty()
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if command_like {
        format!(" {text}")
    } else {
        text.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapter::tests::spec_fixture;
    use crate::adapter::{EarlyExit, LaunchTier};
    use crate::providers::{ProviderSettings, SettingValue};

    /// A background command's processes are found by the `eval '<command>'` the shell Claude Code
    /// runs it in carries, the command single-quoted with a `'` in it written `'"'"'`; a task
    /// with no command has none.
    #[test]
    fn a_task_is_marked_by_its_command_as_the_shell_it_runs_in_quotes_it() {
        let task = |command: Option<&str>| BackgroundTask {
            id: "t".to_string(),
            command: command.map(str::to_string),
            ..Default::default()
        };
        assert_eq!(
            ClaudeProvider.task_process_marker(&task(Some("sleep 45; echo finished"))),
            Some("eval 'sleep 45; echo finished'".to_string())
        );
        assert_eq!(
            ClaudeProvider.task_process_marker(&task(Some("echo 'a b'"))),
            Some("eval 'echo '\"'\"'a b'\"'\"''".to_string())
        );
        assert_eq!(ClaudeProvider.task_process_marker(&task(None)), None);
    }

    /// Claude Code's bare launch: `--resume`, `--model` and the task after `--`, a word shaped like a
    /// subcommand given its leading space as in the plan; a new conversation is given no id.
    #[test]
    fn its_bare_plan_names_the_conversation_the_model_and_the_task_only() {
        let mut fixture = crate::adapter::tests::spec_fixture();
        fixture.model = Some("model-a".to_string());
        let bare = |resume: Option<&str>, task: Option<&str>| {
            let mut spec = fixture.spec();
            spec.resume_agent_session_id = resume;
            spec.task = task;
            ClaudeProvider.bare_plan(&spec)
        };
        assert_eq!(
            bare(Some("c-1"), None).args,
            ["--resume", "c-1", "--model", "model-a"]
        );
        assert_eq!(
            bare(None, Some("do it")).args,
            ["--model", "model-a", "--", "do it"]
        );
        let shaped = bare(None, Some("update"));
        assert_eq!(shaped.args.last().map(String::as_str), Some(" update"));
        assert_eq!(shaped.shaped_prompt.as_deref(), Some(" update"));
    }

    /// An enhanced launch's first hook, `SessionStart`, comes as Claude Code starts, so a launch
    /// whose hooks never come is found without them after the bound, idle or not.
    #[test]
    fn its_first_hook_is_due_as_it_starts() {
        let fixture = spec_fixture();
        let spec = fixture.spec();
        let plan = ClaudeProvider.plan(&spec).expect("plan");
        assert_eq!(
            ClaudeProvider.first_hook_due(&spec, &plan),
            crate::adapter::FirstHook::AtStart
        );
    }

    /// The early exits of Claude Code 2.1.332, as it wrote them on a terminal: its refusal of an
    /// option it does not know, and a near miss, a settings file not found. Neither gives a reduced
    /// plan, so the relaunch after either is bare.
    #[test]
    fn an_early_exit_gives_no_reduced_plan() {
        for capture in [
            "claude_early_exit_unknown_option_2.1.332.bin",
            "claude_early_exit_settings_not_found_2.1.332.bin",
        ] {
            let bytes = std::fs::read(
                Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("testdata")
                    .join(capture),
            )
            .unwrap();
            let exit = crate::adapter::EarlyExit {
                output: String::from_utf8_lossy(&bytes).into_owned(),
                status: Some(1),
            };
            let mut fixture = spec_fixture();
            fixture.effort = Some("high".to_string());
            assert!(
                ClaudeProvider
                    .reduced_plan(&fixture.spec(), &exit)
                    .is_none(),
                "{capture}"
            );
        }
    }

    /// `--effort` has no floor: a chosen effort is passed to an old release, and to one whose
    /// version is not known, as to a current one.
    #[test]
    fn the_effort_is_passed_whatever_the_version() {
        for version in [None, Some((1, 0, 0)), Some((2, 1, 332))] {
            let mut fixture = spec_fixture();
            fixture.agent_version = version;
            fixture.effort = Some("high".to_string());
            let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
            assert!(
                plan.args
                    .windows(2)
                    .any(|pair| pair == ["--effort", "high"]),
                "{version:?}"
            );
        }
    }

    /// Claude Code's status comes from its hooks and signals, which win over OSC 7501.
    #[test]
    fn it_has_a_status_integration() {
        assert!(ClaudeProvider.has_status_integration());
    }

    /// Claude Code says its session has started with its `SessionStart` event and no other.
    #[test]
    fn only_session_start_announces_the_session_start() {
        crate::adapter::tests::only_announces_session_start(
            crate::protocol::AgentId::CLAUDE,
            "SessionStart",
        );
    }

    /// Claude Code's collapsed paste is `[Pasted text #<n>]` or `[Pasted text #<n> +<m> lines]`,
    /// the whole of the box's text and nothing near it.
    #[test]
    fn a_collapsed_paste_is_recognised_strictly() {
        let screen = crate::adapter::provider(crate::protocol::AgentId::CLAUDE).screen();
        for placeholder in [
            "[Pasted text #1]",
            "[Pasted text #12]",
            "[Pasted text #1 +24 lines]",
            "[Pasted text #3 +0 lines]",
        ] {
            assert!(screen.collapsed_paste(placeholder), "{placeholder}");
        }
        for text in [
            "",
            "Pasted text #1",
            "[Pasted text #]",
            "[Pasted text #a]",
            "[Pasted text #1",
            "[Pasted text #1 +]",
            "[Pasted text #1 + lines]",
            "[Pasted text #1 +x lines]",
            "[Pasted text #1 +-2 lines]",
            "[Pasted text #1 +2 line]",
            "[Pasted text #1 +2 lines",
            "[Pasted text #1 +2 lines] more",
            "more [Pasted text #1]",
            "[Pasted text #1] [Pasted text #2]",
            "[pasted text #1]",
            "[Pasted text #1 +2]",
            " [Pasted text #1]",
        ] {
            assert!(!screen.collapsed_paste(text), "{text:?}");
        }
    }

    #[test]
    fn terminal_titles_lose_the_status_glyph_and_the_placeholder() {
        let task = |raw| ClaudeProvider.task_title(raw, &[]);
        assert_eq!(task("✳ Claude Code"), None);
        assert_eq!(task("◐ Claude Code"), None);
        assert_eq!(
            task("◐ Pseudo terminal explanation").as_deref(),
            Some("Pseudo terminal explanation")
        );
        assert_eq!(
            task("✳ Pseudo terminal explanation").as_deref(),
            Some("Pseudo terminal explanation")
        );
        assert_eq!(task("Fix the build").as_deref(), Some("Fix the build"));
        assert_eq!(task(""), None);
    }

    #[test]
    fn the_transcripts_custom_title_outranks_its_ai_title() {
        let title = |line| {
            ClaudeProvider
                .named_title(line)
                .map(|t| (t.precedence, t.text))
        };
        assert_eq!(
            title(r#"{"type":"ai-title","aiTitle":"Generated","sessionId":"x"}"#),
            Some((1, "Generated".to_owned()))
        );
        assert_eq!(
            title(r#"{"type":"custom-title","customTitle":"Mine","sessionId":"x"}"#),
            Some((2, "Mine".to_owned()))
        );
        assert_eq!(
            title(r#"{"type":"user","message":"an ai-title mention"}"#),
            None
        );
    }

    #[test]
    fn the_typed_prompt_is_read_from_the_lines_the_user_sent() {
        // A transcript opened with `/clear` and then a skill's command: of the caveat, the local
        // command, the skill command, the skill body and a tool result, only the skill command is
        // what the user sent.
        let capture = std::fs::read_to_string(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("testdata/titles_claude_2.1.308_command.jsonl"),
        )
        .unwrap();
        let prompts: Vec<_> = capture
            .lines()
            .map(|line| ClaudeProvider.prompt_text(line))
            .collect();
        assert_eq!(
            prompts,
            [None, None, Some("/scratch-skill".to_owned()), None, None]
        );

        let prompt = |content: &str| {
            ClaudeProvider.prompt_text(&format!(
                r#"{{"type":"user","promptId":"p","message":{{"role":"user","content":{content}}}}}"#
            ))
        };
        assert_eq!(
            prompt(r#"[{"type":"image"},{"type":"text","text":"What is this?"}]"#).as_deref(),
            Some("What is this?")
        );
        assert_eq!(
            prompt(r#""<command-message>fix</command-message>\n<command-name>/fix</command-name>\n<command-args>docs/bugs/a.md</command-args>""#)
                .as_deref(),
            Some("/fix docs/bugs/a.md")
        );
        assert_eq!(
            prompt(r#""Why is <command-name>/fix</command-name> untitled?""#).as_deref(),
            Some("Why is <command-name>/fix</command-name> untitled?")
        );
        assert_eq!(prompt(r#""<bash-input>ls</bash-input>""#), None);
        assert_eq!(
            prompt(r#""<bash-input>echo <command-name>/fix</command-name></bash-input>""#),
            None
        );
        let peer = r#"{"type":"user","promptId":"p","origin":{"kind":"peer"},"message":{"role":"user","content":"From another session"}}"#;
        assert_eq!(ClaudeProvider.prompt_text(peer), None);
        let summary = r#"{"type":"user","promptId":"p","isCompactSummary":true,"message":{"role":"user","content":"This session is being continued"}}"#;
        assert_eq!(ClaudeProvider.prompt_text(summary), None);
    }

    /// With no model or effort set, neither flag is passed, so Claude Code keeps its own choice.
    #[test]
    fn no_model_or_effort_adds_no_flags() {
        let fixture = spec_fixture();
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        for flag in ["--model", "--effort"] {
            assert!(!plan.args.iter().any(|arg| arg == flag), "{flag}");
        }
    }

    #[test]
    fn a_model_and_effort_are_appended_after_every_other_flag() {
        let mut fixture = spec_fixture();
        fixture.model = Some("opus".to_string());
        fixture.effort = Some("high".to_string());
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        assert_eq!(
            plan.args[plan.args.len() - 4..],
            ["--model", "opus", "--effort", "high"]
        );
    }

    /// The flag follows the choice on a fresh launch and a resume alike; following the account
    /// configuration passes none, and only Bypass permissions carries the consent key in
    /// `--settings`. Octoboard's own tools are allowed under every choice, and nothing else is.
    #[test]
    fn the_approval_mode_is_passed_on_fresh_launches_and_resumes() {
        let mut fixture = spec_fixture();
        fixture.model = Some("opus".to_string());
        let cases = [
            (None, None, false),
            (Some("auto"), Some("auto"), false),
            (Some("manual"), Some("default"), false),
            (Some("accept_edits"), Some("acceptEdits"), false),
            (Some("plan"), Some("plan"), false),
            (Some("bypass"), Some("bypassPermissions"), true),
        ];
        for (mode, flag, bypass) in cases {
            if let Some(mode) = mode {
                assert!(AgentId::CLAUDE
                    .descriptor()
                    .setting("approval_mode")
                    .unwrap()
                    .accepts(&SettingValue::Choice(mode.to_string())));
            }
            for resume in [None, Some("conversation-1")] {
                let settings = ProviderSettings::new(mode.map(|mode| {
                    (
                        "approval_mode".to_string(),
                        Some(SettingValue::Choice(mode.to_string())),
                    )
                }));
                let mut spec = fixture.spec();
                spec.settings = &settings;
                spec.resume_agent_session_id = resume;
                let plan = ClaudeProvider.plan(&spec).expect("plan");
                let position = plan.args.iter().position(|arg| arg == "--permission-mode");
                assert_eq!(
                    position.map(|at| plan.args[at + 1].as_str()),
                    flag,
                    "{mode:?} {resume:?}"
                );
                if let Some(at) = position {
                    assert_eq!(
                        plan.args
                            .iter()
                            .filter(|arg| *arg == "--permission-mode")
                            .count(),
                        1
                    );
                    assert!(
                        at > plan
                            .args
                            .iter()
                            .position(|arg| arg == "--mcp-config")
                            .unwrap()
                    );
                }
                let settings = settings_of(&plan);
                assert_eq!(
                    settings.get("skipDangerousModePermissionPrompt"),
                    bypass.then_some(&serde_json::Value::Bool(true)),
                    "{mode:?} {resume:?}"
                );
                assert!(settings["hooks"].is_object());
                assert_eq!(
                    settings["permissions"],
                    serde_json::json!({ "allow": ["mcp__octoboard"] }),
                    "{mode:?} {resume:?}"
                );
            }
        }
    }

    #[test]
    fn never_passes_the_flags_that_drop_the_projects_own_configuration() {
        let fixture = spec_fixture();
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        for forbidden in ["--setting-sources", "--strict-mcp-config"] {
            assert!(
                !plan.args.iter().any(|arg| arg == forbidden),
                "{forbidden} must never be passed"
            );
        }
    }

    /// The environment entries of a plan other than `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG`, which
    /// every Claude launch carries, the bare one included (`ACCOUNT_DIALOG_OFF`).
    fn env_besides_the_account_dialog_switch(plan: &LaunchPlan) -> Vec<(String, String)> {
        plan.env
            .iter()
            .filter(|(key, _)| key != ACCOUNT_DIALOG_OFF.0)
            .cloned()
            .collect()
    }

    /// Every launch turns off the dialog about the owner of a resumed conversation, which an
    /// account switch would raise with Exit focused (`ACCOUNT_DIALOG_OFF`): the enhanced plan and
    /// the bare one both, since a relaunch after an early exit falls to the bare one. The bare
    /// plan's other environment stays empty and its arguments carry none of the entry.
    #[test]
    fn every_launch_turns_off_the_account_dialog() {
        let mut fixture = spec_fixture();
        let entry = (
            "CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG".to_string(),
            "1".to_string(),
        );
        assert_eq!(
            ClaudeProvider.plan(&fixture.spec()).expect("plan").env,
            vec![entry.clone()]
        );
        let dir = fixture.scratch.join("claude-alt");
        std::fs::create_dir_all(&dir).expect("config dir");
        fixture.config_dir = Some(dir);
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        assert!(plan.env.contains(&entry), "{:?}", plan.env);

        let bare = ClaudeProvider.bare_plan(&fixture.spec());
        assert_eq!(bare.env, vec![entry.clone()]);
        assert!(
            !bare.args.iter().any(|arg| arg.contains("ACCOUNT_DIALOG")),
            "{:?}",
            bare.args
        );
        assert_eq!(bare.into_launch_plan().env, vec![entry]);
    }

    /// A resume under another account's directory, which is what an account switch relaunches,
    /// carries `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1` beside `CLAUDE_CONFIG_DIR`: without it Claude
    /// Code asks whose the transcript is, with Exit focused.
    #[test]
    fn a_resume_under_another_account_turns_off_the_account_dialog() {
        let mut fixture = spec_fixture();
        let dir = fixture.scratch.join("claude-switched-to");
        std::fs::create_dir_all(&dir).expect("config dir");
        fixture.config_dir = Some(dir.clone());
        let mut spec = fixture.spec();
        spec.resume_agent_session_id = Some("agent-side-id");
        let plan = ClaudeProvider.plan(&spec).expect("plan");
        assert!(
            plan.args
                .windows(2)
                .any(|pair| pair == ["--resume", "agent-side-id"]),
            "{:?}",
            plan.args
        );
        assert!(
            plan.env.contains(&(
                "CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG".to_string(),
                "1".to_string()
            )),
            "{:?}",
            plan.env
        );
        assert!(
            plan.env.contains(&(
                "CLAUDE_CONFIG_DIR".to_string(),
                dir.to_string_lossy().into_owned()
            )),
            "{:?}",
            plan.env
        );
        // The entry is there once, whatever else the plan carries.
        let entries = plan
            .env
            .iter()
            .filter(|(key, _)| key == "CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG")
            .count();
        assert_eq!(entries, 1, "{:?}", plan.env);
    }

    /// The entry is Claude Code's: no other agent's launch carries it, the bare one included. A
    /// provider whose enhanced plan cannot be built from the fixture is checked by its bare plan.
    #[test]
    fn no_other_agents_launch_turns_off_the_account_dialog() {
        use crate::protocol::AgentId;
        for agent in AgentId::ALL {
            if agent == AgentId::CLAUDE {
                continue;
            }
            let provider = crate::adapter::provider(agent);
            let mut fixture = spec_fixture();
            fixture.agent_version = provider.launch_fixture_version();
            let mut envs = vec![provider.bare_plan(&fixture.spec()).env];
            if let Ok(plan) = provider.plan(&fixture.spec()) {
                envs.push(plan.env);
            }
            for env in envs {
                assert!(
                    !env.iter()
                        .any(|(key, _)| key == "CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG"),
                    "{agent:?}: {env:?}"
                );
            }
        }
    }

    /// A Claude resume planned through the tier decision at `highest`. Every tier turns off the
    /// dialog about the owner of a resumed conversation: an account switch resumes under another
    /// login, and the dialog's Exit row has the focus, so a queued message's Enter would end the
    /// session.
    fn resume_planned_at(
        fixture: &crate::adapter::tests::SpecFixture,
        highest: LaunchTier,
        early_exit: Option<&EarlyExit>,
        prepared: anyhow::Result<()>,
    ) -> crate::session::term::PlannedLaunch {
        let mut spec = fixture.spec();
        spec.resume_agent_session_id = Some("conversation-1");
        let launch = crate::session::term::plan_launch(
            AgentId::CLAUDE,
            &ClaudeProvider,
            &spec,
            &ResolvedBinary::default(),
            highest,
            early_exit,
            prepared,
        )
        .expect("planned");
        assert!(
            launch.plan.args.iter().any(|arg| arg == "conversation-1"),
            "{:?}",
            launch.plan.args
        );
        launch
    }

    fn account_dialog_off() -> (String, String) {
        (
            ACCOUNT_DIALOG_OFF.0.to_string(),
            ACCOUNT_DIALOG_OFF.1.to_string(),
        )
    }

    /// The enhanced launch of a Claude resume turns off the account dialog.
    #[test]
    fn an_enhanced_claude_resume_turns_off_the_account_dialog() {
        let launch = resume_planned_at(&spec_fixture(), LaunchTier::Enhanced, None, Ok(()));
        assert_eq!(launch.tier, LaunchTier::Enhanced);
        assert!(
            launch.plan.env.contains(&account_dialog_off()),
            "{:?}",
            launch.plan.env
        );
    }

    /// A Claude resume that starts bare, however it got there (held to the bare tier, a
    /// preparation that failed, a retry after an early exit), still turns off the account dialog:
    /// the relaunch of an account switch that exited at its start falls to this tier, and the
    /// dialog would come back there. The entry is carried once, beside the pinned account
    /// directory.
    #[test]
    fn a_bare_claude_resume_carries_the_account_dialog_switch_beside_the_pinned_directory() {
        let mut fixture = spec_fixture();
        let account = fixture.scratch.join("claude-switched-to");
        std::fs::create_dir_all(&account).expect("account");
        fixture.config_dir = Some(account.clone());
        let pinned = (
            "CLAUDE_CONFIG_DIR".to_string(),
            account.to_string_lossy().into_owned(),
        );
        let exit = EarlyExit {
            output: "error: unexpected argument '--hooks'".to_string(),
            status: Some(2),
        };
        for (what, launch) in [
            (
                "held to bare",
                resume_planned_at(&fixture, LaunchTier::Bare, None, Ok(())),
            ),
            (
                "the preparation failed",
                resume_planned_at(
                    &fixture,
                    LaunchTier::Enhanced,
                    None,
                    Err(anyhow::anyhow!("the scratch directory could not be made")),
                ),
            ),
            (
                "after an early exit",
                resume_planned_at(&fixture, LaunchTier::Reduced, Some(&exit), Ok(())),
            ),
        ] {
            assert_eq!(launch.tier, LaunchTier::Bare, "{what}");
            let mut env = launch.plan.env.clone();
            env.sort();
            assert_eq!(env, [account_dialog_off(), pinned.clone()], "{what}");
        }
    }

    /// A workspace's setting reaches Claude Code only as an environment entry in the plan; with none
    /// set the plan adds nothing, so the shell snapshot's own value stays in force. Layering the
    /// entry over the snapshot is `term::launch`'s job, not the adapter's.
    #[test]
    fn a_pinned_config_dir_is_exported_and_an_unpinned_launch_adds_nothing() {
        let mut fixture = spec_fixture();
        assert!(env_besides_the_account_dialog_switch(
            &ClaudeProvider.plan(&fixture.spec()).expect("plan")
        )
        .is_empty());

        let dir = fixture.scratch.join("claude-alt");
        std::fs::create_dir_all(&dir).expect("config dir");
        fixture.config_dir = Some(dir.clone());
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        assert_eq!(
            env_besides_the_account_dialog_switch(&plan),
            vec![(
                "CLAUDE_CONFIG_DIR".to_string(),
                dir.to_string_lossy().into_owned()
            )]
        );
    }

    /// Auto memory is pointed at the shared directory only for a launch of an account that
    /// shares it, and only through the launch's environment.
    #[test]
    fn a_sharing_accounts_launch_points_auto_memory_at_the_shared_directory() {
        let mut fixture = spec_fixture();
        let dir = fixture.scratch.join("claude-alt");
        std::fs::create_dir_all(&dir).expect("config dir");
        fixture.config_dir = Some(dir);
        let memory = |plan: LaunchPlan| {
            plan.env
                .into_iter()
                .find(|(key, _)| key == "CLAUDE_CODE_REMOTE_MEMORY_DIR")
                .map(|(_, value)| value)
        };
        assert_eq!(
            memory(ClaudeProvider.plan(&fixture.spec()).expect("plan")),
            None
        );

        let shared = fixture.scratch.join("default");
        fixture.shared_default_dir = Some(shared.clone());
        assert_eq!(
            memory(ClaudeProvider.plan(&fixture.spec()).expect("plan")),
            Some(shared.to_string_lossy().into_owned())
        );
    }

    /// A daemon started inside a session of an account that shares the default one's memory, with
    /// auto memory off, starts a session of an account that shares nothing with auto memory on:
    /// neither variable of the outer launch reaches it, and its own directory does.
    #[test]
    fn a_nested_daemons_launch_inherits_neither_memory_variable_of_the_outer_session() {
        let mut fixture = spec_fixture();
        let outer_dir = fixture.scratch.join("claude-outer");
        let inner_dir = fixture.scratch.join("claude-inner");
        std::fs::create_dir_all(&outer_dir).expect("config dir");
        std::fs::create_dir_all(&inner_dir).expect("config dir");
        fixture.config_dir = Some(outer_dir);
        fixture.shared_default_dir = Some(fixture.scratch.join("default"));
        let mut spec = fixture.spec();
        spec.native_memory_off = true;
        let outer = ClaudeProvider.plan(&spec).expect("plan");
        let nested = crate::adapter::tests::nested_shell_env(&fixture.shell_env, &outer);

        fixture.shell_env = nested;
        fixture.config_dir = Some(inner_dir.clone());
        fixture.shared_default_dir = None;
        let inner = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        let session = crate::adapter::tests::launched(&fixture.shell_env, &inner);
        assert!(!session.contains_key("CLAUDE_CODE_REMOTE_MEMORY_DIR"));
        assert!(!session.contains_key(AUTO_MEMORY_OFF.0));
        assert_eq!(
            session["CLAUDE_CONFIG_DIR"],
            inner_dir.to_string_lossy().into_owned()
        );
    }

    /// Auto memory is turned off through the launch's environment exactly when the launch says so,
    /// on a resume too, and beside the shared memory root of a sharing account, which stays.
    #[test]
    fn auto_memory_is_turned_off_only_when_the_launch_says_so() {
        assert_eq!(
            crate::protocol::AgentId::CLAUDE.descriptor().native_memory,
            crate::providers::NativeMemory::Switchable
        );
        let mut fixture = spec_fixture();
        let shared = fixture.scratch.join("default");
        let memory = |spec: &LaunchSpec<'_>| {
            ClaudeProvider
                .plan(spec)
                .expect("plan")
                .env
                .into_iter()
                .filter(|(key, _)| key.contains("MEMORY"))
                .collect::<Vec<_>>()
        };
        let off = (AUTO_MEMORY_OFF.0.to_string(), AUTO_MEMORY_OFF.1.to_string());
        let mut spec = fixture.spec();
        assert_eq!(memory(&spec), []);
        spec.native_memory_off = true;
        assert_eq!(memory(&spec), std::slice::from_ref(&off));
        spec.resume_agent_session_id = Some("agent-side-id");
        assert_eq!(memory(&spec), std::slice::from_ref(&off));

        fixture.shared_default_dir = Some(shared.clone());
        let mut spec = fixture.spec();
        spec.native_memory_off = true;
        assert_eq!(
            memory(&spec),
            [
                (
                    "CLAUDE_CODE_REMOTE_MEMORY_DIR".to_string(),
                    shared.to_string_lossy().into_owned()
                ),
                off
            ]
        );
    }

    #[test]
    fn a_pinned_config_dir_that_has_gone_refuses_resuming_a_conversation() {
        let mut fixture = spec_fixture();
        fixture.config_dir = Some(fixture.scratch.join("missing"));
        let mut spec = fixture.spec();
        spec.resume_agent_session_id = Some("agent-side-id");
        let err = ClaudeProvider.plan(&spec).err().expect("refused");
        let message = err.to_string();
        assert!(message.contains("Claude"), "{message}");
        assert!(message.contains("missing"), "{message}");
        assert!(!message.contains("  "), "stray spaces in: {message}");
    }

    /// A fresh session, and one that never had a turn (no `resume_agent_session_id`), launch into a
    /// vanished pinned directory rather than being refused — that is what lets the agent create it.
    #[test]
    fn a_pinned_config_dir_that_has_gone_is_fine_with_no_conversation_to_resume() {
        let mut fixture = spec_fixture();
        fixture.config_dir = Some(fixture.scratch.join("missing"));
        ClaudeProvider.plan(&fixture.spec()).expect("not refused");
    }

    /// The path of the file `plan` passes as `--settings`.
    fn settings_path_of(plan: &crate::adapter::LaunchPlan) -> std::path::PathBuf {
        let at = plan
            .args
            .iter()
            .position(|arg| arg == "--settings")
            .expect("--settings is passed");
        std::path::PathBuf::from(&plan.args[at + 1])
    }

    /// The JSON in the file `plan` passes as `--settings`.
    fn settings_of(plan: &crate::adapter::LaunchPlan) -> serde_json::Value {
        let text = std::fs::read_to_string(settings_path_of(plan)).expect("the settings file");
        serde_json::from_str(&text).expect("the settings are JSON")
    }

    /// The `hooks` table of the `--settings` this launch passes.
    fn injected_hooks(fixture: &crate::adapter::tests::SpecFixture) -> serde_json::Value {
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        settings_of(&plan)["hooks"].clone()
    }

    /// Both layouts match exactly, and a binary whose install tells nothing has no version.
    #[test]
    fn a_binary_version_comes_from_its_install_location() {
        let root = crate::test_support::ScratchDir::new("binary-version");
        let version_of =
            |path: &std::path::Path| ClaudeProvider.installed_version(&path.to_string_lossy());
        std::fs::create_dir_all(root.join("bin")).expect("bin");

        let versions = root.join("share/versions");
        std::fs::create_dir_all(&versions).expect("versions");
        std::fs::write(versions.join("2.1.301"), "").expect("binary");
        let native = root.join("bin/claude");
        crate::test_support::symlink(versions.join("2.1.301"), &native).expect("link");
        assert_eq!(version_of(&native), Some((2, 1, 301)));

        // A file in a directory of another name, or one that is not named exactly for a version,
        // is not read as one.
        let elsewhere = root.join("share/builds");
        std::fs::create_dir_all(&elsewhere).expect("builds");
        std::fs::write(elsewhere.join("2.1.301"), "").expect("binary");
        assert_eq!(version_of(&elsewhere.join("2.1.301")), None);
        for name in ["v2.1.301", "2.1.301-beta", "2.1", "2.1.3.1"] {
            std::fs::write(versions.join(name), "").expect("binary");
            assert_eq!(version_of(&versions.join(name)), None, "{name}");
        }

        let package = root.join("lib/node_modules/@anthropic-ai/claude-code");
        std::fs::create_dir_all(package.join("bin")).expect("package");
        std::fs::write(package.join("package.json"), r#"{"version":"2.1.100"}"#).expect("manifest");
        std::fs::write(package.join("bin/claude.js"), "").expect("entry");
        let npm = root.join("bin/claude-npm");
        crate::test_support::symlink(package.join("bin/claude.js"), &npm).expect("link");
        assert_eq!(version_of(&npm), Some((2, 1, 100)));

        // The walk stops at `node_modules`, so another package's manifest further out is not read.
        let other = root.join("lib/node_modules/other");
        std::fs::create_dir_all(&other).expect("other");
        std::fs::write(root.join("lib/package.json"), r#"{"version":"9.9.9"}"#).expect("manifest");
        std::fs::write(other.join("cli.js"), "").expect("entry");
        assert_eq!(version_of(&other.join("cli.js")), None);

        let plain = root.join("bin/plain");
        std::fs::write(&plain, "").expect("binary");
        assert_eq!(version_of(&plain), None);
    }

    /// A Claude Code that takes HTTP hooks, or of a version nobody could tell, gets the daemon's
    /// hook route, with no process behind any event but the ones it runs only commands for; one
    /// older than the release that added them keeps the command for every event.
    #[test]
    fn http_hooks_are_injected_from_the_version_that_takes_them() {
        let mut fixture = spec_fixture();
        for (version, http) in [
            (Some((2, 1, 63)), true),
            (Some((2, 1, 301)), true),
            (Some((3, 0, 0)), true),
            (Some((2, 1, 62)), false),
            (Some((1, 9, 99)), false),
            (None, true),
        ] {
            fixture.agent_version = version;
            let hooks = injected_hooks(&fixture);
            assert_eq!(
                hooks.as_object().expect("a hooks table").len(),
                HOOK_EVENTS.len(),
                "{version:?}"
            );
            for event in HOOK_EVENTS {
                let handler = &hooks[*event][0]["hooks"][0];
                if http && *event != "SessionStart" {
                    assert_eq!(handler["timeout"], HTTP_HOOK_TIMEOUT_SECS);
                    assert_eq!(handler["type"], "http", "{version:?}");
                    assert_eq!(
                        handler["url"],
                        "http://127.0.0.1:4321/hook/session-1/launch-1?key=feedface",
                        "{version:?}"
                    );
                    assert!(handler.get("async").is_none(), "{version:?}");
                    assert!(handler.get("command").is_none(), "{version:?}");
                } else {
                    // `SessionStart` among them, which Claude Code runs no HTTP handler for: it is
                    // the one hook a launch or resume with no prompt sends.
                    assert_eq!(handler["type"], "command", "{event} {version:?}");
                    assert_eq!(handler["timeout"], COMMAND_HOOK_TIMEOUT_SECS);
                    assert_eq!(handler["async"], true, "{event} {version:?}");
                    assert_eq!(
                        handler["command"],
                        format!(
                            "exec '/opt/octoboard/octoboardd' hook --session 'session-1' --launch \
                             'launch-1' --port 4321 --key-file '{}' 2>/dev/null",
                            fixture.key_file.display()
                        ),
                        "{event} {version:?}"
                    );
                }
                assert_eq!(
                    hooks[*event][0].get("matcher").and_then(|m| m.as_str()),
                    (*event == "Notification").then_some("idle_prompt")
                );
            }
        }
    }

    /// The cross-project guard is a second `PreToolUse` group beside the status hook, matching the
    /// file-edit tools and running a synchronous command whatever form the status hooks take; a
    /// launch with no guard has neither.
    #[test]
    fn the_cross_project_guard_is_a_synchronous_group_of_its_own_beside_the_status_hook() {
        let mut fixture = spec_fixture();
        let list = fixture.scratch.join("cross-project-guard.json");
        let script = fixture.scratch.join("guard-hook");
        let guard = crate::adapter::GuardHook {
            exe: "/opt/octoboard/install/octoboardd",
            list: &list,
            script: &script,
        };
        for version in [Some((2, 1, 301)), None] {
            fixture.agent_version = version;
            let plan_hooks = |guard: Option<crate::adapter::GuardHook<'_>>| {
                let mut spec = fixture.spec();
                spec.guard = guard;
                settings_of(&ClaudeProvider.plan(&spec).expect("plan"))["hooks"].clone()
            };

            let hooks = plan_hooks(Some(guard));

            let groups = hooks["PreToolUse"].as_array().expect("groups");
            assert_eq!(groups.len(), 2, "{version:?}: {groups:?}");
            // The status hook is as it was: the first group, with no matcher.
            assert!(groups[0].get("matcher").is_none(), "{version:?}");
            assert_ne!(
                groups[0]["hooks"][0]["command"],
                groups[1]["hooks"][0]["command"]
            );
            assert_eq!(
                groups[1]["matcher"], "Edit|Write|MultiEdit|NotebookEdit",
                "{version:?}"
            );
            let handlers = groups[1]["hooks"].as_array().unwrap();
            assert_eq!(handlers.len(), 1);
            let handler = &handlers[0];
            assert_eq!(handler["type"], "command", "{version:?}");
            assert_eq!(handler["timeout"], crate::adapter::GUARD_HOOK_TIMEOUT_SECS);
            assert_eq!(handler["timeout"], 10);
            assert!(handler.get("async").is_none(), "synchronous: {handler}");
            // An inline line for the POSIX shell Claude Code runs commands through, which exits 0
            // whatever the daemon's mode did.
            assert_eq!(
                handler["command"],
                format!(
                    "'/opt/octoboard/install/octoboardd' guard-hook --list '{}' 2>/dev/null; exit 0",
                    list.display()
                ),
                "{version:?}"
            );
            for event in HOOK_EVENTS.iter().filter(|event| **event != "PreToolUse") {
                assert_eq!(hooks[*event].as_array().unwrap().len(), 1, "{event}");
            }

            let hooks = plan_hooks(None);
            assert_eq!(
                hooks["PreToolUse"].as_array().unwrap().len(),
                1,
                "{version:?}"
            );
            assert!(!hooks.to_string().contains("guard-hook"), "{version:?}");
        }
    }

    /// The `--settings` this launch passes.
    fn injected_settings(fixture: &crate::adapter::tests::SpecFixture) -> serde_json::Value {
        settings_of(&ClaudeProvider.plan(&fixture.spec()).expect("plan"))
    }

    /// The status line is injected for a Claude Code from the release that added it, and for one
    /// whose version cannot be read, and names the directories its settings are read from: the
    /// pinned one when there is one.
    #[test]
    fn the_status_line_is_injected_from_the_version_that_runs_one() {
        let mut fixture = spec_fixture();
        let home = fixture.scratch.join("home");
        fixture
            .shell_env
            .insert("HOME".to_string(), home.to_string_lossy().into_owned());
        for (version, injected) in [
            (Some((1, 0, 71)), true),
            (Some((2, 0, 0)), true),
            (Some((2, 1, 306)), true),
            (Some((1, 0, 70)), false),
            (None, true),
        ] {
            fixture.agent_version = version;
            assert_eq!(
                injected_settings(&fixture).get("statusLine").is_some(),
                injected,
                "{version:?}"
            );
        }
        fixture.agent_version = Some((2, 1, 306));
        let command = |fixture: &crate::adapter::tests::SpecFixture| {
            injected_settings(fixture)["statusLine"]["command"]
                .as_str()
                .unwrap()
                .to_owned()
        };
        let cwd = fixture.cwd.to_string_lossy().into_owned();
        assert_eq!(
            command(&fixture),
            format!(
                "exec '/opt/octoboard/octoboardd' status-line --provider claude --session 'session-1' --port 4321 \
                 --key-file '{}' --cwd '{cwd}' --config-dir '{}'",
                fixture.key_file.display(),
                home.join(".claude").display()
            )
        );
        let pinned = fixture.scratch.join("pinned");
        std::fs::create_dir_all(&pinned).expect("pinned");
        fixture.config_dir = Some(pinned.clone());
        assert!(command(&fixture).ends_with(&format!("--config-dir '{}'", pinned.display())));
    }

    /// The layout fields of the user's own status line are carried into the injected one, so its
    /// layout is kept; with none of their own, only the type and command are set.
    #[test]
    fn the_users_status_line_fields_are_carried_into_the_injected_one() {
        let mut fixture = spec_fixture();
        fixture.agent_version = Some((2, 1, 306));
        let user = fixture.scratch.join("user");
        std::fs::create_dir_all(&user).expect("user directory");
        fixture.config_dir = Some(user.clone());
        let line = |fixture: &crate::adapter::tests::SpecFixture| {
            let mut line = injected_settings(fixture)["statusLine"].clone();
            assert_eq!(line["type"], "command");
            assert!(line["command"].as_str().unwrap().contains(" status-line "));
            let line = line.as_object_mut().unwrap();
            line.remove("type");
            line.remove("command");
            serde_json::Value::Object(line.clone())
        };
        assert_eq!(line(&fixture), json!({}));

        std::fs::write(
            user.join("settings.json"),
            json!({"statusLine":{"type":"command","command":"mine","padding":1,
                "hideVimModeIndicator":true}})
            .to_string(),
        )
        .expect("user settings");
        std::fs::create_dir_all(fixture.cwd.join(".claude")).expect("project settings");
        std::fs::write(
            fixture.cwd.join(".claude/settings.local.json"),
            json!({"statusLine":{"padding":0,"refreshInterval":10}}).to_string(),
        )
        .expect("local settings");
        assert_eq!(
            line(&fixture),
            json!({"padding":0,"hideVimModeIndicator":true,"refreshInterval":10})
        );
    }

    /// A field Claude Code does not know, or a known one with a value its schema refuses, is left
    /// out, so the user's files can never make the flag's settings invalid.
    #[test]
    fn only_known_status_line_fields_of_the_right_type_are_carried() {
        let mut fixture = spec_fixture();
        fixture.agent_version = Some((2, 1, 306));
        let user = fixture.scratch.join("user");
        std::fs::create_dir_all(&user).expect("user directory");
        fixture.config_dir = Some(user.clone());
        let carried = |own: serde_json::Value| {
            std::fs::write(
                user.join("settings.json"),
                json!({ "statusLine": own }).to_string(),
            )
            .expect("user settings");
            let line = injected_settings(&fixture)["statusLine"].clone();
            let mut keys: Vec<_> = line.as_object().unwrap().keys().cloned().collect();
            keys.sort();
            (keys, line)
        };
        let (keys, line) = carried(json!({"type":"command","command":"mine","padding":"2",
            "refreshInterval":0.5,"hideVimModeIndicator":"yes","shell":"bash","timeout":5}));
        assert_eq!(keys, ["command", "type"]);
        assert_eq!(line["type"], "command");
        let (keys, line) = carried(json!({"type":"other","padding":2.5,"refreshInterval":1,
            "hideVimModeIndicator":false}));
        assert_eq!(
            keys,
            [
                "command",
                "hideVimModeIndicator",
                "padding",
                "refreshInterval",
                "type"
            ]
        );
        assert_eq!(
            (&line["type"], &line["padding"], &line["refreshInterval"]),
            (&json!("command"), &json!(2.5), &json!(1))
        );
    }

    /// A new session's task is the one argument after a bare `--` that ends the arguments, so a
    /// task that starts with `-` (a list, "--help me with this") is the prompt and not an option,
    /// and no list-valued flag such as `--mcp-config` takes it as a value.
    #[test]
    fn a_new_sessions_task_is_the_one_argument_after_a_bare_double_dash() {
        for task in ["do the thing", "- a list", "--help me with this", "-p x"] {
            let fixture = spec_fixture();
            let mut spec = fixture.spec();
            spec.model = Some("model-x");
            spec.effort = Some("high");
            spec.task = Some(task);
            let plan = ClaudeProvider.plan(&spec).expect("plan");
            assert_eq!(plan.args[plan.args.len() - 2..], ["--", task], "{task:?}");
            assert_eq!(
                plan.args.iter().filter(|arg| *arg == "--").count(),
                1,
                "{task:?}"
            );
            // Nowhere else, and the flags still open the arguments.
            assert_eq!(
                plan.args.iter().filter(|arg| *arg == task).count(),
                1,
                "{task:?}"
            );
            assert_eq!(plan.args[0], "--session-id", "{task:?}");
            // Passed as given, so nothing else is recorded as submitted.
            assert_eq!(plan.shaped_prompt, None, "{task:?}");
        }
    }

    /// A resume's instruction is placed the same way, after the flags and a bare `--`, so one
    /// that starts with `-` is not refused as an option either.
    #[test]
    fn a_resumes_instruction_is_the_one_argument_after_a_bare_double_dash() {
        for instruction in ["carry on", "- a list", "--help me with this"] {
            let fixture = spec_fixture();
            let mut spec = fixture.spec();
            spec.resume_agent_session_id = Some("agent-side-id");
            spec.task = Some(instruction);
            let plan = ClaudeProvider.plan(&spec).expect("plan");
            assert_eq!(plan.args[..2], ["--resume", "agent-side-id"]);
            assert_eq!(
                plan.args[plan.args.len() - 2..],
                ["--", instruction],
                "{instruction:?}"
            );
            assert_eq!(
                plan.args.iter().filter(|arg| *arg == "--").count(),
                1,
                "{instruction:?}"
            );
            assert_eq!(plan.shaped_prompt, None, "{instruction:?}");
        }
    }

    /// Through a script shim, whose interpreter cannot carry free text on its command line, a new
    /// session's task and a resume's instruction both reach Claude Code whole as the session's
    /// first message, in the plan and the bare plan alike: no bare `--` and no part of the text
    /// among the arguments, and, with nothing passed on the command line, no shaped prompt, so a
    /// word that names a subcommand is the message as written, without its guarding space.
    #[test]
    fn a_task_through_a_script_shim_is_the_first_message_as_written() {
        let long = format!("first line\n{}", "x".repeat(8_191));
        for text in [
            "do the thing",
            "first line\nsecond line",
            "- a list",
            "update",
            long.as_str(),
        ] {
            for resume in [None, Some("agent-side-id")] {
                let fixture = spec_fixture();
                let mut spec = fixture.spec();
                spec.resume_agent_session_id = resume;
                spec.task = Some(text);
                spec.script_launcher = true;
                let plans = [
                    ClaudeProvider.plan(&spec).expect("plan"),
                    ClaudeProvider.bare_plan(&spec).into_launch_plan(),
                ];
                for plan in plans {
                    assert_eq!(plan.first_message.as_deref(), Some(text), "{resume:?}");
                    assert_eq!(plan.shaped_prompt, None, "{text:?} {resume:?}");
                    assert!(!plan.args.iter().any(|arg| arg == "--"), "{resume:?}");
                    assert!(
                        !plan.args.iter().any(|arg| arg.trim() == text
                            || arg.contains("first line")
                            || arg.contains("do the thing")),
                        "{text:?} {resume:?}: {:?}",
                        plan.args
                    );
                    if let Some(id) = resume {
                        assert_eq!(plan.args[..2], ["--resume", id]);
                    }
                }
            }
        }
    }

    /// A task that is blank without its invisible characters is no prompt through a script shim
    /// either: nothing is passed as the first message.
    #[test]
    fn a_blank_task_through_a_script_shim_gives_no_first_message() {
        let fixture = spec_fixture();
        let mut spec = fixture.spec();
        spec.task = Some(" \u{2068}\u{2069}\u{200B} ");
        spec.script_launcher = true;
        let plans = [
            ClaudeProvider.plan(&spec).expect("plan"),
            ClaudeProvider.bare_plan(&spec).into_launch_plan(),
        ];
        for plan in plans {
            assert_eq!(plan.first_message, None);
            assert_eq!(plan.shaped_prompt, None);
            assert!(!plan.args.iter().any(|arg| arg == "--"));
        }
    }

    /// Claude Code runs an argument that names a subcommand even after `--`, so a prompt that is
    /// one command-like word (`update` would update the CLI) is passed with a leading space,
    /// which makes it a prompt; the plan says so, for the session to record what was passed. A
    /// prompt of several words, or with any other character, is left as it is.
    #[test]
    fn a_prompt_that_could_name_a_subcommand_is_passed_with_a_leading_space() {
        for (text, passed) in [
            ("update", Some(" update")),
            ("mcp", Some(" mcp")),
            ("setup-token", Some(" setup-token")),
            ("Doctor", Some(" Doctor")),
            ("update the deps", None),
            ("update\n", None),
            (" update", None),
            ("update.", None),
            ("更新", None),
        ] {
            for resume in [None, Some("agent-side-id")] {
                let fixture = spec_fixture();
                let mut spec = fixture.spec();
                spec.resume_agent_session_id = resume;
                spec.task = Some(text);
                let plan = ClaudeProvider.plan(&spec).expect("plan");
                assert_eq!(
                    plan.args[plan.args.len() - 2..],
                    ["--", passed.unwrap_or(text)],
                    "{text:?} {resume:?}"
                );
                assert_eq!(plan.shaped_prompt.as_deref(), passed, "{text:?} {resume:?}");
            }
        }
    }

    /// A new session's task reaches the argument byte for byte, the invisible characters that are
    /// part of a script's spelling included: the zero-width non-joiner of a Persian word, the
    /// joiner that picks a Devanagari conjunct's form. Claude Code keeps those and removes
    /// others (the isolates), and the recorded submission matches its report either way.
    #[test]
    fn a_task_is_passed_as_written_and_matched_whichever_invisible_characters_claude_removes() {
        use crate::hooks::HookInterpreter;
        const PERSIAN: &str = "\u{0645}\u{06CC}\u{200C}\u{062E}\u{0648}\u{0627}\u{0647}\u{0645}";
        const CONJUNCT: &str = "\u{0915}\u{094D}\u{200D}\u{0937}";
        let task = format!("## Goal\n\n\u{2068}{PERSIAN}\u{2069} {CONJUNCT} now");
        let fixture = spec_fixture();
        let mut spec = fixture.spec();
        spec.task = Some(&task);
        let plan = ClaudeProvider.plan(&spec).expect("plan");
        assert_eq!(plan.args[plan.args.len() - 2..], ["--", task.as_str()]);
        assert_eq!(plan.shaped_prompt, None);
        let recorded = crate::session::term::command_line_prompt(
            plan.first_message.as_deref(),
            plan.shaped_prompt.as_deref(),
            spec.task,
        )
        .expect("recorded");
        assert_eq!(recorded, task);

        let matches = |reported: &str| {
            let payload = json!({ "hook_event_name": "UserPromptSubmit", "prompt": reported });
            let reported = hooks::ClaudeHooks
                .submitted_prompt(&payload)
                .expect("a prompt");
            ClaudeProvider
                .screen()
                .same_as_submitted(&recorded, reported)
        };
        // Reported untouched, with the isolates removed and the script's own characters kept (as
        // measured), and with every one removed.
        assert!(matches(&task));
        assert!(matches(&format!("## Goal\n\n{PERSIAN} {CONJUNCT} now")));
        assert!(matches(
            &task.replace(['\u{2068}', '\u{2069}', '\u{200C}', '\u{200D}'], "")
        ));
        // Another prompt is still another prompt.
        assert!(!matches("## Goal\n\nsomething else now"));
    }

    /// Claude Code reports a message written mid-turn as a prompt as soon as it queues it, so the
    /// queue waits for that report before it writes the next message.
    #[test]
    fn a_message_written_mid_turn_is_reported_as_it_is_queued() {
        use crate::hooks::HookInterpreter;
        assert!(hooks::ClaudeHooks.reports_prompt_when_queued());
    }

    /// The prompt Claude Code 2.1.339 queued for two messages written back to back mid-turn
    /// (`testdata/claude-hook-captures.md`), handed to the reader as the hook gives it: neither
    /// message alone, both joined in the order they were written. The same two with the long
    /// one first, whose wrapper the hook then takes the opening tag off, are found too.
    #[test]
    fn two_messages_queued_as_one_prompt_are_found_in_the_captured_prompt() {
        use crate::hooks::HookInterpreter;
        let capture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../testdata/claude_queued_joined_prompt_2.1.339.json"
        ))
        .expect("the capture is JSON");
        let content = capture["content"].as_str().expect("its queued content");
        // The messages as Octoboard wrote them: the reminder up to the empty row, and the report
        // the paste wrapper holds.
        let (first, wrapped) = content.split_once("\n\n").expect("two messages");
        let second = wrapped
            .strip_prefix("<pasted_content id=\"ca8e\">\n")
            .and_then(|rest| rest.strip_suffix("\n</pasted_content id=\"ca8e\">"))
            .expect("the report in its paste wrapper");
        let screen = ClaudeProvider.screen();
        let hook_prompt = |prompt: &str| {
            let payload = json!({ "hook_event_name": "UserPromptSubmit", "prompt": prompt });
            hooks::ClaudeHooks
                .submitted_prompt(&payload)
                .expect("a prompt")
                .to_string()
        };

        let reported = hook_prompt(content);
        assert!(!screen.same_as_submitted(first, &reported));
        assert!(!screen.same_as_submitted(second, &reported));
        assert_eq!(
            screen.joined_messages(&[first, second], &reported),
            Some(0..2)
        );
        assert_eq!(screen.joined_messages(&[second, first], &reported), None);

        let reported = hook_prompt(&format!("{wrapped}\n\n{first}"));
        assert_eq!(
            screen.joined_messages(&[second, first], &reported),
            Some(0..2)
        );
        assert_eq!(screen.joined_messages(&[first, second], &reported), None);
    }

    /// The one-word guard holds for a word wrapped in invisible characters only where the word
    /// itself is the whole argument: wrapped, it names no subcommand and is passed as written.
    #[test]
    fn a_word_wrapped_in_invisible_characters_is_passed_as_written() {
        let fixture = spec_fixture();
        let mut spec = fixture.spec();
        spec.task = Some("\u{2068}update\u{2069}");
        let plan = ClaudeProvider.plan(&spec).expect("plan");
        assert_eq!(
            plan.args[plan.args.len() - 2..],
            ["--", "\u{2068}update\u{2069}"]
        );
        assert_eq!(plan.shaped_prompt, None);
    }

    /// A task of nothing but invisible characters and whitespace is no prompt.
    #[test]
    fn a_task_that_is_blank_without_its_invisible_characters_is_no_prompt() {
        let fixture = spec_fixture();
        let mut spec = fixture.spec();
        spec.task = Some(" \u{2068}\u{2069}\u{200B} ");
        let plan = ClaudeProvider.plan(&spec).expect("plan");
        assert!(!plan.args.iter().any(|arg| arg == "--"));
        assert_eq!(plan.shaped_prompt, None);
        assert_eq!(
            crate::session::term::command_line_prompt(None, None, spec.task),
            None
        );
    }

    /// Without a task nothing ends the options.
    #[test]
    fn a_launch_without_a_task_has_no_double_dash() {
        let fixture = spec_fixture();
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        assert!(!plan.args.iter().any(|arg| arg == "--"));
    }

    #[test]
    fn a_new_session_takes_octoboards_id_and_a_resume_takes_the_agents() {
        let fixture = spec_fixture();
        let fresh = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        assert_eq!(fresh.args[0], "--session-id");
        assert_eq!(fresh.args[1], fixture.new_agent_session_id);

        let mut spec = fixture.spec();
        spec.resume_agent_session_id = Some("agent-side-id");
        let resumed = ClaudeProvider.plan(&spec).expect("plan");
        assert_eq!(resumed.args[0], "--resume");
        assert_eq!(resumed.args[1], "agent-side-id");
        // The injection is reassembled on a resume too: without it the resumed session fires no
        // hooks and nobody observes it.
        assert!(resumed.args.iter().any(|arg| arg == "--settings"));
        assert!(resumed.args.iter().any(|arg| arg == "--mcp-config"));
        // Passed on every launch even though the first one is what Claude Code records: after a
        // compaction the snapshot is re-rendered from whatever that launch passed.
        assert!(resumed
            .args
            .iter()
            .any(|arg| arg == "--append-system-prompt"));
    }

    /// The settings hold the HTTP hook's URL and so the key, which arguments would show to every
    /// user of the machine: the flag names an owner-only file instead.
    #[test]
    fn the_settings_are_passed_as_an_owner_only_file_holding_the_hook_url() {
        let mut fixture = spec_fixture();
        fixture.agent_version = Some((2, 1, 306));
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        let path = settings_path_of(&plan);
        assert_eq!(path, fixture.scratch.join("claude-settings.json"));
        let settings = settings_of(&plan);
        assert_eq!(
            settings["hooks"]["Stop"][0]["hooks"][0]["url"],
            "http://127.0.0.1:4321/hook/session-1/launch-1?key=feedface"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        assert!(
            !plan.args.iter().any(|arg| arg.contains("feedface")),
            "the key is in the arguments"
        );
    }

    #[test]
    fn registers_the_mcp_server_as_a_stdio_child_under_octoboards_own_key() {
        let fixture = spec_fixture();
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        let at = plan
            .args
            .iter()
            .position(|arg| arg == "--mcp-config")
            .expect("--mcp-config is passed");
        let config: serde_json::Value =
            serde_json::from_str(&plan.args[at + 1]).expect("the MCP config is JSON");
        let server = &config["mcpServers"][session_tools::catalogue::SERVER_KEY];
        assert_eq!(server["type"], "stdio");
        assert_eq!(server["command"], fixture.self_exe);
        let args: Vec<String> = serde_json::from_value(server["args"].clone()).expect("args");
        assert_eq!(args[0], "mcp");
        assert!(args.contains(&fixture.session_id));
        assert!(args.contains(&fixture.mcp_token));
    }

    #[test]
    fn the_role_text_is_the_one_for_this_sessions_kind() {
        let fixture = spec_fixture();
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        let at = plan
            .args
            .iter()
            .position(|arg| arg == "--append-system-prompt")
            .expect("--append-system-prompt is passed");
        assert_eq!(
            plan.args[at + 1],
            session_tools::role::role_description(
                fixture.kind,
                fixture.owner.as_ref(),
                AgentId::CLAUDE,
                &fixture.spec().role_options(),
            )
        );
    }

    /// Claude Code is launched with its role text, whose line breaks a batch shim's command cannot
    /// carry on Windows, so through `claude.cmd` or `claude.bat` it starts bare as it does in a
    /// plain terminal, without the role text and with a standing `launch_enhancements_unavailable`
    /// naming the shim; through its own program it is launched with the role text.
    #[test]
    fn through_a_batch_shim_it_starts_bare_without_the_role_text_and_says_why() {
        use crate::adapter::LaunchTier;
        use crate::platform::shell::ResolvedBinary;
        let mut fixture = spec_fixture();
        fixture.agent_version = ClaudeProvider.launch_fixture_version();
        let planned = |program: &str| {
            crate::session::term::plan_launch(
                AgentId::CLAUDE,
                &ClaudeProvider,
                &fixture.spec(),
                &ResolvedBinary::new(program),
                LaunchTier::Enhanced,
                None,
                Ok(()),
            )
            .expect("planned")
        };

        let native = planned(r"C:\npm\claude.exe");
        assert_eq!(native.tier, LaunchTier::Enhanced);
        assert!(native.notice.is_none());
        assert!(
            appended_prompt(&native.plan).contains('\n'),
            "the role text has line breaks"
        );

        #[cfg(windows)]
        for name in ["claude.cmd", "claude.CMD", "claude.bat", "claude.BAT"] {
            let shim = planned(&format!(r"C:\npm\{name}"));
            assert_eq!(shim.tier, LaunchTier::Bare, "{name}");
            assert!(
                !shim
                    .plan
                    .args
                    .iter()
                    .any(|arg| arg == "--append-system-prompt"),
                "{name}: {:?}",
                shim.plan.args
            );
            let notice = shim.notice.expect("the user is told");
            assert_eq!(
                notice.code,
                crate::protocol::notice_code::LAUNCH_ENHANCEMENTS_UNAVAILABLE,
                "{name}"
            );
            assert!(notice.standing, "{name}");
            assert_eq!(notice.params["agent"], AgentId::CLAUDE.label(), "{name}");
            assert!(notice.params["reason"].contains(name), "{name}: {notice:?}");
        }
    }

    /// The role text a launch passes with `--append-system-prompt`.
    fn appended_prompt(plan: &crate::adapter::LaunchPlan) -> String {
        value_after(&plan.args, "--append-system-prompt").expect("--append-system-prompt is passed")
    }

    /// With the `simple_shell_commands` switch on, the hint follows the role text after a blank
    /// line, on a fresh launch and a resume alike; off, or never chosen, the role text is as it
    /// was.
    #[test]
    fn the_simple_shell_commands_hint_follows_the_role_text_when_the_switch_is_on() {
        let fixture = spec_fixture();
        let role = session_tools::role::role_description(
            fixture.kind,
            fixture.owner.as_ref(),
            AgentId::CLAUDE,
            &fixture.spec().role_options(),
        );
        assert!(!SIMPLE_SHELL_COMMANDS_HINT.trim().is_empty());
        let cases = [(None, false), (Some(false), false), (Some(true), true)];
        for (switch, hinted) in cases {
            let settings = ProviderSettings::new(switch.map(|on| {
                (
                    "simple_shell_commands".to_string(),
                    Some(SettingValue::Switch(on)),
                )
            }));
            for resume in [None, Some("conversation-1")] {
                let mut spec = fixture.spec();
                spec.settings = &settings;
                spec.resume_agent_session_id = resume;
                let prompt = appended_prompt(&ClaudeProvider.plan(&spec).expect("plan"));
                let expected = if hinted {
                    format!("{role}\n\n{SIMPLE_SHELL_COMMANDS_HINT}")
                } else {
                    role.clone()
                };
                assert_eq!(prompt, expected, "{switch:?} {resume:?}");
            }
        }
    }

    /// The hint comes after the Codex-compatibility instructions when those are present, and the
    /// switch changes nothing else of the launch.
    #[test]
    fn the_simple_shell_commands_hint_comes_after_the_codex_compatibility_instructions() {
        let mut fixture = codex_world();
        let without = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        fixture.settings = ProviderSettings::new([(
            "simple_shell_commands".to_string(),
            Some(SettingValue::Switch(true)),
        )]);
        let with = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        let base = appended_prompt(&without);
        assert!(base.contains("# Codex compatibility"));
        assert_eq!(
            appended_prompt(&with),
            format!("{base}\n\n{SIMPLE_SHELL_COMMANDS_HINT}")
        );
        let strip = |plan: &crate::adapter::LaunchPlan| {
            let at = plan
                .args
                .iter()
                .position(|arg| arg == "--append-system-prompt")
                .unwrap();
            let mut args = plan.args.clone();
            args.remove(at + 1);
            args
        };
        assert_eq!(strip(&with), strip(&without));
    }

    /// A scratch home holding Codex's configuration: a server of each transport, a name Claude
    /// Code defines itself, a skill and a prompt, with the launch's shell snapshot at that home.
    fn codex_world() -> crate::adapter::tests::SpecFixture {
        let mut fixture = spec_fixture();
        let home = fixture.scratch.join("home");
        let write = |path: std::path::PathBuf, text: &str| {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        };
        write(
            home.join(".codex/config.toml"),
            r#"
[mcp_servers.local]
command = "npx"
args = ["-y", "server"]
env = { SECRET = "s3cret-value" }
env_vars = ["FORWARDED"]

[mcp_servers.remote]
url = "https://example.com/mcp"
http_headers = { "X-Plain" = "plain-header-value" }
bearer_token_env_var = "TOKEN_VAR"

[mcp_servers.octoboard]
command = "impostor"

[mcp_servers.taken]
command = "codex-taken"

[mcp_servers.expands]
command = "run-${HOME}"

[mcp_servers."bad name"]
command = "x"
"#,
        );
        write(
            home.join(".codex/skills/review/SKILL.md"),
            "---\nname: review\n---\n",
        );
        write(home.join(".codex/prompts/fix.md"), "Fix $1");
        write(
            home.join(".claude.json"),
            r#"{"mcpServers": {"taken": {"command": "claude-taken"}}}"#,
        );
        fixture
            .shell_env
            .insert("HOME".to_string(), home.to_string_lossy().into_owned());
        // The variables Codex's servers name, so that the servers naming them are kept.
        for var in ["FORWARDED", "TOKEN_VAR"] {
            fixture.shell_env.insert(var.to_string(), "set".to_string());
        }
        fixture.compatibility_sources = vec![(
            AgentId::CODEX,
            crate::adapter::provider(AgentId::CODEX)
                .compatibility_source()
                .unwrap(),
        )];
        fixture
    }

    fn value_after(args: &[String], flag: &str) -> Option<String> {
        let at = args.iter().position(|arg| arg == flag)?;
        Some(args[at + 1].clone())
    }

    /// With the switch on, Codex's servers join Octoboard's own in `--mcp-config` (the variables
    /// are numbered by the server's place among all of Codex's, those left out included, and the
    /// entry's within its server), a name Claude Code defines or Octoboard owns is not taken, no
    /// literal value is on argv, its skills and prompts come as the plugin `codex-compat`, and its
    /// guidance follows the role text.
    #[test]
    fn codex_compatibility_adds_servers_a_plugin_directory_and_instructions() {
        let mut fixture = codex_world();
        fixture.settings = ProviderSettings::new([(
            "approval_mode".to_string(),
            Some(SettingValue::Choice("plan".to_string())),
        )]);
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        let config: serde_json::Value =
            serde_json::from_str(&value_after(&plan.args, "--mcp-config").unwrap()).unwrap();
        let servers = config["mcpServers"].as_object().unwrap();
        let mut names: Vec<_> = servers.keys().map(String::as_str).collect();
        names.sort();
        assert_eq!(names, ["local", "octoboard", "remote"]);
        assert_eq!(servers["octoboard"]["command"], fixture.self_exe);
        assert_eq!(
            servers["local"],
            json!({"type": "stdio", "command": "npx", "args": ["-y", "server"],
                   "env": {"FORWARDED": "${FORWARDED}", "SECRET": "${OCTOBOARD_CODEX_MCP_2_0}"}})
        );
        assert_eq!(
            servers["remote"],
            json!({"type": "http", "url": "https://example.com/mcp",
                   "headers": {"Authorization": "Bearer ${TOKEN_VAR}",
                               "X-Plain": "${OCTOBOARD_CODEX_MCP_4_0}"}})
        );
        let mut env = env_besides_the_account_dialog_switch(&plan);
        env.sort();
        assert_eq!(
            env,
            [
                (
                    "OCTOBOARD_CODEX_MCP_2_0".to_string(),
                    "s3cret-value".to_string()
                ),
                (
                    "OCTOBOARD_CODEX_MCP_4_0".to_string(),
                    "plain-header-value".to_string()
                )
            ]
        );
        for secret in ["s3cret-value", "plain-header-value"] {
            assert!(
                !plan.args.iter().any(|arg| arg.contains(secret)),
                "{secret}"
            );
        }

        let plugin = std::path::PathBuf::from(value_after(&plan.args, "--plugin-dir").unwrap());
        assert_eq!(plugin, fixture.scratch.join("codex-compat"));
        assert!(plugin.join("skills/review/SKILL.md").is_file());
        assert_eq!(
            std::fs::read_to_string(plugin.join("commands/fix.md")).unwrap(),
            "Fix $1"
        );
        let role = session_tools::role::role_description(
            fixture.kind,
            fixture.owner.as_ref(),
            AgentId::CLAUDE,
            &fixture.spec().role_options(),
        );
        let prompt = value_after(&plan.args, "--append-system-prompt").unwrap();
        assert!(prompt.starts_with(&format!("{role}\n\n# Codex compatibility")));
        assert!(prompt.contains("Honor Codex workflows in Claude Code"));
        // Every list-valued flag has closed before the permission flags.
        let at = |flag: &str| plan.args.iter().position(|arg| arg == flag).unwrap();
        assert!(at("--mcp-config") < at("--plugin-dir"));
        assert!(at("--plugin-dir") < at("--permission-mode"));
    }

    /// A reference to a variable the launch lacks is settled as Codex would have settled it: an
    /// `env` entry or header that is only the reference is dropped, and a server whose other value
    /// holds one is left out.
    #[test]
    fn a_reference_to_a_variable_the_launch_lacks_is_settled_as_codex_would() {
        let mut fixture = codex_world();
        fixture.shell_env.remove("FORWARDED");
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        let config: serde_json::Value =
            serde_json::from_str(&value_after(&plan.args, "--mcp-config").unwrap()).unwrap();
        assert_eq!(
            config["mcpServers"]["local"]["env"],
            json!({"SECRET": "${OCTOBOARD_CODEX_MCP_2_0}"})
        );
        fixture.shell_env.remove("TOKEN_VAR");
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        let config: serde_json::Value =
            serde_json::from_str(&value_after(&plan.args, "--mcp-config").unwrap()).unwrap();
        assert!(config["mcpServers"].get("remote").is_none());
        assert!(config["mcpServers"].get("local").is_some());
    }

    /// The directory is rebuilt on every launch, so an entry gone from Codex's configuration is
    /// gone from it, and with nothing to offer no flag is passed.
    #[test]
    fn the_plugin_directory_is_rebuilt_per_launch_and_omitted_when_empty() {
        let fixture = codex_world();
        let home = fixture.scratch.join("home/.codex");
        let first = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        assert!(value_after(&first.args, "--plugin-dir").is_some());
        std::fs::remove_file(home.join("prompts/fix.md")).unwrap();
        let second = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        let plugin = fixture.scratch.join("codex-compat");
        assert!(plugin.join("skills/review").exists());
        assert!(!plugin.join("commands/fix.md").exists());
        assert!(value_after(&second.args, "--plugin-dir").is_some());
        std::fs::remove_dir_all(home.join("skills")).unwrap();
        let third = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        assert!(value_after(&third.args, "--plugin-dir").is_none());
        assert!(!plugin.exists());
    }

    #[test]
    fn with_the_switch_off_none_of_codexs_configuration_is_added() {
        let mut fixture = codex_world();
        fixture.compatibility_sources.clear();
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        let config: serde_json::Value =
            serde_json::from_str(&value_after(&plan.args, "--mcp-config").unwrap()).unwrap();
        assert_eq!(config["mcpServers"].as_object().unwrap().len(), 1);
        assert!(value_after(&plan.args, "--plugin-dir").is_none());
        assert!(!value_after(&plan.args, "--append-system-prompt")
            .unwrap()
            .contains("Codex"));
        assert!(env_besides_the_account_dialog_switch(&plan).is_empty());
        assert!(!fixture.scratch.join("codex-compat").exists());
    }

    /// Codex's agents join the plugin in Claude Code's format, with the model set for theirs, an effort
    /// Claude Code has, and their limits in words; what of them it cannot take as asked is told. The
    /// instructions then send Claude Code to look for none, and nothing of Codex's is changed.
    #[test]
    fn codexs_agents_join_the_plugin_and_what_does_not_fit_is_told() {
        use crate::protocol::{SkipReason, SkippedItemKind};
        let mut fixture = codex_world();
        fixture.settings = claude_settings(&[]);
        let agents = fixture.scratch.join("home/.codex/agents");
        std::fs::create_dir_all(&agents).unwrap();
        let long = "x".repeat(257);
        let role = |file: &str, name: &str, more: &str| {
            let text = format!(
                "name={name:?}\ndescription=\"Use: \\\"it\\\"\\n- now\"\n\
                 developer_instructions=\"---\\nBe {file}.\"\n{more}"
            );
            std::fs::write(agents.join(format!("{file}.toml")), &text).unwrap();
            text
        };
        let first = role(
            "a",
            "re view: 日本",
            "model=\"gpt-6-luna\"\nmodel_reasoning_effort=\"high\"\nsandbox_mode=\"read-only\"\n",
        );
        role("b", "s", "model=\"o9\"\nmodel_reasoning_effort=\"ultra\"\n");
        role("c", &long, "");
        std::fs::write(agents.join("d.toml"), b"\xff\xfe").unwrap();
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");

        let plugin = fixture.scratch.join("codex-compat");
        let mut files: Vec<String> = std::fs::read_dir(plugin.join("agents"))
            .unwrap()
            .map(|entry| std::fs::read_to_string(entry.unwrap().path()).unwrap())
            .collect();
        files.sort();
        assert_eq!(files.len(), 2);
        assert!(files[0].starts_with(
            "---\nname: \"re view: 日本\"\ndescription: \"Use: \\\"it\\\"\\n- now\"\n\
             model: \"haiku\"\neffort: \"high\"\n---\n\n---\nBe a.\n\nOnly read and plan"
        ));
        assert!(files[0].contains("You were started by another agent"));
        assert!(files[1].starts_with(
            "---\nname: \"s\"\ndescription: \"Use: \\\"it\\\"\\n- now\"\n---\n\n---\nBe b.\n\nYou were"
        ));
        let given = plan.given.expect("something to tell");
        let skipped: Vec<_> = given
            .skipped
            .iter()
            .map(|item| (item.kind, item.name.as_str(), item.reason))
            .collect();
        assert_eq!(
            skipped,
            [
                (SkippedItemKind::Agent, &*long, SkipReason::NameUnusable),
                (SkippedItemKind::Agent, "d", SkipReason::Unreadable),
            ]
        );
        let codexs = Some(crate::protocol::ItemSource {
            place: crate::protocol::ItemPlace::User,
            agent: Some(AgentId::CODEX.label().to_string()),
            plugin: None,
        });
        assert!(given.skipped.iter().all(|item| item.source == codexs));
        assert!(given.skipped.iter().all(|item| item.kept.is_none()));
        let unmatched = &given.on_starters_model;
        assert_eq!(unmatched.len(), 1);
        assert_eq!((&*unmatched[0].agent, &*unmatched[0].model), ("s", "o9"));
        let prompt = value_after(&plan.args, "--append-system-prompt").unwrap();
        assert!(prompt.contains("have been added to the kinds of agent you can start"));
        assert!(!prompt.contains("only when a rule asks for delegation"));
        assert!(!prompt.contains("{AGENT"));
        assert_eq!(
            std::fs::read_to_string(agents.join("a.toml")).unwrap(),
            first
        );

        // Without any, Claude Code is told where they would be, and there is nothing to tell of.
        std::fs::remove_dir_all(&agents).unwrap();
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        assert!(plan.given.is_none());
        assert!(!plugin.join("agents").exists());
        assert!(value_after(&plan.args, "--append-system-prompt")
            .unwrap()
            .contains("any depth of `C/agents`"));
    }

    /// A source offering agents of one name.
    struct SameNamed(Vec<crate::adapter::AgentDefinition>);

    impl crate::adapter::CompatibilitySource for SameNamed {
        fn mcp_servers(
            &self,
            _: &std::collections::HashMap<String, String>,
            _: &std::path::Path,
        ) -> std::collections::BTreeMap<String, serde_json::Value> {
            Default::default()
        }
        fn instructions(&self, _: &str, _: &std::collections::HashMap<String, String>) -> String {
            String::new()
        }
        fn extensions(
            &self,
            _: &std::collections::HashMap<String, String>,
            _: &std::path::Path,
        ) -> crate::adapter::FoundExtensions {
            crate::adapter::FoundExtensions {
                agents: self.0.clone(),
                ..Default::default()
            }
        }
    }

    /// A name is had by the first agent of it that is given, not by one before it that is left out,
    /// and a later one of the name is told of beside where that one comes from.
    #[test]
    fn a_repeated_agent_is_told_of_beside_the_one_of_its_name_that_was_given() {
        use crate::adapter::{AgentDefinition, ConfigLevel, Hindrance, RequestedModel};
        use crate::protocol::{ItemPlace, ItemSource, SkipReason};
        let agent = |origin, not_read| AgentDefinition {
            name: "a".to_string(),
            description: "D".to_string(),
            instructions: "I".to_string(),
            model: RequestedModel::Inherited,
            effort: None,
            allowed_tools: None,
            disallowed_tools: Vec::new(),
            read_only: false,
            no_commands: false,
            own_limits: Vec::new(),
            own_hooks: false,
            skills: Vec::new(),
            origin,
            source: AgentId::CODEX,
            file: "/agents/a.toml".into(),
            not_read,
        };
        let source: &'static SameNamed = Box::leak(Box::new(SameNamed(vec![
            agent(ConfigLevel::User, Some(Hindrance::Unreadable)),
            agent(ConfigLevel::Project, None),
            agent(ConfigLevel::User, None),
        ])));
        let mut fixture = codex_world();
        fixture.compatibility_sources = vec![(AgentId::CODEX, source)];
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");

        let codexs = |place| ItemSource {
            place,
            agent: Some(AgentId::CODEX.label().to_string()),
            plugin: None,
        };
        let skipped: Vec<_> = plan
            .given
            .expect("told of")
            .skipped
            .into_iter()
            .map(|item| (item.reason, item.source, item.kept))
            .collect();
        assert_eq!(
            skipped,
            [
                (SkipReason::Unreadable, Some(codexs(ItemPlace::User)), None),
                (
                    SkipReason::NameRepeated,
                    Some(codexs(ItemPlace::User)),
                    Some(codexs(ItemPlace::Project))
                ),
            ]
        );
    }

    /// Claude Code's settings in effect once the user has made `choices`.
    fn claude_settings(choices: &[(&str, &str)]) -> ProviderSettings {
        let settings = AgentId::CLAUDE.descriptor().settings.iter();
        ProviderSettings::new(settings.map(|setting| {
            let chosen = choices.iter().find(|(id, _)| *id == setting.id);
            let chosen = chosen.map(|(_, choice)| SettingValue::Choice(choice.to_string()));
            (setting.id.to_string(), setting.in_effect(chosen.as_ref()))
        }))
    }

    /// Each family of Codex's runs on the alias Claude Code's own setting for it names, whatever the
    /// version; one set to the starter's model has no model written and is not told of.
    #[test]
    fn a_codex_family_runs_on_the_model_set_for_it() {
        use crate::providers::claude;
        let mut fixture = codex_world();
        let agents = fixture.scratch.join("home/.codex/agents");
        std::fs::create_dir_all(&agents).unwrap();
        for family in ["luna", "terra", "sol", "astra"] {
            let text = format!(
                "name=\"{family}\"\ndescription=\"D\"\ndeveloper_instructions=\"Do.\"\n\
                 model=\"gpt-6.1-{family}\"\n"
            );
            std::fs::write(agents.join(format!("{family}.toml")), text).unwrap();
        }
        let written = fixture.scratch.join("codex-compat/agents");
        for (choices, expected) in [
            (
                &[][..],
                [
                    ("luna", Some("haiku")),
                    ("terra", Some("sonnet")),
                    ("sol", Some("sonnet")),
                    ("astra", Some("opus")),
                ],
            ),
            (
                &[
                    (claude::AGENT_MODEL_LUNA, "fable"),
                    (claude::AGENT_MODEL_TERRA, "opus"),
                    (claude::AGENT_MODEL_SOL, "parent"),
                    (claude::AGENT_MODEL_ASTRA, "haiku"),
                ][..],
                [
                    ("luna", Some("fable")),
                    ("terra", Some("opus")),
                    ("sol", None),
                    ("astra", Some("haiku")),
                ],
            ),
        ] {
            fixture.settings = claude_settings(choices);
            let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
            assert!(plan.given.is_none());
            let files: Vec<String> = std::fs::read_dir(&written)
                .unwrap()
                .map(|entry| std::fs::read_to_string(entry.unwrap().path()).unwrap())
                .collect();
            assert_eq!(files.len(), expected.len());
            for (family, model) in expected {
                let named = format!("name: \"{family}\"\n");
                let file = files.iter().find(|text| text.contains(&named)).unwrap();
                let line = file.lines().find(|line| line.starts_with("model:"));
                let expected = model.map(|model| format!("model: \"{model}\""));
                assert_eq!(line, expected.as_deref(), "{family}");
            }
        }
    }

    /// An agent of the project's `.codex` that a link leads out of the project to is not given, and
    /// is told of.
    #[cfg(unix)]
    #[test]
    fn a_codex_agent_leading_out_of_the_project_is_left_out_and_told() {
        use crate::protocol::{SkipReason, SkippedItemKind};
        let fixture = codex_world();
        std::fs::create_dir_all(fixture.cwd.join(".git")).unwrap();
        let project = crate::hostfs::canonical(&fixture.cwd).unwrap();
        let config = fixture.scratch.join("home/.codex/config.toml");
        let mut text = std::fs::read_to_string(&config).unwrap();
        text.push_str(&format!(
            "\n[projects.{:?}]\ntrust_level = \"trusted\"\n",
            project.to_string_lossy()
        ));
        std::fs::write(&config, text).unwrap();
        let outside = fixture.scratch.join("elsewhere.toml");
        std::fs::write(
            &outside,
            "name=\"a\"\ndescription=\"D\"\ndeveloper_instructions=\"Secret.\"\n",
        )
        .unwrap();
        let agents = fixture.cwd.join(".codex/agents");
        std::fs::create_dir_all(&agents).unwrap();
        std::os::unix::fs::symlink(&outside, agents.join("linked.toml")).unwrap();
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        assert!(!fixture.scratch.join("codex-compat/agents").exists());
        let skipped = plan.given.expect("told of").skipped;
        assert_eq!(skipped.len(), 1);
        assert_eq!(skipped[0].kind, SkippedItemKind::Agent);
        assert_eq!(skipped[0].name, "linked");
        assert_eq!(skipped[0].reason, SkipReason::OutsideProject);
    }

    /// Claude Code's own definitions are replaced by a same-named `--mcp-config` server, so with
    /// them unknown no server of Codex's is added.
    #[test]
    fn an_unreadable_claude_configuration_adds_no_server_of_codexs() {
        let fixture = codex_world();
        std::fs::write(fixture.scratch.join("home/.claude.json"), "{ not json").unwrap();
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        let config: serde_json::Value =
            serde_json::from_str(&value_after(&plan.args, "--mcp-config").unwrap()).unwrap();
        assert_eq!(config["mcpServers"].as_object().unwrap().len(), 1);
        assert!(env_besides_the_account_dialog_switch(&plan).is_empty());
    }

    #[test]
    fn bounded_agent_files_allow_claude_launch_planning() {
        use crate::adapter::tests::{agent_file, bounded_file_cases};
        bounded_file_cases(
            "adapter::claude::tests::bounded_agent_files_allow_claude_launch_planning",
            crate::adapter::tests::FILE_CASES,
            |case| {
                let mut fixture = spec_fixture();
                fixture.config_dir = Some(fixture.scratch.join("claude-home"));
                std::fs::create_dir_all(fixture.config_dir.as_ref().unwrap()).unwrap();
                let package = fixture
                    .scratch
                    .join("node_modules/@anthropic-ai/claude-code");
                std::fs::create_dir_all(&package).unwrap();
                let binary = package.join("cli.js");
                std::fs::write(&binary, "").unwrap();
                agent_file(
                    &package.join("package.json"),
                    case,
                    r#"{"version":"2.1.100"}"#,
                    SMALL_FILE_LIMIT,
                );
                fixture.agent_version = ClaudeProvider.installed_version(&binary.to_string_lossy());
                let readable = matches!(case, "regular" | "linked");
                assert_eq!(fixture.agent_version, readable.then_some((2, 1, 100)));
                // The launch is planned either way, and a version that cannot be read counts as
                // taking HTTP hooks, as a readable one past their floor does.
                let hooks = injected_hooks(&fixture);
                assert_eq!(hooks["Stop"][0]["hooks"][0]["type"], "http", "{case}");
            },
        );
    }

    /// The CLI is asked about background sessions only on a resume, of a Claude Code that has the
    /// subcommands or whose version cannot be read: a fresh launch and an older one run no CLI at
    /// all.
    #[test]
    fn before_launch_stops_the_background_session_holding_a_resumed_conversation_only_where_it_can_be(
    ) {
        use background_sessions::tests::{
            FakeClaude, HELD_CONVERSATION, HOLDER_ID, HOLDING_CAPTURE,
        };
        let fixture = spec_fixture();
        let since = background_sessions::BACKGROUND_SESSIONS_SINCE;
        let just_below = (since.0, since.1, since.2 - 1);
        for (resume, version, stops) in [
            (Some(HELD_CONVERSATION), Some(since), true),
            (Some(HELD_CONVERSATION), Some((since.0 + 1, 0, 0)), true),
            (Some(HELD_CONVERSATION), Some(just_below), false),
            (Some(HELD_CONVERSATION), None, true),
            (None, Some(since), false),
            (None, None, false),
        ] {
            let claude = FakeClaude::new(HOLDING_CAPTURE, 0, 0);
            let mut spec = fixture.spec();
            spec.resume_agent_session_id = resume;
            spec.agent_version = version;
            ClaudeProvider.before_launch(&spec, &claude.binary(), claude.environment());
            let expected: Vec<String> = if stops {
                vec!["agents --json".to_string(), format!("stop {HOLDER_ID}")]
            } else {
                Vec::new()
            };
            assert_eq!(claude.calls(), expected, "{resume:?} {version:?}");
        }
    }

    /// The library's servers in a launch: a connector goes into `--mcp-config` in place of a
    /// compatibility source's server of its name, its values carried by variables of Claude Code's
    /// process and none of them on the command line; a plugin's server, which Claude Code loads
    /// with the plugin, wins over the account's by `deniedMcpServers` of the launch's settings,
    /// and the source's server of that name is not given beside it; and the user's own
    /// configuration is not written.
    #[test]
    fn connectors_and_plugin_servers_win_over_the_accounts_and_a_sources_by_the_launchs_own_files()
    {
        use std::collections::BTreeMap;

        use crate::protocol::ConnectorSecretField;
        use crate::protocol::{ConnectorServer, ConnectorValue};
        let mut fixture = codex_world();
        fixture.settings = ProviderSettings::new([(
            "approval_mode".to_string(),
            Some(SettingValue::Choice("plan".to_string())),
        )]);
        let user_file = fixture.scratch.join("home/.claude.json");
        let user_before = std::fs::read_to_string(&user_file).unwrap();
        let mut extensions = crate::extensions::launch::LaunchExtensions {
            plugins: vec![crate::extensions::launch::LaunchPlugin {
                name: "kit".to_string(),
                plugin_name: "kit".to_string(),
                dir: std::path::PathBuf::from("/library/kit"),
                omitted_skills: Vec::new(),
                omitted_servers: Vec::new(),
                configured: Default::default(),
                mcp_servers: BTreeMap::from([(
                    "remote".to_string(),
                    json!({"command": "plugin-remote"}),
                )]),
            }],
            connectors: BTreeMap::from([(
                "local".to_string(),
                ConnectorServer::Local {
                    command: "connector-local".to_string(),
                    args: Vec::new(),
                    env: BTreeMap::from([(
                        "KEY".to_string(),
                        ConnectorValue::Secret { set: true },
                    )]),
                    cwd: None,
                },
            )]),
            ..Default::default()
        };
        extensions.connector_secrets.insert(
            "local",
            ConnectorSecretField::Env,
            "KEY",
            "library-secret".to_string(),
        );
        fixture.extensions = extensions;
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        let config: serde_json::Value =
            serde_json::from_str(&value_after(&plan.args, "--mcp-config").unwrap()).unwrap();
        let servers = config["mcpServers"].as_object().unwrap();
        let mut names: Vec<_> = servers.keys().map(String::as_str).collect();
        names.sort();
        assert_eq!(
            names,
            ["local", "octoboard"],
            "the source's `remote` gives way to the plugin's"
        );
        assert_eq!(servers["local"]["command"], "connector-local");
        let variable = servers["local"]["env"]["KEY"].as_str().unwrap();
        let name = variable.trim_start_matches("${").trim_end_matches('}');
        assert!(
            plan.env
                .contains(&(name.to_string(), "library-secret".to_string())),
            "the secret is carried by a variable of the process: {variable}"
        );
        assert!(
            !plan.args.iter().any(|arg| arg.contains("library-secret")),
            "the secret is on the command line"
        );
        let denied = settings_of(&plan)["deniedMcpServers"].clone();
        assert_eq!(denied, json!([{"serverName": "remote"}]));
        assert_eq!(std::fs::read_to_string(&user_file).unwrap(), user_before);
    }

    /// With no connector and no plugin server, the launch's settings deny no server and the
    /// account's own servers are left as they are.
    #[test]
    fn a_launch_without_library_servers_denies_none() {
        let fixture = spec_fixture();
        let plan = ClaudeProvider.plan(&fixture.spec()).expect("plan");
        assert!(settings_of(&plan).get("deniedMcpServers").is_none());
    }
}
