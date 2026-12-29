//! The client requests on the extension library (`crate::extensions`): importing a package (from a
//! folder, an archive or a git source, or the skills a source holds), listing the library, reading
//! a package's files, turning a package on or off and deleting a package. An import is copied into
//! the library, checked, then recorded; a delete removes the record and every stored version. Each
//! change tells every client the library as it now stands (`extension_list`).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use anyhow::{anyhow, Context, Result};

use crate::extensions::Staged;
use crate::host_tools::Pace;
use crate::protocol::{
    error_code, CodedError, Event, ExtensionKind, ExtensionOrigin, ExtensionPackage, ExtensionRule,
    ExtensionSessionKinds, ExtensionVersion,
};
use crate::state::AppState;
use crate::store::PluginPart;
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
/// (`docs/standards/daemon-processes-and-io.md`, "Blocking work and shutdown"), and answers its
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

/// Has a capture of the login shell's environment that differs from the one before it judge the
/// plugin servers' sign-ins against the new address their URLs settle to, and tell every client,
/// since what a listing marks follows the environment. Set once, at the daemon's start.
pub fn announce_environment_changes(state: &Arc<AppState>) {
    let state = state.clone();
    let runtime = tokio::runtime::Handle::current();
    crate::env_shell::on_capture_changed(move || {
        let state = state.clone();
        runtime.spawn_blocking(move || {
            if let Some(env) = last_captured_environment() {
                plugin_servers::recheck_addresses(
                    &state,
                    &env,
                    crate::protocol::AddressChangedThrough::Environment,
                );
            }
            announce(&state);
        });
    });
}

/// [`plugin_servers::recheck_addresses`] for a launch's environment; whether a sign-in changed.
pub(crate) fn plugin_servers_recheck(
    state: &AppState,
    env: &std::collections::HashMap<String, String>,
) -> bool {
    plugin_servers::recheck_addresses(
        state,
        env,
        crate::protocol::AddressChangedThrough::Environment,
    )
}

/// [`announce`] for a caller outside this module.
pub(crate) fn announce_now(state: &Arc<AppState>) {
    announce(state);
}

/// Records the configuration a listing can check for the session's library MCP servers.
pub fn record_overrides(
    state: &Arc<AppState>,
    session: &crate::protocol::Session,
    check: Option<crate::adapter::ServerOverrideCheck>,
) {
    let _accounts = state.lock_account_writes();
    if let Some(id) = session.account_id.as_deref() {
        // A resumed session can still use a directory its account used to point to.
        if !state.store.require_account(id).is_ok_and(|account| {
            session.config_dir.as_deref().is_some_and(|dir| {
                crate::hostfs::dir_key(dir) == crate::hostfs::dir_key(&account.config_dir)
            })
        }) {
            return;
        }
    }
    state.record_server_overrides(
        session.agent,
        session.account_id.clone(),
        session.project_id.clone(),
        check,
    );
}

/// Starts a retake of the login shell's environment in the background where the last capture is a
/// minute old or older, so that what a listing marks of it is not stale; the listing does not wait.
fn retake_environment_if_old() {
    #[cfg(not(test))]
    crate::env_shell::retake_if_old();
}

/// Answers `list_extensions`.
pub fn list(state: &Arc<AppState>, request_id: Option<String>) -> Result<Option<Event>> {
    Ok(Some(Event::ExtensionList {
        id: request_id,
        extensions: read_listing(state)?,
    }))
}

/// Reads the library and refreshes configuration-derived override status on a blocking thread.
pub(crate) fn read_listing(state: &AppState) -> Result<Vec<ExtensionPackage>> {
    retake_environment_if_old();
    state.refresh_server_overrides(|agent, check| {
        crate::adapter::provider(agent).overridden_servers(check)
    })?;
    Ok(served(state, state.store.list_extensions()?))
}

/// `extensions` as clients are served them: a connector's sign-in says whether it waits for the
/// browser (and which run), which only the daemon's memory knows.
pub(crate) fn served(state: &AppState, extensions: Vec<ExtensionPackage>) -> Vec<ExtensionPackage> {
    served_with(state, extensions, last_captured_environment().as_ref())
}

/// `package` as the reply to the request that recorded it: read again from the store, so that what
/// the store derives (a plugin's servers) is in it, then served as a listing's are.
pub(crate) fn replied(state: &AppState, package: ExtensionPackage) -> ExtensionPackage {
    let read = state
        .store
        .require_extension(&package.id)
        .unwrap_or(package);
    served(state, vec![read]).remove(0)
}

/// The login shell's environment as last captured, `None` while none was (and in a test, which
/// supplies its own to [`served_with`]).
fn last_captured_environment() -> Option<std::collections::HashMap<String, String>> {
    #[cfg(not(test))]
    return crate::env_shell::last_captured();
    #[cfg(test)]
    return None;
}

/// [`served`] with the environment the marks that follow it are judged against.
pub(crate) fn served_with(
    state: &AppState,
    mut extensions: Vec<ExtensionPackage>,
    env: Option<&std::collections::HashMap<String, String>>,
) -> Vec<ExtensionPackage> {
    for package in &mut extensions {
        if package.kind == ExtensionKind::Connector {
            package.connection = state.connection_check(&package.id);
        }
        if let Some(sign_in) = package.connector_sign_in.as_mut() {
            sign_in.waiting_run = state.connector_auth.waiting_run(&package.id);
        }
        for server in &mut package.plugin_servers {
            server.connection = state.connection_check(&crate::extensions::oauth::target_key(
                &package.id,
                Some(&server.name),
            ));
            if let Some(sign_in) = server.sign_in.as_mut() {
                sign_in.waiting_run =
                    state
                        .connector_auth
                        .waiting_run(&crate::extensions::oauth::target_key(
                            &package.id,
                            Some(&server.name),
                        ));
            }
        }
    }
    plugin_servers::mark(&mut extensions, env);
    // A connector wins over a plugin's server of its name, so only the connector says it was
    // overridden where there is one.
    let connectors: std::collections::HashSet<String> = extensions
        .iter()
        .filter(|package| package.kind == ExtensionKind::Connector)
        .map(|package| package.name.clone())
        .collect();
    let overridden = state.current_server_overrides();
    for package in &mut extensions {
        if package.kind == ExtensionKind::Connector {
            package.overridden_by = overridden.get(&package.name).cloned().unwrap_or_default();
        }
        for server in &mut package.plugin_servers {
            if !connectors.contains(&server.name) {
                server.overridden_by = overridden.get(&server.name).cloned().unwrap_or_default();
            }
        }
    }
    extensions
}

/// `import_extension`: imports the folder, zip archive or git source `path` as an imported
/// package, and answers with its record. `pace` is the one a person's request or an agent's tool
/// runs `git` at.
pub async fn import(
    state: &Arc<AppState>,
    request_id: Option<String>,
    path: String,
    pace: Pace,
) -> Result<Option<Event>> {
    let located = source::parse(&path, source::Forms::Package)?;
    let imported = {
        let state = state.clone();
        on_own_thread("extension-import", move || {
            import_located(&state, &located, pace)
        })
        .await?
    };
    let extension = replied(state, imported);
    auto_oauth::installed(state, &extension);
    Ok(Some(Event::ExtensionImported {
        id: request_id,
        extension,
    }))
}

/// Refuses, as `import_extension` would, a `path` that is no folder, archive or git source in any
/// form it takes, without reading anything: for an agent's tool to refuse before it asks.
pub(crate) fn require_package_source(path: &str) -> Result<()> {
    source::parse(path, source::Forms::Package).map(|_| ())
}

/// Imports what `located` names: a folder or archive where it is, a git source from its clone.
fn import_located(
    state: &Arc<AppState>,
    located: &source::Located,
    pace: Pace,
) -> Result<ExtensionPackage> {
    match located {
        source::Located::Path(path) => import_blocking(state, path, None, ExtensionOrigin::Import),
        source::Located::Git(_) => {
            let prepared = source::prepare(state, located, pace)?;
            import_blocking(
                state,
                &prepared.root,
                prepared.fallback_name.as_deref(),
                ExtensionOrigin::Import,
            )
        }
    }
}

/// Stages `source`, moves it into the library as a package of `origin` and records it, then
/// tells every client. A refusal at any step leaves nothing behind. A package with no name of its
/// own takes `fallback_name`, where given, in place of its folder's.
fn import_blocking(
    state: &Arc<AppState>,
    source: &Path,
    fallback_name: Option<&str>,
    origin: ExtensionOrigin,
) -> Result<ExtensionPackage> {
    let staged = state.extensions.stage_named(source, fallback_name)?;
    let _writes = lock_library_writes();
    let package = install_staged(state, staged, origin)?;
    give_default_rules(state, &package.id);
    announce(state);
    Ok(package)
}

/// Refuses, with `extension_name_taken`, a package of `origin` named as `manifest` says where the
/// library holds one. The caller holds [`LIBRARY_WRITES`] where it acts on the answer.
fn refuse_name_taken(
    state: &AppState,
    origin: ExtensionOrigin,
    manifest: &crate::extensions::Manifest,
) -> Result<()> {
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
            &[("name", &manifest.name), ("kind", manifest.kind.as_str())],
        ));
    }
    Ok(())
}

/// Moves `staged` into the library as a package of `origin` and records it, without its rules or
/// telling clients (the caller does, once). The caller holds [`LIBRARY_WRITES`]. A refusal leaves
/// nothing behind.
fn install_staged(
    state: &Arc<AppState>,
    staged: Staged,
    origin: ExtensionOrigin,
) -> Result<ExtensionPackage> {
    let library = &state.extensions;
    let manifest = staged.manifest().clone();
    refuse_name_taken(state, origin, &manifest)?;
    refuse_once_stop_asked(state)?;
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
        servers: manifest.servers,
        version: manifest.version.clone(),
        auto_update: false,
        enabled: true,
        disabled_skills: Vec::new(),
        disabled_servers: Vec::new(),
        created_at: now,
        current_version: version_id.clone(),
        connector: None,
        versions: vec![ExtensionVersion {
            id: version_id,
            version: manifest.version,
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
        library.discard(&dir);
        return Err(err.into());
    }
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

/// `delete_extension`: removes the package's record and every stored version, and a connector's
/// secrets from the credential store. A built-in package is refused with `extension_built_in`.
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
    let secrets = state.store.connector_secret_references(extension)?;
    let signed_in = state.store.connector_sign_in(extension)?;
    let plugin_items = state.store.plugin_credential_references(extension)?;
    let removal = state.extensions.begin_removal(&dirs)?;
    match state.store.delete_extension(extension) {
        Ok(_) => removal.finish(),
        Err(err) => {
            removal.put_back();
            return Err(err.into());
        }
    }
    // A connector's secrets go with it, once no record refers to them.
    state.secrets.remove_all(
        secrets
            .into_iter()
            .map(|entry| entry.reference)
            .chain(signed_in.map(|(reference, _)| reference))
            .chain(plugin_items),
    );
    forget_connections(state, &package);
    announce(state);
    Ok(())
}

/// Ends the sign-ins waiting for the deleted `package`'s MCP servers and drops what the daemon
/// holds of its connections. The caller holds [`LIBRARY_WRITES`], under which a sign-in that comes
/// back is recorded, so none is recorded for a package that is gone.
fn forget_connections(state: &AppState, package: &ExtensionPackage) {
    for server in &package.servers {
        let target = crate::extensions::oauth::target_key(&package.id, Some(server));
        state.connector_auth.cancel_waiting(&target);
        state.connector_auth.forget_sessions(&target);
        state.forget_connection_check(&target);
    }
    state.connector_auth.cancel_waiting(&package.id);
    state.connector_auth.forget_sessions(&package.id);
    state.forget_connection_check(&crate::extensions::oauth::target_key(&package.id, None));
}

/// `set_extension_enabled`: turns the package on or off, or with `skill` that one skill of a
/// plugin. A package that is off, or a skill that is, reaches no session started or restarted from
/// then on.
pub async fn set_enabled(
    state: &Arc<AppState>,
    extension: String,
    part: Option<(PluginPart, String)>,
    enabled: bool,
) -> Result<()> {
    let state = state.clone();
    tokio::task::spawn_blocking(move || set_enabled_blocking(&state, &extension, part, enabled))
        .await?
}

/// The part of a plugin a `set_extension_enabled` request names: its `skill` or its `server`, or
/// none for the package as a whole. Refused with `unreadable_request` where it names both.
pub(crate) fn plugin_part(
    skill: Option<String>,
    server: Option<String>,
) -> Result<Option<(PluginPart, String)>> {
    match (skill, server) {
        (Some(_), Some(_)) => Err(CodedError::raised(
            error_code::UNREADABLE_REQUEST,
            "`set_extension_enabled` names a skill or a server, not both",
            &[],
        )),
        (Some(skill), None) => Ok(Some((PluginPart::Skill, skill))),
        (None, Some(server)) => Ok(Some((PluginPart::Server, server))),
        (None, None) => Ok(None),
    }
}

fn set_enabled_blocking(
    state: &Arc<AppState>,
    extension: &str,
    part: Option<(PluginPart, String)>,
    enabled: bool,
) -> Result<()> {
    let _writes = lock_library_writes();
    let package = state.store.require_extension(extension)?;
    match part {
        None => state.store.set_extension_enabled(extension, enabled)?,
        Some((part, name)) => {
            match part {
                PluginPart::Skill => require_toggleable_skill(&package, &name, enabled)?,
                PluginPart::Server => require_toggleable_server(&package, &name, enabled)?,
            }
            state
                .store
                .set_plugin_part_enabled(extension, part, &name, enabled)?
        }
    };
    announce(state);
    Ok(())
}

/// The one rule a package that is imported or installed is first given: every workspace's workspace and
/// project sessions, of every agent, the rule the "all" choices of the rules dialog make. A call
/// that names rules of its own replaces it, and an update keeps whatever rules the package has.
pub(crate) fn default_rules() -> Vec<ExtensionRule> {
    vec![ExtensionRule {
        workspace_ids: None,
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

/// Refuses turning the MCP server `server` of `package` on or off (`enabled`) unless `package` is
/// a plugin whose current version declares it; turning on a name the version no longer declares
/// is let through where the package's list still carries it from an earlier version.
pub(crate) fn require_toggleable_server(
    package: &ExtensionPackage,
    server: &str,
    enabled: bool,
) -> Result<()> {
    let held =
        package.kind == ExtensionKind::Plugin && package.servers.iter().any(|held| held == server);
    let listed = package.disabled_servers.iter().any(|name| name == server);
    if held || (enabled && listed) {
        return Ok(());
    }
    Err(CodedError::raised(
        error_code::UNKNOWN_EXTENSION,
        format!(
            "the package `{}` is not a plugin with an MCP server `{server}`",
            package.id
        ),
        &[("extension", package.id.as_str())],
    ))
}

/// The directory of the current version of the package `extension`. A connector, which has no
/// files, is refused with `unknown_extension`.
fn current_dir(state: &Arc<AppState>, extension: &str) -> Result<PathBuf> {
    let package = state.store.require_extension(extension)?;
    if package.kind == ExtensionKind::Connector {
        return Err(CodedError::raised(
            error_code::UNKNOWN_EXTENSION,
            format!("the package `{extension}` is a connector, which has no files"),
            &[("extension", extension)],
        ));
    }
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
            extensions: served(state, extensions),
        }),
        Err(err) => tracing::warn!("could not list the extension library to announce it: {err}"),
    }
}

/// [`announce`] off the async threads: it reads the whole library from the store.
pub(crate) async fn announce_off_thread(state: &Arc<AppState>) {
    let state = state.clone();
    if let Err(err) = tokio::task::spawn_blocking(move || {
        let _writes = lock_library_writes();
        announce(&state);
    })
    .await
    {
        tracing::warn!("announcing the extension library failed: {err}");
    }
}

mod auto_oauth;
pub mod built_in;
mod connection_test;
mod connectors;
pub use crate::extensions::mcp_json::{parse_mcp_json_servers, McpJsonServer};
pub(crate) use connectors::clean_up::EXCEPTION as CONNECTOR_SECRETS_EXCEPTION;
pub(crate) use connectors::create_imported as create_imported_connector;
pub use connectors::forward::forward as forward_to_connector;
pub use connectors::sign_in::{
    cancel as cancel_connector_sign_in, confirm_browser_open as confirm_connector_sign_in_open,
    sign_in as sign_in_connector, sign_out as sign_out_connector,
    submit_callback as submit_connector_sign_in_callback,
};
pub(crate) use connectors::sign_in::{sign_in_package, OPEN_BROWSER_WAIT, SIGN_IN_WAIT};
pub(crate) use connectors::{
    checked_description as checked_connector_description, checked_name as checked_connector_name,
    checked_server as checked_connector_server,
};
pub use connectors::{create as create_connector, parse_mcp_json, update as update_connector};
pub(crate) mod plugin_servers;
pub use connection_test::{
    spawn_start_tests as spawn_start_connection_tests, test as test_connector_now, test_connector,
};
pub(crate) use plugin_servers::{
    check as check_plugin_server_change, require_server as plugin_server_definition,
};
pub use plugin_servers::{read_missing_definitions, update as update_plugin_server};
mod marketplaces;
mod skills;
mod source;
use marketplaces::remove_unused_versions;
pub use marketplaces::{
    add as add_marketplace, check_updates, install as install_plugin, install_update,
    list as list_marketplaces, list_plugins, refresh as refresh_marketplace, release_after_exit,
    remove as remove_marketplace, remove_with_plugins as remove_marketplace_with_plugins,
    set_auto_update, spawn_automatic_updates,
};
pub use skills::{import as import_skills, inspect as inspect_source};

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
        &session.workspace_id,
        session.kind,
        session.agent,
    )?)
}

/// Lets the adopted launch of `session`, whose MCP token is `token`, forward to the connectors its
/// rules give a launch now: what it was given at its start is not kept across a restart of the
/// daemon, so a connector assigned or turned off since is read as it stands. Unlike a launch's own
/// grant, it does not follow what the agent's provider takes or whether a secret can be read: it
/// grants every connector the rules give, as the launch it stands in for may have been given any
/// of them.
pub(crate) fn grant_adopted_connectors(
    state: &AppState,
    session: &crate::protocol::Session,
    token: &str,
) {
    let resolved = match state.store.resolve_extensions(
        &session.workspace_id,
        session.kind,
        session.agent,
    ) {
        Ok(resolved) => resolved,
        Err(err) => {
            tracing::warn!(session = %session.id, "could not resolve the connectors of an adopted launch: {err}");
            return;
        }
    };
    state.connector_auth.grant(
        token,
        resolved.into_iter().flat_map(|package| {
            // A connector, or each MCP server of a plugin that Octoboard signs in to.
            let servers: Vec<String> = package
                .plugin_servers
                .iter()
                .filter(|(_, given)| given.oauth.is_some())
                .map(|(name, _)| crate::extensions::oauth::target_key(&package.id, Some(name)))
                .collect();
            let connector = package.connector.is_some().then_some(package.id);
            connector.into_iter().chain(servers)
        }),
        |token| state.session_for_mcp_token(token).is_some(),
    );
}

#[cfg(test)]
mod tests;
