//! The built-in orchestration plugin in the library: installed with its default rule on a fresh
//! library, left alone at the same version, upgraded beside a running session's version with the
//! user's rules kept, never given its default rule again once the user removed every rule, and
//! refused deletion.

use std::path::PathBuf;
use std::sync::Arc;

use super::install_orchestration;
use crate::coordinator::handle;
use crate::extensions::built_in::ORCHESTRATION;
use crate::extensions::launch::LaunchExtensions;
use crate::protocol::{
    error_code, AgentId, ExtensionKind, ExtensionOrigin, ExtensionPackage, ExtensionRule,
    ExtensionSessionKinds, RequestBody, SessionKind, SessionStatus,
};
use crate::state::AppState;
use crate::test_support::{code_of, hub_session, workspace_with_project_and_accounts};

const SKILL: &str = "orchestrate-child-sessions";

/// An agent other than the test one.
fn other_agent() -> AgentId {
    AgentId::ALL
        .into_iter()
        .find(|agent| *agent != AgentId::TEST)
        .unwrap()
}

fn current_dir(package: &ExtensionPackage) -> PathBuf {
    PathBuf::from(
        &package
            .versions
            .iter()
            .find(|version| version.id == package.current_version)
            .unwrap()
            .path,
    )
}

/// The skills a project session of `agent` in `workspace-1` is given.
fn project_session_skills(state: &AppState, agent: AgentId) -> Vec<String> {
    let resolved = state
        .store
        .resolve_extensions("workspace-1", SessionKind::Project, agent)
        .unwrap();
    LaunchExtensions::gather(&resolved)
        .skills
        .into_iter()
        .map(|skill| skill.name)
        .collect()
}

fn hub_session_skills(state: &AppState) -> Vec<String> {
    let resolved = state
        .store
        .resolve_extensions("workspace-1", SessionKind::Hub, AgentId::TEST)
        .unwrap();
    LaunchExtensions::gather(&resolved)
        .skills
        .into_iter()
        .map(|skill| skill.name)
        .collect()
}

#[test]
fn a_fresh_library_gets_the_plugin_with_its_default_rule_and_a_project_session_its_skill() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-built-in-fresh");
    let package = install_orchestration(&state, "1.0.0").unwrap();
    assert_eq!(
        (
            package.kind,
            package.origin,
            package.name.as_str(),
            package.version.as_deref()
        ),
        (
            ExtensionKind::Plugin,
            ExtensionOrigin::BuiltIn,
            ORCHESTRATION,
            Some("1.0.0")
        )
    );
    assert!(package.description.is_some());
    assert!(!package.auto_update);
    assert_eq!(
        current_dir(&package),
        state
            .extensions
            .version_dir(ExtensionOrigin::BuiltIn, ORCHESTRATION, Some("1.0.0"))
    );
    assert!(current_dir(&package)
        .join(format!("skills/{SKILL}/SKILL.md"))
        .is_file());
    assert_eq!(
        state.store.extension_rules(&package.id).unwrap(),
        vec![ExtensionRule {
            workspace_ids: None,
            session_kinds: ExtensionSessionKinds::Project,
            agents: None,
        }]
    );
    for agent in AgentId::ALL {
        assert_eq!(
            project_session_skills(&state, agent),
            vec![SKILL],
            "{agent:?}"
        );
    }
    assert!(
        hub_session_skills(&state).is_empty(),
        "hub sessions are not in the default rule"
    );
    let listed = state.store.list_extensions().unwrap();
    assert_eq!(listed.len(), 1);
}

#[test]
fn the_same_version_is_left_as_it_is() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-built-in-same");
    let first = install_orchestration(&state, "1.0.0").unwrap();
    let again = install_orchestration(&state, "1.0.0").unwrap();
    assert_eq!(again, first);
}

/// An upgrade installs the new version beside the one a running session was given, keeps the
/// rules the user set, and the old version goes once that session is archived.
#[test]
fn an_upgrade_keeps_the_users_rules_and_the_running_sessions_version() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-built-in-upgrade");
    let first = install_orchestration(&state, "1.0.0").unwrap();
    let rules = vec![ExtensionRule {
        workspace_ids: Some(vec!["workspace-1".to_string()]),
        session_kinds: ExtensionSessionKinds::Both,
        agents: Some(vec![other_agent()]),
    }];
    state.store.set_extension_rules(&first.id, &rules).unwrap();
    state
        .store
        .insert_session(&hub_session("running", SessionStatus::Idle))
        .unwrap();
    state
        .store
        .record_extension_uses("running", std::slice::from_ref(&first.current_version))
        .unwrap();

    let upgraded = install_orchestration(&state, "1.1.0").unwrap();
    assert_eq!(upgraded.id, first.id);
    assert_eq!(upgraded.version.as_deref(), Some("1.1.0"));
    assert_ne!(upgraded.current_version, first.current_version);
    assert_eq!(
        upgraded.versions.len(),
        2,
        "the running session's version is kept"
    );
    assert!(current_dir(&first).is_dir());
    assert!(current_dir(&upgraded).is_dir());
    assert_eq!(state.store.extension_rules(&first.id).unwrap(), rules);

    archive(&state, "running");
    super::super::remove_unused_versions(&state);
    let cleaned = state.store.require_extension(&first.id).unwrap();
    assert_eq!(cleaned.versions.len(), 1);
    assert_eq!(cleaned.current_version, upgraded.current_version);
    assert!(!current_dir(&first).exists());
}

/// Removing every rule switches the plugin off, and an upgrade does not give it its default rule
/// again.
#[test]
fn a_plugin_switched_off_stays_off_across_an_upgrade() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-built-in-off");
    let first = install_orchestration(&state, "1.0.0").unwrap();
    state.store.set_extension_rules(&first.id, &[]).unwrap();
    assert!(project_session_skills(&state, AgentId::TEST).is_empty());
    install_orchestration(&state, "2.0.0").unwrap();
    assert!(state.store.extension_rules(&first.id).unwrap().is_empty());
    assert!(project_session_skills(&state, AgentId::TEST).is_empty());
}

/// A version whose files are gone is installed again.
#[test]
fn a_current_version_whose_files_are_gone_is_installed_again() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-built-in-gone");
    let first = install_orchestration(&state, "1.0.0").unwrap();
    std::fs::remove_dir_all(current_dir(&first)).unwrap();
    let again = install_orchestration(&state, "1.0.0").unwrap();
    assert_eq!(again.versions.len(), 1);
    assert!(current_dir(&again)
        .join(format!("skills/{SKILL}/SKILL.md"))
        .is_file());
    assert_eq!(project_session_skills(&state, AgentId::TEST), vec![SKILL]);
}

#[tokio::test]
async fn a_built_in_package_cannot_be_deleted() {
    let (state, _dir) = workspace_with_project_and_accounts("extensions-built-in-delete");
    let package = install_orchestration(&state, "1.0.0").unwrap();
    let refused = handle(
        &state,
        None,
        RequestBody::DeleteExtension {
            extension: package.id.clone(),
        },
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&refused), error_code::EXTENSION_BUILT_IN);
    assert_eq!(state.store.require_extension(&package.id).unwrap(), package);
    assert!(current_dir(&package).is_dir());
}

fn archive(state: &Arc<AppState>, session: &str) {
    state
        .store
        .update_session_status_if(session, SessionStatus::Idle, SessionStatus::Archived)
        .unwrap();
}
