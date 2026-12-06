//! The connectors' items in the credential store in the clean-up before an uninstall: listed per
//! connector, removed with their records left reading as not set and signed out, and kept listed
//! where the store refuses.

use std::collections::BTreeMap;

use super::*;
use crate::coordinator::extensions::connectors::oauth_tests::{heard, Heard};
use crate::coordinator::handle;
use crate::protocol::{
    error_code, ConnectorOAuthInput, ConnectorServer, ConnectorServerInput, ConnectorSignInOutcome,
    ConnectorSignInState, ConnectorTransport, ConnectorValue, ConnectorValueInput,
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
    let generation = state.connector_auth.next_generation();
    let task = tokio::spawn(std::future::pending::<()>());
    state.connector_auth.start_waiting(
        &created.id,
        Waiting {
            generation,
            task: task.abort_handle(),
        },
    );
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
