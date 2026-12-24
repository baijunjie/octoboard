//! The hooks that give a launch's session the parts of its instructions that the host's command
//! line has no room for, as model context: one of `SessionStart`, which Codex runs for a new
//! conversation, a resume, a clear and a compaction, and one of `SubagentStart`, for an agent the
//! session's agent starts. Each runs a script in the session's scratch directory, which starts the
//! daemon's [`HELPER`] over a file beside it holding what the hook gives.
//!
//! Codex cuts a hook's context at 2,500 tokens unless the handler states another limit
//! (`additionalContextLimit`, 0 for none; measured on 0.175.0). A release that does not know the
//! field passes over it (read in the source of 0.142.5).

use std::fs::OpenOptions;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::private_server::set_override;
use super::toml_string;
use crate::adapter::{
    ascii_json, write_helper_script, LaunchSpec, COMMAND_HOOK_TIMEOUT_SECS, GUARD_HOOK_TIMEOUT_SECS,
};
use crate::platform::shell;
use crate::protocol::AgentId;

/// The name of the helper that prints what a context hook gives.
pub(super) const HELPER: &str = "hook-context";

/// How much of a hook's payload the helper reads for the kind of agent it names.
const PAYLOAD_LIMIT: u64 = 1024 * 1024;

/// What the helper's file holds.
#[derive(Serialize, Deserialize)]
struct Given {
    /// The kinds of agent the hook gives nothing to, having the text already.
    except: Vec<String>,
    /// The hook's output.
    output: String,
}

/// The context hooks of a launch whose parts are given as context, with what they give.
pub(super) struct LaunchContext {
    /// The status group of `SessionStart`, beside which the context hook goes.
    status_group: String,
    /// The memory section, where the session has one.
    memory: Option<String>,
    /// The conversation's hook, of the ordinary launch.
    session: ContextHook,
    /// The conversation's hook of the private server, where its wording differs.
    server: Option<ContextHook>,
    /// The hook for an agent the session's agent starts.
    child: Option<ContextHook>,
}

impl LaunchContext {
    /// The hooks of the launch of `spec`, writing their scripts: `with_server` where the private
    /// server's wording differs, `with_child` where there is something to tell a started agent.
    pub fn new(
        spec: &LaunchSpec<'_>,
        status_group: String,
        memory: Option<String>,
        with_server: bool,
        with_child: bool,
    ) -> Result<Self> {
        Ok(Self {
            status_group,
            memory,
            session: ContextHook::new(spec, "SessionStart", "octoboard-context")?,
            server: with_server
                .then(|| ContextHook::new(spec, "SessionStart", "octoboard-server-context"))
                .transpose()?,
            child: with_child
                .then(|| ContextHook::new(spec, "SubagentStart", "octoboard-subagent-context"))
                .transpose()?,
        })
    }

    /// Gives `args` the hooks of the ordinary launch.
    pub fn set_ordinary(&self, args: &mut Vec<String>) {
        set_override(args, self.session_override(&self.session));
        if let Some(child) = &self.child {
            set_override(args, format!("hooks.SubagentStart=[{}]", child.group()));
        }
    }

    /// Gives `args`, which have the ordinary launch's hooks, the private server's.
    pub fn set_server(&self, args: &mut Vec<String>) {
        if let Some(server) = &self.server {
            set_override(args, self.session_override(server));
        }
    }

    /// Writes what each hook gives: the memory section and the compatibility section as each
    /// launch words it, and `child_rules` to a started agent of no kind in `except`, whose roles
    /// hold them already. Returns what the private server's hook is to give should the server
    /// refuse the skills.
    pub fn write(
        &self,
        ordinary: Option<String>,
        served: Option<String>,
        child_rules: Option<&str>,
        except: &[String],
    ) -> Result<Option<ContextFile>> {
        let text = |compatibility: Option<String>| {
            [self.memory.clone(), compatibility]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join("\n\n")
        };
        let ordinary = text(ordinary);
        self.session.file(&ordinary, &[]).write()?;
        if let (Some(child), Some(rules)) = (&self.child, child_rules) {
            child.file(rules, except).write()?;
        }
        let Some(server) = &self.server else {
            return Ok(None);
        };
        server.file(&text(served), &[]).write()?;
        Ok(Some(server.file(&ordinary, &[])))
    }

    /// The commands the private server runs, which a resume is to trust.
    pub fn commands(&self) -> Vec<String> {
        [
            Some(self.server.as_ref().unwrap_or(&self.session)),
            self.child.as_ref(),
        ]
        .into_iter()
        .flatten()
        .map(|hook| hook.command.clone())
        .collect()
    }

    /// The `SessionStart` override whose context hook is `hook`.
    fn session_override(&self, hook: &ContextHook) -> String {
        format!(
            "hooks.SessionStart=[{},{}]",
            self.status_group,
            hook.group()
        )
    }
}

/// One context hook of a launch: its command, and the file its script gives from.
pub(super) struct ContextHook {
    pub command: String,
    event: &'static str,
    file: PathBuf,
}

impl ContextHook {
    /// Writes the script of a hook of `event`, named `name` in the launch's scratch directory. It
    /// gives nothing until its file is written.
    pub fn new(spec: &LaunchSpec<'_>, event: &'static str, name: &str) -> Result<Self> {
        let path = spec.scratch.join(name);
        let file = path.with_extension("json");
        let script = write_helper_script(
            &path,
            spec.self_exe,
            AgentId::CODEX,
            HELPER,
            &[&file.to_string_lossy()],
        )
        .with_context(|| format!("writing the script {}", path.display()))?;
        Ok(Self {
            command: shell::script_command(&script, shell::hook_dialect()),
            event,
            file,
        })
    }

    /// The hook as a group of its event's override. Synchronous, as an asynchronous hook's output
    /// is not given to the model. A first run can be a cold start of a shell and the daemon.
    pub fn group(&self) -> String {
        format!(
            "{{hooks=[{{type=\"command\",command={},timeout={},additionalContextLimit=0}}]}}",
            toml_string(&self.command),
            COMMAND_HOOK_TIMEOUT_SECS.max(GUARD_HOOK_TIMEOUT_SECS)
        )
    }

    /// The file that makes the hook give `text`, to no agent of a kind in `except`.
    pub fn file(&self, text: &str, except: &[String]) -> ContextFile {
        let output = json!({
            "hookSpecificOutput": {
                "hookEventName": self.event,
                "additionalContext": text,
            }
        });
        let given = Given {
            except: except.to_vec(),
            output: ascii_json(&output.to_string()),
        };
        ContextFile {
            path: self.file.clone(),
            content: json!(given).to_string(),
        }
    }
}

/// What a context hook's file is to hold.
pub(crate) struct ContextFile {
    path: PathBuf,
    content: String,
}

impl ContextFile {
    /// Writes it, readable by its owner alone.
    pub fn write(&self) -> Result<()> {
        crate::platform::fs::create_private(
            &self.path,
            OpenOptions::new().write(true).create(true).truncate(true),
        )
        .and_then(|mut file| file.write_all(self.content.as_bytes()))
        .with_context(|| format!("writing {}", self.path.display()))
    }
}

/// The helper over the file `args` name: prints the hook's output, unless the payload on stdin
/// names an agent the file excepts. Prints nothing for a file it cannot read.
pub(super) fn run_helper(args: &[String]) -> i32 {
    let mut payload = Vec::new();
    // A payload that cannot be read names no agent.
    let _ = std::io::stdin()
        .take(PAYLOAD_LIMIT)
        .read_to_end(&mut payload);
    if let Some(output) = args
        .first()
        .and_then(|file| output(Path::new(file), &payload))
    {
        let _ = writeln!(std::io::stdout(), "{output}");
    }
    0
}

/// What the hook whose file is `file` prints for `payload`.
pub(super) fn output(file: &Path, payload: &[u8]) -> Option<String> {
    let given: Given = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    let payload: Option<serde_json::Value> = serde_json::from_slice(payload).ok();
    let excepted = payload
        .as_ref()
        .and_then(|payload| payload.get("agent_type")?.as_str())
        .is_some_and(|kind| given.except.iter().any(|name| name == kind));
    (!excepted).then_some(given.output)
}
