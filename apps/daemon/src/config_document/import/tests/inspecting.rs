//! Inspecting a document: the choices offered for each project, with nothing created.

use super::*;

#[tokio::test]
async fn a_project_recorded_by_its_directory_name_alone_is_offered_the_derived_directory_and_a_clone(
) {
    let area = ScratchDir::new("import-bare-area");
    let clone_dir = directory(&area, "projects");
    let (state, _dir) = state_cloning_into("import-bare", &clone_dir);
    directory(&clone_dir, "present");
    // A bare name is no recorded path: nothing is offered as the exported path, only the
    // derived directory in the clone directory.
    let mut present = project("present", "present");
    present.remote_url = Some("https://example.com/o/present.git".to_string());
    let mut cloneable = project("cloneable", "cloneable");
    cloneable.remote_url = Some("https://example.com/o/cloneable.git".to_string());
    let nameless = project("nameless", "..");

    let workspaces = inspect(
        &state,
        &document(vec![workspace("Hub", vec![present, cloneable, nameless])]),
    )
    .await
    .expect("inspected")
    .workspaces;
    let projects = &workspaces[0].projects;

    assert!(projects.iter().all(|p| p.offers.exported_path.is_none()));
    assert_eq!(
        projects[0].offers.default_clone_dir.as_deref(),
        Some(&*clone_dir.join("present").to_string_lossy())
    );
    assert_eq!(
        projects[0].default,
        Some(DirectoryChoiceKind::DefaultCloneDir)
    );
    assert_eq!(projects[1].offers.default_clone_dir, None);
    assert_eq!(
        projects[1].offers.clone.as_deref(),
        Some(&*clone_dir.join("cloneable").to_string_lossy())
    );
    assert_eq!(projects[1].default, Some(DirectoryChoiceKind::Clone));
    assert_eq!(projects[2].default, None);
}

#[tokio::test]
async fn each_project_is_offered_the_choices_its_state_allows_and_the_first_is_the_default() {
    let area = ScratchDir::new("import-inspect-area");
    let clone_dir = directory(&area, "projects");
    let (state, _dir) = state_cloning_into("import-inspect", &clone_dir);
    let here = directory(&area, "elsewhere/present");
    directory(&clone_dir, "moved");
    directory(&clone_dir, "taken");
    directory(&clone_dir, "present");

    let mut present = project("present", &here.to_string_lossy());
    present.remote_url = Some("https://example.com/o/present.git".to_string());
    let mut moved = project("moved", &host_path("/gone/layout/moved"));
    moved.remote_url = Some("https://example.com/o/moved-repo.git".to_string());
    let mut cloneable = project("cloneable", &host_path("/gone/layout/cloneable"));
    cloneable.remote_url = Some("https://example.com/o/cloneable.git".to_string());
    // Its clone would land on the directory that exists, so there is nothing to clone into.
    let mut taken = project("taken", &host_path("/gone/layout/elsewhere"));
    taken.remote_url = Some("https://example.com/o/taken.git".to_string());
    let mut unclonable = project("unclonable", &host_path("/gone/layout/unclonable-x/.."));
    unclonable.remote_url = Some("ext::sh -c true".to_string());
    let hopeless = project("hopeless", "relative/hopeless");

    let workspaces = inspect(
        &state,
        &document(vec![workspace(
            "Hub",
            vec![present, moved, cloneable, taken, unclonable, hopeless],
        )]),
    )
    .await
    .expect("inspected")
    .workspaces;

    let projects = &workspaces[0].projects;
    let summary: Vec<_> = projects
        .iter()
        .map(|p| {
            (
                p.offers.exported_path.is_some(),
                p.offers.default_clone_dir.is_some(),
                p.offers.clone.is_some(),
                p.default,
            )
        })
        .collect();
    assert_eq!(
        summary,
        [
            // The recorded path and the derived directory both exist; the recorded wins. A
            // clone would land on the derived directory, so it is not offered.
            (true, true, false, Some(DirectoryChoiceKind::ExportedPath)),
            (
                false,
                true,
                true,
                Some(DirectoryChoiceKind::DefaultCloneDir)
            ),
            (false, false, true, Some(DirectoryChoiceKind::Clone)),
            (false, false, false, None),
            // The derived directory ("unclonable-x/.." resolves to "gone") does not exist.
            (false, false, false, None),
            (false, false, false, None),
        ]
    );
    assert_eq!(
        projects[1].offers.default_clone_dir.as_deref(),
        Some(&*clone_dir.join("moved").to_string_lossy())
    );
    assert_eq!(
        projects[2].offers.clone.as_deref(),
        Some(&*clone_dir.join("cloneable").to_string_lossy())
    );
    assert_eq!(
        projects[0].path,
        here.to_string_lossy(),
        "the recorded path is echoed as recorded"
    );
}

#[tokio::test]
async fn inspecting_reports_the_fallbacks_and_creates_nothing() {
    let (state, _dir) = app_state("import-inspect-readonly");
    let mut hub = workspace("Hub", vec![project("p", "/nowhere/p")]);
    hub.accounts[AgentId::CLAUDE] = Some(AccountName {
        name: "Missing".to_string(),
    });
    hub.projects[0].accounts[AgentId::CODEX] = ProjectAccountRef::Account {
        name: "Gone".to_string(),
    };

    let workspaces = inspect(&state, &document(vec![hub]))
        .await
        .unwrap()
        .workspaces;

    assert_eq!(workspaces[0].account_fallbacks.len(), 1);
    assert_eq!(workspaces[0].projects[0].account_fallbacks.len(), 1);
    assert!(state.store.list_workspaces().unwrap().is_empty());
    assert!(stored_projects(&state).is_empty());
}

#[tokio::test]
async fn an_export_without_the_accounts_region_inspects_with_no_fallbacks() {
    let area = ScratchDir::new("import-no-accounts-area");
    let (source, _source_dir) = app_state("import-no-accounts-source");
    source
        .store
        .insert_account(&account("acct-1", AgentId::CLAUDE, "Work"))
        .unwrap();
    let repo = directory(&area, "repo");
    let mut hub = workspace("Hub", vec![project("repo", &repo.to_string_lossy())]);
    hub.accounts[AgentId::CLAUDE] = Some(AccountName {
        name: "Work".to_string(),
    });
    hub.projects[0].accounts[AgentId::CLAUDE] = ProjectAccountRef::Account {
        name: "Work".to_string(),
    };
    import(
        &source,
        &document(vec![hub]),
        vec![at(0, 0, DirectoryChoice::ExportedPath)],
    )
    .await
    .unwrap();
    // The source really references the account; only the region's absence leaves it unnamed.
    let with_accounts = export::build(
        &source.store,
        &export::Selection {
            accounts: true,
            ..export::Selection::full(true)
        },
    )
    .unwrap();
    assert!(with_accounts.workspaces[0].accounts[AgentId::CLAUDE].is_some());
    let exported =
        serde_json::to_value(export::build(&source.store, &export::Selection::full(true)).unwrap())
            .unwrap();

    let (target, _target_dir) = app_state("import-no-accounts-target");
    let workspaces = inspect(&target, &exported).await.unwrap().workspaces;

    assert!(workspaces[0].account_fallbacks.is_empty());
    assert!(workspaces[0].projects[0].account_fallbacks.is_empty());
}

#[tokio::test]
async fn a_path_written_on_another_operating_system_is_marked_and_offers_only_a_clone() {
    let area = ScratchDir::new("import-foreign-area");
    let clone_dir = directory(&area, "projects");
    let document_dir = directory(&area, "document-projects");
    let (state, _dir) = state_cloning_into("import-foreign", &clone_dir);
    // Both directories hold what the foreign path's last segment would name, so a derived
    // directory would be offered if one were derived.
    directory(&clone_dir, "app");
    directory(&document_dir, "app");

    let mut foreign = project("foreign", foreign_path());
    foreign.remote_url = Some("https://example.com/o/foreign.git".to_string());
    let own = project("own", &host_path("/gone/layout/app"));
    let bare = project("bare", "app");
    let mut document = with_settings(
        document(vec![workspace("Hub", vec![foreign, own, bare])]),
        false,
        false,
    );
    document["settings"]["default_clone_dir"] = json!(document_dir.to_string_lossy());

    let workspaces = inspect(&state, &document)
        .await
        .expect("inspected")
        .workspaces;
    let projects = &workspaces[0].projects;

    assert!(projects[0].foreign_path);
    assert_eq!(projects[0].offers.exported_path, None);
    assert_eq!(projects[0].offers.default_clone_dir, None);
    assert_eq!(
        projects[0].offers.clone.as_deref(),
        Some(&*clone_dir.join("foreign").to_string_lossy())
    );
    assert_eq!(projects[0].default, Some(DirectoryChoiceKind::Clone));
    let under = projects[0]
        .in_document_clone_dir
        .as_ref()
        .expect("the document's own clone directory");
    assert_eq!(under.offers.default_clone_dir, None);
    assert_eq!(under.offers.exported_path, None);
    assert_eq!(
        under.offers.clone.as_deref(),
        Some(&*document_dir.join("foreign").to_string_lossy())
    );
    assert!(!projects[1].foreign_path);
    assert!(!projects[2].foreign_path);
    assert_eq!(
        projects[2].offers.default_clone_dir.as_deref(),
        Some(&*clone_dir.join("app").to_string_lossy())
    );
}
