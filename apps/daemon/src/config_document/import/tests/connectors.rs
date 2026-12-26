//! The library's connectors in an import: what inspecting says of each, and what applying creates,
//! with every secret not set and signed out, a name already taken kept as it is.

use super::*;
use crate::config_document::connectors::tests::library_with_connectors;
use crate::protocol::{
    ConnectorImportStatus, ConnectorOutcome, ConnectorServer, ConnectorSignInState, ConnectorValue,
    DocumentConnector, ExtensionKind, ExtensionPackage, ExtensionRule, ExtensionSessionKinds,
};

/// The document an export of every workspace and the connectors makes of a state holding
/// [`library_with_connectors`].
async fn exported_connectors(label: &str) -> serde_json::Value {
    let (source, _dir) = app_state(label);
    library_with_connectors(&source).await;
    let selection = export::Selection {
        workspaces: export::WorkspaceScope::All,
        settings: Vec::new(),
        accounts: false,
        connectors: true,
        paths: true,
    };
    serde_json::to_value(export::build(&source.store, &selection).unwrap()).unwrap()
}

fn options(workspaces: bool, connectors: bool) -> ApplyOptions {
    ApplyOptions {
        settings: Vec::new(),
        accounts: None,
        workspaces,
        clone_dir: true,
        connectors,
        agents: None,
    }
}

fn connectors_of(state: &Arc<AppState>) -> Vec<ExtensionPackage> {
    state
        .store
        .list_extensions()
        .unwrap()
        .into_iter()
        .filter(|package| package.kind == ExtensionKind::Connector)
        .collect()
}

fn named<'a>(packages: &'a [ExtensionPackage], name: &str) -> &'a ExtensionPackage {
    packages
        .iter()
        .find(|package| package.name == name)
        .unwrap_or_else(|| panic!("no connector {name} in {packages:?}"))
}

#[tokio::test]
async fn an_import_creates_the_connectors_with_secrets_not_set_signed_out_and_their_rules() {
    let document = exported_connectors("import-connectors-source").await;
    let (state, _dir) = app_state("import-connectors");

    let imported = apply(&state, &document, Vec::new(), options(true, true))
        .await
        .unwrap();
    let outcomes = imported.connectors.expect("the connectors were asked for");
    assert_eq!(
        outcomes
            .iter()
            .map(|c| (c.name.as_str(), c.status))
            .collect::<Vec<_>>(),
        [
            ("Alpha", ConnectorOutcome::Created),
            ("zeta", ConnectorOutcome::Created)
        ]
    );

    let library = connectors_of(&state);
    let alpha = named(&library, "Alpha");
    let zeta = named(&library, "zeta");
    assert_eq!(outcomes[0].extension.as_deref(), Some(alpha.id.as_str()));
    assert_eq!(alpha.description.as_deref(), Some("Alpha's tools"));
    assert!(!alpha.enabled);
    assert!(zeta.enabled);
    // The definitions as the document has them, every secret a slot still to be filled in.
    let documented: Vec<ConnectorServer> = document["connectors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| serde_json::from_value(c["server"].clone()).unwrap())
        .collect();
    assert_eq!(alpha.connector.as_ref(), Some(&documented[0]));
    assert_eq!(zeta.connector.as_ref(), Some(&documented[1]));
    match &alpha.connector {
        Some(ConnectorServer::Local { env, .. }) => {
            assert_eq!(env["ALPHA_KEY"], ConnectorValue::Secret { set: false })
        }
        other => panic!("a local server, not {other:?}"),
    }
    // Nothing reached the credential store, and the OAuth connector is signed out.
    assert!(state.secrets.memory().items().is_empty());
    assert!(state
        .store
        .connector_secret_references(&alpha.id)
        .unwrap()
        .is_empty());
    assert!(state.store.connector_sign_in(&zeta.id).unwrap().is_none());
    assert_eq!(
        zeta.connector_sign_in.as_ref().map(|sign_in| sign_in.state),
        Some(ConnectorSignInState::SignedOut)
    );

    // A rule naming workspaces binds to the workspaces the import created for them, in its order.
    let created: Vec<String> = imported
        .workspaces
        .iter()
        .map(|workspace| workspace.workspace.clone().expect("created"))
        .collect();
    assert_eq!(
        state.store.extension_rules(&alpha.id).unwrap(),
        vec![
            ExtensionRule {
                workspace_ids: Some(vec![created[1].clone(), created[0].clone()]),
                session_kinds: ExtensionSessionKinds::Project,
                agents: Some(vec![AgentId::CLAUDE]),
            },
            ExtensionRule {
                workspace_ids: Some(vec![created[0].clone()]),
                session_kinds: ExtensionSessionKinds::Both,
                agents: None,
            },
            ExtensionRule {
                workspace_ids: None,
                session_kinds: ExtensionSessionKinds::Hub,
                agents: Some(Vec::new()),
            },
        ]
    );
    assert_eq!(
        state.store.extension_rules(&zeta.id).unwrap(),
        crate::coordinator::extensions::default_rules()
    );
}

#[tokio::test]
async fn without_the_workspaces_a_rule_naming_one_is_left_out() {
    let document = exported_connectors("import-connectors-no-workspaces-source").await;
    let (state, _dir) = app_state("import-connectors-no-workspaces");

    let imported = apply(&state, &document, Vec::new(), options(false, true))
        .await
        .unwrap();
    assert!(imported.workspaces.is_empty());
    assert!(state.store.list_workspaces().unwrap().is_empty());
    let library = connectors_of(&state);
    assert_eq!(
        state
            .store
            .extension_rules(&named(&library, "Alpha").id)
            .unwrap(),
        vec![ExtensionRule {
            workspace_ids: None,
            session_kinds: ExtensionSessionKinds::Hub,
            agents: Some(Vec::new()),
        }]
    );
}

/// A version 4 document names a connector rule's one workspace as `console`; imported whole, it
/// binds each such rule to the one workspace created for it, and leaves a rule for every workspace
/// naming none.
#[tokio::test]
async fn a_version_4_document_imports_with_its_rules_one_workspace_each() {
    let mut document = exported_connectors("import-connectors-v4-source").await;
    document["version"] = json!(4);
    let mut entries = document
        .as_object_mut()
        .unwrap()
        .remove("workspaces")
        .unwrap();
    for entry in entries.as_array_mut().unwrap() {
        let prompt = entry
            .as_object_mut()
            .unwrap()
            .remove("hub_session_prompt")
            .unwrap();
        entry["console_session_prompt"] = prompt;
    }
    document["consoles"] = entries;
    for connector in document["connectors"].as_array_mut().unwrap() {
        for rule in connector["rules"].as_array_mut().unwrap() {
            let rule = rule.as_object_mut().unwrap();
            if rule["session_kinds"] == "hub" {
                rule.insert("session_kinds".into(), json!("console"));
            }
            if let Some(workspaces) = rule.remove("workspaces") {
                // The one workspace a version 4 rule names: the first of those it names now.
                rule.insert("console".to_string(), workspaces[0].clone());
            }
        }
    }
    let (state, _dir) = app_state("import-connectors-v4");

    inspect(&state, &document)
        .await
        .expect("a version 4 document is read");
    let imported = apply(&state, &document, Vec::new(), options(true, true))
        .await
        .unwrap();
    let created: Vec<String> = imported
        .workspaces
        .iter()
        .map(|workspace| workspace.workspace.clone().expect("created"))
        .collect();
    let library = connectors_of(&state);
    assert_eq!(
        state
            .store
            .extension_rules(&named(&library, "Alpha").id)
            .unwrap(),
        vec![
            ExtensionRule {
                workspace_ids: Some(vec![created[1].clone()]),
                session_kinds: ExtensionSessionKinds::Project,
                agents: Some(vec![AgentId::CLAUDE]),
            },
            ExtensionRule {
                workspace_ids: Some(vec![created[0].clone()]),
                session_kinds: ExtensionSessionKinds::Both,
                agents: None,
            },
            ExtensionRule {
                workspace_ids: None,
                session_kinds: ExtensionSessionKinds::Hub,
                agents: Some(Vec::new()),
            },
        ]
    );
}

/// A rule binds to those of its workspaces the import created, in its order and each once; a rule
/// none of whose workspaces was created is left out, not widened to every workspace.
#[tokio::test]
async fn a_rule_keeps_the_workspaces_that_were_created_and_goes_with_the_last_that_was_not() {
    let (state, _dir) = crate::test_support::workspace_with_project_and_accounts(
        "import-connectors-partial-workspaces",
    );
    let connector: DocumentConnector = serde_json::from_value(json!({
        "name": "Partial",
        "description": null,
        "enabled": true,
        "server": { "type": "local", "command": "npx", "args": [], "env": {} },
        "rules": [
            { "workspaces": [1, 0], "session_kinds": "both" },
            { "workspaces": [1], "session_kinds": "project" },
            { "workspaces": [0, 0, 1], "session_kinds": "hub" },
            { "session_kinds": "both" },
        ],
    }))
    .unwrap();
    // The document's second workspace was not created.
    let workspaces = [Some("workspace-1".to_string()), None];

    let imported = apply_connectors(
        &state,
        vec![connector],
        &workspaces,
        &Progress::new(&state, None),
    )
    .await;
    let id = imported[0].extension.clone().expect("created");
    let named = |kinds| ExtensionRule {
        workspace_ids: Some(vec!["workspace-1".to_string()]),
        session_kinds: kinds,
        agents: None,
    };
    assert_eq!(
        state.store.extension_rules(&id).unwrap(),
        vec![
            named(ExtensionSessionKinds::Both),
            named(ExtensionSessionKinds::Hub),
            ExtensionRule {
                workspace_ids: None,
                session_kinds: ExtensionSessionKinds::Both,
                agents: None,
            },
        ]
    );
}

#[tokio::test]
async fn the_connectors_are_created_only_when_asked_for() {
    let document = exported_connectors("import-connectors-unasked-source").await;
    let (state, _dir) = app_state("import-connectors-unasked");

    let imported = apply(&state, &document, Vec::new(), options(true, false))
        .await
        .unwrap();
    assert!(imported.connectors.is_none());
    assert!(connectors_of(&state).is_empty());

    // Asking for them of a document that carries none is refused before anything is created.
    let bare = super::document(vec![workspace("Hub", Vec::new())]);
    let refused = apply(&state, &bare, Vec::new(), options(true, true))
        .await
        .expect_err("no connectors to create");
    assert_eq!(code_of(&refused), error_code::IMPORT_CONNECTORS_MISSING);
    assert_eq!(state.store.list_workspaces().unwrap().len(), 2);
}

#[tokio::test]
async fn a_connector_whose_name_is_taken_is_kept_as_it_is() {
    let mut document = exported_connectors("import-connectors-taken-source").await;
    let (state, _dir) = app_state("import-connectors-taken");
    // `ALPHA` is `Alpha`, names being compared without regard to case.
    let mine = crate::coordinator::extensions::create_imported_connector(
        &state,
        "ALPHA",
        None,
        crate::protocol::ConnectorServerInput::Local {
            command: "mine".to_string(),
            args: Vec::new(),
            env: Default::default(),
            cwd: None,
        },
        true,
        &[],
    )
    .unwrap();
    document["workspaces"] = json!([]);
    for connector in document["connectors"].as_array_mut().unwrap() {
        connector["rules"] = json!([]);
    }

    let inspection = inspect(&state, &document).await.unwrap();
    let inspected = inspection
        .connectors
        .expect("the document carries connectors");
    assert_eq!(inspected[0].status, ConnectorImportStatus::Existing);
    assert_eq!(inspected[1].status, ConnectorImportStatus::New);

    let imported = apply(&state, &document, Vec::new(), options(true, true))
        .await
        .unwrap();
    let outcomes = imported.connectors.unwrap();
    assert_eq!(outcomes[0].status, ConnectorOutcome::Existing);
    assert_eq!(outcomes[0].extension.as_deref(), Some(mine.id.as_str()));
    assert_eq!(outcomes[1].status, ConnectorOutcome::Created);
    let kept = state.store.require_extension(&mine.id).unwrap();
    assert_eq!(kept.name, "ALPHA");
    assert!(kept.enabled);
    assert_eq!(kept.connector, mine.connector);
    assert!(state.store.extension_rules(&mine.id).unwrap().is_empty());
    assert_eq!(connectors_of(&state).len(), 2);
}

#[tokio::test]
async fn inspecting_says_what_each_connector_would_come_to_and_what_is_left_to_fill_in() {
    let mut document = exported_connectors("import-connectors-inspect-source").await;
    let (state, _dir) = app_state("import-connectors-inspect");
    let connectors = document["connectors"].as_array_mut().unwrap();
    let mut reserved = connectors[1].clone();
    reserved["name"] = json!("octoboard");
    let mut twice = connectors[1].clone();
    twice["name"] = json!("ZETA");
    connectors.push(reserved);
    connectors.push(twice);

    let inspected = inspect(&state, &document)
        .await
        .unwrap()
        .connectors
        .unwrap();
    let summary: Vec<_> = inspected
        .iter()
        .map(|c| {
            (
                c.name.as_str(),
                c.status,
                c.enabled,
                c.secrets_to_set,
                c.signs_in,
            )
        })
        .collect();
    assert_eq!(
        summary,
        [
            ("Alpha", ConnectorImportStatus::New, false, 1, false),
            ("zeta", ConnectorImportStatus::New, true, 2, true),
            ("octoboard", ConnectorImportStatus::Invalid, true, 2, true),
            ("ZETA", ConnectorImportStatus::Invalid, true, 2, true),
        ]
    );
    assert_eq!(
        inspected[2].error.as_ref().map(|failure| failure.code),
        Some(error_code::CONNECTOR_INVALID)
    );
    assert_eq!(
        inspected[3].error.as_ref().map(|failure| failure.code),
        Some(error_code::EXTENSION_NAME_TAKEN)
    );
    // The failure names the kind of the package refused (`PROTOCOL.md`), which the wording keys on.
    assert_eq!(
        inspected[3]
            .error
            .as_ref()
            .and_then(|failure| failure.params.get("kind").cloned())
            .as_deref(),
        Some("connector")
    );
    // Inspecting creates nothing.
    assert!(connectors_of(&state).is_empty());

    // Applying reports the same, and the rest are created.
    let outcomes = apply(&state, &document, Vec::new(), options(true, true))
        .await
        .unwrap()
        .connectors
        .unwrap();
    let statuses: Vec<_> = outcomes.iter().map(|c| c.status).collect();
    assert_eq!(
        statuses,
        [
            ConnectorOutcome::Created,
            ConnectorOutcome::Created,
            ConnectorOutcome::Failed,
            ConnectorOutcome::Failed
        ]
    );
    assert_eq!(
        outcomes[3].error.as_ref().map(|failure| failure.code),
        Some(error_code::EXTENSION_NAME_TAKEN)
    );
    assert_eq!(
        outcomes[3]
            .error
            .as_ref()
            .and_then(|failure| failure.params.get("kind").cloned())
            .as_deref(),
        Some("connector")
    );
    assert_eq!(connectors_of(&state).len(), 2);
}

#[tokio::test]
async fn a_hand_edited_secret_said_to_be_set_is_created_not_set() {
    let mut document = exported_connectors("import-connectors-set-source").await;
    let (state, _dir) = app_state("import-connectors-set");
    document["connectors"][0]["server"]["env"]["ALPHA_KEY"] =
        json!({"kind": "secret", "set": true});

    let inspected = inspect(&state, &document)
        .await
        .unwrap()
        .connectors
        .unwrap();
    assert_eq!(inspected[0].status, ConnectorImportStatus::New);
    apply(&state, &document, Vec::new(), options(true, true))
        .await
        .unwrap();
    let library = connectors_of(&state);
    match &named(&library, "Alpha").connector {
        Some(ConnectorServer::Local { env, .. }) => {
            assert_eq!(env["ALPHA_KEY"], ConnectorValue::Secret { set: false })
        }
        other => panic!("a local server, not {other:?}"),
    }
    assert!(state.secrets.memory().items().is_empty());
}

#[tokio::test]
async fn a_rule_naming_a_workspace_the_document_lacks_makes_it_unreadable() {
    let mut document = exported_connectors("import-connectors-stray-source").await;
    let (state, _dir) = app_state("import-connectors-stray");
    document["connectors"][0]["rules"] = json!([{"workspaces": [0, 2], "session_kinds": "both"}]);

    let refused = inspect(&state, &document).await.expect_err("unreadable");
    assert_eq!(code_of(&refused), error_code::CONFIGURATION_UNREADABLE);
    let refused = apply(&state, &document, Vec::new(), options(true, true))
        .await
        .expect_err("unreadable");
    assert_eq!(code_of(&refused), error_code::CONFIGURATION_UNREADABLE);
    assert!(state.store.list_workspaces().unwrap().is_empty());
    assert!(connectors_of(&state).is_empty());
}

#[tokio::test]
async fn the_connectors_are_reported_after_the_workspaces_and_an_existing_one_is_done_at_once() {
    let mut document = exported_connectors("import-connectors-progress-source").await;
    let (state, _dir) = app_state("import-connectors-progress");
    crate::coordinator::extensions::create_imported_connector(
        &state,
        "zeta",
        None,
        crate::protocol::ConnectorServerInput::Local {
            command: "mine".to_string(),
            args: Vec::new(),
            env: Default::default(),
            cwd: None,
        },
        true,
        &[],
    )
    .unwrap();
    document["workspaces"] = json!([document["workspaces"][0].clone()]);
    for connector in document["connectors"].as_array_mut().unwrap() {
        connector["rules"] = json!([]);
    }
    let mut events = state.subscribe();

    apply_reporting(
        &state,
        &document,
        Vec::new(),
        options(true, true),
        Some("i1".to_string()),
        None,
    )
    .await
    .unwrap();
    assert_eq!(
        super::progress::reported(&mut events, "i1"),
        [
            "workspace 0: waiting",
            "connector 0: waiting",
            "connector 1: waiting",
            "workspace 0: creating",
            "workspace 0: done",
            "connector 0: creating",
            "connector 0: done",
            "connector 1: done",
        ]
    );
}
