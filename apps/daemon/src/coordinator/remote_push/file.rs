//! The file the [`Ledger`] is kept in between two daemons: one of its own, readable by the daemon's
//! user alone and replaced whole. It exists only while there is a binding, so a daemon nobody
//! enrolled a phone with never writes it.

use std::io;
use std::path::PathBuf;
use std::sync::Mutex;

use anyhow::{bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};

use super::ledger::Ledger;
use crate::hostfs::replace::{remove_replaced, remove_stale_staged, replace_beside, Permissions};

/// The version of the format this build writes, and the only one it reads.
const VERSION: u32 = 1;

#[derive(Serialize)]
struct Written<'a> {
    version: u32,
    ledger: &'a Ledger,
}

#[derive(Deserialize)]
struct Read {
    ledger: Ledger,
}

/// Read first, so that a file of another version is never read as this one's format.
#[derive(Deserialize)]
struct Version {
    version: u32,
}

pub struct LedgerFile {
    path: PathBuf,
    /// What the file holds; `None` where there is none. Locked across a save, so that two of them
    /// cannot leave the older ledger behind.
    held: Mutex<Option<Vec<u8>>>,
}

impl LedgerFile {
    /// The file at `path` and the ledger in it, an empty one where there is no file. A file that is
    /// there and cannot be read, is damaged or is of another version is an error and is left as it
    /// is: going on without what it holds would replace it, and with it the revocations not
    /// confirmed yet.
    pub fn open(path: PathBuf) -> Result<(Self, Ledger)> {
        remove_stale_staged(&path);
        let held = match std::fs::read(&path) {
            Ok(bytes) => Some(bytes),
            Err(err) if err.kind() == io::ErrorKind::NotFound => None,
            Err(err) => return Err(err).context("reading the push ledger failed"),
        };
        let ledger = held.as_deref().map(read).transpose()?;
        let file = Self {
            path,
            held: Mutex::new(held),
        };
        Ok((file, ledger.unwrap_or_default()))
    }

    /// Writes `ledger` as it is now, where that changes the file. A failure is logged: the daemon
    /// goes on by what it holds in memory, and the next save tries again.
    pub fn save(&self, ledger: &Mutex<Ledger>) {
        let mut held = self.held.lock().expect("push file lock poisoned");
        let bytes = {
            let ledger = ledger.lock().expect("push ledger lock poisoned");
            if ledger.is_empty() {
                None
            } else {
                let written = Written {
                    version: VERSION,
                    ledger: &ledger,
                };
                match serde_json::to_vec(&written) {
                    Ok(bytes) => Some(bytes),
                    Err(err) => {
                        tracing::warn!(%err, "writing out the push ledger failed");
                        return;
                    }
                }
            }
        };
        if *held == bytes {
            return;
        }
        let saved = match &bytes {
            Some(bytes) => replace_beside(&self.path, bytes, Permissions::Private),
            None => remove_replaced(&self.path),
        };
        match saved {
            Ok(()) => *held = bytes,
            Err(err) => tracing::warn!(%err, "saving the push ledger failed"),
        }
    }
}

/// The errors do not carry what the file holds.
fn read(bytes: &[u8]) -> Result<Ledger> {
    let Ok(Version { version }) = serde_json::from_slice(bytes) else {
        bail!("the push ledger is damaged");
    };
    ensure!(
        version == VERSION,
        "the push ledger is of version {version}, which this build does not read"
    );
    match serde_json::from_slice::<Read>(bytes) {
        Ok(read) => Ok(read.ledger),
        Err(_) => bail!("the push ledger is damaged"),
    }
}
