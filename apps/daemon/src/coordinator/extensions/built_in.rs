//! Putting the built-in packages (`crate::extensions::built_in`) into the library at daemon start.
//!
//! On a fresh library the package is installed and given its default rule. When the application's
//! version differs from the package's current one, the application's version is installed beside
//! the versions it holds and made current, like a marketplace update: running sessions keep the
//! version their launch was given, and an old version goes once no unarchived session uses it.
//!
//! The default rule is applied once, when the package is first recorded, and never again: the
//! record itself is what says the defaults were applied, and a built-in package's record is never
//! deleted. So rules the user changed, or removed to switch the package off, are kept across
//! upgrades.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::Result;

use super::{announce, lock_library_writes, plugin_servers, remove_unused_versions};
use crate::extensions::{built_in, Manifest};
use crate::protocol::{
    ExtensionOrigin, ExtensionPackage, ExtensionRule, ExtensionSessionKinds, ExtensionVersion,
};
use crate::state::AppState;
use crate::time::now_millis;

/// The rule the orchestration plugin is first given: project sessions of every console and agent.
/// A rule cannot tell a coordinator from a worker, so the skill says it applies only while the
/// session coordinates child sessions; console sessions are left out, as they never branch a
/// project themselves.
fn orchestration_default_rules() -> Vec<ExtensionRule> {
    vec![ExtensionRule {
        console_ids: None,
        session_kinds: ExtensionSessionKinds::Project,
        agents: None,
    }]
}

/// Installs or upgrades the built-in packages to the application's version, off the runtime, as it
/// writes into the library. Failures are logged; the daemon runs on without them.
pub async fn install_at_start(state: &Arc<AppState>) {
    let state = state.clone();
    let installed = tokio::task::spawn_blocking(move || {
        install_orchestration(&state, crate::self_update::RUNNING)
    })
    .await;
    match installed {
        Ok(Ok(_)) => {}
        Ok(Err(err)) => {
            tracing::warn!("could not install the built-in orchestration plugin: {err:#}")
        }
        Err(err) => tracing::warn!("installing the built-in packages did not finish: {err}"),
    }
}

/// Brings the orchestration plugin to the version `version`: installs it with its default rules
/// where the library has none, else installs `version` beside the stored versions and makes it
/// current where it is not, leaving the rules as they are. Answers the package as it now stands.
pub(crate) fn install_orchestration(
    state: &Arc<AppState>,
    version: &str,
) -> Result<ExtensionPackage> {
    let installed = {
        let _writes = lock_library_writes();
        let existing = match state.store.extension_named(
            ExtensionOrigin::BuiltIn,
            None,
            built_in::ORCHESTRATION,
        )? {
            Some(id) => Some(state.store.require_extension(&id)?),
            None => None,
        };
        match existing {
            None => {
                let package = install_fresh(state, version)?;
                announce(state);
                package
            }
            Some(package) => {
                if !upgrade(state, &package, version)? {
                    return Ok(package);
                }
                announce(state);
                state.store.require_extension(&package.id)?
            }
        }
    };
    remove_unused_versions(state);
    Ok(installed)
}

/// Writes, stages and installs the orchestration plugin as of `version`, and returns its
/// directory in the library and the manifest it states.
fn put_in_library(state: &AppState, version: &str) -> Result<(PathBuf, Manifest)> {
    let scratch = state.extensions.scratch()?;
    built_in::write_orchestration(scratch.path(), version)?;
    let staged = state.extensions.stage(scratch.path())?;
    let manifest = staged.manifest().clone();
    let target = state
        .extensions
        .package_dir(ExtensionOrigin::BuiltIn, built_in::ORCHESTRATION);
    // A version directory no record names is what an install cut short left; it is replaced.
    let dir = target.join(format!("v-{version}"));
    if std::fs::symlink_metadata(&dir).is_ok() && !recorded(state, &dir)? {
        state.extensions.discard(&dir);
    }
    let dir = state.extensions.install(staged, ExtensionOrigin::BuiltIn)?;
    Ok((dir, manifest))
}

/// Whether the version directory `dir` is gone: only a look that finds nothing there says so, and
/// one that fails otherwise (an unmounted volume, no access) leaves it taken as there.
fn is_gone(dir: &Path) -> bool {
    matches!(std::fs::symlink_metadata(dir), Err(err) if err.kind() == std::io::ErrorKind::NotFound)
}

fn recorded(state: &AppState, dir: &Path) -> Result<bool> {
    let dir = dir.to_string_lossy();
    Ok(state.store.list_extensions()?.iter().any(|package| {
        package
            .versions
            .iter()
            .any(|version| version.path == dir.as_ref())
    }))
}

fn install_fresh(state: &AppState, version: &str) -> Result<ExtensionPackage> {
    let (dir, manifest) = put_in_library(state, version)?;
    let now = now_millis();
    let version_id = uuid::Uuid::new_v4().to_string();
    let package = ExtensionPackage {
        id: uuid::Uuid::new_v4().to_string(),
        kind: crate::protocol::ExtensionKind::Plugin,
        origin: ExtensionOrigin::BuiltIn,
        name: built_in::ORCHESTRATION.to_string(),
        description: manifest.description,
        skills: manifest.skills,
        servers: manifest.servers,
        version: Some(version.to_string()),
        auto_update: false,
        enabled: true,
        disabled_skills: Vec::new(),
        disabled_servers: Vec::new(),
        created_at: now,
        current_version: version_id.clone(),
        connector: None,
        versions: vec![ExtensionVersion {
            id: version_id,
            version: Some(version.to_string()),
            path: dir.to_string_lossy().into_owned(),
            installed_at: now,
        }],
        marketplace: None,
        marketplace_name: None,
        connector_revision: None,
        connector_sign_in: None,
        connector_missing_variables: Vec::new(),
        overridden_by: Vec::new(),
        connection: None,
        plugin_servers: Vec::new(),
    };
    if let Err(err) = state
        .store
        .insert_extension_with_servers(&package, &plugin_servers::definitions(&dir))
    {
        state.extensions.discard(&dir);
        return Err(err.into());
    }
    state
        .store
        .set_extension_rules(&package.id, &orchestration_default_rules())?;
    Ok(package)
}

/// Makes `version` the current version of the stored package `package`, installing it where it
/// is not stored; whether anything changed.
fn upgrade(state: &AppState, package: &ExtensionPackage, version: &str) -> Result<bool> {
    let current = package
        .versions
        .iter()
        .find(|stored| stored.id == package.current_version);
    if let Some(current) = current {
        if current.version.as_deref() == Some(version) && !is_gone(Path::new(&current.path)) {
            return Ok(false);
        }
    }
    let stored = package
        .versions
        .iter()
        .find(|stored| stored.version.as_deref() == Some(version));
    if let Some(stored) = stored {
        if !is_gone(Path::new(&stored.path)) {
            let removed = state
                .store
                .set_extension_current_version(&package.id, &stored.id)?;
            plugin_servers::after_version_change(state, &package.id, removed);
            return Ok(true);
        }
        // Its files are gone, so the version is installed afresh under a new record. The store
        // keeps the record of a current version, which then goes once the new one is current.
        state
            .store
            .delete_extension_version(&package.id, &stored.id)?;
    }
    let (dir, manifest) = put_in_library(state, version)?;
    let fresh = ExtensionVersion {
        id: uuid::Uuid::new_v4().to_string(),
        version: Some(version.to_string()),
        path: dir.to_string_lossy().into_owned(),
        installed_at: now_millis(),
    };
    match state.store.add_extension_version(
        &package.id,
        &fresh,
        &manifest.skills,
        &manifest.servers,
        &plugin_servers::definitions(&dir),
    ) {
        Ok(Some(removed)) => {
            plugin_servers::after_version_change(state, &package.id, Some(removed))
        }
        Ok(None) => {
            state.extensions.discard(&dir);
            return Err(crate::store::unknown_extension(&package.id));
        }
        Err(err) => {
            state.extensions.discard(&dir);
            return Err(err.into());
        }
    }
    if let Some(stored) = stored {
        // A current version whose files were gone: its record goes now that it is not current.
        state
            .store
            .delete_extension_version(&package.id, &stored.id)?;
    }
    Ok(true)
}

#[cfg(test)]
mod tests;
