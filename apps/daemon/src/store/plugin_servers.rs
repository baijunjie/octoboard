//! What a plugin's MCP servers were given (see `crate::extensions::plugin_servers`): values for the
//! variables a server's definition names, for its environment variables and its request headers,
//! whether Octoboard signs in to it, and that sign-in. Each is kept by package and server name, so
//! that it survives the plugin's updates (`prune_for_version` takes out what a new version leaves
//! no place for) and goes with the package. A secret's value is in the system's credential store or
//! secrets file; the rows hold the reference it is kept under.

use std::collections::BTreeMap;

use rusqlite::{params, Connection, OptionalExtension};

use super::extensions::{ConnectorSecretReference, ConnectorStoredSecrets};
use super::Result;
use super::Store;
use crate::protocol::{
    error_code, AddressChangedThrough, CodedError, ConnectorOAuth, ConnectorSecretField,
    ConnectorServer, ConnectorSignIn, ConnectorSignInState, ConnectorTransport, ConnectorValue,
    PluginServer, SignInExpiry,
};

/// What the user gave one MCP server of a plugin, as the records hold it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PluginServerGiven {
    /// The values given to variables the definition names, `plain` or `secret`.
    pub variables: BTreeMap<String, ConnectorValue>,
    /// The values given to a local server's environment variables.
    pub env: BTreeMap<String, ConnectorValue>,
    /// The values given to a remote server's request headers.
    pub headers: BTreeMap<String, ConnectorValue>,
    /// How Octoboard signs in to the server; `None` leaves signing in to the agent.
    pub oauth: Option<ConnectorOAuth>,
    /// How many times it was changed, from 0.
    pub revision: i64,
}

/// A plugin's server's sign-in, as the records hold it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PluginServerSignInRecord {
    /// The reference the tokens are kept under; `None` once they were removed (an expired sign-in
    /// whose address changed).
    pub reference: Option<String>,
    pub state: ConnectorSignInState,
    pub signed_in_at: i64,
    pub error: Option<String>,
    /// What moved the address the sign-in was for, where it expired because it did.
    pub address_changed_through: Option<AddressChangedThrough>,
    /// A digest of the address the sign-in is for, which the tokens' item holds in full.
    pub address_digest: Option<String>,
}

/// The change an `update_plugin_server` makes, for the store to record in one transaction.
pub struct PluginServerChange<'a> {
    /// What the server is given from now on, its `revision` ignored.
    pub given: &'a PluginServerGiven,
    /// The references its secrets that are set are kept under.
    pub references: &'a [ConnectorSecretReference],
    /// With the revision the change is based on, refused with `plugin_server_changed` unless the
    /// server is at it.
    pub base_revision: Option<i64>,
    /// Whether the server's sign-in is signed out by this change.
    pub sign_out: bool,
}

impl Store {
    /// What the plugin `id`'s server `server` was given; `None` where it was given nothing.
    pub fn plugin_server_given(&self, id: &str, server: &str) -> Result<Option<PluginServerGiven>> {
        read_given_of(&self.lock(), id, server)
    }

    /// The references the plugin `id`'s server `server`'s secrets that are set are kept under.
    pub fn plugin_server_secret_references(
        &self,
        id: &str,
        server: &str,
    ) -> Result<Vec<ConnectorSecretReference>> {
        read_references(&self.lock(), id, server)
    }

    /// Records what the plugin `id`'s server `server` is given (`change`) and replaces the
    /// references its secrets are kept under, in one transaction, moving its revision on. Answers
    /// the references the records no longer hold, whose items are then to be removed (the signed-out
    /// sign-in's included), or `None` where there is no plugin of that id. Refused with
    /// `plugin_server_changed` where `base_revision` is not the server's revision.
    pub fn update_plugin_server(
        &self,
        id: &str,
        server: &str,
        change: PluginServerChange<'_>,
    ) -> Result<Option<Vec<String>>> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let there = tx
            .query_row(
                "SELECT 1 FROM extension_packages WHERE id = ?1 AND kind = 'plugin'",
                params![id],
                |_| Ok(()),
            )
            .optional()?
            .is_some();
        if !there {
            return Ok(None);
        }
        let revision = read_given_of(&tx, id, server)?
            .map(|given| given.revision)
            .unwrap_or(0);
        if let Some(base) = change.base_revision {
            if base != revision {
                return Err(plugin_server_changed(id, server, base, revision).into());
            }
        }
        let earlier = read_references(&tx, id, server)?;
        write_given(&tx, id, server, change.given, revision + 1)?;
        tx.execute(
            "DELETE FROM plugin_server_secrets WHERE package_id = ?1 AND server = ?2",
            params![id, server],
        )?;
        insert_references(&tx, id, server, change.references)?;
        let mut dropped: Vec<String> = earlier
            .into_iter()
            .map(|earlier| earlier.reference)
            .filter(|reference| {
                !change
                    .references
                    .iter()
                    .any(|kept| &kept.reference == reference)
            })
            .collect();
        if change.sign_out {
            dropped.extend(delete_sign_in(&tx, id, server)?);
        }
        tx.commit()?;
        Ok(Some(dropped))
    }

    /// The sign-in of the plugin `id`'s server `server`; `None` while it is signed out.
    pub fn plugin_server_sign_in(
        &self,
        id: &str,
        server: &str,
    ) -> Result<Option<PluginServerSignInRecord>> {
        read_sign_in_record(&self.lock(), id, server)
    }

    /// Records the plugin `id`'s server `server` as signed in at `signed_in_at`, its tokens kept
    /// under `reference` for the address with the digest `address_digest`, in place of a sign-in it
    /// had. Answers the reference that sign-in kept its tokens under, whose item is then to be
    /// removed where it differs; `None` where there is no such server given a sign-in
    /// (`oauth`), and nothing is recorded then.
    pub fn set_plugin_server_sign_in(
        &self,
        id: &str,
        server: &str,
        reference: &str,
        signed_in_at: i64,
        address_digest: &str,
    ) -> Result<Option<Option<String>>> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let given = read_given_of(&tx, id, server)?;
        if !given.is_some_and(|given| given.oauth.is_some()) {
            return Ok(None);
        }
        let earlier = read_sign_in_record(&tx, id, server)?.and_then(|record| record.reference);
        tx.execute(
            "INSERT INTO plugin_server_sign_ins
                 (package_id, server, reference, state, signed_in_at, error, address_digest)
             VALUES (?1, ?2, ?3, 'signed_in', ?4, NULL, ?5)
             ON CONFLICT (package_id, server) DO UPDATE SET reference = ?3, state = 'signed_in',
                 signed_in_at = ?4, error = NULL, address_changed_through = NULL,
                 address_digest = ?5",
            params![id, server, reference, signed_in_at, address_digest],
        )?;
        tx.commit()?;
        Ok(Some(earlier))
    }

    /// Marks the sign-in whose tokens are kept under `reference` as expired, for `error`; whether
    /// it was signed in (a sign-in since, or a sign-out, is left alone).
    pub fn expire_plugin_server_sign_in(
        &self,
        id: &str,
        server: &str,
        reference: &str,
        error: &str,
    ) -> Result<bool> {
        let changed = self.lock().execute(
            "UPDATE plugin_server_sign_ins SET state = 'expired', error = ?4
             WHERE package_id = ?1 AND server = ?2 AND reference = ?3 AND state = 'signed_in'",
            params![id, server, reference, error],
        )?;
        Ok(changed > 0)
    }

    /// Expires the sign-in because the address it is for changed, through `through`: its tokens'
    /// reference is cleared. Answers the reference, whose item is then to be removed, or `None`
    /// where the server was not signed in.
    pub fn expire_plugin_server_address(
        &self,
        id: &str,
        server: &str,
        through: AddressChangedThrough,
    ) -> Result<Option<String>> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let Some(record) = read_sign_in_record(&tx, id, server)? else {
            return Ok(None);
        };
        if record.state != ConnectorSignInState::SignedIn {
            return Ok(None);
        }
        tx.execute(
            "UPDATE plugin_server_sign_ins
             SET reference = NULL, state = 'expired', error = NULL, address_changed_through = ?3
             WHERE package_id = ?1 AND server = ?2",
            params![id, server, through_name(through)],
        )?;
        tx.commit()?;
        Ok(record.reference)
    }

    /// Moves the signed-in sign-in from the reference `from` to `to`, where its tokens are kept
    /// under `from` now; whether it did.
    pub fn replace_plugin_server_sign_in_reference(
        &self,
        id: &str,
        server: &str,
        from: &str,
        to: &str,
    ) -> Result<bool> {
        let changed = self.lock().execute(
            "UPDATE plugin_server_sign_ins SET reference = ?4
             WHERE package_id = ?1 AND server = ?2 AND reference = ?3 AND state = 'signed_in'",
            params![id, server, from, to],
        )?;
        Ok(changed > 0)
    }

    /// Signs the plugin `id`'s server `server` out; answers the reference its tokens were kept
    /// under, whose item is then to be removed, or `None` where there was none.
    pub fn delete_plugin_server_sign_in(&self, id: &str, server: &str) -> Result<Option<String>> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let earlier = delete_sign_in(&tx, id, server)?;
        tx.commit()?;
        Ok(earlier)
    }

    /// The references of every item the plugin `id`'s servers have in the credential store or
    /// secrets file: their secrets' and their sign-ins' tokens'.
    pub fn plugin_credential_references(&self, id: &str) -> Result<Vec<String>> {
        references_of_package(&self.lock(), id)
    }

    /// The plugins that have an item in the system's credential store or secrets file, by name,
    /// each with the references of all its items.
    pub fn plugins_with_stored_secrets(&self) -> Result<Vec<ConnectorStoredSecrets>> {
        let conn = self.lock();
        let mut statement = conn.prepare(
            "SELECT id, name FROM extension_packages
             WHERE kind = 'plugin'
               AND (EXISTS (SELECT 1 FROM plugin_server_secrets WHERE package_id = id)
                    OR EXISTS (SELECT 1 FROM plugin_server_sign_ins
                               WHERE package_id = id AND reference IS NOT NULL))
             ORDER BY LOWER(name), id",
        )?;
        let rows = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(statement);
        rows.into_iter()
            .map(|(id, name)| {
                Ok(ConnectorStoredSecrets {
                    references: references_of_package(&conn, &id)?,
                    id,
                    name,
                })
            })
            .collect()
    }

    /// Records that the items named by `removed` are gone from the credential store or secrets
    /// file: each of the plugin `id`'s servers' secrets among them reads as not set from now on,
    /// and a sign-in whose tokens are among them is signed out. Each server changed moves its
    /// revision on.
    pub fn forget_plugin_secrets(&self, id: &str, removed: &[String]) -> Result<()> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        for server in servers_with_settings(&tx, id)? {
            let gone: Vec<ConnectorSecretReference> = read_references(&tx, id, &server)?
                .into_iter()
                .filter(|entry| removed.contains(&entry.reference))
                .collect();
            let signed_out = read_sign_in_record(&tx, id, &server)?
                .and_then(|record| record.reference)
                .is_some_and(|reference| removed.contains(&reference));
            if gone.is_empty() && !signed_out {
                continue;
            }
            if let Some(mut given) = read_given_of(&tx, id, &server)? {
                let unset = |entries: &mut BTreeMap<String, ConnectorValue>,
                             field: ConnectorSecretField| {
                    for entry in gone.iter().filter(|entry| entry.field == field) {
                        if let Some(value) = entries.get_mut(&entry.name) {
                            *value = ConnectorValue::Secret { set: false };
                        }
                    }
                };
                unset(&mut given.variables, ConnectorSecretField::Variables);
                unset(&mut given.env, ConnectorSecretField::Env);
                unset(&mut given.headers, ConnectorSecretField::Headers);
                if let Some(oauth) = given.oauth.as_mut() {
                    if gone
                        .iter()
                        .any(|entry| entry.field == ConnectorSecretField::OAuth)
                    {
                        oauth.client_secret = Some(ConnectorValue::Secret { set: false });
                    }
                }
                write_given(&tx, id, &server, &given, given.revision + 1)?;
            }
            for entry in &gone {
                tx.execute(
                    "DELETE FROM plugin_server_secrets WHERE package_id = ?1 AND reference = ?2",
                    params![id, entry.reference],
                )?;
            }
            if signed_out {
                delete_sign_in(&tx, id, &server)?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Takes out what a new current version of the plugin `id` leaves no place for, given the
    /// definitions `definitions` of the servers it declares (a server named in `declared` with no
    /// definition is read as unchanged): everything given to a server it no longer declares, the
    /// `env` values of a server now remote, the `headers` and `oauth` (with its sign-in) of one now
    /// local, and the `oauth` of one now over SSE. Answers the references of the secrets and tokens
    /// removed, whose items are then to be removed.
    pub(super) fn prune_plugin_servers(
        conn: &Connection,
        id: &str,
        declared: &[String],
        definitions: &BTreeMap<String, ConnectorServer>,
    ) -> Result<Vec<String>> {
        let mut removed = Vec::new();
        for server in servers_with_settings(conn, id)? {
            if !declared.contains(&server) {
                removed.extend(
                    read_references(conn, id, &server)?
                        .into_iter()
                        .map(|entry| entry.reference),
                );
                removed.extend(delete_sign_in(conn, id, &server)?);
                conn.execute(
                    "DELETE FROM plugin_server_secrets WHERE package_id = ?1 AND server = ?2",
                    params![id, server],
                )?;
                conn.execute(
                    "DELETE FROM plugin_server_settings WHERE package_id = ?1 AND server = ?2",
                    params![id, server],
                )?;
                continue;
            }
            let Some(definition) = definitions.get(&server) else {
                continue;
            };
            let Some(mut given) = read_given_of(conn, id, &server)? else {
                continue;
            };
            let mut fields: Vec<ConnectorSecretField> = Vec::new();
            match definition {
                ConnectorServer::Local { .. } => {
                    if !given.headers.is_empty() {
                        given.headers.clear();
                        fields.push(ConnectorSecretField::Headers);
                    }
                    if given.oauth.take().is_some() {
                        fields.push(ConnectorSecretField::OAuth);
                    }
                }
                ConnectorServer::Remote { transport, .. } => {
                    if !given.env.is_empty() {
                        given.env.clear();
                        fields.push(ConnectorSecretField::Env);
                    }
                    if *transport == ConnectorTransport::Sse && given.oauth.take().is_some() {
                        fields.push(ConnectorSecretField::OAuth);
                    }
                }
            }
            if fields.is_empty() {
                continue;
            }
            for entry in read_references(conn, id, &server)? {
                if fields.contains(&entry.field) {
                    conn.execute(
                        "DELETE FROM plugin_server_secrets WHERE package_id = ?1 AND reference = ?2",
                        params![id, entry.reference],
                    )?;
                    removed.push(entry.reference);
                }
            }
            if given.oauth.is_none() {
                removed.extend(delete_sign_in(conn, id, &server)?);
            }
            write_given(conn, id, &server, &given, given.revision + 1)?;
        }
        Ok(removed)
    }

    /// The versions of plugins stored while no definition of their servers was read, which the
    /// daemon reads at its next start: `(version id, directory)` of each that declares servers.
    pub fn versions_without_server_definitions(&self) -> Result<Vec<(String, String)>> {
        let conn = self.lock();
        let mut statement = conn.prepare(
            "SELECT id, path FROM extension_versions
             WHERE servers <> '[]' AND server_definitions = '{}'",
        )?;
        let rows = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Records the definitions of the servers of the stored version `version`, read from its
    /// files.
    pub fn set_version_server_definitions(
        &self,
        version: &str,
        definitions: &BTreeMap<String, ConnectorServer>,
    ) -> Result<()> {
        self.lock().execute(
            "UPDATE extension_versions SET server_definitions = ?2 WHERE id = ?1",
            params![version, definitions_json(definitions)],
        )?;
        Ok(())
    }
}

pub(super) fn definitions_json(definitions: &BTreeMap<String, ConnectorServer>) -> String {
    serde_json::to_string(definitions).unwrap_or_else(|_| "{}".to_string())
}

/// The refusal of a change to the plugin `id`'s server `server` that was based on revision `base`,
/// when it is at revision `revision`: `plugin_server_changed`.
pub fn plugin_server_changed(id: &str, server: &str, base: i64, revision: i64) -> anyhow::Error {
    CodedError::raised(
        error_code::PLUGIN_SERVER_CHANGED,
        format!(
            "the server {server} of the plugin {id} was changed since revision {base}; it is at \
             revision {revision}"
        ),
        &[("extension", id), ("server", server)],
    )
}

fn values_json(values: &BTreeMap<String, ConnectorValue>) -> String {
    serde_json::to_string(values).unwrap_or_else(|_| "{}".to_string())
}

fn values_of(text: &str) -> BTreeMap<String, ConnectorValue> {
    serde_json::from_str(text).unwrap_or_default()
}

fn write_given(
    conn: &Connection,
    id: &str,
    server: &str,
    given: &PluginServerGiven,
    revision: i64,
) -> Result<()> {
    conn.execute(
        "INSERT INTO plugin_server_settings
             (package_id, server, variables, env, headers, oauth, revision)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT (package_id, server) DO UPDATE SET variables = ?3, env = ?4, headers = ?5,
             oauth = ?6, revision = ?7",
        params![
            id,
            server,
            values_json(&given.variables),
            values_json(&given.env),
            values_json(&given.headers),
            given
                .oauth
                .as_ref()
                .map(|oauth| serde_json::to_string(oauth).expect("OAuth settings serialize")),
            revision,
        ],
    )?;
    Ok(())
}

fn given_of_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<PluginServerGiven> {
    Ok(PluginServerGiven {
        variables: values_of(&row.get::<_, String>(0)?),
        env: values_of(&row.get::<_, String>(1)?),
        headers: values_of(&row.get::<_, String>(2)?),
        oauth: row
            .get::<_, Option<String>>(3)?
            .and_then(|text| serde_json::from_str(&text).ok()),
        revision: row.get(4)?,
    })
}

pub(super) fn read_given_of(
    conn: &Connection,
    id: &str,
    server: &str,
) -> Result<Option<PluginServerGiven>> {
    Ok(conn
        .query_row(
            "SELECT variables, env, headers, oauth, revision FROM plugin_server_settings
             WHERE package_id = ?1 AND server = ?2",
            params![id, server],
            given_of_row,
        )
        .optional()?)
}

pub(super) fn read_given(
    conn: &Connection,
    id: &str,
) -> Result<BTreeMap<String, PluginServerGiven>> {
    let mut statement = conn.prepare(
        "SELECT variables, env, headers, oauth, revision, server FROM plugin_server_settings
         WHERE package_id = ?1",
    )?;
    let rows = statement
        .query_map(params![id], |row| {
            Ok((row.get::<_, String>(5)?, given_of_row(row)?))
        })?
        .collect::<rusqlite::Result<BTreeMap<_, _>>>()?;
    Ok(rows)
}

fn servers_with_settings(conn: &Connection, id: &str) -> Result<Vec<String>> {
    let mut statement = conn.prepare(
        "SELECT server FROM plugin_server_settings WHERE package_id = ?1 ORDER BY server",
    )?;
    let rows = statement
        .query_map(params![id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn insert_references(
    conn: &Connection,
    id: &str,
    server: &str,
    references: &[ConnectorSecretReference],
) -> Result<()> {
    for entry in references {
        conn.execute(
            "INSERT INTO plugin_server_secrets (package_id, server, field, name, reference)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                id,
                server,
                entry.field.as_str(),
                entry.name,
                entry.reference
            ],
        )?;
    }
    Ok(())
}

fn read_references(
    conn: &Connection,
    id: &str,
    server: &str,
) -> Result<Vec<ConnectorSecretReference>> {
    let mut statement = conn.prepare(
        "SELECT field, name, reference FROM plugin_server_secrets
         WHERE package_id = ?1 AND server = ?2 ORDER BY field, name",
    )?;
    let rows = statement
        .query_map(params![id, server], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .filter_map(|(field, name, reference)| {
            Some(ConnectorSecretReference {
                field: ConnectorSecretField::of(&field)?,
                name,
                reference,
            })
        })
        .collect())
}

pub(super) fn references_of_package(conn: &Connection, id: &str) -> Result<Vec<String>> {
    let mut statement = conn.prepare(
        "SELECT reference FROM plugin_server_secrets WHERE package_id = ?1
         UNION ALL
         SELECT reference FROM plugin_server_sign_ins
         WHERE package_id = ?1 AND reference IS NOT NULL",
    )?;
    let rows = statement
        .query_map(params![id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// The stored name of what moved a sign-in's address.
fn through_name(through: AddressChangedThrough) -> &'static str {
    match through {
        AddressChangedThrough::Variable => "variable",
        AddressChangedThrough::Update => "update",
        AddressChangedThrough::Environment => "environment",
    }
}

/// What a stored name stands for; `None` for one a later build wrote.
fn through_of(name: &str) -> Option<AddressChangedThrough> {
    Some(match name {
        "variable" => AddressChangedThrough::Variable,
        "update" => AddressChangedThrough::Update,
        "environment" => AddressChangedThrough::Environment,
        _ => return None,
    })
}

fn sign_in_state_of(state: &str) -> ConnectorSignInState {
    match state {
        "signed_in" => ConnectorSignInState::SignedIn,
        _ => ConnectorSignInState::Expired,
    }
}

fn read_sign_in_record(
    conn: &Connection,
    id: &str,
    server: &str,
) -> Result<Option<PluginServerSignInRecord>> {
    Ok(conn
        .query_row(
            "SELECT reference, state, signed_in_at, error, address_changed_through, address_digest
             FROM plugin_server_sign_ins WHERE package_id = ?1 AND server = ?2",
            params![id, server],
            |row| {
                Ok(PluginServerSignInRecord {
                    reference: row.get(0)?,
                    state: sign_in_state_of(&row.get::<_, String>(1)?),
                    signed_in_at: row.get(2)?,
                    error: row.get(3)?,
                    address_changed_through: row
                        .get::<_, Option<String>>(4)?
                        .as_deref()
                        .and_then(through_of),
                    address_digest: row.get(5)?,
                })
            },
        )
        .optional()?)
}

/// Deletes the server's sign-in row; answers the reference its tokens were kept under.
fn delete_sign_in(conn: &Connection, id: &str, server: &str) -> Result<Option<String>> {
    let earlier = read_sign_in_record(conn, id, server)?.and_then(|record| record.reference);
    conn.execute(
        "DELETE FROM plugin_server_sign_ins WHERE package_id = ?1 AND server = ?2",
        params![id, server],
    )?;
    Ok(earlier)
}

/// The plugin `id`'s servers as the library lists them: one for each of `declared`, in that
/// order, with its definition from `definitions` and what it was given. What depends on the
/// environment (`named_variables`, `missing_variables`) and on the daemon's memory (a waiting
/// sign-in) is left for the coordinator to fill in.
pub(super) fn read_plugin_servers(
    conn: &Connection,
    id: &str,
    declared: &[String],
    definitions: &BTreeMap<String, ConnectorServer>,
) -> Result<Vec<PluginServer>> {
    let given = read_given(conn, id)?;
    declared
        .iter()
        .map(|name| {
            let given = given.get(name).cloned().unwrap_or_default();
            let sign_in = match &given.oauth {
                Some(_) => Some(match read_sign_in_record(conn, id, name)? {
                    Some(record) => ConnectorSignIn {
                        state: record.state,
                        signed_in_at: Some(record.signed_in_at),
                        error: record.error,
                        expiry: record
                            .address_changed_through
                            .map(|_| SignInExpiry::AddressChanged),
                        address_changed_through: record.address_changed_through,
                        waiting_run: None,
                    },
                    None => ConnectorSignIn {
                        state: ConnectorSignInState::SignedOut,
                        signed_in_at: None,
                        error: None,
                        expiry: None,
                        address_changed_through: None,
                        waiting_run: None,
                    },
                }),
                None => None,
            };
            Ok(PluginServer {
                name: name.clone(),
                definition: definitions.get(name).cloned(),
                named_variables: Vec::new(),
                variables: given.variables,
                env: given.env,
                headers: given.headers,
                oauth: given.oauth,
                sign_in,
                revision: given.revision,
                missing_variables: Vec::new(),
                overridden_by: Vec::new(),
                connection: None,
            })
        })
        .collect()
}

pub(super) fn read_server_definitions(text: &str) -> BTreeMap<String, ConnectorServer> {
    serde_json::from_str(text).unwrap_or_default()
}

#[cfg(test)]
mod tests;
