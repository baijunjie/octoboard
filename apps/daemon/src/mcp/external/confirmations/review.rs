//! Which calls need a confirmation, and what each says. The rule for which is the window's own:
//! what it asks about is asked here, and what it does at once is done at once.

use std::collections::BTreeSet;
use std::sync::Arc;

use anyhow::{bail, Result};
use serde_json::{json, Map, Value};

use super::survey::{check_keep, GoesOn, Survey};
use crate::coordinator::launch::LaunchEdit;
use crate::coordinator::{self, memory};
use crate::protocol::{
    Account, Event, MemoryScope, Origin, RequestBody, Session, SessionBranchTarget, SessionStatus,
};
use crate::state::bindings::team;
use crate::state::AppState;

/// What a call would do, as the user is to be told before they decide.
pub(in crate::mcp::external) struct Review {
    /// What the call acts on, by which a repeated call replaces its earlier confirmation.
    pub subject: String,
    pub session: Option<String>,
    pub title: String,
    pub effect: String,
    pub details: Value,
    /// The arguments the caller can still change, each with its present value and its risk.
    pub options: Vec<Value>,
    pub confirm_label: &'static str,
    pub destructive: bool,
    /// Everything the call would reach. A later review with a fact this one lacks is asked again.
    pub facts: BTreeSet<String>,
    /// The caller's arguments, which the call is carried out with.
    pub arguments: Map<String, Value>,
    /// The token a removal that trashes a folder is confirmed with, which no caller gives.
    pub inspection: Option<String>,
    /// The directory a project's removal showed, which it is refused elsewhere than at.
    pub expected_path: Option<String>,
}

impl Review {
    /// Completes the request the arguments make with what the review found for it.
    pub(super) fn supply(&self, body: &mut RequestBody) {
        if let RequestBody::DeleteProject {
            inspection,
            expected_path,
            ..
        } = body
        {
            inspection.clone_from(&self.inspection);
            expected_path.clone_from(&self.expected_path);
        }
    }
}

/// The settings that let an agent's request go through without the user, which an application
/// acting for them could otherwise switch on unseen.
const AUTO_APPROVE: &str = "auto_approve_";

fn option(argument: &str, value: impl serde::Serialize, risk: &str) -> Value {
    json!({"argument": argument, "value": value, "effect": risk})
}

fn unarchived(sessions: Vec<Session>) -> Vec<Session> {
    sessions
        .into_iter()
        .filter(|session| session.status != SessionStatus::Archived)
        .collect()
}

/// `session` and the unarchived sessions below it, which its end reaches.
fn with_team(state: &Arc<AppState>, session: &Session) -> Result<Vec<Session>> {
    let mut sessions = vec![session.clone()];
    sessions.extend(unarchived(team(state, session)?));
    Ok(sessions)
}

/// The confirmation the call needs, `None` when it needs none. An argument that names nothing, or
/// that does not read, is refused here as the call itself would refuse it.
pub(in crate::mcp::external) async fn review(
    state: &Arc<AppState>,
    tool: &str,
    arguments: &Map<String, Value>,
) -> Result<Option<Review>> {
    if !needs_review(tool) {
        return Ok(None);
    }
    let found = match crate::mcp::external::tools::body(tool, arguments)? {
        RequestBody::ArchiveSession {
            session,
            force_remove,
            keep_process_ids,
            ..
        } => archive_session(state, &session, &force_remove, &keep_process_ids, arguments).await?,
        RequestBody::DeleteSession {
            session,
            only_if_unused,
            trash_agent_records,
            force_remove,
            ..
        } => {
            delete_session(
                state,
                &session,
                only_if_unused,
                trash_agent_records,
                &force_remove,
                arguments,
            )
            .await?
        }
        RequestBody::DeleteProject {
            project,
            stop_sessions,
            trash_directory,
            force_remove,
            delete_memory,
            ..
        } => {
            delete_project(
                state,
                &project,
                stop_sessions,
                trash_directory,
                &force_remove,
                delete_memory,
                arguments,
            )
            .await?
        }
        RequestBody::DeleteWorkspace { workspace } => delete_workspace(state, &workspace).await?,
        RequestBody::SwitchSessionAccount {
            session, account, ..
        } => switch_session_account(state, &session, account).await?,
        RequestBody::HandoffSession {
            session,
            agent,
            account,
            model,
            effort,
            compatibility,
            terminal_appearance,
        } => {
            let request = coordinator::handoff::Handoff {
                session,
                agent,
                account,
                model,
                effort,
                compatibility: compatibility.unwrap_or_default(),
                title: None,
                note: None,
                asked_by: None,
                terminal_appearance,
            };
            handoff_session(state, request).await?
        }
        RequestBody::BindSession { session, owner } => bind_session(state, &session, &owner)?,
        RequestBody::ReleaseSession { session } => release_session(state, &session)?,
        RequestBody::SetSessionModel {
            session,
            model,
            effort,
            compatibility,
            ..
        } => {
            let edit = LaunchEdit {
                model,
                effort,
                compatibility: compatibility.unwrap_or_default(),
            };
            set_session_model(state, &session, edit).await?
        }
        RequestBody::OpenSession {
            workspace_id,
            project_id,
            agent,
            account,
            model,
            effort,
            compatibility,
            task,
            title: name,
            default_title,
            bound_to,
            resume_agent_session_id,
            terminal_appearance,
        } => {
            let request = coordinator::open::OpenRequest {
                default_title,
                workspace_id,
                project_id,
                agent,
                account,
                model,
                effort,
                compatibility: compatibility.unwrap_or_default(),
                task,
                title: name,
                origin: Origin::User,
                bound_to,
                resume_agent_session_id,
                session_id: None,
                terminal_appearance,
            };
            open_session(state, &request, arguments)?
        }
        RequestBody::ResumeSession { session, .. } => resume_session(state, &session)?,
        RequestBody::DeleteScheduledTask { task } => delete_scheduled_task(state, &task)?,
        RequestBody::DeleteMemory {
            workspace,
            project,
            memory: id,
        } => delete_memory(state, workspace, project, id)?,
        RequestBody::DeleteExtension { extension } => delete_extension(state, &extension)?,
        RequestBody::RemoveExtensionMarketplace { marketplace } => {
            remove_marketplace(state, &marketplace)?
        }
        RequestBody::UpdateSettings { .. } => enable_auto_approval(state, arguments)?,
        _ => bail!("this operation has no confirmation"),
    };
    Ok(found.map(|found| Review {
        subject: found.subject,
        session: found.session,
        title: found.title,
        effect: found.effect,
        details: Value::Object(found.survey.details),
        options: found.options,
        confirm_label: found.confirm_label,
        destructive: found.destructive,
        facts: found.survey.facts,
        arguments: arguments.clone(),
        inspection: found.inspection,
        expected_path: found.expected_path,
    }))
}

/// What the review of one operation finds, of which [`review`] makes its [`Review`].
#[derive(Default)]
struct Found {
    subject: String,
    session: Option<String>,
    title: String,
    effect: String,
    survey: Survey,
    options: Vec<Value>,
    confirm_label: &'static str,
    destructive: bool,
    inspection: Option<String>,
    expected_path: Option<String>,
}

async fn archive_session(
    state: &Arc<AppState>,
    session: &str,
    force_remove: &[SessionBranchTarget],
    keep_process_ids: &[String],
    arguments: &Map<String, Value>,
) -> Result<Option<Found>> {
    let mut survey = Survey::default();
    let mut options = Vec::new();
    let session = state.session_record(session)?;
    coordinator::lifecycle::ensure_group_unlocked(state, &session.id)?;
    let sessions = with_team(state, &session)?;
    check_keep(state, &sessions, keep_process_ids).await?;
    survey.sessions(state, &sessions)?;
    survey
        .work(state, &sessions, force_remove, keep_process_ids)
        .await;
    if !survey.at_stake && sessions.len() == 1 {
        return Ok(None);
    }
    options.push(option(
        "force_remove",
        arguments.get("force_remove").unwrap_or(&json!([])),
        "Also removes the listed branches and worktrees marked needs_force_remove, with \
         their uncommitted or unmerged work. That work cannot be recovered. Name each as \
         it is listed.",
    ));
    options.push(option(
        "keep_processes",
        keep_process_ids,
        "Keeps the named processes running, where can_be_kept is true. The others stop.",
    ));
    Ok(Some(Found {
        title: format!("Archive the session \"{}\"?", session.title),
        effect: "Ends the sessions listed, with their work in progress, background tasks \
              and queued messages. An archived session can be resumed later."
            .to_owned(),
        confirm_label: "Archive",
        destructive: true,
        subject: session.id.clone(),
        session: Some(session.id),
        survey,
        options,
        ..Found::default()
    }))
}

async fn delete_session(
    state: &Arc<AppState>,
    session: &str,
    only_if_unused: bool,
    trash_agent_records: bool,
    force_remove: &[SessionBranchTarget],
    arguments: &Map<String, Value>,
) -> Result<Option<Found>> {
    let mut survey = Survey::default();
    let mut options = Vec::new();
    let session = state.session_record(session)?;
    let going = coordinator::lifecycle::check_deletable(state, &session.id, only_if_unused)?;
    let sessions = going.gone;
    show_orphaned(&mut survey, &going.orphaned);
    survey.sessions(state, &sessions)?;
    survey.work(state, &sessions, force_remove, &[]).await;
    if only_if_unused && !survey.at_stake {
        return Ok(None);
    }
    options.push(option(
        "trash_agent_records",
        trash_agent_records,
        "Also removes the agent's own records of these conversations. Files go to the \
         Trash, records in a database are deleted for good.",
    ));
    options.push(option(
        "force_remove",
        arguments.get("force_remove").unwrap_or(&json!([])),
        "Also removes the listed branches and worktrees marked needs_force_remove, with \
         their uncommitted or unmerged work.",
    ));
    Ok(Some(Found {
        title: format!("Delete the session \"{}\"?", session.title),
        effect: "Deletes the sessions listed for good. The project's files are kept.".into(),
        confirm_label: "Delete",
        destructive: true,
        subject: session.id.clone(),
        session: Some(session.id),
        survey,
        options,
        ..Found::default()
    }))
}

async fn delete_project(
    state: &Arc<AppState>,
    project: &str,
    stop_sessions: bool,
    trash_directory: bool,
    force_remove: &[SessionBranchTarget],
    delete_memory: bool,
    arguments: &Map<String, Value>,
) -> Result<Option<Found>> {
    let mut survey = Survey::default();
    let mut options = Vec::new();
    let mut inspection = None;
    let project = state.store.require_project(project)?;
    coordinator::projects::check_deletion(state, &project, stop_sessions, delete_memory)?;
    let sessions: Vec<Session> = state
        .store
        .list_sessions()?
        .into_iter()
        .filter(|session| session.project_id.as_deref() == Some(&project.id))
        .collect();
    survey.sessions(state, &sessions)?;
    let mut processes = match super::survey::inspect(state, &sessions).await {
        Ok((_, processes)) => processes,
        Err(err) => {
            tracing::warn!(%err, "inspecting a project's sessions failed");
            survey.facts.insert("uninspected".to_owned());
            survey.show(
                "not_inspected",
                json!("The processes of the project's sessions could not be read."),
            );
            Vec::new()
        }
    };
    processes.extend(coordinator::processes::project_processes(state, &project).await?);
    survey.processes(&processes, |_| false);
    survey.show("directory", json!(project.path));
    survey.facts.insert(format!("directory:{}", project.path));
    let expected_path = Some(project.path.clone());
    if trash_directory {
        // Refused here when the folder cannot go, before the user is asked about it.
        let request = RequestBody::InspectProjectRemoval {
            project: project.id.clone(),
        };
        let Some(Event::ProjectRemovalInspected {
            items,
            inspection: token,
            ..
        }) = Box::pin(coordinator::handle_for_connector(state, request)).await?
        else {
            bail!("the inspection gave no answer");
        };
        survey.removal_branches(&items, force_remove);
        inspection = token;
    }
    let scope = memory::place_of(&project);
    let entries = state.store.memory_index(&scope)?;
    if delete_memory {
        show_memories(&mut survey, &entries);
    } else if !entries.is_empty() {
        survey.show("memory_entries_kept", json!(entries.len()));
    }
    let tasks = task_names(state, |task| task.project_id.as_ref() == Some(&project.id))?;
    show_tasks(&mut survey, &tasks);
    options.push(option(
        "stop_sessions",
        stop_sessions,
        "Ends the project's running sessions first. Without it the removal is refused \
         while any is running.",
    ));
    options.push(option(
        "trash_directory",
        trash_directory,
        "Also moves the project's folder to the Trash, uncommitted work included, with \
         its linked worktrees. Without it every file stays.",
    ));
    options.push(option(
        "force_remove",
        arguments.get("force_remove").unwrap_or(&json!([])),
        "With trash_directory, also removes the branches and locked worktrees named. See \
         inspect_project_removal for the list.",
    ));
    options.push(option(
        "delete_memory",
        delete_memory,
        "Also deletes the project's memory for good.",
    ));
    Ok(Some(Found {
        title: format!("Remove the project \"{}\"?", project.name),
        effect: if trash_directory {
            "Removes the project and its sessions, and moves its folder to the Trash."
        } else {
            "Removes the project and its sessions from Octoboard. Its folder stays."
        }
        .to_owned(),
        confirm_label: "Remove",
        destructive: true,
        subject: project.id,
        survey,
        options,
        inspection,
        expected_path,
        ..Found::default()
    }))
}

async fn delete_workspace(state: &Arc<AppState>, workspace: &str) -> Result<Option<Found>> {
    let mut survey = Survey::default();
    let workspace = coordinator::workspaces::check_deletion(state, workspace)?;
    let sessions: Vec<Session> = state
        .store
        .list_sessions()?
        .into_iter()
        .filter(|session| session.workspace_id == workspace.id)
        .collect();
    survey.sessions(state, &sessions)?;
    let mut processes = Vec::new();
    let mut projects = Vec::new();
    for project in state.store.list_projects()? {
        if project.workspace_id != workspace.id {
            continue;
        }
        survey.facts.insert(format!("project:{}", project.id));
        processes.extend(coordinator::processes::project_processes(state, &project).await?);
        projects.push(json!({
            "project": project.id, "name": project.name, "directory": project.path,
        }));
    }
    survey.show("projects", json!(projects));
    survey.processes(&processes, |_| false);
    let scope = MemoryScope::Workspace {
        workspace_id: workspace.id.clone(),
    };
    let entries = state.store.memory_index(&scope)?;
    show_memories(&mut survey, &entries);
    let tasks = task_names(state, |task| task.workspace_id == workspace.id)?;
    show_tasks(&mut survey, &tasks);
    Ok(Some(Found {
        title: format!("Delete the workspace \"{}\"?", workspace.name),
        effect: "Deletes the workspace with its projects, sessions, scheduled tasks and \
              memory. The projects' folders stay. Refused while one of its sessions is \
              running."
            .to_owned(),
        confirm_label: "Delete",
        destructive: true,
        subject: workspace.id,
        survey,
        ..Found::default()
    }))
}

async fn switch_session_account(
    state: &Arc<AppState>,
    session: &str,
    account: Option<Option<String>>,
) -> Result<Option<Found>> {
    let mut survey = Survey::default();
    let session = state.session_record(session)?;
    crate::state::refusals::refuse_if_archived(&session)?;
    state.refuse_if_claimed(&session.id)?;
    let (account, _) = coordinator::account_switch::check_switch_target(
        state,
        &session,
        account.flatten(),
        false,
        coordinator::accounts::AccountGate::SignedIn,
    )?;
    survey.goes_on(state, &session, GoesOn::Relaunched).await?;
    let name = |id: Option<&str>| state.store.account_display_name(session.agent, id);
    survey.show("from_account", json!(name(session.account_id.as_deref())?));
    let to = name(account.as_deref())?;
    survey.show("to_account", json!(to));
    show_unfinished_sharing(state, &mut survey, account.as_deref())?;
    Ok(Some(Found {
        title: format!("Switch the session \"{}\" to {to}?", session.title),
        effect: "Restarts the session's process under the new account, resuming its \
              conversation, a copy of which stays with the current account. Background \
              tasks and a prompt being shown end; a turn cut off is continued. Queued \
              messages stay, and the processes it started are carried over."
            .to_owned(),
        confirm_label: "Switch",
        destructive: false,
        subject: session.id.clone(),
        session: Some(session.id),
        survey,
        ..Found::default()
    }))
}

async fn handoff_session(
    state: &Arc<AppState>,
    request: coordinator::handoff::Handoff,
) -> Result<Option<Found>> {
    let mut survey = Survey::default();
    state.refuse_if_claimed(&request.session)?;
    let session = state.session_record(&request.session)?;
    let agent = request.agent;
    let open = coordinator::handoff::receiving_request(state, &session, &request, None);
    let account = coordinator::handoff::check_handoff(state, &session, &open).await?;
    let branches = survey.goes_on(state, &session, GoesOn::Replaced).await?;
    survey.show("to_agent", json!(agent));
    show_unfinished_sharing(state, &mut survey, account.as_deref())?;
    show_moving(state, &mut survey, &session, branches)?;
    Ok(Some(Found {
        title: format!("Hand off the session \"{}\"?", session.title),
        effect: "A new session of the agent named takes this session's place, and this \
              session is archived. The conversation does not carry over: the new session \
              starts by reading a record of it. Background tasks end. Messages on its \
              composer queue are discarded, as are waiting ones that cannot be forwarded \
              as text, such as images and slash commands; the other messages waiting to \
              be delivered to it, the processes it started, its branches, the sessions it \
              owns and its owner go to the new session."
            .to_owned(),
        confirm_label: "Hand off",
        destructive: false,
        subject: session.id.clone(),
        session: Some(session.id),
        survey,
        ..Found::default()
    }))
}

fn bind_session(state: &Arc<AppState>, session: &str, owner: &str) -> Result<Option<Found>> {
    let mut survey = Survey::default();
    coordinator::bindings::refuse_if_claimed(state, session)?;
    let session = state.session_record(session)?;
    let owner = coordinator::bindings::check_binding(state, &session, owner)?;
    survey.standing(&session);
    survey.facts.insert(format!("owner:{}", owner.id));
    survey.show("owner", shown_owner(&owner));
    Ok(Some(Found {
        title: format!(
            "Bind the session \"{}\" to \"{}\"?",
            session.title, owner.title
        ),
        effect: "The session takes instructions from the owner and reports to it. Under a \
              project session it can no longer start or manage sessions, and its report \
              pages are withdrawn. Nothing of it ends."
            .to_owned(),
        confirm_label: "Bind",
        destructive: false,
        subject: session.id.clone(),
        session: Some(session.id),
        survey,
        ..Found::default()
    }))
}

fn release_session(state: &Arc<AppState>, session: &str) -> Result<Option<Found>> {
    let mut survey = Survey::default();
    coordinator::bindings::refuse_if_claimed(state, session)?;
    let session = state.session_record(session)?;
    let owner = coordinator::bindings::check_release(state, &session, None)?;
    let owner = state.session_record(owner)?;
    survey.standing(&session);
    survey.facts.insert(format!("owner:{}", owner.id));
    survey.show("owner", shown_owner(&owner));
    Ok(Some(Found {
        title: format!("Unbind the session \"{}\"?", session.title),
        effect: "The session no longer reports to its owner or takes instructions from it. \
              It keeps running on its own, with its branches and the sessions it owns."
            .to_owned(),
        confirm_label: "Unbind",
        destructive: false,
        subject: session.id.clone(),
        session: Some(session.id),
        survey,
        ..Found::default()
    }))
}

async fn set_session_model(
    state: &Arc<AppState>,
    session: &str,
    edit: LaunchEdit,
) -> Result<Option<Found>> {
    let mut survey = Survey::default();
    let restarted = coordinator::model_change::restarted_by_change(state, session, edit).await?;
    let Some(session) = restarted else {
        return Ok(None);
    };
    survey.goes_on(state, &session, GoesOn::Relaunched).await?;
    Ok(Some(Found {
        title: format!(
            "Restart the session \"{}\" to change its model settings?",
            session.title
        ),
        effect: "Ends the session's process and starts it again on the new settings, \
              resuming its conversation. Background tasks and a prompt being shown end; a \
              turn cut off is continued. Queued messages stay, and the processes it \
              started are carried over."
            .to_owned(),
        confirm_label: "Restart",
        destructive: false,
        subject: session.id.clone(),
        session: Some(session.id),
        survey,
        ..Found::default()
    }))
}

fn open_session(
    state: &Arc<AppState>,
    request: &coordinator::open::OpenRequest,
    arguments: &Map<String, Value>,
) -> Result<Option<Found>> {
    let mut survey = Survey::default();
    let account = coordinator::open::account_to_open(state, request)?;
    let Some(account) = unfinished_sharing(state, account.as_deref())? else {
        return Ok(None);
    };
    show_unfinished_sharing(state, &mut survey, Some(&account.id))?;
    Ok(Some(Found {
        title: format!("Open a session on the account {}?", account.name),
        effect: UNFINISHED_SHARING.to_owned(),
        confirm_label: "Open",
        destructive: false,
        // Each open is a session of its own; only the same call again replaces its question.
        subject: serde_json::to_string(arguments)?,
        survey,
        ..Found::default()
    }))
}

fn resume_session(state: &Arc<AppState>, session: &str) -> Result<Option<Found>> {
    let mut survey = Survey::default();
    let session = state.session_record(session)?;
    // One with a process is refused by the call itself.
    if !session.status.has_no_process() {
        return Ok(None);
    }
    let Some(account) = unfinished_sharing(state, session.account_id.as_deref())? else {
        return Ok(None);
    };
    survey.standing(&session);
    state.refuse_if_claimed(&session.id)?;
    show_unfinished_sharing(state, &mut survey, Some(&account.id))?;
    Ok(Some(Found {
        title: format!(
            "Resume the session \"{}\" on the account {}?",
            session.title, account.name
        ),
        effect: UNFINISHED_SHARING.to_owned(),
        confirm_label: "Resume",
        destructive: false,
        subject: session.id.clone(),
        session: Some(session.id),
        survey,
        ..Found::default()
    }))
}

fn delete_scheduled_task(state: &Arc<AppState>, task: &str) -> Result<Option<Found>> {
    let mut survey = Survey::default();
    let task = state.store.require_scheduled_task(task)?;
    survey.show("prompt", json!(task.prompt));
    survey.show("schedule", json!(task.schedule));
    survey.show("enabled", json!(task.enabled));
    survey.facts.insert(format!("task:{}", task.updated_at));
    Ok(Some(Found {
        title: "Delete the scheduled task?".to_owned(),
        effect: "It does not run again. Sessions it already started stay as they are.".into(),
        confirm_label: "Delete",
        destructive: true,
        subject: task.id,
        survey,
        ..Found::default()
    }))
}

fn delete_memory(
    state: &Arc<AppState>,
    workspace: Option<String>,
    project: Option<String>,
    id: String,
) -> Result<Option<Found>> {
    let mut survey = Survey::default();
    let scope = memory::requests::scope(state, workspace, project)?;
    let entries: Vec<_> = state
        .store
        .memory_index(&scope)?
        .into_iter()
        .filter(|entry| entry.id == id)
        .collect();
    // Gone already: the call itself says so.
    if entries.is_empty() {
        return Ok(None);
    }
    show_memories(&mut survey, &entries);
    Ok(Some(Found {
        title: "Delete the memory entry?".to_owned(),
        effect: "Later sessions no longer see it. This cannot be undone.".to_owned(),
        confirm_label: "Delete",
        destructive: true,
        subject: id,
        survey,
        ..Found::default()
    }))
}

fn delete_extension(state: &Arc<AppState>, extension: &str) -> Result<Option<Found>> {
    let mut survey = Survey::default();
    let package = state.store.require_extension(extension)?;
    survey.show("kind", json!(package.kind));
    survey.show("description", json!(package.description));
    Ok(Some(Found {
        title: format!("Delete \"{}\" from the library?", package.name),
        effect: "Sessions launched from now on are no longer given it.".to_owned(),
        confirm_label: "Delete",
        destructive: true,
        subject: package.id,
        survey,
        ..Found::default()
    }))
}

fn remove_marketplace(state: &Arc<AppState>, marketplace: &str) -> Result<Option<Found>> {
    let mut survey = Survey::default();
    let marketplace = state.store.require_extension_marketplace(marketplace)?;
    survey.show(
        "source",
        json!(crate::mcp::views::without_credentials_in(
            &marketplace.source
        )),
    );
    Ok(Some(Found {
        title: format!("Remove the marketplace \"{}\"?", marketplace.name),
        effect: "The plugins installed from it stay, but can no longer be updated.".into(),
        confirm_label: "Remove",
        destructive: true,
        subject: marketplace.id,
        survey,
        ..Found::default()
    }))
}

fn enable_auto_approval(
    state: &Arc<AppState>,
    arguments: &Map<String, Value>,
) -> Result<Option<Found>> {
    let mut survey = Survey::default();
    let current = serde_json::to_value(state.store.get_settings()?)?;
    let enabled: Vec<&String> = arguments
        .iter()
        .filter(|(key, value)| {
            key.starts_with(AUTO_APPROVE)
                && **value == json!(true)
                && current[key.as_str()] != json!(true)
        })
        .map(|(key, _)| key)
        .collect();
    if enabled.is_empty() {
        return Ok(None);
    }
    for key in &enabled {
        survey.facts.insert(format!("enables:{key}"));
    }
    survey.show("enables", json!(enabled));
    Ok(Some(Found {
        title: "Let agents act without asking?".to_owned(),
        effect: "From now on the requests these settings name are approved without the user \
              being asked."
            .to_owned(),
        confirm_label: "Allow",
        destructive: false,
        subject: "settings".to_owned(),
        survey,
        ..Found::default()
    }))
}

/// The tools [`review`] looks at.
pub(in crate::mcp::external) fn needs_review(tool: &str) -> bool {
    matches!(
        tool,
        "archive_session"
            | "delete_session"
            | "delete_project"
            | "delete_workspace"
            | "switch_session_account"
            | "handoff_session"
            | "bind_session"
            | "release_session"
            | "delete_scheduled_task"
            | "delete_memory"
            | "delete_extension"
            | "remove_extension_marketplace"
            | "update_settings"
            | "set_session_model"
            | "open_session"
            | "resume_session"
    )
}

const UNFINISHED_SHARING: &str = "The last change of this account's configuration sharing did \
    not finish, so the account's directory may be only partly shared. Its sharing switch in \
    Settings shows the problem.";

/// The account `id` when the last change of its sharing did not finish and none runs now, which
/// the window asks about before it starts a session on it.
fn unfinished_sharing(state: &AppState, id: Option<&str>) -> Result<Option<Account>> {
    let Some(id) = id.filter(|id| state.sharing_locked(id).is_none()) else {
        return Ok(None);
    };
    Ok(state
        .store
        .list_accounts()?
        .into_iter()
        .find(|account| account.id == id && account.share_default_config_incomplete))
}

fn show_unfinished_sharing(state: &AppState, survey: &mut Survey, id: Option<&str>) -> Result<()> {
    if let Some(account) = unfinished_sharing(state, id)? {
        survey
            .facts
            .insert(format!("unfinished_sharing:{}", account.id));
        survey.show("account_sharing_unfinished", json!(account.name));
    }
    Ok(())
}

/// What takes the handed-off `session`'s place with it.
fn show_moving(
    state: &AppState,
    survey: &mut Survey,
    session: &Session,
    branches: Vec<String>,
) -> Result<()> {
    for branch in &branches {
        survey.facts.insert(format!("branch:{branch}"));
    }
    survey.show("branches_moving", json!(branches));
    let owned: Vec<Value> = state
        .store
        .list_sessions()?
        .into_iter()
        .filter(|other| other.bound_to.as_deref() == Some(&session.id))
        .map(|other| {
            survey.facts.insert(format!("owned:{}", other.id));
            json!({"session": other.id, "title": other.title, "status": other.status})
        })
        .collect();
    survey.show("owned_sessions_moving", json!(owned));
    if let Some(owner) = &session.bound_to {
        survey.facts.insert(format!("owner:{owner}"));
    }
    survey.show("owner_moving", json!(session.bound_to));
    Ok(())
}

fn shown_owner(owner: &Session) -> Value {
    json!({"session": owner.id, "title": owner.title, "kind": owner.kind})
}

fn show_orphaned(survey: &mut Survey, orphaned: &[Session]) {
    if orphaned.is_empty() {
        return;
    }
    let shown: Vec<Value> = orphaned
        .iter()
        .map(|session| {
            survey.facts.insert(format!("orphaned:{}", session.id));
            json!({"session": session.id, "title": session.title, "status": session.status})
        })
        .collect();
    survey.show("sessions_losing_their_owner", json!(shown));
}

fn show_memories(survey: &mut Survey, entries: &[crate::protocol::MemoryIndexEntry]) {
    if entries.is_empty() {
        return;
    }
    for entry in entries {
        survey
            .facts
            .insert(format!("memory:{}:{}", entry.id, entry.version));
    }
    let shown: Vec<_> = entries
        .iter()
        .map(|entry| json!({"memory": entry.id, "summary": entry.summary}))
        .collect();
    survey.show("memory_entries_deleted", json!(shown));
}

fn task_names(
    state: &AppState,
    of: impl Fn(&crate::protocol::ScheduledTask) -> bool,
) -> Result<Vec<crate::protocol::ScheduledTask>> {
    let mut tasks = state.store.list_scheduled_tasks()?;
    tasks.retain(of);
    Ok(tasks)
}

fn show_tasks(survey: &mut Survey, tasks: &[crate::protocol::ScheduledTask]) {
    if tasks.is_empty() {
        return;
    }
    for task in tasks {
        survey.facts.insert(format!("scheduled:{}", task.id));
    }
    let shown: Vec<_> = tasks
        .iter()
        .map(|task| json!({"task": task.id, "prompt": task.prompt}))
        .collect();
    survey.show("scheduled_tasks_deleted", json!(shown));
}
