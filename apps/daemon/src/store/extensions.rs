//! The extension library's records: a package with its stored versions (see `crate::extensions`
//! for the files themselves), the plugin marketplaces packages are installed from, and which
//! stored versions each session's launch was given.

use rusqlite::{params, Connection, OptionalExtension};

use super::Result;
use super::Store;
use crate::protocol::{
    error_code, AgentId, CodedError, ExtensionKind, ExtensionMarketplace, ExtensionOrigin,
    ExtensionPackage, ExtensionSkill, ExtensionVersion,
};

impl Store {
    /// Records `package` with its versions, in one transaction. Refused with
    /// `extension_name_taken` when a package of the same origin, and for a marketplace's package
    /// of the same marketplace, has the same name, compared without regard to case.
    pub fn insert_extension(&self, package: &ExtensionPackage) -> Result<()> {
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
            return Err(name_taken(&package.name).into());
        }
        tx.execute(
            "INSERT INTO extension_packages
                 (id, kind, origin, name, description, auto_update, enabled, disabled_skills,
                  current_version, created_at, marketplace_id, marketplace_name)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                package.id,
                kind_name(package.kind),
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
            ],
        )?;
        for version in &package.versions {
            let skills = if version.id == package.current_version {
                package.skills.as_slice()
            } else {
                &[]
            };
            tx.execute(
                "INSERT INTO extension_versions (id, package_id, version, path, installed_at, skills)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    version.id,
                    package.id,
                    version.version,
                    version.path,
                    version.installed_at,
                    skills_json(skills),
                ],
            )?;
        }
        tx.commit()?;
        Ok(())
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

    /// Every package with its versions, by origin, then by name.
    pub fn list_extensions(&self) -> Result<Vec<ExtensionPackage>> {
        let conn = self.lock();
        let mut statement = conn.prepare(
            "SELECT id FROM extension_packages
             ORDER BY CASE origin WHEN 'built_in' THEN 0 WHEN 'marketplace' THEN 1 ELSE 2 END,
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
        tx.execute(
            "DELETE FROM extension_version_uses WHERE version_id IN
                 (SELECT id FROM extension_versions WHERE package_id = ?1)",
            params![id],
        )?;
        tx.execute(
            "DELETE FROM extension_versions WHERE package_id = ?1",
            params![id],
        )?;
        let deleted = tx.execute("DELETE FROM extension_packages WHERE id = ?1", params![id])?;
        tx.commit()?;
        Ok(deleted > 0)
    }

    /// Records `version`, which holds `skills`, as a stored version of the package `id` and makes
    /// it the current one, in one transaction; whether the package was there to take it.
    pub fn add_extension_version(
        &self,
        id: &str,
        version: &ExtensionVersion,
        skills: &[ExtensionSkill],
    ) -> Result<bool> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let updated = tx.execute(
            "UPDATE extension_packages SET current_version = ?2 WHERE id = ?1",
            params![id, version.id],
        )?;
        if updated == 0 {
            return Ok(false);
        }
        tx.execute(
            "INSERT INTO extension_versions (id, package_id, version, path, installed_at, skills)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                version.id,
                id,
                version.version,
                version.path,
                version.installed_at,
                skills_json(skills),
            ],
        )?;
        tx.commit()?;
        Ok(true)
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

    /// Makes the stored version `version` the current one of the package `id`; whether the
    /// package holds it.
    pub fn set_extension_current_version(&self, id: &str, version: &str) -> Result<bool> {
        Ok(self.lock().execute(
            "UPDATE extension_packages SET current_version = ?2
             WHERE id = ?1
               AND EXISTS (SELECT 1 FROM extension_versions WHERE id = ?2 AND package_id = ?1)",
            params![id, version],
        )? > 0)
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

    /// Turns the skill `skill` of the package `id` on or off; whether there was a package. A name
    /// is kept in the package's list of turned-off skills whether or not a skill of the current
    /// version bears it, so that it still applies to a later version that does.
    pub fn set_extension_skill_enabled(
        &self,
        id: &str,
        skill: &str,
        enabled: bool,
    ) -> Result<bool> {
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        let listed: Option<String> = tx
            .query_row(
                "SELECT disabled_skills FROM extension_packages WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(listed) = listed else {
            return Ok(false);
        };
        let mut names: Vec<String> = serde_json::from_str(&listed).unwrap_or_default();
        names.retain(|name| name != skill);
        if !enabled {
            names.push(skill.to_string());
            names.sort();
        }
        tx.execute(
            "UPDATE extension_packages SET disabled_skills = ?2 WHERE id = ?1",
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
        let found = self
            .lock()
            .query_row(
                &format!("{MARKETPLACE_COLUMNS} WHERE id = ?1"),
                params![id],
                marketplace_row,
            )
            .optional()?
            .flatten();
        found.ok_or_else(|| unknown_marketplace(id).into())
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

fn name_taken(name: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::EXTENSION_NAME_TAKEN,
        format!("the extension library already holds a package named {name}"),
        &[("name", name)],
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

fn skills_json(skills: &[ExtensionSkill]) -> String {
    serde_json::to_string(skills).unwrap_or_else(|_| "[]".to_string())
}

fn read_extension(conn: &Connection, id: &str) -> Result<Option<ExtensionPackage>> {
    let row = conn
        .query_row(
            "SELECT kind, origin, name, description, auto_update, enabled, current_version,
                    created_at, marketplace_id, marketplace_name, disabled_skills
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
                    ),
                ))
            },
        )
        .optional()?;
    let Some((
        (kind, origin, name, description),
        (auto_update, enabled, current_version, created_at),
        (marketplace, marketplace_name, disabled_skills),
    )) = row
    else {
        return Ok(None);
    };
    let (Some(kind), Some(origin)) = (kind_of(&kind), origin_of(&origin)) else {
        // A value a later build wrote; the row is left out rather than misread.
        return Ok(None);
    };
    let mut statement = conn.prepare(
        "SELECT id, version, path, installed_at, skills FROM extension_versions
         WHERE package_id = ?1 ORDER BY installed_at, id",
    )?;
    let mut skills = Vec::new();
    let versions = statement
        .query_map(params![id], |row| {
            let version = ExtensionVersion {
                id: row.get(0)?,
                version: row.get(1)?,
                path: row.get(2)?,
                installed_at: row.get(3)?,
            };
            Ok((version, row.get::<_, String>(4)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .map(|(version, listed)| {
            if version.id == current_version {
                skills = serde_json::from_str(&listed).unwrap_or_default();
            }
            version
        })
        .collect::<Vec<_>>();
    let version = versions
        .iter()
        .find(|stored| stored.id == current_version)
        .and_then(|stored| stored.version.clone());
    Ok(Some(ExtensionPackage {
        id: id.to_string(),
        kind,
        origin,
        name,
        description,
        skills,
        version,
        auto_update,
        enabled,
        disabled_skills: serde_json::from_str(&disabled_skills).unwrap_or_default(),
        created_at,
        current_version,
        versions,
        marketplace,
        marketplace_name,
    }))
}

fn kind_name(kind: ExtensionKind) -> &'static str {
    match kind {
        ExtensionKind::Skill => "skill",
        ExtensionKind::Plugin => "plugin",
    }
}

fn kind_of(name: &str) -> Option<ExtensionKind> {
    match name {
        "skill" => Some(ExtensionKind::Skill),
        "plugin" => Some(ExtensionKind::Plugin),
        _ => None,
    }
}

fn origin_name(origin: ExtensionOrigin) -> &'static str {
    match origin {
        ExtensionOrigin::Marketplace => "marketplace",
        ExtensionOrigin::Import => "import",
        ExtensionOrigin::BuiltIn => "built_in",
    }
}

fn origin_of(name: &str) -> Option<ExtensionOrigin> {
    match name {
        "marketplace" => Some(ExtensionOrigin::Marketplace),
        "import" => Some(ExtensionOrigin::Import),
        "built_in" => Some(ExtensionOrigin::BuiltIn),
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
            disabled_skills: Vec::new(),
            created_at: 10,
            current_version: format!("{id}-v"),
            versions: vec![ExtensionVersion {
                id: format!("{id}-v"),
                version: Some("1.0.0".to_string()),
                path: format!("/library/{name}"),
                installed_at: 10,
            }],
            marketplace: None,
            marketplace_name: None,
        }
    }

    /// A plugin's skills are turned off by name, listed sorted without repeats, and turned back on;
    /// a package that is not there is reported.
    #[test]
    fn a_skill_is_turned_off_and_on_by_name() {
        let (store, _dir) = temp_store("extensions-skill-enabled");
        store
            .insert_extension(&package("e1", "kit", ExtensionOrigin::Import))
            .unwrap();
        assert!(store.set_extension_skill_enabled("e1", "b", false).unwrap());
        assert!(store.set_extension_skill_enabled("e1", "a", false).unwrap());
        assert!(store.set_extension_skill_enabled("e1", "b", false).unwrap());
        let held = store.require_extension("e1").unwrap();
        assert_eq!(held.disabled_skills, ["a", "b"]);
        assert!(held.enabled);
        assert!(store.set_extension_skill_enabled("e1", "a", true).unwrap());
        assert_eq!(
            store.require_extension("e1").unwrap().disabled_skills,
            ["b"]
        );
        assert!(!store
            .set_extension_skill_enabled("nope", "a", false)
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
        assert!(store.add_extension_version("e1", &newer, &skills).unwrap());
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
        assert_eq!(code_of(&clash.into()), error_code::EXTENSION_NAME_TAKEN);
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
        use super::super::test_support::{console, console_session};
        let (store, _dir) = temp_store("extensions-version-uses");
        store
            .insert_extension(&package("e1", "lint", ExtensionOrigin::Import))
            .unwrap();
        store
            .insert_extension(&package("e2", "review", ExtensionOrigin::Import))
            .unwrap();
        store.insert_console(&console(None, None, None)).unwrap();
        for id in ["s1", "s2"] {
            store.insert_session(&console_session(id)).unwrap();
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
