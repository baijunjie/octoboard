//! Configuring a plugin's MCP servers: values given and kept in the credential store, what a new
//! version keeps, the marks a listing carries, and the address a sign-in is bound to.

use super::*;
use crate::protocol::{
    AddressChangedThrough, ConnectionCheck, ConnectionResult, ConnectorSignInState,
    ExtensionOrigin, ExtensionVersion, SignInExpiry,
};
use crate::state::connection_checks::Test;
use crate::test_support::app_state;

fn definitions() -> BTreeMap<String, ConnectorServer> {
    BTreeMap::from([
        (
            "docs".to_string(),
            ConnectorServer::Remote {
                url: "https://${HOST}/mcp".to_string(),
                transport: ConnectorTransport::StreamableHttp,
                headers: BTreeMap::new(),
                oauth: None,
            },
        ),
        (
            "tool".to_string(),
            ConnectorServer::Local {
                command: "tool".to_string(),
                args: vec!["--key".to_string(), "${KEY}".to_string()],
                env: BTreeMap::new(),
                cwd: None,
            },
        ),
    ])
}

fn plugin(state: &AppState) -> ExtensionPackage {
    let package = ExtensionPackage {
        id: "p".to_string(),
        kind: ExtensionKind::Plugin,
        origin: ExtensionOrigin::Import,
        name: "p".to_string(),
        description: None,
        skills: Vec::new(),
        version: None,
        auto_update: false,
        enabled: true,
        servers: vec!["docs".to_string(), "tool".to_string()],
        disabled_skills: Vec::new(),
        disabled_servers: Vec::new(),
        created_at: 1,
        current_version: "p-v1".to_string(),
        connector: None,
        versions: vec![ExtensionVersion {
            id: "p-v1".to_string(),
            version: None,
            path: "/library/p".to_string(),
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
    state
        .store
        .insert_extension_with_servers(&package, &definitions())
        .unwrap();
    package
}

fn plain(text: &str) -> ConnectorValueInput {
    ConnectorValueInput::Plain {
        text: text.to_string(),
    }
}

fn secret(value: &str) -> ConnectorValueInput {
    ConnectorValueInput::Secret {
        value: Some(value.to_string()),
        set: true,
    }
}

fn server_of(state: &AppState, name: &str) -> crate::protocol::PluginServer {
    state
        .store
        .require_extension("p")
        .unwrap()
        .plugin_servers
        .into_iter()
        .find(|server| server.name == name)
        .unwrap()
}

/// A value given is kept (a secret in the credential store, only as set in the record), replaces
/// the server's earlier values whole, is guarded by the revision, and is refused where the server
/// cannot take it.
#[tokio::test]
async fn values_are_given_kept_and_checked_against_the_definition() {
    let (state, _dir) = app_state("plugin-server-update");
    plugin(&state);
    update(
        &state,
        "p".to_string(),
        "tool".to_string(),
        Some(Some(BTreeMap::from([
            ("KEY".to_string(), secret("s3cret")),
            ("REGION".to_string(), plain("eu")),
        ]))),
        None,
        None,
        None,
        Some(0),
    )
    .await
    .unwrap();
    let given = server_of(&state, "tool");
    assert_eq!(given.revision, 1);
    assert_eq!(given.variables["KEY"], ConnectorValue::Secret { set: true });
    assert_eq!(state.secrets.memory().items().len(), 1);

    let stale = update(
        &state,
        "p".to_string(),
        "tool".to_string(),
        Some(None),
        None,
        None,
        None,
        Some(0),
    )
    .await
    .unwrap_err();
    assert_eq!(
        CodedError::of(&stale).code,
        error_code::PLUGIN_SERVER_CHANGED
    );

    // The whole replaced: the secret left out is removed from the store.
    update(
        &state,
        "p".to_string(),
        "tool".to_string(),
        Some(Some(BTreeMap::from([("REGION".to_string(), plain("us"))]))),
        None,
        None,
        None,
        Some(1),
    )
    .await
    .unwrap();
    assert!(state.secrets.memory().items().is_empty());

    for (server, env, headers, oauth, field) in [
        (
            "tool",
            None,
            Some(Some(BTreeMap::from([("X-A".to_string(), plain("1"))]))),
            None,
            "headers",
        ),
        (
            "docs",
            Some(Some(BTreeMap::from([("A".to_string(), plain("1"))]))),
            None,
            None,
            "env",
        ),
        (
            "tool",
            None,
            None,
            Some(Some(ConnectorOAuthInput::default())),
            "oauth",
        ),
    ] {
        let refused = update(
            &state,
            "p".to_string(),
            server.to_string(),
            None,
            env,
            headers,
            oauth,
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(
            CodedError::of(&refused).code,
            error_code::CONNECTOR_INVALID,
            "{field}"
        );
    }
    let unknown = update(
        &state,
        "p".to_string(),
        "nothing".to_string(),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap_err();
    assert_eq!(CodedError::of(&unknown).code, error_code::UNKNOWN_EXTENSION);
}

/// A header value given to a plugin's remote server holding a control character other than a tab is
/// refused, plain, env or secret, naming the headers and leaving the server as it was; a tab passes.
#[tokio::test]
async fn a_header_value_with_a_control_character_is_refused() {
    let (state, _dir) = app_state("plugin-server-header-control");
    plugin(&state);
    let give = |value: ConnectorValueInput| {
        let state = state.clone();
        async move {
            update(
                &state,
                "p".to_string(),
                "docs".to_string(),
                None,
                None,
                Some(Some(BTreeMap::from([("X-Key".to_string(), value)]))),
                None,
                None,
            )
            .await
        }
    };
    for text in ["abc\n", "a\rb", "a\u{7f}", "a\u{1}"] {
        for value in [
            plain(text),
            ConnectorValueInput::Env {
                text: text.to_string(),
            },
            secret(text),
        ] {
            let refused = give(value).await.unwrap_err();
            let coded = CodedError::of(&refused);
            assert_eq!(coded.code, error_code::CONNECTOR_INVALID, "{text:?}");
            assert_eq!(
                coded.params.get("field").map(String::as_str),
                Some("headers"),
                "{text:?}"
            );
        }
    }
    assert_eq!(server_of(&state, "docs").revision, 0);
    assert!(state.secrets.memory().items().is_empty());
    give(plain("a\tb")).await.unwrap();
    assert_eq!(server_of(&state, "docs").revision, 1);
}

/// A listing marks the variables a definition names and the ones a launch would find missing,
/// judged against the environment as last captured; a connector's references are marked too.
#[tokio::test]
async fn a_listing_marks_the_variables_nothing_fills() {
    let (state, _dir) = app_state("plugin-server-marks");
    plugin(&state);
    let env = HashMap::from([("HOST".to_string(), "x.test".to_string())]);
    let listed = crate::coordinator::extensions::served_with(
        &state,
        state.store.list_extensions().unwrap(),
        Some(&env),
    );
    let tool = &listed[0].plugin_servers[1];
    assert_eq!(tool.named_variables.len(), 1);
    assert_eq!(tool.missing_variables, ["KEY"]);
    assert!(listed[0].plugin_servers[0].missing_variables.is_empty());
    let without = crate::coordinator::extensions::served_with(
        &state,
        state.store.list_extensions().unwrap(),
        None,
    );
    assert!(without[0].plugin_servers[1].missing_variables.is_empty());
}

/// A connector's references that nothing fills are marked in the listing, judged against the
/// environment as last captured: a variable with a default, or one the environment holds, is not.
#[tokio::test]
async fn a_listing_marks_the_variables_a_connector_names_that_nothing_fills() {
    let (state, _dir) = app_state("connector-marks");
    let mut connector = plugin(&state);
    connector.kind = ExtensionKind::Connector;
    connector.connector = Some(ConnectorServer::Local {
        command: "tool".to_string(),
        args: Vec::new(),
        env: BTreeMap::from([
            (
                "A".to_string(),
                ConnectorValue::Env {
                    text: "${ONE}-${TWO:-x}".to_string(),
                },
            ),
            (
                "B".to_string(),
                ConnectorValue::Env {
                    text: "${SET}-${ONE}".to_string(),
                },
            ),
            (
                "C".to_string(),
                ConnectorValue::Plain {
                    text: "${PLAIN}".to_string(),
                },
            ),
        ]),
        cwd: None,
    });
    let env = HashMap::from([("SET".to_string(), "1".to_string())]);
    let mut listed = vec![connector.clone()];
    mark(&mut listed, Some(&env));
    assert_eq!(listed[0].connector_missing_variables, ["ONE"]);
    let mut listed = vec![connector];
    mark(&mut listed, None);
    assert!(listed[0].connector_missing_variables.is_empty());
}

/// A change to a server's configuration outdates the connection test that already read it: a
/// request made before the change joins that test, one made after waits for it to end instead, and
/// its result is not kept as the server's latest.
#[tokio::test]
async fn a_change_to_a_server_outdates_the_connection_test_that_read_it() {
    let (state, _dir) = app_state("plugin-server-outdates-test");
    plugin(&state);
    let key = crate::extensions::oauth::target_key("p", Some("tool"));
    let Test::Started(running) = state.begin_connection_test(&key) else {
        panic!("no test is running");
    };
    running.reads_now();
    assert!(matches!(state.begin_connection_test(&key), Test::Joined(_)));

    update(
        &state,
        "p".to_string(),
        "tool".to_string(),
        Some(Some(BTreeMap::from([("KEY".to_string(), plain("k"))]))),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();

    assert!(matches!(
        state.begin_connection_test(&key),
        Test::Outdated(_)
    ));
    state.finish_connection_test(
        running,
        &ConnectionCheck {
            result: ConnectionResult::Failed,
            tools: None,
            reason: None,
            failure: None,
            status: None,
            exit_code: None,
            message: None,
            at: 1,
        },
    );
    assert!(state.connection_check(&key).is_none());
    assert!(matches!(
        state.begin_connection_test(&key),
        Test::Started(_)
    ));
}

/// Deleting a plugin takes what was given to its servers with it: the secrets from the credential
/// store, the records and the connection test results kept for its servers.
#[tokio::test]
async fn deleting_a_plugin_takes_its_servers_secrets_records_and_test_results_with_it() {
    let (state, _dir) = app_state("plugin-server-delete");
    plugin(&state);
    update(
        &state,
        "p".to_string(),
        "tool".to_string(),
        Some(Some(BTreeMap::from([(
            "KEY".to_string(),
            secret("s3cret"),
        )]))),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    let key = crate::extensions::oauth::target_key("p", Some("tool"));
    let Test::Started(started) = state.begin_connection_test(&key) else {
        panic!("no test is running");
    };
    state.finish_connection_test(
        started,
        &ConnectionCheck {
            result: ConnectionResult::Connected,
            tools: Some(1),
            reason: None,
            failure: None,
            status: None,
            exit_code: None,
            message: None,
            at: 1,
        },
    );
    assert_eq!(state.secrets.memory().items().len(), 1);
    assert!(state.connection_check(&key).is_some());

    crate::coordinator::extensions::delete(&state, "p".to_string())
        .await
        .unwrap();
    assert!(state.secrets.memory().items().is_empty());
    assert!(state.connection_check(&key).is_none());
    assert!(state
        .store
        .plugin_server_given("p", "tool")
        .unwrap()
        .is_none());
    assert!(state
        .store
        .plugins_with_stored_secrets()
        .unwrap()
        .is_empty());
}

/// Deleting a plugin while a test of one of its servers runs keeps no result of that test: the
/// server is gone, so the result would stand for nothing.
#[tokio::test]
async fn deleting_a_plugin_while_its_server_is_tested_keeps_no_result_of_the_test() {
    let (state, _dir) = app_state("plugin-server-delete-tested");
    plugin(&state);
    let key = crate::extensions::oauth::target_key("p", Some("tool"));
    let Test::Started(running) = state.begin_connection_test(&key) else {
        panic!("no test is running");
    };

    crate::coordinator::extensions::delete(&state, "p".to_string())
        .await
        .unwrap();
    state.finish_connection_test(
        running,
        &ConnectionCheck {
            result: ConnectionResult::Connected,
            tools: Some(1),
            reason: None,
            failure: None,
            status: None,
            exit_code: None,
            message: None,
            at: 1,
        },
    );
    assert!(state.connection_check(&key).is_none());
}

/// A listing says which agents kept their own server in place of a library server of the name; a
/// plugin's server is not marked where a connector of its name wins over it, and only the
/// connector is.
#[tokio::test]
async fn a_listing_says_which_agents_kept_their_own_server_of_a_library_servers_name() {
    use crate::protocol::{AgentId, ServerOverriddenBy, ServerOverrideSource};

    let (state, dir) = app_state("server-overridden-by");
    plugin(&state);
    let mut connector = state.store.list_extensions().unwrap().remove(0);
    connector.id = "c".to_string();
    connector.kind = ExtensionKind::Connector;
    connector.name = "tool".to_string();
    connector.plugin_servers.clear();
    let config_home = dir.join("account");
    let cwd = dir.join("project");
    std::fs::create_dir_all(&config_home).unwrap();
    std::fs::create_dir_all(&cwd).unwrap();
    let config = config_home.join("config.toml");
    std::fs::write(
        &config,
        "[mcp_servers.docs]\ncommand = \"docs\"\n[mcp_servers.tool]\ncommand = \"tool\"\n",
    )
    .unwrap();
    state.record_server_overrides(
        AgentId::CODEX,
        None,
        None,
        Some(crate::adapter::ServerOverrideCheck {
            config_home,
            cwd,
            names: vec!["docs".to_string(), "tool".to_string()],
        }),
    );
    let by = ServerOverriddenBy {
        agent: AgentId::CODEX,
        account: None,
        source: ServerOverrideSource::AccountConfig,
        project: None,
    };
    let mut listed = state.store.list_extensions().unwrap();
    listed.push(connector.clone());
    let refresh = || {
        state
            .refresh_server_overrides(|agent, check| {
                crate::adapter::provider(agent).overridden_servers(check)
            })
            .unwrap()
    };
    assert!(refresh());
    let with_collision = crate::coordinator::extensions::served_with(&state, listed.clone(), None);
    let (plugin, connector) = (&with_collision[0], &with_collision[1]);
    assert_eq!(
        plugin.plugin_servers[0].overridden_by,
        std::slice::from_ref(&by)
    );
    assert!(
        plugin.plugin_servers[1].overridden_by.is_empty(),
        "the connector of the name wins over it"
    );
    assert_eq!(connector.overridden_by, std::slice::from_ref(&by));
    assert!(plugin.overridden_by.is_empty());

    std::fs::write(&config, "[mcp_servers.docs]\ncommand = \"docs\"\n").unwrap();
    assert!(refresh());
    let after_edit = crate::coordinator::extensions::served_with(&state, listed, None);
    assert_eq!(after_edit[0].plugin_servers[0].overridden_by, [by]);
    assert!(after_edit[1].overridden_by.is_empty());
}

/// A sign-in is for one address: once a value given to a variable moves it, the tokens are removed
/// and the sign-in reads expired.
#[tokio::test]
async fn a_sign_in_expires_when_the_address_it_is_for_changes() {
    let (state, _dir) = app_state("plugin-server-address");
    plugin(&state);
    let env = HashMap::from([("HOST".to_string(), "a.test".to_string())]);
    update(
        &state,
        "p".to_string(),
        "docs".to_string(),
        None,
        None,
        None,
        Some(Some(ConnectorOAuthInput::default())),
        None,
    )
    .await
    .unwrap();
    state.secrets.put("tokens", "label", "{}").unwrap();
    let digest = pure::address_digest("https://a.test/mcp");
    state
        .store
        .set_plugin_server_sign_in("p", "docs", "tokens", 1, &digest)
        .unwrap();
    assert!(
        !recheck_addresses(&state, &env, AddressChangedThrough::Environment),
        "the address is the same"
    );
    assert_eq!(
        server_of(&state, "docs").sign_in.unwrap().state,
        ConnectorSignInState::SignedIn
    );

    update_blocking(
        &state,
        "p",
        "docs",
        Given {
            variables: Some(Some(BTreeMap::from([(
                "HOST".to_string(),
                plain("b.test"),
            )]))),
            env: None,
            headers: None,
            oauth: None,
        },
        None,
    )
    .unwrap();
    assert!(recheck_addresses(
        &state,
        &env,
        AddressChangedThrough::Variable
    ));
    let sign_in = server_of(&state, "docs").sign_in.unwrap();
    assert_eq!(sign_in.state, ConnectorSignInState::Expired);
    assert_eq!(sign_in.expiry, Some(SignInExpiry::AddressChanged));
    assert_eq!(
        sign_in.address_changed_through,
        Some(AddressChangedThrough::Variable)
    );
    assert!(state.secrets.memory().items().is_empty());
}

/// A URL that cannot be settled decides nothing: a secret that cannot be read, or a variable
/// nothing fills, leaves the sign-in signed in rather than expiring it on a guess.
#[tokio::test]
async fn an_address_that_cannot_be_settled_leaves_the_sign_in_alone() {
    let (state, _dir) = app_state("plugin-server-address-unknown");
    plugin(&state);
    update_blocking(
        &state,
        "p",
        "docs",
        Given {
            variables: Some(Some(BTreeMap::from([(
                "HOST".to_string(),
                secret("a.test"),
            )]))),
            env: None,
            headers: None,
            oauth: Some(Some(ConnectorOAuthInput::default())),
        },
        None,
    )
    .unwrap();
    state.secrets.put("tokens", "label", "{}").unwrap();
    let digest = pure::address_digest("https://a.test/mcp");
    state
        .store
        .set_plugin_server_sign_in("p", "docs", "tokens", 1, &digest)
        .unwrap();
    let env = HashMap::new();
    assert!(!recheck_addresses(
        &state,
        &env,
        AddressChangedThrough::Environment
    ));
    assert_eq!(
        server_of(&state, "docs").sign_in.unwrap().state,
        ConnectorSignInState::SignedIn,
        "the same address, read back"
    );

    state.secrets.memory().fail(true);
    assert!(
        !recheck_addresses(&state, &env, AddressChangedThrough::Environment),
        "an unreadable secret is not a moved address"
    );
    state.secrets.memory().fail(false);
    assert_eq!(
        server_of(&state, "docs").sign_in.unwrap().state,
        ConnectorSignInState::SignedIn
    );

    // The variable is given no value any more and nothing fills it: unknown, not moved.
    update_blocking(
        &state,
        "p",
        "docs",
        Given {
            variables: Some(None),
            env: None,
            headers: None,
            oauth: None,
        },
        None,
    )
    .unwrap();
    assert!(!recheck_addresses(
        &state,
        &env,
        AddressChangedThrough::Environment
    ));
    assert_eq!(
        server_of(&state, "docs").sign_in.unwrap().state,
        ConnectorSignInState::SignedIn
    );
}

/// A value for a variable that a URL or a header names ends up in an HTTP request: a control
/// character in it is refused; the same value for a variable of an argument is not.
#[tokio::test]
async fn a_control_character_is_refused_in_a_value_that_reaches_a_request() {
    let (state, _dir) = app_state("plugin-server-control");
    plugin(&state);
    let given = |name: &str, text: &str| Given {
        variables: Some(Some(BTreeMap::from([(name.to_string(), plain(text))]))),
        env: None,
        headers: None,
        oauth: None,
    };
    let err =
        update_blocking(&state, "p", "docs", given("HOST", "a.test\r\nX: y"), None).unwrap_err();
    assert!(format!("{err:?}").contains("control character"), "{err:?}");
    update_blocking(&state, "p", "tool", given("KEY", "a\nb"), None).unwrap();
}

/// A sign-in waiting for the browser is ended as cancelled, and told so, when what it signs in to
/// changes under it: a value given to a variable, or the sign-in dropped.
#[tokio::test]
async fn a_waiting_sign_in_is_cancelled_when_the_server_changes_under_it() {
    use crate::extensions::oauth::live::Waiting;
    use crate::protocol::{ConnectorSignInOutcome, Event};

    let (state, _dir) = app_state("plugin-server-waiting");
    plugin(&state);
    update_blocking(
        &state,
        "p",
        "docs",
        Given {
            variables: Some(Some(BTreeMap::from([(
                "HOST".to_string(),
                plain("a.test"),
            )]))),
            env: None,
            headers: None,
            oauth: Some(Some(ConnectorOAuthInput::default())),
        },
        None,
    )
    .unwrap();
    let key = crate::extensions::oauth::target_key("p", Some("docs"));
    let wait = |state: &AppState| {
        let preparation = state.connector_auth.reserve_preparation(key.clone());
        let generation = preparation.generation;
        let task = tokio::spawn(std::future::pending::<()>());
        preparation
            .start_waiting(Waiting {
                generation,
                task: task.abort_handle(),
                address: Some("https://a.test/mcp".to_string()),
                callback: crate::protocol::LoopbackCallback::http("127.0.0.1", 1, "/callback"),
                browser_clock: None,
            })
            .unwrap();
        generation
    };
    let mut events = state.subscribe();

    let run = wait(&state);
    update_blocking(
        &state,
        "p",
        "docs",
        Given {
            variables: Some(Some(BTreeMap::from([(
                "HOST".to_string(),
                plain("b.test"),
            )]))),
            env: None,
            headers: None,
            oauth: None,
        },
        None,
    )
    .unwrap();
    assert_eq!(state.connector_auth.waiting_run(&key), None);
    let mut ended = Vec::new();
    while let Ok(event) = events.try_recv() {
        if let Event::ConnectorSignInEnded { run, outcome, .. } = event {
            ended.push((run, outcome));
        }
    }
    assert_eq!(ended, [(run, ConnectorSignInOutcome::Cancelled)]);

    let run = wait(&state);
    update_blocking(
        &state,
        "p",
        "docs",
        Given {
            variables: None,
            env: None,
            headers: None,
            oauth: Some(None),
        },
        None,
    )
    .unwrap();
    assert_eq!(state.connector_auth.waiting_run(&key), None);
    let mut ended = Vec::new();
    while let Ok(event) = events.try_recv() {
        if let Event::ConnectorSignInEnded { run, outcome, .. } = event {
            ended.push((run, outcome));
        }
    }
    assert_eq!(ended, [(run, ConnectorSignInOutcome::Cancelled)]);
}

/// A sign-in waiting for the browser at an address the URL no longer settles to is ended as
/// cancelled by the recheck, and one waiting on a server that no longer signs in with OAuth by a
/// new version; one at the same address is left waiting.
#[tokio::test]
async fn a_recheck_cancels_the_waiting_sign_in_whose_address_moved() {
    use crate::extensions::oauth::live::Waiting;
    use crate::protocol::{ConnectorSignInOutcome, Event};

    let (state, _dir) = app_state("plugin-server-waiting-recheck");
    plugin(&state);
    update_blocking(
        &state,
        "p",
        "docs",
        Given {
            variables: None,
            env: None,
            headers: None,
            oauth: Some(Some(ConnectorOAuthInput::default())),
        },
        None,
    )
    .unwrap();
    let key = crate::extensions::oauth::target_key("p", Some("docs"));
    let wait = |address: &str| {
        let preparation = state.connector_auth.reserve_preparation(key.clone());
        let generation = preparation.generation;
        let task = tokio::spawn(std::future::pending::<()>());
        preparation
            .start_waiting(Waiting {
                generation,
                task: task.abort_handle(),
                address: Some(address.to_string()),
                callback: crate::protocol::LoopbackCallback::http("127.0.0.1", 1, "/callback"),
                browser_clock: None,
            })
            .unwrap();
        generation
    };
    let ended = |events: &mut tokio::sync::broadcast::Receiver<Event>| {
        let mut ended = Vec::new();
        while let Ok(event) = events.try_recv() {
            if let Event::ConnectorSignInEnded { run, outcome, .. } = event {
                ended.push((run, outcome));
            }
        }
        ended
    };
    let mut events = state.subscribe();
    let env = HashMap::from([("HOST".to_string(), "a.test".to_string())]);

    wait("https://a.test/mcp");
    recheck_addresses(&state, &env, AddressChangedThrough::Environment);
    assert!(
        state.connector_auth.waiting_run(&key).is_some(),
        "the same address"
    );
    assert!(ended(&mut events).is_empty());

    let run = wait("https://a.test/mcp");
    let env = HashMap::from([("HOST".to_string(), "b.test".to_string())]);
    recheck_addresses(&state, &env, AddressChangedThrough::Environment);
    assert_eq!(state.connector_auth.waiting_run(&key), None);
    assert_eq!(
        ended(&mut events),
        [(run, ConnectorSignInOutcome::Cancelled)]
    );

    // A server that signs in no more has its waiting sign-in ended by the version change.
    let run = wait("https://b.test/mcp");
    update_blocking(
        &state,
        "p",
        "docs",
        Given {
            variables: None,
            env: None,
            headers: None,
            oauth: Some(None),
        },
        None,
    )
    .unwrap();
    ended(&mut events);
    let run_again = wait("https://b.test/mcp");
    assert_ne!(run, run_again);
    after_version_change(&state, "p", None);
    assert_eq!(state.connector_auth.waiting_run(&key), None);
    assert_eq!(
        ended(&mut events),
        [(run_again, ConnectorSignInOutcome::Cancelled)]
    );
}

/// A new version whose server's URL settles elsewhere expires the sign-in made for the old
/// address, saying the update moved it.
#[tokio::test]
async fn a_new_version_that_moves_the_address_expires_the_sign_in_through_the_update() {
    let (state, _dir) = app_state("plugin-server-version-address");
    plugin(&state);
    update_blocking(
        &state,
        "p",
        "docs",
        Given {
            variables: None,
            env: None,
            headers: None,
            oauth: Some(Some(ConnectorOAuthInput::default())),
        },
        None,
    )
    .unwrap();
    state.secrets.put("tokens", "label", "{}").unwrap();
    state
        .store
        .set_plugin_server_sign_in(
            "p",
            "docs",
            "tokens",
            1,
            &pure::address_digest("https://a.test/mcp"),
        )
        .unwrap();

    // The version now current declares the URL under another host.
    let env = HashMap::from([("HOST".to_string(), "b.test".to_string())]);
    settle_version_change(&state, "p", None, Some(env));
    let sign_in = server_of(&state, "docs").sign_in.unwrap();
    assert_eq!(sign_in.state, ConnectorSignInState::Expired);
    assert_eq!(sign_in.expiry, Some(SignInExpiry::AddressChanged));
    assert_eq!(
        sign_in.address_changed_through,
        Some(AddressChangedThrough::Update)
    );
    assert!(state.secrets.memory().items().is_empty());
}

#[tokio::test]
async fn stale_detection_never_overwrites_a_version_change_or_a_saved_choice() {
    let (state, _dir) = app_state("plugin-server-stale-detection");
    let package = plugin(&state);
    enable_detected(&state, "p", "docs", "old-version").unwrap();
    assert_eq!(server_of(&state, "docs").revision, 0);
    update(
        &state,
        "p".into(),
        "docs".into(),
        None,
        None,
        None,
        Some(None),
        Some(0),
    )
    .await
    .unwrap();
    let saved = server_of(&state, "docs");
    assert!(saved.oauth.is_none());
    assert_eq!(saved.revision, 1);
    let error = enable_detected(&state, "p", "docs", &package.current_version).unwrap_err();
    assert_eq!(
        crate::test_support::code_of(&error),
        crate::protocol::error_code::PLUGIN_SERVER_CHANGED
    );
    assert_eq!(server_of(&state, "docs"), saved);
}
