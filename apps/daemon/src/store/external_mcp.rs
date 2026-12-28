//! User-issued MCP credentials are independent of the launch key and session credentials.

use super::{Result, Store};
use crate::protocol::ExternalMcpToken;
use rusqlite::params;

impl Store {
    pub fn external_mcp_settings(&self) -> Result<(bool, Option<u16>)> {
        Ok(self.lock().query_row(
            "SELECT enabled, port FROM external_mcp WHERE id = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?)
    }

    pub fn set_external_mcp(&self, enabled: bool, port: Option<u16>) -> Result<()> {
        self.lock().execute(
            "UPDATE external_mcp SET enabled = ?1, port = ?2 WHERE id = 1",
            params![enabled, port],
        )?;
        Ok(())
    }

    pub fn external_mcp_tokens(&self) -> Result<Vec<ExternalMcpToken>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(
            "SELECT id, name, created_at, last_used_at FROM external_mcp_tokens ORDER BY rowid DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(ExternalMcpToken {
                id: row.get(0)?,
                name: row.get(1)?,
                created_at: row.get(2)?,
                last_used_at: row.get(3)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn issue_external_mcp_token(&self, name: &str, digest: &[u8], now: i64) -> Result<()> {
        self.lock().execute(
            "INSERT INTO external_mcp_tokens (id, name, digest, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![uuid::Uuid::new_v4().to_string(), name, digest, now],
        )?;
        Ok(())
    }

    pub fn rename_external_mcp_token(&self, id: &str, name: &str) -> Result<bool> {
        Ok(self.lock().execute(
            "UPDATE external_mcp_tokens SET name = ?2 WHERE id = ?1",
            params![id, name],
        )? == 1)
    }

    pub fn revoke_external_mcp_token(&self, id: &str) -> Result<()> {
        self.lock()
            .execute("DELETE FROM external_mcp_tokens WHERE id = ?1", [id])?;
        Ok(())
    }

    /// Keep frequent status reads from forcing a disk sync on every request.
    pub fn accept_external_mcp_token(&self, digest: &[u8], now: i64) -> Result<bool> {
        use rusqlite::OptionalExtension;
        let conn = self.lock();
        let found = conn
            .query_row(
                "SELECT last_used_at FROM external_mcp_tokens WHERE digest = ?1
             AND (SELECT enabled FROM external_mcp WHERE id = 1) = 1",
                [digest],
                |row| row.get::<_, Option<i64>>(0),
            )
            .optional()?;
        let Some(last) = found else { return Ok(false) };
        if last.is_none_or(|at| now < at || now.saturating_sub(at) >= 60_000) {
            conn.execute(
                "UPDATE external_mcp_tokens SET last_used_at = ?1 WHERE digest = ?2",
                params![now, digest],
            )?;
        }
        Ok(true)
    }
}
