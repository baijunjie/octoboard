//! The dialogs devices lend to external applications (`publish_client_dialog`).

use super::support::{
    actions, answer, choice_ids, gone, id_of, not_offered, one_of, only, pending, refused_saying,
    takes_only, tool, waiting, woken, PROMPTLY,
};
use crate::authority::Principal;
use crate::coordinator::direct::host::Caller;
use crate::coordinator::{handle_deferred, handle_for_connector};
use crate::protocol::{error_code, ClientDialogChoice, ClientDialogEffect, Event, RequestBody};
use crate::state::AppState;
use crate::test_support::{app_state, code_of, param_of};
use anyhow::Result;
use octoboard_direct::CancellationToken;
use serde_json::json;
use std::sync::Arc;
use tokio::time::Instant;

/// A control connection, with the means to close it and to revoke its credential.
struct Device {
    caller: Caller,
    closed: CancellationToken,
    revoked: CancellationToken,
}

fn device() -> Device {
    let (closed, revoked) = (CancellationToken::new(), CancellationToken::new());
    let observed = revoked.clone();
    let caller = Caller::new(Principal::LocalLaunch, closed.clone(), move || {
        let observed = observed.clone();
        Box::pin(async move { observed.cancelled().await })
    });
    Device {
        caller,
        closed,
        revoked,
    }
}

fn choice(id: &str, effect: ClientDialogEffect) -> ClientDialogChoice {
    ClientDialogChoice {
        id: id.to_string(),
        label: format!("{id} label"),
        effect,
    }
}

fn dialog(id: &str) -> RequestBody {
    RequestBody::PublishClientDialog {
        dialog: id.to_string(),
        client: "Laptop".to_string(),
        title: "Quit the app?".to_string(),
        message: Some("Two sessions are running.".to_string()),
        local_only: false,
        choices: vec![
            choice("cancel", ClientDialogEffect::Dismiss),
            choice("quit", ClientDialogEffect::Destroy),
        ],
    }
}

/// [`dialog`] with one part changed.
fn changed(id: &str, change: impl FnOnce(&mut RequestBody)) -> RequestBody {
    let mut body = dialog(id);
    change(&mut body);
    body
}

fn with_choices(id: &str, offered: Vec<ClientDialogChoice>) -> RequestBody {
    changed(id, |body| {
        if let RequestBody::PublishClientDialog { choices, .. } = body {
            *choices = offered;
        }
    })
}

async fn send(state: &Arc<AppState>, device: &Device, body: RequestBody) -> Result<()> {
    handle_deferred(state, None, body, Some(&device.caller))
        .await
        .map(|_| ())
}

fn withdraw(id: &str) -> RequestBody {
    RequestBody::WithdrawClientDialog {
        dialog: id.to_string(),
    }
}

fn answers(events: &mut tokio::sync::broadcast::Receiver<Event>) -> Vec<(String, String)> {
    std::iter::from_fn(|| events.try_recv().ok())
        .filter_map(|event| match event {
            Event::ClientDialogAnswered { dialog, choice } => Some((dialog, choice)),
            _ => None,
        })
        .collect()
}

#[tokio::test]
async fn a_published_dialog_is_listed_and_answered_exactly_once() {
    let (state, _dir) = app_state("external-dialog-answer");
    let mut events = state.subscribe();
    let laptop = device();
    send(&state, &laptop, dialog("d1")).await.unwrap();

    let listed = only(&state, "device_dialog").await;
    assert_eq!(listed["title"], "Quit the app?");
    assert_eq!(listed["details"]["device"], "Laptop");
    assert_eq!(listed["details"]["message"], "Two sessions are running.");
    assert_eq!(
        listed["choices"],
        json!([
            {"id": "cancel", "label": "cancel label", "effect": "dismiss"},
            {"id": "quit", "label": "quit label", "effect": "destroy"},
        ])
    );
    let id = id_of(&listed);

    // A choice the dialog does not offer takes nothing away.
    not_offered(answer(&state, &id, "approve").await, "approve");
    assert_eq!(id_of(&only(&state, "device_dialog").await), id);
    assert!(answers(&mut events).is_empty());

    let (first, second) = tokio::join!(answer(&state, &id, "quit"), answer(&state, &id, "cancel"));
    let sent = one_of([first, second]);
    assert_eq!(sent["status"], "sent");
    assert!(actions(&state).await.is_empty());
    gone(answer(&state, &id, "quit").await);
    let told = answers(&mut events);
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!(told[0].0, "d1");
}

#[tokio::test]
async fn a_dialog_is_answered_by_a_choice_alone() {
    let (state, _dir) = app_state("external-dialog-accepts");
    let laptop = device();
    send(&state, &laptop, dialog("d1")).await.unwrap();

    let id = id_of(&only(&state, "device_dialog").await);
    takes_only(&state, &id, &["choice"], json!({ "choice": "cancel" })).await;
}

#[tokio::test]
async fn a_local_only_dialog_offers_only_what_dismisses_it() {
    let (state, _dir) = app_state("external-dialog-local");
    let mut events = state.subscribe();
    let laptop = device();
    send(
        &state,
        &laptop,
        changed("d1", |body| {
            if let RequestBody::PublishClientDialog {
                local_only,
                choices,
                ..
            } = body
            {
                *local_only = true;
                *choices = vec![
                    choice("cancel", ClientDialogEffect::Dismiss),
                    choice("ok", ClientDialogEffect::Confirm),
                    choice("wipe", ClientDialogEffect::Destroy),
                    choice("later", ClientDialogEffect::Other),
                ];
            }
        }),
    )
    .await
    .unwrap();

    let listed = only(&state, "device_dialog").await;
    assert_eq!(choice_ids(&listed), ["cancel"]);
    let id = id_of(&listed);
    for refused in ["ok", "wipe", "later"] {
        not_offered(answer(&state, &id, refused).await, refused);
    }
    assert!(answers(&mut events).is_empty());
    answer(&state, &id, "cancel").await.unwrap();
    assert_eq!(answers(&mut events), [("d1".into(), "cancel".into())]);
}

#[tokio::test]
async fn credentials_in_a_dialogs_title_and_message_are_not_passed_on() {
    let (state, _dir) = app_state("external-dialog-redacted");
    let laptop = device();
    send(
        &state,
        &laptop,
        changed("d1", |body| {
            if let RequestBody::PublishClientDialog { title, message, .. } = body {
                *title =
                    "Push to https://title-user:title-secret@example.test/title.git?".to_string();
                *message = Some(
                    "Run git push https://fixture-user:fixture-secret@example.test/r.git".into(),
                );
            }
        }),
    )
    .await
    .unwrap();
    let listed = pending(&state).await.to_string();
    assert!(!listed.contains("fixture-secret"), "{listed}");
    assert!(listed.contains("example.test/r.git"), "{listed}");
    assert!(!listed.contains("title-secret"), "{listed}");
    assert!(listed.contains("example.test/title.git"), "{listed}");
}

#[tokio::test]
async fn a_dialog_outside_the_limits_is_refused() {
    let (state, _dir) = app_state("external-dialog-limits");
    let laptop = device();
    let huge = "x".repeat(1024 * 1024);
    let numbered = |count: usize| {
        (0..count)
            .map(|index| choice(&format!("c{index}"), ClientDialogEffect::Other))
            .collect::<Vec<_>>()
    };
    let mut refused = vec![
        ("nine choices", with_choices("d", numbered(9))),
        (
            "repeated choice id",
            with_choices(
                "d",
                vec![
                    choice("a", ClientDialogEffect::Dismiss),
                    choice("a", ClientDialogEffect::Confirm),
                ],
            ),
        ),
        ("huge id", dialog(&huge)),
    ];
    for part in ["client", "title", "message", "choice label"] {
        let oversize = changed("d", |body| {
            let RequestBody::PublishClientDialog {
                client,
                title,
                message,
                choices,
                ..
            } = body
            else {
                unreachable!()
            };
            match part {
                "client" => *client = huge.clone(),
                "title" => *title = huge.clone(),
                "message" => *message = Some(huge.clone()),
                _ => choices[0].label = huge.clone(),
            }
        });
        refused.push((part, oversize));
    }
    for (case, body) in refused {
        let err = send(&state, &laptop, body).await.expect_err(case);
        assert_eq!(code_of(&err), error_code::CLIENT_DIALOG_REFUSED, "{case}");
        assert_eq!(param_of(&err, "cause"), "invalid", "{case}");
    }
    assert!(actions(&state).await.is_empty());

    send(&state, &laptop, with_choices("d", numbered(8)))
        .await
        .unwrap();
    assert_eq!(choice_ids(&only(&state, "device_dialog").await).len(), 8);
}

#[tokio::test]
async fn ids_are_unique_and_each_connection_has_sixteen_dialogs_of_its_own() {
    let (state, _dir) = app_state("external-dialog-count");
    let (laptop, phone) = (device(), device());
    for index in 0..16 {
        send(&state, &laptop, dialog(&format!("d{index}")))
            .await
            .unwrap();
    }
    for (case, device, id, cause) in [
        ("a seventeenth", &laptop, "d16", "too_many"),
        ("the same id again", &laptop, "d0", "already_published"),
        ("another connection's id", &phone, "d0", "already_published"),
    ] {
        let err = send(&state, device, dialog(id)).await.expect_err(case);
        assert_eq!(code_of(&err), error_code::CLIENT_DIALOG_REFUSED, "{case}");
        assert_eq!(param_of(&err, "cause"), cause, "{case}");
    }
    send(&state, &phone, dialog("phone")).await.unwrap();
    assert_eq!(actions(&state).await.len(), 17);
}

#[tokio::test]
async fn only_the_publishing_connection_withdraws_a_dialog() {
    let (state, _dir) = app_state("external-dialog-withdraw");
    let (laptop, phone) = (device(), device());
    send(&state, &laptop, dialog("d1")).await.unwrap();
    let id = id_of(&only(&state, "device_dialog").await);

    send(&state, &phone, withdraw("d1")).await.unwrap();
    assert_eq!(id_of(&only(&state, "device_dialog").await), id);
    send(&state, &laptop, withdraw("d1")).await.unwrap();
    assert!(actions(&state).await.is_empty());
    gone(answer(&state, &id, "quit").await);
    // Gone already: answered with success.
    send(&state, &laptop, withdraw("d1")).await.unwrap();
}

#[tokio::test]
async fn a_dialog_needs_a_control_connection() {
    let (state, _dir) = app_state("external-dialog-no-connection");
    for body in [dialog("d1"), withdraw("d1")] {
        let err = handle_for_connector(&state, body).await.unwrap_err();
        assert_eq!(code_of(&err), error_code::UNREADABLE_REQUEST);
    }
    refused_saying(
        tool(&state, "publish_client_dialog", json!({"dialog": "d1"})).await,
        "Unknown tool `publish_client_dialog`",
    );
    assert!(actions(&state).await.is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_dialog_goes_with_its_connection_and_wakes_a_waiting_read() {
    let (state, _dir) = app_state("external-dialog-ended");
    for end in ["closed", "revoked"] {
        let laptop = device();
        let empty = pending(&state).await;

        let waiter = waiting(&state, &empty["revision"]);
        crate::test_support::clock::tasks_idle().await;
        let started = Instant::now();
        send(&state, &laptop, dialog(end)).await.unwrap();
        let listed = woken(waiter).await;
        assert!(
            started.elapsed() < PROMPTLY,
            "{end}: woken by the publication"
        );
        assert_eq!(listed["timed_out"], false, "{end}");
        assert_eq!(listed["actions"].as_array().unwrap().len(), 1, "{end}");
        let id = id_of(&listed["actions"][0]);

        let waiter = waiting(&state, &listed["revision"]);
        crate::test_support::clock::tasks_idle().await;
        let started = Instant::now();
        match end {
            "closed" => laptop.closed.cancel(),
            _ => laptop.revoked.cancel(),
        }
        // As the connection does when it ends.
        state.client_dialogs.connection_ended();
        let after = woken(waiter).await;
        assert!(started.elapsed() < PROMPTLY, "{end}: woken by the end");
        assert_eq!(after["actions"], json!([]), "{end}");
        gone(answer(&state, &id, "cancel").await);
    }
}
