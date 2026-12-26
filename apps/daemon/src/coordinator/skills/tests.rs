use crate::coordinator::handle;
use crate::coordinator::test_support::{workspace, workspace_workdir_in};
use crate::protocol::{error_code, AgentId, Event, RequestBody, SessionKind};
use crate::test_support::{bare_session, code_of};

fn write(path: &std::path::Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

async fn listed(state: &std::sync::Arc<crate::state::AppState>, session: &str) -> Vec<String> {
    match handle(
        state,
        None,
        RequestBody::ListSessionSkills {
            session: session.to_string(),
        },
    )
    .await
    .unwrap()
    {
        Some(Event::SessionSkillsListed { skills, .. }) => {
            skills.into_iter().map(|skill| skill.name).collect()
        }
        other => panic!("not a skills listing: {other:?}"),
    }
}

/// A session lists the skills of its own working directory and of its pinned account's directory;
/// an unknown session is refused.
#[tokio::test]
async fn a_session_lists_the_skills_of_its_directory_and_its_pinned_account() {
    let (state, dir) = crate::test_support::app_state("coordinator-list-session-skills");
    let workdir = workspace_workdir_in(&dir);
    // A repository, so that the walk stops here and reads no `.claude` above it.
    std::fs::create_dir_all(workdir.join(".git")).unwrap();
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    write(
        &workdir.join(".claude/skills/project/SKILL.md"),
        "---\n---\n",
    );
    let account = dir.join("account/.claude");
    write(&account.join("skills/account/SKILL.md"), "---\n---\n");

    let mut plain = bare_session("plain", SessionKind::Hub);
    plain.agent = AgentId::CLAUDE;
    state.store.insert_session(&plain).unwrap();
    assert_eq!(listed(&state, "plain").await, ["project"]);

    let mut pinned = bare_session("pinned", SessionKind::Hub);
    pinned.config_dir = Some(account.to_string_lossy().into_owned());
    state.store.insert_session(&pinned).unwrap();
    assert_eq!(listed(&state, "pinned").await, ["account", "project"]);

    let refused = handle(
        &state,
        None,
        RequestBody::ListSessionSkills {
            session: "nobody".to_string(),
        },
    )
    .await
    .expect_err("no such session");
    assert_eq!(code_of(&refused), error_code::UNKNOWN_SESSION);
}

/// An agent that declares no skill prefix has no skills, and that is no error.
#[tokio::test]
async fn an_agent_without_a_skill_prefix_lists_none() {
    let (state, dir) = crate::test_support::app_state("coordinator-list-session-skills-none");
    let workdir = workspace_workdir_in(&dir);
    // A repository, so that the walk stops here and reads no `.claude` above it.
    std::fs::create_dir_all(workdir.join(".git")).unwrap();
    state
        .store
        .insert_workspace(&workspace(AgentId::TEST, &workdir))
        .unwrap();
    write(
        &workdir.join(".claude/skills/project/SKILL.md"),
        "---\n---\n",
    );
    let mut session = bare_session("tester", SessionKind::Hub);
    session.agent = AgentId::TEST;
    state.store.insert_session(&session).unwrap();
    assert!(listed(&state, "tester").await.is_empty());
}

/// A pinned Codex account is exported as Codex's own variable, so its home's skills are listed,
/// and a directory its variable cannot name is refused rather than answered with the default
/// account's skills.
#[tokio::test]
async fn a_codex_session_lists_its_pinned_accounts_skills() {
    let (state, dir) = crate::test_support::app_state("coordinator-list-session-skills-codex");
    let workdir = workspace_workdir_in(&dir);
    // A repository, so that the walk stops here and reads no `.claude` above it.
    std::fs::create_dir_all(workdir.join(".git")).unwrap();
    state
        .store
        .insert_workspace(&workspace(AgentId::CODEX, &workdir))
        .unwrap();
    let account = dir.join("account/codex-home");
    write(&account.join("skills/alpha/SKILL.md"), "---\n---\n");

    let mut pinned = bare_session("pinned", SessionKind::Hub);
    pinned.agent = AgentId::CODEX;
    pinned.config_dir = Some(account.to_string_lossy().into_owned());
    state.store.insert_session(&pinned).unwrap();
    assert_eq!(listed(&state, "pinned").await, ["alpha"]);

    let mut plain = bare_session("plain", SessionKind::Hub);
    plain.agent = AgentId::CODEX;
    state.store.insert_session(&plain).unwrap();
    assert!(listed(&state, "plain").await.is_empty());
}

/// A pinned directory the agent's variable cannot name is refused, not answered as the default
/// account; one it can name is exported.
#[test]
fn an_account_directory_the_variable_cannot_name_is_refused() {
    use super::export_account_dir;

    let mut env = std::collections::HashMap::new();
    export_account_dir(&mut env, AgentId::CODEX, None).unwrap();
    assert!(env.is_empty());
    export_account_dir(
        &mut env,
        AgentId::CODEX,
        Some(std::path::Path::new("/a/home")),
    )
    .unwrap();
    assert_eq!(env["CODEX_HOME"], "/a/home");
    // A variable that names the parent takes only a directory of the entry's own name.
    let _parent = crate::providers::test_provider::config_dir_naming_parent();
    let refused = export_account_dir(
        &mut env,
        AgentId::TEST,
        Some(std::path::Path::new("/a/other")),
    )
    .expect_err("a directory the variable cannot name");
    let message = refused.to_string();
    assert!(
        message.contains("/a/other") && message.contains("cannot be used"),
        "{message}"
    );
}

/// A scan still stuck from an earlier request refuses the next one, rather than listing nothing.
#[tokio::test]
async fn a_scan_that_is_still_stuck_refuses_with_its_own_code() {
    let (state, dir) = crate::test_support::app_state("coordinator-list-session-skills-stuck");
    let workdir = workspace_workdir_in(&dir);
    // A repository, so that the walk stops here and reads no `.claude` above it.
    std::fs::create_dir_all(workdir.join(".git")).unwrap();
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    state
        .store
        .insert_session(&bare_session("stuck", SessionKind::Hub))
        .unwrap();
    let running = std::sync::Arc::new(());
    state
        .skill_scans
        .record("stuck".to_string(), std::sync::Arc::downgrade(&running));
    let refused = handle(
        &state,
        None,
        RequestBody::ListSessionSkills {
            session: "stuck".to_string(),
        },
    )
    .await
    .expect_err("a stuck scan");
    assert_eq!(code_of(&refused), error_code::SESSION_SKILLS_TIMED_OUT);
}

/// The extension library's skills a session's rules give it are listed as its agent names them
/// where the agent takes them natively (Claude Code, through the plugin `octoboard-skills`); an
/// agent whose running launch says which it took (Codex) lists none while none runs.
#[tokio::test]
async fn the_libraries_skills_are_listed_where_the_agent_takes_them_natively() {
    let (state, dir) = crate::test_support::app_state("coordinator-list-session-skills-library");
    let workdir = workspace_workdir_in(&dir);
    // A repository, so that the walk stops here and reads no `.claude` above it.
    std::fs::create_dir_all(workdir.join(".git")).unwrap();
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    let skill = dir.join("src/lint");
    write(&skill.join("SKILL.md"), "---\nname: lint\n---\nLint.\n");
    // An import gives the package the default rule, which matches every session.
    handle(
        &state,
        None,
        RequestBody::ImportExtension {
            path: skill.to_string_lossy().into_owned(),
        },
    )
    .await
    .unwrap();

    let mut claude = bare_session("claude", SessionKind::Hub);
    claude.agent = AgentId::CLAUDE;
    state.store.insert_session(&claude).unwrap();
    assert_eq!(listed(&state, "claude").await, ["octoboard-skills:lint"]);

    let mut codex = bare_session("codex", SessionKind::Hub);
    codex.agent = AgentId::CODEX;
    state.store.insert_session(&codex).unwrap();
    assert!(!listed(&state, "codex")
        .await
        .iter()
        .any(|name| name.contains("lint")));
}

/// A running Codex launch's session lists, beside Codex's own, the library's skills its server
/// took, named as Codex names them; once no launch runs they are gone.
#[tokio::test]
async fn a_codex_session_lists_the_library_skills_its_running_launch_took() {
    let (state, dir) = crate::test_support::app_state("coordinator-list-session-skills-given");
    let workdir = workspace_workdir_in(&dir);
    std::fs::create_dir_all(workdir.join(".git")).unwrap();
    state
        .store
        .insert_workspace(&workspace(AgentId::CODEX, &workdir))
        .unwrap();
    let account = dir.join("account/codex-home");
    write(&account.join("skills/alpha/SKILL.md"), "---\n---\n");
    let mut session = bare_session("codex", SessionKind::Hub);
    session.agent = AgentId::CODEX;
    session.config_dir = Some(account.to_string_lossy().into_owned());
    state.store.insert_session(&session).unwrap();

    let given = vec![crate::protocol::SessionSkill {
        name: "lint".to_string(),
        description: None,
    }];
    let live =
        crate::test_support::idle_stand_in_of("codex", AgentId::CODEX).with_given_skills(given);
    state.register_live(live.clone());
    assert_eq!(listed(&state, "codex").await, ["alpha", "lint"]);
}
