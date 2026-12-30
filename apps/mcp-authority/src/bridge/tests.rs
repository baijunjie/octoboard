use octoboard_mcp_device::{DeviceKey, Purpose};
use tempfile::TempDir;

use super::*;
use crate::Operator;

const ZONE: &str = "secure.mcp.example.test";
const FIRST: &str = "00000000000000000000000000000001";
const SECOND: &str = "00000000000000000000000000000002";
const THIRD: &str = "00000000000000000000000000000003";
const STREAM: &str = "00000000000000000000000000000004";

struct Fixture {
    directory: TempDir,
    path: PathBuf,
    operator: Operator,
    session: Session,
}

impl Fixture {
    fn create() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("registry.sqlite");
        let operator = Operator::create(&path, ZONE).unwrap();
        let session = Session::new(path.clone(), ZONE.to_owned()).unwrap();
        Self {
            directory,
            path,
            operator,
            session,
        }
    }

    fn key(&self, name: &str) -> DeviceKey {
        DeviceKey::create(&self.directory.path().join(name)).unwrap()
    }

    fn enroll(&mut self, key: &DeviceKey) -> Binding {
        let approval = self.operator.approve_enrollment(key.public_key()).unwrap();
        let proof = key.prove(approval.nonce(), Purpose::Enroll { zone: ZONE });
        self.operator.complete(approval, &proof).unwrap()
    }

    fn replace(&mut self, previous: &Binding, key: &DeviceKey) -> Binding {
        let approval = self
            .operator
            .approve_replacement(previous, key.public_key())
            .unwrap();
        let proof = key.prove(approval.nonce(), Purpose::Replace { current: previous });
        self.operator.complete(approval, &proof).unwrap()
    }
}

fn request(session: &mut Session, message: Value) -> Value {
    session.handle(message).unwrap().expect("decision")
}

fn begin(session: &mut Session, id: &str, route: &Binding) -> Value {
    request(session, json!({"op":"begin", "id":id, "binding":route}))
}

fn challenge_reply(challenge: Value, id: &str) -> (Nonce, Nonce) {
    let nonce = serde_json::from_value(challenge["nonce"].clone()).unwrap();
    let connection = serde_json::from_value(challenge["connection"].clone()).unwrap();
    assert_eq!(
        challenge,
        json!({"op":"challenge","id":id,"nonce":nonce,"connection":connection})
    );
    (nonce, connection)
}

fn finish(session: &mut Session, id: &str, proof: Proof) -> Value {
    request(
        session,
        json!({"op":"finish","id":id,"proof":proof.as_slice()}),
    )
}

fn register(session: &mut Session, id: &str, route: &Binding, key: &DeviceKey) {
    let (nonce, connection) = challenge_reply(begin(session, id, route), id);
    let proof = key.prove(nonce, Purpose::Tunnel { route, connection });
    assert_eq!(
        finish(session, id, proof),
        json!({"op":"ready","id":id,"hostname":route.hostname})
    );
}

fn open(session: &mut Session, id: &str) -> Value {
    request(session, json!({"op":"open","id":id,"stream":STREAM}))
}

#[test]
fn proof_for_another_live_registration_is_refused_and_its_challenge_is_consumed() {
    let mut fx = Fixture::create();
    let key = fx.key("device.key");
    let route = fx.enroll(&key);
    let (first_nonce, first_connection) =
        challenge_reply(begin(&mut fx.session, FIRST, &route), FIRST);
    let (nonce, connection) = challenge_reply(begin(&mut fx.session, SECOND, &route), SECOND);
    assert_ne!(first_nonce, nonce);
    assert_ne!(first_connection, connection);

    let wrong = key.prove(
        nonce,
        Purpose::Tunnel {
            route: &route,
            connection: first_connection,
        },
    );
    assert_eq!(
        finish(&mut fx.session, SECOND, wrong),
        json!({"op":"deny","id":SECOND})
    );
    let right = key.prove(
        nonce,
        Purpose::Tunnel {
            route: &route,
            connection,
        },
    );
    assert_eq!(
        finish(&mut fx.session, SECOND, right),
        json!({"op":"deny","id":SECOND})
    );

    let first_proof = key.prove(
        first_nonce,
        Purpose::Tunnel {
            route: &route,
            connection: first_connection,
        },
    );
    assert_eq!(
        finish(&mut fx.session, FIRST, first_proof),
        json!({"op":"ready","id":FIRST,"hostname":route.hostname})
    );
    assert_eq!(
        open(&mut fx.session, FIRST),
        json!({"op":"allow","id":FIRST,"stream":STREAM})
    );
    assert_eq!(
        open(&mut fx.session, SECOND),
        json!({"op":"revoke","id":SECOND})
    );

    let mut next = Session::new(fx.path.clone(), ZONE.to_owned()).unwrap();
    assert_eq!(open(&mut next, FIRST), json!({"op":"revoke","id":FIRST}));
    challenge_reply(begin(&mut next, FIRST, &route), FIRST);
    assert_eq!(
        finish(&mut next, FIRST, first_proof),
        json!({"op":"deny","id":FIRST})
    );
}

#[test]
fn revoked_binding_cannot_finish_an_exchange_or_open_a_stream_before_notification() {
    let mut fx = Fixture::create();
    let first = fx.key("first.key");
    let second = fx.key("second.key");
    let a = fx.enroll(&first);
    let b = fx.enroll(&second);
    register(&mut fx.session, FIRST, &a, &first);
    register(&mut fx.session, SECOND, &b, &second);
    let (nonce, connection) = challenge_reply(begin(&mut fx.session, THIRD, &a), THIRD);
    let proof = first.prove(
        nonce,
        Purpose::Tunnel {
            route: &a,
            connection,
        },
    );

    fx.operator.revoke(&a).unwrap();
    assert_eq!(
        finish(&mut fx.session, THIRD, proof),
        json!({"op":"deny","id":THIRD})
    );
    assert_eq!(
        open(&mut fx.session, FIRST),
        json!({"op":"revoke","id":FIRST})
    );
    assert_eq!(
        begin(&mut fx.session, FIRST, &a),
        json!({"op":"deny","id":FIRST})
    );
    assert_eq!(
        open(&mut fx.session, SECOND),
        json!({"op":"allow","id":SECOND,"stream":STREAM})
    );
}

#[test]
fn reconciliation_retires_only_the_replaced_binding() {
    let mut fx = Fixture::create();
    let first = fx.key("first.key");
    let second = fx.key("second.key");
    let replacement = fx.key("replacement.key");
    let a = fx.enroll(&first);
    let b = fx.enroll(&second);
    register(&mut fx.session, FIRST, &a, &first);
    register(&mut fx.session, SECOND, &b, &second);

    let current = fx.replace(&a, &replacement);
    assert_eq!(current.hostname, a.hostname);
    assert_eq!(
        fx.session.reconcile().unwrap(),
        [json!({"op":"revoke","id":FIRST})]
    );
    assert!(fx.session.reconcile().unwrap().is_empty());

    register(&mut fx.session, THIRD, &current, &replacement);
    assert!(fx
        .session
        .handle(json!({"op":"forget","id":FIRST}))
        .unwrap()
        .is_none());
    assert_eq!(
        open(&mut fx.session, THIRD),
        json!({"op":"allow","id":THIRD,"stream":STREAM})
    );
    assert_eq!(
        open(&mut fx.session, SECOND),
        json!({"op":"allow","id":SECOND,"stream":STREAM})
    );
}

#[test]
fn control_plane_cannot_manage_the_registry() {
    let mut fx = Fixture::create();
    let key = fx.key("device.key");
    let route = fx.enroll(&key);
    register(&mut fx.session, FIRST, &route, &key);

    for op in ["enroll", "replace", "revoke", "export", "sign"] {
        let result = fx
            .session
            .handle(json!({"op":op,"id":FIRST,"binding":route}));
        assert!(
            matches!(result, Err(Error::Refused)),
            "{op} should be refused"
        );
    }
    assert_eq!(
        open(&mut fx.session, FIRST),
        json!({"op":"allow","id":FIRST,"stream":STREAM})
    );
}

#[test]
fn a_registry_read_failure_invalidates_the_control_exchange() {
    let mut fx = Fixture::create();
    let key = fx.key("device.key");
    let route = fx.enroll(&key);
    register(&mut fx.session, FIRST, &route, &key);
    let database = rusqlite::Connection::open(&fx.path).unwrap();

    // Keep the registry metadata readable while simulating damaged route
    // storage. A missing route table is a failed authorization service.
    database
        .execute("ALTER TABLE routes RENAME TO unavailable_routes", [])
        .unwrap();
    let failure = fx
        .session
        .handle(json!({"op":"open","id":FIRST,"stream":STREAM}));
    assert!(matches!(failure, Err(Error::Storage(_))));
    assert!(matches!(fx.session.reconcile(), Err(Error::Storage(_))));
}
