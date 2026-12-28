use ed25519_dalek::SigningKey;
use serde_json::Value;

use super::*;
use crate::{
    decision::{comparison, device, Decision},
    invitation::Invitation,
    signal::{Context, Selected, Signal, Trust},
    wire::*,
};

fn vectors() -> Value {
    serde_json::from_str(include_str!("../../../../contracts/direct/v1/vectors.json")).unwrap()
}
fn text(v: &Value) -> &str {
    v.as_str().unwrap()
}
fn bytes(v: &Value) -> [u8; 32] {
    fixed(text(v)).unwrap()
}
fn items(v: &Value) -> &[Value] {
    v.as_array().unwrap()
}
fn signing(label: &str) -> SigningKey {
    SigningKey::from_bytes(&hash(format!("fixture/{label}").as_bytes()))
}
fn parsed(v: &Value) -> Result<Signal> {
    let role = if v["role"] == "computer" {
        Role::Computer
    } else {
        Role::Client
    };
    let admission = signing(&format!(
        "{} {}",
        text(&v["context"]["mode"]),
        text(&v["role"])
    ));
    Signal::receive(&v.to_string(), role, admission.verifying_key().to_bytes())
}
fn secret(v: &Value) -> [u8; 32] {
    bytes(&v["invitation"]["secret"])
}
fn trusted(v: &Value, record: &Value) -> Trust<'static> {
    let role = record["role"].as_str().unwrap();
    let pin = signing(role).verifying_key().to_bytes();
    assert_eq!(
        encode(pin),
        v["reconnect"]["signals"][usize::from(role == "computer")]["body"]["identity"]
    );
    Trust::Reconnect {
        pin,
        local_max: 1,
        remote_max: 1,
    }
}

#[tokio::test]
async fn only_a_strictly_later_signed_offer_can_replace_the_current_dial() {
    use crate::signal::{Attempt, Retry};

    let v = vectors();
    let record = &v["reconnect"]["signals"][0];
    let original = parsed(record).unwrap();
    let trust = trusted(&v, record);
    let (offer, _) = original.check_offer(trust).unwrap();
    let mut context = original.context;
    context.deadline = now().unwrap() + 10_000;
    let signer = signing("reconnect client");
    let current = Attempt {
        context: context.clone(),
        identity: &signing("computer"),
        admission: &signing("reconnect computer"),
        remote_admission: signer.verifying_key().to_bytes(),
        trust,
        deadline: crate::signal::dial_deadline(),
        cancel: CancellationToken::new(),
    };
    let retry = Retry {
        used: &Default::default(),
        next: &mut None,
    };
    let (mut client, mut host) = Wire::pair();
    let send = async {
        for delta in [-1, 0, 1] {
            context.deadline = current.context.deadline + delta;
            context.attempt = encode(fresh().unwrap());
            let signal = Signal::offer(&context, &offer, &signing("client"), None).unwrap();
            client.send(signal.signed(&signer).unwrap()).await.unwrap();
        }
    };
    let ((), replacement) =
        within(async { tokio::join!(send, current.replacement(&mut host, &retry)) }).await;
    assert_eq!(replacement.context.deadline, current.context.deadline + 1);
}

#[test]
fn invitation_encodings_expiry_and_every_key_class() {
    let v = vectors();
    let wall = v["pair"]["now"].as_i64().unwrap();
    for (uri, expected) in [
        (&v["uri"], &v["invitation_signed_bytes"]),
        (&v["ssh"]["uri"], &v["ssh"]["signed_bytes"]),
    ] {
        let parsed = Invitation::parse(text(uri), wall).unwrap();
        assert_eq!(
            encode(&*frame("invitation", &parsed.invitation).unwrap()),
            *expected
        );
    }
    for case in items(&v["malformed"]) {
        let uri = format!("octoboard+direct://v1/{}", encode(text(&case["text"])));
        assert!(Invitation::parse(&uri, wall).is_err());
    }
    let context: Context =
        serde_json::from_value(v["pair"]["signals"][0]["context"].clone()).unwrap();
    for case in items(&v["remote_time"]) {
        let at = case["at"].as_i64().unwrap();
        let ok = if case["record"] == "invitation" {
            Invitation::parse(text(&v["uri"]), at).is_ok()
        } else {
            context.check_time(at).is_ok()
        };
        assert_eq!(ok, case["expected"] == "current");
    }
    let local = Secret::generate().unwrap();
    Ed25519KeyPair::from_pkcs8(&local.0).unwrap();
    for bad in items(&v["invalid_keys"]) {
        assert!(key(text(&bad["key"])).is_err());
        assert!(discovery::validate_key(bytes(&bad["key"])).is_err());
    }
}

#[test]
fn both_signed_exchanges_and_probe_domains_match_the_contract() {
    let v = vectors();
    let secret = secret(&v);
    for mode in ["pair", "reconnect"] {
        let a = &v[mode];
        let signed = &a["signed_bytes"];
        let signals = items(&a["signals"]);
        let mut offers = Vec::new();
        for (i, signal) in signals.iter().enumerate() {
            let parsed = parsed(signal).unwrap();
            assert_eq!(
                encode(&*frame("signal", &parsed).unwrap()),
                signed["signal"][i]
            );
            let index = 1 - i % 2;
            let role = [Role::Computer, Role::Client][index];
            let name = text(&signal["role"]);
            let identity = signing(name);
            let admission = signing(&format!("{mode} {name}"));
            let exchange = bytes(&a["exchange"]);
            for (kind, purpose) in ["proof", "probe"].into_iter().enumerate() {
                let m = discovery::message(&exchange, role, kind as u8);
                assert_eq!(encode(m), signed[purpose][index]);
                if kind == 1 {
                    let mut packet = vec![0];
                    packet.extend(fixed::<64>(&sign(&identity, &m)).unwrap());
                    assert_eq!(encode(packet), a["probes"][index]);
                }
            }
            if i >= 2 {
                assert_eq!(
                    parsed.check_proof(identity.verifying_key().to_bytes(), &exchange),
                    Ok(None)
                );
                continue;
            }
            let mut admission_record = a["admission"][index].clone();
            let sig = admission_record
                .as_object_mut()
                .unwrap()
                .remove("signature")
                .unwrap();
            admission_record.sort_all_objects();
            let payload = frame("admission", &admission_record).unwrap();
            assert_eq!(encode(&*payload), signed["admission"][index]);
            assert_eq!(sign(&admission, &payload), sig);
            if role == Role::Client {
                let auth = parsed
                    .context
                    .admission(
                        role,
                        text(&admission_record["client"]),
                        &admission,
                        admission_record["expires_at"].as_i64().unwrap(),
                    )
                    .unwrap();
                assert_eq!(
                    serde_json::from_slice::<Value>(&decode(&auth[7..]).unwrap()).unwrap(),
                    a["admission"][index]
                );
            }
            let trust = match (mode, role) {
                ("pair", Role::Computer) => Trust::Invitation {
                    secret: &secret,
                    computer: bytes(&v["invitation"]["computer"]),
                },
                ("pair", Role::Client) => Trust::Enroll(&secret),
                _ => trusted(&v, signal),
            };
            let (offer, max) = parsed.check_offer(trust).unwrap();
            assert_eq!(max, 1);
            assert_eq!(
                encode(&*parsed.offer_bytes().unwrap()),
                signed["offer"][index]
            );
            let local = Signal::offer(
                &parsed.context,
                &offer,
                &identity,
                (mode == "pair").then_some(&secret[..]),
            )
            .unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&local.signed(&admission).unwrap()).unwrap(),
                *signal
            );
            assert_eq!(
                encode(hash(&frame("binding", &parsed.context).unwrap())),
                a["binding"]
            );
            offers.push(offer);
        }
        for (local, remote) in [(&offers[0], &offers[1]), (&offers[1], &offers[0])] {
            assert_eq!(
                encode(discovery::transcript(&bytes(&a["binding"]), local, remote)),
                a["exchange"]
            );
        }
        assert_eq!(
            encode(hash(&decode(text(&a["transcript"])).unwrap())),
            a["exchange"]
        );
    }
    let a = &v["pair"];
    let code = comparison(
        &secret,
        text(&a["exchange"]),
        text(&a["peer"][2]["body"]["Nc"]),
        text(&a["peer"][1]["body"]["Ns"]),
    )
    .unwrap();
    assert_eq!(code.as_slice(), text(&a["code"]).as_bytes());
    assert_eq!(
        encode(device(bytes(&a["signals"][0]["body"]["identity"])).unwrap()),
        a["peer"][4]["body"]["device"]
    );
}

#[test]
fn forged_envelopes_and_authenticated_inner_refusals_in_both_directions() {
    let v = vectors();
    for case in items(&v["substitutions"]) {
        let mut signal = v["pair"]["signals"][0].clone();
        let mut slot = &mut signal;
        for field in text(&case["field"]).split('.') {
            slot = if let Ok(index) = field.parse::<usize>() {
                &mut slot[index]
            } else {
                &mut slot[field]
            };
        }
        *slot = case["value"].clone();
        assert!(Signal::receive(
            &signal.to_string(),
            Role::Client,
            bytes(&v["pair"]["admission"][0]["client"])
        )
        .is_err());
    }
    for case in items(&v["inner_refusals"]) {
        let signal = &case["signal"];
        let signed = parsed(signal).unwrap();
        let role = text(&signal["role"]);
        let secret = secret(&v);
        let result = if signal["body"]["kind"] == "proof" {
            signed
                .check_proof(
                    signing(role).verifying_key().to_bytes(),
                    &bytes(&v["pair"]["exchange"]),
                )
                .map(|_| ())
        } else {
            let trust = if case["reason"] == "pin" {
                Trust::Reconnect {
                    pin: bytes(&case["pinned"]),
                    local_max: 1,
                    remote_max: 1,
                }
            } else if role == "computer" {
                Trust::Invitation {
                    secret: &secret,
                    computer: bytes(&v["invitation"]["computer"]),
                }
            } else {
                Trust::Enroll(&secret)
            };
            signed.check_offer(trust).map(|_| ())
        };
        assert_eq!(
            result,
            Err(if case["expected"] == "mismatch" {
                Error::PinMismatch
            } else if case["reason"] == "exchange" {
                Error::Invalid
            } else {
                Error::InvalidProof
            })
        );
    }
}

#[test]
fn signed_records_follow_the_lan_endpoint_contract() {
    let v = vectors();
    let pair = &v["pair"];
    let exchange = bytes(&pair["exchange"]);
    let cases = items(&v["lan_cases"]);
    assert!(!cases.is_empty());

    for case in cases {
        let phase = usize::try_from(case["phase"].as_u64().unwrap()).unwrap();
        let name = text(&case["name"]);
        let mut signal = items(&pair["signals"])[phase].clone();
        let role = text(&signal["role"]).to_owned();
        let admission = signing(&format!("pair {role}"));
        signal["context"]["attempt"] = case["attempt"].clone();
        signal["body"]["lan"] = case["lan"].clone();
        signal.as_object_mut().unwrap().remove("signature").unwrap();
        signal.sort_all_objects();
        signal["signature"] = sign(&admission, &frame("signal", &signal).unwrap()).into();

        if phase < 2 {
            assert!(matches!(parsed(&signal), Err(Error::Invalid)), "{name}");
            continue;
        }
        let result = parsed(&signal)
            .unwrap_or_else(|error| panic!("{name}: {error}"))
            .check_proof(signing(&role).verifying_key().to_bytes(), &exchange);
        let expected = if case["valid"].as_bool().unwrap() {
            Ok(Some(text(&case["lan"]).to_owned()))
        } else {
            Err(Error::Invalid)
        };
        assert_eq!(result, expected, "{name}");
    }
}

#[test]
fn signed_version_changes_update_only_the_authenticated_role() {
    let v = vectors();
    for case in items(&v["version_changes"]) {
        let signal = &case["signal"];
        let mut grant: Grant = serde_json::from_value(case["saved"]["grant"].clone()).unwrap();
        assert_eq!(encode(grant.digest().unwrap()), case["saved"]["grant_hash"]);
        let computer = signal["role"] == "computer";
        let remote = if computer {
            &mut grant.computer_max
        } else {
            &mut grant.client_max
        };
        let result = parsed(signal).unwrap().check_offer(Trust::Reconnect {
            pin: signing(text(&signal["role"])).verifying_key().to_bytes(),
            local_max: 1,
            remote_max: *remote,
        });
        if case["expected"] == "accept" {
            *remote = result.unwrap().1;
        } else {
            assert_eq!(result.err(), Some(Error::Incompatible));
        }
        assert_eq!(
            serde_json::to_value(&grant).unwrap(),
            case["after"]["grant"]
        );
        assert_eq!(encode(grant.digest().unwrap()), case["after"]["grant_hash"]);
    }
    let case = &v["reconnect_refusals"][0];
    assert_eq!(
        parsed(&case["signal"])
            .unwrap()
            .check_offer(Trust::Reconnect {
                pin: signing("client").verifying_key().to_bytes(),
                local_max: 1,
                remote_max: case["saved_client_max"].as_u64().unwrap() as u16
            })
            .err(),
        Some(Error::Incompatible)
    );
}

fn framed(v: &Value) -> Vec<u8> {
    let payload = v.to_string();
    let mut bytes = (payload.len() as u32).to_be_bytes().to_vec();
    bytes.extend(payload.as_bytes());
    bytes
}

async fn send_record(writer: &mut Writer, v: &Value) {
    let bytes = framed(v);
    let mut remaining = &bytes[..];
    while !remaining.is_empty() {
        remaining = &remaining[writer.write(remaining).await.unwrap()..];
    }
}

#[tokio::test]
async fn wrong_order_repeats_commitment_and_grant_switch_abort_real_decision_streams() {
    let v = vectors();
    for case in items(&v["peer_refusals"]) {
        let (computer, client) = peers(Route::V4, CancellationToken::new()).await.unwrap();
        let records = items(&case["records"]);
        let exchange = bytes(&v["pair"]["exchange"]);
        let secret = secret(&v);
        if case["reason"] == "repeat" {
            let mut real = Decision::new(
                Selected {
                    connection: client,
                    exchange,
                    peer: bytes(&v["invitation"]["computer"]),
                    remote_max: 1,
                },
                true,
            )
            .await
            .unwrap();
            let fixture = async {
                let (mut writer, mut reader) = computer.accept().await.unwrap();
                assert!(reader.read(&mut [0; 1028]).await.unwrap().is_some());
                send_record(&mut writer, &records[1]).await;
                assert!(reader.read(&mut [0; 1028]).await.unwrap().is_some());
                send_record(&mut writer, &records[2]).await;
                (writer, reader)
            };
            let (result, _held) = within(async {
                tokio::join!(
                    real.enroll(
                        serde_json::from_value(records[0]["body"]["profile"].clone()).unwrap(),
                        bytes(&records[0]["body"]["client"]),
                        &secret
                    ),
                    fixture
                )
            })
            .await;
            assert_eq!(result.err(), Some(Error::Invalid));
            continue;
        }
        let (mut writer, mut reader) = client.open().await.unwrap();
        let order = case["reason"] == "order";
        if order {
            let batch = [framed(&records[0]), framed(&records[1])].concat();
            assert_eq!(writer.write(&batch).await.unwrap(), batch.len());
        } else {
            send_record(&mut writer, &records[0]).await;
        }
        let mut server = Decision::new(
            Selected {
                connection: computer,
                exchange,
                peer: bytes(&v["pair"]["signals"][0]["body"]["identity"]),
                remote_max: 1,
            },
            false,
        )
        .await
        .unwrap();
        let fixture = async {
            if !order {
                assert!(reader.read(&mut [0; 1028]).await.unwrap().is_some());
                send_record(&mut writer, &records[2]).await;
            }
        };
        let (result, ()) =
            within(async { tokio::join!(server.enrollment(&secret), fixture) }).await;
        assert_eq!(result.err(), Some(Error::Invalid));
    }
    let (computer, client) = peers(Route::V4, CancellationToken::new()).await.unwrap();
    let (mut writer, _reader) = client.open().await.unwrap();
    let case = &v["reconnect_refusals"][1];
    send_record(&mut writer, &case["peer"]).await;
    let mut server = Decision::new(
        Selected {
            connection: computer,
            exchange: bytes(&v["reconnect"]["exchange"]),
            peer: bytes(&v["reconnect"]["signals"][0]["body"]["identity"]),
            remote_max: 1,
        },
        false,
    )
    .await
    .unwrap();
    assert_eq!(
        server
            .expect_resume(bytes(&case["authenticated_device"]))
            .await,
        Err(Error::Invalid)
    );
}
