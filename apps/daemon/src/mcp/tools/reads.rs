//! The reads every role has, with one scope: any session reads any session, and any workspace's
//! projects and archives, whichever its role. `get_session`, `list_sessions`, `list_projects`,
//! `list_workspaces` and `list_archived_sessions` are here; the other reads every role has
//! (`read_session_history`, `list_session_branches`, `list_agent_models`, `list_agents`) have
//! modules of their own. What a session may *do* to another is narrower, and is each write tool's
//! own rule (`resolve_owned_session`); reads are not limited to the caller's workspace, writes are.

use std::collections::HashMap;
use std::sync::Arc;

use anyhow::{anyhow, bail, Result};
use futures_util::future::BoxFuture;
use serde_json::{json, Map, Value};

use crate::mcp::lookup::{
    find_project_in, find_workspace, optional_bool, optional_count, optional_string, own_workspace,
    resolve_session, session_or_caller, workspace_projects,
};
use crate::mcp::views::{
    branch_names_of, describe_project, describe_session, describe_session_shown, owned_counts_of,
};
use crate::protocol::{Event, Project, Session, SessionKind, SessionStatus, Workspace};
use crate::records::{self, Locator, Resumability};
use crate::state::bindings::owned_count_of;
use crate::state::AppState;
use crate::text::escapes::strip_escapes;

use super::settings::refresh_git_status;

/// How much of a session's output `get_session` hands back when the caller names no length. Enough
/// to see what it is doing and how it got there, short of handing the caller a transcript to wade
/// through.
const DEFAULT_OUTPUT_TAIL: usize = 8 * 1024;

/// The most output `get_session` hands back, however much is asked for.
const MAX_OUTPUT_TAIL: usize = 64 * 1024;

/// How many archived sessions `list_archived_sessions` returns when the caller names no `limit`:
/// each comes with its whole description, so an unfiltered list of a long-lived install is not
/// handed over whole.
const DEFAULT_ARCHIVED_LIMIT: usize = 50;

/// The most `list_archived_sessions` returns, however much is asked for.
const MAX_ARCHIVED_LIMIT: usize = 200;

/// Every workspace's id and name, and which is the caller's own.
pub(in crate::mcp) fn list_workspaces(state: &Arc<AppState>, caller: &Session) -> Result<Value> {
    let workspaces: Vec<Value> = state
        .store
        .list_workspaces()?
        .iter()
        .map(|workspace| {
            json!({
                "workspace": workspace.id,
                "name": workspace.name,
                "yours": workspace.id == caller.workspace_id,
            })
        })
        .collect();
    Ok(json!({ "workspaces": workspaces }))
}

/// The caller's own workspace's projects with their running sessions, or, for another workspace named
/// by `workspace`, only what is needed to target one of its projects: each project's id, name,
/// description and tags. Reads reach any workspace; what a call changes stays in the caller's own.
///
/// `project` narrows either to the one project it names (an id, or a name that is unambiguous in
/// that workspace). `refresh` checks the git status of the projects listed first, and is refused for
/// another workspace, whose entries carry none.
pub(in crate::mcp) async fn list_projects(
    state: &Arc<AppState>,
    caller: &Session,
    arguments: &Map<String, Value>,
) -> Result<Value> {
    let workspace = match optional_string(arguments, "workspace") {
        Some(wanted) => find_workspace(state, &wanted)?,
        None => own_workspace(state, caller)?,
    };
    let mut projects = workspace_projects(state, &workspace.id)?;
    if let Some(wanted) = optional_string(arguments, "project") {
        let project = find_project_in(state, caller, Some(&workspace), &wanted)?;
        projects.retain(|listed| listed.id == project.id);
    }
    let refresh = optional_bool(arguments, "refresh")?.unwrap_or(false);
    if workspace.id != caller.workspace_id {
        if refresh {
            bail!(
                "`refresh` checks git status, which the projects of another workspace are listed \
                 without; it applies to your own workspace's projects only"
            );
        }
        let projects: Vec<Value> = projects
            .iter()
            .map(|project| {
                json!({
                    "project": project.id,
                    "name": project.name,
                    "description": project.description,
                    "tags": project.tags,
                })
            })
            .collect();
        return Ok(json!({ "workspace": workspace.id, "projects": projects }));
    }
    let refreshed = if refresh {
        Some(refresh_git_status(state, projects.clone()).await)
    } else {
        None
    };
    let sessions: Vec<Session> = state
        .store
        .list_sessions()?
        .into_iter()
        .filter(|session| {
            !session.status.has_no_process()
                && projects
                    .iter()
                    .any(|project| session.project_id.as_deref() == Some(&project.id))
        })
        .collect();
    let branches = branch_names_of(state, sessions.clone()).await?;
    let owned = owned_counts_of(state)?;
    let entries = projects
        .iter()
        .map(|project| {
            let live = sessions
                .iter()
                .filter(|session| session.project_id.as_deref() == Some(&project.id))
                .map(|session| describe_session(state, session, caller, &branches, &owned))
                .collect::<Result<Vec<Value>>>()?;
            let mut entry = describe_project(state, project)?;
            entry["sessions"] = json!(live);
            Ok(entry)
        })
        .collect::<Result<Vec<Value>>>()?;
    let mut answer = json!({ "workspace": caller.workspace_id, "projects": entries });
    if let Some(refreshed) = refreshed {
        answer["git_refresh"] = refreshed;
    }
    Ok(answer)
}

pub(in crate::mcp) async fn get_session(
    state: &Arc<AppState>,
    caller: &Session,
    arguments: &Map<String, Value>,
) -> Result<Value> {
    // Left out, the caller itself: the way a session learns its own Octoboard id and record.
    let target = session_or_caller(state, caller, arguments)?;
    session_details(state, target, Some(caller), arguments, None).await
}

/// The decisions that wait for the user, told to a caller acting for them, as the server of
/// such a caller knows them.
pub(in crate::mcp) trait Decisions: Send {
    fn summaries(&self) -> BoxFuture<'_, Result<Summaries>>;
    /// Whether `event` may change what waits for the session `session`.
    fn may_change(&self, event: &Event, session: &str) -> bool;
    /// Resolves when what waits changes without an event.
    fn changed(&mut self) -> BoxFuture<'_, ()>;
}

/// The waiting decisions by the session each waits for.
pub(in crate::mcp) struct Summaries {
    by_session: HashMap<String, Vec<Value>>,
    count: usize,
}

impl Summaries {
    /// From the whole list of them, as the server of such a caller gives it.
    pub(in crate::mcp) fn of_actions(actions: Vec<Value>) -> Self {
        let count = actions.len();
        let mut by_session: HashMap<String, Vec<Value>> = HashMap::new();
        for action in actions {
            if let Some(session) = action["session"].as_str() {
                by_session
                    .entry(session.to_owned())
                    .or_default()
                    .push(json!({
                        "action_id": action["action_id"],
                        "kind": action["kind"],
                        "title": action["title"],
                    }));
            }
        }
        Self { by_session, count }
    }

    pub(in crate::mcp) fn of(&self, session: &str) -> Value {
        json!(self.by_session.get(session).map_or(&[][..], Vec::as_slice))
    }

    /// How many wait in all, the ones no session is behind included.
    pub(in crate::mcp) fn count(&self) -> usize {
        self.count
    }
}

/// Snapshot the session fields that generate session upserts. Terminal bytes alone never wake a wait.
/// `actions` is what a caller acting for the user is told it can answer, which wakes it too.
fn revision(state: &AppState, target: &Session, actions: Option<&Summaries>) -> Result<String> {
    use sha2::{Digest, Sha256};
    // Freshly loaded maps can have a different iteration order without a change to the record.
    let mut record = serde_json::to_value(state.wire_session(target.clone()))?;
    if let Some(actions) = actions {
        record["pending_actions"] = actions.of(&target.id);
    }
    record.sort_all_objects();
    let bytes = serde_json::to_vec(&record)?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

/// The session once its revision is no longer `since`, or as it stands at the timeout, with its
/// revision and, with `decisions`, the ones it waits on the user for.
async fn changed_session(
    state: &Arc<AppState>,
    mut target: Session,
    since: Option<&str>,
    timeout: usize,
    mut decisions: Option<&mut dyn Decisions>,
) -> Result<(Session, String, Option<Summaries>)> {
    use tokio::sync::broadcast::error::RecvError;
    use tokio::time::{timeout_at, Duration, Instant};
    let Some(since) = since else {
        let actions = match &decisions {
            Some(decisions) => Some(decisions.summaries().await?),
            None => None,
        };
        let version = revision(state, &target, actions.as_ref())?;
        return Ok((target, version, actions));
    };
    let deadline = Instant::now() + Duration::from_secs(timeout as u64);
    // Subscribe before re-reading so a change between discovery and the wait cannot be lost.
    let mut events = state.subscribe();
    loop {
        target = state.session_record(&target.id)?;
        let actions = match &decisions {
            Some(decisions) => Some(decisions.summaries().await?),
            None => None,
        };
        let version = revision(state, &target, actions.as_ref())?;
        if version != since || Instant::now() >= deadline {
            return Ok((target, version, actions));
        }
        loop {
            if Instant::now() >= deadline {
                break;
            }
            let unannounced = async {
                match decisions.as_mut() {
                    Some(decisions) => decisions.changed().await,
                    None => std::future::pending().await,
                }
            };
            let event = tokio::select! {
                event = timeout_at(deadline, events.recv()) => event,
                () = unannounced => break,
            };
            match event {
                Ok(Ok(Event::SessionUpserted { session })) if session.id == target.id => break,
                Ok(Ok(Event::SessionDeleted { session })) if session == target.id => break,
                Ok(Ok(event))
                    if decisions
                        .as_ref()
                        .is_some_and(|decisions| decisions.may_change(&event, &target.id)) =>
                {
                    break
                }
                Ok(Ok(_)) => continue,
                Ok(Err(RecvError::Closed)) => bail!("the daemon stopped"),
                Ok(Err(RecvError::Lagged(_))) | Err(_) => break,
            }
        }
    }
}

pub(in crate::mcp) async fn session_details(
    state: &Arc<AppState>,
    target: Session,
    caller: Option<&Session>,
    arguments: &Map<String, Value>,
    decisions: Option<&mut dyn Decisions>,
) -> Result<Value> {
    // Refused outside the bounds rather than clamped, so a caller that asked for more than it can
    // have is not left believing it read it all.
    let tail = optional_count(arguments, "output_bytes", 1, MAX_OUTPUT_TAIL)?
        .unwrap_or(DEFAULT_OUTPUT_TAIL);
    let since = crate::mcp::lookup::optional_text(arguments, "since")?;
    let timeout = optional_count(arguments, "timeout_seconds", 1, 60)?.unwrap_or(20);
    let (target, version, actions) =
        changed_session(state, target, since.as_deref(), timeout, decisions).await?;
    let output = recent_output(state, &target.id, tail).await;
    let branches = branch_names_of(state, vec![target.clone()]).await?;
    let owned = owned_count_of(state, &target)?;
    let (mut description, status) =
        describe_session_shown(state, &target, caller, &branches, &owned)?;
    // Interrupted or archived: no process, and its conversation to be resumed.
    if status.has_no_process() {
        let resumable = resumable_of(state, vec![target.clone()]).await?;
        description["resumable"] = json!(resumable[&target.id]);
    }
    description["timed_out"] = json!(since.as_ref() == Some(&version));
    description["revision"] = json!(version);
    if let Some(actions) = actions {
        description["pending_actions"] = actions.of(&target.id);
        description["all_pending_actions"] = json!(actions.count());
    }
    description["recent_output"] = json!(output);
    description["processes"] = json!(processes_of(state, &target.id).await);
    match status {
        SessionStatus::WaitingUser if caller.is_some() => {
            description["note"] = json!(
                "This session is waiting for the user, not for you. Leave it be until they have \
                 answered."
            );
        }
        SessionStatus::Dormant => {
            description["note"] = json!(
                "The user is in this session's background-agents view, so it is not at its \
                 prompt: a message sent to it is held until they leave, and it cannot be \
                 interrupted. Leave it be."
            );
        }
        _ => {}
    }
    Ok(description)
}

/// The process trees the running process of the session `id` started that are still running,
/// as `transfer_processes` names them; none for a session with no process. Listed as a client's
/// request for them is, so a recent listing answers again. A failed read is none, rather than an
/// error that would take the rest of the answer down with it.
async fn processes_of(state: &Arc<AppState>, id: &str) -> Vec<crate::protocol::ProcessTree> {
    if !state.has_process(id) {
        return Vec::new();
    }
    let target = crate::protocol::ProcessTarget::Session {
        session_id: id.to_string(),
    };
    crate::coordinator::processes::list(state, target)
        .await
        .unwrap_or_default()
}

/// The last `tail` bytes of what a session has printed, readable. A running session's comes from
/// its ring buffer; one whose process has ended has the ring buffer's last contents kept, which is
/// what `GET /ws/term/:session` replays, so the same path is read here. `None` when nothing was
/// kept — no process of it has printed anything yet, it ended with the daemon killed outright
/// before the output could be kept, or a new process took it over and discarded the old output at
/// launch.
async fn recent_output(state: &Arc<AppState>, id: &str, tail: usize) -> Option<String> {
    if let Some(live) = state.live_session(id) {
        return Some(readable_output(&live.recent_output(tail)));
    }
    // A file read of up to the whole ring buffer, so not on a runtime worker.
    let state = state.clone();
    let id = id.to_string();
    // A failed read is no output rather than an error: it must not take the session's status and
    // ownership down with it.
    let saved = tokio::task::spawn_blocking(move || state.saved_output(&id))
        .await
        .unwrap_or(None);
    saved.map(|output| {
        let from = output.len().saturating_sub(tail);
        readable_output(&output[from..])
    })
}

/// For each of `sessions`, whether the agent still holds its conversation, from the agent's own
/// records in the way `resume_session` reads them, though through the default [`Locator`] rather
/// than a launch's environment: `Some(true)` when it does (and for a session with no conversation,
/// which relaunches into a fresh one), `Some(false)` when it is proven gone, so that
/// `resume_session` refuses it, and `None` when that cannot be told, which `resume_session` lets
/// through. Looks through the account's records directories, so it runs on the blocking pool.
async fn resumable_of(
    state: &Arc<AppState>,
    sessions: Vec<Session>,
) -> Result<HashMap<String, Option<bool>>> {
    let state = Arc::clone(state);
    Ok(tokio::task::spawn_blocking(move || {
        let locator = Locator::default()
            .with_store(&state.store)
            .with_witnesses(&state.record_witnesses);
        sessions
            .into_iter()
            .map(|session| {
                let resumable = match records::resumability(&locator, &session) {
                    Resumability::Resumable => Some(true),
                    Resumability::Unresumable => Some(false),
                    Resumability::Unknown => None,
                };
                (session.id, resumable)
            })
            .collect()
    })
    .await?)
}

/// The `workspace`, `project`, `owner`, `yours`, `kind` and `branch` filters `list_sessions` and
/// `list_archived_sessions` share, resolved once from the call's arguments. Each given one must
/// hold, so they combine as AND; one that names nothing is refused rather than read as a filter
/// that matches nothing. `branch` is matched against the branches a session is responsible for,
/// which are read apart from the store's sessions, so [`SessionFilters::matches`] leaves it to the
/// caller.
struct SessionFilters {
    workspace: Option<Workspace>,
    project: Option<Project>,
    owner: Option<Session>,
    kind: Option<SessionKind>,
    branch: Option<String>,
    /// Whether the sessions kept are the caller's own (`true`) or not (`false`); both when left
    /// out.
    yours: Option<bool>,
}

impl SessionFilters {
    /// A `project` named beside a `workspace` is looked for in that workspace.
    fn parse(
        state: &Arc<AppState>,
        caller: Option<&Session>,
        arguments: &Map<String, Value>,
    ) -> Result<Self> {
        let workspace = optional_string(arguments, "workspace")
            .map(|wanted| find_workspace(state, &wanted))
            .transpose()?;
        let project = optional_string(arguments, "project")
            .map(|wanted| match caller {
                Some(caller) => find_project_in(state, caller, workspace.as_ref(), &wanted),
                None => Ok(state.store.require_project(&wanted)?),
            })
            .transpose()?;
        let owner = optional_string(arguments, "owner")
            .map(|wanted| resolve_session(state, &wanted))
            .transpose()?;
        let kind = match optional_string(arguments, "kind").as_deref() {
            None => None,
            Some("hub") => Some(SessionKind::Hub),
            Some("project") => Some(SessionKind::Project),
            Some(other) => bail!("`kind` must be `hub` or `project`, not `{other}`"),
        };
        if project.is_some() && kind == Some(SessionKind::Hub) {
            bail!("`kind: hub` and `project` cannot both hold: a hub session is in no project");
        }
        Ok(Self {
            workspace,
            project,
            owner,
            kind,
            branch: optional_string(arguments, "branch"),
            yours: optional_bool(arguments, "yours")?,
        })
    }

    /// Whether `session` passes the filters, with `yours` judged against `caller`.
    fn matches(&self, session: &Session, caller: Option<&Session>) -> bool {
        self.workspace
            .as_ref()
            .is_none_or(|workspace| session.workspace_id == workspace.id)
            && self
                .project
                .as_ref()
                .is_none_or(|project| session.project_id.as_deref() == Some(&project.id))
            && self
                .owner
                .as_ref()
                .is_none_or(|owner| session.bound_to.as_deref() == Some(&owner.id))
            && self.kind.is_none_or(|kind| session.kind == kind)
            && self.yours.is_none_or(|yours| {
                caller.is_some_and(|c| session.bound_to.as_deref() == Some(&c.id)) == yours
            })
    }

    /// Keeps of `sessions` those responsible for the `branch` filter's branch, when there is one,
    /// and returns the names of the branches each is responsible for.
    async fn retain_responsible(
        &self,
        state: &Arc<AppState>,
        sessions: &mut Vec<Session>,
    ) -> Result<HashMap<String, Vec<String>>> {
        let branches = branch_names_of(state, sessions.clone()).await?;
        if let Some(wanted) = &self.branch {
            sessions.retain(|session| {
                branches
                    .get(&session.id)
                    .is_some_and(|names| names.contains(wanted))
            });
        }
        Ok(branches)
    }
}

/// The archived sessions of any workspace, for any role: reads are not limited to the caller's
/// workspace, as the writes on them are.
///
/// `workspace`, `project`, `owner`, `yours`, `kind` and `branch` narrow the list; each given one must
/// hold, so they combine as AND. A `workspace`, `project` or `owner` that names nothing is refused
/// rather than read as a filter that matches nothing, as is a `kind` of hub sessions beside a
/// `project`, which holds only project sessions. With `check_resumable` each session carries
/// `resumable` ([`resumable_of`]), left off by default because it looks through the agents' record
/// directories once per session. The newest archived come first and at most
/// `limit` are described; `total` counts all that match, and `older` those that match and come
/// after the page, which `before` reaches: the `next` the previous page answered with, a position
/// in the order ([`archive_cursor`]) rather than a session, so it holds whatever has become of the
/// session it was taken from.
pub(in crate::mcp) async fn list_archived_sessions(
    state: &Arc<AppState>,
    caller: Option<&Session>,
    arguments: &Map<String, Value>,
) -> Result<Value> {
    let filters = SessionFilters::parse(state, caller, arguments)?;
    let check_resumable = optional_bool(arguments, "check_resumable")?.unwrap_or(false);
    let limit = optional_count(arguments, "limit", 1, MAX_ARCHIVED_LIMIT)?
        .unwrap_or(DEFAULT_ARCHIVED_LIMIT);
    let before = optional_string(arguments, "before")
        .map(|wanted| {
            parse_archive_cursor(&wanted).ok_or_else(|| {
                anyhow!(
                    "`before` is not a cursor: pass the `next` of the previous answer unchanged, \
                     or leave `before` out to start from the newest"
                )
            })
        })
        .transpose()?;
    let mut archived: Vec<Session> = state
        .store
        .list_sessions()?
        .into_iter()
        .filter(|session| session.status == SessionStatus::Archived)
        .filter(|session| filters.matches(session, caller))
        .collect();
    // The branches of the whole archive that matches, not of a page: `total` counts what the
    // `branch` filter keeps.
    let wide = if filters.branch.is_some() {
        Some(filters.retain_responsible(state, &mut archived).await?)
    } else {
        None
    };
    archived.sort_by(archived_order);
    let total = archived.len();
    // The cursor is a position in the order, not a session, so sessions archived, reopened or
    // deleted between two calls move nothing that was already read.
    if let Some((ended_at, id)) = &before {
        archived.retain(|session| {
            archived_position(session.ended_at, &session.id, *ended_at, id).is_gt()
        });
    }
    let older = archived.len().saturating_sub(limit);
    archived.truncate(limit);
    let next = (older > 0)
        .then(|| archived.last().map(archive_cursor))
        .flatten();
    let branches = match wide {
        Some(branches) => branches,
        None => branch_names_of(state, archived.clone()).await?,
    };
    let owned = owned_counts_of(state)?;
    let resumable = if check_resumable {
        Some(resumable_of(state, archived.clone()).await?)
    } else {
        None
    };
    let sessions = archived
        .iter()
        .map(|session| {
            let mut description =
                describe_session_shown(state, session, caller, &branches, &owned)?.0;
            if let Some(resumable) = &resumable {
                description["resumable"] = json!(resumable[&session.id]);
            }
            Ok(description)
        })
        .collect::<Result<Vec<Value>>>()?;
    Ok(json!({ "sessions": sessions, "total": total, "older": older, "next": next }))
}

/// The order of the archive: newest archived first (`ended_at` is when it was archived). The id
/// breaks a tie so the order does not move between calls.
fn archived_order(a: &Session, b: &Session) -> std::cmp::Ordering {
    archived_position(a.ended_at, &a.id, b.ended_at, &b.id)
}

/// [`archived_order`] on the two keys it goes by.
fn archived_position(
    a_ended_at: Option<i64>,
    a_id: &str,
    b_ended_at: Option<i64>,
    b_id: &str,
) -> std::cmp::Ordering {
    b_ended_at.cmp(&a_ended_at).then_with(|| a_id.cmp(b_id))
}

/// The position of `session` in the archive's order as a token: its `ended_at` (`-` for none), a
/// colon, and its id. Callers pass it back as `before` without reading into it.
fn archive_cursor(session: &Session) -> String {
    let ended_at = session
        .ended_at
        .map_or_else(|| "-".to_string(), |at| at.to_string());
    format!("{ended_at}:{}", session.id)
}

/// The `ended_at` and id [`archive_cursor`] made `token` of, `None` for a token it did not make.
fn parse_archive_cursor(token: &str) -> Option<(Option<i64>, String)> {
    let (ended_at, id) = token.split_once(':')?;
    let ended_at = match ended_at {
        "-" => None,
        digits => Some(digits.parse().ok()?),
    };
    (!id.is_empty()).then(|| (ended_at, id.to_string()))
}

/// The session `id` as `list_sessions` describes it to a caller that is no session.
pub(in crate::mcp) async fn described_session(state: &Arc<AppState>, id: &str) -> Result<Value> {
    let session = state.session_record(id)?;
    let branches = branch_names_of(state, vec![session.clone()]).await?;
    let owned = owned_counts_of(state)?;
    Ok(describe_session_shown(state, &session, None, &branches, &owned)?.0)
}

/// Every running session but the caller (one a sharing change is restarting included), in every
/// workspace and project, hub sessions included: information may go to any of them, and an
/// owner to hand a session to or bind to is one of them. `status` widens or changes that to the
/// interrupted sessions, which have no process but are resumable; archived ones are
/// `list_archived_sessions`'s.
///
/// `workspace`, `project`, `owner`, `yours`, `kind` and `branch` narrow the list; each given one must
/// hold, so they combine as AND.
pub(in crate::mcp) async fn list_sessions(
    state: &Arc<AppState>,
    caller: Option<&Session>,
    arguments: &Map<String, Value>,
) -> Result<Value> {
    let filters = SessionFilters::parse(state, caller, arguments)?;
    let (live, interrupted) = match optional_string(arguments, "status").as_deref() {
        None | Some("live") => (true, false),
        Some("interrupted") => (false, true),
        Some("any") => (true, true),
        Some(other) => bail!("`status` must be `live`, `interrupted` or `any`, not `{other}`"),
    };
    let mut running: Vec<Session> = state
        .store
        .list_sessions()?
        .into_iter()
        .filter(|session| {
            caller.is_none_or(|c| session.id != c.id)
                && match state.shown_status(session) {
                    SessionStatus::Archived => false,
                    SessionStatus::Interrupted => interrupted,
                    _ => live,
                }
        })
        .filter(|session| filters.matches(session, caller))
        .collect();
    let branches = filters.retain_responsible(state, &mut running).await?;
    let owned = owned_counts_of(state)?;
    let sessions = running
        .iter()
        .map(|session| {
            let mut description =
                describe_session_shown(state, session, caller, &branches, &owned)?.0;
            if let Some(caller) = caller {
                description["your_owner"] = json!(caller.bound_to.as_deref() == Some(&session.id));
            }
            Ok(description)
        })
        .collect::<Result<Vec<Value>>>()?;
    Ok(match caller {
        Some(caller) => json!({ "your_owner": caller.bound_to, "sessions": sessions }),
        None => json!({ "sessions": sessions }),
    })
}

/// Makes raw PTY output readable: escape sequences and the cursor-control bytes an agent's
/// renderer emits by the thousand carry no information once the frames are gone, and left in they
/// are most of what the hub session would be reading.
fn readable_output(bytes: &[u8]) -> String {
    let text = strip_escapes(&String::from_utf8_lossy(bytes));
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '\n' | '\t' => out.push(ch),
            '\r' => {}
            ch if (ch as u32) < 0x20 || ch as u32 == 0x7f => {}
            ch => out.push(ch),
        }
    }
    // Carriage-return redrawing leaves runs of blank lines behind once the escapes are gone.
    let mut collapsed = String::with_capacity(out.len());
    let mut blanks = 0;
    for line in out.lines() {
        if line.trim().is_empty() {
            blanks += 1;
            if blanks > 1 {
                continue;
            }
        } else {
            blanks = 0;
        }
        collapsed.push_str(line.trim_end());
        collapsed.push('\n');
    }
    collapsed
}

#[cfg(test)]
mod tests;
