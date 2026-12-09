use std::path::Path;

use super::*;
use crate::{adapter, test_support::app_state};

fn check(home: &Path, cwd: &Path, names: &[&str]) -> Option<ServerOverrideCheck> {
    Some(ServerOverrideCheck {
        config_home: home.to_path_buf(),
        cwd: cwd.to_path_buf(),
        names: names.iter().map(|name| name.to_string()).collect(),
    })
}

fn refresh(state: &AppState) -> bool {
    state
        .refresh_server_overrides(|agent, check| adapter::provider(agent).overridden_servers(check))
        .unwrap()
}

#[tokio::test]
async fn listings_follow_current_config_across_launches_without_a_relaunch() {
    let (state, dir) = app_state("server-overrides");
    let home = dir.join("account");
    let first = dir.join("first");
    let second = dir.join("second");
    std::fs::create_dir_all(&home).unwrap();
    std::fs::create_dir_all(first.join(".codex")).unwrap();
    std::fs::create_dir_all(&second).unwrap();
    let account_config = home.join("config.toml");
    std::fs::write(
        &account_config,
        "[mcp_servers.memory]\ncommand = \"account\"\n",
    )
    .unwrap();
    std::fs::write(
        first.join(".codex/config.toml"),
        "[mcp_servers.project_tool]\ncommand = \"project\"\n",
    )
    .unwrap();

    let account = Some("account".to_string());
    let first_id = Some("first".to_string());
    let second_id = Some("second".to_string());
    assert!(state.record_server_overrides(
        AgentId::CODEX,
        account.clone(),
        first_id.clone(),
        check(&home, &first, &["memory", "project_tool"]),
    ));
    assert!(state.record_server_overrides(
        AgentId::CODEX,
        account.clone(),
        second_id,
        check(&home, &second, &["memory", "added"]),
    ));

    assert!(refresh(&state));
    let current = state.current_server_overrides();
    assert_eq!(
        current["memory"],
        [ServerOverriddenBy {
            agent: AgentId::CODEX,
            account: account.clone(),
            source: ServerOverrideSource::AccountConfig,
            project: None,
        }]
    );
    let project_override = ServerOverriddenBy {
        agent: AgentId::CODEX,
        account: account.clone(),
        source: ServerOverrideSource::ProjectConfig,
        project: first_id.clone(),
    };
    assert_eq!(
        current["project_tool"],
        std::slice::from_ref(&project_override)
    );
    assert!(!current.contains_key("added"));

    std::fs::remove_file(&account_config).unwrap();
    assert!(refresh(&state));
    let current = state.current_server_overrides();
    assert!(!current.contains_key("memory"));
    assert_eq!(current["project_tool"], [project_override]);

    std::fs::write(&account_config, "[mcp_servers.added]\ncommand = \"new\"\n").unwrap();
    assert!(refresh(&state));
    let current = state.current_server_overrides();
    assert_eq!(
        current["added"],
        [ServerOverriddenBy {
            agent: AgentId::CODEX,
            account: account.clone(),
            source: ServerOverrideSource::AccountConfig,
            project: None,
        }]
    );

    assert!(state.record_server_overrides(AgentId::CODEX, account.clone(), first_id.clone(), None,));
    assert!(!state.record_server_overrides(AgentId::CODEX, account, first_id, None));
    let current = state.current_server_overrides();
    assert!(!current.contains_key("project_tool"));
    assert!(current.contains_key("added"));
}

#[tokio::test]
async fn checks_go_with_their_project_or_account() {
    let (state, dir) = app_state("server-overrides-forget");
    let home = dir.join("account");
    let cwd = dir.join("project");
    std::fs::create_dir_all(&home).unwrap();
    std::fs::create_dir_all(&cwd).unwrap();
    std::fs::write(
        home.join("config.toml"),
        "[mcp_servers.docs]\ncommand = \"docs\"\n",
    )
    .unwrap();
    let docs = || check(&home, &cwd, &["docs"]);
    state.record_server_overrides(AgentId::CODEX, None, Some("p1".to_string()), docs());
    state.record_server_overrides(AgentId::CODEX, Some("a1".to_string()), None, docs());
    state.record_server_overrides(
        AgentId::CODEX,
        Some("a2".to_string()),
        Some("p2".to_string()),
        docs(),
    );
    assert!(refresh(&state));
    assert_eq!(state.current_server_overrides()["docs"].len(), 3);

    assert!(!state.forget_server_overrides_of_projects(&["other"]));
    assert!(state.forget_server_overrides_of_projects(&["p1", "p3"]));
    assert_eq!(state.current_server_overrides()["docs"].len(), 2);
    assert!(!state.forget_server_overrides_of_account("other"));
    assert!(state.forget_server_overrides_of_account("a1"));
    assert!(state.forget_server_overrides_of_account("a2"));
    assert!(state.current_server_overrides().is_empty());
}

#[tokio::test]
async fn a_new_request_rereads_config_and_a_replaced_scope_discards_its_old_result() {
    let (state, dir) = app_state("server-overrides-reread");
    let account = Some("account".to_string());
    let project = Some("project".to_string());
    let lookup = check(&dir, &dir, &["memory"]);
    let result = || vec![("memory".to_string(), ServerOverrideSource::AccountConfig)];
    assert!(state.record_server_overrides(
        AgentId::CODEX,
        account.clone(),
        project.clone(),
        lookup.clone(),
    ));
    assert!(state
        .refresh_server_overrides(move |_, _| result())
        .unwrap());
    assert!(state.current_server_overrides().contains_key("memory"));

    assert!(state.refresh_server_overrides(|_, _| Vec::new()).unwrap());
    assert!(state.current_server_overrides().is_empty());

    let changing_state = Arc::clone(&state);
    assert!(!state
        .refresh_server_overrides(move |_, _| {
            assert!(changing_state.record_server_overrides(
                AgentId::CODEX,
                account.clone(),
                project.clone(),
                None,
            ));
            assert!(changing_state.record_server_overrides(
                AgentId::CODEX,
                account.clone(),
                project.clone(),
                lookup.clone(),
            ));
            result()
        })
        .unwrap());
    assert!(state.current_server_overrides().is_empty());
    assert!(state
        .refresh_server_overrides(move |_, _| result())
        .unwrap());
}
