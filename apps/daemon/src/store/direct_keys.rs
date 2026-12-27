//! A write-ahead list of random references. The OS credential stores have no
//! common enumeration API. Never infer ownership from a path or key name alone.
use super::{Result, Store};

impl Store {
    pub(crate) fn stage_direct_key(&self, reference: &str) -> Result<()> {
        self.lock().execute(
            "INSERT INTO direct_keys (reference) VALUES (?1)",
            [reference],
        )?;
        Ok(())
    }

    pub(crate) fn forget_direct_key(&self, reference: &str) -> Result<()> {
        self.lock()
            .execute("DELETE FROM direct_keys WHERE reference=?1", [reference])?;
        Ok(())
    }

    pub(crate) fn direct_key_references(&self, retired_only: bool) -> Result<Vec<String>> {
        references(&self.lock(), retired_only)
    }
}

fn references(conn: &rusqlite::Connection, retired_only: bool) -> Result<Vec<String>> {
    let mut statement = conn.prepare(
        "SELECT reference FROM direct_keys WHERE NOT ?1 OR (
                NOT EXISTS(SELECT 1 FROM direct_host WHERE identity_ref=reference)
                AND NOT EXISTS(SELECT 1 FROM direct_devices WHERE room_ref=reference))",
    )?;
    let rows = statement.query_map([retired_only], |row| row.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

impl super::direct::DirectWrite<'_> {
    /// Drop the authorization before removing any keys. The journal stays
    /// until each removal is confirmed, even if the machine loses power.
    pub(crate) fn clear_direct_grants(self) -> Result<Vec<String>> {
        let tx = self.0;
        let references = references(&tx, false)?;
        if references.is_empty() {
            return Ok(references);
        }
        tx.execute("DELETE FROM direct_devices", [])?;
        tx.execute("UPDATE direct_host SET enabled=0,origin=NULL,computer=NULL,identity_ref=NULL WHERE id=1", [])?;
        tx.commit()?;
        Ok(references)
    }
}
