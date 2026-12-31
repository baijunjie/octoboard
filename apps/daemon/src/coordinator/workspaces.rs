//! Creating, changing and deleting workspaces.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use anyhow::Result;
use uuid::Uuid;

use crate::agents::launch_settings::{self, normalized_launches, LaunchCheck};
use crate::protocol::{
    error_code, AgentId, CodedError, Event, Launch, LaunchChange, PerAgent, Present, Project,
    Workspace,
};
use crate::state::refusals::ensure_unlocked;
use crate::state::{AppState, RecordKey};
use crate::text::trimmed_or_none;
use crate::time::now_millis;

use super::lifecycle::session_ids_where;
use super::validate::{normalize_icon, required_text};
use super::workspace_workdir::{
    refresh_hub_session_instructions, remove_workspace_workdir,
    write_hub_session_instructions_from_settings,
};
use crate::accounts::choice::checked_account_reference;

/// A workspace to create, as the request carries it: account references by id, models and efforts
/// as typed.
pub struct NewWorkspace {
    pub name: String,
    pub default_agent: AgentId,
    pub project_session_agent: Option<AgentId>,
    pub accounts: PerAgent<Option<String>>,
    pub launch: PerAgent<Launch>,
    pub project_session_launch: PerAgent<Launch>,
    pub icon: Option<String>,
    pub hub_session_prompt: Option<String>,
}

/// Every refusal `create_workspace` can make of `new`, with nothing written. The one place that
/// list lives: a caller that has to know a workspace will not be refused before it creates anything
/// asks here rather than repeating the checks. Returns the avatar as it is stored.
pub fn check_new_workspace(state: &Arc<AppState>, new: &NewWorkspace) -> Result<Option<String>> {
    required_text("name", &new.name)?;
    let icon = normalize_icon(new.icon.as_deref())?;
    for (agent, account) in new.accounts.iter() {
        checked_account_reference(state, agent, account.clone())?;
    }
    Ok(icon)
}

/// Refuses a hub session model or effort in `new` that the agent does not offer (see
/// `launch_settings`). Separate from [`check_new_workspace`], which has no wait in it, and left out
/// for a workspace a configuration document creates, whose values were chosen on another machine.
pub async fn check_new_workspace_launch(state: &Arc<AppState>, new: &NewWorkspace) -> Result<()> {
    for set in [&new.launch, &new.project_session_launch] {
        for (agent, launch) in set.iter() {
            launch_settings::check_compatibility(agent, &launch.compatibility)?;
            let account = new.accounts.get(agent).clone();
            LaunchCheck::given(
                agent,
                account,
                launch.model.as_deref(),
                launch.effort.as_deref(),
            )
            .run(state)
            .await?;
        }
    }
    Ok(())
}

/// Creates and broadcasts a workspace from a configuration document, whose model and effort values
/// are stored as given rather than checked against what the agent offers. Every other field is
/// checked first, so a refusal leaves no working directory behind.
pub fn create_workspace(state: &Arc<AppState>, new: NewWorkspace) -> Result<Workspace> {
    let icon = check_new_workspace(state, &new)?;
    store_new_workspace(state, new, icon)
}

/// Stores and broadcasts a workspace [`check_new_workspace`] accepted, `icon` being what it returned.
pub(super) fn store_new_workspace(
    state: &Arc<AppState>,
    new: NewWorkspace,
    icon: Option<String>,
) -> Result<Workspace> {
    let id = Uuid::new_v4().to_string();
    let workdir = state.workspace_workdir(&id);
    std::fs::create_dir_all(&workdir)?;
    let workspace = Workspace {
        id,
        name: new.name.trim().to_string(),
        workdir: workdir.to_string_lossy().into_owned(),
        default_agent: new.default_agent,
        project_session_agent: new.project_session_agent,
        accounts: new.accounts,
        launch: normalized_launches(new.launch),
        project_session_launch: normalized_launches(new.project_session_launch),
        icon,
        hub_session_prompt: trimmed_or_none(new.hub_session_prompt.as_deref()),
        created_at: now_millis(),
        versions: Default::default(),
    };
    // Written before the record is stored: nothing else can touch a workspace no one has been told
    // of yet, and a failed write then leaves no workspace behind. Either failing takes the new
    // working directory with it, so a refused create leaves nothing under `workspaces/`.
    let stored = state
        .store
        .memory_enabled()
        .map_err(anyhow::Error::from)
        .and_then(|memory_enabled| {
            write_hub_session_instructions_from_settings(&state.store, &workspace, memory_enabled)
        })
        .and_then(|()| Ok(state.store.insert_workspace(&workspace)?));
    if let Err(err) = stored {
        if let Err(removal) = remove_workspace_workdir(&workspace.workdir) {
            tracing::warn!(workdir = %workspace.workdir, %removal, "removing the new workspace's working directory failed");
        }
        return Err(err);
    }
    // The workspace is stored, so a failed publication must not report the create as failed.
    if let Err(err) = state.publish_workspace(&workspace.id) {
        tracing::warn!(workspace = %workspace.id, %err, "publishing the new workspace failed");
    }
    Ok(workspace)
}

/// What `update_workspace` changes; a field left at its default is left alone.
#[derive(Default)]
pub struct WorkspaceChanges {
    pub name: Option<String>,
    pub default_agent: Option<AgentId>,
    /// `Some(None)` makes project sessions follow `default_agent` again.
    pub project_session_agent: Present<AgentId>,
    /// Each agent's account by id; `Some(None)` is back to that agent's default account.
    pub accounts: HashMap<AgentId, Option<String>>,
    pub launch: HashMap<AgentId, LaunchChange>,
    /// Each agent's project session model and effort.
    pub project_launch: HashMap<AgentId, LaunchChange>,
    /// `Some(None)` clears the avatar.
    pub icon: Present<String>,
    /// `Some(None)` clears the user's addition to the hub session's instructions.
    pub hub_session_prompt: Present<String>,
}

/// [`update_workspace_checked`] for a write that is not based on any version.
pub async fn update_workspace(
    state: &Arc<AppState>,
    id: &str,
    changes: WorkspaceChanges,
) -> Result<Workspace> {
    update_workspace_checked(state, id, changes, &BTreeMap::new()).await
}

/// Applies `changes` to the workspace `id`, broadcasts it and returns it as stored. Every field is
/// checked first, with nothing written yet. An absent reference is not checked at all: saving a
/// workspace with a field untouched succeeds whatever has happened to the account it names since, and
/// a model or effort that is not being changed is not checked against the agent's list either.
///
/// Asking the agent for its models can take a while, so it is done before the record is read for
/// the write: the change is applied to the workspace as it is once the answers are in, and the
/// checks are made again only if an edit meanwhile moved the account one of them was made under.
///
/// With `base`, the versions the write was based on (see [`AppState::checked_write`]), it is
/// refused with `write_conflict` when another write moved one of those fields on. That check is
/// made after the last wait, under the lock of the checked writes, and the record is read again
/// under it, so the check and the write it decides are one step.
pub async fn update_workspace_checked(
    state: &Arc<AppState>,
    id: &str,
    changes: WorkspaceChanges,
    base: &BTreeMap<String, u64>,
) -> Result<Workspace> {
    for set in [&changes.launch, &changes.project_launch] {
        for (agent, change) in set {
            launch_settings::check_compatibility(*agent, &change.compatibility)?;
        }
    }
    let name = changes
        .name
        .as_deref()
        .map(|name| required_text("name", name))
        .transpose()?;
    let icon = changes
        .icon
        .as_ref()
        .map(|icon| normalize_icon(icon.as_deref()))
        .transpose()?;
    let hub_session_prompt = changes
        .hub_session_prompt
        .as_ref()
        .map(|prompt| trimmed_or_none(prompt.as_deref()));
    let mut accounts = HashMap::new();
    for (agent, reference) in &changes.accounts {
        accounts.insert(
            *agent,
            checked_account_reference(state, *agent, reference.clone())?,
        );
    }
    let mut verified = Vec::new();
    let mut checked = None;
    loop {
        let mut workspace = state.store.require_workspace(id)?;
        if let Some(name) = &name {
            workspace.name = name.clone();
        }
        if let Some(default_agent) = changes.default_agent {
            workspace.default_agent = default_agent;
        }
        if let Some(project_session_agent) = changes.project_session_agent {
            workspace.project_session_agent = project_session_agent;
        }
        // Only sessions opened afterwards take a new reference; each existing one keeps the
        // account and the directory it was started with (see `Session::account_id`).
        for (agent, reference) in &accounts {
            *workspace.accounts.get_mut(*agent) = reference.clone();
        }
        // Read when a hub session is opened or resumed; one already running keeps the
        // values it was started with.
        let mut pending = Vec::new();
        for (agent, change) in &changes.launch {
            let account_id = workspace.accounts.get(*agent).clone();
            let launch = workspace.launch.get_mut(*agent);
            let check = launch_settings::apply_change(*agent, account_id, launch, change);
            if !check.is_empty() && !verified.contains(&check) {
                pending.push(check);
            }
        }
        for (agent, change) in &changes.project_launch {
            let account_id = workspace.accounts.get(*agent).clone();
            let launch = workspace.project_session_launch.get_mut(*agent);
            let check = launch_settings::apply_change(*agent, account_id, launch, change);
            if !check.is_empty() && !verified.contains(&check) {
                pending.push(check);
            }
        }
        if !pending.is_empty() {
            // Nothing is held across the waits.
            checked = None;
            for check in pending {
                check.run(state).await?;
                verified.push(check);
            }
            continue;
        }
        // No wait is left: the versions are checked under the lock, and the record read again
        // under it, so a write that landed while waiting for it is neither missed nor overwritten.
        if checked.is_none() && !base.is_empty() {
            checked = state
                .checked_write(&RecordKey::Workspace(id.to_string()), base)
                .await?;
            continue;
        }
        if let Some(icon) = &icon {
            workspace.icon = icon.clone();
        }
        if let Some(prompt) = &hub_session_prompt {
            workspace.hub_session_prompt = prompt.clone();
        }
        state.store.update_workspace(&workspace)?;
        // Read back rather than sent as `workspace`: the record is what clients are told it is.
        let stored = state.store.require_workspace(id)?;
        state.publish_workspace(id)?;
        // After the record is stored, so the file never holds text that was not saved. Every
        // agent's new hub sessions read the change, and a resumed one does where its agent
        // reads its instruction file again on a resume (Grok does not). A failure here is logged,
        // not returned, since the change is saved and told to every client: the next launch's
        // refresh writes the file.
        if let Err(err) = refresh_hub_session_instructions(&state.store, id) {
            tracing::warn!(workspace = %id, %err, "refreshing the workspace's instruction file failed");
        }
        return Ok(stored);
    }
}

/// Refuses, with nothing changed, the deletion of the workspace `id` for a locked, running or
/// starting session of it.
pub(crate) fn check_deletion(state: &Arc<AppState>, id: &str) -> Result<Workspace> {
    ensure_unlocked(
        state
            .store
            .list_sessions()?
            .into_iter()
            .filter(|session| session.workspace_id == id),
    )?;
    let workspace = state.store.require_workspace(id)?;
    if state.has_live_sessions_where(|session| session.workspace_id == id)? {
        return Err(CodedError::raised(
            error_code::WORKSPACE_HAS_RUNNING_SESSIONS,
            "this workspace still has running or starting sessions; archive the running ones, or wait for the starting ones to finish",
            &[],
        ));
    }
    Ok(workspace)
}

/// Deletes the workspace `id` with its projects and sessions, refused while one of its sessions is
/// locked, running or still starting, and with `daemon_shutting_down` once a planned stop has
/// raised its handover barrier.
pub(super) async fn delete_workspace(state: &Arc<AppState>, id: String) -> Result<()> {
    let admission = state.admit_change()?;
    let _removal = state.claim_session_removal();
    let workspace = check_deletion(state, &id)?;
    // Read before the delete below: `projects.workspace_id` is `ON DELETE CASCADE`, so the
    // store drops this workspace's projects with it, and nothing else would ever clean up
    // their git statuses afterwards — the daemon keeps no timer of its own that would
    // notice they are gone.
    let projects: Vec<Project> = state
        .store
        .list_projects()?
        .into_iter()
        .filter(|project| project.workspace_id == id)
        .collect();
    let _locations = projects
        .iter()
        .map(|p| state.hold_project_location(&p.id))
        .collect::<Result<Vec<_>>>()?;
    // Its sessions cascade the same way, and their saved output is Octoboard's own.
    let session_ids = session_ids_where(state, |session| session.workspace_id == id)?;
    let ruled_packages = state.store.delete_workspace(&id)?;
    let project_ids: Vec<&str> = projects.iter().map(|project| project.id.as_str()).collect();
    if state.forget_deleted_projects(&project_ids) {
        super::extensions::announce_off_thread(state).await;
    }
    state.forget_cascaded_sessions(&session_ids);
    state.stalled_directory_passes.forget(&id);
    for project in &projects {
        crate::branch_origin::project_deleted(state, &project.path);
    }
    // Ended only while a planned stop still waits for this removal: once it no longer does, the
    // terminals may be handed over, and this daemon can no longer end them.
    if admission.still_covered().is_ok() {
        crate::terminal::shell::close_workspace(state, &id, &project_ids).await;
        // Their processes, which no session owns, go with the projects.
        super::processes::stop_project_processes(state, &projects).await;
    } else {
        tracing::warn!(workspace = %id, "the shell terminals of the removed workspace and its projects, and the processes of its projects, are left to the next daemon: a planned stop is handing the terminals over");
    }
    // The working directory is Octoboard's own, under `~/.octoboard/consoles/`; no project
    // directory is ever touched by this.
    if let Err(err) = remove_workspace_workdir(&workspace.workdir) {
        if err.kind() != std::io::ErrorKind::NotFound {
            tracing::warn!(workdir = %workspace.workdir, %err, "removing the workspace working directory failed");
        }
    }
    state.broadcast(Event::WorkspaceDeleted { workspace: id });
    // The workspace was taken out of the rules naming it: an open rules dialog hears of each package's
    // rules as they now stand, at their new revision.
    super::extension_rules::announce(state, &ruled_packages);
    // Its projects went with it, so their places' memory may now be left behind.
    if !projects.is_empty() {
        super::memory::announce_orphaned(state);
    }
    Ok(())
}

#[cfg(test)]
mod tests;
