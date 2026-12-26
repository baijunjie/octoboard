//! The extension library's records: a package with its stored versions (see `crate::extensions`
//! for the files themselves) or a connector with its server, the plugin marketplaces packages are
//! installed from, and which stored versions each session's launch was given.

use rusqlite::{params, Connection, OptionalExtension};

use std::collections::{BTreeMap, BTreeSet};

use super::plugin_servers::{
    definitions_json, read_plugin_servers, read_server_definitions, references_of_package,
};
use super::Result;
use super::Store;
use crate::protocol::{
    error_code, AgentId, CodedError, ConnectorSecretField, ConnectorServer, ConnectorSignIn,
    ConnectorSignInState, ConnectorValue, ExtensionKind, ExtensionMarketplace, ExtensionOrigin,
    ExtensionPackage, ExtensionSkill, ExtensionVersion,
};

impl Store {
    /// Records `package` with its versions, in one transaction. Refused with
    /// `extension_name_taken` when a package of the same origin, and for a marketplace's package
    /// of the same marketplace, has the same name, compared without regard to case.
    #[cfg(test)]
    pub fn insert_extension(&self, package: &ExtensionPackage) -> Result<()> {
        self.insert_package(package, &[], &BTreeMap::new())
    }

    /// Records `package` as a library package, for a plugin whose current version declares MCP servers with
    /// the definitions `definitions`, by name.
    pub fn insert_extension_with_servers(
        &self,
        package: &ExtensionPackage,
        definitions: &BTreeMap<String, ConnectorServer>,
    ) -> Result<()> {
        self.insert_package(package, &[], definitions)
    }

    /// Records `package` as a library package, for a connector whose secrets that are set are kept under
    /// `references`, recorded in the same transaction.
    pub fn insert_connector(
        &self,
        package: &ExtensionPackage,
        references: &[ConnectorSecretReference],
    ) -> Result<()> {
        self.insert_package(package, references, &BTreeMap::new())
    }

    fn insert_package(
        &self,
        package: &ExtensionPackage,
        references: &[ConnectorSecretReference],
        definitions: &BTreeMap<String, ConnectorServer>,
    ) -> Result<()> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        if extension_named(
            &tx,
            package.origin,
            package.marketplace_name.as_deref(),
            &package.name,
        )?
        .is_some()
        {
            return Err(name_taken(&package.name, package.kind).into());
        }
        tx.execute(
            "INSERT INTO extension_packages
                 (id, kind, origin, name, description, auto_update, enabled, disabled_skills,
                  current_version, created_at, marketplace_id, marketplace_name, connector,
                  disabled_servers)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            params![
                package.id,
                package.kind.as_str(),
                origin_name(package.origin),
                package.name,
                package.description,
                package.auto_update,
                package.enabled,
                names_json(&package.disabled_skills),
                package.current_version,
                package.created_at,
                package.marketplace,
                package.marketplace_name,
                package.connector.as_ref().map(connector_json),
                names_json(&package.disabled_servers),
            ],
        )?;
        for version in &package.versions {
            let none = BTreeMap::new();
            let current = version.id == package.current_version;
            let (skills, servers) = if current {
                (package.skills.as_slice(), package.servers.as_slice())
            } else {
                (&[][..], &[][..])
            };
            tx.execute(
                "INSERT INTO extension_versions
                     (id, package_id, version, path, installed_at, skills, servers,
                      server_definitions)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    version.id,
                    package.id,
                    version.version,
                    version.path,
                    version.installed_at,
                    skills_json(skills),
                    names_json(servers),
                    definitions_json(if current { definitions } else { &none }),
                ],
            )?;
        }
        insert_references(&tx, &package.id, references)?;
        tx.commit()?;
        Ok(())
    }

    /// Changes the connector `id`'s name, description and server, and replaces the references its
    /// set secrets are kept under with `references`, in one transaction. Answers the references it
    /// held that `references` no longer holds, whose items are then to be removed, or `None` where
    /// there is no connector of that id. Refused with `extension_name_taken` when another connector
    /// has the name `name`, compared without regard to case, and, with `base_revision`, with
    /// `connector_changed` unless the connector is at that revision. A change moves the revision on.
    pub fn update_connector(
        &self,
        id: &str,
        name: &str,
        description: Option<&str>,
        server: &ConnectorServer,
        references: &[ConnectorSecretReference],
        base_revision: Option<i64>,
    ) -> Result<Option<Vec<String>>> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let revision = tx
            .query_row(
                "SELECT connector_revision FROM extension_packages
                 WHERE id = ?1 AND kind = 'connector'",
                params![id],
                |row| row.get::<_, i64>(0),
            )
            .optional()?;
        let Some(revision) = revision else {
            return Ok(None);
        };
        if base_revision.is_some_and(|base| base != revision) {
            return Err(connector_changed(id, base_revision.unwrap_or_default(), revision).into());
        }
        if let Some(other) = extension_named(&tx, ExtensionOrigin::Created, None, name)? {
            if other != id {
                return Err(name_taken(name, ExtensionKind::Connector).into());
            }
        }
        let updated = tx.execute(
            "UPDATE extension_packages SET name = ?2, description = ?3, connector = ?4,
                 connector_revision = connector_revision + 1
             WHERE id = ?1 AND kind = 'connector'",
            params![id, name, description, connector_json(server)],
        )?;
        if updated == 0 {
            return Ok(None);
        }
        let earlier = read_references(&tx, id)?;
        tx.execute(
            "DELETE FROM connector_secrets WHERE package_id = ?1",
            params![id],
        )?;
        insert_references(&tx, id, references)?;
        tx.commit()?;
        Ok(Some(
            earlier
                .into_iter()
                .map(|earlier| earlier.reference)
                .filter(|reference| !references.iter().any(|kept| &kept.reference == reference))
                .collect(),
        ))
    }

    /// The references the connector `id`'s set secrets are kept under, by field and name; none
    /// for a package that is no connector or is not there.
    pub fn connector_secret_references(&self, id: &str) -> Result<Vec<ConnectorSecretReference>> {
        read_references(&self.lock(), id)
    }

    /// The reference the tokens of the connector `id`'s OAuth sign-in are kept under, and whether
    /// it is signed in or expired; `None` while it is signed out.
    pub fn connector_sign_in(&self, id: &str) -> Result<Option<(String, ConnectorSignInState)>> {
        let row = self
            .lock()
            .query_row(
                "SELECT reference, state FROM connector_sign_ins WHERE package_id = ?1",
                params![id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()?;
        Ok(row.map(|(reference, state)| (reference, sign_in_state_of(&state))))
    }

    /// Records the connector `id` as signed in at `signed_in_at`, its tokens kept under
    /// `reference`, in place of a sign-in it had. Answers the reference the sign-in it replaced
    /// kept its tokens under, whose item is then to be removed where it differs, or `None` where
    /// there is no connector of that id (nothing is recorded then).
    pub fn set_connector_sign_in(
        &self,
        id: &str,
        reference: &str,
        signed_in_at: i64,
    ) -> Result<Option<Option<String>>> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let there = tx
            .query_row(
                "SELECT 1 FROM extension_packages WHERE id = ?1 AND kind = 'connector'",
                params![id],
                |_| Ok(()),
            )
            .optional()?
            .is_some();
        if !there {
            return Ok(None);
        }
        let earlier = tx
            .query_row(
                "SELECT reference FROM connector_sign_ins WHERE package_id = ?1",
                params![id],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        tx.execute(
            "INSERT INTO connector_sign_ins (package_id, reference, state, signed_in_at, error)
             VALUES (?1, ?2, 'signed_in', ?3, NULL)
             ON CONFLICT (package_id) DO UPDATE SET reference = ?2, state = 'signed_in',
                 signed_in_at = ?3, error = NULL",
            params![id, reference, signed_in_at],
        )?;
        tx.commit()?;
        Ok(Some(earlier))
    }

    /// Marks the connector `id`'s sign-in whose tokens are kept under `reference` as expired, for
    /// `error`; whether it was (a sign-in since, or a sign-out, is left alone).
    pub fn expire_connector_sign_in(&self, id: &str, reference: &str, error: &str) -> Result<bool> {
        let changed = self.lock().execute(
            "UPDATE connector_sign_ins SET state = 'expired', error = ?3
             WHERE package_id = ?1 AND reference = ?2 AND state = 'signed_in'",
            params![id, reference, error],
        )?;
        Ok(changed > 0)
    }

    /// Moves the connector `id`'s signed-in sign-in from the reference `from` to `to`, where its
    /// tokens are kept under `from` now; whether it did (a sign-out, or a sign-in since, leaves
    /// the record alone, and the item `to` names is then to be removed).
    pub fn replace_connector_sign_in_reference(
        &self,
        id: &str,
        from: &str,
        to: &str,
    ) -> Result<bool> {
        let changed = self.lock().execute(
            "UPDATE connector_sign_ins SET reference = ?3
             WHERE package_id = ?1 AND reference = ?2 AND state = 'signed_in'",
            params![id, from, to],
        )?;
        Ok(changed > 0)
    }

    /// The connectors that have an item in the system's credential store or secrets file, by name:
    /// each with the references of all its items, its set secrets' and its OAuth sign-in's.
    pub fn connectors_with_stored_secrets(&self) -> Result<Vec<ConnectorStoredSecrets>> {
        let conn = self.lock();
        let mut statement = conn.prepare(
            "SELECT id, name FROM extension_packages
             WHERE kind = 'connector'
               AND (EXISTS (SELECT 1 FROM connector_secrets WHERE package_id = id)
                    OR EXISTS (SELECT 1 FROM connector_sign_ins WHERE package_id = id))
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
                let mut references: Vec<String> = read_references(&conn, &id)?
                    .into_iter()
                    .map(|entry| entry.reference)
                    .collect();
                let sign_in = conn
                    .query_row(
                        "SELECT reference FROM connector_sign_ins WHERE package_id = ?1",
                        params![id],
                        |row| row.get::<_, String>(0),
                    )
                    .optional()?;
                references.extend(sign_in);
                Ok(ConnectorStoredSecrets {
                    id,
                    name,
                    references,
                })
            })
            .collect()
    }

    /// Records that the items named by `removed` are gone from the credential store or secrets
    /// file: each of the connector `id`'s secrets among them reads as not set from now on (the
    /// value of its entry becomes a secret that is not set), and its OAuth sign-in, where its
    /// tokens are among them, is signed out. The connector's revision moves on. Nothing is recorded
    /// for a connector that is not there.
    pub fn forget_connector_secrets(&self, id: &str, removed: &[String]) -> Result<()> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let Some(package) = read_extension(&tx, id)? else {
            return Ok(());
        };
        let gone: Vec<ConnectorSecretReference> = read_references(&tx, id)?
            .into_iter()
            .filter(|entry| removed.contains(&entry.reference))
            .collect();
        if let Some(server) = package.connector {
            let server = server.map_values(|field, name, value| {
                let dropped = gone
                    .iter()
                    .any(|entry| entry.field == field && entry.name == name);
                if dropped {
                    ConnectorValue::Secret { set: false }
                } else {
                    value
                }
            });
            tx.execute(
                "UPDATE extension_packages SET connector = ?2,
                     connector_revision = connector_revision + 1
                 WHERE id = ?1",
                params![id, connector_json(&server)],
            )?;
        }
        for entry in &gone {
            tx.execute(
                "DELETE FROM connector_secrets WHERE package_id = ?1 AND reference = ?2",
                params![id, entry.reference],
            )?;
        }
        for reference in removed {
            tx.execute(
                "DELETE FROM connector_sign_ins WHERE package_id = ?1 AND reference = ?2",
                params![id, reference],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Signs the connector `id` out; answers the reference its tokens were kept under, whose item
    /// is then to be removed, or `None` where it was not signed in.
    pub fn delete_connector_sign_in(&self, id: &str) -> Result<Option<String>> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let earlier = tx
            .query_row(
                "SELECT reference FROM connector_sign_ins WHERE package_id = ?1",
                params![id],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        tx.execute(
            "DELETE FROM connector_sign_ins WHERE package_id = ?1",
            params![id],
        )?;
        tx.commit()?;
        Ok(earlier)
    }

    /// The id of the package of `origin` named `name`, and for a marketplace's package of the
    /// marketplace named `marketplace_name`, compared without regard to case, if there is one.
    pub fn extension_named(
        &self,
        origin: ExtensionOrigin,
        marketplace_name: Option<&str>,
        name: &str,
    ) -> Result<Option<String>> {
        extension_named(&self.lock(), origin, marketplace_name, name)
    }

    /// Every package with its versions, by origin (built-in, marketplace, imported, then the
    /// connectors created in Octoboard), then by name.
    pub fn list_extensions(&self) -> Result<Vec<ExtensionPackage>> {
        let conn = self.lock();
        let mut statement = conn.prepare(
            "SELECT id FROM extension_packages
             ORDER BY CASE origin WHEN 'built_in' THEN 0 WHEN 'marketplace' THEN 1
                                  WHEN 'import' THEN 2 ELSE 3 END,
                      LOWER(name), id",
        )?;
        let ids = statement
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut packages = Vec::with_capacity(ids.len());
        for id in ids {
            if let Some(package) = read_extension(&conn, &id)? {
                packages.push(package);
            }
        }
        Ok(packages)
    }

    /// The package `id`, if there is one.
    pub fn get_extension(&self, id: &str) -> Result<Option<ExtensionPackage>> {
        read_extension(&self.lock(), id)
    }

    /// The package `id`; refused with `unknown_extension` when there is none.
    pub fn require_extension(&self, id: &str) -> Result<ExtensionPackage> {
        self.get_extension(id)?
            .ok_or_else(|| unknown_extension(id).into())
    }

    /// Deletes the package `id` and the records of its versions; whether there was one.
    pub fn delete_extension(&self, id: &str) -> Result<bool> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let deleted = delete_package(&tx, id)?;
        tx.commit()?;
        Ok(deleted)
    }

    /// Records `version`, which holds `skills` and, for a plugin, declares the MCP servers named
    /// `servers` with the definitions `definitions`, as a stored version of the package `id` and
    /// makes it the current one, in one transaction. The package's turned-off skills and servers
    /// are kept, and so is what its servers were given, but what the new version leaves no place
    /// for is removed (`Store::prune_plugin_servers`). Answers the references of the credential
    /// store's items that removed, to be removed, or `None` where the package was not there to
    /// take it.
    pub fn add_extension_version(
        &self,
        id: &str,
        version: &ExtensionVersion,
        skills: &[ExtensionSkill],
        servers: &[String],
        definitions: &BTreeMap<String, ConnectorServer>,
    ) -> Result<Option<Vec<String>>> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let updated = tx.execute(
            "UPDATE extension_packages SET current_version = ?2 WHERE id = ?1",
            params![id, version.id],
        )?;
        if updated == 0 {
            return Ok(None);
        }
        tx.execute(
            "INSERT INTO extension_versions
                 (id, package_id, version, path, installed_at, skills, servers, server_definitions)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                version.id,
                id,
                version.version,
                version.path,
                version.installed_at,
                skills_json(skills),
                names_json(servers),
                definitions_json(definitions),
            ],
        )?;
        let removed = Store::prune_plugin_servers(&tx, id, servers, definitions)?;
        tx.commit()?;
        Ok(Some(removed))
    }

    /// Removes the record of the stored version `version` of the package `id`, and the launches'
    /// uses of it, unless it is the package's current version; whether it was removed.
    pub fn delete_extension_version(&self, id: &str, version: &str) -> Result<bool> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let deleted = tx.execute(
            "DELETE FROM extension_versions
             WHERE id = ?2 AND package_id = ?1
               AND id <> (SELECT current_version FROM extension_packages WHERE id = ?1)",
            params![id, version],
        )?;
        if deleted > 0 {
            tx.execute(
                "DELETE FROM extension_version_uses WHERE version_id = ?1",
                params![version],
            )?;
        }
        tx.commit()?;
        Ok(deleted > 0)
    }

    /// Makes the stored version `version` the current one of the package `id`, pruning what its
    /// servers were given as [`Store::add_extension_version`] does. Answers the references of the
    /// items of the credential store or secrets file that removed, or `None` where the package
    /// does not hold it.
    pub fn set_extension_current_version(
        &self,
        id: &str,
        version: &str,
    ) -> Result<Option<Vec<String>>> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let row = tx
            .query_row(
                "SELECT servers, server_definitions FROM extension_versions
                 WHERE id = ?2 AND package_id = ?1",
                params![id, version],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()?;
        let Some((servers, definitions)) = row else {
            return Ok(None);
        };
        tx.execute(
            "UPDATE extension_packages SET current_version = ?2 WHERE id = ?1",
            params![id, version],
        )?;
        let servers: Vec<String> = serde_json::from_str(&servers).unwrap_or_default();
        let removed =
            Store::prune_plugin_servers(&tx, id, &servers, &read_server_definitions(&definitions))?;
        tx.commit()?;
        Ok(Some(removed))
    }

    /// Sets whether the package `id` is brought up to date by itself; whether there was one.
    pub fn set_extension_auto_update(&self, id: &str, auto_update: bool) -> Result<bool> {
        Ok(self.lock().execute(
            "UPDATE extension_packages SET auto_update = ?2 WHERE id = ?1",
            params![id, auto_update],
        )? > 0)
    }

    /// Turns the package `id` on or off; whether there was one.
    pub fn set_extension_enabled(&self, id: &str, enabled: bool) -> Result<bool> {
        Ok(self.lock().execute(
            "UPDATE extension_packages SET enabled = ?2 WHERE id = ?1",
            params![id, enabled],
        )? > 0)
    }

    /// Turns the skill or MCP server (`part`) named `name` of the plugin `id` on or off; whether
    /// there was a package. A name is kept in the package's list of turned-off skills or servers
    /// whether or not the current version holds one of it, so that it still applies to a later
    /// version that does.
    pub fn set_plugin_part_enabled(
        &self,
        id: &str,
        part: PluginPart,
        name: &str,
        enabled: bool,
    ) -> Result<bool> {
        let column = part.column();
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let listed: Option<String> = tx
            .query_row(
                &format!("SELECT {column} FROM extension_packages WHERE id = ?1"),
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(listed) = listed else {
            return Ok(false);
        };
        let mut names: Vec<String> = serde_json::from_str(&listed).unwrap_or_default();
        names.retain(|listed| listed != name);
        if !enabled {
            names.push(name.to_string());
            names.sort();
        }
        tx.execute(
            &format!("UPDATE extension_packages SET {column} = ?2 WHERE id = ?1"),
            params![id, names_json(&names)],
        )?;
        tx.commit()?;
        Ok(true)
    }

    /// Records that the launch of the session `session` was given the stored versions
    /// `versions`, as [`Store::resolve_and_record_extensions`] does for a launch.
    #[cfg(test)]
    pub fn record_extension_uses(&self, session: &str, versions: &[String]) -> Result<()> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let versions: Vec<&str> = versions.iter().map(String::as_str).collect();
        record_uses(&tx, session, &versions)?;
        tx.commit()?;
        Ok(())
    }

    /// The sessions whose launch was given the stored version `version`.
    pub fn extension_version_users(&self, version: &str) -> Result<Vec<String>> {
        let conn = self.lock();
        let mut statement = conn.prepare(
            "SELECT session_id FROM extension_version_uses WHERE version_id = ?1
             ORDER BY session_id",
        )?;
        let sessions = statement
            .query_map(params![version], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(sessions)
    }

    /// Records the marketplace `marketplace`. Refused with `extension_marketplace_name_taken`
    /// when one of the same name is recorded, compared without regard to case.
    pub fn insert_extension_marketplace(&self, marketplace: &ExtensionMarketplace) -> Result<()> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        if marketplace_named(&tx, &marketplace.name)?.is_some() {
            return Err(marketplace_name_taken(&marketplace.name).into());
        }
        tx.execute(
            "INSERT INTO extension_marketplaces
                 (id, name, format, source, revision, refreshed_at, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                marketplace.id,
                marketplace.name,
                marketplace.format.wire_name(),
                marketplace.source,
                marketplace.revision,
                marketplace.refreshed_at,
                marketplace.created_at,
            ],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Notes that the marketplace `id`'s catalogue was read again at `refreshed_at`, at the git
    /// commit `revision`; whether there was one.
    pub fn set_extension_marketplace_refreshed(
        &self,
        id: &str,
        revision: Option<&str>,
        refreshed_at: i64,
    ) -> Result<bool> {
        Ok(self.lock().execute(
            "UPDATE extension_marketplaces SET revision = ?2, refreshed_at = ?3 WHERE id = ?1",
            params![id, revision, refreshed_at],
        )? > 0)
    }

    /// Every marketplace, by name.
    pub fn list_extension_marketplaces(&self) -> Result<Vec<ExtensionMarketplace>> {
        let conn = self.lock();
        let mut statement =
            conn.prepare(&format!("{MARKETPLACE_COLUMNS} ORDER BY LOWER(name), id"))?;
        let rows = statement
            .query_map([], marketplace_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows.into_iter().flatten().collect())
    }

    /// The marketplace `id`; refused with `unknown_extension_marketplace` when there is none.
    pub fn require_extension_marketplace(&self, id: &str) -> Result<ExtensionMarketplace> {
        read_marketplace(&self.lock(), id)
    }

    /// Refuses, with `extension_marketplace_plugins_changed`, unless the packages installed from
    /// the marketplace `id` are exactly `packages`; with `unknown_extension_marketplace` when
    /// there is no such marketplace.
    pub fn require_marketplace_packages(
        &self,
        id: &str,
        packages: &BTreeSet<String>,
    ) -> Result<()> {
        require_marketplace_packages(&self.lock(), id, packages)
    }

    /// Removes the marketplace `id`, leaving the packages installed from it in place with no
    /// marketplace to update them from; whether there was one.
    pub fn delete_extension_marketplace(&self, id: &str) -> Result<bool> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        tx.execute(
            "UPDATE extension_packages SET marketplace_id = NULL, auto_update = 0
             WHERE marketplace_id = ?1",
            params![id],
        )?;
        let deleted = tx.execute(
            "DELETE FROM extension_marketplaces WHERE id = ?1",
            params![id],
        )?;
        tx.commit()?;
        Ok(deleted > 0)
    }

    /// Removes the marketplace `id` and the packages installed from it, in one transaction,
    /// refused as [`Store::require_marketplace_packages`] refuses unless those are exactly
    /// `packages`. Answers the references of the credential store's items the packages kept, to be
    /// removed: read with the records, so that one a token refresh swaps in meanwhile is among
    /// them.
    pub fn delete_extension_marketplace_with_packages(
        &self,
        id: &str,
        packages: &BTreeSet<String>,
    ) -> Result<Vec<String>> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        require_marketplace_packages(&tx, id, packages)?;
        let mut references = Vec::new();
        for package in packages {
            references.extend(references_of_package(&tx, package)?);
            delete_package(&tx, package)?;
        }
        tx.execute(
            "DELETE FROM extension_marketplaces WHERE id = ?1",
            params![id],
        )?;
        tx.commit()?;
        Ok(references)
    }
}

/// Deletes on `conn` (in its caller's transaction) the package `id` and the records of its
/// versions; its rules and what its MCP servers were given go with its row. Whether there was one.
fn delete_package(conn: &Connection, id: &str) -> Result<bool> {
    conn.execute(
        "DELETE FROM extension_version_uses WHERE version_id IN
             (SELECT id FROM extension_versions WHERE package_id = ?1)",
        params![id],
    )?;
    conn.execute(
        "DELETE FROM extension_versions WHERE package_id = ?1",
        params![id],
    )?;
    Ok(conn.execute("DELETE FROM extension_packages WHERE id = ?1", params![id])? > 0)
}

/// Records on `conn` (in its caller's transaction) that the launch of the session `session` was
/// given the stored versions `versions` (ids of `extension_versions` rows), in place of what an
/// earlier launch of it was given. A version some unarchived session was given is not removed when
/// it stops being current (see `coordinator::extensions::remove_unused_versions`), and the rows go
/// with the session's record.
pub(super) fn record_uses(conn: &Connection, session: &str, versions: &[&str]) -> Result<()> {
    conn.execute(
        "DELETE FROM extension_version_uses WHERE session_id = ?1",
        params![session],
    )?;
    for version in versions {
        conn.execute(
            "INSERT OR IGNORE INTO extension_version_uses (session_id, version_id)
             VALUES (?1, ?2)",
            params![session, version],
        )?;
    }
    Ok(())
}

const MARKETPLACE_COLUMNS: &str =
    "SELECT id, name, format, source, revision, refreshed_at, created_at FROM extension_marketplaces";

/// A marketplace row read with [`MARKETPLACE_COLUMNS`]; none for a format of a provider this
/// build does not register, which is kept and left out.
fn marketplace_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Option<ExtensionMarketplace>> {
    let format: String = row.get(2)?;
    let Some(format) = AgentId::from_wire_name(&format) else {
        return Ok(None);
    };
    Ok(Some(ExtensionMarketplace {
        id: row.get(0)?,
        name: row.get(1)?,
        format,
        source: row.get(3)?,
        revision: row.get(4)?,
        refreshed_at: row.get(5)?,
        created_at: row.get(6)?,
    }))
}

fn read_marketplace(conn: &Connection, id: &str) -> Result<ExtensionMarketplace> {
    let found = conn
        .query_row(
            &format!("{MARKETPLACE_COLUMNS} WHERE id = ?1"),
            params![id],
            marketplace_row,
        )
        .optional()?
        .flatten();
    found.ok_or_else(|| unknown_marketplace(id).into())
}

/// [`Store::require_marketplace_packages`] on `conn`. It compares the rows themselves, so a
/// package of a form a later build wrote, which no listing shows, refuses too.
fn require_marketplace_packages(
    conn: &Connection,
    id: &str,
    packages: &BTreeSet<String>,
) -> Result<()> {
    let marketplace = read_marketplace(conn, id)?;
    let mut statement =
        conn.prepare("SELECT id FROM extension_packages WHERE marketplace_id = ?1")?;
    let installed = statement
        .query_map(params![id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<BTreeSet<_>>>()?;
    if &installed == packages {
        return Ok(());
    }
    Err(CodedError::raised(
        error_code::EXTENSION_MARKETPLACE_PLUGINS_CHANGED,
        format!(
            "the packages installed from the plugin marketplace {} are not the ones confirmed",
            marketplace.name
        ),
        &[("marketplace", id), ("name", &marketplace.name)],
    )
    .into())
}

fn marketplace_named(conn: &Connection, name: &str) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT id FROM extension_marketplaces WHERE LOWER(name) = LOWER(?1)",
            params![name],
            |row| row.get(0),
        )
        .optional()?)
}

/// `unknown_extension_marketplace` for the marketplace `id`.
pub fn unknown_marketplace(id: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::UNKNOWN_EXTENSION_MARKETPLACE,
        format!("no plugin marketplace {id} is recorded"),
        &[("marketplace", id)],
    )
}

fn marketplace_name_taken(name: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::EXTENSION_MARKETPLACE_NAME_TAKEN,
        format!("a plugin marketplace named {name} is recorded already"),
        &[("name", name)],
    )
}

/// `unknown_extension` for the package `id`.
pub fn unknown_extension(id: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::UNKNOWN_EXTENSION,
        format!("the extension library has no package {id}"),
        &[("extension", id)],
    )
}

fn name_taken(name: &str, kind: ExtensionKind) -> anyhow::Error {
    CodedError::raised(
        error_code::EXTENSION_NAME_TAKEN,
        format!("the extension library already holds a package named {name}"),
        &[("name", name), ("kind", kind.as_str())],
    )
}

fn extension_named(
    conn: &Connection,
    origin: ExtensionOrigin,
    marketplace_name: Option<&str>,
    name: &str,
) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT id FROM extension_packages
             WHERE origin = ?1 AND LOWER(COALESCE(marketplace_name, '')) = LOWER(?2)
               AND LOWER(name) = LOWER(?3)",
            params![origin_name(origin), marketplace_name.unwrap_or(""), name],
            |row| row.get(0),
        )
        .optional()?)
}

fn names_json(names: &[String]) -> String {
    serde_json::to_string(names).unwrap_or_else(|_| "[]".to_string())
}

/// What of a plugin is turned on or off on its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PluginPart {
    /// One of its skills (`ExtensionPackage::disabled_skills`).
    Skill,
    /// One of its MCP servers (`ExtensionPackage::disabled_servers`).
    Server,
}

impl PluginPart {
    /// The column of `extension_packages` listing the turned-off ones.
    fn column(self) -> &'static str {
        match self {
            Self::Skill => "disabled_skills",
            Self::Server => "disabled_servers",
        }
    }
}

/// The refusal of a change to the connector `id` that was based on revision `base`, when it is at
/// revision `revision`: `connector_changed`.
pub fn connector_changed(id: &str, base: i64, revision: i64) -> anyhow::Error {
    CodedError::raised(
        error_code::CONNECTOR_CHANGED,
        format!(
            "the connector {id} was changed since revision {base}; it is at revision {revision}"
        ),
        &[("extension", id)],
    )
}

/// A connector's items in the system's credential store or secrets file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectorStoredSecrets {
    pub id: String,
    pub name: String,
    /// The references of every item: those of its set secrets, and of its OAuth sign-in's tokens.
    pub references: Vec<String>,
}

/// Where the value of a connector's secret that is set is kept: the entry `name` of `field`, and
/// the reference its item in the system's credential store or secrets file is named by.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectorSecretReference {
    pub field: ConnectorSecretField,
    pub name: String,
    pub reference: String,
}

fn insert_references(
    conn: &Connection,
    id: &str,
    references: &[ConnectorSecretReference],
) -> Result<()> {
    for entry in references {
        conn.execute(
            "INSERT INTO connector_secrets (package_id, field, name, reference)
             VALUES (?1, ?2, ?3, ?4)",
            params![id, entry.field.as_str(), entry.name, entry.reference],
        )?;
    }
    Ok(())
}

fn read_references(conn: &Connection, id: &str) -> Result<Vec<ConnectorSecretReference>> {
    let mut statement = conn.prepare(
        "SELECT field, name, reference FROM connector_secrets WHERE package_id = ?1
         ORDER BY field, name",
    )?;
    let rows = statement
        .query_map(params![id], |row| {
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

fn connector_json(server: &ConnectorServer) -> String {
    serde_json::to_string(server).expect("a connector's server serializes")
}

fn skills_json(skills: &[ExtensionSkill]) -> String {
    serde_json::to_string(skills).unwrap_or_else(|_| "[]".to_string())
}

fn read_extension(conn: &Connection, id: &str) -> Result<Option<ExtensionPackage>> {
    let row = conn
        .query_row(
            "SELECT kind, origin, name, description, auto_update, enabled, current_version,
                    created_at, marketplace_id, marketplace_name, disabled_skills, connector,
                    disabled_servers, connector_revision
             FROM extension_packages WHERE id = ?1",
            params![id],
            |row| {
                Ok((
                    (
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<String>>(3)?,
                    ),
                    (
                        row.get::<_, bool>(4)?,
                        row.get::<_, bool>(5)?,
                        row.get::<_, String>(6)?,
                        row.get::<_, i64>(7)?,
                    ),
                    (
                        row.get::<_, Option<String>>(8)?,
                        row.get::<_, Option<String>>(9)?,
                        row.get::<_, String>(10)?,
                        row.get::<_, Option<String>>(11)?,
                    ),
                    (row.get::<_, String>(12)?, row.get::<_, i64>(13)?),
                ))
            },
        )
        .optional()?;
    let Some((
        (kind, origin, name, description),
        (auto_update, enabled, current_version, created_at),
        (marketplace, marketplace_name, disabled_skills, connector),
        (disabled_servers, connector_revision),
    )) = row
    else {
        return Ok(None);
    };
    let (Some(kind), Some(origin)) = (kind_of(&kind), origin_of(&origin)) else {
        // A value a later build wrote; the row is left out rather than misread.
        return Ok(None);
    };
    let connector = match connector {
        Some(text) => match serde_json::from_str::<ConnectorServer>(&text) {
            Ok(server) => Some(server),
            // A server of a form a later build wrote; the row is left out rather than misread.
            Err(_) => return Ok(None),
        },
        None => None,
    };
    let connector_sign_in = match &connector {
        Some(ConnectorServer::Remote { oauth: Some(_), .. }) => Some(read_sign_in(conn, id)?),
        _ => None,
    };
    let mut statement = conn.prepare(
        "SELECT id, version, path, installed_at, skills, servers, server_definitions
         FROM extension_versions WHERE package_id = ?1 ORDER BY installed_at, id",
    )?;
    let mut skills = Vec::new();
    let mut servers: Vec<String> = Vec::new();
    let mut definitions = BTreeMap::new();
    let versions = statement
        .query_map(params![id], |row| {
            let version = ExtensionVersion {
                id: row.get(0)?,
                version: row.get(1)?,
                path: row.get(2)?,
                installed_at: row.get(3)?,
            };
            Ok((
                version,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .map(|(version, listed, declared, defined)| {
            if version.id == current_version {
                skills = serde_json::from_str(&listed).unwrap_or_default();
                servers = serde_json::from_str(&declared).unwrap_or_default();
                definitions = read_server_definitions(&defined);
            }
            version
        })
        .collect::<Vec<_>>();
    let version = versions
        .iter()
        .find(|stored| stored.id == current_version)
        .and_then(|stored| stored.version.clone());
    let plugin_servers = if kind == ExtensionKind::Plugin {
        read_plugin_servers(conn, id, &servers, &definitions)?
    } else {
        Vec::new()
    };
    Ok(Some(ExtensionPackage {
        id: id.to_string(),
        kind,
        origin,
        name,
        description,
        skills,
        servers,
        version,
        auto_update,
        enabled,
        disabled_skills: serde_json::from_str(&disabled_skills).unwrap_or_default(),
        disabled_servers: serde_json::from_str(&disabled_servers).unwrap_or_default(),
        created_at,
        current_version,
        versions,
        connector_revision: connector.as_ref().map(|_| connector_revision),
        connector,
        connector_sign_in,
        connector_missing_variables: Vec::new(),
        overridden_by: Vec::new(),
        connection: None,
        plugin_servers,
        marketplace,
        marketplace_name,
    }))
}

/// The sign-in of the connector `id`, whose server signs in with OAuth: signed out where no row
/// records one.
fn read_sign_in(conn: &Connection, id: &str) -> Result<ConnectorSignIn> {
    let row = conn
        .query_row(
            "SELECT state, signed_in_at, error FROM connector_sign_ins WHERE package_id = ?1",
            params![id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .optional()?;
    Ok(match row {
        Some((state, signed_in_at, error)) => ConnectorSignIn {
            state: sign_in_state_of(&state),
            signed_in_at: Some(signed_in_at),
            error,
            expiry: None,
            address_changed_through: None,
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
    })
}

/// A stored sign-in state; one a later build wrote reads as expired, which forwards nothing.
fn sign_in_state_of(state: &str) -> ConnectorSignInState {
    match state {
        "signed_in" => ConnectorSignInState::SignedIn,
        _ => ConnectorSignInState::Expired,
    }
}

fn kind_of(name: &str) -> Option<ExtensionKind> {
    match name {
        "skill" => Some(ExtensionKind::Skill),
        "plugin" => Some(ExtensionKind::Plugin),
        "connector" => Some(ExtensionKind::Connector),
        _ => None,
    }
}

fn origin_name(origin: ExtensionOrigin) -> &'static str {
    match origin {
        ExtensionOrigin::Marketplace => "marketplace",
        ExtensionOrigin::Import => "import",
        ExtensionOrigin::BuiltIn => "built_in",
        ExtensionOrigin::Created => "created",
    }
}

fn origin_of(name: &str) -> Option<ExtensionOrigin> {
    match name {
        "marketplace" => Some(ExtensionOrigin::Marketplace),
        "import" => Some(ExtensionOrigin::Import),
        "built_in" => Some(ExtensionOrigin::BuiltIn),
        "created" => Some(ExtensionOrigin::Created),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::super::test_support::temp_db;
    use super::*;
    use crate::test_support::{code_of, ScratchFile};

    /// A store at a scratch path, and the file that keeps it alive.
    fn temp_store(name: &str) -> (Store, ScratchFile) {
        let path = temp_db(name);
        (Store::open(&path).expect("store"), path)
    }

    fn package(id: &str, name: &str, origin: ExtensionOrigin) -> ExtensionPackage {
        ExtensionPackage {
            id: id.to_string(),
            kind: ExtensionKind::Skill,
            origin,
            name: name.to_string(),
            description: Some("does things".to_string()),
            skills: vec![ExtensionSkill {
                name: name.to_string(),
                dir: String::new(),
                description: Some("does things".to_string()),
            }],
            version: Some("1.0.0".to_string()),
            auto_update: false,
            enabled: true,
            servers: Vec::new(),
            disabled_skills: Vec::new(),
            disabled_servers: Vec::new(),
            created_at: 10,
            current_version: format!("{id}-v"),
            connector: None,
            versions: vec![ExtensionVersion {
                id: format!("{id}-v"),
                version: Some("1.0.0".to_string()),
                path: format!("/library/{name}"),
                installed_at: 10,
            }],
            marketplace: None,
            marketplace_name: None,
            connector_revision: None,
            connector_sign_in: None,
            connector_missing_variables: Vec::new(),
            overridden_by: Vec::new(),
            connection: None,
            plugin_servers: Vec::new(),
        }
    }

    /// A connector is kept with its server and no versions, and its name, description and server
    /// are changed in place; its name is unique among connectors alone.
    #[test]
    fn a_connector_reads_back_with_its_server_and_is_changed_in_place() {
        use crate::protocol::{ConnectorTransport, ConnectorValue};
        let (store, _dir) = temp_store("extensions-connector");
        let server = ConnectorServer::Remote {
            url: "https://x.test/mcp".to_string(),
            transport: ConnectorTransport::Sse,
            headers: [(
                "K".to_string(),
                ConnectorValue::Env {
                    text: "${K}".to_string(),
                },
            )]
            .into(),
            oauth: None,
        };
        let connector = ExtensionPackage {
            kind: ExtensionKind::Connector,
            skills: Vec::new(),
            version: None,
            current_version: String::new(),
            versions: Vec::new(),
            connector: Some(server),
            connector_revision: Some(0),
            ..package("c1", "acme", ExtensionOrigin::Created)
        };
        store.insert_extension(&connector).unwrap();
        // A skill of the same name in another origin is no clash.
        store
            .insert_extension(&package("e1", "acme", ExtensionOrigin::Import))
            .unwrap();
        assert_eq!(store.require_extension("c1").unwrap(), connector);
        assert_eq!(
            store.list_extensions().unwrap().last().unwrap().id,
            "c1",
            "connectors are listed last"
        );

        let local = ConnectorServer::Local {
            command: "run".to_string(),
            args: Vec::new(),
            env: Default::default(),
            cwd: None,
        };
        assert_eq!(
            store
                .update_connector("c1", "ACME", None, &local, &[], None)
                .unwrap(),
            Some(Vec::new())
        );
        let changed = store.require_extension("c1").unwrap();
        assert_eq!(changed.name, "ACME");
        assert_eq!(changed.connector_revision, Some(1), "a change moves it on");
        assert_eq!(changed.description, None);
        assert_eq!(changed.connector, Some(local.clone()));
        // Only a connector is changed this way.
        assert_eq!(
            store
                .update_connector("e1", "x", None, &local, &[], None)
                .unwrap(),
            None
        );
        assert_eq!(
            store
                .update_connector("nope", "x", None, &local, &[], None)
                .unwrap(),
            None
        );

        let other = ExtensionPackage {
            id: "c2".to_string(),
            name: "other".to_string(),
            ..connector
        };
        store.insert_extension(&other).unwrap();
        let clash = store
            .update_connector("c2", "acme", None, &local, &[], None)
            .unwrap_err();
        let clash: anyhow::Error = clash.into();
        assert_eq!(code_of(&clash), error_code::EXTENSION_NAME_TAKEN);
        assert_eq!(crate::test_support::param_of(&clash, "kind"), "connector");
    }

    /// A change that names a revision other than the connector's is refused, as a replacement of a
    /// package's rules is, and leaves it as it was.
    #[test]
    fn a_stale_connector_change_is_refused() {
        let (store, _dir) = temp_store("connector-revision");
        let local = ConnectorServer::Local {
            command: "run".to_string(),
            args: Vec::new(),
            env: Default::default(),
            cwd: None,
        };
        store
            .insert_extension(&ExtensionPackage {
                kind: ExtensionKind::Connector,
                skills: Vec::new(),
                version: None,
                current_version: String::new(),
                versions: Vec::new(),
                connector: Some(local.clone()),
                ..package("c1", "acme", ExtensionOrigin::Created)
            })
            .unwrap();
        store
            .update_connector("c1", "acme", None, &local, &[], Some(0))
            .unwrap();
        let stale = store
            .update_connector("c1", "renamed", None, &local, &[], Some(0))
            .unwrap_err();
        assert_eq!(code_of(&stale.into()), error_code::CONNECTOR_CHANGED);
        let kept = store.require_extension("c1").unwrap();
        assert_eq!(
            (kept.name.as_str(), kept.connector_revision),
            ("acme", Some(1))
        );
        store
            .update_connector("c1", "renamed", None, &local, &[], Some(1))
            .unwrap();
        assert_eq!(
            store.require_extension("c1").unwrap().connector_revision,
            Some(2)
        );
    }

    /// A connector's secret references are recorded with it, replaced by an update, which answers
    /// the ones dropped, and go with the connector.
    #[test]
    fn a_connectors_secret_references_are_replaced_and_go_with_it() {
        use crate::protocol::ConnectorValue;
        let (store, _dir) = temp_store("extensions-connector-secrets");
        let reference = |field, name: &str, reference: &str| ConnectorSecretReference {
            field,
            name: name.to_string(),
            reference: reference.to_string(),
        };
        let server = ConnectorServer::Local {
            command: "run".to_string(),
            args: Vec::new(),
            env: [("TOKEN".to_string(), ConnectorValue::Secret { set: true })].into(),
            cwd: None,
        };
        let connector = ExtensionPackage {
            kind: ExtensionKind::Connector,
            skills: Vec::new(),
            version: None,
            current_version: String::new(),
            versions: Vec::new(),
            connector: Some(server.clone()),
            ..package("c1", "acme", ExtensionOrigin::Created)
        };
        let first = [
            reference(ConnectorSecretField::Env, "TOKEN", "r1"),
            reference(ConnectorSecretField::Env, "OTHER", "r2"),
        ];
        store.insert_connector(&connector, &first).unwrap();
        assert_eq!(
            store.connector_secret_references("c1").unwrap(),
            [first[1].clone(), first[0].clone()],
            "listed by field and name"
        );

        let next = [
            reference(ConnectorSecretField::Env, "TOKEN", "r1"),
            reference(ConnectorSecretField::Headers, "Authorization", "r3"),
        ];
        let dropped = store
            .update_connector("c1", "acme", None, &server, &next, None)
            .unwrap();
        assert_eq!(dropped, Some(vec!["r2".to_string()]));
        assert_eq!(store.connector_secret_references("c1").unwrap(), next);

        assert!(store.delete_extension("c1").unwrap());
        assert!(store.connector_secret_references("c1").unwrap().is_empty());
    }

    /// A plugin's MCP servers are recorded with each version and turned off by name as its skills
    /// are; the turned-off list is kept across a new version, whether or not it declares the
    /// server, and applies again to one that does.
    #[test]
    fn a_plugins_servers_are_recorded_per_version_and_turned_off_across_updates() {
        let (store, _dir) = temp_store("extensions-server-enabled");
        let plugin = ExtensionPackage {
            kind: ExtensionKind::Plugin,
            servers: vec!["alpha".to_string(), "beta".to_string()],
            ..package("e1", "kit", ExtensionOrigin::Import)
        };
        store.insert_extension(&plugin).unwrap();
        assert_eq!(
            store.require_extension("e1").unwrap().servers,
            plugin.servers
        );
        assert!(store
            .set_plugin_part_enabled("e1", PluginPart::Server, "beta", false)
            .unwrap());
        let held = store.require_extension("e1").unwrap();
        assert_eq!(held.disabled_servers, ["beta"]);
        assert!(held.disabled_skills.is_empty());

        let newer = ExtensionVersion {
            id: "e1-v2".to_string(),
            version: Some("2.0.0".to_string()),
            path: "/library/kit-2".to_string(),
            installed_at: 20,
        };
        assert!(store
            .add_extension_version("e1", &newer, &[], &["alpha".to_string()], &BTreeMap::new())
            .unwrap()
            .is_some());
        let updated = store.require_extension("e1").unwrap();
        assert_eq!(updated.servers, ["alpha"]);
        assert_eq!(updated.disabled_servers, ["beta"], "kept across the update");
        store.set_extension_current_version("e1", "e1-v").unwrap();
        assert_eq!(
            store.require_extension("e1").unwrap().servers,
            plugin.servers
        );
        assert!(store
            .set_plugin_part_enabled("e1", PluginPart::Server, "beta", true)
            .unwrap());
        assert!(store
            .require_extension("e1")
            .unwrap()
            .disabled_servers
            .is_empty());
    }

    /// A plugin's skills are turned off by name, listed sorted without repeats, and turned back on;
    /// a package that is not there is reported.
    #[test]
    fn a_skill_is_turned_off_and_on_by_name() {
        let (store, _dir) = temp_store("extensions-skill-enabled");
        store
            .insert_extension(&package("e1", "kit", ExtensionOrigin::Import))
            .unwrap();
        assert!(store
            .set_plugin_part_enabled("e1", PluginPart::Skill, "b", false)
            .unwrap());
        assert!(store
            .set_plugin_part_enabled("e1", PluginPart::Skill, "a", false)
            .unwrap());
        assert!(store
            .set_plugin_part_enabled("e1", PluginPart::Skill, "b", false)
            .unwrap());
        let held = store.require_extension("e1").unwrap();
        assert_eq!(held.disabled_skills, ["a", "b"]);
        assert!(held.enabled);
        assert!(store
            .set_plugin_part_enabled("e1", PluginPart::Skill, "a", true)
            .unwrap());
        assert_eq!(
            store.require_extension("e1").unwrap().disabled_skills,
            ["b"]
        );
        assert!(!store
            .set_plugin_part_enabled("nope", PluginPart::Skill, "a", false)
            .unwrap());
    }

    #[test]
    fn a_package_reads_back_with_its_versions_and_goes_with_them() {
        let (store, _dir) = temp_store("extensions-roundtrip");
        let stored = package("e1", "lint", ExtensionOrigin::Import);
        store.insert_extension(&stored).unwrap();
        assert_eq!(store.get_extension("e1").unwrap(), Some(stored.clone()));
        assert_eq!(store.list_extensions().unwrap(), vec![stored]);

        assert!(store.delete_extension("e1").unwrap());
        assert!(!store.delete_extension("e1").unwrap());
        assert!(store.list_extensions().unwrap().is_empty());
        let versions: i64 = store
            .lock()
            .query_row("SELECT COUNT(*) FROM extension_versions", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(versions, 0);
        assert_eq!(
            code_of(&store.require_extension("e1").unwrap_err().into()),
            error_code::UNKNOWN_EXTENSION
        );
    }

    #[test]
    fn a_package_is_turned_off_and_on_and_the_state_is_kept() {
        let (store, _dir) = temp_store("extensions-enabled");
        store
            .insert_extension(&package("e1", "lint", ExtensionOrigin::Import))
            .unwrap();
        assert!(store.require_extension("e1").unwrap().enabled);
        assert!(store.set_extension_enabled("e1", false).unwrap());
        assert!(!store.require_extension("e1").unwrap().enabled);
        assert!(!store.list_extensions().unwrap()[0].enabled);
        assert!(store.set_extension_enabled("e1", true).unwrap());
        assert!(store.require_extension("e1").unwrap().enabled);
        assert!(!store.set_extension_enabled("missing", false).unwrap());
    }

    #[test]
    fn a_package_lists_the_skills_of_its_current_version() {
        let (store, _dir) = temp_store("extensions-skills");
        store
            .insert_extension(&package("e1", "lint", ExtensionOrigin::Import))
            .unwrap();
        let newer = ExtensionVersion {
            id: "e1-v2".to_string(),
            version: Some("2.0.0".to_string()),
            path: "/library/lint-2".to_string(),
            installed_at: 20,
        };
        let skills = vec![
            ExtensionSkill {
                name: "format".to_string(),
                dir: "skills/format".to_string(),
                description: None,
            },
            ExtensionSkill {
                name: "check".to_string(),
                dir: "skills/check".to_string(),
                description: Some("Checks it.".to_string()),
            },
        ];
        assert!(store
            .add_extension_version("e1", &newer, &skills, &[], &BTreeMap::new())
            .unwrap()
            .is_some());
        assert_eq!(store.require_extension("e1").unwrap().skills, skills);
        store.set_extension_current_version("e1", "e1-v").unwrap();
        assert_eq!(store.require_extension("e1").unwrap().skills.len(), 1);
    }

    #[test]
    fn a_name_is_unique_within_its_origin_without_regard_to_case() {
        let (store, _dir) = temp_store("extensions-names");
        store
            .insert_extension(&package("e1", "Lint", ExtensionOrigin::Import))
            .unwrap();
        let clash = store
            .insert_extension(&package("e2", "lint", ExtensionOrigin::Import))
            .unwrap_err();
        let clash: anyhow::Error = clash.into();
        assert_eq!(code_of(&clash), error_code::EXTENSION_NAME_TAKEN);
        assert_eq!(crate::test_support::param_of(&clash, "kind"), "skill");
        store
            .insert_extension(&package("e3", "lint", ExtensionOrigin::Marketplace))
            .unwrap();
        assert_eq!(
            store
                .extension_named(ExtensionOrigin::Import, None, "LINT")
                .unwrap(),
            Some("e1".to_string())
        );
        let names: Vec<_> = store
            .list_extensions()
            .unwrap()
            .into_iter()
            .map(|package| (package.origin, package.name))
            .collect();
        assert_eq!(
            names,
            vec![
                (ExtensionOrigin::Marketplace, "lint".to_string()),
                (ExtensionOrigin::Import, "Lint".to_string())
            ]
        );
    }

    /// The versions a session's launch was given are recorded in place of what an earlier launch
    /// of it was given, and go with the session's record when it is deleted.
    #[test]
    fn the_versions_a_launch_was_given_go_with_the_session() {
        use super::super::test_support::{hub_session, workspace};
        let (store, _dir) = temp_store("extensions-version-uses");
        store
            .insert_extension(&package("e1", "lint", ExtensionOrigin::Import))
            .unwrap();
        store
            .insert_extension(&package("e2", "review", ExtensionOrigin::Import))
            .unwrap();
        store
            .insert_workspace(&workspace(None, None, None))
            .unwrap();
        for id in ["s1", "s2"] {
            store.insert_session(&hub_session(id)).unwrap();
        }
        let (lint, review) = ("e1-v".to_string(), "e2-v".to_string());
        store
            .record_extension_uses("s1", &[lint.clone(), review.clone()])
            .unwrap();
        store
            .record_extension_uses("s2", std::slice::from_ref(&lint))
            .unwrap();
        assert_eq!(store.extension_version_users(&lint).unwrap(), ["s1", "s2"]);
        assert_eq!(store.extension_version_users(&review).unwrap(), ["s1"]);

        // A later launch of the session replaces what it was given before.
        store
            .record_extension_uses("s1", std::slice::from_ref(&review))
            .unwrap();
        assert_eq!(store.extension_version_users(&lint).unwrap(), ["s2"]);
        assert_eq!(store.extension_version_users(&review).unwrap(), ["s1"]);

        store.delete_session("s1").unwrap();
        assert!(store.extension_version_users(&review).unwrap().is_empty());
        assert_eq!(store.extension_version_users(&lint).unwrap(), ["s2"]);
    }
}
