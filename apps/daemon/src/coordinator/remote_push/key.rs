//! Automatic identities belong to one data directory. A backup restored into another directory
//! must not silently take over another daemon's bindings.

use std::io::{self, Write};
use std::path::Path;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ring::rand::{SecureRandom, SystemRandom};
use sha2::{Digest, Sha256};

use super::Identity;
use crate::platform::fs::{self, Links};

pub(super) fn load(directory: &Path, explicit: Option<&Path>) -> Result<Identity, &'static str> {
    if let Some(path) = explicit {
        let bytes = path
            .is_absolute()
            .then(|| fs::read_secret(path, 128).ok().flatten())
            .flatten()
            .ok_or("key missing or not private")?;
        let seed = URL_SAFE_NO_PAD
            .decode(bytes.trim_ascii())
            .map_err(|_| "invalid key encoding")?;
        return Identity::from_seed(&seed).map_err(|_| "invalid key length");
    }
    fs::create_private_dir(directory).map_err(|_| "cannot create data directory")?;
    let token = fs::directory_identity(directory, Links::Follow)
        .filter(|id| id.is_known())
        .ok_or("unknown directory identity")?
        .token();
    let path = directory.join("push-identity.key");
    let check = |seed: &[u8]| {
        Sha256::new()
            .chain_update(seed)
            .chain_update(token.as_bytes())
            .finalize()
    };
    if matches!(std::fs::symlink_metadata(&path), Err(err) if err.kind() == io::ErrorKind::NotFound)
    {
        let mut seed = [0; 32];
        SystemRandom::new()
            .fill(&mut seed)
            .map_err(|_| "randomness unavailable")?;
        let record = URL_SAFE_NO_PAD.encode([seed, check(&seed).into()].concat());
        publish(&path, record.as_bytes()).map_err(|_| "cannot create private push identity")?;
    }
    let bytes = fs::read_secret(&path, 128)
        .ok()
        .flatten()
        .ok_or("push identity not private or unreadable")?;
    let record = URL_SAFE_NO_PAD
        .decode(bytes)
        .map_err(|_| "invalid push identity")?;
    if record.len() != 64 || check(&record[..32])[..] != record[32..] {
        return Err("damaged or copied push identity");
    }
    Identity::from_seed(&record[..32]).map_err(|_| "invalid push identity")
}

// A hard link publishes only complete bytes and never replaces the winner of a concurrent creation.
// A crash can leave a private staging file. Its name is never reused or read as an identity.
fn publish(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let staged = path.with_file_name(format!(".push-{}.tmp", uuid::Uuid::new_v4()));
    let mut file = fs::create_private(
        &staged,
        std::fs::OpenOptions::new().write(true).create_new(true),
    )?;
    let result = (|| {
        // On Windows privacy is inherited. Check the empty file's ACL before writing any secret.
        if fs::read_secret(&staged, 0)?.is_none() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        match std::fs::hard_link(&staged, path) {
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => Ok(()),
            other => other,
        }
    })();
    std::fs::remove_file(staged).ok();
    result?;
    fs::sync_directory(path.parent().expect("identity in data directory"))
}
