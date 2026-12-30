//! User-issued MCP credentials are independent of the launch key and session credentials.

use super::{Result, Store};
use crate::protocol::{error_code, CodedError, ExternalMcpToken};
use rusqlite::{params, OptionalExtension};

const LAST_USE_INTERVAL_MS: i64 = 60_000;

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
            "UPDATE external_mcp SET enabled = ?1, port = ?2,
             internet_audience = CASE WHEN ?1 THEN internet_audience END WHERE id = 1",
            params![enabled, port],
        )?;
        Ok(())
    }

    // Legacy terminating relays received their own credentials. Ignore those
    // approvals and grants, including for loopback and permission updates.
    pub fn internet_audience(&self) -> Result<Option<String>> {
        Ok(self
            .lock()
            .query_row(
                "SELECT internet_audience FROM external_mcp WHERE id = 1 AND enabled = 1
                 AND internet_audience NOT GLOB 'compat:*'",
                [],
                |row| row.get(0),
            )
            .optional()?
            .flatten())
    }

    pub fn set_internet_audience(&self, audience: Option<&str>) -> Result<()> {
        let changed = self.lock().execute(
            "UPDATE external_mcp SET internet_audience = ?1 WHERE id = 1 AND (?1 IS NULL OR enabled = 1)",
            [audience],
        )?;
        if changed != 1 {
            return Err(CodedError::raised(
                error_code::EXTERNAL_MCP_DISABLED,
                "Enable MCP before enabling internet access.",
                &[],
            )
            .into());
        }
        Ok(())
    }

    pub fn external_mcp_tokens(&self) -> Result<Vec<ExternalMcpToken>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(
            "SELECT id, name, created_at, last_used_at, audience FROM external_mcp_tokens
             WHERE audience IS NULL OR audience NOT GLOB 'compat:*' ORDER BY rowid DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(ExternalMcpToken {
                id: row.get(0)?,
                name: row.get(1)?,
                created_at: row.get(2)?,
                last_used_at: row.get(3)?,
                audience: row.get(4)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn issue_external_mcp_token(
        &self,
        name: &str,
        digest: &[u8],
        audience: Option<&str>,
        now: i64,
    ) -> Result<String> {
        let id = uuid::Uuid::new_v4().to_string();
        self.lock().execute(
            "INSERT INTO external_mcp_tokens (id, name, digest, audience, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, name, digest, audience, now],
        )?;
        Ok(id)
    }

    /// Only a loopback-only grant can opt in. Withdrawing access also works
    /// after a profile disappears, but cannot affect a different approval.
    pub fn set_external_mcp_token_internet(
        &self,
        id: &str,
        audience: &str,
        enabled: bool,
    ) -> Result<bool> {
        if audience.starts_with("compat:") {
            return Ok(false);
        }
        let (before, after) = if enabled {
            (None, Some(audience))
        } else {
            (Some(audience), None)
        };
        Ok(self.lock().execute(
            "UPDATE external_mcp_tokens SET audience = ?3 WHERE id = ?1 AND audience IS ?2
             AND (?3 IS NULL OR EXISTS (SELECT 1 FROM external_mcp
                  WHERE id = 1 AND enabled = 1 AND internet_audience = ?3))",
            params![id, before, after],
        )? == 1)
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
    pub fn accept_external_mcp_token(
        &self,
        digest: &[u8],
        audience: Option<&str>,
        now: i64,
    ) -> Result<bool> {
        let conn = self.lock();
        let found = conn
            .query_row(
                "SELECT last_used_at FROM external_mcp_tokens WHERE digest = ?1
                 AND (audience IS NULL OR audience NOT GLOB 'compat:*')
                 AND (?2 IS NULL OR audience = ?2)
                 AND EXISTS (SELECT 1 FROM external_mcp WHERE id = 1 AND enabled = 1
                             AND (?2 IS NULL OR internet_audience = ?2))",
                params![digest, audience],
                |row| row.get::<_, Option<i64>>(0),
            )
            .optional()?;
        let Some(last) = found else { return Ok(false) };
        if last.is_none_or(|at| now < at || now.saturating_sub(at) >= LAST_USE_INTERVAL_MS) {
            conn.execute(
                "UPDATE external_mcp_tokens SET last_used_at = ?1 WHERE digest = ?2",
                params![now, digest],
            )?;
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::{Store, LAST_USE_INTERVAL_MS};
    use crate::test_support::ScratchDir;

    #[test]
    fn stored_terminating_grants_remain_unusable_with_any_endpoint() {
        let dir = ScratchDir::new("mcp-retired-grant");
        let store = Store::open(&dir.join("octoboard.db")).unwrap();
        let audience = "compat:retired";
        let digest = [7; 32];
        let now = 5_000;
        store.set_external_mcp(true, None).unwrap();
        store.set_internet_audience(Some(audience)).unwrap();
        let retired = store
            .issue_external_mcp_token("Retired grant", &digest, Some(audience), 1_000)
            .unwrap();
        let local = store
            .issue_external_mcp_token("Local grant", &[8; 32], None, 1_000)
            .unwrap();

        assert_eq!(store.internet_audience().unwrap(), None);
        assert!(!store.accept_external_mcp_token(&digest, None, now).unwrap());
        assert!(!store
            .accept_external_mcp_token(&digest, Some(audience), now)
            .unwrap());
        assert!(!store
            .set_external_mcp_token_internet(&retired, audience, false)
            .unwrap());
        assert!(!store
            .set_external_mcp_token_internet(&local, audience, true)
            .unwrap());
        let listed = store.external_mcp_tokens().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, local);
        assert!(listed[0].audience.is_none());
        assert!(store
            .accept_external_mcp_token(&[8; 32], None, now)
            .unwrap());
    }

    #[test]
    fn accepting_a_grant_updates_last_use_at_most_once_per_minute() {
        let dir = ScratchDir::new("mcp-grant-last-use");
        let store = Store::open(&dir.join("octoboard.db")).unwrap();
        let audience = "approved-profile";
        let digest = [7; 32];
        let first_use = 5_000;
        store.set_external_mcp(true, None).unwrap();
        store.set_internet_audience(Some(audience)).unwrap();
        store
            .issue_external_mcp_token("Test grant", &digest, Some(audience), 1_000)
            .unwrap();

        let last_use = || store.external_mcp_tokens().unwrap()[0].last_used_at;
        assert_eq!(last_use(), None);
        assert!(!store
            .accept_external_mcp_token(&digest, Some("different-profile"), first_use)
            .unwrap());
        assert_eq!(last_use(), None);
        assert!(store
            .accept_external_mcp_token(&digest, Some(audience), first_use)
            .unwrap());
        assert_eq!(last_use(), Some(first_use));
        assert!(store
            .accept_external_mcp_token(&digest, None, first_use + LAST_USE_INTERVAL_MS - 1)
            .unwrap());
        assert_eq!(last_use(), Some(first_use));
        assert!(store
            .accept_external_mcp_token(&digest, Some(audience), first_use + LAST_USE_INTERVAL_MS)
            .unwrap());
        assert_eq!(last_use(), Some(first_use + LAST_USE_INTERVAL_MS));
        assert!(store
            .accept_external_mcp_token(&digest, Some(audience), first_use)
            .unwrap());
        assert_eq!(last_use(), Some(first_use));
    }
}
