//! Live upgrades and wire frames, including loss of a broadcast receiver's place.
use super::*;
use crate::coordinator::remote_access::WayIn;
use crate::test_support::{app_state_for_sockets, ClosedPort, PATIENCE};
use octoboard_direct::CancellationToken;
use serde_json::{json, Value};
use tokio_tungstenite::{connect_async, tungstenite::Message as Wire};

async fn serve(state: &Arc<AppState>, admission: Admission) -> String {
    let app = axum::Router::new()
        .route("/ws/control", axum::routing::get(control_ws))
        .route(
            "/ws/term/:session",
            axum::routing::get(crate::server::terminal::term_ws),
        )
        .layer(Extension(admission))
        .with_state(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("ws://127.0.0.1:{port}/ws")
}

#[tokio::test]
async fn upgrades_require_a_live_application_principal_before_special_frame_dispatch() {
    let (state, _dir) = app_state_for_sockets("direct-admission");
    let grant = CancellationToken::new();
    grant.cancel();
    for principal in [
        Principal::Anonymous,
        Principal::Agent,
        Principal::Paired([1; 32]),
    ] {
        let mut admission = Admission::local();
        admission.principal = principal;
        if let Principal::Paired(device) = principal {
            admission = Admission::paired(grant.clone(), device);
        }
        let base = serve(&state, admission).await;
        for path in ["control", "term/x"] {
            let result = connect_async(format!("{base}/{path}")).await;
            assert!(
                matches!(result, Err(tokio_tungstenite::tungstenite::Error::Http(r)) if r.status() == 403)
            );
        }
    }
}

#[tokio::test]
async fn paired_frames_never_expose_credentials_even_after_lag() {
    let (state, dir) = app_state_for_sockets("direct-frames");
    state.set_follows_application();
    state
        .remote_access
        .begin_with(&state, dir.to_path_buf(), true, WayIn::Port);
    state
        .remote_access
        .serve_clients(crate::server::browser_router(state.clone()));
    state
        .remote_access
        .set_port(&state, ClosedPort::new().port(), None)
        .unwrap();
    state.remote_access.set_browser(&state, true, None).unwrap();
    let owner = state.owner_key.current().unwrap();
    let remote_access = state.remote_access.info(&state).unwrap();
    assert!(remote_access.address.as_ref().unwrap().contains(&owner));
    let base = serve(&state, Admission::paired(CancellationToken::new(), [1; 32])).await;
    let (mut socket, _) = connect_async(format!("{base}/control")).await.unwrap();

    tokio::time::timeout(PATIENCE, async {
        let mut snapshots = 0;
        while let Some(frame) = socket.next().await {
            let Wire::Text(text) = frame.unwrap() else {
                continue;
            };
            assert!(!text.contains(&owner) && !text.contains(&state.key));
            let event: Value = serde_json::from_str(&text).unwrap();
            match event["type"].as_str().unwrap() {
                "hello" => {}
                "snapshot" => {
                    assert_eq!(event["host"]["access_via"], "direct");
                    assert_eq!(event["host"]["direct_access"], false);
                    assert_eq!(event["remote_access"]["browser_state"], "serving");
                    assert_eq!(event["remote_access"]["address"], Value::Null);
                    assert_eq!(event["remote_access"]["forward_command"], Value::Null);
                    snapshots += 1;
                    if snapshots == 1 {
                        // No yield until the receiver has lagged by more than its capacity.
                        for _ in 0..1025 {
                            state.broadcast(Event::DirectAccessChanged {
                                revision: "revision".into(),
                            });
                        }
                    } else {
                        state.broadcast(Event::RemoteAccessUpdated {
                            remote_access: remote_access.clone(),
                        });
                    }
                }
                "direct_access_changed" => {}
                "remote_access_updated" => {
                    assert_eq!(snapshots, 2);
                    assert_eq!(event["remote_access"]["browser_state"], "serving");
                    assert_eq!(event["remote_access"]["address"], Value::Null);
                    assert_eq!(event["remote_access"]["forward_command"], Value::Null);
                    let request = json!({"type":"direct","id":"d","operation":{"kind":"disable","revision":"r"}});
                    socket.send(Wire::Text(request.to_string())).await.unwrap();
                }
                "error" => {
                    assert_eq!(event["id"], "d");
                    assert_eq!(event["code"], "direct_forbidden");
                    return;
                }
                _ => panic!("unexpected event kind on a paired connection"),
            }
        }
        panic!("closed before the management refusal")
    })
    .await
    .unwrap();
    drop(state.remote_access.close());
}

/// The actual settings UPDATE has run when this grant is revoked. Neither cancellation of a
/// Tokio task nor a check just before dispatch could stop that SQLite commit.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revocation_rolls_back_a_paired_write_without_affecting_other_writers() {
    let (state, mut dir) = app_state_for_sockets("direct-commit");
    let grant = CancellationToken::new();
    let base = serve(&state, Admission::paired(grant.clone(), [1; 32])).await;
    let (mut socket, _) = connect_async(format!("{base}/control")).await.unwrap();
    for kind in ["hello", "snapshot"] {
        let frame = tokio::time::timeout(PATIENCE, socket.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(frame.to_text().unwrap()).unwrap()["type"],
            kind
        );
    }
    let (at_commit, reached) = tokio::sync::oneshot::channel();
    let (resume, wait) = std::sync::mpsc::channel();
    state.store.before_paired_commit(move || {
        let _ = at_commit.send(());
        let _ = wait.recv_timeout(PATIENCE);
    });
    let change = json!({"type":"update_settings","id":"write","auto_pull_repositories":true});
    socket.send(Wire::Text(change.to_string())).await.unwrap();
    tokio::time::timeout(PATIENCE, reached)
        .await
        .unwrap()
        .unwrap();
    grant.cancel();
    resume.send(()).unwrap();
    let end = tokio::time::timeout(PATIENCE, socket.next()).await.unwrap();
    assert!(matches!(end, None | Some(Err(_) | Ok(Wire::Close(_)))));
    assert!(!state.store.auto_pull_repositories().unwrap());
    assert!(!crate::test_support::app_state_again(&mut dir)
        .store
        .auto_pull_repositories()
        .unwrap());
    state.store.set_auto_pull_repositories(true).unwrap();
    assert!(state.store.auto_pull_repositories().unwrap());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_withdrawal_never_overtakes_its_publication_and_the_connections_end_drops_the_rest() {
    let (state, _dir) = app_state_for_sockets("control-dialog-order");
    let base = serve(&state, Admission::local()).await;
    let (mut socket, _) = connect_async(format!("{base}/control")).await.unwrap();
    let publish = |dialog: String| {
        json!({
            "type": "publish_client_dialog", "id": format!("publish-{dialog}"),
            "dialog": dialog, "client": "Laptop", "title": "Quit?", "choices": [],
        })
    };
    for index in 0..50 {
        let dialog = format!("d{index}");
        socket
            .feed(Wire::Text(publish(dialog.clone()).to_string()))
            .await
            .unwrap();
        let withdraw = json!({
            "type": "withdraw_client_dialog", "id": format!("withdraw-{dialog}"),
            "dialog": dialog,
        });
        socket.feed(Wire::Text(withdraw.to_string())).await.unwrap();
    }
    let last = publish("left".to_string()).to_string();
    socket.send(Wire::Text(last)).await.unwrap();
    tokio::time::timeout(PATIENCE, async {
        while let Some(frame) = socket.next().await {
            let Wire::Text(text) = frame.unwrap() else {
                continue;
            };
            let event: Value = serde_json::from_str(&text).unwrap();
            assert_ne!(event["type"], "error", "{event}");
            if event["id"] == "publish-left" {
                return;
            }
        }
        panic!("closed before the last reply")
    })
    .await
    .unwrap();
    let listed = state.client_dialogs.list();
    assert_eq!(listed.len(), 1, "{listed:?}");

    let mut changes = state.client_dialogs.changes();
    drop(socket);
    tokio::time::timeout(PATIENCE, changes.changed())
        .await
        .unwrap()
        .unwrap();
    assert!(state.client_dialogs.list().is_empty());
}
