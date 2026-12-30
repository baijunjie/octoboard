use std::{
    io::{self, Read, Write},
    path::Path,
};

use ed25519_dalek::{Signer, SigningKey};
use ring::rand::{SecureRandom, SystemRandom};
use zeroize::Zeroizing;

use crate::{Nonce, Proof, PublicKey, Purpose};

/// Use a dedicated file in the computer's private data directory. Its ACL
/// must restrict access to this user on platforms with inherited permissions.
pub struct DeviceKey(SigningKey);

impl DeviceKey {
    /// Never replace a key on startup. If an existing key is damaged or
    /// inaccessible, recovering the route requires a separately approved change.
    pub fn create(path: &Path) -> io::Result<Self> {
        let directory = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let mut file = tempfile::NamedTempFile::new_in(directory)?;
        let mut seed = Zeroizing::new([0; 32]);
        SystemRandom::new()
            .fill(seed.as_mut())
            .map_err(|_| io::Error::other("device entropy unavailable"))?;
        file.write_all(&*seed)?;
        file.as_file().sync_all()?;
        file.persist_noclobber(path).map_err(|error| error.error)?;
        Ok(Self(SigningKey::from_bytes(&seed)))
    }

    pub fn open(path: &Path) -> io::Result<Self> {
        let mut file = platform::private_file(path)?;
        let mut seed = Zeroizing::new([0; 32]);
        file.read_exact(&mut *seed)?;
        if file.read(&mut [0])? != 0 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(Self(SigningKey::from_bytes(&seed)))
    }

    /// Import a seed already read through the host's private credential storage.
    pub fn from_private_seed(seed: &[u8; 32]) -> Self {
        Self(SigningKey::from_bytes(seed))
    }

    pub fn public_key(&self) -> PublicKey {
        self.0.verifying_key().to_bytes()
    }

    pub fn prove(&self, nonce: Nonce, purpose: Purpose<'_>) -> Proof {
        self.0
            .sign(&purpose.message(self.public_key(), nonce))
            .to_bytes()
    }
}

#[cfg_attr(unix, path = "key/unix.rs")]
#[cfg_attr(not(unix), path = "key/other.rs")]
mod platform;
