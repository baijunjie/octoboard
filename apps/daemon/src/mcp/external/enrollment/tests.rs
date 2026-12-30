use std::fs as disk;

use octoboard_mcp_device::{Binding, Proof, PublicKey};
use serde_json::{json, Value};

use super::*;
use crate::{
    mcp::external::manage,
    protocol::{Event, McpInternetState, RequestBody},
    test_support::{app_state, ScratchDir},
};

const ZONE: &str = "secure.mcp.example.test";
const PROFILE_CA: &str = include_str!("../../../../testdata/mcp_profile_test_ca.pem");

fn invoke(directory: &Path, command: Device, bytes: &[u8]) -> Result<Vec<u8>> {
    let mut output = Vec::new();
    provision(directory, &command, bytes, &mut output)?;
    Ok(output)
}

fn public(directory: &Path) -> PublicKey {
    serde_json::from_slice(&invoke(directory, Device::Prepare, b"").unwrap()).unwrap()
}

fn binding(key: PublicKey) -> Binding {
    Binding {
        device_id: [4; 16],
        hostname: format!("0123456789abcdef0123456789abcdef.{ZONE}"),
        public_key: key,
        generation: 1,
    }
}

fn secure(key: PublicKey) -> Vec<u8> {
    serde_json::to_vec(&json!({
        "binding": binding(key),
        "relay": "wss://relay.example.test",
        "relay_ca": PROFILE_CA,
        "signer": "127.0.0.1:8443",
        "signer_name": "signer.example.test",
        "signer_ca": PROFILE_CA,
    }))
    .unwrap()
}

#[test]
fn prepare_is_explicit_and_prove_only_signs_the_enrollment_challenge() {
    let root = ScratchDir::new("mcp-device-prepare");
    fs::keep_private_below(&root).unwrap();
    let directory = root.join("mcp");
    fs::create_private_dir(&directory).unwrap();

    let nonce: Nonce = [7; 32];
    let input = serde_json::to_vec(&nonce).unwrap();
    let prove = || Device::Prove { zone: ZONE.into() };
    assert!(invoke(&directory, prove(), &input).is_err());
    let refused = invoke(
        &directory,
        Device::Install {
            mode: ProfileKind::Secure,
        },
        &secure([9; 32]),
    )
    .unwrap_err();
    assert_eq!(
        refused.to_string(),
        "Check the MCP profile and device identity"
    );
    assert_eq!(
        directory
            .join("secure.json")
            .symlink_metadata()
            .unwrap_err()
            .kind(),
        io::ErrorKind::NotFound,
    );
    let path = directory.join("device.key");
    assert_eq!(
        path.symlink_metadata().unwrap_err().kind(),
        io::ErrorKind::NotFound
    );

    let key = public(&directory);
    let before = fs::read_secret(&path, 32)
        .unwrap()
        .expect("private device key");
    assert_eq!(before.len(), 32);
    assert_eq!(public(&directory), key);
    assert_eq!(fs::read_secret(&path, 32).unwrap().unwrap(), before);

    let raw: Vec<u8> =
        serde_json::from_slice(&invoke(&directory, prove(), &input).unwrap()).unwrap();
    let proof: Proof = raw.try_into().unwrap();
    assert!(Purpose::Enroll { zone: ZONE }.verifies(key, nonce, &proof));
    assert!(!Purpose::Enroll {
        zone: "other.example.test"
    }
    .verifies(key, nonce, &proof));
    let route = binding(key);
    assert!(!Purpose::Tunnel {
        route: &route,
        connection: [8; 32]
    }
    .verifies(key, nonce, &proof));
    assert!(!Purpose::Tls {
        route: &route,
        transcript_sha256: [9; 32]
    }
    .verifies(key, nonce, &proof));
    let invalid = invoke(
        &directory,
        Device::Prove {
            zone: "other.example.test.".into(),
        },
        &input,
    )
    .unwrap_err();
    assert_eq!(invalid.to_string(), "Invalid MCP enrollment zone");
    assert!(invoke(
        &directory,
        prove(),
        b"{\"nonce\":[1],\"operation\":\"tls\"}"
    )
    .is_err());
}

#[test]
fn preparation_refuses_damaged_keys_and_orphaned_profiles_without_replacing_them() {
    let root = ScratchDir::new("mcp-device-no-recreation");
    fs::keep_private_below(&root).unwrap();
    let damaged = root.join("damaged");
    public(&damaged);
    let key = damaged.join("device.key");
    disk::write(&key, [3; 31]).unwrap();
    let error = invoke(&damaged, Device::Prepare, b"").unwrap_err();
    assert_eq!(error.to_string(), "Check the existing MCP device identity");
    assert_eq!(disk::read(&key).unwrap(), [3; 31]);

    let orphaned = root.join("orphaned");
    fs::create_private_dir(&orphaned).unwrap();
    let profile = orphaned.join("secure.json");
    disk::write(&profile, b"orphaned profile").unwrap();
    let error = invoke(&orphaned, Device::Prepare, b"").unwrap_err();
    assert_eq!(error.to_string(), "Check the existing MCP device identity");
    assert_eq!(disk::read(&profile).unwrap(), b"orphaned profile");
    assert_eq!(
        orphaned
            .join("device.key")
            .symlink_metadata()
            .unwrap_err()
            .kind(),
        io::ErrorKind::NotFound
    );
}

#[cfg(unix)]
#[test]
fn provisioning_refuses_shared_and_linked_device_files() {
    use std::os::unix::fs::PermissionsExt;

    let root = ScratchDir::new("mcp-device-untrusted");

    let shared = root.join("shared");
    fs::create_private_dir(&shared).unwrap();
    disk::set_permissions(&shared, disk::Permissions::from_mode(0o777)).unwrap();
    let error = invoke(&shared, Device::Prepare, b"").unwrap_err();
    assert_eq!(
        error.to_string(),
        "Check ownership and permissions of the MCP directory"
    );
    assert_eq!(
        shared
            .join("device.key")
            .symlink_metadata()
            .unwrap_err()
            .kind(),
        io::ErrorKind::NotFound,
    );

    let directory = root.join("mcp");
    let key = public(&directory);
    let alias = root.join("alias");
    crate::test_support::symlink(&directory, &alias).unwrap();
    let error = invoke(&alias, Device::Prepare, b"").unwrap_err();
    assert_eq!(
        error.to_string(),
        "Check ownership and permissions of the MCP directory"
    );
    assert!(alias.symlink_metadata().unwrap().is_symlink());
    let path = directory.join("device.key");
    let bytes = disk::read(&path).unwrap();
    disk::set_permissions(&path, disk::Permissions::from_mode(0o644)).unwrap();
    let error = invoke(&directory, Device::Prepare, b"").unwrap_err();
    assert_eq!(error.to_string(), "Check the existing MCP device identity");
    assert_eq!(disk::read(&path).unwrap(), bytes);
    disk::set_permissions(&path, disk::Permissions::from_mode(0o600)).unwrap();

    let elsewhere = root.join("real.key");
    disk::rename(&path, &elsewhere).unwrap();
    crate::test_support::symlink(&elsewhere, &path).unwrap();
    let error = invoke(&directory, Device::Prepare, b"").unwrap_err();
    assert_eq!(error.to_string(), "Check the existing MCP device identity");
    assert_eq!(disk::read(&elsewhere).unwrap(), bytes);
    assert!(path.symlink_metadata().unwrap().is_symlink());

    disk::remove_file(&path).unwrap();
    disk::rename(&elsewhere, &path).unwrap();
    let target = root.join("other-profile.json");
    disk::write(&target, b"retained profile").unwrap();
    let linked = directory.join("secure.json");
    crate::test_support::symlink(&target, &linked).unwrap();
    let error = invoke(
        &directory,
        Device::Install {
            mode: ProfileKind::Secure,
        },
        &secure(key),
    )
    .unwrap_err();
    assert_eq!(
        error.to_string(),
        "Cannot replace an inaccessible MCP profile"
    );
    assert_eq!(disk::read(&target).unwrap(), b"retained profile");
    assert!(linked.symlink_metadata().unwrap().is_symlink());
}

#[tokio::test]
async fn installing_a_matching_secure_profile_only_prepares_a_disabled_route() {
    let (state, dir) = app_state("mcp-managed-install");
    fs::keep_private_below(&dir).unwrap();
    let directory = &state.external_mcp.directory;
    let key = public(directory);
    let install = || Device::Install {
        mode: ProfileKind::Secure,
    };
    let valid = secure(key);
    let label = invoke(directory, install(), &valid).unwrap();
    let label = std::str::from_utf8(&label).unwrap().trim_end();
    assert_eq!(label, &binding(key).hostname[..32]);
    for invalid in [
        secure([9; 32]),
        serde_json::to_vec(&json!({
            "public_key": key,
            "relay": "wss://relay.example.test",
            "relay_ca": PROFILE_CA,
        }))
        .unwrap(),
    ] {
        let error = invoke(directory, install(), &invalid).unwrap_err();
        assert_eq!(
            error.to_string(),
            "Check the MCP profile and device identity"
        );
    }
    let stored = fs::read_secret(&directory.join("secure.json"), PROFILE_LIMIT)
        .unwrap()
        .unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&stored).unwrap(),
        serde_json::from_slice::<Value>(&valid).unwrap()
    );

    let reply = manage(&state, None, RequestBody::RefreshExternalMcpProfiles)
        .await
        .unwrap();
    let Event::ExternalMcpStatus {
        enabled: false,
        address: None,
        internet: Some(profile),
        secret: None,
        ..
    } = reply
    else {
        panic!("installation must not start MCP or issue a secret");
    };
    assert_eq!(profile.state, McpInternetState::Disabled);
    assert!(!profile.enabled);
    assert!(profile.address.is_none());
    assert!(state.store.internet_audience().unwrap().is_none());
}

#[cfg(target_os = "macos")]
mod macos {
    use std::{
        os::unix::fs::{OpenOptionsExt, PermissionsExt},
        process::Command,
    };

    use super::*;
    use crate::{
        processes::subprocess::run_with_timeout,
        test_support::{app_state_for_sockets, PATIENCE},
    };

    fn chmod(root: &Path, path: &Path, arguments: &[&str]) {
        assert!(path.starts_with(root));
        assert!(!path.symlink_metadata().unwrap().is_symlink());
        let output = run_with_timeout(
            Command::new("/bin/chmod").args(arguments).arg(path),
            PATIENCE,
        )
        .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn add_inherited_reader(root: &Path, target: &Path, bytes: &[u8]) {
        let inheriting = root.join("inheriting");
        fs::create_private_dir(&inheriting).unwrap();
        chmod(
            root,
            &inheriting,
            &["+a", "everyone allow read,file_inherit,only_inherit"],
        );
        let temporary = inheriting.join("profile-data");
        // Construct the unsafe input without the provisioning file helpers.
        disk::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&temporary)
            .unwrap()
            .write_all(bytes)
            .unwrap();
        chmod(root, &inheriting, &["-N"]);
        disk::rename(temporary, target).unwrap();
        assert_eq!(
            target.metadata().unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    async fn secure_status(state: &std::sync::Arc<crate::state::AppState>) -> McpInternetState {
        let reply = manage(state, None, RequestBody::RefreshExternalMcpProfiles)
            .await
            .unwrap();
        let Event::ExternalMcpStatus {
            internet: Some(status),
            ..
        } = reply
        else {
            panic!("expected private MCP status");
        };
        assert!(!status.enabled);
        status.state
    }

    #[test]
    fn prepare_refuses_a_private_mode_directory_with_an_extended_write_acl() {
        let root = ScratchDir::for_sockets("mcp-scratch-directory-acl");
        fs::keep_private_below(&root).unwrap();
        let directory = root.join("mcp");
        fs::create_private_dir(&directory).unwrap();
        chmod(
            &root,
            &directory,
            &["+a", "everyone allow add_file,delete_child"],
        );
        assert_eq!(
            directory.metadata().unwrap().permissions().mode() & 0o777,
            0o700
        );
        let error = invoke(&directory, Device::Prepare, b"").unwrap_err();
        assert_eq!(
            error.to_string(),
            "Check ownership and permissions of the MCP directory"
        );
        assert_eq!(
            directory
                .join("device.key")
                .symlink_metadata()
                .unwrap_err()
                .kind(),
            io::ErrorKind::NotFound
        );
    }

    #[tokio::test]
    async fn inherited_read_permissions_invalidate_keys_and_profiles_without_overwriting_them() {
        let (state, root) = app_state_for_sockets("mcp-scratch-file-acl");
        fs::keep_private_below(&root).unwrap();
        let directory = &state.external_mcp.directory;
        let key = public(directory);
        let bytes = secure(key);
        invoke(
            directory,
            Device::Install {
                mode: ProfileKind::Secure,
            },
            &bytes,
        )
        .unwrap();
        assert_eq!(secure_status(&state).await, McpInternetState::Disabled);

        let profile = directory.join("secure.json");
        let private_key = directory.join("device.key");
        let seed = fs::read_managed_secret(&private_key, 32).unwrap().unwrap();
        add_inherited_reader(&root, &profile, &bytes);
        assert!(!matches!(
            fs::read_managed_secret(&profile, PROFILE_LIMIT),
            Ok(Some(_))
        ));
        assert_eq!(
            secure_status(&state).await,
            McpInternetState::InvalidConfiguration
        );
        let error = invoke(
            directory,
            Device::Install {
                mode: ProfileKind::Secure,
            },
            &bytes,
        )
        .unwrap_err();
        assert_eq!(
            error.to_string(),
            "Cannot replace an inaccessible MCP profile"
        );
        assert_eq!(disk::read(&profile).unwrap(), bytes);

        chmod(&root, &profile, &["-N"]);
        assert_eq!(secure_status(&state).await, McpInternetState::Disabled);
        add_inherited_reader(&root, &private_key, &seed);
        assert!(!matches!(
            fs::read_managed_secret(&private_key, 32),
            Ok(Some(_))
        ));
        let error = invoke(directory, Device::Prepare, b"").unwrap_err();
        assert_eq!(error.to_string(), "Check the existing MCP device identity");
        let nonce = serde_json::to_vec(&[7; 32]).unwrap();
        assert!(invoke(directory, Device::Prove { zone: ZONE.into() }, &nonce).is_err());
        assert_eq!(
            secure_status(&state).await,
            McpInternetState::InvalidConfiguration
        );
        assert_eq!(disk::read(&profile).unwrap(), bytes);
        assert_eq!(disk::read(&private_key).unwrap(), seed);
    }
}
