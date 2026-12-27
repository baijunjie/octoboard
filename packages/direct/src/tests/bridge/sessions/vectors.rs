//! Fixed vectors use reserved IPs. Replay each mutation against live offers
//! with fresh loopback candidates and a valid outer admission signature.
use super::*;
use crate::{invitation::Invitation, signal::Signal};
use ed25519_dalek::SigningKey;

pub(super) struct Mutation {
    case: Value,
    admission: SigningKey,
    identity: Option<SigningKey>,
}
impl Mutation {
    pub fn matches(&self, frame: &Value) -> bool {
        let original = &self.case["signal"];
        frame["role"] == original["role"] && frame["body"]["kind"] == original["body"]["kind"]
    }

    pub fn signed(&self, mut frame: Value) -> String {
        frame.as_object_mut().unwrap().remove("signature");
        let original = &self.case["signal"]["body"];
        match self.case["reason"].as_str() {
            Some("pin") | None => {
                let key = self.identity.as_ref().unwrap();
                frame["body"]["identity"] = encode(key.verifying_key().to_bytes()).into();
                frame["body"]["max_version"] = original["max_version"].clone();
                let unsigned: Signal = serde_json::from_value(frame.clone()).unwrap();
                frame["body"]["signature"] = sign(key, &unsigned.offer_bytes().unwrap()).into();
            }
            Some("exchange") => frame["body"]["exchange"] = original["exchange"].clone(),
            Some("mac") => frame["body"]["mac"] = original["mac"].clone(),
            Some("identity" | "role" | "kind") => {
                frame["body"]["signature"] = original["signature"].clone()
            }
            _ => panic!("unhandled rejection case"),
        }
        let modified: Signal = serde_json::from_value(frame).unwrap();
        modified.signed(&self.admission).unwrap()
    }
}

fn cases() -> Value {
    serde_json::from_str(include_str!(
        "../../../../../../contracts/direct/v1/vectors.json"
    ))
    .unwrap()
}

#[derive(serde::Deserialize)]
struct ClientSecrets {
    identity: Secret,
    admission: Secret,
}

async fn exercise(case: &Value) {
    let peers = Peers::new().await;
    let from_host = case["signal"]["role"] == "computer";
    let mut link = None;
    let mut grant = None;
    let (mut registration, admission, mut identity) = if case["signal"]["context"]["mode"] == "pair"
    {
        let (uri, reg) = Registration::invite(
            &peers.private,
            "Studio".into(),
            "wss://direct.example.org".into(),
            None,
        )
        .unwrap();
        peers.client.inspect(uri.expose()).unwrap();
        let admission = if from_host {
            reg.test_room_signer()
        } else {
            Invitation::parse(uri.expose(), now().unwrap())
                .unwrap()
                .invitation
                .admission()
                .unwrap()
        };
        link = Some(uri);
        (reg, admission, None)
    } else {
        let (host, saved, client) = peers.pair().await;
        client.close();
        drop(host);
        let secrets: ClientSecrets =
            serde_json::from_slice(&peers.client.store.load(&saved).await.unwrap()).unwrap();
        if case["expected"] == "incompatible" {
            peers
                .store
                .0
                .lock()
                .unwrap()
                .as_mut()
                .unwrap()
                .grant
                .client_max = 2;
        }
        let reg = peers.registration();
        grant = Some(saved);
        if from_host {
            let room = reg.test_room_signer();
            (
                reg,
                room,
                Some(Secret(peers.private.clone()).signing().unwrap()),
            )
        } else {
            (
                reg,
                secrets.admission.signing().unwrap(),
                Some(secrets.identity.signing().unwrap()),
            )
        }
    };
    if case["reason"] == "pin" {
        identity = Some(Secret::generate().unwrap().signing().unwrap());
    }
    peers.service.room.lock().unwrap().mutation = Some(Mutation {
        case: case.clone(),
        admission,
        identity,
    });
    let token = CancellationToken::new();
    let mut mail = registration
        .register(&*peers.service, &token)
        .await
        .unwrap();
    let host = registration.accept(
        &mut *mail,
        &*peers.service,
        &peers.store,
        token.child_token(),
    );
    let client = async {
        if let Some(uri) = link {
            let profile = Profile {
                name: "Laptop".into(),
                kind: DeviceKind::Computer,
            };
            peers
                .client
                .pair(uri, profile, token.child_token())
                .await
                .map(drop)
        } else {
            peers
                .client
                .reconnect(grant.clone().unwrap(), token.child_token())
                .await
                .map(drop)
        }
    };
    if case["expected"] == "accept" {
        let (incoming, connected) = tokio::join!(host, client);
        assert!(matches!(incoming, Ok(Incoming::Ready(_))));
        connected.unwrap();
        let mut updated = grant.unwrap();
        if from_host {
            updated.computer_max = 2;
            let keys = peers.client.store.load(&updated).await.unwrap();
            crate::client::Keys::parse(&keys, &updated).unwrap();
        } else {
            updated.client_max = 2;
            assert!(peers.store.0.lock().unwrap().as_ref().unwrap().grant == updated);
        }
        return;
    }
    let (rejected_by_client, error) = tokio::select! {
        result = host => (false,result.err()),
        result = client => (true,result.err()),
    };
    assert_eq!(rejected_by_client, from_host);
    let expected = match case["expected"].as_str().unwrap() {
        "incompatible" => Error::Incompatible,
        "mismatch" => Error::PinMismatch,
        "invalid" if case["reason"] == "exchange" => Error::Invalid,
        "invalid" => Error::InvalidProof,
        _ => unreachable!(),
    };
    assert_eq!(error, Some(expected));
    assert_eq!(peers.store.0.lock().unwrap().is_some(), grant.is_some());
}

#[tokio::test]
async fn both_endpoints_reject_inner_refusals_and_persist_only_signed_version_increases() {
    let vectors = cases();
    for section in ["inner_refusals", "version_changes"] {
        for case in vectors[section].as_array().unwrap() {
            within(exercise(case)).await;
        }
    }
}

struct InterruptedCommit<'a> {
    store: &'a Store,
    written: tokio::sync::Notify,
}

impl Authority for InterruptedCommit<'_> {
    fn authorize(&self) -> BoxFuture<'_, Result<()>> {
        self.store.authorize()
    }

    fn committed_client_max(&self, _: &Grant) -> Result<u16> {
        Ok(self
            .store
            .0
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .grant
            .client_max)
    }

    fn commit<'a>(
        &'a self,
        previous: Option<&'a Grant>,
        next: &'a ComputerGrant,
    ) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            self.store.commit(previous, next).await?;
            if previous.unwrap().client_max < next.grant.client_max {
                self.written.notify_one();
                std::future::pending().await
            } else {
                Ok(())
            }
        })
    }
}

#[tokio::test]
async fn cancelling_after_a_version_commit_preserves_the_floor_and_consumed_offers() {
    let peers = Peers::new().await;
    let (host, grant, client) = within(peers.pair()).await;
    client.close();
    drop(host);
    let secrets: ClientSecrets =
        serde_json::from_slice(&peers.client.store.load(&grant).await.unwrap()).unwrap();
    let case = cases()["version_changes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|case| case["signal"]["role"] == "client" && case["expected"] == "accept")
        .unwrap()
        .clone();
    let (capture, mut captured) = oneshot::channel();
    {
        let mut room = peers.service.room.lock().unwrap();
        room.capture_offer = Some(capture);
        room.mutation = Some(Mutation {
            case,
            admission: secrets.admission.signing().unwrap(),
            identity: Some(secrets.identity.signing().unwrap()),
        });
    }
    let authority = InterruptedCommit {
        store: &peers.store,
        written: Default::default(),
    };
    let token = CancellationToken::new();
    let mut reg = peers.registration();
    let mut mail = reg.register(&*peers.service, &token).await.unwrap();
    within(async {
        tokio::select! {
            _ = authority.written.notified() => {},
            _ = reg.accept(&mut *mail, &*peers.service, &authority, token.child_token()) => panic!("commit returned"),
            _ = peers.client.reconnect(grant.clone(), token.child_token()) => panic!("unexpected ready"),
        }
    }).await;
    assert_eq!(authority.committed_client_max(&grant).unwrap(), 2);

    // Switch the mailbox as a wake would. Rebuilding the registration would
    // admit the captured offer a second time.
    let mut mail = reg.register(&*peers.service, &token).await.unwrap();
    let replay = captured.try_recv().unwrap();
    peers
        .service
        .room
        .lock()
        .unwrap()
        .computer
        .as_ref()
        .unwrap()
        .try_send(replay)
        .unwrap();
    assert_eq!(
        within(reg.accept(&mut *mail, &*peers.service, &authority, token.child_token()))
            .await
            .err(),
        Some(Error::Invalid)
    );
    let mutation = peers.service.room.lock().unwrap().mutation.take();
    let error = within(async {
        tokio::select! {
            result = reg.accept(&mut *mail, &*peers.service, &authority, token.child_token()) => result.err(),
            _ = peers.client.reconnect(grant.clone(), token.child_token()) => panic!("downgrade reached the client"),
        }
    }).await;
    assert_eq!(error, Some(Error::Incompatible));
    peers.service.room.lock().unwrap().mutation = mutation;
    let (host, client) = within(async {
        tokio::join!(
            reg.accept(&mut *mail, &*peers.service, &authority, token.child_token()),
            peers.client.reconnect(grant, token.child_token())
        )
    })
    .await;
    assert!(matches!(host, Ok(Incoming::Ready(_))));
    client.unwrap().close();
}
