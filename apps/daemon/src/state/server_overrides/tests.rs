use super::*;
use crate::test_support::app_state;

/// A launch's record replaces the one before it for the same agent, account and project, says
/// whether the listing changes, and names a project only for its own configuration's source.
#[tokio::test]
async fn a_launchs_record_replaces_the_one_before_it() {
    let (state, _dir) = app_state("server-overrides");
    let account = |id: &str| Some(id.to_string());
    let project = || Some("p1".to_string());
    assert!(state.record_server_overrides(
        AgentId::CODEX,
        None,
        project(),
        vec![
            ("docs".to_string(), ServerOverrideSource::AccountConfig),
            ("tool".to_string(), ServerOverrideSource::ProjectConfig),
        ],
    ));
    assert!(!state.record_server_overrides(
        AgentId::CODEX,
        None,
        project(),
        vec![
            ("docs".to_string(), ServerOverrideSource::AccountConfig),
            ("tool".to_string(), ServerOverrideSource::ProjectConfig),
        ],
    ));
    assert!(state.record_server_overrides(
        AgentId::CODEX,
        account("a2"),
        Some("p2".to_string()),
        vec![("docs".to_string(), ServerOverrideSource::AccountConfig)],
    ));
    let docs = state.overridden_by("docs");
    assert_eq!(docs.len(), 2);
    assert!(docs.iter().all(|entry| entry.project.is_none()));
    assert_eq!(
        state.overridden_by("tool"),
        [ServerOverriddenBy {
            agent: AgentId::CODEX,
            account: None,
            source: ServerOverrideSource::ProjectConfig,
            project: project(),
        }]
    );
    // The next launch of the first key no longer finds the servers overridden.
    assert!(state.record_server_overrides(AgentId::CODEX, None, project(), Vec::new()));
    assert!(state.overridden_by("tool").is_empty());
    assert_eq!(state.overridden_by("docs").len(), 1);
}

/// What a launch recorded goes with the project or the account it was for, and the caller is told
/// whether anything went, so that the listing that carried it is announced.
#[tokio::test]
async fn records_go_with_their_project_or_account() {
    let (state, _dir) = app_state("server-overrides-forget");
    let docs = || vec![("docs".to_string(), ServerOverrideSource::AccountConfig)];
    state.record_server_overrides(AgentId::CODEX, None, Some("p1".to_string()), docs());
    state.record_server_overrides(AgentId::CODEX, Some("a1".to_string()), None, docs());
    state.record_server_overrides(
        AgentId::CODEX,
        Some("a2".to_string()),
        Some("p2".to_string()),
        docs(),
    );
    assert_eq!(state.overridden_by("docs").len(), 3);

    assert!(!state.forget_server_overrides_of_projects(&["other"]));
    assert!(state.forget_server_overrides_of_projects(&["p1", "p3"]));
    assert_eq!(state.overridden_by("docs").len(), 2);
    assert!(!state.forget_server_overrides_of_account("other"));
    assert!(state.forget_server_overrides_of_account("a1"));
    assert!(state.forget_server_overrides_of_account("a2"));
    assert!(state.overridden_by("docs").is_empty());
}
