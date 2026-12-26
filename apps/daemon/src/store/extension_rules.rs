//! The assignment rules of the extension library's packages (`crate::protocol::ExtensionRule`), and
//! which packages a launch resolves from them.

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;

use rusqlite::{params, Connection, OptionalExtension};

use super::plugin_servers::PluginServerGiven;
use super::Result;
use super::Store;
use crate::protocol::{
    error_code, AgentId, CodedError, ConnectorServer, ExtensionKind, ExtensionRule,
    ExtensionSessionKinds, SessionKind, EXTENSION_MAX_RULES,
};

/// A package a launch is given: the current version of a package one of whose rules matches the
/// session, or a connector one of whose rules does, with its server as it stood when resolved.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolvedExtension {
    /// The package's id.
    pub id: String,
    pub kind: ExtensionKind,
    pub name: String,
    pub description: Option<String>,
    /// The id of the package's current version, the stored version the launch is given; empty
    /// for a connector, which has none.
    pub version_id: String,
    /// The directory of the package's current version; empty for a connector.
    pub dir: PathBuf,
    /// The names of the plugin's skills that are turned off, which the launch leaves out.
    pub disabled_skills: Vec<String>,
    /// The names of the plugin's MCP servers that are turned off, which the launch leaves out.
    pub disabled_servers: Vec<String>,
    /// A connector's MCP server, read in the same transaction as the rules that select it;
    /// `None` for a skill or a plugin.
    pub connector: Option<ConnectorServer>,
    /// What a plugin's MCP servers were given, by server name, read in the same transaction;
    /// empty for any other package and for a server given nothing.
    pub plugin_servers: BTreeMap<String, PluginServerGiven>,
}

/// A package's rules, in order, with the revision they are at: how many times they changed, by a
/// replacement or by a workspace deletion taking a workspace out of a rule.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PackageRules {
    pub rules: Vec<ExtensionRule>,
    pub revision: i64,
}

impl Store {
    /// The rules of the package `package_id`, in order; refused with `unknown_extension` when there
    /// is no such package.
    pub fn extension_rules(&self, package_id: &str) -> Result<Vec<ExtensionRule>> {
        Ok(self.extension_rules_at_revision(package_id)?.rules)
    }

    /// The rules of the package `package_id` with their revision; refused with
    /// `unknown_extension` when there is no such package.
    pub fn extension_rules_at_revision(&self, package_id: &str) -> Result<PackageRules> {
        let conn = self.lock();
        let Some(revision) = rules_revision(&conn, package_id)? else {
            return Err(super::unknown_extension(package_id).into());
        };
        Ok(PackageRules {
            rules: rules_of(&conn, package_id)?,
            revision,
        })
    }

    /// Replaces the rules of the package `package_id` with `rules`, whatever revision they are at
    /// ([`Self::replace_extension_rules`] with no base).
    pub fn set_extension_rules(&self, package_id: &str, rules: &[ExtensionRule]) -> Result<()> {
        self.replace_extension_rules(package_id, rules, None)
            .map(drop)
    }

    /// Replaces the rules of the package `package_id` with `rules`, in one transaction, and answers
    /// the revision they are now at, one past the one they were at. With `base_revision`, refused
    /// with `extension_rules_changed` unless the rules are at that revision. Refused with
    /// `unknown_extension` when there is no such package, `unknown_workspace` for a rule naming a
    /// workspace there is none of, `field_required` for a rule naming an empty list of workspaces, and
    /// `limit_exceeded` past [`EXTENSION_MAX_RULES`]. A rule naming a workspace twice keeps its first
    /// mention ([`ExtensionRule::checked_workspaces`]).
    ///
    /// The revision is a column of the package, not a field version of `crate::state::field_versions`
    /// (`checked_write`): the rules are a whole list replaced in the store, read and replaced in one
    /// transaction with the check, and changed by the store itself too (a deleted workspace is taken
    /// out of the rules naming it), which the in-memory versions of published form fields would not see.
    pub fn replace_extension_rules(
        &self,
        package_id: &str,
        rules: &[ExtensionRule],
        base_revision: Option<i64>,
    ) -> Result<i64> {
        if rules.len() > EXTENSION_MAX_RULES {
            return Err(CodedError::raised(
                error_code::LIMIT_EXCEEDED,
                format!("a package has at most {EXTENSION_MAX_RULES} rules"),
                &[("limit", "extension_rules")],
            )
            .into());
        }
        let rules = rules
            .iter()
            .cloned()
            .map(ExtensionRule::checked_workspaces)
            .collect::<anyhow::Result<Vec<_>>>()?;
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let Some(revision) = rules_revision(&tx, package_id)? else {
            return Err(super::unknown_extension(package_id).into());
        };
        if base_revision.is_some_and(|base| base != revision) {
            return Err(CodedError::raised(
                error_code::EXTENSION_RULES_CHANGED,
                format!(
                    "the rules of the package {package_id} were changed since revision {}; they \
                     are at revision {revision}",
                    base_revision.unwrap_or_default()
                ),
                &[("extension", package_id)],
            )
            .into());
        }
        for workspace in rules
            .iter()
            .filter_map(|rule| rule.workspace_ids.as_deref())
            .flatten()
        {
            let known = tx
                .query_row(
                    "SELECT 1 FROM workspaces WHERE id = ?1",
                    params![workspace],
                    |_| Ok(()),
                )
                .optional()?
                .is_some();
            if !known {
                return Err(CodedError::unknown_workspace(workspace).into());
            }
        }
        tx.execute(
            "DELETE FROM extension_rules WHERE package_id = ?1",
            params![package_id],
        )?;
        for (position, rule) in rules.iter().enumerate() {
            let agents = rule.agents.as_ref().map(|agents| {
                serde_json::to_string(
                    &agents
                        .iter()
                        .map(|agent| agent.wire_name())
                        .collect::<Vec<_>>(),
                )
                .expect("a list of strings serializes")
            });
            tx.execute(
                "INSERT INTO extension_rules (package_id, position, session_kinds, agents)
                 VALUES (?1, ?2, ?3, ?4)",
                params![
                    package_id,
                    position as i64,
                    kinds_name(rule.session_kinds),
                    agents,
                ],
            )?;
            for (at, workspace) in rule.workspace_ids.iter().flatten().enumerate() {
                tx.execute(
                    "INSERT INTO extension_rule_workspaces
                         (package_id, rule_position, position, workspace_id)
                     VALUES (?1, ?2, ?3, ?4)",
                    params![package_id, position as i64, at as i64, workspace],
                )?;
            }
        }
        tx.execute(
            "UPDATE extension_packages SET rules_revision = rules_revision + 1 WHERE id = ?1",
            params![package_id],
        )?;
        tx.commit()?;
        Ok(revision + 1)
    }

    /// The packages a session of `kind` and `agent` in the workspace `workspace_id` is given: the
    /// current version of every package one of whose rules matches it (rules combine as a union),
    /// by name. A package with no rule, or that is turned off, reaches no session.
    pub fn resolve_extensions(
        &self,
        workspace_id: &str,
        kind: SessionKind,
        agent: AgentId,
    ) -> Result<Vec<ResolvedExtension>> {
        resolve(&self.lock(), workspace_id, kind, agent)
    }

    /// The packages the launch of the session `session`, of `kind` and `agent` in the workspace
    /// `workspace_id`, is given ([`Self::resolve_extensions`]), recorded as the stored versions it
    /// was given in place of what an earlier launch of it was given, in one transaction: a version
    /// stops being current only in a transaction of its own, so the one recorded is the one
    /// resolved, and it is kept while the session holds it (see
    /// `coordinator::extensions::remove_unused_versions`).
    pub fn resolve_and_record_extensions(
        &self,
        session: &str,
        workspace_id: &str,
        kind: SessionKind,
        agent: AgentId,
    ) -> Result<Vec<ResolvedExtension>> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let resolved = resolve(&tx, workspace_id, kind, agent)?;
        // A connector has no stored version to keep: its server is what the launch was given.
        let versions: Vec<&str> = resolved
            .iter()
            .filter(|package| package.connector.is_none())
            .map(|package| package.version_id.as_str())
            .collect();
        super::extensions::record_uses(&tx, session, &versions)?;
        tx.commit()?;
        Ok(resolved)
    }
}

/// [`Store::resolve_extensions`] on `conn`.
fn resolve(
    conn: &Connection,
    workspace_id: &str,
    kind: SessionKind,
    agent: AgentId,
) -> Result<Vec<ResolvedExtension>> {
    let mut statement = conn.prepare(
        "SELECT DISTINCT package_id FROM extension_rules AS rule
         WHERE NOT EXISTS (SELECT 1 FROM extension_rule_workspaces AS named
                           WHERE named.package_id = rule.package_id
                             AND named.rule_position = rule.position)
            OR EXISTS (SELECT 1 FROM extension_rule_workspaces AS named
                       WHERE named.package_id = rule.package_id
                         AND named.rule_position = rule.position
                         AND named.workspace_id = ?1)",
    )?;
    let candidates = statement
        .query_map(params![workspace_id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(statement);
    let mut resolved = Vec::new();
    for package_id in candidates {
        let matched = rules_of(conn, &package_id)?
            .iter()
            .any(|rule| rule.matches(workspace_id, kind, agent));
        if !matched {
            continue;
        }
        let row = conn
            .query_row(
                "SELECT p.kind, p.name, p.description, v.path, v.id, p.disabled_skills, p.connector,
                        p.disabled_servers
                 FROM extension_packages p
                 LEFT JOIN extension_versions v ON v.id = p.current_version
                 WHERE p.id = ?1 AND p.enabled = 1",
                params![package_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, Option<String>>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, Option<String>>(6)?,
                        row.get::<_, String>(7)?,
                    ))
                },
            )
            .optional()?;
        let Some((
            kind,
            name,
            description,
            path,
            version_id,
            disabled_skills,
            connector,
            disabled_servers,
        )) = row
        else {
            continue;
        };
        let (kind, version_id, path, connector) = match (kind.as_str(), version_id, path) {
            ("skill", Some(version_id), Some(path)) => {
                (ExtensionKind::Skill, version_id, path, None)
            }
            ("plugin", Some(version_id), Some(path)) => {
                (ExtensionKind::Plugin, version_id, path, None)
            }
            ("connector", _, _) => {
                // A server of a form a later build wrote is left out rather than misread.
                let Some(server) =
                    connector.and_then(|text| serde_json::from_str::<ConnectorServer>(&text).ok())
                else {
                    continue;
                };
                (
                    ExtensionKind::Connector,
                    String::new(),
                    String::new(),
                    Some(server),
                )
            }
            // A kind a later build wrote, or a package whose current version is gone; left out
            // rather than misread.
            _ => continue,
        };
        let plugin_servers = if kind == ExtensionKind::Plugin {
            super::plugin_servers::read_given(conn, &package_id)?
        } else {
            BTreeMap::new()
        };
        resolved.push(ResolvedExtension {
            id: package_id,
            kind,
            name,
            description,
            version_id,
            dir: PathBuf::from(path),
            disabled_skills: serde_json::from_str(&disabled_skills).unwrap_or_default(),
            disabled_servers: serde_json::from_str(&disabled_servers).unwrap_or_default(),
            connector,
            plugin_servers,
        });
    }
    resolved.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.dir.cmp(&b.dir))
    });
    Ok(resolved)
}

/// The revision of the rules of the package `package_id`; `None` when there is no such package.
fn rules_revision(conn: &Connection, package_id: &str) -> Result<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT rules_revision FROM extension_packages WHERE id = ?1",
            params![package_id],
            |row| row.get(0),
        )
        .optional()?)
}

fn rules_of(conn: &Connection, package_id: &str) -> Result<Vec<ExtensionRule>> {
    let mut statement = conn.prepare(
        "SELECT rule_position, workspace_id FROM extension_rule_workspaces
         WHERE package_id = ?1 ORDER BY rule_position, position",
    )?;
    let mut workspaces: HashMap<i64, Vec<String>> = HashMap::new();
    for row in statement.query_map(params![package_id], |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
    })? {
        let (position, workspace) = row?;
        workspaces.entry(position).or_default().push(workspace);
    }
    drop(statement);
    let mut statement = conn.prepare(
        "SELECT position, session_kinds, agents FROM extension_rules
         WHERE package_id = ?1 ORDER BY position",
    )?;
    let rows = statement
        .query_map(params![package_id], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .filter_map(|(position, kinds, agents)| {
            Some(ExtensionRule {
                workspace_ids: workspaces.remove(&position),
                session_kinds: kinds_of(&kinds)?,
                // An id this build does not register is left out of the list: no session of it
                // can be launched here.
                agents: agents.map(|text| {
                    serde_json::from_str::<Vec<String>>(&text)
                        .unwrap_or_default()
                        .iter()
                        .filter_map(|id| AgentId::from_wire_name(id))
                        .collect()
                }),
            })
        })
        .collect())
}

fn kinds_name(kinds: ExtensionSessionKinds) -> &'static str {
    match kinds {
        ExtensionSessionKinds::Hub => "hub",
        ExtensionSessionKinds::Project => "project",
        ExtensionSessionKinds::Both => "both",
    }
}

fn kinds_of(name: &str) -> Option<ExtensionSessionKinds> {
    match name {
        "hub" => Some(ExtensionSessionKinds::Hub),
        "project" => Some(ExtensionSessionKinds::Project),
        "both" => Some(ExtensionSessionKinds::Both),
        _ => None,
    }
}

#[cfg(test)]
mod tests;
