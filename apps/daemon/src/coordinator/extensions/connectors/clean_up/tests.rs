//! The connectors' items in the credential store in the clean-up before an uninstall: listed per
//! connector, removed with their records left reading as not set and signed out, and kept listed
//! where the store refuses.

use std::collections::BTreeMap;

use super::*;
use crate::coordinator::extensions::connectors::oauth_tests::{heard, Heard};
use crate::coordinator::handle;
use crate::protocol::{
    error_code, ConnectorOAuthInput, ConnectorServer, ConnectorServerInput, ConnectorSignInOutcome,
    ConnectorSignInState, ConnectorTransport, ConnectorValue, ConnectorValueInput, Event,
    ExtensionPackage, RequestBody,
};
use crate::test_support::app_state;

/// A remote connector with one secret header and an OAuth sign-in whose tokens are kept: two
/// items in the credential store.
async fn signed_in_connector(state: &Arc<AppState>) -> ExtensionPackage {
    let created = match handle(
        state,
        Some("r".to_string()),
        RequestBody::CreateConnector {
            detect_oauth: false,
            name: "remote".to_string(),
            description: None,
            server: ConnectorServerInput::Remote {
                url: "http://127.0.0.1:1/mcp".to_string(),
                transport: ConnectorTransport::StreamableHttp,
                headers: BTreeMap::from([(
                    "Authorization".to_string(),
                    ConnectorValueInput::Secret {
                        value: Some("Bearer t0k".to_string()),
                        set: true,
                    },
                )]),
                oauth: Some(ConnectorOAuthInput::default()),
            },
        },
    )
    .await
    .unwrap()
    {
        Some(Event::ConnectorCreated { extension, .. }) => extension,
        other => panic!("answered with connector_created, not {other:?}"),
    };
    state.secrets.put("tokens", "label", "{}").unwrap();
    state
        .store
        .set_connector_sign_in(&created.id, "tokens", 1)
        .unwrap();
    created
}

#[tokio::test]
async fn a_connector_with_items_in_the_store_is_listed_once_and_cleared_to_not_set() {
    let (state, _dir) = app_state("connector-clean-up");
    let created = signed_in_connector(&state).await;
    assert_eq!(state.secrets.memory().items().len(), 2);
    assert_eq!(
        in_effect(&state.store).unwrap(),
        [SystemChange::ConnectorSecrets {
            extension: created.id.clone(),
            name: "remote".to_string(),
            items: 2,
        }]
    );

    let results = clear_all(&state).await.unwrap();
    assert_eq!(results.len(), 1);
    assert!(results[0].failure.is_none());
    assert!(state.secrets.memory().items().is_empty());
    assert!(in_effect(&state.store).unwrap().is_empty());
    let after = state.store.require_extension(&created.id).unwrap();
    let Some(ConnectorServer::Remote { headers, .. }) = after.connector else {
        panic!("a remote connector");
    };
    assert_eq!(
        headers["Authorization"],
        ConnectorValue::Secret { set: false }
    );
    assert_eq!(
        after.connector_sign_in.map(|sign_in| sign_in.state),
        Some(ConnectorSignInState::SignedOut)
    );
    assert_eq!(after.connector_revision, Some(1));
}

#[tokio::test]
async fn a_connector_whose_items_the_store_will_not_remove_stays_as_it_was_and_listed() {
    let (state, _dir) = app_state("connector-clean-up-refused");
    let created = signed_in_connector(&state).await;
    state.secrets.memory().fail(true);

    let results = clear_all(&state).await.unwrap();
    assert_eq!(results.len(), 1);
    let failure = results[0].failure.as_ref().expect("not cleared");
    assert_eq!(failure.code, error_code::CONNECTOR_SECRET_FAILED);
    state.secrets.memory().fail(false);
    assert_eq!(state.secrets.memory().items().len(), 2);
    assert_eq!(in_effect(&state.store).unwrap().len(), 1);
    let after = state.store.require_extension(&created.id).unwrap();
    assert_eq!(
        after.connector_sign_in.map(|sign_in| sign_in.state),
        Some(ConnectorSignInState::SignedIn)
    );
}

/// A plugin whose server was given a secret is one item of the clean-up, however many items it has;
/// clearing removes them and leaves the server reading as not set, to be filled in again.
#[tokio::test]
async fn a_plugin_with_a_servers_secret_is_listed_and_cleared_to_not_set() {
    use crate::protocol::{ExtensionKind, ExtensionOrigin};

    let (state, _dir) = app_state("plugin-clean-up");
    let plugin = ExtensionPackage {
        id: "p".to_string(),
        kind: ExtensionKind::Plugin,
        origin: ExtensionOrigin::Import,
        name: "kit".to_string(),
        description: None,
        skills: Vec::new(),
        version: None,
        auto_update: false,
        enabled: true,
        servers: vec!["tool".to_string()],
        disabled_skills: Vec::new(),
        disabled_servers: Vec::new(),
        created_at: 1,
        current_version: "p-v1".to_string(),
        connector: None,
        versions: vec![crate::protocol::ExtensionVersion {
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
        .insert_extension_with_servers(
            &plugin,
            &BTreeMap::from([(
                "tool".to_string(),
                ConnectorServer::Local {
                    command: "tool".to_string(),
                    args: vec!["${KEY}".to_string()],
                    env: BTreeMap::new(),
                    cwd: None,
                },
            )]),
        )
        .unwrap();
    crate::coordinator::extensions::plugin_servers::update(
        &state,
        "p".to_string(),
        "tool".to_string(),
        Some(Some(BTreeMap::from([(
            "KEY".to_string(),
            ConnectorValueInput::Secret {
                value: Some("s3cret".to_string()),
                set: true,
            },
        )]))),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(state.secrets.memory().items().len(), 1);
    assert_eq!(
        in_effect(&state.store).unwrap(),
        [SystemChange::ConnectorSecrets {
            extension: "p".to_string(),
            name: "kit".to_string(),
            items: 1,
        }]
    );

    let results = clear_all(&state).await.unwrap();
    assert_eq!(results.len(), 1);
    assert!(results[0].failure.is_none());
    assert!(state.secrets.memory().items().is_empty());
    assert!(in_effect(&state.store).unwrap().is_empty());
    let server = state
        .store
        .require_extension("p")
        .unwrap()
        .plugin_servers
        .remove(0);
    assert_eq!(
        server.variables["KEY"],
        ConnectorValue::Secret { set: false }
    );
}

/// A token refresh holds `refreshing` while it swaps the connector's sign-in for a fresh item; the
/// clean-up waits for it and then clears what the connector holds after the swap, so that no item
/// is left in the store with a record to match.
#[tokio::test]
async fn a_refresh_swapping_the_sign_in_meanwhile_leaves_nothing_behind() {
    let (state, _dir) = app_state("connector-clean-up-refresh");
    let created = signed_in_connector(&state).await;
    let refreshing = state.connector_auth.refreshing.lock().await;

    let clearing = tokio::spawn({
        let state = state.clone();
        async move { clear_all(&state).await }
    });
    // Lets the clean-up run as far as it can while the refresh holds the lock.
    crate::test_support::runtime_settled().await;
    assert!(
        !clearing.is_finished(),
        "the clean-up waits for the refresh"
    );

    // The refresh's swap: a fresh item, the record pointing at it, the old item removed.
    state.secrets.put("tokens-2", "label", "{}").unwrap();
    state
        .store
        .set_connector_sign_in(&created.id, "tokens-2", 2)
        .unwrap();
    state.secrets.remove("tokens").unwrap();
    drop(refreshing);

    let results = clearing.await.unwrap().unwrap();
    assert_eq!(results.len(), 1);
    assert!(results[0].failure.is_none());
    assert!(
        state.secrets.memory().items().is_empty(),
        "{:?}",
        state.secrets.memory().items()
    );
    assert!(in_effect(&state.store).unwrap().is_empty());
    let after = state.store.require_extension(&created.id).unwrap();
    assert_eq!(
        after.connector_sign_in.map(|sign_in| sign_in.state),
        Some(ConnectorSignInState::SignedOut)
    );
}

/// A connector deleted after the clean-up listed it has nothing left to clear and is not answered.
#[tokio::test]
async fn a_connector_deleted_before_its_turn_is_not_answered() {
    let (state, _dir) = app_state("connector-clean-up-deleted");
    let created = signed_in_connector(&state).await;
    let refreshing = state.connector_auth.refreshing.lock().await;
    let clearing = tokio::spawn({
        let state = state.clone();
        async move { clear_all(&state).await }
    });
    crate::test_support::runtime_settled().await;
    assert!(
        !clearing.is_finished(),
        "the clean-up waits for the refresh"
    );
    assert!(state.store.delete_extension(&created.id).unwrap());
    drop(refreshing);

    assert!(clearing.await.unwrap().unwrap().is_empty());
}

/// A sign-in waiting for the browser is ended as cancelled, the library announced as it no longer
/// waits, before the clean-up clears the connector's items.
#[tokio::test]
async fn a_waiting_sign_in_is_cancelled_by_the_clean_up() {
    use crate::extensions::oauth::live::Waiting;

    let (state, _dir) = app_state("connector-clean-up-waiting");
    let created = signed_in_connector(&state).await;
    let preparation = state.connector_auth.reserve_preparation(created.id.clone());
    let generation = preparation.generation;
    let task = tokio::spawn(std::future::pending::<()>());
    preparation
        .start_waiting(Waiting {
            generation,
            task: task.abort_handle(),
            address: None,
            callback: crate::protocol::LoopbackCallback::http("127.0.0.1", 1, "/callback"),
            browser_clock: None,
        })
        .unwrap();
    let mut events = state.subscribe();

    clear_all(&state).await.unwrap();

    assert_eq!(state.connector_auth.waiting_run(&created.id), None);
    assert!(task.await.unwrap_err().is_cancelled());
    let heard = heard(&mut events);
    assert_eq!(
        heard.first(),
        Some(&Heard::Listing(Some(None))),
        "{heard:?}"
    );
    assert!(
        heard.contains(&Heard::Ended(
            generation,
            ConnectorSignInOutcome::Cancelled,
            None
        )),
        "{heard:?}"
    );
}
