//! A connector's requests end to end: created, edited, turned off and on, given rules, listed and
//! deleted; its definition checked; and the requests on versions and files refusing it.

use std::collections::BTreeMap;
use std::sync::Arc;

use super::*;
use crate::coordinator::handle;
use crate::protocol::{
    Code, ConnectorTransport, ExtensionRule, ExtensionSessionKinds, RequestBody, SessionKind,
};
use crate::test_support::{app_state, code_of};

/// The rules a connector's name, an environment variable's name, a header's name and a URL are
/// held to are the table `testdata/connector_field_cases.json`, which the desktop window's connector
/// editor (`packages/ui/src/settings/extensions/connectorDraft.ts`) and the iOS app's
/// (`apps/ios/Packages/OctoboardKit/Tests/OctoboardClientTests/ConnectorFieldCasesTests.swift`) run too.
#[test]
fn the_field_rules_are_the_shared_case_table() {
    let table: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../testdata/connector_field_cases.json"
    ))
    .unwrap();
    let reserved = table["reserved"].as_str().unwrap();
    let cases = |group: &str| -> Vec<(String, bool)> {
        table[group]
            .as_array()
            .unwrap()
            .iter()
            .map(|case| {
                (
                    case["text"].as_str().unwrap().to_string(),
                    case["accepted"].as_bool().unwrap(),
                )
            })
            .collect()
    };
    assert_eq!(reserved, crate::session_tools::catalogue::SERVER_KEY);
    for (text, accepted) in cases("names") {
        assert_eq!(checked_name(&text).is_ok(), accepted, "name {text:?}");
    }
    for (text, accepted) in cases("variable_names") {
        assert_eq!(is_variable_name(&text), accepted, "variable {text:?}");
    }
    for (text, accepted) in cases("header_names") {
        assert_eq!(is_header_name(&text), accepted, "header {text:?}");
    }
    for (text, accepted) in cases("urls") {
        assert_eq!(is_http_url(&text), accepted, "url {text:?}");
    }
}

fn local_server() -> ConnectorServerInput {
    ConnectorServerInput::Local {
        command: "  npx ".to_string(),
        args: vec!["-y".to_string(), "@acme/mcp".to_string()],
        env: BTreeMap::from([
            (
                "API_TOKEN".to_string(),
                ConnectorValueInput::Env {
                    text: "${ACME_TOKEN}".to_string(),
                },
            ),
            (
                "MODE".to_string(),
                ConnectorValueInput::Plain {
                    text: "${kept as is}".to_string(),
                },
            ),
        ]),
        cwd: Some("  ".to_string()),
    }
}

fn remote_server() -> ConnectorServerInput {
    ConnectorServerInput::Remote {
        url: " https://mcp.example.com/mcp ".to_string(),
        transport: ConnectorTransport::StreamableHttp,
        headers: BTreeMap::from([(
            "Authorization".to_string(),
            ConnectorValueInput::Env {
                text: "Bearer ${ACME_TOKEN}".to_string(),
            },
        )]),
        oauth: None,
    }
}

async fn create(
    state: &Arc<AppState>,
    name: &str,
    server: ConnectorServerInput,
) -> anyhow::Result<ExtensionPackage> {
    let reply = handle(
        state,
        Some("r".to_string()),
        RequestBody::CreateConnector {
            detect_oauth: false,
            name: name.to_string(),
            description: Some("  Acme's tools. ".to_string()),
            server,
        },
    )
    .await?;
    match reply {
        Some(Event::ConnectorCreated { extension, .. }) => Ok(extension),
        other => panic!("a create is answered with connector_created, not {other:?}"),
    }
}

async fn update(state: &Arc<AppState>, body: RequestBody) -> anyhow::Result<()> {
    let reply = handle(state, None, body).await?;
    assert!(reply.is_none(), "an update is answered with ack");
    Ok(())
}

async fn list(state: &Arc<AppState>) -> Vec<ExtensionPackage> {
    match handle(state, None, RequestBody::ListExtensions)
        .await
        .unwrap()
    {
        Some(Event::ExtensionList { extensions, .. }) => extensions,
        other => panic!("a list is answered with extension_list, not {other:?}"),
    }
}

/// The server the connector `id` holds, as the library records it.
fn created_server_of(state: &AppState, id: &str) -> Option<crate::protocol::ConnectorServer> {
    state.store.require_extension(id).unwrap().connector
}

fn announced(events: &mut tokio::sync::broadcast::Receiver<Event>) -> Vec<ExtensionPackage> {
    loop {
        match events.try_recv() {
            Ok(Event::ExtensionList { extensions, .. }) => return extensions,
            Ok(_) => continue,
            other => panic!("the library is announced, not {other:?}"),
        }
    }
}

#[tokio::test]
async fn a_connector_is_created_edited_switched_given_rules_listed_and_deleted() {
    let (state, _dir) = app_state("connectors-lifecycle");
    let mut events = state.subscribe();
    let created = create(&state, "acme", local_server()).await.unwrap();
    assert_eq!(created.kind, ExtensionKind::Connector);
    assert_eq!(created.origin, ExtensionOrigin::Created);
    assert_eq!(created.description.as_deref(), Some("Acme's tools."));
    assert!(created.enabled);
    assert!(created.versions.is_empty());
    assert!(created.current_version.is_empty());
    let Some(ConnectorServer::Local { command, cwd, .. }) = &created.connector else {
        panic!("a local server is kept, not {:?}", created.connector);
    };
    assert_eq!(command, "npx", "the command is trimmed");
    assert_eq!(*cwd, None, "a blank working directory is none");
    assert_eq!(announced(&mut events), vec![created.clone()]);
    assert_eq!(list(&state).await, vec![created.clone()]);

    // It is given the default rule, as an imported package is.
    let rules = state.store.extension_rules(&created.id).unwrap();
    assert_eq!(rules, crate::coordinator::extensions::default_rules());

    // Renamed, its description cleared and its server replaced.
    update(
        &state,
        RequestBody::UpdateConnector {
            extension: created.id.clone(),
            name: Some("acme-remote".to_string()),
            description: Some(None),
            server: Some(remote_server()),
            base_revision: None,
        },
    )
    .await
    .unwrap();
    let edited = announced(&mut events).remove(0);
    assert_eq!(edited.name, "acme-remote");
    assert_eq!(edited.description, None);
    assert_eq!(
        edited.connector,
        Some(ConnectorServer::Remote {
            url: "https://mcp.example.com/mcp".to_string(),
            transport: ConnectorTransport::StreamableHttp,
            headers: BTreeMap::from([(
                "Authorization".to_string(),
                ConnectorValue::Env {
                    text: "Bearer ${ACME_TOKEN}".to_string(),
                },
            )]),
            oauth: None,
        })
    );
    assert_eq!(edited.created_at, created.created_at);
    // A field left out is left alone.
    update(
        &state,
        RequestBody::UpdateConnector {
            extension: created.id.clone(),
            name: None,
            description: Some(Some("Remote tools.".to_string())),
            server: None,
            base_revision: None,
        },
    )
    .await
    .unwrap();
    let described = announced(&mut events).remove(0);
    assert_eq!(described.name, "acme-remote");
    assert_eq!(described.description.as_deref(), Some("Remote tools."));
    assert_eq!(described.connector, edited.connector);

    // Turned off and on through the package request.
    for enabled in [false, true] {
        update(
            &state,
            RequestBody::SetExtensionEnabled {
                extension: created.id.clone(),
                skill: None,
                server: None,
                enabled,
            },
        )
        .await
        .unwrap();
        assert_eq!(announced(&mut events)[0].enabled, enabled);
    }
    // A skill of it is no skill to turn off.
    let skill = handle(
        &state,
        None,
        RequestBody::SetExtensionEnabled {
            extension: created.id.clone(),
            skill: Some("x".to_string()),
            server: None,
            enabled: false,
        },
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&skill), error_code::UNKNOWN_EXTENSION);

    // Given rules of its own.
    let rule = ExtensionRule {
        workspace_ids: None,
        session_kinds: ExtensionSessionKinds::Project,
        agents: None,
    };
    match handle(
        &state,
        None,
        RequestBody::SetExtensionRules {
            extension: created.id.clone(),
            rules: vec![rule.clone()],
            base_revision: None,
        },
    )
    .await
    .unwrap()
    {
        Some(Event::ExtensionRules { rules, .. }) => assert_eq!(rules, vec![rule.clone()]),
        other => panic!("new rules are answered with extension_rules, not {other:?}"),
    }
    assert_eq!(state.store.extension_rules(&created.id).unwrap(), [rule]);

    // A launch its rules match is given it, with its server, though it has no stored version.
    let agent = crate::protocol::AgentId::from_wire_name("claude").unwrap();
    let given = state
        .store
        .resolve_extensions("workspace", SessionKind::Project, agent)
        .unwrap();
    assert_eq!(given.len(), 1);
    assert_eq!(given[0].id, created.id);
    assert_eq!(given[0].kind, ExtensionKind::Connector);
    assert_eq!(given[0].connector, created_server_of(&state, &created.id));
    assert!(state
        .store
        .resolve_extensions("workspace", SessionKind::Hub, agent)
        .unwrap()
        .is_empty());

    // Deleted, with its rules.
    update(
        &state,
        RequestBody::DeleteExtension {
            extension: created.id.clone(),
        },
    )
    .await
    .unwrap();
    assert!(announced(&mut events).is_empty());
    assert!(list(&state).await.is_empty());
    let gone = state.store.extension_rules(&created.id).unwrap_err();
    assert_eq!(code_of(&gone.into()), error_code::UNKNOWN_EXTENSION);
}

#[tokio::test]
async fn a_connectors_name_is_unique_among_connectors_and_never_octoboard() {
    let (state, _dir) = app_state("connectors-names");
    let first = create(&state, "Acme", local_server()).await.unwrap();
    let refused = |result: anyhow::Result<ExtensionPackage>| code_of(&result.unwrap_err());
    assert_eq!(
        refused(create(&state, "acme", remote_server()).await),
        error_code::EXTENSION_NAME_TAKEN
    );
    for name in [
        "octoboard",
        "OctoBoard",
        "has space",
        "dot.ted",
        "",
        &"a".repeat(65),
    ] {
        assert_eq!(
            refused(create(&state, name, local_server()).await),
            error_code::CONNECTOR_INVALID,
            "{name:?}"
        );
    }
    let second = create(&state, "other_one-2", local_server()).await.unwrap();
    // A rename onto another connector's name is refused; onto its own, in another case, is not.
    let rename = |name: &str| RequestBody::UpdateConnector {
        extension: second.id.clone(),
        name: Some(name.to_string()),
        description: None,
        server: None,
        base_revision: None,
    };
    let clash = handle(&state, None, rename("ACME")).await.unwrap_err();
    assert_eq!(code_of(&clash), error_code::EXTENSION_NAME_TAKEN);
    assert_eq!(crate::test_support::param_of(&clash, "kind"), "connector");
    update(&state, rename("Other_One-2")).await.unwrap();
    let names: Vec<String> = list(&state).await.into_iter().map(|p| p.name).collect();
    assert_eq!(names, ["Acme", "Other_One-2"]);

    let unknown = handle(
        &state,
        None,
        RequestBody::UpdateConnector {
            extension: "nope".to_string(),
            name: None,
            description: None,
            server: None,
            base_revision: None,
        },
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&unknown), error_code::UNKNOWN_EXTENSION);
    assert_eq!(list(&state).await[0].id, first.id);
}

#[tokio::test]
async fn the_requests_on_versions_and_files_refuse_a_connector() {
    let (state, _dir) = app_state("connectors-no-versions");
    let connector = create(&state, "acme", local_server()).await.unwrap();
    let id = connector.id.clone();
    let cases: Vec<(RequestBody, Code)> = vec![
        (
            RequestBody::InstallExtensionUpdate {
                extension: id.clone(),
            },
            error_code::EXTENSION_NOT_UPDATABLE,
        ),
        (
            RequestBody::SetExtensionAutoUpdate {
                extension: id.clone(),
                auto_update: true,
            },
            error_code::EXTENSION_NOT_UPDATABLE,
        ),
        (
            RequestBody::ListExtensionFiles {
                extension: id.clone(),
            },
            error_code::UNKNOWN_EXTENSION,
        ),
        (
            RequestBody::ReadExtensionFile {
                extension: id.clone(),
                path: "SKILL.md".to_string(),
            },
            error_code::UNKNOWN_EXTENSION,
        ),
    ];
    for (body, code) in cases {
        let described = format!("{body:?}");
        let err = handle(&state, None, body).await.unwrap_err();
        assert_eq!(code_of(&err), code, "{described}");
    }
    assert_eq!(list(&state).await, vec![connector]);
}

/// A server breaking a rule is refused naming the field; a valid one is kept, trimmed.
#[test]
fn a_server_is_checked_field_by_field() {
    let local = |command: &str, args: Vec<String>, env: &[(&str, &str)], cwd: Option<&str>| {
        ConnectorServerInput::Local {
            command: command.to_string(),
            args,
            env: env
                .iter()
                .map(|(name, text)| {
                    (
                        name.to_string(),
                        ConnectorValueInput::Plain {
                            text: text.to_string(),
                        },
                    )
                })
                .collect(),
            cwd: cwd.map(str::to_string),
        }
    };
    let remote = |url: &str, headers: &[(&str, &str)]| ConnectorServerInput::Remote {
        url: url.to_string(),
        transport: ConnectorTransport::Sse,
        headers: headers
            .iter()
            .map(|(name, text)| {
                (
                    name.to_string(),
                    ConnectorValueInput::Env {
                        text: text.to_string(),
                    },
                )
            })
            .collect(),
        oauth: None,
    };
    let field_of = |server: ConnectorServerInput| {
        let err = checked_server(server).unwrap_err();
        let coded = err.downcast_ref::<CodedError>().expect("a coded refusal");
        (coded.code, coded.params.get("field").cloned())
    };
    let invalid = |field: &str| (error_code::CONNECTOR_INVALID, Some(field.to_string()));
    assert_eq!(field_of(local(" ", vec![], &[], None)), invalid("command"));
    assert_eq!(
        field_of(local("run", vec!["a\0b".to_string()], &[], None)),
        invalid("args")
    );
    assert_eq!(
        field_of(local(
            "run",
            vec![String::new(); CONNECTOR_MAX_ENTRIES + 1],
            &[],
            None
        )),
        invalid("args")
    );
    for name in ["1ABC", "A-B", "", "A B"] {
        assert_eq!(
            field_of(local("run", vec![], &[(name, "v")], None)),
            invalid("env"),
            "{name:?}"
        );
    }
    assert_eq!(
        field_of(local(
            "run",
            vec![],
            &[("A", &"x".repeat(CONNECTOR_MAX_TEXT_CHARS + 1))],
            None
        )),
        invalid("env")
    );
    assert_eq!(
        field_of(local("run", vec![], &[], Some("relative/dir"))).0,
        error_code::PATH_NOT_ABSOLUTE
    );
    for url in [
        "ftp://x",
        "https://",
        "https:///path",
        "example.com",
        "https://a b",
    ] {
        assert_eq!(field_of(remote(url, &[])), invalid("url"), "{url:?}");
    }
    for name in ["Bad Header", "", "a:b"] {
        assert_eq!(
            field_of(remote("https://x.test", &[(name, "v")])),
            invalid("headers"),
            "{name:?}"
        );
    }

    let kept = checked_server(local(
        " run ",
        vec![" spaced ".to_string()],
        &[("_A1", "v")],
        None,
    ))
    .unwrap();
    assert_eq!(
        kept,
        local("run", vec![" spaced ".to_string()], &[("_A1", "v")], None)
    );
    #[cfg(unix)]
    assert_eq!(
        checked_server(local("run", vec![], &[], Some(" /srv/tools/../mcp "))).unwrap(),
        local("run", vec![], &[], Some("/srv/mcp"))
    );
    assert_eq!(
        checked_server(remote(" HTTP://x.test/sse ", &[("X-Api-Key", "${K}")])).unwrap(),
        remote("HTTP://x.test/sse", &[("X-Api-Key", "${K}")])
    );
}

/// A header value holding a control character other than a tab is refused, plain, env or secret,
/// naming the field; a tab passes.
#[test]
fn a_header_value_with_a_control_character_is_refused() {
    let with = |value: ConnectorValueInput| ConnectorServerInput::Remote {
        url: "https://x.test/mcp".to_string(),
        transport: ConnectorTransport::StreamableHttp,
        headers: BTreeMap::from([("X-Key".to_string(), value)]),
        oauth: None,
    };
    for text in ["abc\n", "a\rb", "a\u{7f}", "a\u{1}"] {
        for value in [
            ConnectorValueInput::Plain {
                text: text.to_string(),
            },
            ConnectorValueInput::Env {
                text: text.to_string(),
            },
            ConnectorValueInput::Secret {
                value: Some(text.to_string()),
                set: true,
            },
        ] {
            let err = checked_server(with(value)).unwrap_err();
            let coded = err.downcast_ref::<CodedError>().expect("a coded refusal");
            assert_eq!(coded.code, error_code::CONNECTOR_INVALID, "{text:?}");
            assert_eq!(
                coded.params.get("field").map(String::as_str),
                Some("headers")
            );
        }
    }
    assert!(checked_server(with(ConnectorValueInput::Plain {
        text: "a\tb".to_string()
    }))
    .is_ok());
}

fn secret(value: &str) -> ConnectorValueInput {
    ConnectorValueInput::Secret {
        value: Some(value.to_string()),
        set: false,
    }
}

fn secret_kept() -> ConnectorValueInput {
    ConnectorValueInput::Secret {
        value: None,
        set: true,
    }
}

fn secret_server(env: Vec<(&str, ConnectorValueInput)>) -> ConnectorServerInput {
    ConnectorServerInput::Local {
        command: "npx".to_string(),
        args: Vec::new(),
        env: env
            .into_iter()
            .map(|(name, value)| (name.to_string(), value))
            .collect(),
        cwd: None,
    }
}

fn update_server(id: &str, server: ConnectorServerInput) -> RequestBody {
    RequestBody::UpdateConnector {
        extension: id.to_string(),
        name: None,
        description: None,
        server: Some(server),
        base_revision: None,
    }
}

/// Every value of every table of the database at `path`, as text, to look for a secret's value in.
fn database_text(path: &std::path::Path) -> String {
    let conn = rusqlite::Connection::open(path).unwrap();
    let tables: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    let mut text = String::new();
    for table in tables {
        let mut statement = conn.prepare(&format!("SELECT * FROM \"{table}\"")).unwrap();
        let columns = statement.column_count();
        let mut rows = statement.query([]).unwrap();
        while let Some(row) = rows.next().unwrap() {
            for column in 0..columns {
                if let Ok(rusqlite::types::ValueRef::Text(bytes)) = row.get_ref(column) {
                    text.push_str(&String::from_utf8_lossy(bytes));
                    text.push('\n');
                }
            }
        }
    }
    text
}

fn resolve(state: &AppState, id: &str, name: &str) -> anyhow::Result<String> {
    secrets::resolve(
        &state.store,
        &state.secrets,
        id,
        ConnectorSecretField::Env,
        name,
    )
}

/// A secret is kept in the credential store under a reference, read back through it, replaced,
/// kept, cleared and removed with its connector; the database and the wire never hold its value.
#[tokio::test]
async fn a_secret_is_kept_by_reference_replaced_cleared_and_removed_with_its_connector() {
    let (state, dir) = app_state("connectors-secrets");
    let db = dir.join("octoboard.db");
    let mut events = state.subscribe();
    let created = create(
        &state,
        "acme",
        secret_server(vec![
            ("TOKEN", secret("first-s3cret")),
            (
                "MODE",
                ConnectorValueInput::Plain {
                    text: "fast".to_string(),
                },
            ),
        ]),
    )
    .await
    .unwrap();
    let id = created.id.clone();
    let Some(ConnectorServer::Local { env, .. }) = &created.connector else {
        panic!("a local server, not {:?}", created.connector);
    };
    assert_eq!(env["TOKEN"], ConnectorValue::Secret { set: true });
    let wire = serde_json::to_string(&announced(&mut events)).unwrap();
    assert!(!wire.contains("first-s3cret"), "{wire}");

    // Kept under a reference the database records; the store holds the value, the database not.
    let references = state.store.connector_secret_references(&id).unwrap();
    assert_eq!(references.len(), 1);
    let first = references[0].reference.clone();
    assert_eq!(
        state.secrets.memory().items(),
        BTreeMap::from([(first.clone(), "first-s3cret".to_string())])
    );
    assert!(database_text(&db).contains(&first));
    assert!(!database_text(&db).contains("first-s3cret"));
    assert_eq!(resolve(&state, &id, "TOKEN").unwrap(), "first-s3cret");
    assert_eq!(
        code_of(&resolve(&state, &id, "MODE").unwrap_err()),
        error_code::CONNECTOR_SECRET_FAILED
    );

    // Replaced: a new item under a new reference, the old one removed.
    update(
        &state,
        update_server(&id, secret_server(vec![("TOKEN", secret("second-s3cret"))])),
    )
    .await
    .unwrap();
    let wire = serde_json::to_string(&announced(&mut events)).unwrap();
    assert!(!wire.contains("second-s3cret"), "{wire}");
    let second = state.store.connector_secret_references(&id).unwrap()[0]
        .reference
        .clone();
    assert_ne!(second, first);
    assert_eq!(
        state.secrets.memory().items(),
        BTreeMap::from([(second.clone(), "second-s3cret".to_string())])
    );
    assert_eq!(resolve(&state, &id, "TOKEN").unwrap(), "second-s3cret");
    assert!(!database_text(&db).contains("second-s3cret"));

    // Sent back as read, it is kept as it is; a rename alone keeps it too.
    update(
        &state,
        update_server(
            &id,
            secret_server(vec![("TOKEN", secret_kept()), ("OTHER", secret("o"))]),
        ),
    )
    .await
    .unwrap();
    update(
        &state,
        RequestBody::UpdateConnector {
            extension: id.clone(),
            name: Some("acme-2".to_string()),
            description: None,
            server: None,
            base_revision: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(resolve(&state, &id, "TOKEN").unwrap(), "second-s3cret");
    assert_eq!(resolve(&state, &id, "OTHER").unwrap(), "o");
    assert_eq!(state.secrets.memory().items().len(), 2);

    // Cleared, and an entry dropped: both items removed, the entry left a secret not set.
    update(
        &state,
        update_server(
            &id,
            secret_server(vec![(
                "TOKEN",
                ConnectorValueInput::Secret {
                    value: None,
                    set: false,
                },
            )]),
        ),
    )
    .await
    .unwrap();
    let cleared = list(&state).await.remove(0);
    let Some(ConnectorServer::Local { env, .. }) = &cleared.connector else {
        panic!("a local server, not {:?}", cleared.connector);
    };
    assert_eq!(
        *env,
        BTreeMap::from([("TOKEN".to_string(), ConnectorValue::Secret { set: false })])
    );
    assert!(state.secrets.memory().items().is_empty());
    assert!(state
        .store
        .connector_secret_references(&id)
        .unwrap()
        .is_empty());
    assert_eq!(
        code_of(&resolve(&state, &id, "TOKEN").unwrap_err()),
        error_code::CONNECTOR_SECRET_FAILED
    );
    // A secret that is not set has nothing to keep.
    let refused = handle(
        &state,
        None,
        update_server(&id, secret_server(vec![("TOKEN", secret_kept())])),
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&refused), error_code::CONNECTOR_INVALID);

    // Set again, then removed with its connector.
    update(
        &state,
        update_server(&id, secret_server(vec![("TOKEN", secret("third"))])),
    )
    .await
    .unwrap();
    assert_eq!(state.secrets.memory().items().len(), 1);
    update(
        &state,
        RequestBody::DeleteExtension {
            extension: id.clone(),
        },
    )
    .await
    .unwrap();
    assert!(state.secrets.memory().items().is_empty());
    assert!(state
        .store
        .connector_secret_references(&id)
        .unwrap()
        .is_empty());
}

/// A secret that neither the credential store nor the secrets file keeps refuses the request and
/// leaves the connector as it was, with no item behind; a blank secret is refused before the store
/// is asked. A store that refuses alone has the secret kept in the file instead.
#[tokio::test]
async fn a_secret_the_store_does_not_keep_changes_nothing() {
    let (state, dir) = app_state("connectors-secret-refused");
    std::fs::write(crate::paths::secrets_path_in(&dir), "not json").unwrap();
    state.secrets.memory().fail(true);
    let refused = create(&state, "acme", secret_server(vec![("TOKEN", secret("x"))]))
        .await
        .unwrap_err();
    assert_eq!(code_of(&refused), error_code::CONNECTOR_SECRET_FILE_FAILED);
    assert!(list(&state).await.is_empty());

    state.secrets.memory().fail(false);
    std::fs::remove_file(crate::paths::secrets_path_in(&dir)).unwrap();
    let created = create(
        &state,
        "acme",
        secret_server(vec![("TOKEN", secret("kept"))]),
    )
    .await
    .unwrap();
    state.secrets.memory().fail(true);
    std::fs::write(crate::paths::secrets_path_in(&dir), "not json").unwrap();
    let refused = handle(
        &state,
        None,
        update_server(&created.id, secret_server(vec![("TOKEN", secret("new"))])),
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&refused), error_code::CONNECTOR_SECRET_FILE_FAILED);
    state.secrets.memory().fail(false);
    std::fs::remove_file(crate::paths::secrets_path_in(&dir)).unwrap();
    assert_eq!(resolve(&state, &created.id, "TOKEN").unwrap(), "kept");
    assert_eq!(state.secrets.memory().items().len(), 1);

    let blank = create(
        &state,
        "other",
        secret_server(vec![("TOKEN", secret("  "))]),
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&blank), error_code::CONNECTOR_INVALID);
    assert_eq!(state.secrets.memory().items().len(), 1);
}

/// A launch reads its connectors' secrets from the credential store: a connector whose secrets
/// are all read keeps them for its launch, and one whose secret is not set, or that the store
/// cannot give, is left out of it.
#[tokio::test]
async fn a_launch_reads_the_connectors_secrets_and_leaves_out_one_it_cannot() {
    use crate::extensions::launch::LaunchExtensions;
    use crate::store::ResolvedExtension;
    let (state, _dir) = app_state("connectors-secret-launch");
    let read = create(
        &state,
        "read",
        secret_server(vec![("TOKEN", secret("given"))]),
    )
    .await
    .unwrap();
    let unset = create(
        &state,
        "unset",
        secret_server(vec![(
            "TOKEN",
            ConnectorValueInput::Secret {
                value: None,
                set: false,
            },
        )]),
    )
    .await
    .unwrap();
    let resolved: Vec<ResolvedExtension> = [&read, &unset]
        .into_iter()
        .map(|package| ResolvedExtension {
            id: package.id.clone(),
            kind: ExtensionKind::Connector,
            name: package.name.clone(),
            description: None,
            version_id: String::new(),
            dir: std::path::PathBuf::new(),
            disabled_skills: Vec::new(),
            disabled_servers: Vec::new(),
            connector: package.connector.clone(),
            plugin_servers: Default::default(),
        })
        .collect();

    let mut gathered = LaunchExtensions::gather(&resolved);
    gathered.resolve_connector_secrets(&resolved, &state.store, &state.secrets);
    assert_eq!(gathered.connectors.keys().collect::<Vec<_>>(), ["read"]);
    assert_eq!(
        gathered
            .connector_secrets
            .get("read", ConnectorSecretField::Env, "TOKEN"),
        Some("given")
    );
    assert!(!format!("{gathered:?}").contains("given"));

    // A store that cannot be read leaves every connector with a secret out.
    state.secrets.memory().fail(true);
    let mut gathered = LaunchExtensions::gather(&resolved);
    gathered.resolve_connector_secrets(&resolved, &state.store, &state.secrets);
    assert!(gathered.connectors.is_empty());
    assert_eq!(
        gathered
            .connector_secrets
            .get("read", ConnectorSecretField::Env, "TOKEN"),
        None
    );
}
