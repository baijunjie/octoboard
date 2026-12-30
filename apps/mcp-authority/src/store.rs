use std::{fs::File, path::Path, sync::Arc};

use octoboard_mcp_device::Binding;
use rusqlite::{params, Connection, OpenFlags};

use crate::{Error, Result};

pub(super) struct Store {
    pub db: Connection,
    pub zone: String,
    pub issuer: Arc<()>,
}

impl Store {
    /// Provisioning requires a new file in the authority's private directory.
    /// A missing file at restart must never silently reset the authority.
    pub fn create(path: &Path, zone: &str) -> Result<Self> {
        validate_config(path, zone)?;
        File::create_new(path)?;
        let mut db = connect(path)?;
        let tx = db.transaction()?;
        tx.execute_batch(
            "CREATE TABLE registry (singleton INTEGER PRIMARY KEY CHECK(singleton=1), zone TEXT NOT NULL) STRICT;
             CREATE TABLE routes (
                id BLOB PRIMARY KEY CHECK(length(id)=16),
                hostname TEXT NOT NULL UNIQUE,
                generation INTEGER NOT NULL CHECK(generation>0),
                revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1))
             ) STRICT;
             CREATE TABLE keys (
                public_key BLOB PRIMARY KEY CHECK(length(public_key)=32),
                device BLOB NOT NULL REFERENCES routes(id),
                generation INTEGER NOT NULL,
                UNIQUE(device, generation)
             ) STRICT;",
        )?;
        tx.execute("INSERT INTO registry VALUES(1, ?1)", [zone])?;
        tx.commit()?;
        Ok(Self {
            db,
            zone: zone.to_owned(),
            issuer: Arc::new(()),
        })
    }

    pub fn open(path: &Path, zone: &str) -> Result<Self> {
        validate_config(path, zone)?;
        let db = connect(path)?;
        let saved: String =
            db.query_row("SELECT zone FROM registry WHERE singleton=1", [], |row| {
                row.get(0)
            })?;
        if saved != zone {
            return Err(Error::Configuration);
        }
        Ok(Self {
            db,
            zone: saved,
            issuer: Arc::new(()),
        })
    }
}

fn connect(path: &Path) -> Result<Connection> {
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    db.pragma_update(None, "foreign_keys", true)?;
    Ok(db)
}

fn validate_config(path: &Path, zone: &str) -> Result<()> {
    // SQLite treats these names as temporary databases or connection
    // parameters. Check before reserving a file with the same spelling.
    let name = path.as_os_str().as_encoded_bytes();
    if name.is_empty() || name == b":memory:" || name.starts_with(b"file:") {
        return Err(Error::Configuration);
    }
    if !octoboard_mcp_device::valid_zone(zone) {
        return Err(Error::Configuration);
    }
    Ok(())
}

pub(super) fn require_active(db: &Connection, route: &Binding) -> Result<()> {
    if route.hostname.len() > 253 || route.generation > i64::MAX as u64 {
        return Err(Error::Refused);
    }
    let active: bool = db.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM routes r JOIN keys k ON r.id=k.device AND r.generation=k.generation
            WHERE r.id=?1 AND r.hostname=?2 AND r.generation=?3 AND r.revoked=0 AND k.public_key=?4
        )",
        params![
            route.device_id,
            route.hostname,
            route.generation,
            route.public_key
        ],
        |row| row.get(0),
    )?;
    if !active {
        return Err(Error::Refused);
    }
    Ok(())
}
