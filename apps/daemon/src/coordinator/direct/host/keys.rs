//! Blocking storage for Direct only. Every reference fixes its backend at creation.
//! Private files are for a headless Linux install. Tests always use a scratch directory.
use crate::hostfs::replace::{replace_beside, Permissions};
use crate::platform::{direct, fs, secret_store};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use octoboard_direct::{Error, Result};
use std::path::PathBuf;
use zeroize::Zeroizing;

fn storage(error: crate::store::StoreError) -> Error {
    tracing::warn!(%error, "Direct key journal unavailable");
    Error::Internal
}

fn file_error(error: std::io::Error) -> Error {
    match error.kind() {
        std::io::ErrorKind::NotFound => Error::Identity,
        _ => Error::Permission,
    }
}

const SERVICE: &str = "dev.octoboard.direct.v1";

#[derive(Clone)]
pub(crate) struct Keys {
    directory: PathBuf,
    store: crate::store::Store,
}

impl Keys {
    pub fn new(directory: PathBuf, store: &crate::store::Store) -> Self {
        Self {
            directory: directory.join("direct-keys"),
            store: store.clone(),
        }
    }

    pub fn reference(&self) -> String {
        let backend = if direct::file_backend() {
            "file"
        } else {
            "host"
        };
        format!("{backend}-{}", uuid::Uuid::new_v4())
    }

    fn location(&self, reference: &str, create: bool) -> Result<Option<PathBuf>> {
        let (backend, id) = reference.split_once('-').ok_or(Error::Identity)?;
        let parsed = uuid::Uuid::parse_str(id).map_err(|_| Error::Identity)?;
        if id != parsed.to_string() {
            return Err(Error::Identity);
        }
        match backend {
            "host" if !cfg!(test) => Ok(None),
            "file" if direct::FILES => {
                if create {
                    fs::create_private_dir(&self.directory).map_err(|_| Error::Permission)?;
                }
                let meta = std::fs::symlink_metadata(&self.directory).map_err(file_error)?;
                if !meta.is_dir() {
                    return Err(Error::Identity);
                }
                direct::check_directory(&self.directory).map_err(file_error)?;
                Ok(Some(self.directory.join(id)))
            }
            _ => Err(Error::Identity),
        }
    }

    pub fn put(&self, reference: &str, bytes: &[u8]) -> Result<()> {
        let location = self.location(reference, true)?;
        self.store.stage_direct_key(reference).map_err(storage)?;
        match location {
            Some(path) => {
                replace_beside(&path, bytes, Permissions::Private).map_err(|_| Error::Permission)
            }
            None => {
                let text = Zeroizing::new(URL_SAFE_NO_PAD.encode(bytes));
                secret_store::store(SERVICE, reference, "Octoboard Direct", &text)
                    .map_err(|_| Error::Permission)
            }
        }
    }

    pub fn get(&self, reference: &str) -> Result<Zeroizing<Vec<u8>>> {
        match self.location(reference, false)? {
            Some(path) => fs::read_secret(&path, 2048)
                .map_err(file_error)?
                .map(Zeroizing::new)
                .ok_or(Error::Identity),
            None => {
                let text = Zeroizing::new(
                    secret_store::read(SERVICE, reference)
                        .map_err(|_| Error::Permission)?
                        .ok_or(Error::Identity)?,
                );
                URL_SAFE_NO_PAD
                    .decode(text.as_bytes())
                    .map(Zeroizing::new)
                    .map_err(|_| Error::Identity)
            }
        }
    }

    pub fn remove(&self, reference: &str) -> Result<()> {
        let location = self.location(reference, false);
        if location.is_err()
            && reference.starts_with("file-")
            && direct::FILES
            && matches!(std::fs::symlink_metadata(&self.directory), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
        {
            return self.store.forget_direct_key(reference).map_err(storage);
        }
        match location? {
            Some(path) => match std::fs::remove_file(path) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(file_error(e)),
            },
            None => secret_store::remove(SERVICE, reference).map_err(|_| Error::Permission)?,
        }
        self.store.forget_direct_key(reference).map_err(storage)
    }
}

use crate::store::direct::Device;
use octoboard_direct::computer::{ComputerGrant, Registration};

impl Keys {
    pub fn identity(&self, saved: &([u8; 32], String)) -> Result<Zeroizing<Vec<u8>>> {
        let bytes = self.get(&saved.1)?;
        if Registration::identity_pin(&bytes)? != saved.0 {
            return Err(Error::Identity);
        }
        Ok(bytes)
    }

    // The canonical public record precedes the PKCS#8 key. A changed pin, version or
    // room reference in SQLite can never select a different protected record.
    fn binding(row: &Device) -> Result<[u8; 32]> {
        let public = serde_json::to_vec(&(
            "Octoboard Direct v1 computer grant",
            &row.reference,
            &row.grant,
            row.client,
            row.admission,
            &row.profile,
            row.paired_at,
            row.shared_owner,
        ))
        .map_err(|_| Error::Identity)?;
        let hash = ring::digest::digest(&ring::digest::SHA256, &public);
        hash.as_ref().try_into().map_err(|_| Error::Identity)
    }

    pub fn save_room(&self, row: &Device, private: &[u8]) -> Result<()> {
        let mut bytes = Zeroizing::new(Vec::with_capacity(32 + private.len()));
        bytes.extend(Self::binding(row)?);
        bytes.extend(private);
        self.put(&row.reference, &bytes)
    }

    pub fn load_room(&self, row: &Device) -> Result<ComputerGrant> {
        let bytes = self.get(&row.reference)?;
        let private = bytes
            .strip_prefix(&Self::binding(row)?)
            .ok_or(Error::Identity)?;
        Ok(ComputerGrant {
            grant: row.grant.clone(),
            client: row.client,
            admission: row.admission,
            private_room: Zeroizing::new(private.to_vec()),
        })
    }
}

/// A blocking write may still finish after its async caller has been cancelled.
/// The new reference only becomes permanent after the database transaction.
pub(super) struct Staged {
    service: std::sync::Arc<super::Service>,
    reference: Option<String>,
}

impl Staged {
    pub fn new(service: std::sync::Arc<super::Service>, reference: String) -> Self {
        Self {
            service,
            reference: Some(reference),
        }
    }
    pub fn publish(mut self) {
        self.reference.take();
    }
}

impl Drop for Staged {
    fn drop(&mut self) {
        if let Some(reference) = self.reference.take() {
            self.service.discard(reference);
        }
    }
}
