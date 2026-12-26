use super::*;
use crate::coordinator::handle;
use crate::coordinator::test_support::{
    bound_coordinator, bound_session, pins, project_of, status_of, workspace, workspace_workdir_in,
};
use crate::hostfs;
use crate::protocol::{
    error_code, Account, AgentId, Availability, Change, CodedError, Event, Launch, PerAgent,
    Project, ProjectAccount, ProjectSource, RequestBody, Session, SessionKind, SessionStatus,
};
use crate::store::LOCAL_HOST_ID;
use crate::test_support::bare_session;
use crate::test_support::{
    hub_session, idle_stand_in, session_ids, workspace_with_project_and_accounts,
};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// A project's deletion can be told to stop its sessions, but never goes ahead under a session
/// that is being launched; with nothing in flight it removes the project and its sessions.
#[tokio::test]
async fn deleting_a_project_with_stop_sessions_refuses_a_launch_in_flight() {
    let (state, dir) = crate::test_support::app_state("coordinator-delete-project-stop");
    let workdir = workspace_workdir_in(&dir);
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    state
        .store
        .insert_project(&Project {
            id: "project-1".to_string(),
            workspace_id: "workspace-1".to_string(),
            host_id: LOCAL_HOST_ID.to_string(),
            name: "Project".to_string(),
            path: "/tmp/project-1".to_string(),
            default_agent: None,
            source: ProjectSource::Local,
            remote_url: None,
            accounts: Default::default(),
            launch: Default::default(),
            trust_consent: false,
            pinned: false,
            tags: Vec::new(),
            description: None,
            git_workflow: Default::default(),
            versions: Default::default(),
        })
        .unwrap();
    state
        .store
        .insert_session(&Session {
            project_id: Some("project-1".to_string()),
            host_id: LOCAL_HOST_ID.to_string(),
            title: "Project".to_string(),
            status: SessionStatus::Archived,
            ..bare_session("project", SessionKind::Project)
        })
        .unwrap();
    let delete = || RequestBody::DeleteProject {
        delete_memory: false,
        project: "project-1".to_string(),
        stop_sessions: true,
        trash_directory: false,
        force_remove: Vec::new(),
        inspection: None,
    };

    let claim = state.begin_launch("project").unwrap();
    let refused = handle(&state, None, delete()).await.expect_err("launching");
    let coded = refused.downcast_ref::<CodedError>().expect("a coded error");
    assert_eq!(coded.code, error_code::PROJECT_HAS_RUNNING_SESSIONS);
    drop(claim);

    handle(&state, None, delete()).await.unwrap();
    assert!(state.store.get_project("project-1").unwrap().is_none());
    assert!(state.store.get_session("project").unwrap().is_none());
}

/// A clone reads nothing, and a directory source reads only the directories not yet
/// associated, keeping the URLs the reader finds.
#[tokio::test]
async fn remote_urls_are_read_for_unassociated_directories_of_the_directory_sources_only() {
    let (state, dir) = crate::test_support::app_state("coordinator-directory-remote-urls");
    let workdir = workspace_workdir_in(&dir);
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    let (taken, fresh, bare) = (dir.join("taken"), dir.join("fresh"), dir.join("bare"));
    let mut associated = project_of("workspace-1", "taken");
    associated.path = taken.to_string_lossy().into_owned();
    state.store.insert_project(&associated).unwrap();
    let directories: Vec<_> = [&taken, &fresh, &bare]
        .into_iter()
        .map(|path| hostfs::identity::Resolved::of(path.clone()))
        .collect();

    let reads = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let reader = |reads: &std::sync::Arc<std::sync::Mutex<Vec<PathBuf>>>| {
        let reads = reads.clone();
        move |path: &Path| {
            reads.lock().unwrap().push(path.to_path_buf());
            path.ends_with("fresh")
                .then(|| "https://example.com/f.git".to_string())
        }
    };

    let associated = associated_directories(&state, "workspace-1").await.unwrap();
    let urls = directory_remote_urls(
        &associated,
        ProjectSource::Git,
        &directories,
        reader(&reads),
    )
    .await
    .unwrap();
    assert!(urls.is_empty() && reads.lock().unwrap().is_empty());

    for source in [ProjectSource::Local, ProjectSource::Parent] {
        reads.lock().unwrap().clear();
        let urls = directory_remote_urls(&associated, source, &directories, reader(&reads))
            .await
            .unwrap();
        let mut read = reads.lock().unwrap().clone();
        read.sort();
        assert_eq!(read, vec![bare.clone(), fresh.clone()]);
        assert_eq!(
            urls,
            HashMap::from([(fresh.clone(), "https://example.com/f.git".to_string())])
        );
    }
}

/// An explicit default agent is kept as given; an absent one takes the one the directory is
/// set up for, unless that agent is determined unavailable or the client asked for no
/// detection.
#[tokio::test]
async fn add_project_detects_the_agent_only_when_none_is_given() {
    let (state, dir) = crate::test_support::app_state("coordinator-add-project-detect");
    let workdir = workspace_workdir_in(&dir);
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    let add = |name: &str, default_agent: Option<AgentId>, detect_default_agent: bool| {
        let repo = dir.join(name);
        std::fs::create_dir(&repo).expect("repo");
        std::fs::write(repo.join("AGENTS.md"), "").expect("marker");
        add_project(
            &state,
            AddProjectRequest {
                workspace_id: "workspace-1".to_string(),
                source: ProjectSource::Local,
                path: Some(repo.to_string_lossy().into_owned()),
                remote_url: None,
                name: None,
                default_agent,
                settings: NewProjectSettings::default(),
                detect_default_agent,
                tags: None,
                description: None,
                check_launch: true,
                check_text_limits: true,
                create_directory: false,
            },
        )
    };

    assert_eq!(
        add("auto", None, true).await.unwrap()[0].default_agent,
        Some(AgentId::CODEX)
    );
    assert_eq!(
        add("explicit", Some(AgentId::GROK), true).await.unwrap()[0].default_agent,
        Some(AgentId::GROK)
    );
    // A client that has shown the detection and was told to keep "inherit" gets none stored.
    assert_eq!(
        add("kept-auto", None, false).await.unwrap()[0].default_agent,
        None
    );
    state.set_agent_availability(vec![crate::protocol::AgentAvailability {
        agent: AgentId::CODEX,
        availability: Availability::Unavailable,
        default_account_dir: None,
    }]);
    assert_eq!(
        add("missing", None, true).await.unwrap()[0].default_agent,
        None
    );
}

/// A description is the user's words about one project, so a parent directory that adds
/// several takes none of it, as it takes none of a name; a single project keeps it trimmed.
#[tokio::test]
async fn add_project_applies_a_description_to_a_single_project_only() {
    let (state, dir) = crate::test_support::app_state("coordinator-add-project-description");
    let workdir = workspace_workdir_in(&dir);
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    let add = |source: ProjectSource, path: &Path| {
        add_project(
            &state,
            AddProjectRequest {
                workspace_id: "workspace-1".to_string(),
                source,
                path: Some(path.to_string_lossy().into_owned()),
                remote_url: None,
                name: None,
                default_agent: None,
                settings: NewProjectSettings::default(),
                detect_default_agent: false,
                tags: None,
                description: Some("  Billing.  ".to_string()),
                check_launch: true,
                check_text_limits: true,
                create_directory: false,
            },
        )
    };

    let single = dir.join("single");
    std::fs::create_dir(&single).unwrap();
    let added = add(ProjectSource::Local, &single).await.unwrap();
    assert_eq!(added[0].description.as_deref(), Some("Billing."));

    let parent = dir.join("parent");
    for name in ["one", "two"] {
        std::fs::create_dir_all(parent.join(name).join(".git")).unwrap();
    }
    let added = add(ProjectSource::Parent, &parent).await.unwrap();
    assert_eq!(added.len(), 2);
    assert!(added.iter().all(|project| project.description.is_none()));
}

/// A directory already associated is refused when written through a link or, where the file
/// system folds case, in another case; another workspace's project does not count.
#[tokio::test]
async fn add_project_refuses_a_directory_spelled_another_way() {
    let (state, dir) = crate::test_support::app_state("coordinator-add-project-spellings");
    let workdir = workspace_workdir_in(&dir);
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    let mut other = workspace(AgentId::CLAUDE, &workdir);
    other.id = "workspace-2".to_string();
    other.name = "Other".to_string();
    state.store.insert_workspace(&other).unwrap();
    let add = |workspace_id: &str, path: &Path| {
        add_project(
            &state,
            AddProjectRequest {
                workspace_id: workspace_id.to_string(),
                source: ProjectSource::Local,
                path: Some(path.to_string_lossy().into_owned()),
                remote_url: None,
                name: None,
                default_agent: None,
                settings: NewProjectSettings::default(),
                detect_default_agent: false,
                tags: None,
                description: None,
                check_launch: true,
                check_text_limits: true,
                create_directory: false,
            },
        )
    };
    let is_already_added = |err: anyhow::Error| {
        err.downcast_ref::<CodedError>().map(|coded| coded.code)
            == Some(error_code::ALL_PROJECTS_ALREADY_ADDED)
    };

    let real = dir.join("Real");
    std::fs::create_dir(&real).unwrap();
    let link = dir.join("link");
    crate::test_support::symlink(&real, &link).unwrap();
    add("workspace-1", &link).await.unwrap();
    assert!(is_already_added(
        add("workspace-1", &real).await.unwrap_err()
    ));
    // The path is stored as it was given.
    assert_eq!(
        state.store.project_paths("workspace-1").unwrap(),
        vec![link.to_string_lossy().into_owned()]
    );
    assert_eq!(add("workspace-2", &real).await.unwrap().len(), 1);
}

/// Two directories of one parent that are the same directory become one project.
#[tokio::test]
async fn add_project_associates_a_linked_repository_of_a_parent_once() {
    let (state, dir) = crate::test_support::app_state("coordinator-add-project-parent-link");
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workspace_workdir_in(&dir)))
        .unwrap();
    let parent = dir.join("parent");
    std::fs::create_dir_all(parent.join("repo").join(".git")).unwrap();
    crate::test_support::symlink(parent.join("repo"), parent.join("repo-link")).unwrap();

    let added = add_project(
        &state,
        AddProjectRequest {
            workspace_id: "workspace-1".to_string(),
            source: ProjectSource::Parent,
            path: Some(parent.to_string_lossy().into_owned()),
            remote_url: None,
            name: None,
            default_agent: None,
            settings: NewProjectSettings::default(),
            detect_default_agent: false,
            tags: None,
            description: None,
            check_launch: true,
            check_text_limits: true,
            create_directory: false,
        },
    )
    .await
    .unwrap();

    assert_eq!(added.len(), 1);
}

/// Paths whose look at the file system outlasts the deadline are compared by their text, and
/// while that look is stuck no second thread is started for the workspace.
#[tokio::test]
async fn a_stalled_look_at_the_file_system_falls_back_to_the_paths_text() {
    let (state, _dir) = crate::test_support::app_state("coordinator-stalled-identities");
    let (release, stuck) = std::sync::mpsc::channel::<()>();
    let paths = vec!["/work/project".to_string()];
    let identities = identities_within(
        &state,
        "workspace-1",
        paths.clone(),
        Duration::from_millis(50),
        move |_| {
            stuck.recv().ok();
            hostfs::identity::DirectoryIdentities::default()
        },
    )
    .await
    .unwrap();
    assert!(identities.contains(Path::new("/work/./project/")));
    assert!(!identities.contains(Path::new("/work/other")));
    assert!(state.stalled_directory_passes.is_stuck("workspace-1"));
    assert!(!state.stalled_directory_passes.is_stuck("workspace-2"));

    // A second call neither starts its build nor waits out a deadline.
    let identities = identities_within(
        &state,
        "workspace-1",
        paths,
        Duration::from_secs(60),
        |_| panic!("a second look was started while one is stuck"),
    )
    .await
    .unwrap();
    assert!(identities.contains(Path::new("/work/project")));

    // Once the stuck thread ends the workspace is looked at again.
    release.send(()).unwrap();
    let ended = tokio::time::timeout(crate::test_support::PATIENCE, async {
        while state.stalled_directory_passes.is_stuck("workspace-1") {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await;
    assert!(ended.is_ok(), "the stalled pass was never cleared");
}

#[tokio::test]
async fn adding_project_text_checks_trimmed_character_limits_before_storing_or_cloning() {
    let (state, dir) = crate::test_support::app_state("coordinator-add-project-text-limits");
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workspace_workdir_in(&dir)))
        .unwrap();
    let repo = dir.join("repo");
    let request = |name, description| AddProjectRequest {
        workspace_id: "workspace-1".to_string(),
        source: ProjectSource::Local,
        path: Some(repo.to_string_lossy().into_owned()),
        remote_url: None,
        name: Some(name),
        default_agent: None,
        settings: NewProjectSettings::default(),
        detect_default_agent: false,
        tags: None,
        description: Some(description),
        check_launch: true,
        check_text_limits: true,
        create_directory: true,
    };
    for (field, name, description, limit) in [
        ("name", "界".repeat(101), "ok".to_string(), "100"),
        ("description", "ok".to_string(), "😀".repeat(2_001), "2000"),
    ] {
        for source in [ProjectSource::Local, ProjectSource::Git] {
            let mut given = request(name.clone(), description.clone());
            given.source = source;
            given.remote_url = Some("invalid-remote-that-must-not-be-cloned".to_string());
            let err = add_project(&state, given).await.unwrap_err();
            let coded = err.downcast_ref::<CodedError>().expect("coded refusal");
            assert_eq!(coded.code, error_code::FIELD_TOO_LONG);
            assert_eq!(coded.params["field"], field);
            assert_eq!(coded.params["limit"], limit);
            assert!(state.store.list_projects().unwrap().is_empty());
            assert!(!repo.exists());
        }
    }
    let name = "界".repeat(100);
    let description = "😀".repeat(2_000);
    let added = add_project(
        &state,
        request(format!("  {name}  "), format!("\n{description}\n")),
    )
    .await
    .unwrap();
    assert_eq!(added[0].name, name);
    assert_eq!(added[0].description.as_deref(), Some(description.as_str()));
}

#[tokio::test]
async fn derived_names_and_ignored_parent_text_do_not_block_association() {
    let (state, dir) = crate::test_support::app_state("coordinator-derived-project-text");
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workspace_workdir_in(&dir)))
        .unwrap();
    let long_name = "a".repeat(101);
    let repo = dir.join(&long_name);
    std::fs::create_dir(&repo).unwrap();
    let request = AddProjectRequest {
        workspace_id: "workspace-1".to_string(),
        source: ProjectSource::Local,
        path: Some(repo.to_string_lossy().into_owned()),
        remote_url: None,
        name: None,
        default_agent: None,
        settings: NewProjectSettings::default(),
        detect_default_agent: false,
        tags: None,
        description: None,
        check_launch: true,
        check_text_limits: true,
        create_directory: false,
    };
    assert_eq!(
        add_project(&state, request).await.unwrap()[0].name,
        long_name
    );
    let parent = dir.join("parent");
    std::fs::create_dir_all(parent.join("one").join(".git")).unwrap();
    let request = || AddProjectRequest {
        workspace_id: "workspace-1".to_string(),
        source: ProjectSource::Parent,
        path: Some(parent.to_string_lossy().into_owned()),
        remote_url: None,
        name: Some(long_name.clone()),
        default_agent: None,
        settings: NewProjectSettings::default(),
        detect_default_agent: false,
        tags: None,
        description: Some("x".repeat(2_001)),
        check_launch: true,
        check_text_limits: true,
        create_directory: false,
    };
    let err = add_project(&state, request()).await.unwrap_err();
    assert_eq!(
        err.downcast_ref::<CodedError>().unwrap().code,
        error_code::FIELD_TOO_LONG
    );
    std::fs::create_dir_all(parent.join("two").join(".git")).unwrap();
    let added = add_project(&state, request()).await.unwrap();
    assert_eq!(added.len(), 2);
    assert!(added
        .iter()
        .all(|project| project.name != long_name && project.description.is_none()));
}

#[tokio::test]
async fn project_text_updates_preserve_legacy_values_and_reject_new_overlong_text() {
    let (state, dir) = crate::test_support::app_state("coordinator-update-project-text-limits");
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workspace_workdir_in(&dir)))
        .unwrap();
    let mut legacy = project_of("workspace-1", "project-1");
    legacy.name = format!("  {}  ", "n".repeat(101));
    legacy.description = Some(format!("\n{}\n", "d".repeat(2_001)));
    state.store.insert_project(&legacy).unwrap();
    let updated = update_project(
        &state,
        &legacy.id,
        ProjectChanges {
            pinned: Some(true),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(updated.name, legacy.name);
    assert_eq!(updated.description, legacy.description);
    let updated = update_project(
        &state,
        &legacy.id,
        ProjectChanges {
            name: Some(legacy.name.clone()),
            description: Some(legacy.description.clone()),
            pinned: Some(false),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert!(!updated.pinned);
    assert_eq!(updated.name, legacy.name);
    assert_eq!(updated.description, legacy.description);
    for (field, changes) in [
        (
            "name",
            ProjectChanges {
                name: Some("m".repeat(101)),
                pinned: Some(true),
                ..Default::default()
            },
        ),
        (
            "description",
            ProjectChanges {
                description: Some(Some("e".repeat(2_001))),
                pinned: Some(true),
                ..Default::default()
            },
        ),
    ] {
        let err = update_project(&state, &legacy.id, changes)
            .await
            .unwrap_err();
        let coded = err.downcast_ref::<CodedError>().expect("coded refusal");
        assert_eq!(coded.code, error_code::FIELD_TOO_LONG);
        assert_eq!(coded.params["field"], field);
        let stored = state.store.get_project(&legacy.id).unwrap().unwrap();
        assert_eq!(stored.name, legacy.name);
        assert_eq!(stored.description, legacy.description);
        assert!(!stored.pinned);
    }
    let name = "😀".repeat(100);
    let description = "界".repeat(2_000);
    let updated = update_project(
        &state,
        &legacy.id,
        ProjectChanges {
            name: Some(format!(" {name} ")),
            description: Some(Some(format!("\n{description}\n"))),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!(updated.name, name);
    assert_eq!(updated.description.as_deref(), Some(description.as_str()));
}

/// A project added with its own git workflow values stores them, the items it leaves out
/// following the application-wide value, and a parent directory gives the same values to
/// every project it adds.
#[tokio::test]
async fn add_project_stores_its_own_git_workflow_values_for_every_project_added() {
    use crate::protocol::{GitDelivery, GitDevelopment, GitWorkflowOverride};
    let (state, dir) = crate::test_support::app_state("coordinator-add-project-git-workflow");
    let workdir = workspace_workdir_in(&dir);
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    let own = GitWorkflowOverride {
        development: Some(GitDevelopment::InPlace),
        delivery: Some(GitDelivery::PullRequest),
        ..GitWorkflowOverride::default()
    };
    let add = |source: &str, path: &Path| {
        let path = serde_json::to_string(&path.to_string_lossy()).unwrap();
        let request = serde_json::from_str::<crate::protocol::Request>(&format!(
            r#"{{"type":"add_project","workspace_id":"workspace-1","source":"{source}","path":{path},
                    "git_workflow":{{"development":"in_place","delivery":"pull_request"}}}}"#
        ))
        .unwrap();
        handle(&state, None, request.body)
    };

    let single = dir.join("single");
    std::fs::create_dir(&single).unwrap();
    add("local", &single).await.unwrap();
    let added = state.store.list_projects().unwrap();
    assert_eq!(added.len(), 1);
    assert_eq!(added[0].git_workflow, own);

    let parent = dir.join("parent");
    for name in ["one", "two"] {
        std::fs::create_dir_all(parent.join(name).join(".git")).unwrap();
    }
    add("parent", &parent).await.unwrap();
    let added = state.store.list_projects().unwrap();
    assert_eq!(added.len(), 3);
    assert!(added.iter().all(|project| project.git_workflow == own));
}

/// `update_project` sets a project's own git workflow items on a value, leaves the override
/// alone when `git_workflow` is absent or empty (an unrelated change included), and goes back
/// to following the application-wide value on `null` for an item; the first change broadcasts
/// the project.
#[tokio::test]
async fn a_project_git_workflow_override_is_left_set_or_cleared_by_an_update() {
    use crate::protocol::{GitDelivery, GitDevelopment, GitWorkflowOverride};
    let (state, dir) = crate::test_support::app_state("coordinator-update-project-git-workflow");
    let workdir = workspace_workdir_in(&dir);
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    state
        .store
        .insert_project(&project_of("workspace-1", "project-1"))
        .unwrap();
    let stored = || {
        state
            .store
            .get_project("project-1")
            .unwrap()
            .unwrap()
            .git_workflow
    };
    let update = |json: &str| {
        serde_json::from_str::<crate::protocol::Request>(&format!(
            r#"{{"type":"update_project","project":"project-1",{json}}}"#
        ))
        .unwrap()
        .body
    };
    let mut events = state.subscribe();

    handle(
        &state,
        None,
        update(r#""git_workflow":{"development":"in_place","delivery":"pull_request"}"#),
    )
    .await
    .unwrap();
    let expected = GitWorkflowOverride {
        development: Some(GitDevelopment::InPlace),
        squash_before_delivery: None,
        rebase_before_delivery: None,
        delivery: Some(GitDelivery::PullRequest),
        revert_gate: None,
    };
    assert_eq!(stored(), expected);
    assert!(matches!(
        events.try_recv(),
        Ok(Event::ProjectUpserted { project }) if project.git_workflow == expected
    ));

    handle(&state, None, update(r#""pinned":true"#))
        .await
        .unwrap();
    assert!(
        state
            .store
            .get_project("project-1")
            .unwrap()
            .unwrap()
            .pinned
    );
    assert_eq!(
        stored(),
        expected,
        "an unrelated change leaves the override"
    );
    handle(&state, None, update(r#""git_workflow":{}"#))
        .await
        .unwrap();
    assert_eq!(stored(), expected);

    handle(
        &state,
        None,
        update(r#""git_workflow":{"delivery":null,"revert_gate":true}"#),
    )
    .await
    .unwrap();
    assert_eq!(
        stored(),
        GitWorkflowOverride {
            development: Some(GitDevelopment::InPlace),
            revert_gate: Some(true),
            ..GitWorkflowOverride::default()
        }
    );

    assert!(serde_json::from_str::<crate::protocol::Request>(
        r#"{"type":"update_project","project":"p","git_workflow":{"delivery":"squash"}}"#
    )
    .is_err());
}

/// A project's description is left alone by an update that omits it, stored trimmed when
/// given, and cleared by `null` or a blank string.
#[tokio::test]
async fn a_project_description_is_left_set_or_cleared_by_an_update() {
    let (state, dir) = crate::test_support::app_state("coordinator-update-project-description");
    let workdir = workspace_workdir_in(&dir);
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    state
        .store
        .insert_project(&project_of("workspace-1", "project-1"))
        .unwrap();
    let stored = || {
        state
            .store
            .get_project("project-1")
            .unwrap()
            .unwrap()
            .description
    };
    let update = |description: Option<Option<&str>>| {
        update_project_request("project-1", move |request| {
            let RequestBody::UpdateProject {
                description: slot, ..
            } = request
            else {
                unreachable!()
            };
            *slot = description.map(|text| text.map(str::to_string));
        })
    };

    handle(&state, None, update(Some(Some("  Billing.  "))))
        .await
        .unwrap();
    assert_eq!(stored().as_deref(), Some("Billing."));

    handle(&state, None, update(None)).await.unwrap();
    assert_eq!(stored().as_deref(), Some("Billing."));

    handle(&state, None, update(Some(None))).await.unwrap();
    assert_eq!(stored(), None);

    handle(&state, None, update(Some(Some("Billing."))))
        .await
        .unwrap();
    handle(&state, None, update(Some(Some(" \n "))))
        .await
        .unwrap();
    assert_eq!(stored(), None);
}

/// An `update_project` request that changes nothing, then `edit` applied to it.
fn update_project_request(project: &str, edit: impl FnOnce(&mut RequestBody)) -> RequestBody {
    let mut request = RequestBody::UpdateProject {
        project: project.to_string(),
        name: None,
        default_agent: None,
        accounts: Default::default(),
        launch: Default::default(),
        pinned: None,
        tags: None,
        description: None,
        git_workflow: None,
        base_versions: None,
    };
    edit(&mut request);
    request
}

/// A project's model and effort are left alone when absent, set (trimmed) by a value, and
/// cleared by `null` or a blank string; each agent's is independent.
#[tokio::test]
async fn a_project_launch_setting_is_left_set_or_cleared_by_an_update() {
    let (state, dir) = crate::test_support::app_state("coordinator-update-project-launch");
    let workdir = workspace_workdir_in(&dir);
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    let mut seeded = project_of("workspace-1", "project-1");
    seeded.launch[AgentId::CLAUDE].model = Some("opus".to_string());
    seeded.launch[AgentId::GROK].effort = Some("high".to_string());
    seeded.launch[AgentId::CODEX].model = Some("gpt-5".to_string());
    state.store.insert_project(&seeded).unwrap();
    let stored = || state.store.get_project("project-1").unwrap().unwrap();

    handle(&state, None, update_project_request("project-1", |_| {}))
        .await
        .unwrap();
    assert_eq!(
        stored().launch[AgentId::CLAUDE].model.as_deref(),
        Some("opus")
    );

    handle(
        &state,
        None,
        update_project_request("project-1", |request| {
            let RequestBody::UpdateProject { launch, .. } = request else {
                unreachable!()
            };
            launch[AgentId::CLAUDE].model = Some(Some(" sonnet ".to_string()));
            launch[AgentId::CLAUDE].effort = Some(Some("low".to_string()));
            launch[AgentId::GROK].effort = Some(None);
            launch[AgentId::CODEX].model = Some(Some("  ".to_string()));
        }),
    )
    .await
    .unwrap();
    let updated = stored();
    assert_eq!(
        updated.launch[AgentId::CLAUDE].model.as_deref(),
        Some("sonnet")
    );
    assert_eq!(
        updated.launch[AgentId::CLAUDE].effort.as_deref(),
        Some("low")
    );
    assert_eq!(updated.launch[AgentId::GROK].effort, None);
    assert_eq!(updated.launch[AgentId::CODEX].model, None);
}

/// A project's account reference is checked against the agent it is set for, set or cleared by
/// an update, and left alone when absent; a refusal changes nothing.
#[tokio::test]
async fn a_project_account_reference_is_checked_set_and_cleared_by_an_update() {
    let (state, dir) = crate::test_support::app_state("coordinator-update-project-account");
    let workdir = workspace_workdir_in(&dir);
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    state
        .store
        .insert_project(&project_of("workspace-1", "project-1"))
        .unwrap();
    for (id, agent) in [
        ("claude-acct", AgentId::CLAUDE),
        ("codex-acct", AgentId::CODEX),
    ] {
        state
            .store
            .insert_account(&Account {
                id: id.to_string(),
                agent,
                name: id.to_string(),
                config_dir: format!("/home/u/.{id}"),
                share_default_config: false,
                share_default_config_incomplete: false,
                disabled: false,
                versions: Default::default(),
            })
            .unwrap();
    }
    let stored = || state.store.get_project("project-1").unwrap().unwrap();

    handle(
        &state,
        None,
        update_project_request("project-1", |request| {
            let RequestBody::UpdateProject { accounts, .. } = request else {
                unreachable!()
            };
            accounts[AgentId::CLAUDE] = Change::Set(pins("claude-acct"));
        }),
    )
    .await
    .unwrap();
    assert_eq!(stored().accounts[AgentId::CLAUDE], pins("claude-acct"));

    // An account of another agent is refused, and the rest of the same request with it.
    let err = handle(
        &state,
        None,
        update_project_request("project-1", |request| {
            let RequestBody::UpdateProject { name, accounts, .. } = request else {
                unreachable!()
            };
            *name = Some("Renamed".to_string());
            accounts[AgentId::GROK] = Change::Set(pins("codex-acct"));
        }),
    )
    .await
    .expect_err("refused");
    let coded = err.downcast_ref::<CodedError>().expect("a coded error");
    assert_eq!(coded.code, error_code::UNKNOWN_ACCOUNT);
    assert_eq!(stored().name, "project-1");
    assert_eq!(stored().accounts[AgentId::GROK], ProjectAccount::Inherit);

    handle(&state, None, update_project_request("project-1", |_| {}))
        .await
        .unwrap();
    assert_eq!(stored().accounts[AgentId::CLAUDE], pins("claude-acct"));

    // The agent's default account is stored as such, and needs no account to exist.
    handle(
        &state,
        None,
        update_project_request("project-1", |request| {
            let RequestBody::UpdateProject { accounts, .. } = request else {
                unreachable!()
            };
            accounts[AgentId::CLAUDE] = Change::Set(ProjectAccount::Default);
        }),
    )
    .await
    .unwrap();
    assert_eq!(stored().accounts[AgentId::CLAUDE], ProjectAccount::Default);
    // Left alone by a request that does not mention it, then named again from the default.
    handle(&state, None, update_project_request("project-1", |_| {}))
        .await
        .unwrap();
    assert_eq!(stored().accounts[AgentId::CLAUDE], ProjectAccount::Default);
    handle(
        &state,
        None,
        update_project_request("project-1", |request| {
            let RequestBody::UpdateProject { accounts, .. } = request else {
                unreachable!()
            };
            accounts[AgentId::CLAUDE] = Change::Set(pins("claude-acct"));
        }),
    )
    .await
    .unwrap();
    assert_eq!(stored().accounts[AgentId::CLAUDE], pins("claude-acct"));

    handle(
        &state,
        None,
        update_project_request("project-1", |request| {
            let RequestBody::UpdateProject { accounts, .. } = request else {
                unreachable!()
            };
            accounts[AgentId::CLAUDE] = Change::Clear;
        }),
    )
    .await
    .unwrap();
    assert_eq!(stored().accounts[AgentId::CLAUDE], ProjectAccount::Inherit);

    // An explicit inherit is the same as null, from the default as from an account.
    for before in [ProjectAccount::Default, pins("claude-acct")] {
        let mut project = stored();
        project.accounts[AgentId::CLAUDE] = before;
        state.store.update_project(&project).unwrap();
        handle(
            &state,
            None,
            update_project_request("project-1", |request| {
                let RequestBody::UpdateProject { accounts, .. } = request else {
                    unreachable!()
                };
                accounts[AgentId::CLAUDE] = Change::Set(ProjectAccount::Inherit);
            }),
        )
        .await
        .unwrap();
        assert_eq!(stored().accounts[AgentId::CLAUDE], ProjectAccount::Inherit);
    }
}

/// A project is added with the settings it was given, a model or effort trimmed and a blank
/// one read as unset, and an account of another agent is refused before anything is stored.
#[tokio::test]
async fn adding_a_project_stores_its_settings_and_refuses_a_mismatched_account() {
    let (state, dir) = crate::test_support::app_state("coordinator-add-project-settings");
    let workdir = workspace_workdir_in(&dir);
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    state
        .store
        .insert_account(&Account {
            id: "codex-acct".to_string(),
            agent: AgentId::CODEX,
            name: "Codex".to_string(),
            config_dir: "/home/u/.codex-alt".to_string(),
            share_default_config: false,
            share_default_config_incomplete: false,
            disabled: false,
            versions: Default::default(),
        })
        .unwrap();
    let repo = dir.join("repo");
    let request = |settings: NewProjectSettings| AddProjectRequest {
        workspace_id: "workspace-1".to_string(),
        source: ProjectSource::Local,
        path: Some(repo.to_string_lossy().into_owned()),
        remote_url: None,
        name: None,
        default_agent: None,
        settings,
        detect_default_agent: false,
        tags: None,
        description: None,
        check_launch: true,
        check_text_limits: true,
        create_directory: true,
    };
    // What Grok Build offers, so the effort below is checked against this and not against
    // whatever is installed on the machine running the test.
    crate::test_support::offer_models(&state, AgentId::GROK, &[("grok-4", &["low", "high"])]);

    let err = add_project(
        &state,
        request(NewProjectSettings {
            accounts: PerAgent::default().with(AgentId::CLAUDE, pins("codex-acct")),
            ..NewProjectSettings::default()
        }),
    )
    .await
    .expect_err("refused");
    let coded = err.downcast_ref::<CodedError>().expect("a coded error");
    assert_eq!(coded.code, error_code::UNKNOWN_ACCOUNT);
    assert!(state.store.list_projects().unwrap().is_empty());
    assert!(!repo.exists());

    let added = add_project(
        &state,
        request(NewProjectSettings {
            accounts: PerAgent::default()
                .with(AgentId::CODEX, pins("codex-acct"))
                .with(AgentId::GROK, ProjectAccount::Default),
            launch: PerAgent::default()
                .with(
                    AgentId::CLAUDE,
                    Launch {
                        compatibility: Default::default(),
                        model: Some(" opus ".to_string()),
                        effort: Some("  ".to_string()),
                    },
                )
                .with(
                    AgentId::GROK,
                    Launch {
                        compatibility: Default::default(),
                        model: None,
                        effort: Some("high".to_string()),
                    },
                ),
            ..NewProjectSettings::default()
        }),
    )
    .await
    .expect("added")
    .remove(0);
    let stored = state.store.get_project(&added.id).unwrap().unwrap();
    assert_eq!(stored.accounts[AgentId::CODEX], pins("codex-acct"));
    assert_eq!(stored.accounts[AgentId::GROK], ProjectAccount::Default);
    assert_eq!(stored.accounts[AgentId::CLAUDE], ProjectAccount::Inherit);
    assert_eq!(
        stored.launch[AgentId::CLAUDE].model.as_deref(),
        Some("opus")
    );
    assert_eq!(stored.launch[AgentId::CLAUDE].effort, None);
    assert_eq!(stored.launch[AgentId::GROK].effort.as_deref(), Some("high"));
}

/// Removing a project that holds a running bound coordinator and its running sessions stops them
/// all, the bound coordinator's own first, and leaves the hub session it is bound to running.
#[tokio::test]
async fn removing_a_project_with_a_bound_coordinator_leaves_its_hub_session_alone() {
    use SessionStatus::{Idle, Working};
    let (state, _dir) =
        workspace_with_project_and_accounts("coordinator-delete-project-coordinator");
    for session in [
        hub_session("hub", Idle),
        bound_coordinator("coordinator", Idle, "hub"),
        bound_session("worker", Working, "coordinator"),
    ] {
        state.store.insert_session(&session).unwrap();
    }
    let live: Vec<_> = ["hub", "coordinator", "worker"]
        .into_iter()
        .map(|id| {
            let stand_in = idle_stand_in(id);
            state.register_live(stand_in.clone());
            stand_in
        })
        .collect();

    handle(
        &state,
        None,
        RequestBody::DeleteProject {
            delete_memory: false,
            project: "project-1".to_string(),
            stop_sessions: true,
            trash_directory: false,
            force_remove: Vec::new(),
            inspection: None,
        },
    )
    .await
    .unwrap();

    assert_eq!(session_ids(&state), ["hub"]);
    assert_eq!(status_of(&state, "hub"), Some(Idle));
    assert!(!live[0].poll_exit(), "the hub session keeps running");
}

/// A project at a path its workspace already has is refused by the store as
/// `all_projects_already_added` rather than as an internal error, and `insert_unless_associated`
/// turns that into a skip, while another workspace's project at the path does not count.
#[tokio::test]
async fn a_project_at_an_associated_path_is_refused_by_the_store_and_skipped() {
    let (state, dir) = crate::test_support::app_state("coordinator-insert-unless-associated");
    let workdir = workspace_workdir_in(&dir);
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    let mut other = workspace(AgentId::CLAUDE, &workdir);
    other.id = "workspace-2".to_string();
    other.name = "Other".to_string();
    state.store.insert_workspace(&other).unwrap();
    let first = project_of("workspace-1", "first");
    assert!(insert_unless_associated(&state, &first).unwrap());

    let mut again = project_of("workspace-1", "again");
    again.path = first.path.clone();
    let refused = anyhow::Error::from(state.store.insert_project(&again).unwrap_err());
    assert_eq!(
        refused.downcast_ref::<CodedError>().map(|coded| coded.code),
        Some(error_code::ALL_PROJECTS_ALREADY_ADDED)
    );
    assert!(!insert_unless_associated(&state, &again).unwrap());
    assert_eq!(state.store.project_paths("workspace-1").unwrap().len(), 1);

    let mut elsewhere = project_of("workspace-2", "elsewhere");
    elsewhere.path = first.path.clone();
    assert!(insert_unless_associated(&state, &elsewhere).unwrap());
}

/// A second association for a workspace waits for the first one's claim to drop, while another
/// workspace's goes ahead.
#[tokio::test(start_paused = true)]
async fn associating_projects_with_one_workspace_is_serialised() {
    let (state, _dir) = crate::test_support::app_state("coordinator-project-association-claim");
    let first = state.claim_project_association("workspace-1").await;

    let waiting = {
        let state = state.clone();
        tokio::spawn(async move { drop(state.claim_project_association("workspace-1").await) })
    };
    drop(state.claim_project_association("workspace-2").await);
    crate::test_support::tasks_idle().await;
    assert!(
        !waiting.is_finished(),
        "the second claim for the workspace waits"
    );

    drop(first);
    tokio::time::timeout(crate::test_support::PATIENCE, waiting)
        .await
        .expect("the claim is granted once released")
        .unwrap();
}

async fn add_local(state: Arc<AppState>, path: PathBuf) -> Result<Vec<Project>> {
    add_project(
        &state,
        AddProjectRequest {
            workspace_id: "workspace-1".to_string(),
            source: ProjectSource::Local,
            path: Some(path.to_string_lossy().into_owned()),
            remote_url: None,
            name: None,
            default_agent: None,
            settings: NewProjectSettings::default(),
            detect_default_agent: false,
            tags: None,
            description: None,
            check_launch: true,
            check_text_limits: true,
            create_directory: true,
        },
    )
    .await
}

/// An association does not store anything while another holds the workspace's claim, and goes
/// ahead once it is released.
#[tokio::test(start_paused = true)]
async fn add_project_waits_for_the_workspaces_claim_before_storing() {
    let (state, dir) = crate::test_support::app_state("coordinator-add-project-claim-wait");
    let workdir = workspace_workdir_in(&dir);
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    let target = dir.join("target");
    std::fs::create_dir(&target).unwrap();

    let claim = state.claim_project_association("workspace-1").await;
    let adding = tokio::spawn(add_local(state.clone(), target));
    // The blocking reads before the claim hold the paused clock, so this returns once the
    // association waits on the claim.
    crate::test_support::tasks_idle().await;
    assert!(!adding.is_finished(), "the association waits for the claim");
    assert!(state.store.project_paths("workspace-1").unwrap().is_empty());

    drop(claim);
    let added = tokio::time::timeout(crate::test_support::PATIENCE, adding)
        .await
        .expect("the association goes ahead once the claim is released")
        .unwrap()
        .unwrap();
    assert_eq!(added.len(), 1);
}

/// Two overlapping associations of one directory store one project: the second is refused as
/// already added.
#[tokio::test]
async fn two_concurrent_add_projects_for_one_directory_store_one_project() {
    let (state, dir) = crate::test_support::app_state("coordinator-add-project-concurrent");
    let workdir = workspace_workdir_in(&dir);
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    let target = dir.join("target");

    let (first, second) = tokio::join!(
        add_local(state.clone(), target.clone()),
        add_local(state.clone(), target)
    );

    let results = [first, second];
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    let refused = results
        .into_iter()
        .find_map(Result::err)
        .expect("one is refused");
    assert_eq!(
        refused.downcast_ref::<CodedError>().map(|coded| coded.code),
        Some(error_code::ALL_PROJECTS_ALREADY_ADDED)
    );
    assert_eq!(state.store.project_paths("workspace-1").unwrap().len(), 1);
}

#[tokio::test]
async fn adding_a_missing_local_directory_creates_an_empty_repository_only_on_submission() {
    let (state, dir) = crate::test_support::app_state("coordinator-create-local-project");
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workspace_workdir_in(&dir)))
        .unwrap();
    let target = dir.join("nested/project");
    let detected = handle(
        &state,
        None,
        RequestBody::DetectDirectoryAgent {
            path: target.to_string_lossy().into_owned(),
        },
    )
    .await
    .unwrap();
    assert!(matches!(
        detected,
        Some(Event::AgentDetected {
            agent: None,
            directory_exists: Some(false),
            ..
        })
    ));
    assert!(!dir.join("nested").exists());

    let added = add_local(state.clone(), target.clone()).await.unwrap();
    assert_eq!(added.len(), 1);
    assert_eq!(added[0].name, "project");
    assert_eq!(added[0].default_agent, None);
    assert!(target.join(".git").is_dir());
    assert_eq!(std::fs::read_dir(&target).unwrap().count(), 1);
    let git = crate::project_git::test_git();
    assert!(git
        .read(&target, ["rev-parse", "--verify", "HEAD"])
        .is_err());
    assert!(git.read(&target, ["ls-files"]).unwrap().is_empty());

    let detected = handle(
        &state,
        None,
        RequestBody::DetectDirectoryAgent {
            path: target.to_string_lossy().into_owned(),
        },
    )
    .await
    .unwrap();
    assert!(matches!(
        detected,
        Some(Event::AgentDetected {
            directory_exists: Some(true),
            ..
        })
    ));

    let existing = dir.join("existing");
    std::fs::create_dir(&existing).unwrap();
    std::fs::write(existing.join("keep"), "unchanged").unwrap();
    add_local(state.clone(), existing.clone()).await.unwrap();
    assert!(!existing.join(".git").exists());
    assert_eq!(
        std::fs::read_to_string(existing.join("keep")).unwrap(),
        "unchanged"
    );

    // No `git` in the cached snapshot, nor in a fresh one.
    let original_tools = state.host_tools.get();
    let mut tools = original_tools;
    tools.git = crate::test_support::git_not_found;
    tools.fresh_git = crate::test_support::git_not_found;
    state.host_tools.replace(tools);
    let failed = dir.join("unmade/failed");
    let err = add_local(state.clone(), failed.clone()).await.unwrap_err();
    let (code, params, _) = crate::protocol::error_parts(&err);
    assert_eq!(code, crate::protocol::error_code::BINARY_NOT_FOUND);
    assert_eq!(params.get("binary").map(String::as_str), Some("git"));
    assert!(!dir.join("unmade").exists());
    assert_eq!(state.store.list_projects().unwrap().len(), 2);

    tools.git = || {
        Ok(crate::git::run::UserGit::new(
            "/usr/bin/false",
            crate::test_support::isolated_git_env(),
        ))
    };
    state.host_tools.replace(tools);
    let err = add_local(state.clone(), failed.clone()).await.unwrap_err();
    assert!(format!("{err:#}").contains("initializing"));
    assert!(!failed.exists());
    assert_eq!(std::fs::read_dir(dir.join("unmade")).unwrap().count(), 0);
    assert_eq!(state.store.list_projects().unwrap().len(), 2);

    // `git` installed since the cached snapshot was taken: the fresh one finds it.
    state.host_tools.replace(crate::host_tools::Tools {
        git: crate::test_support::git_not_found,
        ..original_tools
    });
    add_local(state.clone(), failed.clone()).await.unwrap();
    assert!(failed.join(".git").is_dir());
    assert_eq!(state.store.list_projects().unwrap().len(), 3);
}

/// A probe the user's typing asks for takes the `git` of the cached snapshot and never a fresh one,
/// so a `git` installed since stays unfound until the cache refreshes; the probe a person asks for
/// by pressing Try again looks once more in a fresh snapshot and finds it.
#[tokio::test]
async fn a_probe_a_person_asked_for_finds_a_git_installed_since_the_cached_snapshot() {
    let (state, _dir) = crate::test_support::app_state("coordinator-probe-git-remote");
    let remote = crate::test_support::repo_with("coordinator-probe-remote", &[(b"CLAUDE.md", b"")]);
    let remote_url = crate::test_support::file_url(&remote);
    let probe = |asked_by_person| {
        handle(
            &state,
            None,
            RequestBody::ProbeGitRemote {
                remote_url: remote_url.clone(),
                asked_by_person,
            },
        )
    };
    let tools = state.host_tools.get();

    state.host_tools.replace(crate::host_tools::Tools {
        git: crate::test_support::git_not_found,
        fresh_git: || unreachable!("a probe asked as the user types takes no fresh snapshot"),
        ..tools
    });
    let err = probe(false).await.unwrap_err();
    let (code, params, _) = crate::protocol::error_parts(&err);
    assert_eq!(code, error_code::BINARY_NOT_FOUND);
    assert_eq!(params.get("binary").map(String::as_str), Some("git"));

    state.host_tools.replace(crate::host_tools::Tools {
        git: crate::test_support::git_not_found,
        fresh_git: crate::test_support::system_git,
        ..tools
    });
    assert!(matches!(
        probe(true).await.unwrap(),
        Some(Event::AgentDetected {
            directory_exists: None,
            ..
        })
    ));
}

#[tokio::test]
async fn invalid_launch_or_missing_import_directory_creates_nothing() {
    let (state, dir) = crate::test_support::app_state("coordinator-create-local-validation");
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workspace_workdir_in(&dir)))
        .unwrap();
    let target = dir.join("nested/project");
    crate::test_support::offer_models(&state, AgentId::CLAUDE, &[("sonnet", &["low"])]);
    for create_directory in [true, false] {
        let err = add_project(
            &state,
            AddProjectRequest {
                workspace_id: "workspace-1".to_string(),
                source: ProjectSource::Local,
                path: Some(target.to_string_lossy().into_owned()),
                remote_url: None,
                name: None,
                default_agent: None,
                settings: NewProjectSettings {
                    launch: PerAgent::default().with(
                        AgentId::CLAUDE,
                        Launch {
                            compatibility: Default::default(),
                            model: Some("sonnet".to_string()),
                            effort: Some("invalid".to_string()),
                        },
                    ),
                    ..Default::default()
                },
                detect_default_agent: false,
                tags: None,
                description: None,
                check_launch: true,
                check_text_limits: true,
                create_directory,
            },
        )
        .await
        .unwrap_err();
        assert_eq!(
            err.downcast_ref::<CodedError>().unwrap().code,
            if create_directory {
                error_code::INVALID_LAUNCH_SETTING
            } else {
                error_code::PATH_NOT_FOUND
            }
        );
        assert!(!dir.join("nested").exists());
        assert!(state.store.list_projects().unwrap().is_empty());
    }
}

#[tokio::test]
async fn project_detection_and_creation_reject_a_file_ancestor() {
    let (state, dir) = crate::test_support::app_state("coordinator-create-file-ancestor");
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workspace_workdir_in(&dir)))
        .unwrap();
    std::fs::write(dir.join("file"), "keep").unwrap();
    let target = dir.join("file/project");
    let probe = handle(
        &state,
        None,
        RequestBody::DetectDirectoryAgent {
            path: target.to_string_lossy().into_owned(),
        },
    )
    .await
    .unwrap_err();
    let add = add_local(state.clone(), target).await.unwrap_err();
    for err in [probe, add] {
        assert_eq!(
            err.downcast_ref::<CodedError>().unwrap().code,
            error_code::PATH_NOT_A_DIRECTORY
        );
    }
    assert_eq!(std::fs::read_to_string(dir.join("file")).unwrap(), "keep");
    assert!(state.store.list_projects().unwrap().is_empty());
}

/// Once a planned stop has raised its handover barrier, neither a project nor a workspace is
/// removed: the request is refused before anything is changed, the folder and the records alike.
#[tokio::test]
async fn no_project_or_workspace_is_removed_once_the_handover_barrier_is_raised() {
    let (state, _dir) = workspace_with_project_and_accounts("coordinator-delete-project-barrier");
    state.settle_for_planned_stop().await;
    let requests = [
        RequestBody::DeleteProject {
            delete_memory: false,
            project: "project-1".to_string(),
            stop_sessions: true,
            trash_directory: true,
            force_remove: Vec::new(),
            inspection: None,
        },
        RequestBody::DeleteWorkspace {
            workspace: "workspace-1".to_string(),
        },
    ];
    for request in requests {
        let err = handle(&state, None, request).await.unwrap_err();
        assert_eq!(
            crate::test_support::code_of(&err),
            error_code::DAEMON_SHUTTING_DOWN
        );
    }
    assert!(state.store.require_project("project-1").is_ok());
    assert!(state.store.require_workspace("workspace-1").is_ok());
}

#[tokio::test]
async fn a_recheck_of_an_unknown_project_is_refused() {
    let (state, _dir) = crate::test_support::app_state("coordinator-recheck-unknown");
    let err = handle(
        &state,
        None,
        RequestBody::RefreshProjectGitStatus {
            project: "nowhere".to_string(),
        },
    )
    .await
    .unwrap_err();
    assert_eq!(
        err.downcast_ref::<CodedError>().unwrap().code,
        error_code::UNKNOWN_PROJECT
    );
}

/// A re-check is answered once its check has ended, with the status it ended with.
#[tokio::test]
async fn a_recheck_is_answered_with_the_status_its_check_ended_with() {
    let (state, dir) = crate::test_support::app_state("coordinator-recheck-answer");
    let repo = crate::test_support::repo_with("coordinator-recheck-answer-repo", &[(b"f", b"1")]);
    state
        .store
        .insert_workspace(&crate::test_support::workspace(&dir))
        .unwrap();
    crate::test_support::insert_project(&state, &repo);
    let reply = handle(
        &state,
        Some("r1".to_string()),
        RequestBody::RefreshProjectGitStatus {
            project: "p1".to_string(),
        },
    )
    .await
    .unwrap();
    let Some(Event::ProjectGitRechecked {
        id,
        status: Some(status),
    }) = reply
    else {
        panic!("expected project_git_rechecked with a status, got {reply:?}");
    };
    assert_eq!(id.as_deref(), Some("r1"));
    assert!(status.repository && status.branch.is_some());
    let held = state.git_status("p1").expect("broadcast");
    assert_eq!(
        serde_json::to_value(held).unwrap(),
        serde_json::to_value(status).unwrap(),
        "as broadcast"
    );
}

#[tokio::test]
async fn a_pull_of_an_unknown_project_is_refused() {
    let (state, _dir) = crate::test_support::app_state("coordinator-pull-unknown");
    for merge in [false, true] {
        let err = handle(
            &state,
            None,
            RequestBody::PullProjectBranch {
                project: "nowhere".to_string(),
                merge,
            },
        )
        .await
        .unwrap_err();
        assert_eq!(
            err.downcast_ref::<CodedError>().unwrap().code,
            error_code::UNKNOWN_PROJECT
        );
    }
}

/// A pull is answered once it has ended, with its outcome under the request's id, and a pull that
/// cannot be done is the request's error, with the code the client words it by.
#[tokio::test]
async fn a_pull_is_answered_with_its_outcome_or_refused_with_its_code() {
    let (state, dir) = crate::test_support::app_state("coordinator-pull-answer");
    let repo = crate::test_support::repo_with("coordinator-pull-answer-repo", &[(b"f", b"1")]);
    crate::test_support::checked_project(&state, &dir, &repo);
    let pull = |merge| RequestBody::PullProjectBranch {
        project: "p1".to_string(),
        merge,
    };
    for merge in [false, true] {
        let err = handle(&state, Some("r1".to_string()), pull(merge))
            .await
            .unwrap_err();
        assert_eq!(
            err.downcast_ref::<CodedError>().unwrap().code,
            error_code::NO_UPSTREAM_TO_PULL,
            "merge: {merge}"
        );
    }
    let remote = dir.join("remote.git");
    let git = crate::test_support::git;
    git(&dir, &["init", "-q", "--bare", remote.to_str().unwrap()]);
    git(
        &repo,
        &["remote", "add", "origin", remote.to_str().unwrap()],
    );
    git(&repo, &["push", "-q", "-u", "origin", "HEAD"]);
    for merge in [false, true] {
        let reply = handle(&state, Some("r1".to_string()), pull(merge))
            .await
            .unwrap();
        let Some(Event::ProjectBranchPulled { id, outcome }) = reply else {
            panic!("expected project_branch_pulled, got {reply:?}");
        };
        assert_eq!(id.as_deref(), Some("r1"));
        assert_eq!(outcome, crate::protocol::PullOutcome::UpToDate);
    }
}

#[tokio::test]
async fn skipping_import_model_checks_still_checks_compatibility_switches() {
    let (state, dir) = crate::test_support::app_state("import-project-launch-check");
    let workspace = workspace(AgentId::CODEX, &dir);
    crate::test_support::offer_models(&state, AgentId::CODEX, &[("offered", &["low"])]);
    let mut settings = NewProjectSettings::default();
    settings.launch[AgentId::CODEX].model = Some("not-offered".into());
    for (switch, accepted) in [("claude_compatibility", true), ("approval_reviewer", false)] {
        settings.launch[AgentId::CODEX].compatibility = [(switch.into(), true)].into();
        let result =
            check_new_project_launch(&state, &workspace, &settings, &PerAgent::default(), false)
                .await;
        if accepted {
            result.unwrap();
        } else {
            assert_eq!(
                crate::test_support::code_of(&result.unwrap_err()),
                error_code::UNREADABLE_REQUEST
            );
        }
    }
}

/// Removing a project keeps its place's memory unless asked, which leaves it listed as left
/// behind; asked to delete it while another project, of another workspace, is at the same place, the
/// removal is refused with nothing changed; once that project is gone too, its removal deletes the
/// memory and tells every client.
#[tokio::test]
async fn removing_a_project_deletes_its_places_memory_only_when_asked_and_unshared() {
    use crate::coordinator::memory::{place_of, save_memory};
    use crate::protocol::{MemoryDraft, MemoryTarget, MemoryWriter};

    let (state, dir) = crate::test_support::app_state("coordinator-delete-project-memory");
    let workdir = workspace_workdir_in(&dir);
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    let mut second_workspace = workspace(AgentId::CLAUDE, &workdir);
    second_workspace.id = "workspace-2".to_string();
    state.store.insert_workspace(&second_workspace).unwrap();
    let first = project_of("workspace-1", "repo");
    let mut second = project_of("workspace-2", "repo");
    second.id = "project-2".to_string();
    second.path = first.path.clone();
    state.store.insert_project(&first).unwrap();
    state.store.insert_project(&second).unwrap();
    let place = place_of(&first);
    let id = save_memory(
        &state.store,
        &place,
        &MemoryTarget::Create,
        MemoryDraft {
            summary: "Docker needs a prompt here".to_string(),
            content: "x".to_string(),
            local: None,
        },
        &MemoryWriter::User,
    )
    .unwrap()
    .unwrap()
    .id;
    let delete = |project: &str, delete_memory: bool| RequestBody::DeleteProject {
        delete_memory,
        project: project.to_string(),
        stop_sessions: false,
        trash_directory: false,
        force_remove: Vec::new(),
        inspection: None,
    };

    let refused = handle(&state, None, delete(&first.id, true))
        .await
        .expect_err("shared");
    let coded = refused.downcast_ref::<CodedError>().expect("a coded error");
    assert_eq!(coded.code, error_code::MEMORY_PLACE_IN_USE);
    assert_eq!(coded.params.get("project"), Some(&second.id));
    assert!(state.store.get_project(&first.id).unwrap().is_some());

    let mut events = state.subscribe();
    handle(&state, None, delete(&first.id, false))
        .await
        .unwrap();
    assert!(state.store.get_memory(&place, &id).unwrap().is_some());
    let heard: Vec<Event> = std::iter::from_fn(|| events.try_recv().ok()).collect();
    assert!(heard.iter().any(
        |event| matches!(event, Event::OrphanedMemoryList { id: None, places } if places.is_empty())
    ));

    handle(&state, None, delete(&second.id, true))
        .await
        .unwrap();
    assert!(state.store.get_memory(&place, &id).unwrap().is_none());
    let heard: Vec<Event> = std::iter::from_fn(|| events.try_recv().ok()).collect();
    assert!(heard.iter().any(|event| matches!(
        event,
        Event::MemoriesDeleted { scope, memories } if scope == &place && memories == std::slice::from_ref(&id)
    )));
    assert!(state.store.orphaned_memories().unwrap().is_empty());
}

/// A project removed without its memory leaves the memory listed as left behind, which every
/// client is told.
#[tokio::test]
async fn a_project_removed_without_its_memory_leaves_it_behind() {
    use crate::coordinator::memory::{place_of, save_memory};
    use crate::protocol::{MemoryDraft, MemoryTarget, MemoryWriter};

    let (state, dir) = crate::test_support::app_state("coordinator-delete-project-orphan");
    let workdir = workspace_workdir_in(&dir);
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    let project = project_of("workspace-1", "repo");
    state.store.insert_project(&project).unwrap();
    save_memory(
        &state.store,
        &place_of(&project),
        &MemoryTarget::Create,
        MemoryDraft {
            summary: "s".to_string(),
            content: "x".to_string(),
            local: None,
        },
        &MemoryWriter::User,
    )
    .unwrap()
    .unwrap();
    let mut events = state.subscribe();
    handle(
        &state,
        None,
        RequestBody::DeleteProject {
            delete_memory: false,
            project: project.id.clone(),
            stop_sessions: false,
            trash_directory: false,
            force_remove: Vec::new(),
            inspection: None,
        },
    )
    .await
    .unwrap();
    let heard: Vec<Event> = std::iter::from_fn(|| events.try_recv().ok()).collect();
    assert!(heard.iter().any(|event| matches!(
        event,
        Event::OrphanedMemoryList { places, .. }
            if places.len() == 1 && places[0].path == project.path && places[0].entries == 1
    )));
    assert_eq!(state.store.orphaned_memories().unwrap().len(), 1);
}

/// A project stored at a place whose memory was left behind takes it up again, which every client
/// is told (what is left behind shrinks); one stored at a place with no memory announces nothing
/// of the kind.
#[tokio::test]
async fn a_project_stored_where_memory_was_left_behind_announces_it_taken_up() {
    use crate::coordinator::memory::{place_of, save_memory};
    use crate::protocol::{MemoryDraft, MemoryTarget, MemoryWriter};

    let (state, dir) = crate::test_support::app_state("coordinator-insert-takes-up-memory");
    let workdir = workspace_workdir_in(&dir);
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    let remembered = project_of("workspace-1", "remembered");
    let plain = project_of("workspace-1", "plain");
    save_memory(
        &state.store,
        &place_of(&remembered),
        &MemoryTarget::Create,
        MemoryDraft {
            summary: "s".to_string(),
            content: "x".to_string(),
            local: None,
        },
        &MemoryWriter::User,
    )
    .unwrap()
    .unwrap();
    assert_eq!(state.store.orphaned_memories().unwrap().len(), 1);

    let mut events = state.subscribe();
    assert!(insert_unless_associated(&state, &plain).unwrap());
    let heard: Vec<Event> = std::iter::from_fn(|| events.try_recv().ok()).collect();
    assert!(
        !heard
            .iter()
            .any(|event| matches!(event, Event::OrphanedMemoryList { .. })),
        "a place with no memory announces nothing of it"
    );

    assert!(insert_unless_associated(&state, &remembered).unwrap());
    let heard: Vec<Event> = std::iter::from_fn(|| events.try_recv().ok()).collect();
    assert!(heard.iter().any(|event| matches!(
        event,
        Event::OrphanedMemoryList { id: None, places } if places.is_empty()
    )));
    assert!(state.store.orphaned_memories().unwrap().is_empty());
}

/// Deleting a workspace takes its projects with it, so their places' memory is left behind, and
/// every client is told.
#[tokio::test]
async fn a_deleted_workspaces_projects_leave_their_memory_behind() {
    use crate::coordinator::memory::{place_of, save_memory};
    use crate::protocol::{MemoryDraft, MemoryTarget, MemoryWriter};

    let (state, dir) = crate::test_support::app_state("coordinator-delete-workspace-orphan");
    let workdir = workspace_workdir_in(&dir);
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workdir))
        .unwrap();
    let project = project_of("workspace-1", "repo");
    state.store.insert_project(&project).unwrap();
    save_memory(
        &state.store,
        &place_of(&project),
        &MemoryTarget::Create,
        MemoryDraft {
            summary: "s".to_string(),
            content: "x".to_string(),
            local: None,
        },
        &MemoryWriter::User,
    )
    .unwrap()
    .unwrap();
    let mut events = state.subscribe();
    handle(
        &state,
        None,
        RequestBody::DeleteWorkspace {
            workspace: "workspace-1".to_string(),
        },
    )
    .await
    .unwrap();
    let heard: Vec<Event> = std::iter::from_fn(|| events.try_recv().ok()).collect();
    assert!(heard.iter().any(|event| matches!(
        event,
        Event::OrphanedMemoryList { id: None, places }
            if places.len() == 1 && places[0].path == project.path && places[0].entries == 1
    )));
}

/// Once the project is removed, its removal stands even when its place's memory cannot be read or
/// deleted: the request succeeds and every client still hears of the removal.
#[tokio::test]
async fn a_removal_stands_when_its_memory_cannot_be_deleted() {
    let (state, dir) = crate::test_support::app_state("coordinator-delete-project-memory-fails");
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workspace_workdir_in(&dir)))
        .unwrap();
    let project = project_of("workspace-1", "repo");
    state.store.insert_project(&project).unwrap();
    state.store.drop_memories().unwrap();
    let mut events = state.subscribe();
    handle(
        &state,
        None,
        RequestBody::DeleteProject {
            delete_memory: true,
            project: project.id.clone(),
            stop_sessions: false,
            trash_directory: false,
            force_remove: Vec::new(),
            inspection: None,
        },
    )
    .await
    .unwrap();
    assert!(state.store.get_project(&project.id).unwrap().is_none());
    let heard: Vec<Event> = std::iter::from_fn(|| events.try_recv().ok()).collect();
    assert!(heard.iter().any(
        |event| matches!(event, Event::ProjectDeleted { project: removed } if removed == &project.id)
    ));
}

/// A project is stored even when whether its place holds memory cannot be read.
#[tokio::test]
async fn an_added_project_is_kept_when_its_places_memory_cannot_be_read() {
    let (state, dir) = crate::test_support::app_state("coordinator-add-project-memory-fails");
    state
        .store
        .insert_workspace(&workspace(AgentId::CLAUDE, &workspace_workdir_in(&dir)))
        .unwrap();
    std::fs::create_dir_all(dir.join("repo")).unwrap();
    state.store.drop_memories().unwrap();
    let added = add_local(state.clone(), dir.join("repo")).await.unwrap();
    assert_eq!(added.len(), 1);
    assert!(state.store.get_project(&added[0].id).unwrap().is_some());
}
