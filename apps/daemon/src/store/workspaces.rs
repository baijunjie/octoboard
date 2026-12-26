//! The workspaces table and its provider rows: a workspace's record, its per-provider account
//! references and launch defaults.

use std::collections::HashMap;

use super::Result;
use rusqlite::{params, Connection, OptionalExtension, Row, Transaction};

use super::rows::{
    agent_from_row, compatibility_from_text, compatibility_to_text, enum_to_text,
    registered_provider_clause,
};
use super::Store;
use crate::protocol::{AgentId, CodedError, Launch, PerAgent, Workspace};

const WORKSPACE_COLUMNS: &str = "id, name, workdir, default_agent, icon, hub_session_prompt,
                               created_at, project_session_agent";

/// The `session_kind` of the `workspace_launches` rows for a workspace's own sessions, and for the
/// project sessions opened in it.
const HUB_SESSIONS: &str = "hub";
const PROJECT_SESSIONS: &str = "project";

impl Store {
    pub fn insert_workspace(&self, workspace: &Workspace) -> Result<()> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO workspaces (id, name, workdir, default_agent, icon, hub_session_prompt,
                                   created_at, project_session_agent)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                workspace.id,
                workspace.name,
                workspace.workdir,
                enum_to_text(&workspace.default_agent),
                workspace.icon,
                workspace.hub_session_prompt,
                workspace.created_at,
                workspace.project_session_agent.as_ref().map(enum_to_text),
            ],
        )?;
        write_provider_rows(&tx, workspace)?;
        tx.commit()?;
        Ok(())
    }

    /// Writes the workspace's record and its registered providers' rows. A stored default agent or
    /// project session agent naming a provider that is not registered is kept while the workspace
    /// still reads as it did (the first registered provider, following the default agent), so an
    /// edit of anything else does not lose it.
    pub fn update_workspace(&self, workspace: &Workspace) -> Result<()> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let changed = tx.execute(
            &format!(
                "UPDATE workspaces SET name = ?2,
                     default_agent = CASE WHEN ?3 = ?7 AND NOT ({}) THEN default_agent
                                          ELSE ?3 END,
                     icon = ?4, hub_session_prompt = ?5,
                     project_session_agent = CASE WHEN ?6 IS NULL AND NOT ({})
                                                  THEN project_session_agent ELSE ?6 END
                 WHERE id = ?1",
                registered_provider_clause("default_agent"),
                registered_provider_clause("project_session_agent"),
            ),
            params![
                workspace.id,
                workspace.name,
                enum_to_text(&workspace.default_agent),
                workspace.icon,
                workspace.hub_session_prompt,
                workspace.project_session_agent.as_ref().map(enum_to_text),
                enum_to_text(&AgentId::ALL[0]),
            ],
        )?;
        if changed > 0 {
            write_provider_rows(&tx, workspace)?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Deletes the workspace `id`, with what cascades from it, and answers the ids of the extension
    /// packages that had a rule naming it: the workspace is taken out of those rules, and a rule it
    /// was the last workspace of is deleted by the store's trigger (a rule with no workspace would match
    /// every one). Their
    /// rules revision is moved on in the same transaction, as a replacement of their rules would,
    /// so that a client holding the earlier rules cannot write them back over the change.
    pub fn delete_workspace(&self, id: &str) -> Result<Vec<String>> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let ruled = {
            let mut statement = tx.prepare(
                "SELECT DISTINCT package_id FROM extension_rule_workspaces WHERE workspace_id = ?1
                 ORDER BY package_id",
            )?;
            let ids = statement
                .query_map(params![id], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            ids
        };
        for package in &ruled {
            tx.execute(
                "UPDATE extension_packages SET rules_revision = rules_revision + 1 WHERE id = ?1",
                params![package],
            )?;
        }
        tx.execute("DELETE FROM workspaces WHERE id = ?1", params![id])?;
        tx.commit()?;
        Ok(ruled)
    }

    pub fn get_workspace(&self, id: &str) -> Result<Option<Workspace>> {
        let conn = self.lock();
        let workspace = conn
            .query_row(
                &format!("SELECT {WORKSPACE_COLUMNS} FROM workspaces WHERE id = ?1"),
                params![id],
                read_workspace,
            )
            .optional()?;
        let Some(workspace) = workspace else {
            return Ok(None);
        };
        let mut workspaces = [workspace];
        read_provider_rows(&conn, Some(id), &mut workspaces)?;
        let [workspace] = workspaces;
        Ok(Some(workspace))
    }

    /// The workspace `id`, or the `unknown_workspace` refusal when there is none.
    pub fn require_workspace(&self, id: &str) -> Result<Workspace> {
        self.get_workspace(id)?
            .ok_or_else(|| CodedError::unknown_workspace(id).into())
    }

    pub fn list_workspaces(&self) -> Result<Vec<Workspace>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(&format!(
            "SELECT {WORKSPACE_COLUMNS} FROM workspaces ORDER BY created_at"
        ))?;
        let mut workspaces = stmt
            .query_map([], read_workspace)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(stmt);
        read_provider_rows(&conn, None, &mut workspaces)?;
        Ok(workspaces)
    }
}

/// A workspace's record without its provider rows. A default agent naming no registered provider
/// reads as the first registered one, and a project session agent naming none as following the
/// default agent.
fn read_workspace(row: &Row<'_>) -> rusqlite::Result<Workspace> {
    let project_session_agent: Option<String> = row.get(7)?;
    Ok(Workspace {
        id: row.get(0)?,
        name: row.get(1)?,
        workdir: row.get(2)?,
        default_agent: agent_from_row(row, 3)?.unwrap_or(AgentId::ALL[0]),
        accounts: PerAgent::default(),
        launch: PerAgent::default(),
        icon: row.get(4)?,
        hub_session_prompt: row.get(5)?,
        created_at: row.get(6)?,
        project_session_agent: project_session_agent.and_then(|id| AgentId::from_wire_name(&id)),
        project_session_launch: PerAgent::default(),
        versions: Default::default(),
    })
}

/// Replaces the provider rows of the workspace with the workspace's values, for the registered
/// providers only: rows naming another provider are left as they are. A provider holding nothing
/// but defaults has no row.
fn write_provider_rows(tx: &Transaction<'_>, workspace: &Workspace) -> Result<()> {
    tx.execute(
        &format!(
            "DELETE FROM workspace_providers WHERE workspace_id = ?1 AND {}",
            registered_provider_clause("provider")
        ),
        params![workspace.id],
    )?;
    tx.execute(
        &format!(
            "DELETE FROM workspace_launches WHERE workspace_id = ?1 AND {}",
            registered_provider_clause("provider")
        ),
        params![workspace.id],
    )?;
    for (agent, account) in workspace.accounts.iter() {
        if let Some(account_id) = account {
            tx.execute(
                "INSERT INTO workspace_providers (workspace_id, provider, account_id)
                 VALUES (?1, ?2, ?3)",
                params![workspace.id, agent.wire_name(), account_id],
            )?;
        }
    }
    for (session_kind, launches) in [
        (HUB_SESSIONS, &workspace.launch),
        (PROJECT_SESSIONS, &workspace.project_session_launch),
    ] {
        for (agent, launch) in launches.iter() {
            if launch.model.is_some() || launch.effort.is_some() || !launch.compatibility.is_empty()
            {
                tx.execute(
                    "INSERT INTO workspace_launches
                         (workspace_id, provider, session_kind, model, effort, compatibility)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        workspace.id,
                        agent.wire_name(),
                        session_kind,
                        launch.model,
                        launch.effort,
                        compatibility_to_text(&launch.compatibility)
                    ],
                )?;
            }
        }
    }
    Ok(())
}

/// Fills in the provider rows of `workspaces`, those of the workspace `only` or of all of them. A row
/// naming a provider this build does not register is left out.
fn read_provider_rows(
    conn: &Connection,
    only: Option<&str>,
    workspaces: &mut [Workspace],
) -> Result<()> {
    let positions: HashMap<String, usize> = workspaces
        .iter()
        .enumerate()
        .map(|(position, workspace)| (workspace.id.clone(), position))
        .collect();
    let mut stmt = conn.prepare(
        "SELECT workspace_id, provider, account_id FROM workspace_providers
         WHERE ?1 IS NULL OR workspace_id = ?1",
    )?;
    let accounts = stmt
        .query_map(params![only], |row| {
            Ok((
                row.get::<_, String>(0)?,
                agent_from_row(row, 1)?,
                row.get::<_, String>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (workspace_id, agent, account_id) in accounts {
        if let (Some(&position), Some(agent)) = (positions.get(&workspace_id), agent) {
            workspaces[position].accounts[agent] = Some(account_id);
        }
    }
    let mut stmt = conn.prepare(
        "SELECT workspace_id, provider, session_kind, model, effort, compatibility
         FROM workspace_launches
         WHERE ?1 IS NULL OR workspace_id = ?1",
    )?;
    let launches = stmt
        .query_map(params![only], |row| {
            Ok((
                row.get::<_, String>(0)?,
                agent_from_row(row, 1)?,
                row.get::<_, String>(2)?,
                Launch {
                    model: row.get(3)?,
                    effort: row.get(4)?,
                    compatibility: compatibility_from_text(row.get(5)?),
                },
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (workspace_id, agent, session_kind, mut launch) in launches {
        let (Some(&position), Some(agent)) = (positions.get(&workspace_id), agent) else {
            continue;
        };
        launch.compatibility = agent.descriptor().known_compatibility(launch.compatibility);
        let workspace = &mut workspaces[position];
        match session_kind.as_str() {
            HUB_SESSIONS => workspace.launch[agent] = launch,
            PROJECT_SESSIONS => workspace.project_session_launch[agent] = launch,
            _ => {}
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{error_code, error_parts};

    use crate::store::test_support::*;

    /// A workspace that is stored is read back, and one that is not is refused with the
    /// `unknown_workspace` error naming the id that was asked for.
    #[test]
    fn requiring_a_workspace_reads_a_stored_one_and_refuses_an_unknown_one_with_its_code() {
        let path = temp_db("require-workspace");
        let store = Store::open(&path).expect("store");
        store
            .insert_workspace(&workspace(None, None, None))
            .expect("workspace");

        assert_eq!(
            store.require_workspace("workspace-1").expect("stored").id,
            "workspace-1"
        );

        let refused: anyhow::Error = store.require_workspace("nope").expect_err("unknown").into();
        assert_eq!(
            error_parts(&refused),
            error_parts(&CodedError::unknown_workspace("nope"))
        );
        assert_eq!(error_parts(&refused).0, error_code::UNKNOWN_WORKSPACE);
        assert_eq!(error_parts(&refused).2, "unknown workspace nope");
    }

    /// A workspace's hub session model and effort round-trip through update, insert and a
    /// reopening, each of the six independent.
    #[test]
    fn the_hub_session_launch_columns_round_trip() {
        let path = temp_db("hub-session-launch-columns");
        {
            let store = Store::open(&path).expect("store");
            store
                .insert_workspace(&workspace(None, None, None))
                .expect("workspace");
        }

        let store = Store::open(&path).expect("reopened");
        let mut kept = store.get_workspace("workspace-1").unwrap().expect("kept");
        assert_eq!(kept.launch[AgentId::CLAUDE].model, None);
        // Six distinct values, so a pair of columns swapped between the SELECT list and the
        // positional reads fails here.
        kept.launch[AgentId::CLAUDE].model = Some("claude-model".to_string());
        kept.launch[AgentId::CLAUDE].effort = Some("claude-effort".to_string());
        kept.launch[AgentId::CODEX].model = Some("codex-model".to_string());
        kept.launch[AgentId::CODEX].effort = Some("codex-effort".to_string());
        kept.launch[AgentId::GROK].model = Some("grok-model".to_string());
        kept.launch[AgentId::GROK].effort = Some("grok-effort".to_string());
        store.update_workspace(&kept).expect("writes the columns");
        let reread = store.get_workspace("workspace-1").unwrap().expect("kept");
        assert_eq!(
            reread.launch[AgentId::CLAUDE].model.as_deref(),
            Some("claude-model")
        );
        assert_eq!(
            reread.launch[AgentId::CLAUDE].effort.as_deref(),
            Some("claude-effort")
        );
        assert_eq!(
            reread.launch[AgentId::CODEX].model.as_deref(),
            Some("codex-model")
        );
        assert_eq!(
            reread.launch[AgentId::CODEX].effort.as_deref(),
            Some("codex-effort")
        );
        assert_eq!(
            reread.launch[AgentId::GROK].model.as_deref(),
            Some("grok-model")
        );
        assert_eq!(
            reread.launch[AgentId::GROK].effort.as_deref(),
            Some("grok-effort")
        );

        // A workspace inserted with all six set reads them back the same way.
        let mut inserted = workspace(None, None, None);
        inserted.id = "workspace-2".to_string();
        inserted.workdir = "/tmp/workspace-2".to_string();
        inserted.launch[AgentId::CLAUDE].model = kept.launch[AgentId::CLAUDE].model.clone();
        inserted.launch[AgentId::CLAUDE].effort = kept.launch[AgentId::CLAUDE].effort.clone();
        inserted.launch[AgentId::CODEX].model = kept.launch[AgentId::CODEX].model.clone();
        inserted.launch[AgentId::CODEX].effort = kept.launch[AgentId::CODEX].effort.clone();
        inserted.launch[AgentId::GROK].model = kept.launch[AgentId::GROK].model.clone();
        inserted.launch[AgentId::GROK].effort = kept.launch[AgentId::GROK].effort.clone();
        store.insert_workspace(&inserted).expect("insert");
        let listed = store.get_workspace("workspace-2").unwrap().expect("listed");
        assert_eq!(
            [
                listed.launch[AgentId::CLAUDE].model.clone(),
                listed.launch[AgentId::CLAUDE].effort.clone(),
                listed.launch[AgentId::CODEX].model.clone(),
                listed.launch[AgentId::CODEX].effort.clone(),
                listed.launch[AgentId::GROK].model.clone(),
                listed.launch[AgentId::GROK].effort.clone(),
            ]
            .map(|field| field.expect("set")),
            [
                "claude-model",
                "claude-effort",
                "codex-model",
                "codex-effort",
                "grok-model",
                "grok-effort",
            ]
        );

        // Reopened once more, the same values are read back from the stored columns.
        drop(store);
        let store = Store::open(&path).expect("reopened again");
        let again = store.get_workspace("workspace-1").unwrap().expect("kept");
        assert_eq!(
            again.launch[AgentId::CODEX].effort.as_deref(),
            Some("codex-effort")
        );
    }

    /// A workspace follows `default_agent` until it names a project session agent, which then
    /// round-trips.
    #[test]
    fn the_project_session_agent_round_trips() {
        let path = temp_db("project-session-agent-column");
        let store = Store::open(&path).expect("store");
        store
            .insert_workspace(&workspace(None, None, None))
            .expect("workspace");
        let mut kept = store.get_workspace("workspace-1").unwrap().expect("kept");
        assert_eq!(kept.project_session_agent, None);
        kept.project_session_agent = Some(AgentId::GROK);
        store.update_workspace(&kept).expect("writes the column");
        let reread = store.get_workspace("workspace-1").unwrap().expect("kept");
        assert_eq!(reread.project_session_agent, Some(AgentId::GROK));
    }

    /// A workspace's project session model and effort start unset and round-trip, each of the six
    /// independent.
    #[test]
    fn the_workspace_project_session_launch_columns_round_trip() {
        let path = temp_db("workspace-project-session-launch-columns");
        let store = Store::open(&path).expect("store");
        store
            .insert_workspace(&workspace(None, None, None))
            .expect("workspace");
        let mut kept = store.get_workspace("workspace-1").unwrap().expect("kept");
        assert_eq!(kept.project_session_launch[AgentId::CLAUDE].model, None);
        assert_eq!(kept.project_session_launch[AgentId::GROK].effort, None);
        // Six distinct values, so a pair of columns swapped between the SELECT list and the
        // positional reads fails here.
        kept.project_session_launch[AgentId::CLAUDE].model = Some("claude-model".to_string());
        kept.project_session_launch[AgentId::CLAUDE].effort = Some("claude-effort".to_string());
        kept.project_session_launch[AgentId::CODEX].model = Some("codex-model".to_string());
        kept.project_session_launch[AgentId::CODEX].effort = Some("codex-effort".to_string());
        kept.project_session_launch[AgentId::GROK].model = Some("grok-model".to_string());
        kept.project_session_launch[AgentId::GROK].effort = Some("grok-effort".to_string());
        store.update_workspace(&kept).expect("writes the columns");
        let reread = store.get_workspace("workspace-1").unwrap().expect("kept");
        assert_eq!(
            reread.project_session_launch[AgentId::CLAUDE]
                .model
                .as_deref(),
            Some("claude-model")
        );
        assert_eq!(
            reread.project_session_launch[AgentId::CLAUDE]
                .effort
                .as_deref(),
            Some("claude-effort")
        );
        assert_eq!(
            reread.project_session_launch[AgentId::CODEX]
                .model
                .as_deref(),
            Some("codex-model")
        );
        assert_eq!(
            reread.project_session_launch[AgentId::CODEX]
                .effort
                .as_deref(),
            Some("codex-effort")
        );
        assert_eq!(
            reread.project_session_launch[AgentId::GROK]
                .model
                .as_deref(),
            Some("grok-model")
        );
        assert_eq!(
            reread.project_session_launch[AgentId::GROK]
                .effort
                .as_deref(),
            Some("grok-effort")
        );
    }

    /// A workspace carries no hub session instructions of the user's own until it is given
    /// some, which then round-trip.
    #[test]
    fn the_hub_session_prompt_round_trips() {
        let path = temp_db("hub-session-prompt-column");
        let store = Store::open(&path).expect("store");
        store
            .insert_workspace(&workspace(None, None, None))
            .expect("workspace");
        let mut kept = store.get_workspace("workspace-1").unwrap().expect("kept");
        assert_eq!(kept.hub_session_prompt, None);
        kept.hub_session_prompt = Some("Be brief.".to_string());
        store.update_workspace(&kept).expect("writes the column");
        let reread = store.get_workspace("workspace-1").unwrap().expect("kept");
        assert_eq!(reread.hub_session_prompt.as_deref(), Some("Be brief."));
    }

    /// A workspace's references round-trip as written, and a session keeps its own copy of its
    /// account's directory regardless of what the workspace's reference is afterwards: only
    /// `set_session_account` changes it, and always the two fields together.
    #[test]
    fn a_workspaces_account_references_round_trip_and_a_session_keeps_its_own_directory() {
        let path = temp_db("round-trip");
        let store = Store::open(&path).expect("store");

        store
            .insert_account(&account(
                "claude-acct",
                AgentId::CLAUDE,
                "/home/u/.claude-alt",
            ))
            .expect("account");
        store
            .insert_account(&account("codex-acct", AgentId::CODEX, "/home/u/.codex-alt"))
            .expect("account");
        store
            .insert_account(&account("grok-acct", AgentId::GROK, "/home/u/.grok-alt"))
            .expect("account");
        store
            .insert_workspace(&workspace(
                Some("claude-acct"),
                Some("codex-acct"),
                Some("grok-acct"),
            ))
            .expect("insert");
        let stored = store.get_workspace("workspace-1").unwrap().unwrap();
        assert_eq!(
            stored.accounts[AgentId::CLAUDE].as_deref(),
            Some("claude-acct")
        );
        assert_eq!(
            stored.accounts[AgentId::CODEX].as_deref(),
            Some("codex-acct")
        );
        assert_eq!(stored.accounts[AgentId::GROK].as_deref(), Some("grok-acct"));

        let mut opened = session(Some("/home/u/.claude-alt"));
        opened.account_id = Some("claude-acct".to_string());
        store.insert_session(&opened).expect("insert");

        // Updating the session's mutable fields leaves the account and directory it has alone —
        // neither is in `update_session`'s write set.
        let mut live = store.get_session("session-1").unwrap().unwrap();
        live.account_id = Some("elsewhere".to_string());
        live.config_dir = Some("/elsewhere".to_string());
        live.title = "Renamed".to_string();
        store.update_session(&live).expect("update");
        let after = store.get_session("session-1").unwrap().unwrap();
        assert_eq!(after.title, "Renamed");
        assert_eq!(after.account_id.as_deref(), Some("claude-acct"));
        assert_eq!(after.config_dir.as_deref(), Some("/home/u/.claude-alt"));

        // The switch's write path moves both together, to the default account (nothing pinned)
        // included, and reports a session that is gone as `None`.
        let moved = store
            .set_session_account("session-1", None, None)
            .unwrap()
            .expect("the session");
        assert_eq!((moved.account_id, moved.config_dir), (None, None));
        assert!(store
            .set_session_account("missing", None, None)
            .unwrap()
            .is_none());
    }

    #[test]
    fn updating_a_workspace_persists_each_agents_account_reference() {
        let path = temp_db("update-workspace");
        let store = Store::open(&path).expect("store");
        store
            .insert_account(&account("alt", AgentId::CLAUDE, "/home/u/.alt"))
            .expect("account");
        store
            .insert_account(&account("other", AgentId::CLAUDE, "/home/u/other"))
            .expect("account");
        let mut stored = workspace(None, None, None);
        store.insert_workspace(&stored).expect("insert");
        let read = |store: &Store| {
            store
                .get_workspace("workspace-1")
                .unwrap()
                .unwrap()
                .accounts[AgentId::CLAUDE]
                .clone()
        };
        assert_eq!(read(&store), None);

        for account_id in [Some("alt"), Some("other"), None] {
            stored.accounts[AgentId::CLAUDE] = account_id.map(str::to_string);
            store.update_workspace(&stored).expect("update");
            assert_eq!(read(&store), account_id.map(str::to_string));
        }
    }

    /// Every registered provider's account and both launch pairs round-trip, each independent of
    /// the others, and a provider holding only defaults has no row.
    #[test]
    fn every_registered_providers_values_round_trip_and_defaults_have_no_rows() {
        let path = temp_db("workspace-every-provider");
        let store = Store::open(&path).expect("store");
        let mut stored = workspace(None, None, None);
        for agent in AgentId::ALL {
            let id = agent.wire_name();
            stored.accounts[agent] = Some(format!("{id}-account"));
            stored.launch[agent].model = Some(format!("{id}-workspace-model"));
            stored.project_session_launch[agent].effort = Some(format!("{id}-project-effort"));
        }
        store.insert_workspace(&stored).expect("insert");
        let read = store.get_workspace("workspace-1").unwrap().expect("stored");
        assert_eq!(read.accounts, stored.accounts);
        assert_eq!(read.launch, stored.launch);
        assert_eq!(read.project_session_launch, stored.project_session_launch);
        assert_eq!(
            store.list_workspaces().unwrap()[0].accounts,
            stored.accounts
        );

        let count = |table: &str| -> i64 {
            store
                .lock()
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                    row.get(0)
                })
                .unwrap()
        };
        assert_eq!(count("workspace_providers"), AgentId::ALL.len() as i64);
        assert_eq!(count("workspace_launches"), 2 * AgentId::ALL.len() as i64);

        let mut cleared = stored.clone();
        cleared.accounts = Default::default();
        cleared.launch = Default::default();
        cleared.project_session_launch = Default::default();
        store.update_workspace(&cleared).expect("update");
        assert_eq!(count("workspace_providers"), 0);
        assert_eq!(count("workspace_launches"), 0);
        assert_eq!(
            store.get_workspace("workspace-1").unwrap().unwrap().launch,
            cleared.launch
        );
    }

    /// Rows naming a provider that is not registered stay in the store through writes and are left
    /// out of a load, and the workspace's default and project session agents naming one fall back.
    #[test]
    fn rows_of_an_unregistered_provider_are_kept_and_left_out_of_a_load() {
        let path = temp_db("workspace-unregistered-provider");
        let store = Store::open(&path).expect("store");
        let mut stored = workspace(Some("kept-account"), None, None);
        store.insert_workspace(&stored).expect("insert");
        {
            let conn = store.lock();
            conn.execute_batch(
                "INSERT INTO workspace_providers (workspace_id, provider, account_id)
                     VALUES ('workspace-1', 'retired', 'retired-account');
                 INSERT INTO workspace_launches (workspace_id, provider, session_kind, model, effort)
                     VALUES ('workspace-1', 'retired', 'hub', 'm', 'e'),
                            ('workspace-1', 'retired', 'project', 'm', 'e');
                 UPDATE workspaces SET default_agent = 'retired', project_session_agent = 'retired';",
            )
            .unwrap();
        }
        let read = store
            .get_workspace("workspace-1")
            .unwrap()
            .expect("not hidden");
        assert_eq!(read.default_agent, AgentId::ALL[0]);
        assert_eq!(read.project_session_agent, None);
        assert_eq!(read.project_session_default(), AgentId::ALL[0]);
        assert_eq!(
            read.accounts[AgentId::CLAUDE].as_deref(),
            Some("kept-account")
        );
        assert!(AgentId::ALL
            .iter()
            .all(|agent| read.launch[*agent] == Launch::default()));
        assert_eq!(store.list_workspaces().unwrap().len(), 1);

        // Writing the workspace replaces the registered providers' rows and leaves the others.
        stored.accounts[AgentId::CLAUDE] = None;
        stored.launch[AgentId::CODEX].model = Some("codex-model".to_string());
        store.update_workspace(&stored).expect("update");
        let count = |table: &str, provider: &str| -> i64 {
            store
                .lock()
                .query_row(
                    &format!("SELECT COUNT(*) FROM {table} WHERE provider = ?1"),
                    params![provider],
                    |row| row.get(0),
                )
                .unwrap()
        };
        assert_eq!(count("workspace_providers", "retired"), 1);
        assert_eq!(count("workspace_launches", "retired"), 2);
        assert_eq!(count("workspace_providers", "claude"), 0);
        assert_eq!(count("workspace_launches", "codex"), 1);

        // The agents it named stay named through a write that reads as they did, and a write
        // that chooses another replaces them.
        let agents = || -> (String, Option<String>) {
            store
                .lock()
                .query_row(
                    "SELECT default_agent, project_session_agent FROM workspaces",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .unwrap()
        };
        assert_eq!(agents(), ("retired".into(), Some("retired".into())));
        stored.default_agent = AgentId::CODEX;
        stored.project_session_agent = Some(AgentId::GROK);
        store.update_workspace(&stored).expect("update");
        assert_eq!(agents(), ("codex".into(), Some("grok".into())));
        store.delete_workspace("workspace-1").unwrap();
        assert_eq!(count("workspace_providers", "retired"), 0);
        assert_eq!(count("workspace_launches", "retired"), 0);
    }

    #[test]
    fn compatibility_launch_held_switches_survive_reopening() {
        let path = temp_db("compatibility-workspace");
        let store = Store::open(&path).unwrap();
        let mut record = workspace(None, None, None);
        record.launch[AgentId::CODEX]
            .compatibility
            .insert("claude_compatibility".into(), false);
        store.insert_workspace(&record).unwrap();
        drop(store);
        let store = Store::open(&path).unwrap();
        assert_eq!(
            store.require_workspace(&record.id).unwrap().launch,
            record.launch
        );
    }

    #[test]
    fn compatibility_project_session_launch_held_switches_survive_reopening() {
        let path = temp_db("compatibility-workspace");
        let store = Store::open(&path).unwrap();
        let mut record = workspace(None, None, None);
        record.project_session_launch[AgentId::CODEX]
            .compatibility
            .insert("claude_compatibility".into(), false);
        store.insert_workspace(&record).unwrap();
        drop(store);
        let store = Store::open(&path).unwrap();
        assert_eq!(
            store
                .require_workspace(&record.id)
                .unwrap()
                .project_session_launch,
            record.project_session_launch
        );
    }

    #[test]
    fn compatibility_launch_ignores_unknown_and_non_overridable_entries() {
        let path = temp_db("compatibility-workspace");
        let store = Store::open(&path).unwrap();
        let mut record = workspace(None, None, None);
        record.launch[AgentId::CODEX].compatibility = [
            ("claude_compatibility".into(), false),
            ("future_switch".into(), true),
            ("approval_reviewer".into(), true),
        ]
        .into();
        store.insert_workspace(&record).unwrap();
        assert_eq!(
            store.require_workspace(&record.id).unwrap().launch[AgentId::CODEX].compatibility,
            [("claude_compatibility".to_string(), false)].into()
        );
    }

    #[test]
    fn compatibility_project_session_launch_ignores_unknown_and_non_overridable_entries() {
        let path = temp_db("compatibility-workspace");
        let store = Store::open(&path).unwrap();
        let mut record = workspace(None, None, None);
        record.project_session_launch[AgentId::CODEX].compatibility = [
            ("claude_compatibility".into(), false),
            ("future_switch".into(), true),
            ("approval_reviewer".into(), true),
        ]
        .into();
        store.insert_workspace(&record).unwrap();
        assert_eq!(
            store
                .require_workspace(&record.id)
                .unwrap()
                .project_session_launch[AgentId::CODEX]
                .compatibility,
            [("claude_compatibility".to_string(), false)].into()
        );
    }

    #[test]
    fn compatibility_workspace_launch_sets_return_to_following_independently() {
        let path = temp_db("compatibility-workspace-following");
        let store = Store::open(&path).unwrap();
        let mut record = workspace(None, None, None);
        record.launch[AgentId::CODEX]
            .compatibility
            .insert("claude_compatibility".into(), false);
        record.project_session_launch[AgentId::GROK]
            .compatibility
            .insert("claude_compatibility".into(), true);
        store.insert_workspace(&record).unwrap();
        let count = || {
            store
                .lock()
                .query_row("SELECT COUNT(*) FROM workspace_launches", [], |r| {
                    r.get::<_, i64>(0)
                })
                .unwrap()
        };
        assert_eq!(count(), 2);
        record.launch[AgentId::CODEX].compatibility.clear();
        store.update_workspace(&record).unwrap();
        assert_eq!(count(), 1);
        assert_eq!(
            store
                .require_workspace(&record.id)
                .unwrap()
                .project_session_launch,
            record.project_session_launch
        );
        record.project_session_launch[AgentId::GROK]
            .compatibility
            .clear();
        store.update_workspace(&record).unwrap();
        assert_eq!(count(), 0);
    }
}
