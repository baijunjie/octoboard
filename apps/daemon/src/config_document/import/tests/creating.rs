//! Importing a document: the workspaces and projects it creates, and the places they are put in.

use super::*;

#[tokio::test]
async fn an_import_creates_a_workspace_and_its_projects_with_their_configuration() {
    let area = ScratchDir::new("import-apply-area");
    let (state, _dir) = app_state("import-apply");
    state
        .store
        .insert_account(&account("acct-1", AgentId::CLAUDE, "work"))
        .unwrap();
    // The document's Codex models below are not ones Codex offers here; they are stored as they
    // are all the same.
    crate::test_support::offer_models(&state, AgentId::CODEX, &[("offered", &[])]);
    let repo = directory(&area, "repo");
    let mut hub = workspace("Hub", vec![project("renamed", &repo.to_string_lossy())]);
    hub.icon = Some("data:image/png;base64,AAAA".to_string());
    hub.launch[AgentId::CODEX].model = Some("gpt-x".to_string());
    hub.hub_session_prompt = Some("\n Be brief.\n".to_string());
    hub.accounts[AgentId::CLAUDE] = Some(AccountName {
        name: "WORK".to_string(),
    });
    let p = &mut hub.projects[0];
    p.pinned = true;
    p.tags = vec!["backend".to_string(), "Backend".to_string()];
    p.description = Some("\n A billing service.\n".to_string());
    p.default_agent = Some(AgentId::GROK);
    p.launch[AgentId::CODEX].model = Some("gpt-y".to_string());
    p.launch[AgentId::GROK].effort = Some("high".to_string());
    p.accounts[AgentId::CLAUDE] = ProjectAccountRef::Account {
        name: "Work".to_string(),
    };
    p.accounts[AgentId::CODEX] = ProjectAccountRef::Default;

    let imported = import(
        &state,
        &document(vec![hub]),
        vec![at(0, 0, DirectoryChoice::ExportedPath)],
    )
    .await
    .expect("imported");

    let stored_workspace = state.store.list_workspaces().unwrap().remove(0);
    assert_eq!(
        imported[0].workspace.as_deref(),
        Some(&*stored_workspace.id)
    );
    assert_eq!(imported[0].status, ImportStatus::Created);
    assert_eq!(stored_workspace.name, "Hub");
    assert_eq!(
        stored_workspace.icon.as_deref(),
        Some("data:image/png;base64,AAAA")
    );
    assert_eq!(
        stored_workspace.launch[AgentId::CODEX].model.as_deref(),
        Some("gpt-x")
    );
    assert_eq!(
        stored_workspace.hub_session_prompt.as_deref(),
        Some("Be brief.")
    );
    assert_eq!(
        stored_workspace.accounts[AgentId::CLAUDE].as_deref(),
        Some("acct-1")
    );
    assert!(Path::new(&stored_workspace.workdir).is_dir());

    let created = stored_projects(&state).remove(0);
    assert_eq!(
        imported[0].projects[0].project.as_deref(),
        Some(&*created.id)
    );
    assert_eq!(imported[0].projects[0].status, ImportStatus::Created);
    assert_eq!(
        imported[0].projects[0].via,
        Some(DirectoryChoiceKind::ExportedPath)
    );
    assert_eq!(created.workspace_id, stored_workspace.id);
    assert_eq!(created.name, "renamed");
    assert_eq!(created.path, repo.to_string_lossy());
    assert!(created.pinned);
    assert_eq!(created.tags, ["backend"]);
    assert_eq!(created.description.as_deref(), Some("A billing service."));
    assert_eq!(created.default_agent, Some(AgentId::GROK));
    assert_eq!(
        created.launch[AgentId::CODEX].model.as_deref(),
        Some("gpt-y")
    );
    assert_eq!(
        created.launch[AgentId::GROK].effort.as_deref(),
        Some("high")
    );
    assert_eq!(
        created.accounts[AgentId::CLAUDE],
        ProjectAccount::Account {
            id: "acct-1".to_string()
        }
    );
    assert_eq!(created.accounts[AgentId::CODEX], ProjectAccount::Default);
    assert_eq!(created.accounts[AgentId::GROK], ProjectAccount::Inherit);
    // Trust does not travel: an imported project asks like a hand-added one.
    assert!(!created.trust_consent);
}

#[tokio::test]
async fn an_unmatched_account_is_bound_to_the_default_and_listed_in_the_result() {
    let area = ScratchDir::new("import-fallback-area");
    let (state, _dir) = app_state("import-fallback");
    let repo = directory(&area, "repo");
    let mut hub = workspace("Hub", vec![project("p", &repo.to_string_lossy())]);
    hub.accounts[AgentId::GROK] = Some(AccountName {
        name: "Team".to_string(),
    });
    hub.projects[0].accounts[AgentId::CODEX] = ProjectAccountRef::Account {
        name: "Solo".to_string(),
    };

    let imported = import(
        &state,
        &document(vec![hub]),
        vec![at(0, 0, DirectoryChoice::ExportedPath)],
    )
    .await
    .unwrap();

    assert_eq!(
        state.store.list_workspaces().unwrap()[0].accounts[AgentId::GROK],
        None
    );
    assert_eq!(
        stored_projects(&state)[0].accounts[AgentId::CODEX],
        ProjectAccount::Default
    );
    let fallback = |agent, name: &str| AccountFallback {
        agent,
        name: name.to_string(),
    };
    assert_eq!(
        imported[0].account_fallbacks,
        [fallback(AgentId::GROK, "Team")]
    );
    assert_eq!(
        imported[0].projects[0].account_fallbacks,
        [fallback(AgentId::CODEX, "Solo")]
    );
}

#[tokio::test]
async fn each_choice_places_the_project_in_its_own_directory() {
    let area = ScratchDir::new("import-choices-area");
    let clone_dir = directory(&area, "projects");
    let (state, _dir) = state_cloning_into("import-choices", &clone_dir);
    let recorded = directory(&area, "layout/recorded");
    // A marker the association would detect an agent from if it were asked to; the document
    // says the project has none.
    std::fs::write(recorded.join("CLAUDE.md"), "").unwrap();
    let derived = directory(&clone_dir, "derived");
    let chosen = directory(&area, "chosen");
    let hub = workspace(
        "Hub",
        vec![
            project("recorded", &recorded.to_string_lossy()),
            project("derived", &host_path("/gone/layout/derived")),
            project("pointed", &host_path("/gone/layout/pointed")),
        ],
    );

    let imported = import(
        &state,
        &document(vec![hub]),
        vec![
            at(0, 0, DirectoryChoice::ExportedPath),
            at(0, 1, DirectoryChoice::DefaultCloneDir),
            at(
                0,
                2,
                DirectoryChoice::Directory {
                    path: chosen.to_string_lossy().into_owned(),
                },
            ),
        ],
    )
    .await
    .unwrap();

    let paths: Vec<String> = stored_projects(&state)
        .into_iter()
        .map(|p| format!("{}={}", p.name, p.path))
        .collect();
    for expected in [
        format!("recorded={}", recorded.display()),
        format!("derived={}", derived.display()),
        format!("pointed={}", chosen.display()),
    ] {
        assert!(paths.contains(&expected), "{expected} in {paths:?}");
    }
    let recorded_project = stored_projects(&state)
        .into_iter()
        .find(|p| p.name == "recorded")
        .unwrap();
    assert_eq!(recorded_project.default_agent, None);
    let via: Vec<_> = imported[0].projects.iter().map(|p| p.via).collect();
    assert_eq!(
        via,
        [
            Some(DirectoryChoiceKind::ExportedPath),
            Some(DirectoryChoiceKind::DefaultCloneDir),
            Some(DirectoryChoiceKind::Directory)
        ]
    );
}

#[tokio::test]
async fn a_remote_carrying_a_credential_is_not_cloned_from_nor_shown_with_it() {
    let area = ScratchDir::new("import-credential-area");
    let clone_dir = directory(&area, "projects");
    let (state, _dir) = state_cloning_into("import-credential", &clone_dir);
    let mut planted = project("planted", &host_path("/gone/planted"));
    planted.remote_url = Some("https://user:token@example.com/o/planted.git".to_string());
    let doc = document(vec![workspace("Hub", vec![planted])]);

    let inspected = inspect(&state, &doc).await.expect("inspected").workspaces;
    let shown = &inspected[0].projects[0];
    assert_eq!(shown.offers.clone, None);
    assert_eq!(
        shown.remote_url.as_deref(),
        Some("https://example.com/o/planted.git")
    );

    let imported = import(&state, &doc, vec![at(0, 0, DirectoryChoice::Clone)])
        .await
        .unwrap();
    assert_eq!(imported[0].projects[0].status, ImportStatus::Failed);
    assert_eq!(
        imported[0].projects[0].error.as_ref().unwrap().code,
        error_code::IMPORT_CHOICE_UNAVAILABLE
    );
    assert!(stored_projects(&state).is_empty());
}

#[tokio::test]
async fn a_directory_already_associated_with_the_workspace_is_not_associated_twice() {
    let area = ScratchDir::new("import-duplicate-area");
    let (state, _dir) = app_state("import-duplicate");
    let repo = directory(&area, "repo");
    let path = repo.to_string_lossy().into_owned();
    let hub = workspace(
        "Hub",
        vec![project("first", &path), project("second", &path)],
    );

    let imported = import(
        &state,
        &document(vec![hub]),
        vec![
            at(0, 0, DirectoryChoice::ExportedPath),
            at(0, 1, DirectoryChoice::ExportedPath),
        ],
    )
    .await
    .unwrap();

    assert_eq!(imported[0].projects[0].status, ImportStatus::Created);
    assert_eq!(imported[0].projects[1].status, ImportStatus::Failed);
    assert_eq!(
        imported[0].projects[1].error.as_ref().unwrap().code,
        error_code::ALL_PROJECTS_ALREADY_ADDED
    );
    assert_eq!(stored_projects(&state).len(), 1);
}

#[tokio::test]
async fn importing_always_creates_a_workspace_even_beside_one_of_the_same_name() {
    let (state, _dir) = app_state("import-same-name");
    let hub = document(vec![workspace("Hub", Vec::new())]);

    import(&state, &hub, Vec::new()).await.unwrap();
    import(&state, &hub, Vec::new()).await.unwrap();

    let workspaces = state.store.list_workspaces().unwrap();
    assert_eq!(workspaces.len(), 2);
    assert_ne!(workspaces[0].id, workspaces[1].id);
    assert_ne!(workspaces[0].workdir, workspaces[1].workdir);
}

#[tokio::test]
async fn a_document_without_a_hub_session_prompt_imports_a_workspace_with_none() {
    let (state, _dir) = app_state("import-no-prompt");
    let mut without = document(vec![workspace("Hub", Vec::new())]);
    without["workspaces"][0]
        .as_object_mut()
        .unwrap()
        .remove("hub_session_prompt");

    apply(
        &state,
        &without,
        Vec::new(),
        ApplyOptions {
            settings: Vec::new(),
            accounts: None,
            workspaces: true,
            clone_dir: true,
            connectors: false,
            agents: None,
        },
    )
    .await
    .unwrap();
    let stored = state.store.list_workspaces().unwrap().remove(0);
    assert_eq!(stored.hub_session_prompt, None);
}

#[tokio::test]
async fn importing_preserves_legacy_project_text_beyond_editing_limits() {
    let area = ScratchDir::new("import-legacy-project-text-area");
    let (state, _dir) = app_state("import-legacy-project-text");
    let repo = directory(&area, "repo");
    let mut legacy = project(&"界".repeat(101), &repo.to_string_lossy());
    legacy.description = Some("😀".repeat(2_001));
    let original = document(vec![workspace("Hub", vec![legacy.clone()])]);
    import(
        &state,
        &original,
        vec![at(0, 0, DirectoryChoice::ExportedPath)],
    )
    .await
    .unwrap();
    let exported =
        serde_json::to_value(export::build(&state.store, &export::Selection::full(true)).unwrap())
            .unwrap();
    let (target, _target_dir) = app_state("import-legacy-project-text-target");
    import(
        &target,
        &exported,
        vec![at(0, 0, DirectoryChoice::ExportedPath)],
    )
    .await
    .unwrap();
    let restored = stored_projects(&target).remove(0);
    assert_eq!(restored.name, legacy.name);
    assert_eq!(restored.description, legacy.description);
}

#[tokio::test]
async fn a_document_without_a_project_description_imports_a_project_with_none() {
    let area = ScratchDir::new("import-no-description-area");
    let (state, _dir) = app_state("import-no-description");
    let repo = directory(&area, "repo");
    let mut without = document(vec![workspace(
        "Hub",
        vec![project("repo", &repo.to_string_lossy())],
    )]);
    without["workspaces"][0]["projects"][0]
        .as_object_mut()
        .unwrap()
        .remove("description");

    import(
        &state,
        &without,
        vec![at(0, 0, DirectoryChoice::ExportedPath)],
    )
    .await
    .unwrap();
    assert_eq!(stored_projects(&state).remove(0).description, None);
}

#[tokio::test(start_paused = true)]
async fn compatibility_configuration_drops_unknown_and_non_overridable_launch_entries() {
    let (state, dir) = app_state("config-compatibility");
    let repo = directory(&dir, "repo");
    let mut doc = document(vec![workspace(
        "Hub",
        vec![project("Repo", &repo.to_string_lossy())],
    )]);
    doc["workspaces"][0]["launch"]["codex"] = json!({
        "compatibility": {
            "claude_compatibility": false, "future_switch": true, "approval_reviewer": true
        }
    });
    doc["workspaces"][0]["project_session_launch"]["grok"] =
        json!({"compatibility":{"claude_compatibility":true,"future_switch":false}});
    doc["workspaces"][0]["projects"][0]["launch"]["codex"] = json!({"compatibility":{"claude_compatibility":true,"future_switch":false,"approval_reviewer":false}});
    let imported = import(&state, &doc, vec![at(0, 0, DirectoryChoice::ExportedPath)])
        .await
        .unwrap();
    assert_eq!(imported[0].projects[0].status, ImportStatus::Created);
    let exported = export_everything(&state);
    assert_eq!(
        exported["workspaces"][0]["launch"]["codex"]["compatibility"],
        json!({"claude_compatibility":false})
    );
    assert_eq!(
        exported["workspaces"][0]["project_session_launch"]["grok"]["compatibility"],
        json!({"claude_compatibility":true})
    );
    assert_eq!(
        exported["workspaces"][0]["projects"][0]["launch"]["codex"]["compatibility"],
        json!({"claude_compatibility":true})
    );
}

#[tokio::test(start_paused = true)]
async fn compatibility_configuration_round_trips_all_launch_sets() {
    let (state, dir) = app_state("config-compatibility");
    let repo = directory(&dir, "repo");
    let mut doc = document(vec![workspace(
        "Hub",
        vec![project("Repo", &repo.to_string_lossy())],
    )]);
    doc["workspaces"][0]["launch"]["codex"] =
        json!({"compatibility":{"claude_compatibility":false}});
    doc["workspaces"][0]["project_session_launch"]["grok"] =
        json!({"compatibility":{"claude_compatibility":true}});
    doc["workspaces"][0]["projects"][0]["launch"]["codex"] =
        json!({"compatibility":{"claude_compatibility":true}});
    let imported = import(&state, &doc, vec![at(0, 0, DirectoryChoice::ExportedPath)])
        .await
        .unwrap();
    assert_eq!(imported[0].projects[0].status, ImportStatus::Created);
    let exported = export_everything(&state);
    let (target, _dir) = app_state("config-compatibility-target");
    import(
        &target,
        &exported,
        vec![at(0, 0, DirectoryChoice::ExportedPath)],
    )
    .await
    .unwrap();
    assert_eq!(
        export_everything(&target)["workspaces"],
        exported["workspaces"]
    );
}

#[tokio::test(start_paused = true)]
async fn compatibility_older_configuration_without_switches_imports_as_follow() {
    let (state, dir) = app_state("config-compatibility-legacy");
    let repo = directory(&dir, "repo");
    let mut doc = document(vec![workspace(
        "Hub",
        vec![project("Repo", &repo.to_string_lossy())],
    )]);
    for set in ["launch", "project_session_launch"] {
        doc["workspaces"][0][set] = json!({"codex":{"model":null,"effort":null}});
    }
    doc["workspaces"][0]["projects"][0]["launch"] = json!({"grok":{"model":null,"effort":null}});
    import(&state, &doc, vec![at(0, 0, DirectoryChoice::ExportedPath)])
        .await
        .unwrap();
    let hub = state.store.list_workspaces().unwrap().remove(0);
    assert!(hub.launch[AgentId::CODEX].compatibility.is_empty());
    assert!(hub.project_session_launch[AgentId::CODEX]
        .compatibility
        .is_empty());
    assert!(stored_projects(&state)[0].launch[AgentId::GROK]
        .compatibility
        .is_empty());
}
