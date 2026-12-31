//! The guides a session reads before it uses a family of tools that serves one feature: moving
//! sessions and what they hold (`session_moves_guide`), scheduled tasks (`scheduled_tasks_guide`)
//! and settings (`settings_guide`). The hub session's instruction file and the role
//! descriptions name only the guide of each family, with the situations that call for it, which
//! keeps that always-present text short; the guide names the family's tools the caller is offered,
//! each with when to use it, and the rules for them. It is held to the catalogue by the tests
//! below, as `extensions_guide` is ([`super::extensions_guide`]).

use serde_json::{json, Value};

use crate::protocol::SessionKind;

use super::catalogue::tool_by_name;
use super::extensions_guide::GuidedTool;

/// Who reads a guide, as far as its answer depends on it.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Reader {
    pub kind: SessionKind,
    pub worker: bool,
    /// Whether the session reports to a parent session. A project coordinator with one is refused
    /// `bind_to_session`, so the guide leaves it out.
    pub has_parent: bool,
}

/// One guide: its tool's name, the tools it names, and its prose for a reader.
pub(crate) struct ToolGuide {
    pub name: &'static str,
    pub tools: &'static [GuidedTool],
    prose: fn(SessionKind) -> Vec<&'static str>,
}

/// The tools that move a session or what it holds, in the order the guide lists them.
pub(crate) const SESSION_MOVES_TOOLS: &[GuidedTool] = &[
    GuidedTool {
        name: "switch_session_account",
        when: "move a session of yours to another account of its own agent, keeping its \
               conversation: when its account runs low on quota, say",
    },
    GuidedTool {
        name: "handoff_session",
        when: "move a session of yours to a new session of another agent, which takes its place: \
               when no account of its own agent has quota left, say",
    },
    GuidedTool {
        name: "set_session_model",
        when: "change the model or reasoning effort of a session of yours, keeping its \
               conversation, agent and account",
    },
    GuidedTool {
        name: "transfer_branches",
        when: "move the responsibility for git branches from one session to another; no session \
               is replaced",
    },
    GuidedTool {
        name: "transfer_processes",
        when: "move process trees a session started (a dev server, a preview, a watcher) to \
               another session, so they run until the receiving session ends",
    },
    GuidedTool {
        name: "transfer_session",
        when: "hand a session of yours, with a note on where it stands, to another parent session",
    },
    GuidedTool {
        name: "release_session",
        when: "let a session of yours go: it becomes an independent coordinator, answering \
               directly to the user",
    },
    GuidedTool {
        name: "bind_to_session",
        when: "while you are independent, set your own parent session and report to it",
    },
];

/// The scheduled task tools, the reads first.
pub(crate) const SCHEDULED_TASKS_TOOLS: &[GuidedTool] = &[
    GuidedTool {
        name: "list_scheduled_tasks",
        when: "start here: the tasks within your reach, with their schedules and next runs",
    },
    GuidedTool {
        name: "list_scheduled_task_runs",
        when: "what a task's runs came to: the session each started, or why none started",
    },
    GuidedTool {
        name: "create_scheduled_task",
        when: "create a task the user asked for",
    },
    GuidedTool {
        name: "update_scheduled_task",
        when: "change a task's name, schedule, prompt or launch settings",
    },
    GuidedTool {
        name: "set_scheduled_task_enabled",
        when: "turn a task on or off; an off task does not run on its schedule",
    },
    GuidedTool {
        name: "delete_scheduled_task",
        when: "delete a task with its recorded runs; the sessions they started stay",
    },
    GuidedTool {
        name: "run_scheduled_task",
        when: "run a task once now, whatever its schedule; its schedule is left alone",
    },
];

/// The hub session's settings tools, the projects first.
pub(crate) const SETTINGS_TOOLS: &[GuidedTool] = &[
    GuidedTool {
        name: "add_project",
        when: "associate a directory with this workspace as a project, or clone a repository and \
               associate it",
    },
    GuidedTool {
        name: "migrate_project",
        when: "inspect a project directory migration or ask the user to approve moving or relinking it",
    },
    GuidedTool {
        name: "update_project",
        when: "change a project's name, description, tags, pin, default agent, accounts, model \
               and effort, or git workflow settings",
    },
    GuidedTool {
        name: "get_workspace",
        when:
            "read this workspace's own name, default agents, accounts, and model and effort (for \
               hub sessions and for project sessions)",
    },
    GuidedTool {
        name: "update_workspace",
        when: "change those; a change to your own model or effort takes effect when this session \
               is next launched",
    },
    GuidedTool {
        name: "get_settings",
        when: "read the application-wide settings, the accounts to choose from among them",
    },
    GuidedTool {
        name: "update_settings",
        when: "change the application-wide settings",
    },
];

/// Every guide, by its tool's name.
pub(crate) const GUIDES: &[ToolGuide] = &[
    ToolGuide {
        name: "session_moves_guide",
        tools: SESSION_MOVES_TOOLS,
        prose: session_moves_prose,
    },
    ToolGuide {
        name: "scheduled_tasks_guide",
        tools: SCHEDULED_TASKS_TOOLS,
        prose: scheduled_tasks_prose,
    },
    ToolGuide {
        name: "settings_guide",
        tools: SETTINGS_TOOLS,
        prose: settings_prose,
    },
];

const MOVES_QUOTA: &str = "When a session of yours runs low on plan quota (it reports so, or \
    `list_agents` shows its account low), move it before it stops: `switch_session_account` to \
    another account of its own agent, or `handoff_session` to another agent when none of its own \
    has quota left. Moving to another account of the same agent is not a handoff.";

const MOVES_APPROVAL: &str = "`handoff_session` and `switch_session_account` are put to the user \
    first, who may change the account, model and effort (and, for a handoff, the agent); the call \
    waits for their answer, unless they have chosen to approve that kind of move without asking. \
    The other moves need no approval.";

const MOVES_HANDOFF: &str = "A handoff does not move the conversation: the new session reads a \
    package built from the original's record, and takes over its branches and the sessions it \
    owns. It is yours like the original was, and the original is archived. Only a session that is \
    not in the middle of a turn can be handed off.";

const MOVES_RESTART: &str = "`switch_session_account`, and `set_session_model` on a running \
    session, end the session's process and relaunch it resuming its conversation, without sending \
    it a message: a turn in progress is cut off and it comes back awaiting instructions, so send \
    it the next step with `instruct_session` — unless the result's `note` says it was sent a \
    prompt to continue, which you must not repeat. An interrupted session takes a new model or \
    effort when it is next resumed. `set_session_model` refuses a session waiting for the user, \
    since the restart would end the prompt only they can answer; a usage-limit dialog alone does \
    not count: the restart ends it and continues the turn it stopped.";

const MOVES_BRANCHES_WORKSPACE: &str =
    "A branch's responsible session is the one working on it and \
    the one whose archiving cleans it up. You are responsible for none yourself, so name both \
    `from` and `to` for `transfer_branches`. `from` may be archived, to recover the branches it \
    left behind; `to` may not. Nothing changes in git: the answer lists each branch's worktree and \
    whether it holds uncommitted changes. A session that is working or waiting for the user cannot \
    give branches up.";

const MOVES_BRANCHES_PROJECT: &str = "A branch's responsible session is the one working on it and \
    the one whose archiving cleans it up. `transfer_branches` moves branches between you and a \
    session of yours, or from one session of yours to another — to take over a branch one of them \
    developed, or to give one to another; `from` may be archived, to recover the branches it left \
    behind, `to` may not. It moves only branches a session is responsible for; one nobody is \
    responsible for is taken with `claim_branches`, which asks the user. Nothing changes in git: \
    the answer lists each branch's worktree and whether it holds uncommitted changes. A session \
    that is working or waiting for the user cannot give branches up.";

const MOVES_PROCESSES: &str = "`transfer_processes` takes `from` and `to`, each you or a session \
    of yours with a process running, and the trees by the ids `get_session` lists in `processes`. \
    A session that is working, starting or waiting for the user cannot give processes up.";

const MOVES_OWNERS_WORKSPACE: &str = "`transfer_session` passes a session of yours to another \
    hub session of this workspace, or to a project session of that session's project that can \
    own sessions; a coordinator with child sessions, archived ones included, can only go to a \
    hub session. `release_session` makes it independent: it is told it has no parent session \
    and becomes an independent coordinator. Either way it is no longer yours afterwards.";

const MOVES_OWNERS_PROJECT: &str =
    "`transfer_session` passes a session of yours to another parent \
    session — a hub session of this workspace, or a coordinator of this project — to pass its \
    task over; a coordinator transferred to a project session becomes a worker and loses its \
    report panel pages and the tools for them. `release_session` makes it independent: it is told \
    so, and becomes an independent coordinator. Either way it is no longer yours afterwards.";

const MOVES_BINDING: &str = "While you are independent, `bind_to_session` sets your parent \
    session — a hub session of this workspace, or a coordinator of this project — and you \
    report to it. A hub parent preserves your coordinator role. Only a session with no child \
    sessions, archived ones included, can report to a project parent; it becomes a worker and \
    loses `open_session` and the other tools that drive sessions, and every page it pushed with \
    `show_page` is withdrawn, with the tools for them. The call's result tells you what changes.";

fn session_moves_prose(kind: SessionKind) -> Vec<&'static str> {
    match kind {
        SessionKind::Hub => vec![
            MOVES_QUOTA,
            MOVES_APPROVAL,
            MOVES_HANDOFF,
            MOVES_RESTART,
            MOVES_BRANCHES_WORKSPACE,
            MOVES_PROCESSES,
            MOVES_OWNERS_WORKSPACE,
        ],
        SessionKind::Project => vec![
            MOVES_QUOTA,
            MOVES_APPROVAL,
            MOVES_HANDOFF,
            MOVES_RESTART,
            MOVES_BRANCHES_PROJECT,
            MOVES_PROCESSES,
            MOVES_OWNERS_PROJECT,
        ],
    }
}

const TASKS_ABOUT: &str = "A scheduled task starts a session on a schedule and hands it the \
    task's `prompt`. Tasks belong to the user: create, change, turn on or off, delete or run one \
    only when they asked you to. The writes ask the user first and wait for their answer, unless \
    they have chosen to have scheduled task changes approved without asking; the reads need no \
    approval.";

const TASKS_REACH_WORKSPACE: &str =
    "You reach this workspace's tasks: workspace tasks, which start a \
    hub session, and the tasks of its projects, which start a project session.";

const TASKS_REACH_PROJECT: &str =
    "You reach only your own project's tasks: a task you create is a \
    task of this project, and no task can be moved out of it.";

const TASKS_SESSIONS: &str = "The sessions a task starts are the user's own, not yours: they \
    report to the user, and you can only share information with them — unless the task's \
    `launch.bound_to` names a hub session, which then owns them.";

fn scheduled_tasks_prose(kind: SessionKind) -> Vec<&'static str> {
    let reach = match kind {
        SessionKind::Hub => TASKS_REACH_WORKSPACE,
        SessionKind::Project => TASKS_REACH_PROJECT,
    };
    vec![TASKS_ABOUT, reach, TASKS_SESSIONS]
}

const SETTINGS_ABOUT: &str = "Projects, this workspace and the application settings belong to the \
    user. Change one only when they asked you to, and say what you changed. Accounts and trusted \
    directories are read-only to you. Check `list_agent_models` before naming a model or effort.";

fn settings_prose(_kind: SessionKind) -> Vec<&'static str> {
    vec![SETTINGS_ABOUT]
}

/// The guide whose tool is called `name`.
pub(crate) fn guide(name: &str) -> Option<&'static ToolGuide> {
    GUIDES.iter().find(|guide| guide.name == name)
}

/// The tools of `guide` that `reader` is offered, in the guide's order: those of its kind's
/// catalogue, without `bind_to_session` for a session that has a parent.
fn offered(guide: &ToolGuide, reader: Reader) -> Vec<&'static GuidedTool> {
    guide
        .tools
        .iter()
        .filter(|tool| tool_by_name(reader.kind, reader.worker, tool.name).is_some())
        .filter(|tool| !(tool.name == "bind_to_session" && reader.has_parent))
        .collect()
}

/// What `guide`'s tool answers `reader`: the guide's prose for its kind, with the binding's when it
/// is offered `bind_to_session`, and the tools it is offered, each with when to use it.
pub(crate) fn read(guide: &ToolGuide, reader: Reader) -> Value {
    let tools = offered(guide, reader);
    let mut prose = (guide.prose)(reader.kind);
    if tools.iter().any(|tool| tool.name == "bind_to_session") {
        prose.push(MOVES_BINDING);
    }
    let tools: Vec<Value> = tools
        .iter()
        .map(|tool| json!({ "tool": tool.name, "when": tool.when }))
        .collect();
    json!({ "guide": prose.join("\n\n"), "tools": tools })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session_tools::catalogue::tools_for;

    const READERS: [Reader; 4] = [
        Reader {
            kind: SessionKind::Hub,
            worker: false,
            has_parent: false,
        },
        Reader {
            kind: SessionKind::Project,
            worker: false,
            has_parent: false,
        },
        Reader {
            kind: SessionKind::Project,
            worker: false,
            has_parent: true,
        },
        Reader {
            kind: SessionKind::Project,
            worker: true,
            has_parent: true,
        },
    ];

    fn named(answer: &Value) -> Vec<String> {
        answer["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["tool"].as_str().unwrap().to_string())
            .collect()
    }

    /// Each guide names, for each kind of session offered it, every tool of its family that kind
    /// is offered (`bind_to_session` only while it has no parent), in the guide's order, and the
    /// prose names no tool of the family the session is not offered: a tool added to a family and
    /// left out of its guide fails here.
    #[test]
    fn each_guide_names_every_tool_of_its_family_the_reader_is_offered() {
        for guide in GUIDES {
            for reader in READERS {
                if tool_by_name(reader.kind, reader.worker, guide.name).is_none() {
                    continue;
                }
                let answer = read(guide, reader);
                let offered: Vec<String> = guide
                    .tools
                    .iter()
                    .map(|tool| tool.name)
                    .filter(|name| {
                        tools_for(reader.kind, reader.worker)
                            .iter()
                            .any(|tool| tool.name == *name)
                    })
                    .filter(|name| !(*name == "bind_to_session" && reader.has_parent))
                    .map(str::to_string)
                    .collect();
                assert!(!offered.is_empty(), "{} {reader:?}", guide.name);
                assert_eq!(named(&answer), offered, "{} {reader:?}", guide.name);
                let prose = answer["guide"].as_str().unwrap();
                for tool in guide.tools {
                    if !offered.iter().any(|name| name == tool.name) {
                        assert!(
                            !prose.contains(&format!("`{}`", tool.name)),
                            "{} names `{}` to {reader:?}",
                            guide.name,
                            tool.name
                        );
                    }
                }
                // Every tool the prose names is one the reader is offered.
                for token in prose.split('`').skip(1).step_by(2) {
                    if token.contains('_') && !token.contains('.') {
                        let is_field = ["bound_to"].contains(&token);
                        assert!(
                            is_field || tool_by_name(reader.kind, reader.worker, token).is_some(),
                            "{} names `{token}` to {reader:?}",
                            guide.name
                        );
                    }
                }
            }
        }
    }

    /// The moves guide goes to hub sessions and coordinators, as does the scheduled tasks
    /// guide; the settings guide to hub sessions only; no worker is offered any of them.
    #[test]
    fn each_guide_is_offered_to_the_kinds_its_family_serves() {
        for (guide, workspace, coordinator) in [
            ("session_moves_guide", true, true),
            ("scheduled_tasks_guide", true, true),
            ("settings_guide", true, false),
        ] {
            assert_eq!(
                tool_by_name(SessionKind::Hub, false, guide).is_some(),
                workspace,
                "{guide}"
            );
            assert_eq!(
                tool_by_name(SessionKind::Project, false, guide).is_some(),
                coordinator,
                "{guide}"
            );
            assert!(tool_by_name(SessionKind::Project, true, guide).is_none());
        }
    }

    /// An independent coordinator is told of `bind_to_session` and how a binding changes it; one
    /// with a parent, and a hub session, are not.
    #[test]
    fn only_an_independent_coordinator_is_told_of_binding() {
        let moves = guide("session_moves_guide").unwrap();
        let independent = read(moves, READERS[1]);
        assert!(named(&independent).contains(&"bind_to_session".to_string()));
        assert!(independent["guide"]
            .as_str()
            .unwrap()
            .contains("While you are independent"));
        for reader in [READERS[0], READERS[2]] {
            let answer = read(moves, reader);
            assert!(!named(&answer).contains(&"bind_to_session".to_string()));
            assert!(!answer["guide"]
                .as_str()
                .unwrap()
                .contains("bind_to_session"));
        }
    }

    /// The rules the always-present text used to carry are in the guides: the user's approval and
    /// that these belong to the user, the restart after a move, and the quota trigger.
    #[test]
    fn the_guides_keep_the_rules_of_their_families() {
        let moves = read(guide("session_moves_guide").unwrap(), READERS[0]);
        let moves = moves["guide"].as_str().unwrap();
        for anchor in [
            "runs low on plan quota",
            "put to the user first",
            "send it the next step with `instruct_session`",
            "name both `from` and `to`",
        ] {
            assert!(moves.contains(anchor), "{anchor}");
        }
        let tasks = read(guide("scheduled_tasks_guide").unwrap(), READERS[1]);
        let tasks = tasks["guide"].as_str().unwrap();
        assert!(tasks.contains("only when they asked you to"));
        assert!(tasks.contains("your own project's tasks"));
        let settings = read(guide("settings_guide").unwrap(), READERS[0]);
        let settings = settings["guide"].as_str().unwrap();
        assert!(settings.contains("Change one only when they asked you to"));
        assert!(settings.contains("read-only to you"));
    }

    /// Every guide is in the catalogue under its name, and so is every tool it names.
    #[test]
    fn every_guide_and_guided_tool_is_in_the_catalogue() {
        for guide in GUIDES {
            assert!(tool_by_name(SessionKind::Hub, false, guide.name).is_some());
            for tool in guide.tools {
                assert!(
                    tool_by_name(SessionKind::Hub, false, tool.name).is_some()
                        || tool_by_name(SessionKind::Project, false, tool.name).is_some(),
                    "{}",
                    tool.name
                );
            }
        }
    }
}
