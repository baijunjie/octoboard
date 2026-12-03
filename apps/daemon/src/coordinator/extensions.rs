//! The client requests on the extension library (`crate::extensions`): importing a package,
//! listing the library, reading a package's files, turning a package on or off and deleting a
//! package. An import is copied into the library, checked, then recorded; a delete removes the
//! record and every stored version. Each change tells every client the library as it now stands
//! (`extension_list`).

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use anyhow::{anyhow, Context, Result};

use crate::protocol::{
    error_code, CodedError, Event, ExtensionKind, ExtensionOrigin, ExtensionPackage, ExtensionRule,
    ExtensionSessionKinds, ExtensionVersion,
};
use crate::state::AppState;
use crate::time::now_millis;

/// Held across a change to the library, its files and its records together, so that two imports
/// of one name, or an import and a delete, never interleave, and clients hear of the changes in
/// the order they were made.
static LIBRARY_WRITES: Mutex<()> = Mutex::new(());

/// Takes [`LIBRARY_WRITES`]: on a blocking thread only, as it is held across file system work.
pub(super) fn lock_library_writes() -> std::sync::MutexGuard<'static, ()> {
    LIBRARY_WRITES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Runs `work`, which can run for minutes (a git clone), on a thread of its own rather than the
/// runtime's blocking pool, so that a stop or planned restart does not wait for it
/// (`docs/conventions/daemon-processes-and-io.md`, "Blocking work and shutdown"), and answers its
/// result. Fails where the thread cannot be started or ends without one (a panic).
async fn on_own_thread<T: Send + 'static>(
    name: &str,
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    let (done, result) = tokio::sync::oneshot::channel();
    std::thread::Builder::new()
        .name(name.to_owned())
        .spawn(move || {
            let _ = done.send(work());
        })
        .with_context(|| format!("starting the thread `{name}`"))?;
    result
        .await
        .map_err(|_| anyhow!("the thread `{name}` ended without a result"))?
}

/// Refuses, with `daemon_shutting_down`, a step that cannot be undone once a stop is asked for:
/// the thread it runs on is not waited for, and cut short it would leave the library half changed.
fn refuse_once_stop_asked(state: &AppState) -> Result<()> {
    if state.stop_asked() {
        return Err(crate::state::shutting_down_refusal());
    }
    Ok(())
}

/// Answers `list_extensions`.
pub fn list(state: &Arc<AppState>, request_id: Option<String>) -> Result<Option<Event>> {
    Ok(Some(Event::ExtensionList {
        id: request_id,
        extensions: state.store.list_extensions()?,
    }))
}

/// `import_extension`: imports the folder or zip archive `path` as an imported package, and
/// answers with its record.
pub async fn import(
    state: &Arc<AppState>,
    request_id: Option<String>,
    path: String,
) -> Result<Option<Event>> {
    let source = super::validate::absolute_path(&path)?;
    let imported = {
        let state = state.clone();
        tokio::task::spawn_blocking(move || {
            import_blocking(&state, source, ExtensionOrigin::Import)
        })
        .await??
    };
    Ok(Some(Event::ExtensionImported {
        id: request_id,
        extension: imported,
    }))
}

/// Stages `source`, moves it into the library as a package of `origin` and records it, then
/// tells every client. A refusal at any step leaves nothing behind.
fn import_blocking(
    state: &Arc<AppState>,
    source: PathBuf,
    origin: ExtensionOrigin,
) -> Result<ExtensionPackage> {
    let library = &state.extensions;
    let staged = library.stage(&source)?;
    let manifest = staged.manifest().clone();
    let _writes = lock_library_writes();
    if state
        .store
        .extension_named(origin, None, &manifest.name)?
        .is_some()
    {
        return Err(crate::protocol::CodedError::raised(
            crate::protocol::error_code::EXTENSION_NAME_TAKEN,
            format!(
                "the extension library already holds a package named {}",
                manifest.name
            ),
            &[("name", &manifest.name)],
        ));
    }
    let dir = library.install(staged, origin)?;
    let now = now_millis();
    let version_id = uuid::Uuid::new_v4().to_string();
    let package = ExtensionPackage {
        id: uuid::Uuid::new_v4().to_string(),
        kind: manifest.kind,
        origin,
        name: manifest.name,
        description: manifest.description,
        skills: manifest.skills,
        version: manifest.version.clone(),
        auto_update: false,
        enabled: true,
        disabled_skills: Vec::new(),
        created_at: now,
        current_version: version_id.clone(),
        versions: vec![ExtensionVersion {
            id: version_id,
            version: manifest.version,
            path: dir.to_string_lossy().into_owned(),
            installed_at: now,
        }],
        marketplace: None,
        marketplace_name: None,
    };
    if let Err(err) = state.store.insert_extension(&package) {
        library.discard(&dir);
        return Err(err.into());
    }
    give_default_rules(state, &package.id);
    announce(state);
    Ok(package)
}

/// Answers `list_extension_files` with the file tree of the package's current version.
pub async fn list_files(
    state: &Arc<AppState>,
    request_id: Option<String>,
    extension: String,
) -> Result<Option<Event>> {
    let root = current_dir(state, &extension)?;
    let files = tokio::task::spawn_blocking(move || crate::extensions::list_files(&root)).await??;
    Ok(Some(Event::ExtensionFiles {
        id: request_id,
        extension,
        files,
    }))
}

/// Answers `read_extension_file` with one file of the package's current version.
pub async fn read_file(
    state: &Arc<AppState>,
    request_id: Option<String>,
    extension: String,
    path: String,
) -> Result<Option<Event>> {
    let root = current_dir(state, &extension)?;
    let file =
        tokio::task::spawn_blocking(move || crate::extensions::read_file(&root, &path)).await??;
    Ok(Some(Event::ExtensionFileRead {
        id: request_id,
        extension,
        file,
    }))
}

/// Refuses deleting a built-in package with `extension_built_in`: `delete` checks it, and so does
/// the agent's tool before it asks the user to approve a deletion that could never be carried out.
pub fn refuse_deleting_built_in(package: &ExtensionPackage) -> Result<()> {
    if package.origin == ExtensionOrigin::BuiltIn {
        return Err(crate::protocol::CodedError::raised(
            crate::protocol::error_code::EXTENSION_BUILT_IN,
            format!(
                "{} is built into Octoboard and cannot be deleted; to stop it reaching sessions, \
                 turn it off (`set_extension_enabled`)",
                package.name
            ),
            &[("name", &package.name)],
        ));
    }
    Ok(())
}

/// `delete_extension`: removes the package's record and every stored version. A built-in package
/// is refused with `extension_built_in`.
pub async fn delete(state: &Arc<AppState>, extension: String) -> Result<()> {
    let state = state.clone();
    tokio::task::spawn_blocking(move || delete_blocking(&state, &extension)).await?
}

fn delete_blocking(state: &Arc<AppState>, extension: &str) -> Result<()> {
    let _writes = lock_library_writes();
    let package = state.store.require_extension(extension)?;
    refuse_deleting_built_in(&package)?;
    let dirs: Vec<PathBuf> = package
        .versions
        .iter()
        .map(|version| PathBuf::from(&version.path))
        .collect();
    let removal = state.extensions.begin_removal(&dirs)?;
    match state.store.delete_extension(extension) {
        Ok(_) => removal.finish(),
        Err(err) => {
            removal.put_back();
            return Err(err.into());
        }
    }
    announce(state);
    Ok(())
}

/// `set_extension_enabled`: turns the package on or off, or with `skill` that one skill of a
/// plugin. A package that is off, or a skill that is, reaches no session started or restarted from
/// then on.
pub async fn set_enabled(
    state: &Arc<AppState>,
    extension: String,
    skill: Option<String>,
    enabled: bool,
) -> Result<()> {
    let state = state.clone();
    tokio::task::spawn_blocking(move || {
        set_enabled_blocking(&state, &extension, skill.as_deref(), enabled)
    })
    .await?
}

fn set_enabled_blocking(
    state: &Arc<AppState>,
    extension: &str,
    skill: Option<&str>,
    enabled: bool,
) -> Result<()> {
    let _writes = lock_library_writes();
    let package = state.store.require_extension(extension)?;
    match skill {
        None => state.store.set_extension_enabled(extension, enabled)?,
        Some(skill) => {
            require_toggleable_skill(&package, skill, enabled)?;
            state
                .store
                .set_extension_skill_enabled(extension, skill, enabled)?
        }
    };
    announce(state);
    Ok(())
}

/// The one rule a package that is imported or installed is first given: every console's console and
/// project sessions, of every agent, the rule the "all" choices of the rules dialog make. A call
/// that names rules of its own replaces it, and an update keeps whatever rules the package has.
pub(crate) fn default_rules() -> Vec<ExtensionRule> {
    vec![ExtensionRule {
        console_id: None,
        session_kinds: ExtensionSessionKinds::Both,
        agents: None,
    }]
}

/// Gives the package just recorded as `package_id` its default rules ([`default_rules`]). A failure
/// is logged and leaves the package recorded without rules, as an import or install without any.
pub(crate) fn give_default_rules(state: &Arc<AppState>, package_id: &str) {
    if let Err(err) = state
        .store
        .set_extension_rules(package_id, &default_rules())
    {
        tracing::warn!(
            package = package_id,
            "could not give a new package its default rules: {err:#}"
        );
    }
}

/// Refuses turning the skill `skill` of `package` on or off (`enabled`) unless `package` is a
/// plugin whose current version holds it; turning on a name the version no longer holds is let
/// through where the package's list still carries it from an earlier version.
pub(crate) fn require_toggleable_skill(
    package: &ExtensionPackage,
    skill: &str,
    enabled: bool,
) -> Result<()> {
    let held = package.kind == ExtensionKind::Plugin
        && package.skills.iter().any(|held| held.name == skill);
    let listed = package.disabled_skills.iter().any(|name| name == skill);
    if held || (enabled && listed) {
        return Ok(());
    }
    Err(CodedError::raised(
        error_code::UNKNOWN_EXTENSION,
        format!(
            "the package `{}` is not a plugin with a skill `{skill}`; a skill is turned on or \
             off by a name `list_extensions` shows in a plugin's `skills`",
            package.id
        ),
        &[("extension", package.id.as_str())],
    ))
}

/// The directory of the current version of the package `extension`.
fn current_dir(state: &Arc<AppState>, extension: &str) -> Result<PathBuf> {
    let package = state.store.require_extension(extension)?;
    package
        .versions
        .iter()
        .find(|version| version.id == package.current_version)
        .map(|version| PathBuf::from(&version.path))
        .ok_or_else(|| crate::store::unknown_extension(extension))
}

/// Tells every client the library as it now stands.
fn announce(state: &Arc<AppState>) {
    match state.store.list_extensions() {
        Ok(extensions) => state.broadcast(Event::ExtensionList {
            id: None,
            extensions,
        }),
        Err(err) => tracing::warn!("could not list the extension library to announce it: {err}"),
    }
}

pub mod built_in;
mod marketplaces;
use marketplaces::remove_unused_versions;
pub use marketplaces::{
    add as add_marketplace, check_updates, install as install_plugin, install_update,
    list as list_marketplaces, list_plugins, refresh as refresh_marketplace, release_after_exit,
    remove as remove_marketplace, set_auto_update, spawn_automatic_updates,
};

/// The packages the launch of `session` is given (`Store::resolve_extensions`), recorded as the
/// session's in place of what an earlier launch of it was given, in one store transaction, so that
/// a version resolved here is never removed before it is recorded and kept while the session runs.
/// Called by every launch that hands packages to a session, before the agent starts; a launch
/// given nothing records that too, letting go of an earlier launch's.
pub fn resolve_for_launch(
    state: &AppState,
    session: &crate::protocol::Session,
) -> Result<Vec<crate::store::ResolvedExtension>> {
    Ok(state.store.resolve_and_record_extensions(
        &session.id,
        &session.console_id,
        session.kind,
        session.agent,
    )?)
}

#[cfg(test)]
mod tests;
