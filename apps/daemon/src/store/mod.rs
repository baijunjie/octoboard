//! The coordinator's SQLite storage: hosts, accounts, workspaces and their memory, projects, sessions,
//! report-panel pages, the question sets sessions are waiting to have answered, trusted
//! directories, the information held for interrupted sessions, branch origins, the application
//! settings, and where the holders run the daemon's terminals.
//!
//! `Store` is one `Mutex<Connection>`; each table family has a file of its own holding its methods
//! as a further `impl Store` block, and [`schema`] holds the schema and what opening an existing
//! file does. The row readers and column lists live with the family that owns the table.
//!
//! A session's changing fields are written by methods that each write their own columns, never by
//! writing back a record read earlier: the writers run on tasks of their own, so a whole-record
//! write would undo whatever another wrote in between. A status change that must not undo another
//! matches the status it expects in the statement itself.
//!
//! Enum columns hold the same text the protocol puts on the wire — the conversion goes through
//! serde (`enum_to_text` / `enum_from_text`) rather than a second hand-written mapping, so a
//! renamed variant cannot mean one thing in the database and another on the socket.
//!
//! Values that belong to a provider are rows keyed by the provider's id (an account's and a
//! session's `agent`, the child tables of workspaces and projects, `provider_settings`) or entries of
//! a JSON column keyed by it. A provider that is no longer registered may still be named in the
//! file: its rows and entries are kept, left out of what is loaded, and left in place by the writes
//! of the registered providers' values. A default agent naming one reads as the first registered
//! provider, and a project session agent naming one as following the default agent; a write of the
//! record keeps either while it still reads so.
//!
//! A list-valued field is one JSON text column rather than a join table: a project's tags are
//! always read and written whole, so `read_project` stays a single-row read.
//!
//! `Report` is not among these tables: it is an in-flight struct passed between the project
//! session's `report` tool and the hub session, never stored of its own accord (see
//! `messaging/reporting.rs`).

mod accounts;
mod agents;
mod branch_origins;
pub(crate) mod direct;
mod direct_keys;
mod extension_rules;
mod extensions;
mod external_mcp;
mod failure;
mod held_terminals;
mod hosts;
mod kept_messages;
mod memory;
mod pages;
mod plugin_servers;
mod projects;
mod provider_settings;
mod questions;
mod queued_messages;
mod rows;
mod scheduled_tasks;
mod schema;
mod session_links;
mod sessions;
mod settings;
#[cfg(test)]
mod test_support;
mod workspaces;

use octoboard_direct::CancellationToken;
use std::path::Path;
use std::sync::{Arc, Mutex};

use anyhow::Context;
use rusqlite::Connection;

use schema::{settle_existing_file, user_version, APPLICATION_ID, SCHEMA, SCHEMA_VERSION};

pub use accounts::SharingStart;
pub use agents::ReorderOutcome;
pub use branch_origins::{BranchMove, BranchOrigin, BranchesClaimed};
pub use extension_rules::{PackageRules, ResolvedExtension};
pub use extensions::{
    connector_changed, unknown_extension, ConnectorSecretReference, ConnectorStoredSecrets,
    PluginPart,
};
pub use failure::{Result, StoreError};
pub use held_terminals::{HeldKind, HeldTerminalRecord};
pub use memory::MemorySave;
pub use plugin_servers::{plugin_server_changed, PluginServerChange, PluginServerGiven};
pub use questions::{QuestionSetMark, QuestionSetStored, QuestionSetWithdrawn};
pub use scheduled_tasks::ScheduledTaskEdit;
pub use sessions::{cuts_turn_short, RecordUpdate};

/// The single local host record every project and session points at. There is no other host yet,
/// but the column exists so that adding remote hosts needs no data migration ("Data model" in
/// `docs/architecture.md`).
pub const LOCAL_HOST_ID: &str = "local";

/// The settings table has exactly one row, this id, rather than a column per setting with no key —
/// `rusqlite` has no single-row table primitive, so a key lets the row be read and written with
/// the same `WHERE` every other table uses.
const SETTINGS_ID: &str = "singleton";

#[cfg(test)]
type BeforeWrite = Arc<Mutex<Option<Box<dyn FnOnce() + Send>>>>;

#[derive(Clone)]
pub struct Store {
    conn: Arc<Mutex<Connection>>,
    grant: Option<CancellationToken>,
    #[cfg(test)]
    before_commit: BeforeWrite,
    #[cfg(test)]
    before_access: BeforeWrite,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("creating {}", parent.display()))?;
        }
        if path.exists() {
            settle_existing_file(path)?;
        }
        let conn = Connection::open(path).with_context(|| format!("opening {}", path.display()))?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        // A file that is still at version 0 here is empty (a new one, or one moved aside above),
        // so the whole current schema goes in, stamped, in one step.
        if user_version(&conn)? == 0 {
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(SCHEMA)?;
            tx.pragma_update(None, "application_id", APPLICATION_ID)?;
            tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
            tx.commit()?;
        }
        let store = Self {
            conn: Arc::new(Mutex::new(conn)),
            grant: None,
            #[cfg(test)]
            before_commit: Default::default(),
            #[cfg(test)]
            before_access: Default::default(),
        };
        store.ensure_local_host()?;
        store.ensure_settings_row()?;
        Ok(store)
    }

    pub(crate) fn for_grant(&self, grant: CancellationToken) -> Self {
        Self {
            conn: self.conn.clone(),
            grant: Some(grant),
            #[cfg(test)]
            before_commit: self.before_commit.clone(),
            #[cfg(test)]
            before_access: self.before_access.clone(),
        }
    }

    #[cfg(test)]
    pub(crate) fn before_paired_commit(&self, pause: impl FnOnce() + Send + 'static) {
        *self.before_commit.lock().unwrap() = Some(Box::new(pause));
    }

    #[cfg(test)]
    pub(crate) fn before_paired_access(&self, pause: impl FnOnce() + Send + 'static) {
        *self.before_access.lock().unwrap() = Some(Box::new(pause));
    }

    /// Owner jobs have no remote grant to lose. A paired login remains
    /// cancellable even though the daemon must always publish its ending.
    pub(crate) fn grant_lifetime(&self) -> CancellationToken {
        self.grant.clone().unwrap_or_default()
    }

    pub(crate) fn check_grant(&self) -> anyhow::Result<()> {
        if self
            .grant
            .as_ref()
            .is_some_and(CancellationToken::is_cancelled)
        {
            anyhow::bail!("control admission ended");
        }
        Ok(())
    }

    /// The single connection serializes writes with durable revocation. Reinstall the caller's
    /// policy on every checkout, including unrestricted checkouts. The SQLite hook covers both
    /// explicit transactions and single-statement autocommit on detached blocking workers.
    fn lock(&self) -> std::sync::MutexGuard<'_, Connection> {
        #[cfg(test)]
        if self.grant.is_some() {
            if let Some(pause) = self.before_access.lock().unwrap().take() {
                pause();
            }
        }
        let conn = self.conn.lock().expect("store mutex poisoned");
        if let Some(grant) = self.grant.clone() {
            #[cfg(test)]
            let pause = self.before_commit.clone();
            conn.commit_hook(Some(move || {
                #[cfg(test)]
                if let Some(pause) = pause.lock().unwrap().take() {
                    pause();
                }
                grant.is_cancelled()
            }));
        } else {
            conn.commit_hook(None::<fn() -> bool>);
        }
        conn
    }
}
