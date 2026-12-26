//! Reading a configuration document back: what `inspect_configuration` answers without changing
//! anything, and what `import_configuration` then creates. `apps/daemon/PROTOCOL.md`
//! ("Configuration import") is the specification; the document and the findings are `protocol`
//! types, and the document is built by [`crate::config_document::export`].
//!
//! The document is untrusted input. Its paths and URLs are data to check against this machine,
//! never values to act on: a project's directory comes from one of four choices, each offered only
//! when its state allows, and every one of them ends in the ordinary association, which requires
//! an existing directory or clones a remote. An account's directory is proposed in the review and
//! created through the same checks as Add account; whether it shares its agent's default
//! configuration is not read, since turning that on modifies files outside Octoboard's own
//! directory. A document names no database id and no folder-trust state, so a project created here
//! is as untrusted as one added by hand.

mod accounts;
mod connectors;
mod progress;
mod projects;

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use anyhow::Result;

use crate::config_document::upgrade;
use crate::coordinator::{self, settings::SettingsChanges, workspaces::NewWorkspace};
use crate::project_git::remote_url;
use crate::protocol::{
    error_code, Account, AccountFallback, AccountName, AccountResolution, AgentId, CodedError,
    ConfigurationDocument, DirectoryChoice, DirectoryOffers, DocumentMemoryEntry, DocumentProject,
    DocumentSettings, DocumentWorkspace, ImportFailure, ImportItem, ImportItemState, ImportStatus,
    ImportedAccounts, ImportedConnector, ImportedProject, ImportedWorkspace, InspectedAccounts,
    InspectedConnector, InspectedProject, InspectedSettings, InspectedWorkspace, KeepAwakeWhen,
    MemoryDraft, MemoryTarget, MemoryWriter, OffersUnderCloneDir, PerAgent, ProjectAccount,
    ProjectAccountRef, ProjectResolution, SettingsSection, CONFIGURATION_FORMAT,
    CONFIGURATION_VERSION,
};
use crate::providers::SettingValue;
use crate::state::{AppState, RecordKey};

use accounts::{
    agent_settings_changes, announce_accounts, apply_accounts, index_account_resolutions,
    inspect_accounts, only_agents, prepare_accounts,
};
use connectors::{announce_connectors, apply_connectors, check_connectors, inspect_connectors};
use progress::Progress;
use projects::{
    clone_directory, derived_directory, exported_directory, is_foreign, place_project, probe_disk,
    probe_offers, Probe, PROBE_DEADLINE,
};

#[derive(Debug, Clone)]
pub struct Inspection {
    /// Absent when the document carries no settings.
    pub settings: Option<InspectedSettings>,
    /// The sections of Settings the document's settings carry, in Settings order.
    pub settings_sections: Vec<SettingsSection>,
    /// Absent when the document carries no accounts.
    pub accounts: Option<InspectedAccounts>,
    /// Absent when the document carries no connectors.
    pub connectors: Option<Vec<InspectedConnector>>,
    pub workspaces: Vec<InspectedWorkspace>,
    /// The version of every settings field, read before the current values `settings` shows.
    pub settings_versions: BTreeMap<String, u64>,
}

#[derive(Debug, Clone)]
pub struct Imported {
    /// The settings applied to this machine; absent unless the caller asked for them and they
    /// were applied.
    pub settings_applied: Option<DocumentSettings>,
    /// Why the settings asked for were not applied.
    pub settings_error: Option<ImportFailure>,
    /// The default clone directory written, which is written before anything is created and so
    /// stays written when the settings as a whole then could not be applied.
    pub clone_dir_applied: Option<String>,
    /// What came of the accounts; absent unless the caller asked for them.
    pub accounts: Option<ImportedAccounts>,
    /// What came of the connectors; absent unless the caller asked for them.
    pub connectors: Option<Vec<ImportedConnector>>,
    pub workspaces: Vec<ImportedWorkspace>,
}

/// What an import asks to apply. Workspaces and accounts are created only when asked for, the
/// application settings only of the sections in `settings`, and the default clone directory only
/// when `settings` lists `git` and `clone_dir` allows it too.
#[derive(Debug)]
pub struct ApplyOptions {
    /// The sections of the document's application settings to apply.
    pub settings: Vec<SettingsSection>,
    /// The resolutions for the document's accounts, when they are to be created.
    pub accounts: Option<Vec<AccountResolution>>,
    /// The agents whose part of the document's accounts is applied (read only with `accounts`):
    /// the agent's place in the added agents, its default account's name and flag, its accounts,
    /// its provider settings and its tags. `None` applies every agent the document carries; the
    /// Agent accounts switches are applied either way.
    pub agents: Option<Vec<AgentId>>,
    /// Create the document's workspaces and projects.
    pub workspaces: bool,
    /// Take the document's default clone directory, rather than keep this machine's own.
    pub clone_dir: bool,
    /// Create the document's connectors in the extension library.
    pub connectors: bool,
}

/// [`apply_reporting`] for the tests, which have no client to report progress to.
#[cfg(test)]
pub async fn apply(
    state: &Arc<AppState>,
    document: &serde_json::Value,
    resolutions: Vec<ProjectResolution>,
    options: ApplyOptions,
) -> Result<Imported> {
    apply_reporting(state, document, resolutions, options, None, None).await
}

/// The document `value` holds, upgraded to the current version, or the refusal that applies: it is
/// not one at all, it is of a version this daemon does not read, or it cannot be read. `format` and
/// `version` are looked at before the rest, since a document of another version may well have a
/// shape this one cannot read, and the useful answer to that is its version.
fn parse(value: &serde_json::Value) -> Result<ConfigurationDocument> {
    let unreadable = |detail: &str| {
        CodedError::raised(
            error_code::CONFIGURATION_UNREADABLE,
            format!("the configuration could not be read: {detail}"),
            &[("detail", detail)],
        )
    };
    let object = value
        .as_object()
        .ok_or_else(|| unreadable("it is not a JSON object"))?;
    if object.get("format").and_then(|format| format.as_str()) != Some(CONFIGURATION_FORMAT) {
        return Err(CodedError::raised(
            error_code::CONFIGURATION_NOT_RECOGNISED,
            "this is not a configuration document of this app",
            &[],
        ));
    }
    let version = object
        .get("version")
        .and_then(|version| version.as_u64())
        .ok_or_else(|| unreadable("`version` is not a whole number"))?;
    if !(u64::from(upgrade::OLDEST_VERSION)..=u64::from(CONFIGURATION_VERSION)).contains(&version) {
        return Err(CodedError::raised(
            error_code::CONFIGURATION_VERSION_UNSUPPORTED,
            format!(
                "the configuration is of version {version}; this version of the app reads versions {} to {}",
                upgrade::OLDEST_VERSION,
                CONFIGURATION_VERSION
            ),
            &[
                ("version", &version.to_string()),
                ("oldest", &upgrade::OLDEST_VERSION.to_string()),
                ("supported", &CONFIGURATION_VERSION.to_string()),
            ],
        ));
    }
    let mut upgraded = object.clone();
    upgrade::upgrade(&mut upgraded, version as u32).map_err(|detail| unreadable(&detail))?;
    let document: ConfigurationDocument =
        serde_json::from_value(serde_json::Value::Object(upgraded))
            .map_err(|err| unreadable(&err.to_string()))?;
    check_memories(&document).map_err(|detail| unreadable(&detail))?;
    check_connectors(&document).map_err(|detail| unreadable(&detail))?;
    Ok(document)
}

/// Refuses, with what is wrong, a workspace's memory entries that the memory tools would not hold:
/// an entry that breaks a rule of the entry, or more entries than a workspace holds. An entry is
/// named by its place in the workspace's list and its summary, which need not be unique. An
/// export only writes entries that were held, so only a hand-edited document meets this, and it is
/// refused as unreadable before anything is created, the inspection included, rather than
/// imported short of entries.
fn check_memories(document: &ConfigurationDocument) -> std::result::Result<(), String> {
    use crate::coordinator::memory::{checked_draft, MemoryRefusal};
    use crate::protocol::{MEMORY_MAX_CONTENT_BYTES, MEMORY_MAX_ENTRIES, MEMORY_MAX_SUMMARY_CHARS};
    for (index, workspace) in document.workspaces.iter().enumerate() {
        let at = format!("workspace {index} ({:?})", workspace.name.trim());
        let memories = workspace.memories.as_deref().unwrap_or_default();
        if memories.len() > MEMORY_MAX_ENTRIES {
            return Err(format!(
                "{at} carries {} memory entries, more than the {MEMORY_MAX_ENTRIES} a workspace holds",
                memories.len()
            ));
        }
        for (entry_index, entry) in memories.iter().enumerate() {
            let draft = MemoryDraft {
                summary: entry.summary.clone(),
                content: entry.content.clone(),
                local: None,
            };
            let entry_at = format!(
                "{at}, memory entry {entry_index} ({:?})",
                entry.summary.trim()
            );
            checked_draft(draft).map_err(|refusal| {
                let rule = match refusal {
                    MemoryRefusal::InvalidSummary => format!(
                        "the summary is not one line of 1 to {MEMORY_MAX_SUMMARY_CHARS} characters"
                    ),
                    MemoryRefusal::EmptyContent => "the content is blank".to_string(),
                    MemoryRefusal::ContentTooLong(bytes) => format!(
                        "the content is {bytes} bytes, more than {MEMORY_MAX_CONTENT_BYTES}"
                    ),
                    MemoryRefusal::StaleVersion(_)
                    | MemoryRefusal::Unknown
                    | MemoryRefusal::Full => {
                        unreachable!("checking a draft refuses only what breaks its rules")
                    }
                };
                format!("{entry_at}: {rule}")
            })?;
        }
    }
    Ok(())
}

/// The document's account references bound to this machine's accounts.
#[derive(Default)]
struct Rebinder {
    accounts: Vec<Account>,
}

struct WorkspaceAccounts {
    accounts: PerAgent<Option<String>>,
    fallbacks: Vec<AccountFallback>,
}

struct ProjectAccounts {
    accounts: PerAgent<ProjectAccount>,
    fallbacks: Vec<AccountFallback>,
}

impl Rebinder {
    /// The id of the account of `agent` named `name`, compared as account names are unique, without
    /// regard to case.
    fn find(&self, agent: AgentId, name: &str) -> Option<String> {
        let wanted = crate::accounts::account_name_key(name);
        self.accounts
            .iter()
            .find(|account| {
                account.agent == agent && crate::accounts::account_name_key(&account.name) == wanted
            })
            .map(|account| account.id.clone())
    }

    /// A workspace's reference: the matching account, or the default account (`None`) both for no
    /// reference and, listed in `fallbacks`, for a name that matches none.
    fn workspace_reference(
        &self,
        agent: AgentId,
        reference: &Option<AccountName>,
        fallbacks: &mut Vec<AccountFallback>,
    ) -> Option<String> {
        let AccountName { name } = reference.as_ref()?;
        let found = self.find(agent, name);
        if found.is_none() {
            fallbacks.push(AccountFallback {
                agent,
                name: name.to_string(),
            });
        }
        found
    }

    /// A project's reference: the matching account, or the default account pinned (`Default`, not
    /// `Inherit`) for a name that matches none, listed in `fallbacks`.
    fn project_reference(
        &self,
        agent: AgentId,
        reference: &ProjectAccountRef,
        fallbacks: &mut Vec<AccountFallback>,
    ) -> ProjectAccount {
        match reference {
            ProjectAccountRef::Inherit => ProjectAccount::Inherit,
            ProjectAccountRef::Default => ProjectAccount::Default,
            ProjectAccountRef::Account { name } => match self.find(agent, name) {
                Some(id) => ProjectAccount::Account { id },
                None => {
                    fallbacks.push(AccountFallback {
                        agent,
                        name: name.to_string(),
                    });
                    ProjectAccount::Default
                }
            },
        }
    }

    fn workspace(&self, workspace: &DocumentWorkspace) -> WorkspaceAccounts {
        let mut fallbacks = Vec::new();
        WorkspaceAccounts {
            accounts: PerAgent::from_fn(|agent| {
                self.workspace_reference(agent, workspace.accounts.get(agent), &mut fallbacks)
            }),
            fallbacks,
        }
    }

    fn project(&self, project: &DocumentProject) -> ProjectAccounts {
        let mut fallbacks = Vec::new();
        ProjectAccounts {
            accounts: PerAgent::from_fn(|agent| {
                self.project_reference(agent, project.accounts.get(agent), &mut fallbacks)
            }),
            fallbacks,
        }
    }
}

/// The values in effect of the settings a document carries, out of every provider's.
fn exported_in_effect(
    in_effect: BTreeMap<String, BTreeMap<String, Option<SettingValue>>>,
) -> BTreeMap<String, BTreeMap<String, Option<SettingValue>>> {
    crate::providers::settings_where(in_effect, |setting, _| setting.exported)
}

/// The entries of an exported `agent_tags` object that name an agent this build knows; a document
/// from a build that knows more agents lists keys this one skips.
fn known_agent_tags(
    tags: &BTreeMap<String, Vec<String>>,
) -> impl Iterator<Item = (String, Vec<String>)> + '_ {
    tags.iter()
        .filter(|(name, _)| AgentId::from_wire_name(name).is_some())
        .map(|(name, tags)| (name.clone(), tags.clone()))
}

/// The default clone directory `text` stands for on this machine (`~/` expanded), or `None` for
/// blank text or text that is neither absolute nor starts with `~/`: a document may carry anything,
/// and an unusable directory is left out rather than refusing the settings.
fn usable_clone_dir(text: Option<&str>) -> Option<String> {
    let text = text?.trim();
    if text.is_empty() {
        return None;
    }
    coordinator::validate::absolute_path(text)
        .ok()
        .map(|path| path.to_string_lossy().into_owned())
}

/// The language tag of a document to apply: one this build offers.
fn offered_language(tag: Option<&str>) -> Option<String> {
    tag.filter(|tag| crate::interface_language::is_offered(tag))
        .map(str::to_string)
}

/// The choice of when Prevent sleep holds in a document to apply: one this build knows.
fn known_keep_awake_when(name: Option<&str>) -> Option<KeepAwakeWhen> {
    name.and_then(KeepAwakeWhen::from_wire_name)
}

/// The write of the default clone directory `dir`, before anything is created.
fn clone_dir_changes(dir: &str) -> SettingsChanges {
    SettingsChanges {
        default_clone_dir: Some(dir.to_string()),
        ..Default::default()
    }
}

/// The write of the document's application settings, once everything else is done: the keys it
/// carries, the language only where this build offers it and the choice of when to hold only where
/// this build knows it.
fn application_settings_changes(settings: &DocumentSettings) -> SettingsChanges {
    SettingsChanges {
        auto_close_idle_shell_terminals: settings.auto_close_idle_shell_terminals,
        auto_pull_repositories: settings.auto_pull_repositories,
        auto_delete_unresumable_archives: settings.auto_delete_unresumable_archives,
        auto_approve_session_requests: settings.auto_approve_session_requests,
        auto_approve_resume_requests: settings.auto_approve_resume_requests,
        auto_approve_branch_claims: settings.auto_approve_branch_claims,
        auto_approve_extension_changes: settings.auto_approve_extension_changes,
        auto_approve_account_switches: settings.auto_approve_account_switches,
        auto_approve_handoffs: settings.auto_approve_handoffs,
        auto_approve_scheduled_task_changes: settings.auto_approve_scheduled_task_changes,
        ask_questions_as_choices: settings.ask_questions_as_choices,
        keep_sessions_in_own_project: settings.keep_sessions_in_own_project,
        interface_language: offered_language(settings.interface_language.as_deref()),
        resume_sessions_on_start: settings.resume_sessions_on_start,
        keep_awake: settings.keep_awake,
        keep_awake_when: known_keep_awake_when(settings.keep_awake_when.as_deref()),
        // Written before the projects.
        default_clone_dir: None,
        git_workflow: settings.git_workflow.map(Into::into).unwrap_or_default(),
        ..Default::default()
    }
}

/// The versions `changes` is based on: those of the fields it writes among the `read` ones, none
/// where the import is not checked.
fn based_on(
    changes: &SettingsChanges,
    read: Option<&BTreeMap<String, u64>>,
) -> BTreeMap<String, u64> {
    read.map(|read| changes.versions_read(read))
        .unwrap_or_default()
}

/// Reads the document and answers, per project, which directory choices its state allows and the
/// account references that fall back. Changes nothing.
///
/// The existence checks run on blocking threads a few at a time (see [`probe_offers`]), so a
/// document of hundreds of projects does not take over the blocking pool, and the whole set has a
/// deadline: a path on a stalled mount holds its thread for as long as the mount stalls, and the
/// answer does not wait for it. A project whose check did not come back is offered nothing.
pub async fn inspect(state: &Arc<AppState>, document: &serde_json::Value) -> Result<Inspection> {
    let document = parse(document)?;
    // Before any current value is read: a change in between then leaves the versions behind the
    // values, which only makes the import conflict, never overwrite.
    let settings_versions = state.settings_versions()?;
    let host_accounts = state.store.list_accounts()?;
    let rebinder = Rebinder {
        accounts: host_accounts,
    };
    let accounts = match &document.accounts {
        Some(document_accounts) => Some(inspect_accounts(state, document_accounts, &rebinder)?),
        None => None,
    };
    let connectors = match &document.connectors {
        Some(connectors) => Some(inspect_connectors(state, connectors)?),
        None => None,
    };
    let clone_dir = state.store.default_clone_dir()?;

    // The document's own clone directory, where an import could take it and it is another one: the
    // review shows the targets of whichever the user chooses.
    let document_clone_dir = document
        .settings
        .as_ref()
        .and_then(|settings| usable_clone_dir(settings.default_clone_dir.as_deref()))
        .filter(|dir| *dir != clone_dir);

    // `exported` is the same under either directory, so only the first set checks it.
    let probes_under = |dir: &str, with_exported: bool| {
        let mut probes = Vec::new();
        for (workspace, document_workspace) in document.workspaces.iter().enumerate() {
            for (project, document_project) in document_workspace.projects.iter().enumerate() {
                probes.push(Probe {
                    workspace,
                    project,
                    exported: exported_directory(&document_project.path).filter(|_| with_exported),
                    derived: derived_directory(dir, &document_project.path),
                    clone: document_project
                        .remote_url
                        .as_deref()
                        .and_then(|url| clone_directory(dir, url)),
                });
            }
        }
        probes
    };
    // Both sets run at once, so the one deadline bounds the whole inspection.
    let (mut offers, mut offers_in_document_dir) = tokio::join!(
        probe_offers(probes_under(&clone_dir, true), PROBE_DEADLINE, probe_disk),
        async {
            match &document_clone_dir {
                Some(dir) => {
                    Some(probe_offers(probes_under(dir, false), PROBE_DEADLINE, probe_disk).await)
                }
                None => None,
            }
        }
    );

    let resume_sessions_on_start_now = state.store.resume_sessions_on_start()?;
    let keep_awake_now = state.store.keep_awake()?;
    let keep_awake_when_now = state.store.keep_awake_when()?;
    // A key the document does not carry is reported as this machine's own, so its line reads as no
    // change; `settings_sections` says which sections the document carries.
    let settings = match &document.settings {
        Some(settings) => {
            let auto_close_idle_shell_terminals = state.store.auto_close_idle_shell_terminals()?;
            let auto_pull_repositories = state.store.auto_pull_repositories()?;
            let auto_delete_unresumable_archives =
                state.store.auto_delete_unresumable_archives()?;
            let auto_approve_session_requests = state.store.auto_approve_session_requests()?;
            let auto_approve_resume_requests = state.store.auto_approve_resume_requests()?;
            let auto_approve_branch_claims = state.store.auto_approve_branch_claims()?;
            let auto_approve_extension_changes = state.store.auto_approve_extension_changes()?;
            let auto_approve_account_switches = state.store.auto_approve_account_switches()?;
            let auto_approve_handoffs = state.store.auto_approve_handoffs()?;
            let auto_approve_scheduled_task_changes =
                state.store.auto_approve_scheduled_task_changes()?;
            let ask_questions_as_choices = state.store.ask_questions_as_choices()?;
            let keep_sessions_in_own_project = state.store.keep_sessions_in_own_project()?;
            let git_workflow = state.store.git_workflow_settings()?;
            Some(InspectedSettings {
                auto_close_idle_shell_terminals: settings
                    .auto_close_idle_shell_terminals
                    .unwrap_or(auto_close_idle_shell_terminals),
                current_auto_close_idle_shell_terminals: auto_close_idle_shell_terminals,
                auto_pull_repositories: settings
                    .auto_pull_repositories
                    .unwrap_or(auto_pull_repositories),
                current_auto_pull_repositories: auto_pull_repositories,
                auto_delete_unresumable_archives: settings
                    .auto_delete_unresumable_archives
                    .unwrap_or(auto_delete_unresumable_archives),
                current_auto_delete_unresumable_archives: auto_delete_unresumable_archives,
                auto_approve_session_requests: settings
                    .auto_approve_session_requests
                    .unwrap_or(auto_approve_session_requests),
                current_auto_approve_session_requests: auto_approve_session_requests,
                auto_approve_resume_requests: settings
                    .auto_approve_resume_requests
                    .unwrap_or(auto_approve_resume_requests),
                current_auto_approve_resume_requests: auto_approve_resume_requests,
                auto_approve_branch_claims: settings
                    .auto_approve_branch_claims
                    .unwrap_or(auto_approve_branch_claims),
                current_auto_approve_branch_claims: auto_approve_branch_claims,
                auto_approve_extension_changes: settings
                    .auto_approve_extension_changes
                    .unwrap_or(auto_approve_extension_changes),
                current_auto_approve_extension_changes: auto_approve_extension_changes,
                auto_approve_account_switches: settings
                    .auto_approve_account_switches
                    .unwrap_or(auto_approve_account_switches),
                current_auto_approve_account_switches: auto_approve_account_switches,
                auto_approve_handoffs: settings
                    .auto_approve_handoffs
                    .unwrap_or(auto_approve_handoffs),
                current_auto_approve_handoffs: auto_approve_handoffs,
                auto_approve_scheduled_task_changes: settings
                    .auto_approve_scheduled_task_changes
                    .unwrap_or(auto_approve_scheduled_task_changes),
                current_auto_approve_scheduled_task_changes: auto_approve_scheduled_task_changes,
                ask_questions_as_choices: settings
                    .ask_questions_as_choices
                    .unwrap_or(ask_questions_as_choices),
                current_ask_questions_as_choices: ask_questions_as_choices,
                keep_sessions_in_own_project: settings
                    .keep_sessions_in_own_project
                    .unwrap_or(keep_sessions_in_own_project),
                current_keep_sessions_in_own_project: keep_sessions_in_own_project,
                resume_sessions_on_start: settings
                    .resume_sessions_on_start
                    .unwrap_or(resume_sessions_on_start_now),
                current_resume_sessions_on_start: resume_sessions_on_start_now,
                keep_awake: settings.keep_awake.unwrap_or(keep_awake_now),
                current_keep_awake: keep_awake_now,
                keep_awake_when: known_keep_awake_when(settings.keep_awake_when.as_deref())
                    .unwrap_or(keep_awake_when_now),
                current_keep_awake_when: keep_awake_when_now,
                git_workflow: settings.git_workflow.unwrap_or(git_workflow),
                current_git_workflow: git_workflow,
                default_clone_dir: usable_clone_dir(settings.default_clone_dir.as_deref()),
                foreign_default_clone_dir: settings
                    .default_clone_dir
                    .as_deref()
                    .is_some_and(|text| is_foreign(text.trim())),
                current_default_clone_dir: clone_dir,
            })
        }
        None => None,
    };
    let settings_sections = document
        .settings
        .as_ref()
        .map(DocumentSettings::carried_sections)
        .unwrap_or_default();
    let workspaces = document
        .workspaces
        .iter()
        .enumerate()
        .map(|(workspace, document_workspace)| InspectedWorkspace {
            name: document_workspace.name.clone(),
            account_fallbacks: rebinder.workspace(document_workspace).fallbacks,
            projects: document_workspace
                .projects
                .iter()
                .enumerate()
                .map(|(project, document_project)| {
                    // A probe that did not come back is absent: nothing is offered.
                    let offers = offers.remove(&(workspace, project)).unwrap_or_default();
                    let exported_path = offers.exported_path.clone();
                    InspectedProject {
                        name: document_project.name.clone(),
                        path: document_project.path.clone(),
                        foreign_path: is_foreign(&document_project.path),
                        remote_url: document_project
                            .remote_url
                            .as_deref()
                            .map(remote_url::without_credentials),
                        default: offers.default_choice(),
                        offers,
                        in_document_clone_dir: offers_in_document_dir.as_mut().map(|all| {
                            let under = all.remove(&(workspace, project)).unwrap_or_default();
                            let offers = DirectoryOffers {
                                exported_path: exported_path.clone(),
                                ..under
                            };
                            OffersUnderCloneDir {
                                default: offers.default_choice(),
                                offers,
                            }
                        }),
                        account_fallbacks: rebinder.project(document_project).fallbacks,
                    }
                })
                .collect(),
        })
        .collect();
    Ok(Inspection {
        settings,
        settings_sections,
        accounts,
        connectors,
        workspaces,
        settings_versions,
    })
}

/// The resolutions keyed by project, refused as a whole when one cannot be right.
fn index_resolutions(
    document: &ConfigurationDocument,
    resolutions: Vec<ProjectResolution>,
) -> Result<HashMap<(usize, usize), DirectoryChoice>> {
    let mut chosen = HashMap::new();
    for resolution in resolutions {
        let ProjectResolution {
            workspace,
            project,
            choice,
        } = resolution;
        let invalid = |reason: &str| {
            CodedError::raised(
                error_code::IMPORT_RESOLUTION_INVALID,
                format!("resolution for workspace {workspace}, project {project}: {reason}"),
                &[
                    ("workspace", &workspace.to_string()),
                    ("project", &project.to_string()),
                ],
            )
        };
        let exists = document
            .workspaces
            .get(workspace)
            .is_some_and(|workspace| project < workspace.projects.len());
        if !exists {
            return Err(invalid("the document has no such project"));
        }
        if let DirectoryChoice::Directory { path } = &choice {
            coordinator::validate::absolute_path(path)
                .map_err(|_| invalid("the directory is not absolute"))?;
        }
        if chosen.insert((workspace, project), choice).is_some() {
            return Err(invalid("the project is resolved twice"));
        }
    }
    Ok(chosen)
}

/// The new workspace a document workspace describes, its account references bound as `accounts` says.
fn new_workspace(
    document_workspace: DocumentWorkspace,
    accounts: WorkspaceAccounts,
) -> NewWorkspace {
    NewWorkspace {
        name: document_workspace.name,
        default_agent: document_workspace.default_agent,
        project_session_agent: document_workspace.project_session_agent,
        accounts: accounts.accounts,
        launch: crate::config_document::exported_launches(document_workspace.launch),
        project_session_launch: crate::config_document::exported_launches(
            document_workspace.project_session_launch,
        ),
        icon: document_workspace.icon,
        hub_session_prompt: document_workspace.hub_session_prompt,
    }
}

/// `err` with the workspace it refuses named (`workspace_name`) when it is a refused avatar: a document
/// may carry several workspaces, and the refusal has to say whose avatar it is.
fn naming_workspace(mut err: anyhow::Error, name: &str) -> anyhow::Error {
    if let Some(coded) = err.downcast_mut::<CodedError>() {
        if coded.code == error_code::ICON_NOT_AN_IMAGE || coded.code == error_code::ICON_TOO_LARGE {
            coded
                .params
                .insert("workspace_name".to_string(), name.trim().to_string());
        }
    }
    err
}

/// Creates a workspace for each workspace of the document and associates its projects as `resolutions`
/// say, through the same association a hand-added project goes through.
///
/// The document's workspaces are created only when `options.workspaces`; without it no workspace or
/// project is created and `resolutions` are not read.
///
/// What can be refused without side effects is refused before the first workspace is created: the
/// document, the resolutions, whatever `create_workspace` would refuse of any workspace, and a request
/// for settings, accounts or an agent's part of them the document does not carry. After that
/// nothing is undone and nothing is thrown away: a workspace that cannot be created, a project that
/// cannot be placed, or settings that cannot be applied is reported in the result, and the rest
/// carry on. A workspace whose projects all failed is still created.
///
/// The document's accounts are created only when `options.accounts` (the resolutions for them) is
/// given, first, so the workspaces' and projects' account references bind to them; see
/// [`apply_accounts`]. With `options.agents` only those agents' parts of them are applied (one the
/// document carries nothing for is refused), and an account of another agent is neither created
/// nor reused, so a reference to it falls back as one to an account left out does, except that a
/// reference to an unlisted agent's account still binds to a same-named account already on this
/// machine.
///
/// The document's application settings are applied only for the sections `options.settings` lists
/// (a section listed twice counts once, and one the document does not carry is refused), last,
/// through the path a settings update takes, since they change how this machine behaves rather than
/// add something to it. The keys of the other sections are neither applied nor echoed back. The one
/// exception to the order is the default clone directory, which is written before anything is
/// created when `git` is listed and `options.clone_dir` allows it, so a project cloned by the same
/// import goes where the user's choice puts it; without `options.clone_dir` this machine's own
/// directory stays and is the one used. Where the settings then fail to apply, the directory stays
/// written and is reported as `clone_dir_applied`. A directory the document carries that is not
/// usable here (neither absolute nor starting with `~/`) is left out. The settings of the Agent
/// accounts section are applied with the accounts (see [`apply_accounts`]), a document of an
/// earlier version having been upgraded so that they are there.
///
/// With `settings_versions`, the settings versions the preview read, every settings field the
/// import writes is checked against them: the import is refused with `write_conflict` before
/// anything is created when one has changed since, and each settings write is checked again as it
/// is applied, where a conflict is reported as that write's failure like any other.
///
/// Projects are placed one at a time, so a clone, which may run for minutes, holds one blocking
/// thread for its whole length and no document, however large, holds more.
///
/// With an `import_id`, every item is announced as waiting once nothing can be refused any more,
/// in the order they are handled, and then reported as each is (`configuration_import_progress`;
/// see [`ImportItem`]): the clone directory, the accounts and the Agent accounts settings, the
/// workspaces and their projects, the connectors, the application settings. A project with no resolution is left
/// out and never announced. A workspace is `done` as soon as it is created, its projects reporting
/// for themselves after it. What can fail of the accounts runs before the announcements; the
/// reads after them, of this machine's clone directory and of the accounts the workspaces bind to,
/// and the store's writes of a created workspace's memory entries, can still fail, which ends the
/// import with an error reply.
///
/// The document's connectors are created only when `options.connectors` (a document that carries
/// none being refused with `import_connectors_missing`), after the workspaces, so a rule naming one
/// of the document's workspaces binds to the workspace created for it and one naming a workspace that
/// was not created is left out; see [`apply_connectors`]. A connector whose name the library has
/// already is kept as it is.
///
/// Each workspace created receives the memory entries its document carries, each with a new id, as
/// the user's, written at the time of the import, in the document's order; they were checked when
/// the document was read (see `parse`).
pub async fn apply_reporting(
    state: &Arc<AppState>,
    document: &serde_json::Value,
    resolutions: Vec<ProjectResolution>,
    options: ApplyOptions,
    import_id: Option<String>,
    settings_versions: Option<BTreeMap<String, u64>>,
) -> Result<Imported> {
    let ApplyOptions {
        settings: settings_sections,
        accounts,
        agents: apply_agents,
        workspaces: apply_workspaces,
        clone_dir: apply_clone_dir,
        connectors: apply_connectors_asked,
    } = options;
    let progress = Progress::new(state, import_id);
    let mut document = parse(document)?;
    let mut chosen = if apply_workspaces {
        index_resolutions(&document, resolutions)?
    } else {
        document.workspaces.clear();
        HashMap::new()
    };
    let settings_sections = SettingsSection::normalized(&settings_sections);
    if let Some(section) = settings_sections.iter().find(|section| {
        !document
            .settings
            .as_ref()
            .is_some_and(|settings| settings.carries(**section))
    }) {
        let name = section.wire_name();
        return Err(CodedError::raised(
            error_code::IMPORT_SETTINGS_MISSING,
            format!("the document carries no `{name}` settings to apply"),
            &[("section", name)],
        ));
    }
    // From here on the settings are those of the sections asked for, and none when no section is.
    document.settings = document
        .settings
        .take()
        .filter(|_| !settings_sections.is_empty())
        .map(|settings| settings.only(&settings_sections));
    let account_choices = match accounts {
        None => None,
        Some(resolutions) => {
            let document_accounts = document.accounts.as_ref().ok_or_else(|| {
                CodedError::raised(
                    error_code::IMPORT_ACCOUNTS_MISSING,
                    "the document carries no accounts to create",
                    &[],
                )
            })?;
            // Resolved against the whole document, so one for an agent left out is no refusal.
            let choices = index_account_resolutions(document_accounts, resolutions)?;
            if let Some(agents) = &apply_agents {
                let only = only_agents(document_accounts, agents)?;
                document.accounts = Some(only);
            }
            Some(choices)
        }
    };
    let account_step = account_choices.zip(document.accounts.as_ref());
    let connectors_asked = if apply_connectors_asked {
        Some(document.connectors.take().ok_or_else(|| {
            CodedError::raised(
                error_code::IMPORT_CONNECTORS_MISSING,
                "the document carries no connectors to create",
                &[],
            )
        })?)
    } else {
        None
    };

    // The directory this import writes: the document's, when it is usable here and the user takes
    // it.
    let clone_dir_choice = document
        .settings
        .as_ref()
        .and_then(|settings| usable_clone_dir(settings.default_clone_dir.as_deref()))
        .filter(|_| apply_clone_dir);
    if let Some(read) = &settings_versions {
        let mut changes = Vec::new();
        if let Some(dir) = &clone_dir_choice {
            changes.push(clone_dir_changes(dir));
        }
        if let Some(settings) = &document.settings {
            changes.push(application_settings_changes(settings));
        }
        // Those of the agents the import applies, the accounts having been reduced to them above.
        let agent_settings = account_step
            .as_ref()
            .and_then(|(_, accounts)| accounts.agent_settings.as_ref());
        if let Some(settings) = agent_settings {
            changes.push(agent_settings_changes(settings));
        }
        let written: BTreeMap<String, u64> = changes
            .iter()
            .flat_map(|changes| changes.versions_read(read))
            .collect();
        state.check_versions(&RecordKey::Settings, &written)?;
    }

    // What `create_workspace` would refuse of any workspace is refused before the first account is
    // created; the account references are not bound yet, and nothing in the check depends on them.
    let unbound = Rebinder::default();
    for document_workspace in &document.workspaces {
        let new = new_workspace(
            document_workspace.clone(),
            unbound.workspace(document_workspace),
        );
        coordinator::workspaces::check_new_workspace(state, &new)
            .map_err(|err| naming_workspace(err, &new.name))?;
    }

    let accounts_ready = match account_step {
        Some((account_choices, document_accounts)) => Some((
            document_accounts,
            account_choices,
            prepare_accounts(state, document_accounts)?,
        )),
        None => None,
    };
    if clone_dir_choice.is_some() {
        progress.waiting(ImportItem::CloneDir);
    }
    if let Some((document_accounts, account_choices, prepared)) = &accounts_ready {
        announce_accounts(document_accounts, prepared, account_choices, &progress);
    }
    for (workspace_index, document_workspace) in document.workspaces.iter().enumerate() {
        progress.waiting(ImportItem::Workspace {
            workspace: workspace_index,
        });
        for project_index in 0..document_workspace.projects.len() {
            if chosen.contains_key(&(workspace_index, project_index)) {
                progress.waiting(ImportItem::Project {
                    workspace: workspace_index,
                    project: project_index,
                });
            }
        }
    }
    if let Some(connectors) = &connectors_asked {
        announce_connectors(connectors, &progress);
    }
    if document.settings.is_some() {
        progress.waiting(ImportItem::Settings);
    }

    // After everything that can be refused is, and before any account or project is created: a
    // clone made by this import goes into the directory in effect once the user's choice is made.
    // A failure is reported with the settings, which are then left unapplied.
    let (mut clone_dir_applied, mut clone_dir_error) = (None, None);
    if let Some(dir) = clone_dir_choice {
        progress.report(ImportItem::CloneDir, ImportItemState::Creating);
        let changes = clone_dir_changes(&dir);
        let base = based_on(&changes, settings_versions.as_ref());
        match coordinator::settings::update_settings_checked(state, changes, &base).await {
            Ok(()) => {
                clone_dir_applied = Some(dir);
                progress.report(ImportItem::CloneDir, ImportItemState::Done);
            }
            Err(err) => {
                let failure = ImportFailure::of(&err);
                progress.failed(ImportItem::CloneDir, &failure);
                clone_dir_error = Some(failure);
            }
        }
    }
    let clone_dir = state.store.default_clone_dir()?;

    let imported_accounts = match accounts_ready {
        Some((document_accounts, account_choices, prepared)) => Some(
            apply_accounts(
                state,
                document_accounts,
                prepared,
                account_choices,
                &progress,
                settings_versions.as_ref(),
            )
            .await,
        ),
        None => None,
    };
    // After the accounts, so a reference binds to one the import created.
    let rebinder = Rebinder {
        accounts: state.store.list_accounts()?,
    };

    let mut prepared = Vec::new();
    for document_workspace in document.workspaces {
        let accounts = rebinder.workspace(&document_workspace);
        let fallbacks = accounts.fallbacks.clone();
        let projects = document_workspace.projects.clone();
        let memories = document_workspace.memories.clone().unwrap_or_default();
        prepared.push((
            new_workspace(document_workspace, accounts),
            fallbacks,
            projects,
            memories,
        ));
    }

    let mut imported = Vec::new();
    for (workspace_index, (new, account_fallbacks, document_projects, memories)) in
        prepared.into_iter().enumerate()
    {
        let name = new.name.clone();
        let workspace_item = ImportItem::Workspace {
            workspace: workspace_index,
        };
        progress.report(workspace_item.clone(), ImportItemState::Creating);
        let created = match coordinator::workspaces::create_workspace(state, new) {
            Ok(created) => created,
            Err(err) => {
                let failure = ImportFailure::of(&err);
                progress.failed(workspace_item, &failure);
                for project_index in 0..document_projects.len() {
                    if chosen.contains_key(&(workspace_index, project_index)) {
                        progress.report(
                            ImportItem::Project {
                                workspace: workspace_index,
                                project: project_index,
                            },
                            ImportItemState::NotAttempted,
                        );
                    }
                }
                let projects = document_projects
                    .iter()
                    .map(|project| ImportedProject::not_attempted(&project.name))
                    .collect();
                imported.push(ImportedWorkspace {
                    workspace: None,
                    name,
                    status: ImportStatus::Failed,
                    error: Some(failure),
                    account_fallbacks: Vec::new(),
                    projects,
                });
                continue;
            }
        };
        // Part of creating the workspace, before it is done. The entries were checked with the
        // document and the workspace is new, so a write can only fail as the store does.
        // Stored last first, so that the index, which lists the latest stored first of entries
        // saved in one millisecond, keeps the document's order.
        for entry in memories.into_iter().rev() {
            save_imported_memory(state, &created.id, entry)?;
        }
        // The workspace is done once it exists; its projects report for themselves.
        progress.report(workspace_item, ImportItemState::Done);
        let mut projects = Vec::new();
        for (project_index, project) in document_projects.into_iter().enumerate() {
            let outcome = match chosen.remove(&(workspace_index, project_index)) {
                None => ImportedProject::left_out(&project.name),
                Some(choice) => {
                    let item = ImportItem::Project {
                        workspace: workspace_index,
                        project: project_index,
                    };
                    progress.report(
                        item.clone(),
                        match choice {
                            DirectoryChoice::Clone => ImportItemState::Cloning,
                            _ => ImportItemState::Creating,
                        },
                    );
                    let accounts = rebinder.project(&project);
                    let outcome =
                        place_project(state, &created.id, project, accounts, &choice, &clone_dir)
                            .await;
                    match &outcome.error {
                        Some(failure) => progress.failed(item, failure),
                        None => progress.report(item, ImportItemState::Done),
                    }
                    outcome
                }
            };
            projects.push(outcome);
        }
        imported.push(ImportedWorkspace {
            workspace: Some(created.id),
            name: created.name,
            status: ImportStatus::Created,
            error: None,
            account_fallbacks,
            projects,
        });
    }

    // After the workspaces, so a rule naming one of the document's workspaces binds to the workspace
    // created for it.
    let imported_connectors = match connectors_asked {
        Some(connectors) => {
            let workspaces: Vec<Option<String>> = imported
                .iter()
                .map(|workspace| workspace.workspace.clone())
                .collect();
            Some(apply_connectors(state, connectors, &workspaces, &progress).await)
        }
        None => None,
    };

    let (mut settings_applied, mut settings_error) = (None, clone_dir_error);
    if let Some(failure) = &settings_error {
        // The settings are then left unapplied, which the item says as the result does.
        progress.failed(ImportItem::Settings, failure);
    }
    if let Some(settings) = document.settings.filter(|_| settings_error.is_none()) {
        progress.report(ImportItem::Settings, ImportItemState::Creating);
        let interface_language = offered_language(settings.interface_language.as_deref());
        let changes = application_settings_changes(&settings);
        let keep_awake_when = changes.keep_awake_when;
        let base = based_on(&changes, settings_versions.as_ref());
        match coordinator::settings::update_settings_checked(state, changes, &base).await {
            // The echo says what was applied, so the directory only where it was written above, the
            // language only where this build offers it and the choice of when to hold only where
            // this build knows it.
            Ok(()) => {
                settings_applied = Some(DocumentSettings {
                    default_clone_dir: clone_dir_applied.clone(),
                    interface_language,
                    keep_awake_when: keep_awake_when.map(|when| when.wire_name().to_string()),
                    ..settings
                });
                progress.report(ImportItem::Settings, ImportItemState::Done);
            }
            Err(err) => {
                let failure = ImportFailure::of(&err);
                progress.failed(ImportItem::Settings, &failure);
                settings_error = Some(failure);
            }
        }
    }
    Ok(Imported {
        settings_applied,
        settings_error,
        clone_dir_applied,
        accounts: imported_accounts,
        connectors: imported_connectors,
        workspaces: imported,
    })
}

/// Stores `entry` in the workspace `workspace_id` an import has just created, with a new id, not
/// local, as the user's, created now: the session that wrote it is on another machine, and the
/// times and version it had there say nothing of this one. Every client hears of it
/// (`memory_saved`): the workspace was published when it was created.
fn save_imported_memory(
    state: &Arc<AppState>,
    workspace_id: &str,
    entry: DocumentMemoryEntry,
) -> Result<()> {
    let draft = MemoryDraft {
        summary: entry.summary,
        content: entry.content,
        local: Some(false),
    };
    let summary = draft.summary.clone();
    coordinator::memory::save_and_announce(
        state,
        &crate::protocol::MemoryScope::Workspace {
            workspace_id: workspace_id.to_string(),
        },
        &MemoryTarget::Create,
        draft,
        &MemoryWriter::User,
    )?
    .map(drop)
    .map_err(|refusal| {
        anyhow::anyhow!(
            "the memory entry {summary:?} checked with the document was refused: {refusal:?}"
        )
    })
}

impl ImportFailure {
    fn of(err: &anyhow::Error) -> Self {
        let (code, params, message) = crate::protocol::error_parts(err);
        Self {
            code,
            params,
            message,
        }
    }
}

impl ImportedProject {
    fn not_attempted(name: &str) -> Self {
        Self {
            status: ImportStatus::NotAttempted,
            ..Self::left_out(name)
        }
    }

    fn left_out(name: &str) -> Self {
        Self {
            name: name.to_string(),
            status: ImportStatus::LeftOut,
            via: None,
            project: None,
            error: None,
            account_fallbacks: Vec::new(),
        }
    }
}

fn failed(name: String, err: anyhow::Error) -> ImportedProject {
    ImportedProject {
        name,
        status: ImportStatus::Failed,
        via: None,
        project: None,
        error: Some(ImportFailure::of(&err)),
        account_fallbacks: Vec::new(),
    }
}

#[cfg(test)]
mod tests;
