//! The hub session's tools for its projects, its workspace and the application settings,
//! and the schemas only they take.

use serde_json::{json, Value};

use super::schemas::{
    agent_enum, agent_enum_or_null, agent_id_list, object_schema, started_by_a_session,
    STARTED_BY_A_SESSION,
};
use super::ToolDef;
use crate::adapter::provider;
use crate::protocol::AgentId;

pub(super) const ADD_PROJECT: ToolDef = ToolDef {
    name: "add_project",
    description: "Associate a directory with this workspace, or clone a git repository and \
                  associate the clone. `source` is `local` for one directory, `parent` for \
                  every git repository directly beneath `path`, or `git` to clone \
                  `remote_url` into `path`, which defaults to the user's default clone \
                  directory. Returns the settings of each project added, as `list_projects` \
                  gives them; a `parent` source gives the same settings, `git_workflow` \
                  included, to every project it adds. A `git` URL must be an http(s), \
                  ssh or git URL without credentials in it: the user's own git \
                  credentials are used.",
    schema: || {
        object_schema(
            json!({
                "source": {
                    "type": "string",
                    "enum": ["local", "parent", "git"],
                    "description": "How the directory is being associated.",
                },
                "path": {
                    "type": "string",
                    "description": "The directory to associate, the parent directory to scan, \
                                    or the parent directory to clone into. Must be an \
                                    absolute path or start with `~/`. Required for \
                                    `local` and `parent`; for `git` it defaults to the \
                                    user's default clone directory.",
                },
                "remote_url": {
                    "type": "string",
                    "description": "The repository to clone. Required for `git`.",
                },
                "name": {
                    "type": "string",
                    "description": "Display name. Only applies when a single project is being \
                                    associated; defaults to the directory's own name. When given, at most \
                                    100 Unicode scalar values after trimming.",
                },
                "default_agent": {
                    "type": "string",
                    "enum": agent_enum(),
                    "description": format!(
                        "The agent sessions in this project use by default. When omitted, \
                         the agent the directory is set up for (from its top-level marker \
                         files) if exactly one is found and not known to be missing from \
                         PATH; otherwise the project follows the workspace's project session \
                         agent (else its `default_agent`). {STARTED_BY_A_SESSION}"
                    ),
                },
                "description": {
                    "type": "string",
                    "description": "What the project is for, in free text. Blank is none. Only applies \
                                    when a single project is being associated. At most 2,000 Unicode \
                                    scalar values after trimming.",
                },
                "tags": tags_schema("The project's tags."),
                "accounts": accounts_schema(true),
                "launch": launch_schema("the project's sessions"),
                "pinned": {
                    "type": "boolean",
                    "description": "Pin the project to the top of the workspace's project list.",
                },
                "git_workflow": git_workflow_schema(GitWorkflowFor::NewProject),
            }),
            &["source"],
        )
    },
};

pub(super) const MIGRATE_PROJECT: ToolDef = ToolDef {
    name: "migrate_project",
    description: "Inspect or request a directory migration for a project in this workspace. Use only when the user asks. With inspect=true, returns the destination check without making changes. Otherwise waits for explicit user approval. Give the exact final path. An empty or missing directory receives the project files. Across volumes the verified copy replaces the original, which goes to Trash. An existing project directory only updates the association. Sessions must stop first.",
    schema: || object_schema(json!({
        "project": {"type":"string", "description":"Project ID or unambiguous project name."},
        "path": {"type":"string", "description":"Final project directory, absolute or starting with ~/."},
        "inspect": {"type":"boolean", "description":"Only inspect the destination. No approval or changes."},
    }), &["project", "path"]),
};

pub(super) const UPDATE_PROJECT: ToolDef = ToolDef {
    name: "update_project",
    description: "Change settings of one of this workspace's projects; what is omitted is left \
                  as it is. Returns the project's settings as `list_projects` gives them. \
                  Sessions already running keep what they were started with; a change \
                  reaches the ones opened or resumed afterwards. The project's directory, \
                  source and remote cannot be changed, and a project cannot be deleted. \
                  These are the user's settings: change one only when they asked you to.",
    schema: || {
        object_schema(
            json!({
                "project": {
                    "type": "string",
                    "description": "The project's id, or its name when that is unambiguous.",
                },
                "name": {
                    "type": "string",
                    "description": "The display name. Not blank. Changed text is limited to 100 \
                                    Unicode scalar values after trimming; unchanged legacy text \
                                    is accepted even when longer.",
                },
                "description": {
                    "type": ["string", "null"],
                    "description": "What the project is for, in free text; `null` or blank \
                                    clears it. Changed text is limited to 2,000 Unicode scalar values \
                                    after trimming; unchanged legacy text is accepted even when longer.",
                },
                "tags": tags_schema("Replaces the project's whole tag list. Not to be \
                                     combined with `add_tags` or `remove_tags`."),
                "add_tags": tags_schema("Tags to add to the ones the project has."),
                "remove_tags": tags_schema("Tags to remove, matched ignoring letter case."),
                "pinned": {
                    "type": "boolean",
                    "description": "Pin the project to the top of the workspace's project list.",
                },
                "default_agent": {
                    "type": ["string", "null"],
                    "enum": agent_enum_or_null(),
                    "description": format!(
                        "The agent sessions in this project use by default; `null` goes back \
                         to following the workspace's project session agent (else its \
                         `default_agent`). {STARTED_BY_A_SESSION}"
                    ),
                },
                "accounts": accounts_schema(true),
                "launch": launch_schema("the project's sessions"),
                "git_workflow": git_workflow_schema(GitWorkflowFor::Project),
            }),
            &["project"],
        )
    },
};

pub(super) const GET_WORKSPACE: ToolDef = ToolDef {
    name: "get_workspace",
    description: concat!(
        "This workspace's own settings: its id (`workspace`), `name`, `default_agent` (the agent \
         of hub sessions), `project_session_agent` (the agent a project session without \
         its own default uses; `null` follows `default_agent`), `accounts`, `launch` (the \
         model, effort and held `compatibility` switches of hub sessions like this one), \
         `project_session_launch` (what a project session takes when neither it nor its \
         project names one), \
         whether it has an avatar (`has_icon`), and its working directory (`workdir`, \
         read-only). Only the workspace this session belongs to can be read. ",
        started_by_a_session!()
    ),
    schema: || object_schema(json!({}), &[]),
};

pub(super) const UPDATE_WORKSPACE: ToolDef = ToolDef {
    name: "update_workspace",
    description: "Change this workspace's own settings; what is omitted is left as it is. \
                  Returns them as `get_workspace` gives them. Sessions already running keep \
                  what they were started with: a new account reaches only hub sessions \
                  opened afterwards, and a new model or effort reaches this hub \
                  session on its next launch unless it was given its own; a new \
                  `project_session_launch` reaches project sessions at their next launch, \
                  unless their project or the session sets its own. Only this \
                  workspace can be changed. These are the user's \
                  settings: change one only when they asked you to.",
    schema: || {
        object_schema(
            json!({
                "name": { "type": "string", "description": "The display name. Not blank." },
                "default_agent": {
                    "type": "string",
                    "enum": agent_enum(),
                    "description": format!(
                        "The agent hub sessions use by default. {STARTED_BY_A_SESSION}"
                    ),
                },
                "project_session_agent": {
                    "type": ["string", "null"],
                    "enum": agent_enum_or_null(),
                    "description": format!(
                        "The agent a project session uses when its project has no default \
                         agent of its own. `null` makes it follow `default_agent`. \
                         {STARTED_BY_A_SESSION}"
                    ),
                },
                "icon": {
                    "type": ["string", "null"],
                    "description": "The workspace's avatar, as an image `data:` URL (such as \
                                    `data:image/png;base64,…`) of at most 256 KiB; `null` \
                                    or blank removes it.",
                },
                "accounts": accounts_schema(false),
                "launch": launch_schema("this workspace's hub sessions"),
                "project_session_launch": launch_schema(
                    "this workspace's project sessions whose project and own choice leave them \
                     unset",
                ),
            }),
            &[],
        )
    },
};

pub(super) const GET_SETTINGS: ToolDef = ToolDef {
    name: "get_settings",
    description: "The application-wide settings: `auto_close_idle_shell_terminals`, \
                  `auto_pull_repositories`, `auto_delete_unresumable_archives`, \
                  `resume_sessions_on_start`, `keep_awake` (Prevent sleep: whether Octoboard \
                  keeps the computer it runs on awake), `keep_awake_when` (`always`, or `working` \
                  for while any session works), `daemon_update_check` (whether a daemon that \
                  updates itself checks for a newer release on its own), `daemon_update_channel` \
                  (`stable` or \
                  `beta`, the release line it follows), `notify_session_waiting` (whether a \
                  session that starts waiting for the user raises a system notification in the \
                  user's windows), `notify_scheduled_task_failed`, \
                  `notify_scheduled_task_condition_not_met` and `notify_scheduled_task_started` \
                  (whether a scheduled task's run that failed, whose script ended with its \
                  condition not met so that no session started, or that started its session \
                  raises a system notification in the user's windows), `memory_enabled` (whether \
                  Octoboard's memory is on: sessions launched while it is on are offered the \
                  memory tools and are given the memory's index, and their agents' own memory \
                  is turned off where one launch can turn it off), `auto_select_account`, \
                  `interface_language` (the language of the windows connected to this daemon \
                  and the one you are told to reply in, a tag; \
                  `null` until a window reported one), \
                  `default_clone_dir`, the `git_workflow` settings, \
                  `provider_settings` (the settings the user made for each agent's \
                  provider that you may read, by agent and then setting id, with the value \
                  in effect: a switch is `true` or `false`, a choice is its text or `null`. \
                  Among them are the switches that make an agent's sessions load another \
                  agent's instructions, skills, agents, commands, MCP servers, hooks and \
                  permissions; until the user chooses, such a switch follows its default \
                  rule, which depends on which agents are added), \
                  `agent_tags` (the tags the user put on each added agent, by agent, which \
                  say what it is good for; an agent without tags, and a removed agent, has no \
                  entry), the `accounts` (each agent also has a default account, listed with \
                  the id `default`; `disabled` marks one the user turned off for new \
                  sessions), and the `trusted_directories`. `auto_select_account`, \
                  `provider_settings`, `agent_tags`, the accounts and the trusted \
                  directories are the user's own and read-only here.",
    schema: || object_schema(json!({}), &[]),
};

pub(super) const UPDATE_SETTINGS: ToolDef = ToolDef {
    name: "update_settings",
    description: "Change application-wide settings; what is omitted is left as it is. \
                  Returns them as `get_settings` gives them. Turning `auto_pull_repositories` \
                  on fast-forwards the projects' local branches already behind their upstream \
                  at once, which changes files in the user's repositories and worktrees. \
                  These are the user's settings: \
                  change one only when they asked you to.",
    schema: || {
        object_schema(
            json!({
                "auto_pull_repositories": {
                    "type": "boolean",
                    "description": "Whether the local branches of projects' repositories \
                                    that are behind their upstream are pulled (fast-forwarded) \
                                    automatically.",
                },
                "auto_close_idle_shell_terminals": {
                    "type": "boolean",
                    "description": "Close idle shell terminals when the user closes their Terminal panel. Terminals with running programs stay open.",
                },
                "auto_delete_unresumable_archives": {
                    "type": "boolean",
                    "description": "Whether archived sessions whose agent conversation is \
                                    gone are deleted automatically (pinned and locked ones \
                                    are kept).",
                },
                "memory_enabled": {
                    "type": "boolean",
                    "description": "Whether Octoboard's memory is on. Sessions launched \
                                    afterwards follow it: while it is on they are offered the \
                                    memory tools and given the memory's index, and their \
                                    agents' own memory is turned off where one launch can \
                                    turn it off; while it is off, neither, and a memory tool \
                                    is refused. Turning it off deletes no entry.",
                },
                "resume_sessions_on_start": {
                    "type": "boolean",
                    "description": "Whether, when Octoboard starts, the sessions that are \
                                    interrupted then are resumed automatically, including ones \
                                    interrupted before it last stopped.",
                },
                "keep_awake": {
                    "type": "boolean",
                    "description": "Prevent sleep: whether Octoboard keeps the computer it \
                                    runs on awake, when `keep_awake_when` says so. It takes \
                                    effect at once, and does nothing on a computer that \
                                    cannot be held awake.",
                },
                "keep_awake_when": {
                    "type": "string",
                    "enum": ["always", "working"],
                    "description": "When Prevent sleep holds the computer awake: `always`, \
                                    for as long as `keep_awake` is on, or `working`, only \
                                    while a session is working in any workspace or project.",
                },
                "daemon_update_check": {
                    "type": "boolean",
                    "description": "Whether a daemon that updates itself checks for a newer \
                                    release on its own, shortly after it starts and every six \
                                    hours. It never downloads or restarts on its own either way. \
                                    Turning it on checks at once.",
                },
                "daemon_update_channel": {
                    "type": "string",
                    "enum": ["stable", "beta"],
                    "description": "The release line the daemon's update check follows: \
                                    `stable`, or `beta`, which also offers prereleases. A \
                                    change withdraws what the old channel offered, and \
                                    checks at once while automatic checks are on.",
                },
                "notify_session_waiting": {
                    "type": "boolean",
                    "description": "Whether a session that starts waiting for the user raises a \
                                    notification in the user's windows. On by default; the \
                                    app icon's badge does not depend on it.",
                },
                "notify_scheduled_task_failed": {
                    "type": "boolean",
                    "description": "Whether a scheduled task's run that failed (its session \
                                    could not start, or its script timed out or could not \
                                    start) raises a notification in the user's windows. On by \
                                    default.",
                },
                "notify_scheduled_task_condition_not_met": {
                    "type": "boolean",
                    "description": "Whether a run whose script ended with its condition not \
                                    met, so that no session started, raises a notification in \
                                    the user's windows. Off by default.",
                },
                "notify_scheduled_task_started": {
                    "type": "boolean",
                    "description": "Whether a run that started its session raises a \
                                    notification in the user's windows. Off by default.",
                },
                "interface_language": {
                    "type": "string",
                    "description": "The language the user's interface is shown in, as a tag the \
                                    interface is offered in (such as `en`, `ja` or \
                                    `zh-CN`). Sessions are told to talk to the user in \
                                    it, and a change switches the windows connected to \
                                    this daemon to it.",
                },
                "default_clone_dir": {
                    "type": "string",
                    "description": "Where a `git` association clones into when no path is \
                                    given. An absolute path or one starting with `~/`; blank \
                                    goes back to the built-in default.",
                },
                "git_workflow": git_workflow_schema(GitWorkflowFor::Application),
            }),
            &[],
        )
    },
};

fn tags_schema(description: &str) -> Value {
    json!({
        "type": "array",
        "items": { "type": "string" },
        "description": description,
    })
}

/// The `accounts` argument and result: an object keyed by agent. A project's setting for an agent
/// can also be `inherit`, which takes the workspace's; a workspace has no one to inherit from, so its
/// `null` is the default account too.
fn accounts_schema(project: bool) -> Value {
    let agents = agent_id_list();
    let (values, description) = if project {
        (
            "`inherit` (the workspace's account), `default` (the agent's default account), or an \
             account's id or name (see `get_settings`)",
            format!(
                "Each agent's account for sessions opened here, keyed by agent ({agents}); an \
                 agent left out is left as it is."
            ),
        )
    } else {
        (
            "`default` or `null` (the agent's default account), or an account's id or name (see \
             `get_settings`)",
            format!(
                "Each agent's account for sessions opened in this workspace, keyed by agent \
                 ({agents}); an agent left out is left as it is."
            ),
        )
    };
    json!({
        "type": "object",
        "description": format!("{description} Each value is {values}. An account must belong to \
                                that agent. {STARTED_BY_A_SESSION}"),
        "additionalProperties": { "type": if project { json!("string") } else { json!(["string", "null"]) } },
    })
}

/// The `launch` argument and result, or another of the same shape: each agent's model and
/// reasoning effort, `null` or blank for unset (the default model, the agent's own default
/// effort). `whose` says whose sessions the pair is for.
fn launch_schema(whose: &str) -> Value {
    json!({
        "type": "object",
        "description": format!(
            "Each agent's model and reasoning effort for {whose}, keyed by agent ({}) as \
             `{{\"model\": ..., \"effort\": ...}}`; a field left out is left as it is, and \
             `null` or blank is unset (the default model, which `list_agent_models` names, and the \
             agent's own default effort). They must be ones the agent offers: `list_agent_models` \
             lists them, with the efforts of each.{}",
            agent_id_list(),
            fixed_models_sentences()
        ),
        "additionalProperties": {
            "type": "object",
            "properties": {
                "model": { "type": ["string", "null"] },
                "effort": { "type": ["string", "null"] },
                "compatibility": super::schemas::compatibility_schema(
                    "these launch settings",
                    "the level behind this one (a project's workspace set, then the \
                     application-wide value)",
                ),
            },
        },
    })
}

/// What the providers whose models never change say of them ("Claude Code's models are always
/// `fable`, `opus`, `sonnet`, `haiku`."), each sentence after a space; empty when no provider has
/// such models.
fn fixed_models_sentences() -> String {
    AgentId::ALL
        .into_iter()
        .filter_map(|agent| {
            let ids = provider(agent).catalogue().fixed_model_ids();
            let ids: Vec<String> = ids.iter().map(|id| format!("`{id}`")).collect();
            (!ids.is_empty())
                .then(|| format!(" {}'s models are always {}.", agent.label(), ids.join(", ")))
        })
        .collect()
}

/// When a change to an item of the development rule takes effect. The rule is part of the role
/// text, which Claude Code and Grok record on a session's first turn and replay on every resume.
const RULE_REACHES: &str = "Unlike other settings, a change is sure to reach only project \
                            sessions begun after it: one begun earlier may keep the rule it \
                            started with, even when resumed.";

/// Whose git workflow settings a tool's `git_workflow` argument holds.
#[derive(Clone, Copy, PartialEq)]
enum GitWorkflowFor {
    Application,
    /// An existing project's own choices: an item left out is left as it is.
    Project,
    /// A project being added: an item left out follows the application-wide value.
    NewProject,
}

/// The `git_workflow` argument: the five git workflow settings, application-wide or as a project's
/// own.
fn git_workflow_schema(whose: GitWorkflowFor) -> Value {
    let project = whose != GitWorkflowFor::Application;
    let (owner, left_out) = match whose {
        GitWorkflowFor::Application => ("the application-wide values", "is left as it is"),
        GitWorkflowFor::Project => (
            "this project's own choices",
            "is left as it is; `null` goes back to following the application-wide value",
        ),
        GitWorkflowFor::NewProject => (
            "this project's own choices",
            "or `null` follows the application-wide value",
        ),
    };
    let nullable = |kind: Value| {
        if project {
            json!([kind, "null"])
        } else {
            kind
        }
    };
    let mut development = json!({
        "type": nullable(json!("string")),
        "description": format!(
            "Where project sessions develop: `in_place` (directly on the current branch; they are \
             given no branch or worktree rule), `branch` (on a branch of their own in the project directory, which \
             they share, so it suits one session at a time) or `worktree` (on a branch of their \
             own in a worktree of their own). {RULE_REACHES}"
        ),
    });
    development["enum"] = if project {
        json!(["in_place", "branch", "worktree", null])
    } else {
        json!(["in_place", "branch", "worktree"])
    };
    let mut delivery = json!({
        "type": nullable(json!("string")),
        "description": format!(
            "How finished work is delivered: `ask` (ask the user each time), `merge` (merge into \
             the target branch locally), `merge_and_push` (merge into the target branch locally, \
             then push the target branch) or `pull_request` (push and open a pull request). \
             Applies only while `development` is not `in_place`. {RULE_REACHES}"
        ),
    });
    delivery["enum"] = if project {
        json!(["ask", "merge", "merge_and_push", "pull_request", null])
    } else {
        json!(["ask", "merge", "merge_and_push", "pull_request"])
    };
    json!({
        "type": "object",
        "description": format!(
            "The git workflow settings for project sessions, {owner}; an item left out \
             {left_out}."
        ),
        "properties": {
            "development": development,
            "squash_before_delivery": {
                "type": nullable(json!("boolean")),
                "description": format!(
                    "Whether to squash the branch's commits into one commit for the feature the \
                     branch delivers, with its tests, documentation and the fixes made while \
                     reviewing or checking it, keeping a separate commit only for a bug fix \
                     unrelated to that feature, before delivering finished work by merge, push or \
                     pull request. Use the common ancestor of the current branch and its target \
                     branch as the base, and rewrite only the current branch's commits. Preserve \
                     existing `Reverts:` lines marking deliberate reverts in the original commit \
                     messages. Squash before any requested rebase. \
                     Never rewrite a pushed branch that other people or sessions also use. \
                     Applies only while `development` is not `in_place`. Default off. {RULE_REACHES}"
                ),
            },
            "rebase_before_delivery": {
                "type": nullable(json!("boolean")),
                "description": format!(
                    "Whether to rebase a branch onto its target branch before delivering finished \
                     work (merge, push or pull request), after any requested squash. The key keeps \
                     its earlier spelling for compatibility. Never rewrite a pushed branch \
                     that other people or sessions also use. Applies only while `development` is \
                     not `in_place`. {RULE_REACHES}"
                ),
            },
            "delivery": delivery,
            "revert_gate": {
                "type": nullable(json!("boolean")),
                "description": "Whether a branch update that quietly undoes changes already on \
                                the target branch is blocked, whatever `development` is. A \
                                change takes effect at once, in running sessions too.",
            },
        },
        "additionalProperties": false,
    })
}

/// The guide to the tools above ([`crate::session_tools::tool_guides`]), which the workspace
/// instructions name in their place.
pub(super) const SETTINGS_GUIDE: ToolDef = ToolDef {
    name: "settings_guide",
    description:
        "Read before you add a project or read or change a project's, this workspace's or \
                  the application's settings: it says that they are the user's and change only \
                  when asked, and lists the settings tools, each with when to use it. Returns \
                  `{guide, tools}`, each tool `{tool, when}`.",
    schema: || object_schema(json!({}), &[]),
};
