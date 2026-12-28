use super::*;
use crate::authority::{direct_route, Authority};
use crate::protocol::{DirectDeviceKind, Event, Request, RequestBody};
use serde_json::{json, Value};

fn request(operation: Value) -> RequestBody {
    let request: Request = serde_json::from_value(json!({
        "type":"direct", "id":"request", "operation":operation,
        "role":"launch", "channel":"cli", "authenticated":true
    }))
    .unwrap();
    request.body
}

fn decision(kind: &str) -> Value {
    json!({"kind":kind,"pairing":"private","exchange":"attempt","device":"client","code":"001234"})
}

fn client() -> DirectClient {
    DirectClient {
        exchange: "attempt".into(),
        device: "client".into(),
        name: "Unverified".into(),
        kind: DirectDeviceKind::Unknown,
        code: "001234".into(),
    }
}

fn claim(client: &DirectClient) -> PairingClaim<'_> {
    PairingClaim {
        issuer: Issuer::Connection("issuer"),
        enabled: true,
        channel_active: true,
        consumed: false,
        expires_at: 20,
        decision_deadline: 21,
        client: Some(client),
    }
}

#[test]
fn only_local_connections_can_manage_direct_despite_forged_client_claims() {
    use Principal::*;
    let client = client();
    let mut kinds = Vec::new();
    for operation in [
        json!({"kind":"status"}),
        json!({"kind":"enable","revision":"r","origin":"wss://direct.example.org"}),
        json!({"kind":"disable","revision":"r"}),
        json!({"kind":"issue","revision":"r","detached":false}),
        json!({"kind":"pending","pairing":"private"}),
        json!({"kind":"cancel","pairing":"private"}),
        decision("approve"),
        decision("reject"),
        json!({"kind":"list"}),
        json!({"kind":"rename","revision":"r","device":"client","name":"Renamed device"}),
        json!({"kind":"revoke","revision":"r","device":"client"}),
    ] {
        let kind = operation["kind"].clone();
        let read_only = matches!(kind.as_str(), Some("status" | "list"));
        let body = request(operation);
        assert_eq!(
            body.authority(),
            if read_only {
                Authority::DirectRead
            } else {
                Authority::DirectManagement
            },
            "{kind}"
        );
        let RequestBody::Direct { operation } = body else {
            panic!()
        };
        for (caller, principal, allowed) in [
            ("local desktop", LocalLaunch, true),
            ("daemon-user CLI", LocalLaunch, true),
            ("launch key on owner listener", Launch, read_only),
            ("SSH owner", Owner, read_only),
            ("browser owner", Owner, read_only),
            ("paired", Paired, false),
            ("agent", Agent, false),
            ("unauthenticated", Anonymous, false),
        ] {
            assert_eq!(
                operation.authorize(principal, "issuer", "r", 19, Some(claim(&client))),
                if allowed {
                    Ok(())
                } else {
                    Err(Refusal::Forbidden)
                },
                "{caller}, {kind}"
            );
        }
        kinds.push(kind);
        let unavailable = Event::from_error(Some("request".into()), &Refusal::Unavailable.error());
        let reply = serde_json::to_value(unavailable).unwrap();
        assert_eq!(reply["type"], "error");
        assert_eq!(reply["code"], "direct_unavailable");
        assert_eq!(reply["id"], "request");
        assert_eq!(reply["params"], json!({}));
    }
    let schema = schemars::schema_for!(DirectOperation);
    let values = serde_json::to_value(schema).unwrap();
    let declared: Vec<_> = values["oneOf"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["properties"]["kind"]["const"].clone())
        .collect();
    assert_eq!(kinds, declared);
}

#[test]
fn paired_application_rights_stop_before_delegation_and_launch_only_operations() {
    use Principal::*;
    for value in [
        json!({"type":"set_remote_access","allowed":true}),
        json!({"type":"set_browser_access","allowed":true}),
        json!({"type":"rotate_owner_key"}),
        json!({"type":"set_remote_access_port","port":3369}),
    ] {
        let request: Request = serde_json::from_value(value).unwrap();
        assert_eq!(request.body.authority(), Authority::LaunchOnly);
    }
    for (principal, application, launch) in [
        (LocalLaunch, true, true),
        (Launch, true, false),
        (Owner, true, false),
        (Paired, true, false),
        (Agent, false, false),
        (Anonymous, false, false),
    ] {
        assert_eq!(principal.allows(Authority::LaunchOnly), launch);
        for value in [
            json!({"type":"ping"}),
            json!({"type":"check_daemon_update"}),
            json!({"type":"update_daemon"}),
            json!({"type":"restart_daemon"}),
            json!({"type":"shutdown"}),
            json!({"type":"planned_stop"}),
            json!({"type":"list_dir","path":"/"}),
            json!({"type":"rename_session","session":"s","title":"updated"}),
            json!({"type":"create_push_binding","installation":"public"}),
            json!({"type":"update_push_binding","binding":"b","generation":1,"expires_at":10}),
            json!({"type":"get_push_binding","binding":"b"}),
            json!({"type":"revoke_push_binding","binding":"b"}),
            json!({"type":"get_push_occurrence","binding":"b","occurrence":"o"}),
        ] {
            let request: Request = serde_json::from_value(value).unwrap();
            assert_eq!(request.body.authority(), Authority::Application);
            assert_eq!(principal.allows(request.body.authority()), application);
        }
    }
}

#[test]
fn only_the_two_application_upgrades_may_cross_a_direct_stream() {
    for path in ["/ws/control", "/ws/term/abc-123"] {
        assert!(direct_route("GET", path));
        assert!(!direct_route("POST", path));
    }
    for path in [
        "/",
        "/ws/term/",
        "/ws/term/a/b",
        "/ws/term/..",
        "/ws/term/a%2Fb",
        "/ws/control/",
        "/hook/s",
        "/mcp/token",
        "/connector/token/id",
        "/channel/s",
        "/shutdown",
        "/restart",
        "/restart-check",
        "/stop-check",
        "/planned-stop",
        "/key-check",
        "/owner-key/rotate",
        "/system-changes",
        "/system-changes/clear",
    ] {
        for method in ["GET", "POST", "CONNECT"] {
            assert!(!direct_route(method, path), "{method} {path}");
        }
    }
}

#[test]
fn a_decision_cannot_follow_a_lost_claim_or_confirm_another_exchange() {
    use Refusal::*;
    let client = client();
    for kind in ["approve", "reject"] {
        let RequestBody::Direct { operation } = request(decision(kind)) else {
            panic!()
        };
        let check = |caller, connection, now, claim| {
            operation.authorize(caller, connection, "r", now, claim)
        };
        assert_eq!(
            check(Principal::LocalLaunch, "issuer", 19, Some(claim(&client))),
            Ok(())
        );
        assert_eq!(
            check(Principal::Anonymous, "issuer", 19, Some(claim(&client))),
            Err(Forbidden)
        );
        assert_eq!(
            check(Principal::LocalLaunch, "other", 19, Some(claim(&client))),
            Err(Forbidden)
        );
        assert_eq!(
            check(Principal::LocalLaunch, "issuer", 20, Some(claim(&client))),
            Err(Expired)
        );
        assert_eq!(
            check(Principal::LocalLaunch, "issuer", 19, None),
            Err(Cancelled)
        );
        let detached = || {
            Some(PairingClaim {
                issuer: Issuer::Detached,
                ..claim(&client)
            })
        };
        assert_eq!(
            check(Principal::Owner, "other", 19, detached()),
            Err(Forbidden)
        );
        assert_eq!(
            check(Principal::Launch, "other", 19, detached()),
            Err(Forbidden)
        );
        assert_eq!(
            check(Principal::LocalLaunch, "other", 19, detached()),
            Ok(())
        );
        for field in ["code", "exchange", "device"] {
            let mut wrong = decision(kind);
            wrong[field] = json!("different");
            let RequestBody::Direct { operation } = request(wrong) else {
                panic!()
            };
            assert_eq!(
                operation.authorize(
                    Principal::LocalLaunch,
                    "issuer",
                    "r",
                    19,
                    Some(claim(&client))
                ),
                Err(Mismatch)
            );
        }
    }
    let detached = request(json!({"kind":"issue","revision":"r","detached":true}));
    assert_eq!(detached.authority(), Authority::DetachedPairing);
    let RequestBody::Direct { operation } = detached else {
        panic!()
    };
    assert_eq!(
        operation.authorize(Principal::Launch, "issuer", "r", 19, None),
        Err(Forbidden)
    );
    assert_eq!(
        operation.authorize(Principal::Owner, "issuer", "r", 19, None),
        Err(Forbidden)
    );
    assert_eq!(
        operation.authorize(Principal::LocalLaunch, "issuer", "new", 19, None),
        Err(Stale)
    );
    assert_eq!(
        operation.authorize(Principal::LocalLaunch, "issuer", "r", 19, None),
        Ok(())
    );
}

#[test]
fn management_refusals_use_the_same_codes_at_the_commit_point() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../contracts/direct/v1/management.json");
    let examples: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let client = client();
    for case in examples["refusals"].as_array().unwrap() {
        let mut active = claim(&client);
        match case["state"].as_str().unwrap() {
            "consumed" => active.consumed = true,
            "withdrawn" => {}
            "expired" => active.expires_at = 19,
            "disabled" => active.enabled = false,
            "disconnected" => active.channel_active = false,
            "deadline" => active.decision_deadline = 19,
            other => panic!("unknown claim state {other}"),
        }
        let claim = (case["state"] != "withdrawn").then_some(active);
        let RequestBody::Direct { operation } = request(decision("approve")) else {
            panic!()
        };
        let refusal = operation
            .authorize(Principal::LocalLaunch, "issuer", "r", 19, claim)
            .unwrap_err();
        let reply = Event::from_error(Some("request".into()), &refusal.error());
        assert_eq!(serde_json::to_value(reply).unwrap()["code"], case["code"]);
    }
}
