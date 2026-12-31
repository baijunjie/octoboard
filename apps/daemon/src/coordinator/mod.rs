//! The coordinator role: what each control-socket request does to the stored workspaces, projects and
//! sessions, and which host-role work it triggers — including the launch flow every way of starting
//! a session goes through.
//!
//! This file dispatches each request; the submodules carry the requests out:
//!
//! - [`workspaces`], [`projects`]: creating, changing and removing workspaces and projects.
//! - [`workspace_workdir`]: a workspace's working directory, with the hub session's instruction file
//!   written into it, and its removal.
//! - [`open`], [`resume`], [`launch`]: opening a session, resuming one, and starting and stopping
//!   the agent process of a session, with the checks of its launch settings.
//! - [`bindings`]: which session reports to which: binding, transferring and releasing a session.
//! - [`handoff`]: handing a session off to a new session of another agent, which takes its whole
//!   place.
//! - [`lifecycle`]: archiving and deleting sessions with what goes with them, and their title, pin,
//!   lock and colour.
//! - [`account_switch`], [`model_change`], [`account_sharing`]: moving a session to another
//!   account, or to another model or effort, and a change of an account's sharing, which ends and
//!   resumes its idle sessions.
//! - [`restart`]: what those three share when they restart a session's process.
//! - [`auto_switch`]: moving a session to another account, or resuming it on its own, when a turn
//!   stops on the usage limit.
//! - [`accounts`], [`settings`]: the accounts and the agent list, and the settings.
//! - [`processes`]: the process trees a client lists, stops or keeps, and an archive's
//!   confirmation lists.
//! - [`scheduled_tasks`]: the scheduled tasks a client lists, creates, changes, turns on and off,
//!   deletes and runs now, with each one's next run and runs; the scheduler that runs them when due.
//! - [`messages`], [`pages`]: the user's own message into a session; the report panel's page list
//!   and form submission, withdrawing a new worker's pages and the sweep of stray ones at start-up.
//! - [`memory`]: a workspace's and a place's memory, its entry rules and the requests on it, which
//!   the sessions' memory tools share.
//! - [`remote_push`]: alerts for phones no client is connected on.
//! - [`push`]: the requests on push bindings, handed to `remote_push` where it runs.
//! - [`validate`]: the checks of the text fields requests carry.
//! - [`archive_cleanup`], [`resume_on_start`], [`exit_watch`], [`adopt`], [`unlinked`],
//!   [`planned_stop`]: not request handlers. `archive_cleanup` is the daemon task that deletes
//!   archived sessions whose conversation can no longer be resumed; `resume_on_start` resumes the
//!   interrupted sessions when the daemon starts, if the user asked for that; `exit_watch` is the
//!   exit watcher every launch starts, and the sequence that drops a live session; `adopt` takes
//!   over at start what the holders kept running, and `unlinked` keeps claimed what a holder that
//!   cannot be linked to runs until it is linked to or gone; `planned_stop` hands every terminal
//!   over to its holder, with its screen saved, when the daemon makes a planned stop.
//!
//! Writing into a running session is `crate::messaging::delivery`'s, the notices an owner is sent
//! are `crate::messaging::owner_notices`', and the hub session's reports, synthesis and
//! automatic archiving are `crate::messaging::reporting`'s, because the hub session's tools and
//! the hooks (`crate::hooks::apply`) reach them without going through a control-socket request at
//! all.

#[cfg(test)]
mod account_choice_tests;
pub mod account_sharing;
pub mod account_switch;
pub mod accounts;
pub mod adopt;
pub mod archive_cleanup;
pub mod auto_switch;
pub mod bindings;
#[cfg(test)]
mod checked_write_tests;
pub(crate) mod client_dialogs;
pub(crate) mod composer;
pub mod conversation_feed;
pub(crate) mod direct;
pub(crate) mod early_exit;
pub mod exit_watch;
pub mod extension_rules;
pub mod extensions;
pub mod handoff;
pub mod handover_check;
mod interactions;
pub mod launch;
pub mod lifecycle;
pub mod memory;
mod messages;
pub mod model_change;
pub mod native_app;
pub mod open;
#[cfg(all(test, unix))]
mod own_directories_tests;
pub mod pages;
pub mod planned_stop;
pub mod processes;
pub mod projects;
pub(crate) mod push;
pub mod questions;
pub mod remote_access;
pub(crate) mod remote_push;
pub mod restart;
pub mod resume;
pub mod resume_on_start;
pub mod scheduled_tasks;
pub mod settings;
mod skills;
pub mod stop_check;
pub mod system_changes;
#[cfg(test)]
mod test_support;
pub mod unlinked;
pub mod validate;
pub mod workspace_workdir;
pub mod workspaces;

use std::path::Path;
use std::sync::Arc;

use anyhow::{bail, Result};

use crate::accounts::mcp_sign_in::{self, McpAuthAction};
use crate::accounts::{mcp_inventory, quotas};
use crate::agents::detect::detect_agent_from_names;
use crate::agents::launch_settings;
use crate::config_document::export;
use crate::config_document::import;
use crate::env_shell;
use crate::host_open;
use crate::host_tools::Pace;
use crate::hostfs;
use crate::project_git;
use crate::protocol::{Event, ModelChangeOutcome, Origin, RequestBody};
use crate::records;
use crate::records::history;
use crate::session::trust;
use crate::state::{holders_in_service_refusal, AppState, RestartRefusal};

use crate::accounts::choice::{
    agent_is_available, checked_account_reference, refuse_if_agent_unavailable,
};
use account_switch::switch_session_account;
use accounts::{
    add_agent, create_account, delete_account_requested, refresh_account_quotas, remove_agent,
    reorder_accounts, reorder_agents, set_account_disabled, set_default_account_name,
    start_account_login, update_account_requested,
};
use bindings::{bind_requested, release_requested};
use lifecycle::{
    archive_requested, delete_archived_requested, delete_requested, inspect_session_branches,
    inspect_session_records, rename_session, set_session_colour, set_session_locked,
    set_session_pinned,
};
use messages::send_message;
use model_change::{set_session_model, ModelChange};
use open::{open_session_detached, OpenRequest};
use pages::{list_pages, submit_page};
use projects::{
    add_project, delete_project, detect_project_agent, inspect_project_removal, refresh_git_status,
    update_project_checked, AddProjectRequest, NewProjectSettings, ProjectChanges,
};
use questions::{get_question_set, submit_question_set};
use resume::{locate_conversation, resume_session};
use scheduled_tasks::{
    create_scheduled_task, delete_scheduled_task, list_scheduled_task_runs, list_scheduled_tasks,
    run_scheduled_task, set_scheduled_task_enabled, update_scheduled_task, NewScheduledTask,
    ScheduledTaskChanges,
};
use settings::{set_provider_setting, update_settings_checked, SettingsChanges};
use validate::{absolute_path, required_text};
use workspaces::{
    check_new_workspace, check_new_workspace_launch, delete_workspace, store_new_workspace,
    update_workspace_checked, NewWorkspace, WorkspaceChanges,
};

/// Handles one request. The returned event, when there is one, is the answer to that request and
/// goes to the asking socket only; everything that changed state has already been broadcast. For
/// the tests, which have no socket to queue a reply on; the server uses [`handle_deferred`].
#[cfg(test)]
pub async fn handle(
    state: &Arc<AppState>,
    request_id: Option<String>,
    body: RequestBody,
) -> Result<Option<Event>> {
    // Any follow-up runs as it is dropped, here: this caller has no reply to queue first.
    handle_deferred(state, request_id, body, None)
        .await
        .map(|(reply, _followup)| reply)
}

/// As `handle` (the tests' entry point) does, but for a caller that sends the reply itself: what a
/// request still has to do after its reply has been queued comes back as a [`Followup`], to drop
/// once the reply is on its way.
pub async fn handle_deferred(
    state: &Arc<AppState>,
    request_id: Option<String>,
    body: RequestBody,
    caller: Option<&direct::host::Caller>,
) -> Result<(Option<Event>, Option<Followup>)> {
    let mut followup = None;
    let reply = handle_inner(
        state,
        request_id,
        body,
        Some(&mut followup),
        caller,
        &mut Vec::new(),
    )
    .await?;
    Ok((reply, followup))
}

/// Signs an account in to or out of an MCP server, as `action` says, and answers how the CLI ended.
async fn mcp_server_auth(
    state: &Arc<AppState>,
    request_id: Option<String>,
    agent: crate::protocol::AgentId,
    account: Option<String>,
    server: String,
    action: McpAuthAction,
) -> Result<Option<Event>> {
    let account = checked_account_reference(state, agent, account)?;
    let outcome =
        mcp_sign_in::request(state, agent, account, server, action, mcp_auth_shell()).await?;
    Ok(Some(Event::AccountMcpServerAuthEnded {
        id: request_id,
        outcome,
    }))
}

/// A connector has no control socket on which to receive a later launch failure.
pub(crate) async fn handle_for_connector(
    state: &Arc<AppState>,
    body: RequestBody,
) -> Result<Option<Event>> {
    handle_inner(state, None, body, None, None, &mut Vec::new()).await
}

/// As [`handle_for_connector`], with the ids of what a request answered by a bare ack made or
/// saved: a new workspace, the projects added, a memory entry.
pub(crate) async fn handle_naming_for_connector(
    state: &Arc<AppState>,
    body: RequestBody,
) -> Result<(Option<Event>, Vec<String>)> {
    let mut made = Vec::new();
    let reply = handle_inner(state, None, body, None, None, &mut made).await?;
    Ok((reply, made))
}

async fn handle_inner(
    state: &Arc<AppState>,
    request_id: Option<String>,
    body: RequestBody,
    followup: Option<&mut Option<Followup>>,
    caller: Option<&direct::host::Caller>,
    made: &mut Vec<String>,
) -> Result<Option<Event>> {
    let reveal = matches!(&body, RequestBody::RevealProjectPath { .. });
    match body {
        RequestBody::CreateWorkspace {
            name,
            default_agent,
            project_session_agent,
            accounts,
            launch,
            project_session_launch,
            icon,
            hub_session_prompt,
        } => {
            let new = NewWorkspace {
                name,
                default_agent,
                project_session_agent,
                accounts,
                launch,
                project_session_launch,
                icon,
                hub_session_prompt,
            };
            // The refusals that need no wait first, so a workspace that would be refused for its
            // name or an account is not first held up asking an agent for its models.
            let icon = check_new_workspace(state, &new)?;
            check_new_workspace_launch(state, &new).await?;
            made.push(store_new_workspace(state, new, icon)?.id);
            Ok(None)
        }

        RequestBody::UpdateWorkspace {
            workspace: id,
            name,
            default_agent,
            project_session_agent,
            accounts,
            launch,
            project_session_launch,
            icon,
            hub_session_prompt,
            base_versions,
        } => {
            update_workspace_checked(
                state,
                &id,
                WorkspaceChanges {
                    name,
                    default_agent,
                    project_session_agent,
                    accounts: accounts
                        .into_iter()
                        .filter_map(|(agent, account)| Some((agent, account.into_present()?)))
                        .collect(),
                    launch: launch.into(),
                    project_launch: project_session_launch.into(),
                    icon,
                    hub_session_prompt,
                },
                &base_versions.unwrap_or_default(),
            )
            .await?;
            Ok(None)
        }

        RequestBody::DeleteWorkspace { workspace: id } => {
            delete_workspace(state, id).await?;
            Ok(None)
        }

        RequestBody::AddProject {
            workspace_id,
            source,
            path,
            remote_url,
            name,
            default_agent,
            accounts,
            launch,
            detect_default_agent,
            tags,
            description,
            git_workflow,
        } => {
            let added = add_project(
                state,
                AddProjectRequest {
                    workspace_id,
                    source,
                    path,
                    remote_url,
                    name,
                    default_agent,
                    settings: NewProjectSettings {
                        pinned: false,
                        accounts: accounts.map(|_, account| account.unwrap_or_default()),
                        launch,
                        git_workflow: git_workflow.unwrap_or_default(),
                    },
                    detect_default_agent,
                    tags,
                    description,
                    check_launch: true,
                    check_text_limits: true,
                    create_directory: true,
                },
            )
            .await?;
            made.extend(added.into_iter().map(|project| project.id));
            Ok(None)
        }

        RequestBody::UpdateProject {
            project: id,
            path,
            move_from,
            migration_check,
            name,
            default_agent,
            accounts,
            launch,
            pinned,
            tags,
            description,
            git_workflow,
            base_versions,
        } => {
            update_project_checked(
                state,
                &id,
                ProjectChanges {
                    path,
                    move_from,
                    migration_check,
                    name,
                    default_agent,
                    accounts: accounts
                        .into_iter()
                        .filter_map(|(agent, account)| {
                            Some((agent, account.into_present()?.unwrap_or_default()))
                        })
                        .collect(),
                    launch: launch.into(),
                    pinned,
                    tags,
                    description,
                    git_workflow: git_workflow.unwrap_or_default(),
                    ..ProjectChanges::default()
                },
                &base_versions.unwrap_or_default(),
            )
            .await?;
            Ok(None)
        }

        RequestBody::DeleteProject {
            project: id,
            expected_path,
            stop_sessions,
            trash_directory,
            force_remove,
            inspection,
            delete_memory,
        } => {
            let _location = state.hold_project_location(&id)?;
            if let Some(expected) = expected_path {
                if state.store.require_project(&id)?.path != expected {
                    return Err(crate::state::project_busy());
                }
            }
            delete_project(
                state,
                id,
                stop_sessions,
                trash_directory,
                force_remove,
                inspection,
                delete_memory,
            )
            .await?;
            Ok(None)
        }

        RequestBody::InspectProjectRemoval { project } => {
            inspect_project_removal(state, request_id, project).await
        }

        RequestBody::ListDir { path } => {
            let expanded = hostfs::expand(&path);
            let (expanded, entries) = tokio::task::spawn_blocking(move || {
                let entries = hostfs::listing::list_dir(&expanded)?;
                Ok::<_, anyhow::Error>((expanded, entries))
            })
            .await??;
            Ok(Some(Event::DirListing {
                id: request_id,
                path: expanded.to_string_lossy().into_owned(),
                entries,
            }))
        }

        RequestBody::DetectDirectoryAgent {
            path,
            migration_project,
        } => {
            let directory = absolute_path(&path)?;
            if let Some(id) = migration_project {
                let project = state.store.require_project(&id)?;
                let (exists, migration) =
                    projects::inspect_destination(state, project, directory).await?;
                return Ok(Some(Event::AgentDetected {
                    id: request_id,
                    agent: None,
                    directory_exists: Some(exists),
                    migration: Some(migration.to_owned()),
                }));
            }
            let detecting = state.clone();
            let (agent, directory_exists) = tokio::task::spawn_blocking(move || {
                let directory_exists = hostfs::directory_exists_or_creatable(&directory)?;
                let agent = if directory_exists {
                    detect_project_agent(&detecting, &directory)
                } else {
                    None
                };
                Ok::<_, anyhow::Error>((agent, directory_exists))
            })
            .await??;
            Ok(Some(Event::AgentDetected {
                id: request_id,
                agent,
                directory_exists: Some(directory_exists),
                migration: None,
            }))
        }

        RequestBody::ProbeGitRemote {
            remote_url,
            asked_by_person,
        } => {
            // Asked as the user types, so the `git` is the cached snapshot's rather than a fresh
            // login shell per probe; only a person's Try again looks once more for a `git` that
            // snapshot does not find.
            let tools = state.host_tools.get();
            let pace = if asked_by_person {
                Pace::Person
            } else {
                Pace::Scheduled
            };
            let probed = tokio::task::spawn_blocking(move || {
                project_git::clone::probe_remote_names(&remote_url, tools.git_for(pace)?)
            })
            .await??;
            let detected = detect_agent_from_names(probed.iter().map(String::as_str));
            Ok(Some(Event::AgentDetected {
                id: request_id,
                agent: detected.filter(|agent| agent_is_available(state, *agent)),
                directory_exists: None,
                migration: None,
            }))
        }

        RequestBody::ListAgentModels { agent, account } => {
            let account_id = checked_account_reference(state, agent, account)?;
            let (listing, default) =
                launch_settings::agent_models(state, agent, &account_id).await?;
            Ok(Some(Event::AgentModels {
                id: request_id,
                agent,
                account: account_id,
                default_model: default.as_ref().map(|default| default.id.clone()),
                default_model_source: default.map(|default| default.source),
                models: listing.models,
                unavailable: listing.unavailable,
            }))
        }

        RequestBody::ListModelFamilies { agent } => {
            let families = launch_settings::model_families(state, agent).await?;
            Ok(Some(Event::ModelFamilies {
                id: request_id,
                agent,
                providers: families.providers,
                unavailable: families.unavailable,
            }))
        }

        RequestBody::LocateConversationToResume {
            project,
            agent_session_id,
        } => {
            let location = locate_conversation(state, &project, &agent_session_id).await?;
            Ok(Some(Event::ConversationLocated {
                id: request_id,
                location,
            }))
        }

        RequestBody::RefreshAccountQuotas { agent, account } => {
            refresh_account_quotas(state, agent, account)?;
            Ok(None)
        }

        RequestBody::CheckAgentClis { agent } => {
            crate::agents::cli::check_requested(state, agent);
            Ok(None)
        }

        RequestBody::UpdateAgentCli { agent } => {
            crate::agents::cli::update_requested(state, agent).await?;
            Ok(None)
        }

        RequestBody::CheckDaemonUpdate => {
            let start = crate::self_update::check_requested(state).await?;
            Ok(Some(Event::DaemonUpdateCheck {
                id: request_id,
                started: start.started,
                last_check_at: start.last_check_at,
            }))
        }

        RequestBody::UpdateDaemon { version } => {
            let started_at = crate::self_update::update_requested(state, version).await?;
            Ok(Some(Event::DaemonUpdateStarted {
                id: request_id,
                started_at,
            }))
        }

        // Only the control dispatcher holds the live admission needed to manage Direct.
        RequestBody::Direct { .. } => Err(direct::Refusal::Unavailable.error()),

        RequestBody::GetExternalMcp
        | RequestBody::RefreshExternalMcpProfiles
        | RequestBody::SetExternalMcp { .. }
        | RequestBody::SetExternalMcpPort { .. }
        | RequestBody::IssueExternalMcpToken { .. }
        | RequestBody::EnableExternalMcpInternet { .. }
        | RequestBody::EnableManagedExternalMcp { .. }
        | RequestBody::RetryExternalMcpInternet { .. }
        | RequestBody::DisableExternalMcpInternet
        | RequestBody::IssueExternalMcpInternetToken { .. }
        | RequestBody::SetExternalMcpTokenInternet { .. }
        | RequestBody::RenameExternalMcpToken { .. }
        | RequestBody::RevokeExternalMcpToken { .. } => {
            anyhow::bail!("external MCP access is managed on the local control connection")
        }
        RequestBody::SetRemoteAccess { allowed } => {
            let state = state.clone();
            let caller = caller.cloned();
            tokio::task::spawn_blocking(move || {
                state.remote_access.set(&state, allowed, caller.as_ref())
            })
            .await??;
            Ok(None)
        }

        RequestBody::SetBrowserAccess { allowed } => {
            let state = state.clone();
            let caller = caller.cloned();
            tokio::task::spawn_blocking(move || {
                state
                    .remote_access
                    .set_browser(&state, allowed, caller.as_ref())
            })
            .await??;
            Ok(None)
        }

        RequestBody::RotateOwnerKey => {
            let state = state.clone();
            let caller = caller.cloned();
            tokio::task::spawn_blocking(move || {
                state.remote_access.rotate(&state, caller.as_ref())
            })
            .await??;
            Ok(None)
        }

        RequestBody::SetRemoteAccessPort { port } => {
            let state = state.clone();
            let caller = caller.cloned();
            tokio::task::spawn_blocking(move || {
                state
                    .remote_access
                    .set_port(&state, port.get(), caller.as_ref())
            })
            .await??;
            Ok(None)
        }

        RequestBody::ConnectionDetails { host, ssh_port } => {
            let state = state.clone();
            let connection = tokio::task::spawn_blocking(move || {
                state
                    .remote_access
                    .connection_for(&state, &host, ssh_port.map(|port| port.get()))
            })
            .await??;
            Ok(Some(Event::ConnectionDetails {
                id: request_id,
                connection,
            }))
        }

        RequestBody::CreatePushBinding { installation } => {
            push::create_push_binding(state, request_id, &installation).await
        }

        RequestBody::UpdatePushBinding {
            binding,
            generation,
            expires_at,
        } => {
            let event =
                push::update_push_binding(state, request_id, binding, generation, expires_at).await;
            Ok(Some(event))
        }

        RequestBody::GetPushBinding { binding } => {
            Ok(Some(push::get_push_binding(state, request_id, binding)))
        }
        RequestBody::RevokePushBinding { binding } => Ok(Some(
            push::revoke_push_binding(state, request_id, binding).await,
        )),

        RequestBody::GetPushOccurrence {
            binding,
            occurrence,
        } => push::get_push_occurrence(state, request_id, binding, occurrence),

        RequestBody::RestartDaemon => {
            crate::self_update::restart_requested(state)?;
            Ok(None)
        }

        RequestBody::StartAccountLogin {
            agent,
            account,
            confirm_browser_open,
        } => {
            start_account_login(state, agent, account, confirm_browser_open).await?;
            Ok(None)
        }

        RequestBody::UseResetCredit { agent, account } => {
            refuse_if_agent_unavailable(state, agent)?;
            let account = checked_account_reference(state, agent, account)?;
            let outcome = quotas::use_reset_credit(
                state,
                agent,
                account,
                reset_credit_shell(),
                quotas::RESET_CREDIT_TIMEOUT,
            )
            .await?;
            Ok(Some(Event::ResetCreditUsed {
                id: request_id,
                outcome,
            }))
        }

        RequestBody::ReadAccountMcpInventory {
            agent,
            account,
            refresh,
        } => {
            let account = checked_account_reference(state, agent, account)?;
            let inventory =
                mcp_inventory::read_inventory(state, agent, account, refresh, inventory_shell())
                    .await?;
            Ok(Some(Event::AccountMcpInventoryRead {
                id: request_id,
                inventory,
            }))
        }

        RequestBody::ReadAccountMcpServer {
            agent,
            account,
            server,
        } => {
            let account = checked_account_reference(state, agent, account)?;
            let definition = mcp_inventory::read_server_definition(
                state,
                agent,
                account,
                server,
                inventory_shell(),
            )
            .await?;
            Ok(Some(Event::AccountMcpServerRead {
                id: request_id,
                definition,
            }))
        }

        RequestBody::SignInAccountMcpServer {
            agent,
            account,
            server,
        } => {
            mcp_server_auth(
                state,
                request_id,
                agent,
                account,
                server,
                McpAuthAction::SignIn,
            )
            .await
        }

        RequestBody::SignOutAccountMcpServer {
            agent,
            account,
            server,
        } => {
            mcp_server_auth(
                state,
                request_id,
                agent,
                account,
                server,
                McpAuthAction::SignOut,
            )
            .await
        }

        RequestBody::CancelAccountMcpSignIn {
            agent,
            account,
            server,
        } => {
            state.mcp_server_auths.cancel(agent, account, &server)?;
            Ok(None)
        }

        RequestBody::CancelAccountLogin { agent, account } => {
            state.account_logins.cancel(agent, account)?;
            Ok(None)
        }

        RequestBody::SubmitAccountLoginCallback {
            agent,
            account,
            address,
        } => {
            state
                .account_logins
                .submit_callback(agent, account, &address)
                .await?;
            Ok(None)
        }

        RequestBody::AnswerAccountLoginQuestion {
            agent,
            account,
            question,
            answer,
        } => {
            state
                .account_logins
                .answer(state, agent, account, &question, answer)?;
            Ok(None)
        }

        RequestBody::ExportConfiguration {
            workspace,
            workspaces,
            projects,
            settings_sections,
            include_accounts,
            include_connectors,
            include_paths,
        } => {
            let selection = export::Selection::from_request(
                workspace,
                workspaces,
                projects,
                settings_sections,
                include_accounts,
                include_connectors,
                include_paths,
            )?;
            Ok(Some(Event::ConfigurationExported {
                id: request_id,
                document: export::build(&state.store, &selection)?,
            }))
        }

        RequestBody::InspectConfiguration { document } => {
            let inspection = import::inspect(state, &document).await?;
            Ok(Some(Event::ConfigurationInspected {
                id: request_id,
                settings: inspection.settings,
                settings_sections: inspection.settings_sections,
                accounts: inspection.accounts,
                connectors: inspection.connectors,
                workspaces: inspection.workspaces,
                settings_versions: inspection.settings_versions,
            }))
        }

        RequestBody::ImportConfiguration {
            document,
            resolutions,
            apply_settings,
            apply_accounts,
            apply_agents,
            account_resolutions,
            apply_workspaces,
            apply_connectors,
            apply_clone_dir,
            import_id,
            settings_versions,
        } => {
            let imported = import::apply_reporting(
                state,
                &document,
                resolutions,
                import::ApplyOptions {
                    settings: apply_settings,
                    accounts: apply_accounts.then_some(account_resolutions),
                    agents: apply_agents,
                    workspaces: apply_workspaces,
                    clone_dir: apply_clone_dir,
                    connectors: apply_connectors,
                },
                import_id,
                settings_versions,
            )
            .await?;
            Ok(Some(Event::ConfigurationImported {
                id: request_id,
                settings_applied: imported.settings_applied,
                settings_error: imported.settings_error,
                clone_dir_applied: imported.clone_dir_applied,
                accounts: imported.accounts,
                connectors: imported.connectors,
                workspaces: imported.workspaces,
            }))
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
            title,
            default_title,
            bound_to,
            resume_agent_session_id,
            terminal_appearance,
        } => {
            let request = OpenRequest {
                default_title,
                workspace_id,
                project_id,
                agent,
                account,
                model,
                effort,
                compatibility: compatibility.unwrap_or_default(),
                task,
                title,
                origin: Origin::User,
                bound_to,
                resume_agent_session_id,
                session_id: None,
                terminal_appearance,
            };
            let session = if let Some(followup) = followup {
                let (session, launch) = open_session_detached(state, request).await?;
                *followup = Some(launch);
                session
            } else {
                open::open_for_connector(state, request).await?
            };
            Ok(Some(Event::SessionOpened {
                id: request_id,
                session: state.wire_session(session),
            }))
        }

        RequestBody::ResumeSession {
            session,
            terminal_appearance,
        } => {
            resume_session(state, &session, None, terminal_appearance).await?;
            Ok(None)
        }

        RequestBody::ArchiveSession {
            session,
            force_remove,
            keep,
            keep_process_ids,
        } => {
            archive_requested(state, session, force_remove, keep, keep_process_ids).await?;
            Ok(None)
        }

        RequestBody::SwitchSessionAccount {
            session,
            account,
            terminal_appearance,
        } => {
            switch_session_account(
                state,
                &session,
                account,
                terminal_appearance,
                env_shell::launch_snapshot,
            )
            .await?;
            Ok(None)
        }

        RequestBody::SetSessionModel {
            session,
            model,
            effort,
            compatibility,
            reapply,
            terminal_appearance,
        } => {
            let change = set_session_model(
                state,
                &session,
                model,
                effort,
                compatibility.unwrap_or_default(),
                reapply,
                terminal_appearance,
            )
            .await?;
            let (outcome, continued) = match change {
                ModelChange::Unchanged => (ModelChangeOutcome::Unchanged, None),
                ModelChange::Recorded => (ModelChangeOutcome::Recorded, None),
                ModelChange::Restarted { continued } => {
                    (ModelChangeOutcome::Restarted, Some(continued))
                }
            };
            Ok(Some(Event::SessionModelSet {
                id: request_id,
                session,
                outcome,
                continued,
            }))
        }

        RequestBody::HandoffSession {
            session,
            agent,
            account,
            model,
            effort,
            compatibility,
            terminal_appearance,
        } => {
            let moved = handoff::handoff_session(
                state,
                handoff::Handoff {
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
                },
            )
            .await?;
            Ok(Some(Event::SessionOpened {
                id: request_id,
                session: state.wire_session(moved.receiving),
            }))
        }

        RequestBody::InspectSessionRecords { sessions } => {
            let state = Arc::clone(state);
            let presence = tokio::task::spawn_blocking(move || {
                inspect_session_records(&state, &sessions, records::Locator::default())
            })
            .await??;
            Ok(Some(Event::SessionRecordsInspected {
                id: request_id,
                presence,
            }))
        }

        RequestBody::ReadSessionHistory { session } => {
            let record = state.session_record(&session)?;
            let messages = history::of_session_blocking(state, record).await?;
            Ok(Some(Event::SessionHistory {
                id: request_id,
                session,
                unavailable: messages.is_none(),
                messages: messages.unwrap_or_default(),
            }))
        }

        // These hold a connection's subscriptions, so the connection serves them
        // (`conversation_feed::Connection`); one that reaches here came by another way in.
        RequestBody::SubscribeSessionConversation { .. }
        | RequestBody::UnsubscribeSessionConversation { .. }
        | RequestBody::ReadSessionConversation { .. } => {
            anyhow::bail!("conversation requests are served on the control connection")
        }

        RequestBody::InspectSessionBranches {
            sessions,
            processes,
        } => inspect_session_branches(state, request_id, sessions, processes).await,

        RequestBody::ListProcesses { target } => {
            let trees = processes::list(state, target).await?;
            Ok(Some(Event::ProcessesListed {
                id: request_id,
                trees,
            }))
        }

        RequestBody::ListAllProcesses => {
            let counts = processes::list_all(state).await?;
            Ok(Some(Event::AllProcessesListed {
                id: request_id,
                counts,
            }))
        }

        RequestBody::StopProcesses { ids } => {
            let stopped = processes::stop(state, ids).await?;
            Ok(Some(Event::ProcessesStopped {
                id: request_id,
                ids: stopped.stopped,
                not_stopped: stopped.not_stopped,
            }))
        }

        RequestBody::KeepProcesses { ids } => {
            let ids = processes::keep(state, ids).await?;
            Ok(Some(Event::ProcessesKept {
                id: request_id,
                ids,
            }))
        }

        RequestBody::DeleteSession {
            session,
            trash_agent_records,
            only_if_unused,
            force_remove,
            keep,
        } => {
            delete_requested(
                state,
                session,
                trash_agent_records,
                only_if_unused,
                force_remove,
                keep,
            )
            .await?;
            Ok(None)
        }

        RequestBody::DeleteArchivedSessions {
            workspace,
            project,
            hub_session,
            trash_agent_records,
            force_remove,
            keep,
        } => {
            delete_archived_requested(
                state,
                workspace,
                project,
                hub_session,
                trash_agent_records,
                force_remove,
                keep,
            )
            .await?;
            Ok(None)
        }

        RequestBody::SetSessionPinned {
            session: id,
            pinned,
        } => {
            set_session_pinned(state, &id, pinned)?;
            Ok(None)
        }

        RequestBody::SetSessionLocked {
            session: id,
            locked,
        } => {
            set_session_locked(state, &id, locked)?;
            Ok(None)
        }

        RequestBody::SetSessionColour {
            session: id,
            colour,
        } => {
            set_session_colour(state, &id, colour)?;
            Ok(None)
        }

        RequestBody::SendMessage { session, segments } => {
            send_message(state, &session, segments).await?;
            Ok(None)
        }

        RequestBody::CreateQueuedMessage {
            session,
            segments,
            command,
            mode,
        } => {
            let message = composer::create(
                state,
                &session,
                composer::Content { segments, command },
                mode,
            )
            .await?;
            Ok(Some(Event::QueuedMessageCreated {
                id: request_id,
                message,
            }))
        }

        RequestBody::UpdateQueuedMessage {
            session,
            message,
            base,
            segments,
            command,
        } => {
            let saved = composer::update(
                state,
                &session,
                &message,
                composer::Change {
                    base,
                    segments,
                    command,
                },
            )
            .await?;
            Ok(saved.map(|content| Event::QueuedMessageUpdated {
                id: request_id,
                content,
            }))
        }

        RequestBody::SetQueuedMessageMode {
            session,
            message,
            mode,
            base,
        } => {
            composer::set_message_mode(state, &session, &message, mode, base.as_ref())?;
            Ok(None)
        }

        RequestBody::MoveQueuedMessage {
            session,
            message,
            position,
        } => {
            composer::move_to(state, &session, &message, position)?;
            Ok(None)
        }

        RequestBody::SendQueuedMessage { session, message } => {
            composer::send(state, &session, &message).await?;
            Ok(None)
        }

        RequestBody::SendWaitingMessage { session, message } => {
            let state = state.clone();
            // The write blocks on the terminal, and on the presses that clear a draft.
            tokio::task::spawn_blocking(move || state.send_waiting_message(&session, &message))
                .await??;
            Ok(None)
        }

        RequestBody::WithdrawQueuedMessage { session, message } => {
            composer::withdraw(state, &session, &message)?;
            Ok(None)
        }

        RequestBody::TransferQueuedMessage {
            session,
            message,
            to,
        } => {
            let message = composer::transfer(state, &session, &message, &to).await?;
            Ok(Some(Event::QueuedMessageCreated {
                id: request_id,
                message,
            }))
        }

        RequestBody::SetSessionSendMode { session, mode } => {
            composer::set_send_mode(state, &session, mode)?;
            Ok(None)
        }

        RequestBody::SendCommand { session, command } => {
            messages::send_command(state, &session, command).await?;
            Ok(None)
        }

        RequestBody::AnswerInteraction {
            session,
            interaction,
            choice,
            text,
            answers,
            dismiss,
        } => {
            let fields = crate::session::interaction::AnswerFields {
                choice,
                text,
                answers,
                dismiss,
            };
            interactions::answer_interaction(state, &session, interaction, fields).await?;
            Ok(None)
        }

        RequestBody::SavePastedImage {
            session,
            data,
            upload,
        } => {
            // An upload's parts are held by the control connection that sent them, which serves
            // the save of one itself; only the single-frame form reaches here.
            let data = match (data, upload) {
                (Some(data), None) => data,
                (None, Some(_)) => bail!("an image upload is saved on the connection that sent it"),
                _ => bail!("save_pasted_image takes exactly one of data and upload"),
            };
            let state = Arc::clone(state);
            let path = tokio::task::spawn_blocking(move || {
                crate::session::pasted_image::save(&state, &session, &data)
            })
            .await??;
            Ok(Some(Event::PastedImageSaved {
                id: request_id,
                path: path.to_string_lossy().into_owned(),
            }))
        }

        // Served by the control connection, which holds its uploads' parts.
        RequestBody::CreatePastedImageUpload { .. }
        | RequestBody::WritePastedImagePart { .. }
        | RequestBody::DeletePastedImageUpload { .. } => {
            bail!("an image upload is served on a control connection")
        }
        RequestBody::CreateAttachmentUpload { .. }
        | RequestBody::WriteAttachmentPart { .. }
        | RequestBody::SaveAttachment { .. }
        | RequestBody::DeleteAttachmentUpload { .. } => {
            bail!("an attachment upload is served on a control connection")
        }

        RequestBody::InterruptSession { session } => {
            let crate::session::interrupt::Interrupted {
                interrupted,
                status,
                note,
            } = crate::session::interrupt::interrupt_session(state, &session).await?;
            Ok(Some(Event::SessionInterrupted {
                id: request_id,
                session,
                interrupted,
                status,
                note,
            }))
        }

        RequestBody::RenameSession { session: id, title } => {
            rename_session(state, &id, &title)?;
            Ok(None)
        }

        RequestBody::ReleaseSession { session: id } => {
            release_requested(state, id).await?;
            Ok(None)
        }

        RequestBody::BindSession { session: id, owner } => {
            bind_requested(state, id, owner).await?;
            Ok(None)
        }

        RequestBody::ListSessionSkills { session } => {
            skills::list_session_skills(state, request_id, session).await
        }

        RequestBody::ListPages { session } => list_pages(state, request_id, session),

        RequestBody::GetQuestionSet { session } => get_question_set(state, request_id, session),

        RequestBody::ListExtensions => {
            let state = state.clone();
            tokio::task::spawn_blocking(move || extensions::list(&state, request_id)).await?
        }

        RequestBody::ImportExtension { path } => {
            extensions::import(state, request_id, path, Pace::Person).await
        }

        RequestBody::InspectExtensionSource { source } => {
            extensions::inspect_source(state, request_id, source, Pace::Person).await
        }

        RequestBody::ImportExtensionSkills { source, skills } => {
            extensions::import_skills(state, request_id, source, skills, Pace::Person).await
        }

        RequestBody::ListExtensionFiles { extension } => {
            extensions::list_files(state, request_id, extension).await
        }

        RequestBody::ReadExtensionFile { extension, path } => {
            extensions::read_file(state, request_id, extension, path).await
        }

        RequestBody::DeleteExtension { extension } => {
            extensions::delete(state, extension).await?;
            Ok(None)
        }

        RequestBody::ListExtensionMarketplaces => extensions::list_marketplaces(state, request_id),

        RequestBody::AddExtensionMarketplace { source, format } => {
            extensions::add_marketplace(state, request_id, source, format, Pace::Person).await
        }

        RequestBody::RefreshExtensionMarketplace { marketplace } => {
            extensions::refresh_marketplace(state, request_id, marketplace, Pace::Person).await
        }

        RequestBody::RemoveExtensionMarketplace { marketplace } => {
            extensions::remove_marketplace(state, marketplace).await?;
            Ok(None)
        }

        RequestBody::RemoveExtensionMarketplaceWithPlugins {
            marketplace,
            extensions: confirmed,
        } => {
            extensions::remove_marketplace_with_plugins(state, marketplace, confirmed).await?;
            Ok(None)
        }

        RequestBody::ListMarketplacePlugins { marketplace } => {
            extensions::list_plugins(state, request_id, marketplace).await
        }

        RequestBody::InstallMarketplacePlugin {
            marketplace,
            plugin,
        } => extensions::install_plugin(state, request_id, marketplace, plugin, Pace::Person).await,

        RequestBody::TestConnector { extension, server } => {
            extensions::test_connector(state, request_id, extension, server).await
        }

        RequestBody::CheckExtensionUpdates => {
            extensions::check_updates(state, request_id, Pace::Person).await
        }

        RequestBody::InstallExtensionUpdate { extension } => {
            extensions::install_update(state, request_id, extension, Pace::Person).await
        }

        RequestBody::SetExtensionAutoUpdate {
            extension,
            auto_update,
        } => {
            extensions::set_auto_update(state, extension, auto_update).await?;
            Ok(None)
        }

        RequestBody::SetExtensionEnabled {
            extension,
            skill,
            server,
            enabled,
        } => {
            let part = extensions::plugin_part(skill, server)?;
            extensions::set_enabled(state, extension, part, enabled).await?;
            Ok(None)
        }

        RequestBody::GetExtensionRules { extension } => {
            extension_rules::get(state, request_id, extension)
        }

        RequestBody::SetExtensionRules {
            extension,
            rules,
            base_revision,
        } => extension_rules::set(state, request_id, extension, rules, base_revision).await,

        RequestBody::CreateConnector {
            name,
            description,
            server,
            detect_oauth,
        } => {
            extensions::create_connector(state, request_id, name, description, server, detect_oauth)
                .await
        }

        RequestBody::UpdateConnector {
            extension,
            name,
            description,
            server,
            base_revision,
        } => {
            extensions::update_connector(
                state,
                extension,
                name,
                description,
                server,
                base_revision,
            )
            .await?;
            Ok(None)
        }

        RequestBody::UpdatePluginServer {
            extension,
            server,
            variables,
            env,
            headers,
            oauth,
            base_revision,
        } => {
            extensions::update_plugin_server(
                state,
                extension,
                server,
                variables,
                env,
                headers,
                oauth,
                base_revision,
            )
            .await?;
            Ok(None)
        }

        RequestBody::ParseMcpJson { text, path } => {
            extensions::parse_mcp_json(state, request_id, text, path).await
        }

        RequestBody::SignInConnector {
            extension,
            server,
            confirm_browser_open,
        } => {
            extensions::sign_in_connector(
                state,
                request_id,
                extension,
                server,
                confirm_browser_open.unwrap_or(false),
            )
            .await
        }

        RequestBody::ConfirmConnectorSignInOpen {
            extension,
            server,
            run,
        } => {
            extensions::confirm_connector_sign_in_open(state, &extension, server, run)?;
            Ok(None)
        }

        RequestBody::CancelConnectorSignIn {
            extension,
            server,
            run,
        } => {
            extensions::cancel_connector_sign_in(state, &extension, server, run).await?;
            Ok(None)
        }

        RequestBody::SubmitConnectorSignInCallback {
            extension,
            server,
            address,
        } => {
            extensions::submit_connector_sign_in_callback(state, &extension, server, &address)
                .await?;
            Ok(None)
        }

        RequestBody::SignOutConnector { extension, server } => {
            extensions::sign_out_connector(state, extension, server).await?;
            Ok(None)
        }

        RequestBody::ListMemories { workspace, project } => {
            let scope = memory::requests::scope(state, workspace, project)?;
            memory::requests::list(state, request_id, scope)
        }

        RequestBody::ReadMemory {
            workspace,
            project,
            memory: id,
        } => {
            let scope = memory::requests::scope(state, workspace, project)?;
            memory::requests::read(state, request_id, scope, id)
        }

        RequestBody::SaveMemory {
            workspace,
            project,
            memory: id,
            summary,
            content,
            local,
            version,
        } => {
            let _location = project
                .as_deref()
                .map(|id| state.hold_project_location(id))
                .transpose()?;
            let scope = memory::requests::scope(state, workspace, project)?;
            let draft = crate::protocol::MemoryDraft {
                summary,
                content,
                local,
            };
            made.push(memory::requests::save(state, &scope, id, version, draft)?.id);
            Ok(None)
        }

        RequestBody::DeleteMemory {
            workspace,
            project,
            memory: id,
        } => {
            let _location = project
                .as_deref()
                .map(|id| state.hold_project_location(id))
                .transpose()?;
            let scope = memory::requests::scope(state, workspace, project)?;
            memory::requests::delete(state, &scope, &id)?;
            Ok(None)
        }

        RequestBody::DeleteMemories { workspace, project } => {
            let _location = project
                .as_deref()
                .map(|id| state.hold_project_location(id))
                .transpose()?;
            let scope = memory::requests::scope(state, workspace, project)?;
            memory::requests::delete_all(state, &scope)?;
            Ok(None)
        }

        RequestBody::ListOrphanedMemories => memory::requests::list_orphaned(state, request_id),

        RequestBody::DeleteOrphanedMemory { host_id, path } => {
            memory::requests::delete_orphaned(state, host_id, path)?;
            Ok(None)
        }

        RequestBody::DeleteOrphanedMemories => {
            memory::requests::delete_all_orphaned(state)?;
            Ok(None)
        }

        RequestBody::ListScheduledTasks => list_scheduled_tasks(state, request_id),

        RequestBody::CreateScheduledTask {
            workspace_id,
            project_id,
            launch,
            prompt,
            schedule,
            enabled,
            auto_archive,
            catch_up_hours,
            script,
        } => {
            create_scheduled_task(
                state,
                request_id,
                NewScheduledTask {
                    workspace_id,
                    project_id,
                    launch,
                    prompt,
                    schedule,
                    enabled,
                    auto_archive,
                    catch_up_hours,
                    script,
                },
            )
            .await
        }

        RequestBody::UpdateScheduledTask {
            task,
            workspace_id,
            project_id,
            launch,
            prompt,
            schedule,
            auto_archive,
            catch_up_hours,
            script,
        } => {
            update_scheduled_task(
                state,
                request_id,
                &task,
                ScheduledTaskChanges {
                    workspace_id,
                    project_id,
                    launch,
                    prompt,
                    schedule,
                    auto_archive,
                    catch_up_hours,
                    script,
                },
            )
            .await
        }

        RequestBody::SetScheduledTaskEnabled { task, enabled } => {
            set_scheduled_task_enabled(state, request_id, &task, enabled)
        }

        RequestBody::DeleteScheduledTask { task } => {
            delete_scheduled_task(state, &task)?;
            Ok(None)
        }

        RequestBody::RunScheduledTask { task } => {
            run_scheduled_task(state, &task)?;
            Ok(None)
        }

        RequestBody::ListScheduledTaskRuns { task } => {
            list_scheduled_task_runs(state, request_id, &task)
        }

        RequestBody::SubmitPage { page: page_id, .. } => {
            submit_page(state, &page_id)?;
            Ok(None)
        }

        RequestBody::SubmitQuestionSet {
            question_set,
            data,
            segments,
        } => {
            submit_question_set(state, &question_set, data, segments.unwrap_or_default()).await?;
            Ok(None)
        }

        RequestBody::ConfirmTrust {
            session,
            remember,
            trust_parent_dir,
        } => {
            // Its answer is keys typed into the session's terminal.
            let _admission = state.admit_change()?;
            trust::confirm(state, &session, remember, trust_parent_dir).await?;
            Ok(None)
        }

        RequestBody::RemoveTrustedDirectory { path } => {
            trust::remove_trusted_directory(state, &path)?;
            Ok(None)
        }

        // An approval is answered with the session it started or moved, a refusal, and an approval
        // of a scheduled task change (which starts no session), with an ack.
        RequestBody::AnswerSessionRequest {
            request_id: asked,
            approve,
            agent,
            account,
            model,
            effort,
            compatibility,
        } => {
            let edits = crate::session_request::Edits {
                agent,
                account,
                model,
                effort,
                compatibility: compatibility.unwrap_or_default(),
            };
            let (started, browser) =
                crate::session_request::answer_client(state, &asked, approve, edits).await?;
            if let Some(mut browser) = browser {
                if let Event::ConnectorSignInStarted { id, .. } = &mut *browser {
                    *id = request_id;
                }
                return Ok(Some(*browser));
            }
            Ok(started.map(|session| Event::SessionOpened {
                id: request_id,
                session: state.wire_session(session),
            }))
        }

        RequestBody::UpdateSettings {
            auto_pull_repositories,
            auto_close_idle_shell_terminals,
            auto_delete_unresumable_archives,
            auto_approve_session_requests,
            auto_approve_resume_requests,
            auto_approve_branch_claims,
            auto_approve_extension_changes,
            auto_approve_account_switches,
            auto_approve_handoffs,
            auto_approve_scheduled_task_changes,
            ask_questions_as_choices,
            keep_sessions_in_own_project,
            memory_enabled,
            interface_language,
            keep_awake,
            keep_awake_when,
            auto_select_account,
            auto_switch_on_usage_limit,
            auto_start_quota_windows,
            resume_sessions_on_start,
            daemon_update_check,
            daemon_update_channel,
            notify_session_waiting,
            notify_scheduled_task_failed,
            notify_scheduled_task_condition_not_met,
            notify_scheduled_task_started,
            default_clone_dir,
            git_workflow,
            agent_tags,
            base_versions,
        } => {
            update_settings_checked(
                state,
                SettingsChanges {
                    auto_pull_repositories,
                    auto_close_idle_shell_terminals,
                    auto_delete_unresumable_archives,
                    auto_approve_session_requests,
                    auto_approve_resume_requests,
                    auto_approve_branch_claims,
                    auto_approve_extension_changes,
                    auto_approve_account_switches,
                    auto_approve_handoffs,
                    auto_approve_scheduled_task_changes,
                    ask_questions_as_choices,
                    keep_sessions_in_own_project,
                    memory_enabled,
                    interface_language,
                    keep_awake,
                    keep_awake_when,
                    auto_select_account,
                    auto_switch_on_usage_limit,
                    auto_start_quota_windows,
                    resume_sessions_on_start,
                    daemon_update_check,
                    daemon_update_channel,
                    notify_session_waiting,
                    notify_scheduled_task_failed,
                    notify_scheduled_task_condition_not_met,
                    notify_scheduled_task_started,
                    default_clone_dir,
                    git_workflow: git_workflow.unwrap_or_default(),
                    // Only a configuration import chooses provider settings in bulk.
                    provider_settings: Default::default(),
                    agent_tags: agent_tags.unwrap_or_default(),
                },
                &base_versions.unwrap_or_default(),
            )
            .await?;
            Ok(None)
        }

        RequestBody::RefreshGitStatus { workspace } => {
            refresh_git_status(state, &workspace)?;
            Ok(None)
        }

        RequestBody::PullProjectBranch { project, merge } => {
            let _location = state.hold_project_location(&project)?;
            let project = state.store.require_project(&project)?;
            let outcome = project_git::pull::pull_project_now(state, project, merge)
                .await
                .map_err(anyhow::Error::new)?;
            Ok(Some(Event::ProjectBranchPulled {
                id: request_id,
                outcome,
            }))
        }

        RequestBody::RefreshProjectGitStatus { project } => {
            let _location = state.hold_project_location(&project)?;
            let project = state.store.require_project(&project)?;
            let status = project_git::status::recheck_project_now(state, project).await;
            Ok(Some(Event::ProjectGitRechecked {
                id: request_id,
                status,
            }))
        }

        RequestBody::CreateShellTerminal {
            project,
            workspace,
            worktree,
            path,
            cols,
            rows,
        } => {
            // Refused once a planned stop raises its handover barrier, and waited for by it: a
            // terminal started while the others are handed over would be no one's.
            let _admission = state.admit_change()?;
            let size = crate::terminal::shell::start_size(cols, rows);
            let target =
                crate::terminal::shell::Target::from_request(project, workspace, worktree, path)?;
            let shell_terminal = crate::terminal::shell::create(state, target, size).await?;
            Ok(Some(Event::ShellTerminalCreated {
                id: request_id,
                shell_terminal,
            }))
        }

        RequestBody::RenameShellTerminal {
            shell_terminal,
            title,
        } => {
            crate::terminal::shell::rename(
                state,
                &shell_terminal,
                required_text("title", &title)?,
            )?;
            Ok(None)
        }

        RequestBody::CloseShellTerminal {
            shell_terminal,
            only_if_idle,
        } => {
            // A close would remove the record and name, which the next daemon, now the
            // terminal's, could not honor.
            let _admission = state.admit_change()?;
            if only_if_idle {
                crate::terminal::shell::close_if_idle(state, &shell_terminal).await;
            } else {
                crate::terminal::shell::close(state, &shell_terminal).await?;
            }
            Ok(None)
        }

        RequestBody::OpenProjectTerminal { project } => {
            let project = state.store.require_project(&project)?;
            let path = project.path;
            tokio::task::spawn_blocking(move || {
                host_open::terminal::open_directory(Path::new(&path))
            })
            .await??;
            Ok(None)
        }

        RequestBody::OpenSessionInApp {
            session,
            keep_process_ids,
        } => {
            native_app::open_session_in_app(state, &session, keep_process_ids).await?;
            Ok(None)
        }

        RequestBody::ProbeNativeApps { sessions } => {
            let state = Arc::clone(state);
            let probe =
                tokio::task::spawn_blocking(move || native_app::probe(&state, &sessions)).await??;
            Ok(Some(Event::NativeApps {
                id: request_id,
                agents: probe.agents,
                sessions_seen: probe.seen,
                sessions_unseen: probe.unseen,
            }))
        }

        RequestBody::OpenProjectDirectory { project } => {
            let project = state.store.require_project(&project)?;
            let path = project.path;
            tokio::task::spawn_blocking(move || host_open::paths::open(Path::new(&path))).await??;
            Ok(None)
        }

        RequestBody::RevealProjectPath {
            project,
            path,
            worktree,
        }
        | RequestBody::OpenProjectPath {
            project,
            path,
            worktree,
        } => {
            let state = Arc::clone(state);
            tokio::task::spawn_blocking(move || {
                let resolve = if reveal {
                    crate::browse::scope::resolve_project_path
                } else {
                    crate::browse::scope::resolve_project_path_to_open
                };
                let path = resolve(&state, &project, worktree.as_deref(), &path, &|| {
                    state.host_tools.isolated_git()
                })?;
                host_open::paths::open_path(&path, reveal)
            })
            .await??;
            Ok(None)
        }

        RequestBody::ProbePathLinks { project, paths } => {
            let state = Arc::clone(state);
            let _permit = crate::path_links::PROBE_PERMITS.acquire().await?;
            let links = tokio::task::spawn_blocking(move || {
                crate::path_links::probe(&state, project.as_deref(), paths)
            })
            .await??;
            Ok(Some(Event::PathLinks {
                id: request_id,
                links,
            }))
        }

        RequestBody::OpenPathLink { project, path } => {
            let state = Arc::clone(state);
            tokio::task::spawn_blocking(move || {
                crate::path_links::open(&state, project.as_deref(), &path)
            })
            .await??;
            Ok(None)
        }

        RequestBody::RevealPathLink { project, path } => {
            let state = Arc::clone(state);
            tokio::task::spawn_blocking(move || {
                crate::path_links::reveal(&state, project.as_deref(), &path)
            })
            .await??;
            Ok(None)
        }

        RequestBody::PushProjectBranch { project } => {
            let _location = state.hold_project_location(&project)?;
            let project = state.store.require_project(&project)?;
            let state = Arc::clone(state);
            tokio::task::spawn_blocking(move || {
                project_git::push::push_current_branch(&state, &project)
            })
            .await??;
            Ok(None)
        }

        RequestBody::SwitchProjectBranch { project, branch } => {
            let _location = state.hold_project_location(&project)?;
            let project = state.store.require_project(&project)?;
            let state = Arc::clone(state);
            tokio::task::spawn_blocking(move || {
                project_git::switch::switch_branch(&state, &project, &branch)
            })
            .await??;
            Ok(None)
        }

        RequestBody::RestoreProjectChanges {
            project,
            expected_path,
        } => {
            let _location = state.hold_project_location(&project)?;
            let project = state.store.require_project(&project)?;
            if expected_path.is_some_and(|expected| expected != project.path) {
                return Err(crate::state::project_busy());
            }
            let state = Arc::clone(state);
            tokio::task::spawn_blocking(move || {
                project_git::restore::restore_project(&state, &project)
            })
            .await??;
            Ok(None)
        }

        RequestBody::CreateAccount {
            agent,
            name,
            config_dir,
        } => {
            create_account(state, agent, name, config_dir)?;
            Ok(None)
        }

        RequestBody::UpdateAccount {
            account,
            name,
            config_dir,
            base_versions,
        } => {
            update_account_requested(
                state,
                account,
                name,
                config_dir,
                &base_versions.unwrap_or_default(),
            )
            .await?;
            Ok(None)
        }

        RequestBody::SetProviderSetting {
            agent,
            setting,
            value,
        } => {
            set_provider_setting(state, agent, &setting, value)?;
            Ok(None)
        }

        RequestBody::SetAccountDisabled {
            agent,
            account,
            disabled,
        } => {
            set_account_disabled(state, agent, account.as_deref(), disabled)?;
            Ok(None)
        }

        RequestBody::SetAccountSharing { account, share } => {
            account_sharing::set(state, account, share).await?;
            Ok(None)
        }

        RequestBody::SetDefaultAccountName { agent, name } => {
            set_default_account_name(state, agent, &name)?;
            Ok(None)
        }

        RequestBody::DeleteAccount {
            account,
            trash_directory,
        } => {
            delete_account_requested(state, account, trash_directory).await?;
            Ok(None)
        }

        RequestBody::InspectAccountTrash { account } => Ok(Some(Event::AccountTrashInspected {
            id: request_id,
            outcome: crate::accounts::trash::inspect(state, &account).await?,
        })),

        RequestBody::AddAgent { agent } => {
            add_agent(state, agent)?;
            Ok(None)
        }

        RequestBody::ReorderAgents { agents } => {
            reorder_agents(state, &agents)?;
            Ok(None)
        }

        RequestBody::ReorderAccounts { agent, accounts } => {
            reorder_accounts(state, agent, &accounts)?;
            Ok(None)
        }

        RequestBody::RemoveAgent { agent } => {
            remove_agent(state, agent)?;
            Ok(None)
        }

        RequestBody::PublishClientDialog {
            dialog,
            client,
            title,
            message,
            local_only,
            choices,
        } => {
            let caller = caller.ok_or_else(client_dialogs::no_connection)?;
            state.client_dialogs.publish(
                caller,
                client_dialogs::ClientDialog {
                    dialog,
                    client,
                    title,
                    message,
                    local_only,
                    choices,
                },
            )?;
            Ok(None)
        }

        RequestBody::WithdrawClientDialog { dialog } => {
            let caller = caller.ok_or_else(client_dialogs::no_connection)?;
            state.client_dialogs.withdraw(caller, &dialog);
            Ok(None)
        }

        RequestBody::Ping => Ok(None),

        RequestBody::Shutdown => {
            state.request_shutdown();
            Ok(None)
        }

        RequestBody::PlannedStop => match state.request_planned_stop_unless_holders_in_service() {
            Ok(()) => Ok(None),
            Err(RestartRefusal::HoldersInService) => Err(holders_in_service_refusal()),
            // Not what this request is refused for: a planned stop follows no application and
            // takes a stop asked for already as its own.
            Err(refusal) => Err(anyhow::anyhow!(
                "a planned stop was refused as {}: {}",
                refusal.code(),
                refusal.message()
            )),
        },

        RequestBody::HandoverCheck {
            holder_floor,
            target_version,
        } => {
            let state = Arc::clone(state);
            let check = tokio::task::spawn_blocking(move || {
                handover_check::check(&state, holder_floor.as_deref(), target_version.as_deref())
            })
            .await?;
            Ok(Some(Event::HandoverCheck {
                id: request_id,
                known: check.known,
                sessions: check.sessions,
                shell_terminals: check.shell_terminals,
                unreached_shell_terminals: check.unreached_shell_terminals,
            }))
        }
    }
}

/// The shell environment a use of a reset credit runs the agent's CLI in. A test has none: a
/// request that got through to it would spend a credit of the machine's own account.
#[cfg(not(test))]
fn reset_credit_shell() -> quotas::ShellSource {
    Arc::new(env_shell::launch_snapshot)
}

#[cfg(test)]
fn reset_credit_shell() -> quotas::ShellSource {
    Arc::new(|| anyhow::bail!("no shell environment under test"))
}

/// The shell environment a sign-in to or out of an account's MCP server runs the agent's CLI in,
/// the one a launch has. A test has none: the run would otherwise sign the user's own account in.
#[cfg(not(test))]
fn mcp_auth_shell() -> quotas::ShellSource {
    Arc::new(env_shell::launch_snapshot)
}

#[cfg(test)]
fn mcp_auth_shell() -> quotas::ShellSource {
    Arc::new(|| anyhow::bail!("no shell environment under test"))
}

/// The shell environment a reading of an account's MCP servers runs the agent's CLI in. A test has
/// none: the reading would otherwise run the machine's own CLI against the user's own account.
#[cfg(not(test))]
fn inventory_shell() -> quotas::ShellSource {
    Arc::new(env_shell::cached_snapshot)
}

#[cfg(test)]
fn inventory_shell() -> quotas::ShellSource {
    Arc::new(|| anyhow::bail!("no shell environment under test"))
}

/// What is left to do for a session [`open_session_detached`] recorded: launching its agent. It
/// starts once the reply that tells the client of the session has been queued, so that a launch
/// that fails at once cannot have the session deleted on the client before the client has been
/// told it exists. Run by [`Followup::start`]; dropping one nobody got to — a connection that went
/// away — runs it too, so the session never stays `starting` for want of it. The launch is spawned
/// on the runtime the follow-up was made on, so a drop outside any runtime does not panic.
pub struct Followup(Option<Box<dyn FnOnce() + Send>>);

impl Followup {
    pub fn start(mut self) {
        self.run();
    }

    fn run(&mut self) {
        if let Some(start) = self.0.take() {
            start();
        }
    }
}

impl Drop for Followup {
    fn drop(&mut self) {
        self.run();
    }
}

#[cfg(test)]
mod tests;
