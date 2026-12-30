use std::{fs, io::ErrorKind};

use crate::{Binding, DeviceKey, Purpose};

#[test]
fn a_device_key_reopens_and_is_not_overwritten() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("device.key");
    let key = DeviceKey::create(&path).unwrap();
    let original = fs::read(&path).unwrap();
    let error = DeviceKey::create(&path).err().unwrap();
    assert_eq!(error.kind(), ErrorKind::AlreadyExists);
    assert_eq!(fs::read(&path).unwrap(), original);
    assert_eq!(
        DeviceKey::open(&path).unwrap().public_key(),
        key.public_key()
    );
    let other = DeviceKey::create(&directory.path().join("other.key")).unwrap();
    assert_ne!(other.public_key(), key.public_key());
}

#[test]
fn a_missing_or_damaged_key_file_never_generates_another_identity() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("device.key");
    assert_eq!(
        DeviceKey::open(&path).err().unwrap().kind(),
        ErrorKind::NotFound
    );
    assert!(!path.exists());
    DeviceKey::create(&path).unwrap();
    for (bytes, expected) in [
        (vec![3; 31], ErrorKind::UnexpectedEof),
        (vec![3; 33], ErrorKind::InvalidData),
    ] {
        fs::write(&path, &bytes).unwrap();
        assert_eq!(DeviceKey::open(&path).err().unwrap().kind(), expected);
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
    assert_eq!(
        DeviceKey::open(directory.path()).err().unwrap().kind(),
        ErrorKind::PermissionDenied
    );
}

#[test]
fn a_tunnel_proof_is_specific_to_its_key_challenge_route_operation_and_payload() {
    let directory = tempfile::tempdir().unwrap();
    let key = DeviceKey::create(&directory.path().join("a.key")).unwrap();
    let other = DeviceKey::create(&directory.path().join("b.key")).unwrap();
    let route = Binding {
        device_id: [1; 16],
        hostname: "device.example.test".to_owned(),
        public_key: key.public_key(),
        generation: 1,
    };
    let nonce = [7; 32];
    fn tunnel(route: &Binding) -> Purpose<'_> {
        Purpose::Tunnel {
            route,
            connection: [8; 32],
        }
    }
    let proof = key.prove(nonce, tunnel(&route));
    assert!(tunnel(&route).verifies(key.public_key(), nonce, &proof));
    assert!(!tunnel(&route).verifies(other.public_key(), nonce, &proof));
    assert!(!tunnel(&route).verifies(key.public_key(), [9; 32], &proof));
    let changed_connection = Purpose::Tunnel {
        route: &route,
        connection: [9; 32],
    };
    let other_operation = Purpose::Tls {
        route: &route,
        transcript_sha256: [8; 32],
    };
    assert!(!changed_connection.verifies(key.public_key(), nonce, &proof));
    assert!(!other_operation.verifies(key.public_key(), nonce, &proof));

    for changed in [
        Binding {
            generation: 2,
            ..route.clone()
        },
        Binding {
            device_id: [2; 16],
            ..route.clone()
        },
        Binding {
            public_key: other.public_key(),
            ..route.clone()
        },
        Binding {
            hostname: "changed.example.test".to_owned(),
            ..route.clone()
        },
    ] {
        assert!(!tunnel(&changed).verifies(key.public_key(), nonce, &proof));
    }
}

#[test]
fn enrollment_zones_are_canonical_dns_names_with_space_for_the_device_label() {
    // apps/mcp-relay/test/protocol.test.mjs checks these same origin-zone cases.
    let cases = crate::relay::test_support::relay_cases();
    for case in cases["zones"].as_array().unwrap() {
        let zone = case["value"].as_str().unwrap();
        assert_eq!(
            crate::valid_zone(zone),
            case["valid"].as_bool().unwrap(),
            "{zone}"
        );
    }
}
