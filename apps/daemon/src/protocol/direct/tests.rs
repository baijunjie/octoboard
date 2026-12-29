use super::*;
use crate::coordinator::direct::Refusal;
use crate::protocol::Event;
use serde_json::{json, Value};

#[test]
fn management_examples_match_the_wire_and_only_the_private_reply_contains_the_invitation() {
    let directory =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../contracts/direct/v1");
    let vectors: Value =
        serde_json::from_slice(&std::fs::read(directory.join("vectors.json")).unwrap()).unwrap();
    let text = |value: &Value| value.as_str().unwrap().to_owned();
    let pair = &vectors["pair"];
    let device = DirectDevice {
        device: text(&pair["peer"][4]["body"]["device"]),
        name: text(&pair["peer"][0]["body"]["profile"]["name"]),
        kind: DirectDeviceKind::Computer,
        connected: false,
        current: None,
        paired_at: pair["now"].as_i64().unwrap() + 5000,
        last_used_at: None,
        source: DirectSource {
            channel: DirectChannel::SharedOwner,
        },
    };
    let uri = text(&vectors["uri"]);
    let expires_at = vectors["invitation"]["expires_at"].as_i64().unwrap();
    let qr = crate::connection_details::qr_modules(&uri)
        .unwrap()
        .into_iter()
        .map(|row| {
            row.into_iter()
                .map(|bit| if bit { '1' } else { '0' })
                .collect()
        })
        .collect();
    let reply = |result| Event::DirectResult {
        id: Some("request".into()),
        result,
    };
    let invitation = reply(DirectResult::Invitation {
        pairing: text(&vectors["pairing"]),
        expires_at,
        uri: uri.clone(),
        qr,
    });
    assert!(!format!("{invitation:?}").contains(&uri));
    assert!(!format!(
        "{:?}",
        DirectOperation::Pending {
            pairing: "private".into()
        }
    )
    .contains("private"));
    let receipt = serde_json::to_value(Event::DirectDevicePaired {
        device: device.clone(),
    })
    .unwrap();
    assert_eq!(
        receipt,
        json!({"type":"direct_device_paired","device":{
            "device": device.device, "name":"Blue client","kind":"computer","connected":false,"paired_at":device.paired_at,"last_used_at":null,
            "source":{"channel":"shared_owner"}
        }})
    );
    let revision = "revision-2".to_owned();
    let examples = json!({
        "status": reply(DirectResult::Status { revision:revision.clone(), origin:text(&vectors["invitation"]["origin"]), enabled:true, service:DirectService::Online, failure:None }),
        "service_limited": reply(DirectResult::Status { revision:revision.clone(), origin:text(&vectors["invitation"]["origin"]), enabled:true, service:DirectService::Offline, failure:Some(DirectFailure::ServiceLimited) }),
        "roster_full": Event::from_error(Some("request".into()), &Refusal::Limit.error()),
        "invitation": invitation,
        "pending": reply(DirectResult::Pending { expires_at, client: Some(DirectClient {
            device: device.device.clone(), name:device.name.clone(), kind:device.kind, exchange:text(&pair["exchange"]), code:text(&pair["code"]),
        }) }),
        "applied": reply(DirectResult::Applied { revision:revision.clone() }),
        "devices": reply(DirectResult::Devices { revision:revision.clone(), devices:vec![device] }),
        "failed": Event::from_error(Some("request".into()), &Refusal::Expired.error()),
        "refusals": vectors["management_refusals"],
        "changed": Event::DirectAccessChanged { revision },
        "paired": receipt,
    });
    let path = directory.join("management.json");
    if std::env::var_os(crate::protocol::bindings::WRITE_VARIABLE).is_some_and(|value| value == "1")
    {
        std::fs::write(
            path,
            format!("{}\n", serde_json::to_string_pretty(&examples).unwrap()),
        )
        .unwrap();
    } else {
        assert_eq!(
            examples,
            serde_json::from_slice::<Value>(&std::fs::read(path).unwrap()).unwrap()
        );
    }
}
