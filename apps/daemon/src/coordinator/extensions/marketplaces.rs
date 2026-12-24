//! Plugin marketplaces and the packages installed from them: adding, refreshing and removing a
//! marketplace, listing its plugins, installing one into the library, and bringing a package up
//! to the version its marketplace now offers, beside the versions it holds. A stored version that
//! is no longer current is removed once no unarchived session's launch was given it
//! ([`remove_unused_versions`]). The daemon fetches everything itself, with the user's `git` for a
//! repository, and never runs an agent's plugin command.
//!
//! A fetch is a git clone that can run for minutes, so whatever may fetch runs on a thread of its
//! own ([`super::on_own_thread`]), which a stop or planned restart does not wait for, and looks at
//! [`AppState::stop_asked`] right before each step that cannot be undone: putting a fetched copy
//! in place, and installing a package or a version with its record.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::Result;

use super::source::{Forms, Located};
use super::{announce, lock_library_writes, on_own_thread, refuse_once_stop_asked};
use crate::extensions::fetch;
use crate::extensions::marketplace::{self, Catalogue, Entry, PluginSource};
use crate::extensions::{GeneratedManifest, Scratch, Staged};
use crate::git::run::Runner;
use crate::host_tools::Pace;
use crate::protocol::{
    error_code, AgentId, CodedError, Event, ExtensionMarketplace, ExtensionOrigin,
    ExtensionPackage, ExtensionUpdate, ExtensionVersion, MarketplacePlugin, SessionStatus,
};
use crate::state::AppState;
use crate::time::now_millis;

/// Where a marketplace is read from.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Source {
    /// A folder on the daemon's host, read where it is.
    Folder(PathBuf),
    /// A git repository, cloned into the library.
    Git(String),
}

impl Source {
    /// The source as the user gave it: an absolute folder (or one starting with `~`), a git URL,
    /// or a GitHub repository as `owner/repo`.
    fn parse(given: &str) -> Result<Self> {
        Ok(match super::source::parse(given, Forms::Marketplace)? {
            Located::Path(path) => Self::Folder(path),
            Located::Git(git) => Self::Git(git.url),
        })
    }

    /// The source of a recorded marketplace, as stored by [`Source::text`].
    fn of(marketplace: &ExtensionMarketplace) -> Self {
        if Path::new(&marketplace.source).is_absolute() {
            Self::Folder(PathBuf::from(&marketplace.source))
        } else {
            Self::Git(marketplace.source.clone())
        }
    }

    fn text(&self) -> String {
        match self {
            Self::Folder(path) => path.to_string_lossy().into_owned(),
            Self::Git(url) => url.clone(),
        }
    }
}

/// The user's `git` for the library's fetches, as `pace` resolves it.
pub(super) fn git(state: &AppState, pace: Pace) -> Result<Runner> {
    Ok(fetch::runner(state.host_tools.get().git_for(pace)?))
}

/// Answers `list_extension_marketplaces`.
pub fn list(state: &Arc<AppState>, request_id: Option<String>) -> Result<Option<Event>> {
    Ok(Some(Event::ExtensionMarketplaceList {
        id: request_id,
        marketplaces: state.store.list_extension_marketplaces()?,
    }))
}

/// `add_extension_marketplace`: reads the catalogue at `source` and records the marketplace;
/// `pace` is the one a person's request or an agent's tool runs `git` at.
pub async fn add(
    state: &Arc<AppState>,
    request_id: Option<String>,
    source: String,
    format: Option<AgentId>,
    pace: Pace,
) -> Result<Option<Event>> {
    if let Some(format) = format {
        marketplace::format_of(format)?;
    }
    let state = state.clone();
    let marketplace = on_own_thread("extension-marketplace-add", move || {
        add_blocking(&state, &source, format, pace)
    })
    .await?;
    Ok(Some(Event::ExtensionMarketplaceAdded {
        id: request_id,
        marketplace,
    }))
}

fn add_blocking(
    state: &Arc<AppState>,
    given: &str,
    format: Option<AgentId>,
    pace: Pace,
) -> Result<ExtensionMarketplace> {
    let source = Source::parse(given)?;
    let id = uuid::Uuid::new_v4().to_string();
    let read = read_source(state, &source, format, pace)?;
    let now = now_millis();
    let marketplace = ExtensionMarketplace {
        id: id.clone(),
        name: read.catalogue.name.clone(),
        format: read.format,
        source: source.text(),
        revision: read.revision.clone(),
        refreshed_at: now,
        created_at: now,
    };
    let _writes = lock_library_writes();
    refuse_once_stop_asked(state)?;
    if let Some(fetched) = &read.copy {
        state.extensions.put_marketplace_copy(fetched.path(), &id)?;
    }
    if let Err(err) = state.store.insert_extension_marketplace(&marketplace) {
        state.extensions.discard_marketplace_copy(&id);
        return Err(err.into());
    }
    announce_marketplaces(state);
    Ok(marketplace)
}

/// `refresh_extension_marketplace`: reads the marketplace's catalogue again, running `git` at
/// `pace`.
pub async fn refresh(
    state: &Arc<AppState>,
    request_id: Option<String>,
    marketplace: String,
    pace: Pace,
) -> Result<Option<Event>> {
    let state = state.clone();
    let marketplace = on_own_thread("extension-marketplace-refresh", move || {
        refresh_blocking(&state, &marketplace, pace)
    })
    .await?;
    Ok(Some(Event::ExtensionMarketplaceRefreshed {
        id: request_id,
        marketplace,
    }))
}

fn refresh_blocking(state: &Arc<AppState>, id: &str, pace: Pace) -> Result<ExtensionMarketplace> {
    let recorded = state.store.require_extension_marketplace(id)?;
    let read = read_source(state, &Source::of(&recorded), Some(recorded.format), pace)?;
    let _writes = lock_library_writes();
    refuse_once_stop_asked(state)?;
    // Removed meanwhile: nothing is put in place.
    state.store.require_extension_marketplace(id)?;
    if let Some(fetched) = &read.copy {
        state.extensions.put_marketplace_copy(fetched.path(), id)?;
    }
    let now = now_millis();
    state
        .store
        .set_extension_marketplace_refreshed(id, read.revision.as_deref(), now)?;
    announce_marketplaces(state);
    Ok(state.store.require_extension_marketplace(id)?)
}

/// `remove_extension_marketplace`: forgets the marketplace and its copy, leaving the packages
/// installed from it in place, no longer updatable.
pub async fn remove(state: &Arc<AppState>, marketplace: String) -> Result<()> {
    let state = state.clone();
    tokio::task::spawn_blocking(move || {
        let _writes = lock_library_writes();
        state.store.require_extension_marketplace(&marketplace)?;
        state.store.delete_extension_marketplace(&marketplace)?;
        state.extensions.discard_marketplace_copy(&marketplace);
        announce_marketplaces(&state);
        announce(&state);
        Ok(())
    })
    .await?
}

/// `remove_extension_marketplace_with_plugins`: removes the marketplace and its copy with the
/// packages installed from it, each as a delete of its own removes one. Refused with
/// `extension_marketplace_plugins_changed` where those are not exactly `extensions`, the ones the
/// user confirmed.
pub async fn remove_with_plugins(
    state: &Arc<AppState>,
    marketplace: String,
    extensions: Vec<String>,
) -> Result<()> {
    let state = state.clone();
    let confirmed = extensions.into_iter().collect();
    tokio::task::spawn_blocking(move || {
        remove_with_plugins_blocking(&state, &marketplace, &confirmed)
    })
    .await?
}

fn remove_with_plugins_blocking(
    state: &Arc<AppState>,
    marketplace: &str,
    confirmed: &BTreeSet<String>,
) -> Result<()> {
    let _writes = lock_library_writes();
    // Checked before any file is moved, and again in the transaction that removes the records.
    state
        .store
        .require_marketplace_packages(marketplace, confirmed)?;
    let mut packages = Vec::with_capacity(confirmed.len());
    for id in confirmed {
        packages.push(state.store.require_extension(id)?);
    }
    let dirs: Vec<PathBuf> = packages
        .iter()
        .flat_map(|package| &package.versions)
        .map(|version| PathBuf::from(&version.path))
        .collect();
    let removal = state.extensions.begin_removal(&dirs)?;
    let credentials = match state
        .store
        .delete_extension_marketplace_with_packages(marketplace, confirmed)
    {
        Ok(credentials) => {
            removal.finish();
            credentials
        }
        Err(err) => {
            removal.put_back();
            return Err(err.into());
        }
    };
    state.extensions.discard_marketplace_copy(marketplace);
    state.secrets.remove_all(credentials);
    for package in &packages {
        super::forget_connections(state, package);
    }
    announce_marketplaces(state);
    announce(state);
    Ok(())
}

/// Answers `list_marketplace_plugins` from the catalogue as last read.
pub async fn list_plugins(
    state: &Arc<AppState>,
    request_id: Option<String>,
    marketplace: String,
) -> Result<Option<Event>> {
    let state = state.clone();
    tokio::task::spawn_blocking(move || {
        let recorded = state.store.require_extension_marketplace(&marketplace)?;
        let (root, catalogue) = catalogue_of(&state, &recorded)?;
        let installed = state.store.list_extensions()?;
        let plugins = catalogue
            .plugins
            .iter()
            .map(|entry| listed(&root, entry, &recorded, &installed))
            .collect();
        Ok(Some(Event::MarketplacePluginsListed {
            id: request_id,
            marketplace,
            plugins,
        }))
    })
    .await?
}

fn listed(
    root: &Path,
    entry: &Entry,
    marketplace: &ExtensionMarketplace,
    installed: &[ExtensionPackage],
) -> MarketplacePlugin {
    let (described, stated) = match &entry.source {
        PluginSource::Path(relative) => stated_by_folder(entry, &root.join(relative)),
        _ => (None, None),
    };
    MarketplacePlugin {
        name: entry.name.clone(),
        description: entry.description.clone().or(described),
        version: stated.or_else(|| entry.version.clone()),
        installable: !matches!(entry.source, PluginSource::Unsupported { .. }),
        extension: installed
            .iter()
            .find(|package| {
                package.marketplace.as_deref() == Some(marketplace.id.as_str())
                    && package.name.eq_ignore_ascii_case(&entry.name)
            })
            .map(|package| package.id.clone()),
    }
}

/// `install_marketplace_plugin`: fetches the plugin into a new package of the library, running
/// `git` at `pace`.
pub async fn install(
    state: &Arc<AppState>,
    request_id: Option<String>,
    marketplace: String,
    plugin: String,
    pace: Pace,
) -> Result<Option<Event>> {
    let owned = state.clone();
    let extension = on_own_thread("extension-install", move || {
        install_blocking(&owned, &marketplace, &plugin, pace)
    })
    .await?;
    let extension = super::replied(state, extension);
    super::auto_oauth::installed(state, &extension);
    Ok(Some(Event::ExtensionInstalled {
        id: request_id,
        extension,
    }))
}

fn install_blocking(
    state: &Arc<AppState>,
    marketplace_id: &str,
    plugin: &str,
    pace: Pace,
) -> Result<ExtensionPackage> {
    let marketplace = state.store.require_extension_marketplace(marketplace_id)?;
    let (root, catalogue) = catalogue_of(state, &marketplace)?;
    let entry = entry_named(&catalogue, &marketplace, plugin)?;
    let fetched = fetch_plugin(state, &marketplace, &root, entry, pace)?;
    let manifest = fetched.staged.manifest().clone();
    let _writes = lock_library_writes();
    refuse_once_stop_asked(state)?;
    // Removed meanwhile: the package would be recorded with a marketplace that is gone.
    state.store.require_extension_marketplace(marketplace_id)?;
    let origin = ExtensionOrigin::Marketplace;
    if state
        .store
        .extension_named(origin, Some(&marketplace.name), &entry.name)?
        .is_some()
    {
        return Err(CodedError::raised(
            error_code::EXTENSION_NAME_TAKEN,
            format!(
                "the extension library already holds {}'s package {}",
                marketplace.name, entry.name
            ),
            &[("name", &entry.name), ("kind", manifest.kind.as_str())],
        ));
    }
    let dir = state.extensions.install_from_marketplace(
        fetched.staged,
        &marketplace.name,
        &entry.name,
        fetched.version.as_deref(),
    )?;
    let now = now_millis();
    let version_id = uuid::Uuid::new_v4().to_string();
    let package = ExtensionPackage {
        id: uuid::Uuid::new_v4().to_string(),
        kind: manifest.kind,
        origin,
        name: entry.name.clone(),
        description: manifest.description.or_else(|| entry.description.clone()),
        skills: manifest.skills,
        servers: manifest.servers,
        version: fetched.version.clone(),
        auto_update: false,
        enabled: true,
        disabled_skills: Vec::new(),
        disabled_servers: Vec::new(),
        created_at: now,
        current_version: version_id.clone(),
        connector: None,
        versions: vec![ExtensionVersion {
            id: version_id,
            version: fetched.version,
            path: dir.to_string_lossy().into_owned(),
            installed_at: now,
        }],
        marketplace: Some(marketplace.id.clone()),
        marketplace_name: Some(marketplace.name.clone()),
        connector_revision: None,
        connector_sign_in: None,
        connector_missing_variables: Vec::new(),
        overridden_by: Vec::new(),
        connection: None,
        plugin_servers: Vec::new(),
    };
    if let Err(err) = state
        .store
        .insert_extension_with_servers(&package, &super::plugin_servers::definitions(&dir))
    {
        state.extensions.discard(&dir);
        return Err(err.into());
    }
    super::give_default_rules(state, &package.id);
    announce(state);
    Ok(package)
}

/// `check_extension_updates`: reads every marketplace again, then tells which of their packages
/// they offer another version of; `git` runs at `pace`.
pub async fn check_updates(
    state: &Arc<AppState>,
    request_id: Option<String>,
    pace: Pace,
) -> Result<Option<Event>> {
    let state = state.clone();
    let updates = on_own_thread("extension-update-check", move || {
        check_blocking(&state, pace)
    })
    .await?;
    Ok(Some(Event::ExtensionUpdatesChecked {
        id: request_id,
        updates,
    }))
}

fn check_blocking(state: &Arc<AppState>, pace: Pace) -> Result<Vec<ExtensionUpdate>> {
    refresh_all(state, pace);
    let mut updates = Vec::new();
    for package in updatable_packages(state)? {
        // Each look may clone; one asked to stop answers what it found.
        if state.stop_asked() {
            break;
        }
        match latest_version(state, &package, pace) {
            Ok(Some(latest)) if Some(&latest) != package.version.as_ref() => {
                updates.push(ExtensionUpdate {
                    extension: package.id.clone(),
                    version: package.version.clone(),
                    latest_version: Some(latest),
                });
            }
            Ok(_) => {}
            Err(err) => tracing::warn!(
                package = %package.name,
                "could not tell the latest version of an extension: {err:#}"
            ),
        }
    }
    Ok(updates)
}

/// `install_extension_update`: installs the version the package's marketplace offers now, running
/// `git` at `pace`.
pub async fn install_update(
    state: &Arc<AppState>,
    request_id: Option<String>,
    extension: String,
    pace: Pace,
) -> Result<Option<Event>> {
    let owned = state.clone();
    let extension = on_own_thread("extension-update", move || {
        update_blocking(&owned, &extension, pace)
    })
    .await?;
    Ok(Some(Event::ExtensionInstalled {
        id: request_id,
        extension: super::replied(state, extension),
    }))
}

/// Installs the version the marketplace of the package `extension` offers beside the versions it
/// holds, and makes it current; a package that is up to date is left as it is, and so is one
/// whose version and the offered one are both unstated, as nothing tells them apart. A version
/// still stored (an older one kept for a session) becomes current as it is. Then removes the
/// versions no unarchived session uses.
fn update_blocking(state: &Arc<AppState>, extension: &str, pace: Pace) -> Result<ExtensionPackage> {
    let package = state.store.require_extension(extension)?;
    let marketplace = marketplace_of(state, &package)?;
    let (root, catalogue) = catalogue_of(state, &marketplace)?;
    let entry = entry_named(&catalogue, &marketplace, &package.name)?;
    if let PluginSource::Git { .. } = entry.source {
        // The catalogue's word saves a clone where it states the version installed.
        if entry.version.is_some() && entry.version == package.version {
            return Ok(package);
        }
    }
    let fetched = fetch_plugin(state, &marketplace, &root, entry, pace)?;
    if fetched.version == package.version {
        return Ok(package);
    }
    let installed = {
        let _writes = lock_library_writes();
        refuse_once_stop_asked(state)?;
        let package = state.store.require_extension(extension)?;
        if fetched.version == package.version {
            return Ok(package);
        }
        let now = now_millis();
        let version = ExtensionVersion {
            id: uuid::Uuid::new_v4().to_string(),
            version: fetched.version.clone(),
            path: String::new(),
            installed_at: now,
        };
        // The directory of a stored version is the one the fetched version would be installed
        // into, so it is taken as it is, never installed over.
        let stored = package
            .versions
            .iter()
            .find(|stored| stored.version == fetched.version);
        if let Some(stored) = stored {
            // A version still kept for an unarchived session is offered again: it becomes current
            // as it is.
            let removed = state
                .store
                .set_extension_current_version(&package.id, &stored.id)?;
            super::plugin_servers::after_version_change(state, &package.id, removed);
        } else {
            let skills = fetched.staged.manifest().skills.clone();
            let servers = fetched.staged.manifest().servers.clone();
            let dir = state.extensions.install_from_marketplace(
                fetched.staged,
                package
                    .marketplace_name
                    .as_deref()
                    .unwrap_or(&marketplace.name),
                &package.name,
                fetched.version.as_deref(),
            )?;
            let version = ExtensionVersion {
                path: dir.to_string_lossy().into_owned(),
                ..version
            };
            match state.store.add_extension_version(
                &package.id,
                &version,
                &skills,
                &servers,
                &super::plugin_servers::definitions(&dir),
            ) {
                Ok(Some(removed)) => {
                    super::plugin_servers::after_version_change(state, &package.id, Some(removed))
                }
                Ok(None) => {
                    state.extensions.discard(&dir);
                    return Err(crate::store::unknown_extension(extension));
                }
                Err(err) => {
                    state.extensions.discard(&dir);
                    return Err(err.into());
                }
            }
        }
        announce(state);
        state.store.require_extension(extension)?
    };
    remove_unused_versions(state);
    Ok(installed)
}

/// `set_extension_auto_update`: turns the package's automatic updates on or off.
pub async fn set_auto_update(
    state: &Arc<AppState>,
    extension: String,
    auto_update: bool,
) -> Result<()> {
    let state = state.clone();
    tokio::task::spawn_blocking(move || set_auto_update_blocking(&state, &extension, auto_update))
        .await?
}

fn set_auto_update_blocking(
    state: &Arc<AppState>,
    extension: &str,
    auto_update: bool,
) -> Result<()> {
    let _writes = lock_library_writes();
    let package = state.store.require_extension(extension)?;
    if auto_update {
        marketplace_of(state, &package)?;
    }
    state
        .store
        .set_extension_auto_update(extension, auto_update)?;
    announce(state);
    Ok(())
}

/// The automatic update: reads every marketplace again and installs the version each package
/// whose automatic updates are on is now offered. Failures are logged and never stop it; a stop
/// asked for does, between two packages.
pub fn run_automatic_updates(state: &Arc<AppState>) {
    refresh_all(state, Pace::Scheduled);
    let packages = match updatable_packages(state) {
        Ok(packages) => packages,
        Err(err) => {
            tracing::warn!("could not list the extensions to update: {err:#}");
            return;
        }
    };
    for package in packages.into_iter().filter(|package| package.auto_update) {
        if state.stop_asked() {
            return;
        }
        if let Err(err) = update_blocking(state, &package.id, Pace::Scheduled) {
            tracing::warn!(package = %package.name, "could not update an extension: {err:#}");
        }
    }
    remove_unused_versions(state);
}

/// Removes every stored version that is not its package's current one and that no unarchived
/// session's launch was given, record and files; tells every client when one went. A session
/// holds what its launch was given until it is archived, an interrupted one included: a resume
/// may replay the first launch's role description, whose skill index names the version's files, and
/// a conversation's history names the files of the skills it loaded.
/// A session with a process holds it whatever its record says, and one whose record is gone holds
/// nothing. Failures are logged; a stop asked for ends the pass before the next removal.
pub fn remove_unused_versions(state: &Arc<AppState>) {
    let _writes = lock_library_writes();
    let packages = match state.store.list_extensions() {
        Ok(packages) => packages,
        Err(err) => {
            tracing::warn!("could not list the extensions to clean up: {err:#}");
            return;
        }
    };
    let mut removed = false;
    'packages: for package in packages {
        for version in package
            .versions
            .iter()
            .filter(|version| version.id != package.current_version)
        {
            // The pass may run on a thread a stop does not wait for: a removal is not begun once
            // a stop is asked for, so none is cut short half done; the next pass finishes the job.
            if state.stop_asked() {
                break 'packages;
            }
            match in_use(state, &version.id) {
                Ok(false) => {}
                Ok(true) => continue,
                Err(err) => {
                    tracing::warn!("could not tell who uses an extension's version: {err:#}");
                    continue;
                }
            }
            match remove_version(state, &package, version) {
                Ok(()) => removed = true,
                Err(err) => tracing::warn!(
                    package = %package.name,
                    "could not remove an extension's old version: {err:#}"
                ),
            }
        }
    }
    if removed {
        announce(state);
    }
}

fn in_use(state: &AppState, version: &str) -> Result<bool> {
    for session in state.store.extension_version_users(version)? {
        if state.has_process(&session) {
            return Ok(true);
        }
        if let Some(record) = state.store.get_session(&session)? {
            if record.status != SessionStatus::Archived {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

fn remove_version(
    state: &AppState,
    package: &ExtensionPackage,
    version: &ExtensionVersion,
) -> Result<()> {
    let removal = state
        .extensions
        .begin_removal(&[PathBuf::from(&version.path)])?;
    match state
        .store
        .delete_extension_version(&package.id, &version.id)
    {
        Ok(true) => {
            removal.finish();
            Ok(())
        }
        Ok(false) => {
            removal.put_back();
            Ok(())
        }
        Err(err) => {
            removal.put_back();
            Err(err.into())
        }
    }
}

/// Reads every marketplace again; a failure is logged and leaves that marketplace as last read.
fn refresh_all(state: &Arc<AppState>, pace: Pace) {
    let marketplaces = match state.store.list_extension_marketplaces() {
        Ok(marketplaces) => marketplaces,
        Err(err) => {
            tracing::warn!("could not list the plugin marketplaces: {err:#}");
            return;
        }
    };
    for marketplace in marketplaces {
        if state.stop_asked() {
            return;
        }
        if let Err(err) = refresh_blocking(state, &marketplace.id, pace) {
            tracing::warn!(
                marketplace = %marketplace.name,
                "could not refresh a plugin marketplace: {err:#}"
            );
        }
    }
}

/// The packages installed from a marketplace that is still recorded.
fn updatable_packages(state: &AppState) -> Result<Vec<ExtensionPackage>> {
    Ok(state
        .store
        .list_extensions()?
        .into_iter()
        .filter(|package| package.marketplace.is_some())
        .collect())
}

/// The marketplace the package was installed from; refused with `extension_not_updatable` where
/// it was installed from none or that marketplace is removed.
fn marketplace_of(state: &AppState, package: &ExtensionPackage) -> Result<ExtensionMarketplace> {
    let not_updatable = || {
        CodedError::raised(
            error_code::EXTENSION_NOT_UPDATABLE,
            format!(
                "the extension {} was not installed from a recorded marketplace",
                package.name
            ),
            &[("extension", &package.id)],
        )
    };
    let Some(id) = &package.marketplace else {
        return Err(not_updatable());
    };
    match state.store.require_extension_marketplace(id) {
        Ok(marketplace) => Ok(marketplace),
        Err(_) => Err(not_updatable()),
    }
}

/// The version the package's marketplace offers now: the catalogue's word, else the plugin's own
/// manifest's, else the commit it is fetched at. None where nothing tells it.
fn latest_version(
    state: &Arc<AppState>,
    package: &ExtensionPackage,
    pace: Pace,
) -> Result<Option<String>> {
    let marketplace = marketplace_of(state, package)?;
    let (root, catalogue) = catalogue_of(state, &marketplace)?;
    let entry = entry_named(&catalogue, &marketplace, &package.name)?;
    match &entry.source {
        PluginSource::Path(relative) => {
            let (_, stated) = stated_by_folder(entry, &root.join(relative));
            Ok(stated
                .or_else(|| entry.version.clone())
                .or_else(|| folder_revision(state, &marketplace, &root, pace)))
        }
        PluginSource::Git { .. } => match &entry.version {
            Some(version) => Ok(Some(version.clone())),
            None => Ok(fetch_plugin(state, &marketplace, &root, entry, pace)?.version),
        },
        PluginSource::Unsupported { .. } => Ok(None),
    }
}

/// The marketplace's catalogue, as last read for a git marketplace and as it is now for a
/// folder, and the directory its plugin paths are relative to.
fn catalogue_of(
    state: &AppState,
    marketplace: &ExtensionMarketplace,
) -> Result<(PathBuf, Catalogue)> {
    let root = match Source::of(marketplace) {
        Source::Folder(path) => path,
        Source::Git(_) => state.extensions.marketplace_copy_dir(&marketplace.id),
    };
    let catalogue = marketplace::read(&root, marketplace.format, &marketplace.source)?;
    Ok((root, catalogue))
}

fn entry_named<'a>(
    catalogue: &'a Catalogue,
    marketplace: &ExtensionMarketplace,
    plugin: &str,
) -> Result<&'a Entry> {
    catalogue.entry(plugin).ok_or_else(|| {
        CodedError::raised(
            error_code::UNKNOWN_MARKETPLACE_PLUGIN,
            format!(
                "the marketplace {} offers no plugin named {plugin}",
                marketplace.name
            ),
            &[("marketplace", &marketplace.id), ("plugin", plugin)],
        )
    })
}

/// A catalogue read from a source, and the fresh copy of a git source it was read from.
struct ReadSource {
    format: AgentId,
    catalogue: Catalogue,
    revision: Option<String>,
    copy: Option<Scratch>,
}

/// Reads the catalogue in the format of the provider `format` (the one it has, where none is
/// given) at `source`: in place for a folder, from a fresh clone for a git repository.
fn read_source(
    state: &AppState,
    source: &Source,
    format: Option<AgentId>,
    pace: Pace,
) -> Result<ReadSource> {
    let shown = source.text();
    let (root, revision, copy) = match source {
        Source::Folder(path) => {
            crate::hostfs::require_directory(path)?;
            let revision = git(state, pace)
                .ok()
                .and_then(|git| fetch::head_commit(&git, path));
            (path.clone(), revision, None)
        }
        Source::Git(url) => {
            let scratch = state.extensions.scratch()?;
            let commit = fetch::clone(&git(state, pace)?, url, None, None, scratch.path())?;
            (scratch.path().to_path_buf(), Some(commit), Some(scratch))
        }
    };
    let format = format
        .or_else(|| marketplace::detect(&root))
        .ok_or_else(|| marketplace::not_recognised(&shown))?;
    let catalogue = marketplace::read(&root, format, &shown)?;
    Ok(ReadSource {
        format,
        catalogue,
        revision,
        copy,
    })
}

/// The commit of a folder marketplace that is a git repository, as it is now; a git
/// marketplace's as last read.
fn folder_revision(
    state: &AppState,
    marketplace: &ExtensionMarketplace,
    root: &Path,
    pace: Pace,
) -> Option<String> {
    let commit = match Source::of(marketplace) {
        Source::Folder(_) => git(state, pace)
            .ok()
            .and_then(|git| fetch::head_commit(&git, root)),
        Source::Git(_) => marketplace.revision.clone(),
    };
    commit.map(|commit| fetch::commit_version(&commit))
}

/// A plugin fetched and staged, with the version it is installed as.
struct Fetched {
    staged: Staged,
    version: Option<String>,
    /// The clone it was staged from, removed with this.
    _clone: Option<Scratch>,
}

/// Fetches the plugin of `entry` and stages it. Its version is its manifest's, else the commit
/// it was fetched at (the marketplace's for a plugin inside it).
fn fetch_plugin(
    state: &AppState,
    marketplace: &ExtensionMarketplace,
    root: &Path,
    entry: &Entry,
    pace: Pace,
) -> Result<Fetched> {
    match &entry.source {
        PluginSource::Path(relative) => {
            let dir = root.join(relative);
            let staged = stage_entry(state, marketplace, &dir, entry)?;
            let version = staged
                .manifest()
                .version
                .clone()
                .or_else(|| folder_revision(state, marketplace, root, pace));
            Ok(Fetched {
                staged,
                version,
                _clone: None,
            })
        }
        PluginSource::Git {
            url,
            reference,
            sha,
            subdir,
        } => {
            let scratch = state.extensions.scratch()?;
            let commit = fetch::clone(
                &git(state, pace)?,
                url,
                reference.as_deref(),
                sha.as_deref(),
                scratch.path(),
            )?;
            let dir = match subdir {
                Some(subdir) => scratch.path().join(subdir),
                None => scratch.path().to_path_buf(),
            };
            let staged = stage_entry(state, marketplace, &dir, entry)?;
            let version = staged
                .manifest()
                .version
                .clone()
                .or_else(|| Some(fetch::commit_version(&commit)));
            Ok(Fetched {
                staged,
                version,
                _clone: Some(scratch),
            })
        }
        PluginSource::Unsupported { kind } => Err(CodedError::raised(
            error_code::MARKETPLACE_PLUGIN_SOURCE_UNSUPPORTED,
            format!(
                "the plugin {}'s source ({kind}) is not one Octoboard installs",
                entry.name
            ),
            &[("plugin", &entry.name), ("kind", kind)],
        )),
    }
}

/// Stages the plugin of `entry` held in the folder `dir`. The staged copy gets a plugin manifest
/// built from the entry, in the plugin format of the marketplace's provider, where the entry is the
/// plugin's manifest (`strict: false`) or the folder has none (and no `SKILL.md` at its top); the
/// folder itself is not touched.
fn stage_entry(
    state: &AppState,
    marketplace: &ExtensionMarketplace,
    dir: &Path,
    entry: &Entry,
) -> Result<Staged> {
    let generated = GeneratedManifest {
        name: &entry.name,
        path: marketplace::plugin_manifest_of(marketplace.format)?,
        fields: &entry.manifest,
        replace: !entry.strict,
    };
    state.extensions.stage_plugin(dir, &generated)
}

/// The description and version the folder `dir` of the plugin of `entry` states of itself: none for
/// an entry that is the plugin's manifest, as the installed copy holds only what the entry says.
fn stated_by_folder(entry: &Entry, dir: &Path) -> (Option<String>, Option<String>) {
    if entry.strict {
        marketplace::plugin_details(dir)
    } else {
        (None, None)
    }
}

/// Tells every client the marketplaces as they now stand.
fn announce_marketplaces(state: &AppState) {
    match state.store.list_extension_marketplaces() {
        Ok(marketplaces) => state.broadcast(Event::ExtensionMarketplaceList {
            id: None,
            marketplaces,
        }),
        Err(err) => {
            tracing::warn!("could not list the plugin marketplaces to announce them: {err}")
        }
    }
}

/// Removes, off the caller's thread, the versions no unarchived session uses any more; called
/// where a live session is dropped and where a session is archived.
pub fn release_after_exit(state: &Arc<AppState>) {
    let Ok(runtime) = tokio::runtime::Handle::try_current() else {
        return;
    };
    let state = state.clone();
    runtime.spawn_blocking(move || remove_unused_versions(&state));
}

/// How often the automatic update's task wakes to see whether a run is due, and removes the
/// versions no unarchived session uses any more. Short against the period, as the period is
/// counted on the wall clock (see `coordinator::archive_cleanup`).
const CHECK_EVERY: std::time::Duration = std::time::Duration::from_secs(60 * 60);

/// How much wall-clock time passes between two automatic updates.
const UPDATE_EVERY_MILLIS: i64 = 24 * 60 * 60 * 1000;

/// Starts the task that brings the marketplace packages whose automatic updates are on up to
/// date: once now, then whenever a day of wall-clock time has passed since the last run; every
/// wake also removes the versions no unarchived session uses. It holds the state weakly, so a test
/// or a shutdown can release it.
pub fn spawn_automatic_updates(state: &Arc<AppState>) {
    let weak = Arc::downgrade(state);
    tokio::spawn(async move {
        let mut ticks = tokio::time::interval(CHECK_EVERY);
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut last_run = None;
        loop {
            ticks.tick().await;
            let Some(state) = weak.upgrade() else { return };
            let now = now_millis();
            let due = update_due(last_run, now, UPDATE_EVERY_MILLIS);
            if due {
                last_run = Some(now);
            }
            let run = on_own_thread("extension-automatic-update", move || {
                if due {
                    run_automatic_updates(&state);
                } else {
                    remove_unused_versions(&state);
                }
                Ok(())
            });
            if let Err(err) = run.await {
                tracing::warn!("the extensions' automatic update did not finish: {err:#}");
            }
        }
    });
}

/// Whether an automatic update is due at `now`. A clock set back past the last run counts as due.
fn update_due(last_run: Option<i64>, now: i64, every_millis: i64) -> bool {
    last_run.is_none_or(|last| !(last..last + every_millis).contains(&now))
}

#[cfg(test)]
mod tests;
