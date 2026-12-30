use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::Barrier,
};

use octoboard_mcp_device::{Binding, DeviceKey, Purpose};
use rusqlite::{Connection, ErrorCode};
use tempfile::TempDir;

use crate::{Error, Operator, Request, Result, Verifier, VALID_FOR};

const ZONE: &str = "secure.mcp.example.test";
const CONNECTION: [u8; 32] = [8; 32];
const TRANSCRIPT: [u8; 32] = [9; 32];
const TUNNEL: Request = Request::Tunnel {
    connection: CONNECTION,
};
const TLS: Request = Request::Tls {
    transcript_sha256: TRANSCRIPT,
};

struct Registry {
    directory: TempDir,
    path: PathBuf,
    operator: Operator,
}

impl Registry {
    fn create() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("registry.sqlite");
        let operator = Operator::create(&path, ZONE).unwrap();
        Self {
            directory,
            path,
            operator,
        }
    }

    fn key(&self, name: &str) -> DeviceKey {
        DeviceKey::create(&self.directory.path().join(name)).unwrap()
    }

    fn verifier(&self) -> Verifier {
        Verifier::open(&self.path, ZONE).unwrap()
    }
}

fn enroll(operator: &mut Operator, key: &DeviceKey) -> Result<Binding> {
    let approval = operator.approve_enrollment(key.public_key())?;
    let proof = key.prove(approval.nonce(), Purpose::Enroll { zone: ZONE });
    operator.complete(approval, &proof)
}

fn dial(verifier: &mut Verifier, route: &Binding, key: &DeviceKey) -> Result<Binding> {
    let pending = verifier.begin(route, TUNNEL)?;
    let proof = key.prove(
        pending.nonce(),
        Purpose::Tunnel {
            route,
            connection: CONNECTION,
        },
    );
    verifier.register_tunnel(pending, CONNECTION, &proof)
}

fn refused<T>(result: Result<T>) {
    assert!(matches!(result, Err(Error::Refused)));
}

fn storage_error<T>(result: Result<T>, expected: ErrorCode) {
    match result {
        Err(Error::Storage(rusqlite::Error::SqliteFailure(error, _))) => {
            assert_eq!(error.code, expected)
        }
        Err(error) => panic!("expected SQLite {expected:?}, got {error:?}"),
        Ok(_) => panic!("expected SQLite {expected:?}"),
    }
}

fn already_exists<T>(result: Result<T>) {
    assert!(matches!(result, Err(Error::File(error)) if error.kind() == ErrorKind::AlreadyExists));
}

fn sqlite(path: &Path) -> Connection {
    Connection::open(path).unwrap()
}

#[test]
fn enrollment_needs_operator_intent_and_possession_and_reconnects_with_public_records_only() {
    let mut registry = Registry::create();
    let a = registry.key("a.key");
    let b = registry.key("b.key");
    let approval = registry
        .operator
        .approve_enrollment(a.public_key())
        .unwrap();
    let wrong = b.prove(approval.nonce(), Purpose::Enroll { zone: ZONE });
    refused(registry.operator.complete(approval, &wrong));
    let db = sqlite(&registry.path);
    let count = |table| {
        db.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
            row.get::<_, u32>(0)
        })
        .unwrap()
    };
    assert_eq!(count("routes"), 0);
    assert_eq!(count("keys"), 0);

    let route_a = enroll(&mut registry.operator, &a).unwrap();
    let route_b = enroll(&mut registry.operator, &b).unwrap();
    assert_ne!(route_a.device_id, route_b.device_id);
    assert_ne!(route_a.hostname, route_b.hostname);
    for route in [&route_a, &route_b] {
        let label = route.hostname.strip_suffix(&format!(".{ZONE}")).unwrap();
        assert_eq!(label.len(), 32);
        assert!(label
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)));
        let record = serde_json::to_value(route).unwrap();
        let fields = record.as_object().unwrap();
        assert_eq!(fields.len(), 4);
        assert!(["device_id", "hostname", "generation", "public_key"]
            .into_iter()
            .all(|name| fields.contains_key(name)));
        assert_eq!(*route, serde_json::from_value::<Binding>(record).unwrap());
    }
    let key_a = DeviceKey::open(&registry.directory.path().join("a.key")).unwrap();
    let key_b = DeviceKey::open(&registry.directory.path().join("b.key")).unwrap();
    for _ in 0..2 {
        let mut verifier = registry.verifier();
        assert_eq!(dial(&mut verifier, &route_a, &key_a).unwrap(), route_a);
        assert_eq!(dial(&mut verifier, &route_b, &key_b).unwrap(), route_b);
    }
    refused(enroll(&mut registry.operator, &a));
    assert_eq!(count("routes"), 2);
    assert_eq!(count("keys"), 2);
    let public_keys = db
        .prepare("SELECT public_key FROM keys")
        .unwrap()
        .query_map([], |row| row.get::<_, Vec<u8>>(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    assert!(public_keys.contains(&a.public_key().to_vec()));
    assert!(public_keys.contains(&b.public_key().to_vec()));
    let disk = fs::read(&registry.path).unwrap();
    for filename in ["a.key", "b.key"] {
        let private = fs::read(registry.directory.path().join(filename)).unwrap();
        assert!(!disk.windows(private.len()).any(|chunk| chunk == private));
    }
}

#[test]
fn copied_names_swapped_keys_and_unregistered_routes_are_refused() {
    let mut registry = Registry::create();
    let a = registry.key("a.key");
    let b = registry.key("b.key");
    let route_a = enroll(&mut registry.operator, &a).unwrap();
    let route_b = enroll(&mut registry.operator, &b).unwrap();
    let mut verifier = registry.verifier();
    for altered in [
        Binding {
            hostname: route_b.hostname.clone(),
            ..route_a.clone()
        },
        Binding {
            device_id: route_b.device_id,
            ..route_a.clone()
        },
        Binding {
            public_key: route_b.public_key,
            ..route_a.clone()
        },
        Binding {
            generation: u64::MAX,
            ..route_a.clone()
        },
    ] {
        refused(verifier.begin(&altered, TLS));
        refused(
            registry
                .operator
                .approve_replacement(&altered, b.public_key()),
        );
    }
    refused(dial(&mut verifier, &route_a, &b));
    assert_eq!(dial(&mut verifier, &route_a, &a).unwrap(), route_a);
    assert_eq!(dial(&mut verifier, &route_b, &b).unwrap(), route_b);
}

#[test]
fn request_proofs_cannot_cross_challenges_operations_connections_or_verifier_instances() {
    let mut registry = Registry::create();
    let key = registry.key("device.key");
    let route = enroll(&mut registry.operator, &key).unwrap();
    let purpose = Purpose::Tls {
        route: &route,
        transcript_sha256: TRANSCRIPT,
    };
    let mut verifier = registry.verifier();
    let mut other = registry.verifier();
    let pending = verifier.begin(&route, TLS).unwrap();
    let proof = key.prove(pending.nonce(), purpose);
    refused(other.authorize_tls(pending, TRANSCRIPT, &proof, |_| {
        panic!("foreign exchange signed")
    }));

    let pending = verifier.begin(&route, TLS).unwrap();
    refused(verifier.authorize_tls(pending, TRANSCRIPT, &proof, |_| {
        panic!("replayed proof signed")
    }));
    let pending = verifier.begin(&route, TLS).unwrap();
    let proof = key.prove(pending.nonce(), purpose);
    refused(verifier.authorize_tls(pending, [3; 32], &proof, |_| {
        panic!("wrong transcript authorized")
    }));

    let pending = verifier.begin(&route, TUNNEL).unwrap();
    let purpose_tunnel = Purpose::Tunnel {
        route: &route,
        connection: CONNECTION,
    };
    let proof = key.prove(pending.nonce(), purpose_tunnel);
    refused(verifier.authorize_tls(pending, TRANSCRIPT, &proof, |_| {
        panic!("tunnel proof signed")
    }));
    let pending = verifier.begin(&route, TUNNEL).unwrap();
    let proof = key.prove(pending.nonce(), purpose_tunnel);
    refused(verifier.register_tunnel(pending, [3; 32], &proof));

    let pending = verifier.begin(&route, TLS).unwrap();
    let proof = key.prove(pending.nonce(), purpose);
    assert_eq!(
        verifier
            .authorize_tls(pending, TRANSCRIPT, &proof, Binding::clone)
            .unwrap(),
        route
    );
    let pending = verifier.begin(&route, TLS).unwrap();
    refused(verifier.authorize_tls(pending, TRANSCRIPT, &proof, |_| {
        panic!("consumed proof signed")
    }));
}

#[test]
fn stale_or_future_challenges_never_reach_the_signing_callback() {
    let mut registry = Registry::create();
    let key = registry.key("device.key");
    let route = enroll(&mut registry.operator, &key).unwrap();
    let mut verifier = registry.verifier();
    for future in [false, true] {
        let mut pending = verifier.begin(&route, TLS).unwrap();
        if future {
            pending.challenge.wall += VALID_FOR;
        } else {
            pending.challenge.wall -= VALID_FOR;
        }
        let proof = key.prove(
            pending.nonce(),
            Purpose::Tls {
                route: &route,
                transcript_sha256: TRANSCRIPT,
            },
        );
        refused(verifier.authorize_tls(pending, TRANSCRIPT, &proof, |_| {
            panic!("expired challenge signed")
        }));
    }
    assert_eq!(dial(&mut verifier, &route, &key).unwrap(), route);
}

#[test]
fn racing_replacements_preserve_the_name_and_retire_the_previous_key() {
    let mut registry = Registry::create();
    let first = registry.key("first.key");
    let left = registry.key("left.key");
    let right = registry.key("right.key");
    let other = registry.key("other.key");
    let old = enroll(&mut registry.operator, &first).unwrap();
    let unaffected = enroll(&mut registry.operator, &other).unwrap();

    let mut verifier = registry.verifier();
    let pending = verifier.begin(&old, TLS).unwrap();
    let old_proof = first.prove(
        pending.nonce(),
        Purpose::Tls {
            route: &old,
            transcript_sha256: TRANSCRIPT,
        },
    );
    let reused = registry
        .operator
        .approve_replacement(&old, other.public_key())
        .unwrap();
    let reused_proof = other.prove(reused.nonce(), Purpose::Replace { current: &old });
    refused(registry.operator.complete(reused, &reused_proof));
    assert_eq!(dial(&mut verifier, &old, &first).unwrap(), old);

    let mut first_operator = registry.operator;
    let mut second_operator = Operator::open(&registry.path, ZONE).unwrap();
    let left_approval = first_operator
        .approve_replacement(&old, left.public_key())
        .unwrap();
    let right_approval = second_operator
        .approve_replacement(&old, right.public_key())
        .unwrap();
    let purpose = Purpose::Replace { current: &old };
    let left_proof = left.prove(left_approval.nonce(), purpose);
    let right_proof = right.prove(right_approval.nonce(), purpose);
    let gate = &Barrier::new(2);
    let outcomes = std::thread::scope(|scope| {
        let left_result = scope.spawn(move || {
            gate.wait();
            first_operator.complete(left_approval, &left_proof)
        });
        let right_result = scope.spawn(move || {
            gate.wait();
            second_operator.complete(right_approval, &right_proof)
        });
        (left_result.join().unwrap(), right_result.join().unwrap())
    });
    let (latest, used_key) = match outcomes {
        (Ok(route), Err(Error::Refused)) => (route, &left),
        (Err(Error::Refused), Ok(route)) => (route, &right),
        outcomes => panic!("replacement decisions: {outcomes:?}"),
    };
    assert_eq!(latest.hostname, old.hostname);
    assert_eq!(latest.device_id, old.device_id);
    assert_eq!(latest.generation, old.generation + 1);
    refused(
        verifier.authorize_tls(pending, TRANSCRIPT, &old_proof, |_| {
            panic!("retired key signed")
        }),
    );
    assert_eq!(dial(&mut verifier, &latest, used_key).unwrap(), latest);
    assert_eq!(
        dial(&mut verifier, &unaffected, &other).unwrap(),
        unaffected
    );
    let mut reopened = Operator::open(&registry.path, ZONE).unwrap();
    refused(enroll(&mut reopened, &first));
}

#[test]
fn revoked_routes_and_inflight_authorizations_stay_refused_after_an_offline_move() {
    let mut registry = Registry::create();
    let removed = registry.key("removed.key");
    let unaffected = registry.key("unaffected.key");
    let waiting = registry.key("waiting.key");
    let retired = enroll(&mut registry.operator, &removed).unwrap();
    let stable = enroll(&mut registry.operator, &unaffected).unwrap();
    let approval = registry
        .operator
        .approve_enrollment(waiting.public_key())
        .unwrap();
    let waiting_proof = waiting.prove(approval.nonce(), Purpose::Enroll { zone: ZONE });
    let mut verifier = registry.verifier();
    let pending = verifier.begin(&retired, TLS).unwrap();
    let proof = removed.prove(
        pending.nonce(),
        Purpose::Tls {
            route: &retired,
            transcript_sha256: TRANSCRIPT,
        },
    );
    registry.operator.revoke(&retired).unwrap();
    refused(verifier.begin(&retired, TUNNEL));
    refused(verifier.authorize_tls(pending, TRANSCRIPT, &proof, |_| {
        panic!("revoked device signed")
    }));
    let pending = verifier.begin(&stable, TUNNEL).unwrap();
    let proof = unaffected.prove(
        pending.nonce(),
        Purpose::Tunnel {
            route: &stable,
            connection: CONNECTION,
        },
    );
    drop(verifier);
    drop(registry.operator);

    let moved = registry.directory.path().join("moved.sqlite");
    fs::rename(&registry.path, &moved).unwrap();
    storage_error(Verifier::open(&registry.path, ZONE), ErrorCode::CannotOpen);
    let mut operator = Operator::open(&moved, ZONE).unwrap();
    let mut verifier = Verifier::open(&moved, ZONE).unwrap();
    refused(operator.complete(approval, &waiting_proof));
    refused(operator.approve_replacement(&retired, waiting.public_key()));
    refused(enroll(&mut operator, &removed));
    refused(verifier.register_tunnel(pending, CONNECTION, &proof));
    refused(verifier.begin(&retired, TLS));
    assert_eq!(dial(&mut verifier, &stable, &unaffected).unwrap(), stable);
}

#[test]
fn malformed_zones_and_missing_or_corrupt_registry_files_are_refused() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("registry.sqlite");
    for zone in [
        "",
        "example",
        "EXAMPLE.test",
        "example..test",
        "example.test.",
        "-example.test",
        "example-.test",
        "example.test/path",
        "https://example.test",
        "127.0.0.1",
        "example.123",
    ] {
        assert!(
            matches!(Operator::create(&path, zone), Err(Error::Configuration)),
            "{zone}"
        );
        assert!(!path.exists());
    }
    storage_error(Verifier::open(&path, ZONE), ErrorCode::CannotOpen);
    assert!(!path.exists());
    fs::write(&path, "invalid sqlite").unwrap();
    storage_error(Operator::open(&path, ZONE), ErrorCode::NotADatabase);
    storage_error(Verifier::open(&path, ZONE), ErrorCode::NotADatabase);
    already_exists(Operator::create(&path, ZONE));
    assert_eq!(fs::read(&path).unwrap(), b"invalid sqlite");

    let other = directory.path().join("created.sqlite");
    let operator = Operator::create(&other, ZONE).unwrap();
    assert!(matches!(
        Verifier::open(&other, "other.example.test"),
        Err(Error::Configuration)
    ));
    already_exists(Operator::create(&other, ZONE));
    drop(operator);
    assert!(Operator::open(&other, ZONE).is_ok());
}

#[test]
fn registry_open_refuses_sqlite_special_names_and_accepts_a_regular_file() {
    for name in [
        "",
        ":memory:",
        "file::memory:?cache=shared",
        "file:ephemeral?mode=memory",
    ] {
        let path = Path::new(name);
        assert!(
            matches!(Operator::open(path, ZONE), Err(Error::Configuration)),
            "{name:?}"
        );
        assert!(
            matches!(Verifier::open(path, ZONE), Err(Error::Configuration)),
            "{name:?}"
        );
    }

    assert!(matches!(
        Operator::create(Path::new(""), ZONE),
        Err(Error::Configuration)
    ));
    let mut registry = Registry::create();
    let device = registry.key("ordinary.key");
    let route = enroll(&mut registry.operator, &device).unwrap();
    drop(registry.operator);
    assert!(registry.path.is_file());
    let mut operator = Operator::open(&registry.path, ZONE).unwrap();
    operator.revoke(&route).unwrap();
    drop(operator);
    let verifier = Verifier::open(&registry.path, ZONE).unwrap();
    refused(verifier.begin(&route, TUNNEL));
}
