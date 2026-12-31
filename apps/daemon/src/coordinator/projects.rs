//! Associating, changing and removing projects, what a removal takes along, and the refresh of
//! their git statuses.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use uuid::Uuid;

use crate::agents::launch_settings::{self, normalized_launches, LaunchCheck};
use crate::blocking_pass::each_blocking;
use crate::branch_cleanup;
use crate::hostfs;
use crate::project_git;
use crate::protocol::{
    error_code, AgentId, CodedError, Event, GitWorkflowOverride, GitWorkflowOverrideChanges,
    Launch, LaunchChange, PerAgent, Present, Project, ProjectAccount, ProjectSource, Session,
    SessionBranchTarget, Workspace,
};
use crate::removal_safety::project;
use crate::state::refusals::ensure_unlocked;
use crate::state::{AppState, ChangeAdmission, RecordKey};
use crate::store::LOCAL_HOST_ID;
use crate::text::trimmed_or_none;

mod migration;

use super::bindings::binding_depth;
use super::lifecycle::{archive_admitted, report_not_removed, session_ids_where};
use super::validate::{
    absolute_path, check_text_length, field_required, normalise_tags, required_text,
    PROJECT_DESCRIPTION_LIMIT, PROJECT_NAME_LIMIT,
};
use crate::accounts::choice::{agent_is_available, checked_project_account};

/// One association request. A struct rather than a parameter list because the callers differ in
/// more than one field — the user's control-socket request, the hub session's tool call, and a
/// configuration import — and most of the fields are optional strings that would otherwise be
/// positional.
pub struct AddProjectRequest {
    pub workspace_id: String,
    pub source: ProjectSource,
    pub path: Option<String>,
    pub remote_url: Option<String>,
    pub name: Option<String>,
    pub default_agent: Option<AgentId>,
    pub settings: NewProjectSettings,
    /// Whether an absent `default_agent` is detected from each directory; false stores none.
    pub detect_default_agent: bool,
    pub tags: Option<Vec<String>>,
    /// Stored trimmed; blank is none. Like `name`, it applies only when a single project is added.
    pub description: Option<String>,
    /// Whether the settings' models and efforts are checked against what the agent offers. Not for
    /// an imported document, whose values were chosen on the machine it came from, and which must
    /// not lose a project because this one's agent no longer lists a model.
    pub check_launch: bool,
    /// Imported legacy text must survive configuration roundtrips, including overlong values.
    pub check_text_limits: bool,
    /// Create and initialize a missing local directory; imports require an existing directory.
    pub create_directory: bool,
}

/// What a project is associated with beyond where it is, as the request carries it: an account
/// reference is checked, and a model or effort trimmed with blank read as unset, before anything
/// is stored. Every field absent is the default, and what the hub session's tool call sends.
#[derive(Default)]
pub struct NewProjectSettings {
    pub pinned: bool,
    pub accounts: PerAgent<ProjectAccount>,
    pub launch: PerAgent<Launch>,
    pub git_workflow: GitWorkflowOverride,
}

/// Checks a new project's models and efforts against what each agent offers, unless `check` is
/// false, and always checks that held compatibility switches belong to their agent. Runs once the
/// directory or repository is known to be usable and before anything is cloned or stored, since
/// asking an agent can take a while and a refusal must leave nothing behind.
async fn check_new_project_launch(
    state: &Arc<AppState>,
    workspace: &Workspace,
    settings: &NewProjectSettings,
    accounts: &PerAgent<ProjectAccount>,
    check: bool,
) -> Result<()> {
    for (agent, launch) in settings.launch.iter() {
        launch_settings::check_compatibility(agent, &launch.compatibility)?;
    }
    if !check {
        return Ok(());
    }
    for (agent, account) in accounts.iter() {
        let launch = settings.launch.get(agent);
        LaunchCheck::given(
            agent,
            workspace.resolve_project_account(agent, account),
            launch.model.as_deref(),
            launch.effort.as_deref(),
        )
        .behind(&workspace.project_session_launch.get(agent).model)
        .run(state)
        .await?;
    }
    Ok(())
}

pub async fn add_project(
    state: &Arc<AppState>,
    request: AddProjectRequest,
) -> Result<Vec<Project>> {
    let AddProjectRequest {
        workspace_id,
        source,
        path,
        remote_url,
        name,
        default_agent,
        settings,
        detect_default_agent,
        tags,
        description,
        check_launch,
        check_text_limits,
        create_directory,
    } = request;
    let workspace = state.store.require_workspace(&workspace_id)?;
    // Blank is no name: it is ignored for a parent directory, and a single project takes its
    // directory's own.
    let name = trimmed_or_none(name.as_deref());
    let description = trimmed_or_none(description.as_deref());
    let check_text = || -> Result<()> {
        if check_text_limits {
            if let Some(name) = &name {
                check_text_length("name", name, PROJECT_NAME_LIMIT)?;
            }
            if let Some(description) = &description {
                check_text_length("description", description, PROJECT_DESCRIPTION_LIMIT)?;
            }
        }
        Ok(())
    };
    // A clone must not leave a directory behind after a text validation failure. Parent requests
    // first discover how many projects there are, because several ignore the supplied text.
    if source != ProjectSource::Parent {
        check_text()?;
    }
    // Checked before anything is cloned or stored, so a refusal leaves nothing behind.
    let accounts = PerAgent::try_from_fn(|agent| {
        checked_project_account(state, agent, settings.accounts.get(agent).clone())
    })?;

    let directories: Vec<PathBuf> = match source {
        ProjectSource::Local => {
            let path = absolute_path(&path.ok_or_else(|| field_required("path"))?)?;
            let checked = path.clone();
            tokio::task::spawn_blocking(move || {
                if create_directory {
                    hostfs::directory_exists_or_creatable(&checked).map(|_| ())
                } else {
                    hostfs::require_directory(&checked)
                }
            })
            .await??;
            check_new_project_launch(state, &workspace, &settings, &accounts, check_launch).await?;
            if create_directory {
                // A second creation must wait until the first has installed its git directory.
                let _preparation = state.claim_project_association(&workspace_id).await;
                let preparing = state.clone();
                let creating = path.clone();
                tokio::task::spawn_blocking(move || {
                    project_git::create_empty(&preparing, &creating)
                })
                .await??;
            }
            vec![path]
        }
        ProjectSource::Parent => {
            let parent = absolute_path(&path.ok_or_else(|| field_required("path"))?)?;
            let listed = parent.clone();
            let repos =
                tokio::task::spawn_blocking(move || hostfs::listing::discover_repos(&listed))
                    .await??;
            if repos.is_empty() {
                return Err(CodedError::raised(
                    error_code::NO_REPOSITORIES_FOUND,
                    format!(
                        "no git repositories were found directly under `{}`",
                        parent.display()
                    ),
                    &[("path", &parent.to_string_lossy())],
                ));
            }
            if repos.len() == 1 {
                check_text()?;
            }
            check_new_project_launch(state, &workspace, &settings, &accounts, check_launch).await?;
            repos
        }
        ProjectSource::Git => {
            let url = remote_url
                .clone()
                .ok_or_else(|| field_required("remote_url"))?;
            let parent = match path {
                Some(path) => absolute_path(&path)?,
                None => PathBuf::from(state.store.default_clone_dir()?),
            };
            check_new_project_launch(state, &workspace, &settings, &accounts, check_launch).await?;
            let tools = state.host_tools.get();
            let cloned = tokio::task::spawn_blocking(move || {
                project_git::clone::clone_repo(&tools, &url, &parent)
            })
            .await??;
            vec![cloned]
        }
    };

    // A caller-supplied name only applies when a single project is being associated; a parent
    // directory yields many, and each takes its own directory's name.
    let explicit_name = if directories.len() == 1 { name } else { None };

    let tags = normalise_tags(tags.unwrap_or_default());
    let description = if directories.len() == 1 {
        description
    } else {
        None
    };

    // What can stall — each directory's identity, its remote URL, its agent — is read before the
    // claim below, for the directories not associated yet by a first look; the claim itself only
    // covers one more bounded look and the inserts. A directory another request associates in
    // between simply leaves what was read for it unused.
    let directories = tokio::task::spawn_blocking(move || {
        directories
            .into_iter()
            .map(hostfs::identity::Resolved::of)
            .collect::<Vec<_>>()
    })
    .await?;
    let first_look = associated_directories(state, &workspace_id).await?;
    let reading = state.clone();
    let remote_urls = directory_remote_urls(&first_look, source, &directories, move |path| {
        project_git::remote::read_remote_url(&reading, path)
    })
    .await?;
    let detected_agents = if default_agent.is_none() && detect_default_agent {
        directory_agents(state, &first_look, &directories).await
    } else {
        HashMap::new()
    };
    drop(first_look);

    // Held from the confirming read of what is associated through the inserts, so that a second
    // request for the workspace waits and then finds this one's projects, instead of both passing
    // the check below.
    let _association = state.claim_project_association(&workspace_id).await;
    let mut associated = associated_directories(state, &workspace_id).await?;

    let mut added = Vec::new();
    for resolved in directories {
        if associated.contains_resolved(&resolved) {
            continue;
        }
        let directory = resolved.path.clone();
        let path_text = directory.to_string_lossy().into_owned();
        // A clone keeps the URL it was given; the other sources take the one read above.
        let project_remote_url = match source {
            ProjectSource::Git => remote_url.clone(),
            ProjectSource::Local | ProjectSource::Parent => remote_urls.get(&directory).cloned(),
        };
        let project_name = explicit_name.clone().unwrap_or_else(|| {
            directory
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| path_text.clone())
        });
        let project = Project {
            id: Uuid::new_v4().to_string(),
            workspace_id: workspace_id.clone(),
            host_id: LOCAL_HOST_ID.to_string(),
            name: project_name,
            path: path_text,
            default_agent: default_agent
                .or_else(|| detected_agents.get(&directory).copied().flatten()),
            source,
            remote_url: project_remote_url,
            accounts: accounts.clone(),
            launch: normalized_launches(settings.launch.clone()),
            trust_consent: false,
            pinned: settings.pinned,
            tags: tags.clone(),
            description: description.clone(),
            git_workflow: settings.git_workflow,
            versions: Default::default(),
        };
        if !insert_unless_associated(state, &project)? {
            continue;
        }
        associated.insert_resolved(&resolved);
        project_git::watch::add(state, &project);
        // The project is stored; a failed publication is picked up by the next one.
        if let Err(err) = state.publish_project(&project.id) {
            tracing::warn!(project = %project.id, %err, "publishing the added project failed");
        }
        added.push(project);
    }
    if added.is_empty() {
        return Err(CodedError::raised(
            error_code::ALL_PROJECTS_ALREADY_ADDED,
            "every directory found is already associated with this workspace",
            &[],
        ));
    }
    Ok(added)
}

/// What `update_project` changes; a field left at its default is left alone.
#[derive(Default)]
pub struct ProjectChanges {
    pub path: Present<String>,
    pub move_from: Option<String>,
    pub migration_check: Option<String>,
    pub name: Option<String>,
    /// `Some(None)` is back to following the workspace's project session agent (else its
    /// `default_agent`).
    pub default_agent: Present<AgentId>,
    pub accounts: HashMap<AgentId, ProjectAccount>,
    pub launch: HashMap<AgentId, LaunchChange>,
    pub pinned: Option<bool>,
    /// Replaces the tags wholesale; refused beside `add_tags` or `remove_tags`.
    pub tags: Option<Vec<String>>,
    pub add_tags: Vec<String>,
    /// Matched ignoring case.
    pub remove_tags: Vec<String>,
    /// `Some(None)` clears it; blank text clears it too.
    pub description: Present<String>,
    pub git_workflow: GitWorkflowOverrideChanges,
}

/// [`update_project_checked`] for a write that is not based on any version.
pub async fn update_project(
    state: &Arc<AppState>,
    id: &str,
    changes: ProjectChanges,
) -> Result<Project> {
    update_project_checked(state, id, changes, &BTreeMap::new()).await
}

/// Applies `changes` to the project `id`, broadcasts it and returns it as stored. Every reference
/// and setting is checked first, with nothing written yet; an absent one is not checked at all,
/// as for a workspace. The agent's models are asked for before the record is read for the write, so an
/// edit made in the meantime is not lost.
///
/// With `base`, the versions the write was based on (see [`AppState::checked_write`]), it is
/// refused with `write_conflict` when another write moved one of those fields on. That check is
/// made after the last wait, under the lock of the checked writes, and the record is read again
/// under it, so the check and the write it decides are one step.
pub async fn update_project_checked(
    state: &Arc<AppState>,
    id: &str,
    changes: ProjectChanges,
    base: &BTreeMap<String, u64>,
) -> Result<Project> {
    if changes.tags.is_some() && !(changes.add_tags.is_empty() && changes.remove_tags.is_empty()) {
        let other = if changes.add_tags.is_empty() {
            "remove_tags"
        } else {
            "add_tags"
        };
        return Err(CodedError::raised(
            error_code::CONFLICTING_FIELDS,
            format!("`tags` and `{other}` cannot both be given"),
            &[("first", "tags"), ("second", other)],
        ));
    }
    for (agent, change) in &changes.launch {
        launch_settings::check_compatibility(*agent, &change.compatibility)?;
    }
    let name = changes
        .name
        .as_deref()
        .map(|name| required_text("name", name))
        .transpose()?;
    let description = changes
        .description
        .as_ref()
        .map(|description| trimmed_or_none(description.as_deref()));
    let mut accounts = HashMap::new();
    for (agent, account) in &changes.accounts {
        accounts.insert(
            *agent,
            checked_project_account(state, *agent, account.clone())?,
        );
    }
    let requested_path = changes
        .path
        .as_ref()
        .map(|path| absolute_path(&required_text("path", path.as_deref().unwrap_or_default())?))
        .transpose()?;
    if changes.move_from.is_some() && requested_path.is_none() {
        return Err(field_required("path"));
    }
    let mut relocation = None;
    let mut verified = Vec::new();
    let mut checked = None;
    loop {
        let mut project = state.store.require_project(id)?;
        let workspace = state.store.require_workspace(&project.workspace_id)?;
        // Compare against the latest record on every pass: unchanged legacy text must not block
        // unrelated settings, including after a launch check has yielded.
        if let Some(name) = &name {
            if name != project.name.trim() {
                check_text_length("name", name, PROJECT_NAME_LIMIT)?;
                project.name = name.clone();
            }
        }
        if let Some(description) = &description {
            if description != &trimmed_or_none(project.description.as_deref()) {
                if let Some(description) = description {
                    check_text_length("description", description, PROJECT_DESCRIPTION_LIMIT)?;
                }
                project.description = description.clone();
            }
        }
        // Absent means "leave it alone", an explicit null means "go back to inheriting the
        // workspace's project session agent" — the two have to stay distinguishable, or a project's
        // own default could be set but never cleared.
        if let Some(default_agent) = changes.default_agent {
            project.default_agent = default_agent;
        }
        // Only sessions opened afterwards take a new reference, model or effort; each existing
        // one keeps the account and directory it was started with (see `Session::account_id`)
        // and the process it is running.
        for (agent, reference) in &accounts {
            *project.accounts.get_mut(*agent) = reference.clone();
        }
        let mut pending = Vec::new();
        for (agent, change) in &changes.launch {
            let account_id =
                workspace.resolve_project_account(*agent, project.accounts.get(*agent));
            let launch = project.launch.get_mut(*agent);
            let check = launch_settings::apply_change(*agent, account_id, launch, change)
                .behind(&workspace.project_session_launch.get(*agent).model);
            if !check.is_empty() && !verified.contains(&check) {
                pending.push(check);
            }
        }
        if !pending.is_empty() {
            // Nothing is held across the waits.
            checked = None;
            relocation = None;
            for check in pending {
                check.run(state).await?;
                verified.push(check);
            }
            continue;
        }
        if let Some(path) = &requested_path {
            if relocation.is_none() && path.to_string_lossy() != project.path {
                checked = None;
                if let Some(expected) = &changes.migration_check {
                    let (_, actual) =
                        inspect_destination(state, project.clone(), path.clone()).await?;
                    if expected != actual
                        || matches!(actual, "occupied" | "unavailable")
                        || changes.move_from.is_some()
                            != matches!(actual, "empty" | "missing" | "copy" | "copy_empty")
                    {
                        return Err(move_failed("the destination has changed or is unavailable"));
                    }
                }
                relocation = Some(
                    prepare_relocation(
                        state,
                        &project,
                        path.clone(),
                        changes.move_from.as_deref(),
                        changes.migration_check.as_deref(),
                        base,
                    )
                    .await?,
                );
                continue;
            }
        }
        // No wait is left: the versions are checked under the lock, and the record read again
        // under it, so a write that landed while waiting for it is neither missed nor overwritten.
        if checked.is_none() && !base.is_empty() {
            checked = state
                .checked_write(&RecordKey::Project(id.to_string()), base)
                .await?;
            continue;
        }
        if let Some(pinned) = changes.pinned {
            project.pinned = pinned;
        }
        if let Some(tags) = &changes.tags {
            project.tags = normalise_tags(tags.clone());
        } else if !changes.add_tags.is_empty() || !changes.remove_tags.is_empty() {
            let removed: HashSet<String> = changes
                .remove_tags
                .iter()
                .map(|tag| tag.trim().to_lowercase())
                .collect();
            let mut tags = std::mem::take(&mut project.tags);
            tags.retain(|tag| !removed.contains(&tag.to_lowercase()));
            tags.extend(changes.add_tags.iter().cloned());
            project.tags = normalise_tags(tags);
        }
        project.git_workflow = changes.git_workflow.applied_to(project.git_workflow);
        if let Some(plan) = relocation {
            let writing = state.clone();
            return tokio::task::spawn_blocking(move || {
                plan.admission.still_covered()?;
                plan.apply(&writing, project, checked)
            })
            .await?;
        }
        state.store.update_project(&project)?;
        let stored = state.store.require_project(id)?;
        state.publish_project(id)?;
        return Ok(stored);
    }
}

/// Resolve the closest existing ancestor before creating any directories. This also catches a
/// destination inside the source via an alias of an existing parent.
fn destination_parent(path: &Path) -> Result<(PathBuf, hostfs::identity::Identity)> {
    let parent = path
        .parent()
        .ok_or_else(|| move_failed("no parent directory"))?;
    let mut cursor = parent;
    while !cursor.try_exists().map_err(move_failed)? {
        cursor = cursor
            .parent()
            .ok_or_else(|| move_failed("no accessible parent"))?;
    }
    let identity = hostfs::identity::of_directory(cursor)
        .ok_or_else(|| move_failed("unknown parent identity"))?;
    let real = hostfs::canonical(cursor).map_err(move_failed)?;
    Ok((real.join(parent.strip_prefix(cursor)?), identity))
}

pub(crate) async fn inspect_destination(
    state: &Arc<AppState>,
    project: Project,
    path: PathBuf,
) -> Result<(bool, &'static str)> {
    let reading = state.clone();
    let projects = state.store.list_projects()?;
    let requested = path.to_string_lossy().into_owned();
    let key = path.clone();
    let inspect = move || -> Result<_> {
        let exists = hostfs::directory_exists_or_creatable(&path)?;
        let empty = exists
            && std::fs::read_dir(&path)
                .map_err(move_failed)?
                .next()
                .transpose()
                .map_err(move_failed)?
                .is_none();
        let others = hostfs::identity::DirectoryIdentities::from_paths(
            projects
                .iter()
                .filter(|p| {
                    p.id != project.id
                        && (p.workspace_id == project.workspace_id || empty || !exists)
                })
                .map(|p| p.path.as_str()),
        );
        if others.contains_resolved(&hostfs::identity::Resolved::of(&path)) {
            return Ok((exists, "occupied"));
        }
        let source = Path::new(&project.path);
        let original = hostfs::identity::of_directory(source);
        if !exists {
            let Some(original) = original else {
                return Ok((false, "unavailable"));
            };
            let (parent, volume) = destination_parent(&path)?;
            if parent.starts_with(hostfs::canonical(source).map_err(move_failed)?) {
                return Ok((false, "unavailable"));
            }
            return Ok((
                false,
                if original.same_volume(&volume) {
                    "missing"
                } else {
                    "copy"
                },
            ));
        }
        if original.is_some() && original == hostfs::identity::of_directory(&path) {
            return Ok((true, "same"));
        }
        if empty {
            let Some(original) = original else {
                return Ok((true, "unavailable"));
            };
            if !std::fs::symlink_metadata(&path)
                .map_err(move_failed)?
                .is_dir()
            {
                return Ok((true, "unavailable"));
            }
            let (_, parent) = destination_parent(&path)?;
            return Ok((
                true,
                if original.same_volume(&parent) {
                    "empty"
                } else {
                    "copy_empty"
                },
            ));
        }
        let remote = project_git::remote::read_remote_url(&reading, &path);
        let status = match (project.remote_url, remote) {
            (Some(old), Some(new)) if old == new => "matched",
            (Some(_), Some(_)) => "different",
            _ => "unknown",
        };
        Ok((true, status))
    };
    checked_directory(state, key, &requested, inspect).await
}

async fn checked_directory<T: Send + 'static>(
    state: &AppState,
    key: PathBuf,
    requested: &str,
    inspect: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    let unreachable = || {
        CodedError::raised(
            error_code::DIRECTORY_UNREACHABLE,
            "the directory check timed out",
            &[("path", requested)],
        )
    };
    if state.directory_looks.is_stuck(&key) {
        return Err(unreachable());
    }
    let alive = Arc::new(());
    let weak = Arc::downgrade(&alive);
    let task = tokio::task::spawn_blocking(move || {
        let _alive = alive;
        inspect()
    });
    match tokio::time::timeout(ASSOCIATED_STAT_DEADLINE, task).await {
        Ok(result) => result?,
        Err(_) => {
            state.directory_looks.record(key, weak);
            Err(unreachable())
        }
    }
}

struct Relocation {
    _association: crate::state::ProjectAssociationClaim,
    checked_paths: HashMap<String, String>,
    _migration: crate::state::MigrationClaim,
    _git: crate::state::GitCheckClaim,
    admission: ChangeAdmission,
    previous: String,
    destination: String,
    remote_url: Option<String>,
    moving: Option<hostfs::identity::Identity>,
    destination_id: Option<hostfs::identity::Identity>,
    staged: Option<migration::StagedCopy>,
    parents: migration::NewParents,
    repository: Option<(String, String)>,
}

fn move_failed(detail: impl std::fmt::Display) -> anyhow::Error {
    CodedError::raised(
        error_code::PROJECT_MOVE_FAILED,
        format!("cannot move the project directory: {detail}"),
        &[],
    )
}

impl Relocation {
    fn apply(
        mut self,
        state: &Arc<AppState>,
        mut project: Project,
        checked: Option<tokio::sync::OwnedMutexGuard<()>>,
    ) -> Result<Project> {
        if project.path != self.previous {
            return Err(move_failed("the source directory changed"));
        }
        project.path = self.destination;
        project.remote_url = self.remote_url;
        let id = &project.id;
        let source = Path::new(&self.previous);
        let target = Path::new(&project.path);
        let repository = self
            .repository
            .as_ref()
            .map(|(old, new)| (old.as_str(), new.as_str()));
        {
            if let Some(identity) = &self.moving {
                // Another workspace can associate either directory while we wait for the write lock.
                if state
                    .store
                    .list_projects()?
                    .iter()
                    .any(|p| self.checked_paths.get(&p.id) != Some(&p.path))
                {
                    return Err(move_failed("project directories changed during the move"));
                }
                if source
                    .join(".git/worktrees")
                    .try_exists()
                    .map_err(move_failed)?
                {
                    return Err(move_failed("the source has worktrees"));
                }
                if !std::fs::symlink_metadata(source)
                    .map_err(move_failed)?
                    .is_dir()
                    || hostfs::identity::of_directory(source).as_ref() != Some(identity)
                {
                    return Err(move_failed("the source directory changed"));
                }
                let from = self
                    .staged
                    .as_ref()
                    .map_or(source, migration::StagedCopy::path);
                if self
                    .staged
                    .as_ref()
                    .is_some_and(|stage| !stage.intact(from))
                {
                    return Err(move_failed("the staged copy changed"));
                }
                if let Some(expected) = self.destination_id {
                    if hostfs::identity::of_directory(target) != Some(expected) {
                        return Err(move_failed("the empty destination changed"));
                    }
                    // remove_dir is exclusive to empty directories, including a file added after inspection.
                    std::fs::remove_dir(target).map_err(move_failed)?;
                }
                if let Err(err) = crate::platform::fs::move_directory_exclusive(from, target) {
                    if self.destination_id.is_some() {
                        let _ = std::fs::create_dir(target);
                    }
                    return Err(move_failed(err));
                }
            } else if hostfs::identity::of_directory(target) != self.destination_id {
                return Err(move_failed("the destination changed"));
            }
            if let Err(err) = state
                .store
                .save_project(&project, Some(&self.previous), repository)
            {
                if let Some(identity) = &self.moving {
                    let intact = self.staged.as_ref().map_or_else(
                        || hostfs::identity::of_directory(target).as_ref() == Some(identity),
                        |stage| stage.intact(target),
                    );
                    if !intact
                        || !std::fs::symlink_metadata(target)
                            .map_err(move_failed)?
                            .is_dir()
                    {
                        return Err(move_failed("the renamed directory changed before rollback"));
                    }
                    let back = self
                        .staged
                        .as_ref()
                        .map_or(source, migration::StagedCopy::path);
                    crate::platform::fs::move_directory_exclusive(target, back)
                        .map_err(move_failed)?;
                    if self.destination_id.is_some() {
                        std::fs::create_dir(target).map_err(move_failed)?;
                    }
                }
                return Err(err.into());
            }
        }
        self.parents.keep();
        state.remove_git_status(id);
        state.unresolved_removals.forget(id);
        state.path_link_roots.forget(id);
        state.git_watch.untrack(id);
        let stored = state.store.require_project(id)?;
        state.publish_project(id)?;
        drop(checked);
        project_git::watch::add(state, &stored);
        super::memory::announce_orphaned(state);
        if let Some(stage) = &self.staged {
            let original = Project {
                path: self.previous.clone(),
                ..stored.clone()
            };
            // A change after the copy preserves the original, just as a failed Trash operation does.
            if !stage.intact(target)
                || hostfs::identity::of_directory(source) != self.moving
                || migration::verify(source, target).is_err()
                || !stage.intact(target)
                || hostfs::identity::of_directory(source) != self.moving
                || !state.store.list_projects().is_ok_and(|projects| {
                    tokio::runtime::Handle::current()
                        .block_on(project::safe_to_relocate(state, &original, &projects))
                })
                || source.join(".git/worktrees").try_exists().unwrap_or(true)
                || !std::fs::symlink_metadata(source).is_ok_and(|info| info.is_dir())
                || hostfs::identity::of_directory(source) != self.moving
                || self.admission.still_covered().is_err()
                || (state.host_tools.get().trash)(source).is_err()
            {
                return Err(CodedError::raised(
                    error_code::PROJECT_SOURCE_KEPT,
                    "project path updated but the original directory was kept",
                    &[],
                ));
            }
        }
        Ok(stored)
    }
}

async fn prepare_relocation(
    state: &Arc<AppState>,
    project: &Project,
    path: PathBuf,
    move_from: Option<&str>,
    check: Option<&str>,
    base: &BTreeMap<String, u64>,
) -> Result<Relocation> {
    let reading = state.clone();
    let requested = path.to_string_lossy().into_owned();
    let source = PathBuf::from(&project.path);
    let moving = move_from.is_some();
    let empty = matches!(check, Some("empty" | "copy_empty"));
    let copy = matches!(check, Some("copy" | "copy_empty"));
    if let Some(from) = move_from {
        if from != project.path {
            return Err(move_failed("the source directory changed"));
        }

        if !super::processes::project_processes(state, project)
            .await?
            .is_empty()
        {
            return Err(crate::state::project_busy());
        }
    }
    let key = path.clone();
    let inspect = move || -> Result<_> {
        let directory = if moving { &source } else { &path };
        hostfs::require_directory(directory)?;
        std::fs::read_dir(directory).map_err(|err| {
            hostfs::directory_unreadable(
                directory,
                &err,
                format!("cannot read the project directory: {err}"),
            )
        })?;
        let mut repository = None;
        let identity = if moving {
            if !std::fs::symlink_metadata(&source)
                .map_err(move_failed)?
                .is_dir()
                || path.try_exists().map_err(move_failed)? != empty
            {
                return Err(move_failed("source is a link or target already exists"));
            }
            let (parent, _) = destination_parent(&path)?;
            let old = hostfs::canonical(&source).map_err(move_failed)?;
            if parent.starts_with(&old) {
                return Err(move_failed("destination is inside the project"));
            }
            let git = old.join(".git");
            if git.try_exists().map_err(move_failed)? {
                if !std::fs::symlink_metadata(&git)
                    .map_err(move_failed)?
                    .is_dir()
                    || git.join("worktrees").try_exists().map_err(move_failed)?
                {
                    return Err(move_failed("linked worktrees must be migrated with Git"));
                }
                let new = parent
                    .join(
                        path.file_name()
                            .ok_or_else(|| move_failed("no folder name"))?,
                    )
                    .join(".git");
                repository = Some((
                    crate::branch_origin::repo_key(&git),
                    crate::branch_origin::repo_key(&new),
                ));
            }
            Some(
                hostfs::identity::of_directory(&source)
                    .ok_or_else(|| move_failed("unknown source identity"))?,
            )
        } else {
            None
        };
        let url = project_git::remote::read_remote_url(&reading, directory);
        let destination_id = hostfs::identity::of_directory(&path);
        if empty
            && (destination_id.is_none()
                || !std::fs::symlink_metadata(&path)
                    .map_err(move_failed)?
                    .is_dir())
        {
            return Err(move_failed("the empty destination changed"));
        }
        Ok((
            hostfs::identity::Resolved::of(path),
            url,
            identity,
            repository,
            destination_id,
        ))
    };
    let (resolved, url, moving, repository, destination_id) =
        checked_directory(state, key, &requested, inspect).await?;
    let association = state.claim_project_association(&project.workspace_id).await;
    if moving.is_some()
        && !project::safe_to_relocate(state, project, &state.store.list_projects()?).await
    {
        return Err(move_failed(
            "the folder is missing, protected or overlaps another project",
        ));
    }
    let current = state.store.require_project(&project.id)?;
    let paths = state
        .store
        .list_projects()?
        .into_iter()
        .filter(|p| {
            p.id != project.id && (moving.is_some() || p.workspace_id == current.workspace_id)
        })
        .map(|p| p.path)
        .collect();
    let others = directory_identities(state, &current.workspace_id, paths).await?;
    if others.contains_resolved(&resolved) {
        return Err(CodedError::raised(
            error_code::ALL_PROJECTS_ALREADY_ADDED,
            "this directory is already associated with this workspace",
            &[],
        ));
    }
    let admission = state.admit_change()?;
    let git = state
        .claim_git_check_now(&project.id)
        .ok_or_else(crate::state::project_busy)?;
    let guard = state.claim_migration(project)?;
    if current.path != project.path {
        return Err(move_failed("the source directory changed"));
    }
    state.check_versions(&RecordKey::Project(project.id.clone()), base)?;
    let mut checked_paths = HashMap::new();
    let (staged, parents) = if let Some(identity) = moving {
        let source = PathBuf::from(&project.path);
        let target = resolved.path;
        let stage = tokio::task::spawn_blocking(move || -> Result<_> {
            let parent = target
                .parent()
                .ok_or_else(|| move_failed("no parent directory"))?;
            let parents = migration::NewParents::create(parent).map_err(move_failed)?;
            let src =
                hostfs::place::Place::of(&source).ok_or_else(|| move_failed("unknown source"))?;
            let dst = hostfs::place::Place::of(parent)
                .ok_or_else(|| move_failed("unknown destination"))?;
            if dst.lies_in(&src) || hostfs::identity::of_directory(&source) != Some(identity) {
                return Err(move_failed("invalid destination or changed source"));
            }
            let staged = if copy {
                Some(migration::stage_copy(&source, &target).map_err(move_failed)?)
            } else {
                None
            };
            Ok((staged, parents))
        })
        .await??;
        let projects = state.store.list_projects()?;
        if !project::safe_to_relocate(state, project, &projects).await
            || !super::processes::project_processes(state, project)
                .await?
                .is_empty()
        {
            return Err(crate::state::project_busy());
        }
        checked_paths.extend(projects.iter().map(|p| (p.id.clone(), p.path.clone())));
        let target = PathBuf::from(&requested);
        let id = project.id.clone();
        checked_directory(state, target.clone(), &requested, move || {
            let others = hostfs::identity::DirectoryIdentities::from_paths(
                projects
                    .iter()
                    .filter(|p| p.id != id)
                    .map(|p| p.path.as_str()),
            );
            if others.contains_resolved(&hostfs::identity::Resolved::of(target)) {
                return Err(move_failed("destination is occupied"));
            }
            Ok(())
        })
        .await?;
        stage
    } else {
        (None, migration::NewParents::default())
    };
    Ok(Relocation {
        checked_paths,
        parents,
        _migration: guard,
        _git: git,
        admission,
        destination_id,
        staged,
        _association: association,
        previous: project.path.clone(),
        destination: requested,
        remote_url: url,
        moving,
        repository,
    })
}

/// Refuses, with nothing changed, the removal of `project` for what stands in its way before its
/// folder is looked at: the place of its memory in use (with `delete_memory`), a locked session,
/// and a running or starting one (with `stop_sessions`, only a starting one).
pub(crate) fn check_deletion(
    state: &Arc<AppState>,
    project: &Project,
    stop_sessions: bool,
    delete_memory: bool,
) -> Result<()> {
    if delete_memory {
        super::memory::refuse_while_place_in_use(
            &state.store,
            &project.host_id,
            &project.path,
            Some(&project.id),
        )?;
    }
    let in_project = |session: &Session| session.project_id.as_deref() == Some(&project.id);
    ensure_unlocked(state.store.list_sessions()?.into_iter().filter(in_project))?;
    // A session still being launched has no process to stop, so it refuses either way.
    let refused = if stop_sessions {
        state.has_launching_sessions_where(in_project)?
    } else {
        state.has_live_sessions_where(in_project)?
    };
    if refused {
        return Err(CodedError::raised(
            error_code::PROJECT_HAS_RUNNING_SESSIONS,
            "this project still has running or starting sessions; archive the running ones, or wait for the starting ones to finish",
            &[],
        ));
    }
    Ok(())
}

/// Removes the project `id` as a `delete_project` request asks: refused while one of its sessions
/// is locked, or is running or still starting (with `stop_sessions`, only one still starting).
/// With `trash_directory` its folder goes to the Trash first, and what goes along with the folder
/// is removed once the project's sessions are down, the locked worktrees in `force_remove`
/// included and an unmerged branch only as `force_remove` names it. Refused with
/// `daemon_shutting_down`, with nothing changed, once a planned stop has raised its handover
/// barrier; one the barrier stops waiting for part-way leaves the folder where it is.
///
/// With `delete_memory` the memory of the project's place goes with it, refused with
/// `memory_place_in_use` before anything changes while another project is at the place;
/// without it the memory stays, for the place's next project or for `list_orphaned_memories`.
pub(super) async fn delete_project(
    state: &Arc<AppState>,
    id: String,
    stop_sessions: bool,
    trash_directory: bool,
    force_remove: Vec<SessionBranchTarget>,
    inspection: Option<String>,
    delete_memory: bool,
) -> Result<()> {
    let admission = state.admit_change()?;
    let _removal = state.claim_session_removal();
    let deleted = state.store.require_project(&id)?;
    check_deletion(state, &deleted, stop_sessions, delete_memory)?;
    let in_project = |session: &Session| session.project_id.as_deref() == Some(&id);
    // Checked before any session is stopped, so a refusal leaves everything as it was.
    let to_trash = if trash_directory {
        project::directory_to_trash(
            state,
            &deleted,
            &state.store.list_projects()?,
            inspection.as_deref(),
        )
        .await?
    } else {
        None
    };
    // What goes along with the folder is found while the folder, and the records that say
    // what is bound to the project's sessions, are still there.
    // A failure to find it out leaves everything outside the folder, and is told once the
    // removal stands. The worktrees the inspection before held back stay held back.
    let (along, undetermined) = if to_trash.is_some() {
        let held_back = inspection.as_deref().map_or_else(Vec::new, |token| {
            state.unresolved_removals.held_back(token, &deleted.id)
        });
        let (state, project) = (Arc::clone(state), deleted.clone());
        match tokio::task::spawn_blocking(move || {
            branch_cleanup::project::plan(
                &state,
                &project,
                branch_cleanup::project::Reads::Removal,
                &held_back,
            )
        })
        .await?
        {
            Ok(along) => (along, None),
            Err(err) => (None, Some(err)),
        }
    } else {
        (None, None)
    };
    // Each step from here on that ends a terminal, or removes what one works in, is taken only
    // while a planned stop still waits for this removal: once it no longer does, the terminals
    // may be handed over, and this daemon can no longer end them.
    admission.still_covered()?;
    if stop_sessions {
        stop_project_sessions(state, &admission, in_project)?;
    }
    // Ended before the folder is moved, if it is, so no shell is left running in it (a
    // tool still writing there by absolute path could recreate the moved folder); one
    // started during the move is ended with the record below.
    admission.still_covered()?;
    crate::terminal::shell::close_project(state, &id).await;
    // The project's processes, which no session owns, go with it, as the confirmation
    // said (`inspect_project_removal`'s `processes`), the folder moved or not: stopped
    // here, before the move, and not after it, since removing the project stops them
    // whether or not its folder goes to the Trash. Asked again after the shells' close, which
    // waits on them.
    admission.still_covered()?;
    super::processes::stop_project_processes(state, std::slice::from_ref(&deleted)).await;
    // The directory goes first, once nothing runs in it, so a failure leaves the project
    // in place for a retry. Without `trash_directory` only the association goes away: the
    // directory is the user's. The repository is found first, as it cannot be once the
    // directory is gone.
    let repository = {
        let path = PathBuf::from(&deleted.path);
        tokio::task::spawn_blocking(move || crate::git::repo_files::repository_of(&path)).await?
    };
    if let Some(directory) = to_trash {
        // A planned stop that no longer waits for this removal may have handed over a shell that
        // still runs in the folder, which this daemon can no longer end.
        admission.still_covered()?;
        project::folder_to_trash(state, directory).await?;
        // Requests run concurrently, so a session may have been started in the project
        // while the folder moved, and nothing held it back. The folder is gone by now, so
        // the project is removed regardless: such a session is ended here as well as it
        // can be, and one still being launched, which cannot be ended, is left to fail
        // once its record goes.
        let ended = admission
            .still_covered()
            .and_then(|()| stop_project_sessions(state, &admission, in_project));
        if let Err(err) = ended {
            tracing::warn!(project = %id, %err, "ending sessions started during the move to the Trash failed");
        }
    }
    // The project's sessions cascade with it, so their saved output is collected first.
    let session_ids = session_ids_where(state, in_project)?;
    state.store.delete_project(&id)?;
    if state.forget_deleted_projects(&[id.as_str()]) {
        super::extensions::announce_off_thread(state).await;
    }
    state.forget_cascaded_sessions(&session_ids);
    if admission.still_covered().is_ok() {
        crate::terminal::shell::close_project(state, &id).await;
    } else {
        tracing::warn!(project = %id, "a shell terminal started in the removed project is left to the next daemon: a planned stop is handing the terminals over");
    }
    crate::branch_origin::project_deleted_in(state, repository);
    state.broadcast(Event::ProjectDeleted {
        project: id.clone(),
    });
    if delete_memory {
        delete_memory_of_removed(state, &deleted);
    }
    super::memory::announce_orphaned(state);
    if let Some(err) = undetermined {
        state.broadcast(Event::from_error(
            None,
            &branches_not_determined(&deleted.name, &err),
        ));
    }
    if let Some(along) = along {
        let state = state.daemon_state();
        // Counted from here, while the request still holds its admission.
        let covered = state.track_change();
        tokio::spawn(async move {
            let missed = branch_cleanup::project::carry_out_once_stopped(
                state.clone(),
                session_ids,
                along,
                force_remove,
                &covered,
            )
            .await;
            report_not_removed(&state, &missed);
        });
    }
    Ok(())
}

/// The `project_branches_not_determined` notice of a removal of the project `name`, whose plan of
/// what goes along with the folder failed with `err`: `detail` is the whole failure as text, and the
/// failure itself is nested as `reason_code` with its params, so a client words a missing `git`
/// (`binary_not_found`) as Git not being installed.
fn branches_not_determined(name: &str, err: &anyhow::Error) -> anyhow::Error {
    let detail = format!("{err:#}");
    CodedError::nesting(
        error_code::PROJECT_BRANCHES_NOT_DETERMINED,
        err,
        &[("name", name), ("detail", &detail)],
        |_| {
            format!(
                "what goes with the project folder could not be determined, so the worktrees \
                 outside it, and its branches if the repository stays, were left: {detail}"
            )
        },
    )
}

/// Answers an `inspect_project_removal` request: what removing `project` with its folder would
/// take along, and the processes of the project the removal would stop.
pub(super) async fn inspect_project_removal(
    state: &Arc<AppState>,
    request_id: Option<String>,
    project: String,
) -> Result<Option<Event>> {
    let _location = state.hold_project_location(&project)?;
    let project = state.store.require_project(&project)?;
    // A removal that would be refused takes nothing along: its refusal is the answer, and
    // a client lists nothing for it. One a path that could not be resolved decided is kept
    // for the removal to repeat, so it takes nothing along either.
    project::inspected(state, &project, &state.store.list_projects()?).await?;
    let id = project.id.clone();
    let deleted_project = project.clone();
    let planning = Arc::clone(state);
    let (items, held_back) = tokio::task::spawn_blocking(move || {
        Ok::<_, anyhow::Error>(
            branch_cleanup::project::plan(
                &planning,
                &project,
                branch_cleanup::project::Reads::Inspection,
                &[],
            )?
            .map(|along| (along.items(), along.held_back()))
            .unwrap_or_default(),
        )
    })
    .await??;
    let processes = super::processes::project_processes(state, &deleted_project).await?;
    // The worktrees it held back, not listed as going, are kept for the removal confirmed
    // after it to hold back too.
    let inspection = if held_back.is_empty() {
        None
    } else {
        state
            .unresolved_removals
            .keep_held_back(state, &id, held_back)
    };
    Ok(Some(Event::ProjectRemovalInspected {
        id: request_id,
        items,
        processes,
        inspection,
    }))
}

/// The directories this workspace already has a project at, told apart by what they are on the file
/// system rather than by their paths' spelling: a project added through a link, or in another
/// case on a case-insensitive file system, is the same project as one added by the real path.
/// The stored paths are read under the store's lock and looked at on the file system after it is
/// released, on a blocking thread, so a directory on a stalled mount never holds the store.
async fn associated_directories(
    state: &AppState,
    workspace_id: &str,
) -> Result<hostfs::identity::DirectoryIdentities> {
    directory_identities(
        state,
        workspace_id,
        state.store.project_paths(workspace_id)?,
    )
    .await
}

async fn directory_identities(
    state: &AppState,
    workspace_id: &str,
    paths: Vec<String>,
) -> Result<hostfs::identity::DirectoryIdentities> {
    Ok(identities_within(
        state,
        workspace_id,
        paths,
        ASSOCIATED_STAT_DEADLINE,
        |paths| hostfs::identity::DirectoryIdentities::from_paths(paths.iter().map(String::as_str)),
    )
    .await?)
}

/// How long looking at the stored project paths on the file system may take. Past it a project on
/// a mount that does not answer would hold every association to the workspace, so the set falls
/// back to the paths' text.
const ASSOCIATED_STAT_DEADLINE: Duration = Duration::from_secs(10);

/// The set `build` makes from `paths` on a blocking thread, or, once `deadline` passes, one made
/// from their text alone. The thread is left to finish on its own, and is recorded on the state
/// until it does: while it runs, later calls for the workspace take the text alone at once instead
/// of starting another thread that would be stuck the same way.
async fn identities_within(
    state: &AppState,
    workspace_id: &str,
    paths: Vec<String>,
    deadline: Duration,
    build: impl FnOnce(&[String]) -> hostfs::identity::DirectoryIdentities + Send + 'static,
) -> Result<hostfs::identity::DirectoryIdentities, tokio::task::JoinError> {
    let from_text = |paths: &[String]| {
        hostfs::identity::DirectoryIdentities::from_text(paths.iter().map(String::as_str))
    };
    if state.stalled_directory_passes.is_stuck(workspace_id) {
        return Ok(from_text(&paths));
    }
    let text_only = paths.clone();
    let alive = Arc::new(());
    let weak = Arc::downgrade(&alive);
    let built = tokio::task::spawn_blocking(move || {
        let identities = build(&paths);
        drop(alive);
        identities
    });
    match tokio::time::timeout(deadline, built).await {
        Ok(joined) => joined,
        Err(_) => {
            tracing::warn!(workspace = %workspace_id, "looking at the project directories timed out, comparing their paths as text");
            state
                .stalled_directory_passes
                .record(workspace_id.to_string(), weak);
            Ok(from_text(&text_only))
        }
    }
}

/// The remote URL `read` finds for each of `directories` that has one, for the sources whose
/// projects take it from their directory; a clone has the URL it was given and reads nothing.
///
/// Read only for the directories that are not already associated, so a parent directory whose
/// repositories mostly are does not pay a `git` read for each one it then skips; the check in
/// `add_project`'s loop stays the authority, this one only saves the reads. They run a few at a
/// time on blocking threads (see `blocking_pass::each_blocking`), so a directory on a stalled mount
/// holds up its own read and no other, and a parent directory holding hundreds of repositories
/// does not take over the blocking pool. A directory whose read did not come back, because its
/// thread panicked, is simply absent: a project stored without a URL, not a failed association.
async fn directory_remote_urls(
    associated: &hostfs::identity::DirectoryIdentities,
    source: ProjectSource,
    directories: &[hostfs::identity::Resolved],
    read: impl Fn(&Path) -> Option<String> + Send + Sync + 'static,
) -> Result<HashMap<PathBuf, String>> {
    if source == ProjectSource::Git {
        return Ok(HashMap::new());
    }
    let unassociated: Vec<PathBuf> = directories
        .iter()
        .filter(|directory| !associated.contains_resolved(directory))
        .map(|directory| directory.path.clone())
        .collect();
    let urls = each_blocking(unassociated, move |directory| {
        let url = read(&directory);
        (directory, url)
    })
    .await;
    Ok(urls
        .into_iter()
        .filter_map(|(directory, url)| Some((directory, url?)))
        .collect())
}

/// The agent `detect_project_agent` finds for each of `directories` that is not already
/// associated, read like `directory_remote_urls`' reads: a few at a time on blocking threads. A
/// directory whose read did not come back is absent, which stores the project with no default
/// agent.
async fn directory_agents(
    state: &Arc<AppState>,
    associated: &hostfs::identity::DirectoryIdentities,
    directories: &[hostfs::identity::Resolved],
) -> HashMap<PathBuf, Option<AgentId>> {
    let unassociated: Vec<PathBuf> = directories
        .iter()
        .filter(|directory| !associated.contains_resolved(directory))
        .map(|directory| directory.path.clone())
        .collect();
    let state = state.clone();
    each_blocking(unassociated, move |directory| {
        let agent = detect_project_agent(&state, &directory);
        (directory, agent)
    })
    .await
    .into_iter()
    .collect()
}

/// Deletes the memory of the removed project `deleted`'s place, unless a project was added at the
/// place meanwhile, which reads it now. The removal stands either way, so a failure here is logged
/// and the memory kept, never raised.
fn delete_memory_of_removed(state: &Arc<AppState>, deleted: &Project) {
    let place = super::memory::place_of(deleted);
    match super::memory::project_at_place(&state.store, &deleted.host_id, &deleted.path, None) {
        Ok(None) => {
            if let Err(err) = super::memory::delete_all_and_announce(state, &place) {
                tracing::warn!(project = %deleted.id, %err, "deleting the removed project's memory failed; it is kept");
            }
        }
        Ok(Some(project)) => {
            tracing::info!(project = %deleted.id, at_place = %project.id, "the removed project's memory is kept: a project was added at its place meanwhile");
        }
        Err(err) => {
            tracing::warn!(project = %deleted.id, %err, "reading whether a project is at the removed project's place failed; its memory is kept");
        }
    }
}

/// Stores `project`, answering whether it was: `false` when the store's unique index on a
/// workspace's project paths refuses it. The claim and the identity check keep that from happening
/// for one directory twice; the index is the backstop for what they cannot tell apart, such as two
/// non-UTF-8 names that collide once converted to text. Any other failure is the caller's.
///
/// A project stored at a place whose memory was left behind takes it up again, which clients are
/// told (`orphaned_memory_list`).
fn insert_unless_associated(state: &AppState, project: &Project) -> Result<bool> {
    match state.store.insert_project(project) {
        Ok(()) => {
            // The project is stored either way; a failure to read the place's memory only leaves
            // clients to learn of it at their next `snapshot`.
            match state.store.has_memory(&super::memory::place_of(project)) {
                Ok(true) => super::memory::announce_orphaned(state),
                Ok(false) => {}
                Err(err) => {
                    tracing::warn!(project = %project.id, %err, "reading whether the new project's place holds memory failed")
                }
            }
            Ok(true)
        }
        Err(err) => {
            let err = anyhow::Error::from(err);
            let already = err
                .downcast_ref::<CodedError>()
                .is_some_and(|coded| coded.code == error_code::ALL_PROJECTS_ALREADY_ADDED);
            if already {
                Ok(false)
            } else {
                Err(err)
            }
        }
    }
}

/// The agent to store for a project associated with no default agent chosen: the one its
/// directory is set up for, unless that agent has been determined unavailable. Decided once, at
/// association, and stored like any chosen default; while availability is still undetermined the
/// detected agent is kept.
pub(super) fn detect_project_agent(state: &Arc<AppState>, directory: &Path) -> Option<AgentId> {
    crate::agents::detect::detect_agent(directory).filter(|agent| agent_is_available(state, *agent))
}

/// Archives the running sessions of the project `in_project` matches, the way the user's own
/// archive request does.
fn stop_project_sessions(
    state: &Arc<AppState>,
    admission: &ChangeAdmission,
    in_project: impl Fn(&Session) -> bool,
) -> Result<()> {
    // A process still exiting when its rows are gone is tolerated by `watch_exit` and the hook paths.
    // The deepest level goes first: archiving an owner is refused while a session
    // bound to it still has a process, and all of them are in this project. So the
    // sessions bound to a coordinator go before it, and it, bound to a hub
    // session, before the unbound ones. A hub session belongs to no project and
    // is not in this loop; a bound coordinator's binding to one is left as any bound
    // session's is, and goes with its record.
    let mut in_this_project = Vec::new();
    for live in state.live_sessions() {
        if let Some(session) = state.store.get_session(&live.id)? {
            if in_project(&session) {
                in_this_project.push(session);
            }
        }
    }
    let levels = in_this_project
        .iter()
        .map(|session| Ok((session.id.clone(), binding_depth(state, session)?)))
        .collect::<Result<HashMap<String, usize>>>()?;
    in_this_project.sort_by_key(|session| std::cmp::Reverse(levels[&session.id]));
    for session in in_this_project {
        archive_admitted(state, admission, &session.id)?;
    }
    Ok(())
}

/// Starts a git-status check of every project of `workspace_id`, concurrently; a project already
/// being checked is left alone. The statuses follow as `project_git_status` broadcasts, so this
/// returns as soon as the checks are started rather than waiting for them.
pub(super) fn refresh_git_status(state: &Arc<AppState>, workspace_id: &str) -> Result<()> {
    state.store.require_workspace(workspace_id)?;
    let projects: Vec<Project> = state
        .store
        .list_projects()?
        .into_iter()
        .filter(|project| project.workspace_id == workspace_id)
        .collect();
    project_git::status::refresh(state, projects);
    Ok(())
}

#[cfg(test)]
mod tests;
