//! The library's connectors in an export: what a document carries of each, and what it never
//! carries. The import side is `config_document::import::tests::connectors`.

use std::collections::BTreeMap;
use std::sync::Arc;

use super::*;
use crate::config_document::export::{self, Selection, WorkspaceScope};
use crate::coordinator::handle;
use crate::protocol::{
    error_code, AgentId, ConnectorOAuth, ConnectorOAuthInput, ConnectorTransport,
    ConnectorValueInput, Event, ExtensionSessionKinds, RequestBody, SettingsSection, Workspace,
};
use crate::state::AppState;
use crate::test_support::{app_state, code_of};

/// The value of each secret the fixture keeps, none of which may reach a document.
pub(in crate::config_document) const SECRET_VALUES: [&str; 3] = [
    "alpha-secret-value",
    "zeta-header-secret-value",
    "zeta-client-secret-value",
];
/// The reference the fixture's OAuth sign-in keeps its tokens under.
pub(in crate::config_document) const SIGN_IN_REFERENCE: &str = "zeta-sign-in-reference";

pub(in crate::config_document) fn workspace(id: &str, name: &str, created_at: i64) -> Workspace {
    Workspace {
        id: id.to_string(),
        name: name.to_string(),
        workdir: format!("/workspaces/{id}"),
        default_agent: AgentId::CODEX,
        project_session_agent: None,
        accounts: Default::default(),
        launch: Default::default(),
        project_session_launch: Default::default(),
        icon: None,
        hub_session_prompt: None,
        created_at,
        versions: Default::default(),
    }
}

fn secret(value: &str) -> ConnectorValueInput {
    ConnectorValueInput::Secret {
        value: Some(value.to_string()),
        set: false,
    }
}

async fn create(state: &Arc<AppState>, name: &str, server: ConnectorServerInput) -> String {
    let reply = handle(
        state,
        None,
        RequestBody::CreateConnector {
            detect_oauth: false,
            name: name.to_string(),
            description: Some(format!("{name}'s tools")),
            server,
        },
    )
    .await
    .unwrap();
    match reply {
        Some(Event::ConnectorCreated { extension, .. }) => extension.id,
        other => panic!("a create is answered with connector_created, not {other:?}"),
    }
}

/// Two workspaces (`workspace-1`, then `workspace-2`) and two connectors, created with secrets set:
/// `Alpha`, a local server turned off whose rules name each workspace, and `zeta`, a remote server
/// that signs in with OAuth with a client id and secret, signed in, with the default rules.
/// Answers the ids of `Alpha` and `zeta`.
pub(in crate::config_document) async fn library_with_connectors(
    state: &Arc<AppState>,
) -> (String, String) {
    state
        .store
        .insert_workspace(&workspace("workspace-1", "Hub", 1))
        .unwrap();
    state
        .store
        .insert_workspace(&workspace("workspace-2", "Lab", 2))
        .unwrap();
    let zeta = create(
        state,
        "zeta",
        ConnectorServerInput::Remote {
            url: "https://mcp.example.com/mcp".to_string(),
            transport: ConnectorTransport::StreamableHttp,
            headers: BTreeMap::from([
                ("Authorization".to_string(), secret(SECRET_VALUES[1])),
                (
                    "X-Env".to_string(),
                    ConnectorValueInput::Env {
                        text: "Bearer ${ZETA_TOKEN}".to_string(),
                    },
                ),
                (
                    "X-Plain".to_string(),
                    ConnectorValueInput::Plain {
                        text: "${kept as is}".to_string(),
                    },
                ),
            ]),
            oauth: Some(ConnectorOAuthInput {
                client_id: Some("zeta-client".to_string()),
                client_secret: Some(secret(SECRET_VALUES[2])),
            }),
        },
    )
    .await;
    let alpha = create(
        state,
        "Alpha",
        ConnectorServerInput::Local {
            command: "npx".to_string(),
            args: vec!["-y".to_string(), "@alpha/mcp".to_string()],
            env: BTreeMap::from([
                ("ALPHA_KEY".to_string(), secret(SECRET_VALUES[0])),
                (
                    "MODE".to_string(),
                    ConnectorValueInput::Plain {
                        text: "fast".to_string(),
                    },
                ),
            ]),
            cwd: None,
        },
    )
    .await;
    state.store.set_extension_enabled(&alpha, false).unwrap();
    state
        .store
        .set_extension_rules(
            &alpha,
            &[
                ExtensionRule {
                    workspace_ids: Some(vec!["workspace-2".to_string(), "workspace-1".to_string()]),
                    session_kinds: ExtensionSessionKinds::Project,
                    agents: Some(vec![AgentId::CLAUDE]),
                },
                ExtensionRule {
                    workspace_ids: Some(vec!["workspace-1".to_string()]),
                    session_kinds: ExtensionSessionKinds::Both,
                    agents: None,
                },
                ExtensionRule {
                    workspace_ids: None,
                    session_kinds: ExtensionSessionKinds::Hub,
                    agents: Some(Vec::new()),
                },
            ],
        )
        .unwrap();
    state
        .store
        .set_connector_sign_in(&zeta, SIGN_IN_REFERENCE, 1)
        .unwrap()
        .expect("zeta is a connector");
    (alpha, zeta)
}

fn selection(workspaces: WorkspaceScope, connectors: bool) -> Selection {
    Selection {
        workspaces,
        settings: Vec::new(),
        accounts: false,
        connectors,
        paths: true,
    }
}

#[tokio::test]
async fn connectors_travel_with_their_definition_switch_and_rules_and_never_a_secret() {
    let (state, _dir) = app_state("config-export-connectors");
    let (alpha, zeta) = library_with_connectors(&state).await;

    let document = export::build(&state.store, &selection(WorkspaceScope::All, true)).unwrap();
    let connectors = document
        .connectors
        .as_ref()
        .expect("connectors were asked for");
    // In name order, whatever the case and the order of creation.
    let names: Vec<&str> = connectors.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["Alpha", "zeta"]);

    let alpha_doc = &connectors[0];
    assert_eq!(alpha_doc.description.as_deref(), Some("Alpha's tools"));
    assert!(!alpha_doc.enabled);
    assert_eq!(
        alpha_doc.server,
        ConnectorServer::Local {
            command: "npx".to_string(),
            args: vec!["-y".to_string(), "@alpha/mcp".to_string()],
            env: BTreeMap::from([
                (
                    "ALPHA_KEY".to_string(),
                    ConnectorValue::Secret { set: false }
                ),
                (
                    "MODE".to_string(),
                    ConnectorValue::Plain {
                        text: "fast".to_string()
                    }
                ),
            ]),
            cwd: None,
        }
    );
    // The workspaces by their place in the document, `workspace-1` first as created, in the order the
    // rule names them.
    assert_eq!(
        alpha_doc.rules,
        vec![
            DocumentConnectorRule {
                workspaces: Some(vec![1, 0]),
                session_kinds: ExtensionSessionKinds::Project,
                agents: Some(vec![AgentId::CLAUDE]),
            },
            DocumentConnectorRule {
                workspaces: Some(vec![0]),
                session_kinds: ExtensionSessionKinds::Both,
                agents: None,
            },
            DocumentConnectorRule {
                workspaces: None,
                session_kinds: ExtensionSessionKinds::Hub,
                agents: Some(Vec::new()),
            },
        ]
    );

    let zeta_doc = &connectors[1];
    assert!(zeta_doc.enabled);
    assert_eq!(
        zeta_doc.server,
        ConnectorServer::Remote {
            url: "https://mcp.example.com/mcp".to_string(),
            transport: ConnectorTransport::StreamableHttp,
            headers: BTreeMap::from([
                (
                    "Authorization".to_string(),
                    ConnectorValue::Secret { set: false }
                ),
                (
                    "X-Env".to_string(),
                    ConnectorValue::Env {
                        text: "Bearer ${ZETA_TOKEN}".to_string()
                    }
                ),
                (
                    "X-Plain".to_string(),
                    ConnectorValue::Plain {
                        text: "${kept as is}".to_string()
                    }
                ),
            ]),
            // Whether it signs in with OAuth and its client id; its client secret only as a secret
            // still to be filled in.
            oauth: Some(ConnectorOAuth {
                client_id: Some("zeta-client".to_string()),
                client_secret: Some(ConnectorValue::Secret { set: false }),
            }),
        }
    );
    assert_eq!(
        zeta_doc.rules,
        vec![DocumentConnectorRule {
            workspaces: None,
            session_kinds: ExtensionSessionKinds::Both,
            agents: None,
        }]
    );

    // Nothing of a secret, a sign-in or an id is in the file.
    let text = serde_json::to_string(&document).unwrap();
    for absent in SECRET_VALUES.iter().copied().chain([
        SIGN_IN_REFERENCE,
        "signed_in",
        "sign_in",
        alpha.as_str(),
        zeta.as_str(),
    ]) {
        assert!(!text.contains(absent), "{absent:?} is in {text}");
    }
    assert!(!text.contains("\"set\":true"), "{text}");
}

#[tokio::test]
async fn a_workspace_the_document_does_not_carry_is_left_out_of_a_rule_and_a_rule_left_with_none_goes(
) {
    let (state, _dir) = app_state("config-export-connectors-one-workspace");
    library_with_connectors(&state).await;

    let one = export::build(
        &state.store,
        &selection(WorkspaceScope::One("workspace-2".to_string()), true),
    )
    .unwrap();
    assert_eq!(
        one.connectors.unwrap()[0].rules,
        vec![
            DocumentConnectorRule {
                workspaces: Some(vec![0]),
                session_kinds: ExtensionSessionKinds::Project,
                agents: Some(vec![AgentId::CLAUDE]),
            },
            DocumentConnectorRule {
                workspaces: None,
                session_kinds: ExtensionSessionKinds::Hub,
                agents: Some(Vec::new()),
            },
        ]
    );

    let none = export::build(&state.store, &selection(WorkspaceScope::None, true)).unwrap();
    assert!(none.workspaces.is_empty());
    assert_eq!(
        none.connectors.unwrap()[0].rules,
        vec![DocumentConnectorRule {
            workspaces: None,
            session_kinds: ExtensionSessionKinds::Hub,
            agents: Some(Vec::new()),
        }]
    );
}

#[tokio::test]
async fn connectors_are_written_only_when_asked_for_and_are_something_to_export() {
    let (state, _dir) = app_state("config-export-connectors-choice");
    library_with_connectors(&state).await;

    let without = serde_json::to_value(
        export::build(&state.store, &selection(WorkspaceScope::All, false)).unwrap(),
    )
    .unwrap();
    assert!(without.get("connectors").is_none(), "{without}");

    // Connectors alone are an export, and absent they are not asked for.
    let alone = Selection::from_request(
        None,
        Some(crate::protocol::ExportedWorkspaces::None),
        None,
        Some(Vec::<SettingsSection>::new()),
        None,
        Some(true),
        true,
    )
    .unwrap();
    assert!(alone.connectors);
    let unsaid = Selection::from_request(None, None, None, None, None, None, true).unwrap();
    assert!(!unsaid.connectors);
    let nothing = Selection::from_request(
        None,
        Some(crate::protocol::ExportedWorkspaces::None),
        None,
        Some(Vec::new()),
        None,
        Some(false),
        true,
    )
    .expect_err("nothing chosen");
    assert_eq!(code_of(&nothing), error_code::EXPORT_EMPTY);
}

/// What a plugin's MCP servers were given (values, a secret's reference, a sign-in) stays on the
/// machine with the plugin: an export writes the library's connectors and nothing of a plugin's
/// server settings, the plugin's id or its servers' names.
#[tokio::test]
async fn nothing_a_plugins_servers_were_given_is_in_an_export() {
    use crate::protocol::{ExtensionOrigin, ExtensionPackage, ExtensionVersion};
    use crate::store::{PluginServerChange, PluginServerGiven};

    let (state, _dir) = app_state("config-export-plugin-servers");
    library_with_connectors(&state).await;
    let package = ExtensionPackage {
        id: "plugin-id-for-export".to_string(),
        kind: ExtensionKind::Plugin,
        origin: ExtensionOrigin::Import,
        name: "plugin-name-for-export".to_string(),
        description: None,
        skills: Vec::new(),
        version: None,
        auto_update: false,
        enabled: true,
        servers: vec!["plugin-server-for-export".to_string()],
        disabled_skills: Vec::new(),
        disabled_servers: Vec::new(),
        created_at: 1,
        current_version: "v1".to_string(),
        connector: None,
        versions: vec![ExtensionVersion {
            id: "v1".to_string(),
            version: None,
            path: "/library/plugin".to_string(),
            installed_at: 1,
        }],
        marketplace: None,
        marketplace_name: None,
        connector_revision: None,
        connector_sign_in: None,
        connector_missing_variables: Vec::new(),
        overridden_by: Vec::new(),
        connection: None,
        plugin_servers: Vec::new(),
    };
    let definitions = BTreeMap::from([(
        "plugin-server-for-export".to_string(),
        ConnectorServer::Local {
            command: "plugin-command-for-export".to_string(),
            args: vec!["${PLUGIN_VARIABLE_FOR_EXPORT}".to_string()],
            env: BTreeMap::new(),
            cwd: None,
        },
    )]);
    state
        .store
        .insert_extension_with_servers(&package, &definitions)
        .unwrap();
    state
        .store
        .update_plugin_server(
            "plugin-id-for-export",
            "plugin-server-for-export",
            PluginServerChange {
                given: &PluginServerGiven {
                    variables: BTreeMap::from([(
                        "PLUGIN_VARIABLE_FOR_EXPORT".to_string(),
                        ConnectorValue::Plain {
                            text: "plugin-given-value-for-export".to_string(),
                        },
                    )]),
                    ..Default::default()
                },
                references: &[],
                base_revision: Some(0),
                sign_out: false,
            },
        )
        .unwrap();

    let document = export::build(&state.store, &selection(WorkspaceScope::All, true)).unwrap();
    let names: Vec<&str> = document
        .connectors
        .as_ref()
        .expect("connectors were asked for")
        .iter()
        .map(|connector| connector.name.as_str())
        .collect();
    assert_eq!(names, ["Alpha", "zeta"]);
    let text = serde_json::to_string(&document).unwrap();
    for absent in [
        "plugin-id-for-export",
        "plugin-name-for-export",
        "plugin-server-for-export",
        "plugin-command-for-export",
        "PLUGIN_VARIABLE_FOR_EXPORT",
        "plugin-given-value-for-export",
    ] {
        assert!(!text.contains(absent), "{absent:?} is in {text}");
    }
}

#[tokio::test]
async fn an_empty_library_exports_an_empty_list_when_asked_for() {
    let (state, _dir) = app_state("config-export-connectors-empty");
    let document = export::build(&state.store, &selection(WorkspaceScope::None, true)).unwrap();
    assert_eq!(document.connectors, Some(Vec::new()));
}

#[test]
fn an_import_sends_every_secret_as_one_not_set_and_counts_them() {
    let server = ConnectorServer::Remote {
        url: "https://x.test/mcp".to_string(),
        transport: ConnectorTransport::StreamableHttp,
        headers: BTreeMap::from([
            ("A".to_string(), ConnectorValue::Secret { set: true }),
            (
                "B".to_string(),
                ConnectorValue::Env {
                    text: "${B}".to_string(),
                },
            ),
        ]),
        oauth: Some(ConnectorOAuth {
            client_id: Some("id".to_string()),
            client_secret: Some(ConnectorValue::Secret { set: true }),
        }),
    };
    assert_eq!(secret_count(&server), 2);
    let unset = ConnectorValueInput::Secret {
        value: None,
        set: false,
    };
    assert_eq!(
        creation_input(server),
        ConnectorServerInput::Remote {
            url: "https://x.test/mcp".to_string(),
            transport: ConnectorTransport::StreamableHttp,
            headers: BTreeMap::from([
                ("A".to_string(), unset.clone()),
                (
                    "B".to_string(),
                    ConnectorValueInput::Env {
                        text: "${B}".to_string(),
                    },
                ),
            ]),
            oauth: Some(ConnectorOAuthInput {
                client_id: Some("id".to_string()),
                client_secret: Some(unset),
            }),
        }
    );
}

/// An OAuth client secret is exported as a secret that is not set whatever kind a hand-edited
/// document gives it, and a plain or `${VAR}` value of an environment variable or a header stays.
#[test]
fn an_oauth_client_secret_is_never_kept_as_text_whatever_kind_it_has() {
    use crate::protocol::{ConnectorOAuth, ConnectorServer, ConnectorValue};
    let plain = |text: &str| ConnectorValue::Plain { text: text.into() };
    let server = ConnectorServer::Remote {
        url: "https://x.test/mcp".into(),
        transport: ConnectorTransport::StreamableHttp,
        headers: BTreeMap::from([
            ("A".to_string(), plain("kept")),
            ("B".to_string(), ConnectorValue::Secret { set: true }),
        ]),
        oauth: Some(ConnectorOAuth {
            client_id: Some("id".into()),
            client_secret: Some(plain("leaked")),
        }),
    };
    let ConnectorServer::Remote { headers, oauth, .. } = without_secrets(server) else {
        panic!("a remote server");
    };
    assert_eq!(headers["A"], plain("kept"));
    assert_eq!(headers["B"], ConnectorValue::Secret { set: false });
    assert_eq!(
        oauth.unwrap().client_secret,
        Some(ConnectorValue::Secret { set: false })
    );
}
