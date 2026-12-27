//! Configuring a plugin's MCP servers (`update_plugin_server`) and what depends on it: the
//! definitions read when a version is stored, what a new current version does to what the user gave
//! a server, and the marks a listing carries that follow the login shell's environment (see
//! `crate::extensions::plugin_servers` for the pure parts).
//!
//! A secret is kept in the credential store or secrets file as a connector's is
//! (`connectors::keep_values`): a new item before the record that refers to it, an item nothing
//! refers to any more removed after.

use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::Arc;

use anyhow::Result;

use super::connectors::sign_in::Subject;
use super::connectors::{
    check_entries, checked_oauth_client, invalid, is_header_name, keep_values, plan_entries,
};
use super::{announce, lock_library_writes};
use crate::extensions::plugin_servers as pure;
use crate::protocol::{
    error_code, AddressChangedThrough, CodedError, ConnectorOAuth, ConnectorOAuthInput,
    ConnectorSecretField, ConnectorServer, ConnectorSignInOutcome, ConnectorSignInState,
    ConnectorTransport, ConnectorValue, ConnectorValueInput, ExtensionKind, ExtensionPackage,
    PluginServerPlace,
};
use crate::state::AppState;
use crate::store::{ConnectorSecretReference, PluginServerChange, PluginServerGiven};

/// The definitions of the MCP servers the plugin version stored in `dir` declares, by name.
pub(crate) fn definitions(dir: &Path) -> BTreeMap<String, ConnectorServer> {
    pure::definitions(dir)
}

/// What follows another version of the plugin `package` becoming current: the items of the
/// credential store or secrets file the store removed with what the version left no place for
/// (`removed`, `None` where the package was not there) go from the store, a sign-in waiting for the
/// browser of a server the version left no sign-in for ends, and the sign-ins of the servers whose
/// address the version moved expire.
pub(crate) fn after_version_change(state: &AppState, package: &str, removed: Option<Vec<String>>) {
    settle_version_change(state, package, removed, super::last_captured_environment());
}

/// [`after_version_change`] against the environment `env` as last captured, `None` while none was,
/// which leaves the addresses unchecked.
fn settle_version_change(
    state: &AppState,
    package: &str,
    removed: Option<Vec<String>>,
    env: Option<HashMap<String, String>>,
) {
    state.secrets.remove_all(removed.unwrap_or_default());
    cancel_waiting_without_oauth(state, package);
    if let Some(env) = env {
        recheck_addresses(state, &env, AddressChangedThrough::Update);
    }
}

/// Ends the sign-in waiting for the browser of each server of the plugin `package` that is no
/// longer declared or no longer given a sign-in.
fn cancel_waiting_without_oauth(state: &AppState, package: &str) {
    for (server, _) in state.connector_auth.waiting_servers(package) {
        let signs_in = state
            .store
            .require_extension(package)
            .is_ok_and(|package| package.servers.contains(&server))
            && state
                .store
                .plugin_server_given(package, &server)
                .ok()
                .flatten()
                .is_some_and(|given| given.oauth.is_some());
        if !signs_in {
            cancel_waiting(state, package, &server);
        }
    }
}

/// Ends the plugin `package`'s server `server`'s sign-in that waits for the browser, as a
/// cancelled one, and tells every client; whether one waited. The caller announces the library.
pub(crate) fn cancel_waiting(state: &AppState, package: &str, server: &str) -> bool {
    let subject = Subject::new(package, Some(server.to_string()));
    let Some(run) = state.connector_auth.cancel_waiting(&subject.key()) else {
        return false;
    };
    state.broadcast(subject.ended(run, ConnectorSignInOutcome::Cancelled, None));
    true
}

/// Reads the definitions of the versions an earlier build stored without them, from their
/// directories, at the daemon's start. A version whose files cannot be read keeps none.
pub fn read_missing_definitions(state: &AppState) {
    let versions = match state.store.versions_without_server_definitions() {
        Ok(versions) => versions,
        Err(err) => {
            tracing::warn!("could not list the plugin versions to read the servers of: {err:#}");
            return;
        }
    };
    for (version, path) in versions {
        let found = definitions(Path::new(&path));
        if found.is_empty() {
            continue;
        }
        if let Err(err) = state.store.set_version_server_definitions(&version, &found) {
            tracing::warn!(%version, "could not record a plugin version's servers: {err:#}");
        }
    }
}

/// `extensions` as a listing carries them with what depends on the login shell's environment as
/// `env` holds it (`None` while nothing was captured): each plugin server's `named_variables` and
/// `missing_variables`, and each connector's `connector_missing_variables`. The names a definition
/// names do not depend on the environment and are filled in either way.
pub(crate) fn mark(extensions: &mut [ExtensionPackage], env: Option<&HashMap<String, String>>) {
    for package in extensions {
        match package.kind {
            ExtensionKind::Plugin => {
                for server in &mut package.plugin_servers {
                    let Some(definition) = &server.definition else {
                        continue;
                    };
                    server.named_variables = pure::named_variables(definition);
                    server.missing_variables = env
                        .map(|env| {
                            pure::missing_variables(
                                definition,
                                &pure::Values {
                                    variables: server.variables.clone(),
                                    env: server.env.clone(),
                                    headers: server.headers.clone(),
                                },
                                env,
                            )
                        })
                        .unwrap_or_default();
                }
            }
            ExtensionKind::Connector => {
                let (Some(env), Some(connector)) = (env, &package.connector) else {
                    continue;
                };
                let entries = match connector {
                    ConnectorServer::Local { env, .. } => env,
                    ConnectorServer::Remote { headers, .. } => headers,
                };
                let mut missing = std::collections::BTreeSet::new();
                for value in entries.values() {
                    if let ConnectorValue::Env { text } = value {
                        for (name, default) in pure::references(text) {
                            if !default && !env.contains_key(&name) {
                                missing.insert(name);
                            }
                        }
                    }
                }
                package.connector_missing_variables = missing.into_iter().collect();
            }
            ExtensionKind::Skill => {}
        }
    }
}

/// `update_plugin_server`: configures the MCP server `server` of the plugin `extension`, each of
/// `variables`, `env`, `headers` and `oauth` left alone where `None`, taken back by `Some(None)` (or
/// an empty map), and tells every client; refused with `plugin_server_changed` where
/// `base_revision` is not the server's revision.
#[allow(clippy::too_many_arguments)]
pub async fn update(
    state: &Arc<AppState>,
    extension: String,
    server: String,
    variables: Option<Option<BTreeMap<String, ConnectorValueInput>>>,
    env: Option<Option<BTreeMap<String, ConnectorValueInput>>>,
    headers: Option<Option<BTreeMap<String, ConnectorValueInput>>>,
    oauth: Option<Option<ConnectorOAuthInput>>,
    base_revision: Option<i64>,
) -> Result<()> {
    let state = state.clone();
    let given = Given {
        variables,
        env,
        headers,
        oauth,
    };
    tokio::task::spawn_blocking(move || {
        update_blocking(&state, &extension, &server, given, base_revision)
    })
    .await?
}

/// What an `update_plugin_server` request carries.
pub(crate) struct Given {
    pub variables: Option<Option<BTreeMap<String, ConnectorValueInput>>>,
    pub env: Option<Option<BTreeMap<String, ConnectorValueInput>>>,
    pub headers: Option<Option<BTreeMap<String, ConnectorValueInput>>>,
    pub oauth: Option<Option<ConnectorOAuthInput>>,
}

/// The plugin `extension`'s server `server`'s definition, refused with `unknown_extension` for a
/// package that is no plugin declaring `server`.
pub(crate) fn require_server(
    package: &ExtensionPackage,
    server: &str,
) -> Result<Option<ConnectorServer>> {
    let declared =
        package.kind == ExtensionKind::Plugin && package.servers.iter().any(|name| name == server);
    if !declared {
        return Err(CodedError::raised(
            error_code::UNKNOWN_EXTENSION,
            format!(
                "the package `{}` is not a plugin with an MCP server `{server}`",
                package.id
            ),
            &[("extension", package.id.as_str())],
        ));
    }
    Ok(package
        .plugin_servers
        .iter()
        .find(|entry| entry.name == server)
        .and_then(|entry| entry.definition.clone()))
}

/// Checks the parts of an `update_plugin_server` against the server's `definition` as it refuses
/// them: `connector_invalid` with the offending `field`.
pub(crate) fn check(
    definition: Option<&ConnectorServer>,
    variables: &Option<Option<BTreeMap<String, ConnectorValueInput>>>,
    env: &Option<Option<BTreeMap<String, ConnectorValueInput>>>,
    headers: &Option<Option<BTreeMap<String, ConnectorValueInput>>>,
    oauth: &Option<Option<ConnectorOAuthInput>>,
) -> Result<()> {
    if let Some(Some(variables)) = variables {
        check_entries("variables", variables, pure::is_variable_name)?;
        for value in variables.values() {
            if matches!(value, ConnectorValueInput::Env { .. }) {
                return Err(invalid(
                    "variables",
                    "takes a variable's value as plain text or a secret, not a reference",
                ));
            }
        }
        // A variable a URL or a request header names ends up in an HTTP request, which a control
        // character would split or break.
        let named = definition.map(pure::named_variables).unwrap_or_default();
        for (name, value) in variables {
            let (ConnectorValueInput::Plain { text }
            | ConnectorValueInput::Secret {
                value: Some(text), ..
            }) = value
            else {
                continue;
            };
            let in_request = named.iter().any(|variable| {
                &variable.name == name
                    && variable.places.iter().any(|place| {
                        matches!(place, PluginServerPlace::Url | PluginServerPlace::Headers)
                    })
            });
            if in_request && super::connectors::has_control_character(text) {
                return Err(invalid(
                    "variables",
                    &format!(
                        "the value of `{name}` holds a control character, which a URL or a \
                         request header may not hold"
                    ),
                ));
            }
        }
    }
    if let Some(Some(env)) = env {
        check_entries("env", env, pure::is_variable_name)?;
        if matches!(definition, Some(ConnectorServer::Remote { .. })) && !env.is_empty() {
            return Err(invalid(
                "env",
                "is for a local server, and this one is remote",
            ));
        }
    }
    if let Some(Some(headers)) = headers {
        check_entries("headers", headers, is_header_name)?;
        let mut seen = std::collections::BTreeSet::new();
        for name in headers.keys() {
            if !seen.insert(name.to_ascii_lowercase()) {
                return Err(invalid(
                    "headers",
                    &format!("has the name `{name}` twice, without regard to case"),
                ));
            }
        }
        if matches!(definition, Some(ConnectorServer::Local { .. })) && !headers.is_empty() {
            return Err(invalid(
                "headers",
                "is for a remote server, and this one is local",
            ));
        }
    }
    if let Some(Some(_)) = oauth {
        match definition {
            Some(ConnectorServer::Remote {
                url,
                transport: ConnectorTransport::StreamableHttp,
                ..
            }) => {
                // A URL naming a variable is held to the endpoint rule once settled, at sign-in.
                if pure::references(url).is_empty() {
                    if let Err(reason) = crate::extensions::oauth::check_endpoint(url) {
                        return Err(invalid("oauth", &format!("cannot be used: {reason}")));
                    }
                }
            }
            Some(ConnectorServer::Remote { .. }) => {
                return Err(invalid(
                    "oauth",
                    "is for a server over streamable HTTP only, not over SSE",
                ))
            }
            Some(ConnectorServer::Local { .. }) => {
                return Err(invalid(
                    "oauth",
                    "is for a remote server, and this one is local",
                ))
            }
            None => {
                return Err(invalid(
                    "oauth",
                    "cannot be given to a server with no definition",
                ))
            }
        }
    }
    Ok(())
}

/// How the address a plugin server's URL settles to now compares with the one a sign-in is for.
#[derive(Debug, PartialEq, Eq)]
enum Address {
    Same,
    Moved,
    /// One of them is not known (the URL cannot be settled now: a variable nothing fills, a secret
    /// the credential store or secrets file does not give), so the sign-in is judged by neither.
    Unknown,
}

/// Compares the digests of the address the URL settles to now and of the one the sign-in is for.
fn compare(now: Option<&str>, then: Option<&str>) -> Address {
    match (now, then) {
        (Some(now), Some(then)) if now == then => Address::Same,
        (Some(_), Some(_)) => Address::Moved,
        _ => Address::Unknown,
    }
}

/// Judges the sign-ins of the plugin servers against the address their URLs settle to in `env`
/// (the login shell's environment), which `through` moved: a signed-in server whose URL settles to
/// another address has its tokens removed and its sign-in expired, and a sign-in waiting for the
/// browser for another address ends as cancelled. A URL that cannot be settled decides nothing
/// (the sign-in stays as it is), as a launch on a fallback environment does. Returns whether any
/// sign-in changed.
pub(crate) fn recheck_addresses(
    state: &AppState,
    env: &HashMap<String, String>,
    through: AddressChangedThrough,
) -> bool {
    let Ok(packages) = state.store.list_extensions() else {
        return false;
    };
    let mut changed = false;
    for package in packages {
        let waiting = state.connector_auth.waiting_servers(&package.id);
        for server in &package.plugin_servers {
            let Some(definition) = &server.definition else {
                continue;
            };
            let signed_in = server
                .sign_in
                .as_ref()
                .is_some_and(|sign_in| sign_in.state == ConnectorSignInState::SignedIn);
            let waiting_for = waiting.iter().find(|(name, _)| name == &server.name);
            if !signed_in && waiting_for.is_none() {
                continue;
            }
            let now = super::connectors::sign_in::settled_address(
                state,
                &package.id,
                &server.name,
                definition,
                env,
            )
            .ok()
            .map(|url| pure::address_digest(&url));
            if signed_in {
                changed |= expire_if_moved(state, &package, &server.name, now.as_deref(), through);
            }
            if let Some((_, Some(address))) = waiting_for {
                let then = pure::address_digest(address);
                if compare(now.as_deref(), Some(&then)) == Address::Moved {
                    changed |= cancel_waiting(state, &package.id, &server.name);
                }
            }
        }
    }
    changed
}

/// Expires the signed-in sign-in of the plugin server `server` if the address it is for is not the
/// one with the digest `now`; whether it did.
fn expire_if_moved(
    state: &AppState,
    package: &ExtensionPackage,
    server: &str,
    now: Option<&str>,
    through: AddressChangedThrough,
) -> bool {
    let Ok(Some(record)) = state.store.plugin_server_sign_in(&package.id, server) else {
        return false;
    };
    if compare(now, record.address_digest.as_deref()) != Address::Moved {
        return false;
    }
    match state
        .store
        .expire_plugin_server_address(&package.id, server, through)
    {
        Ok(Some(reference)) => {
            state.secrets.remove_all([reference]);
            let key = crate::extensions::oauth::target_key(&package.id, Some(server));
            state.connector_auth.forget_sessions(&key);
            cancel_waiting(state, &package.id, server);
            true
        }
        Ok(None) => false,
        Err(err) => {
            tracing::warn!(plugin = %package.name, %server, "could not expire a sign-in whose address changed: {err:#}");
            false
        }
    }
}

fn update_blocking(
    state: &Arc<AppState>,
    extension: &str,
    server: &str,
    given: Given,
    base_revision: Option<i64>,
) -> Result<()> {
    let _writes = lock_library_writes();
    update_locked(state, extension, server, given, base_revision)
}

pub(super) fn enable_detected(
    state: &Arc<AppState>,
    extension: &str,
    server: &str,
    version: &str,
) -> Result<()> {
    let _writes = lock_library_writes();
    let package = state.store.require_extension(extension)?;
    // Replacing the definition need not move the revision of the user's settings.
    if package.current_version != version
        || !package.enabled
        || package.disabled_servers.iter().any(|name| name == server)
    {
        return Ok(());
    }
    update_locked(
        state,
        extension,
        server,
        Given {
            variables: None,
            env: None,
            headers: None,
            oauth: Some(Some(ConnectorOAuthInput::default())),
        },
        Some(0),
    )
}

fn update_locked(
    state: &Arc<AppState>,
    extension: &str,
    server: &str,
    given: Given,
    base_revision: Option<i64>,
) -> Result<()> {
    let package = state.store.require_extension(extension)?;
    let definition = require_server(&package, server)?;
    check(
        definition.as_ref(),
        &given.variables,
        &given.env,
        &given.headers,
        &given.oauth,
    )?;
    let current = state
        .store
        .plugin_server_given(extension, server)?
        .unwrap_or_default();
    if let Some(base) = base_revision.filter(|base| *base != current.revision) {
        return Err(crate::store::plugin_server_changed(
            extension,
            server,
            base,
            current.revision,
        ));
    }
    let variables_changed = given.variables.is_some();
    let held = state
        .store
        .plugin_server_secret_references(extension, server)?;
    let mut references: Vec<ConnectorSecretReference> = Vec::new();
    let mut to_keep = Vec::new();
    let mut values = |field: ConnectorSecretField,
                      asked: Option<Option<BTreeMap<String, ConnectorValueInput>>>,
                      kept: &BTreeMap<String, ConnectorValue>|
     -> Result<BTreeMap<String, ConnectorValue>> {
        match asked {
            None => {
                references.extend(held.iter().filter(|entry| entry.field == field).cloned());
                Ok(kept.clone())
            }
            Some(None) => Ok(BTreeMap::new()),
            Some(Some(entries)) => {
                plan_entries(field, entries, &held, &mut references, &mut to_keep)
            }
        }
    };
    let variables = values(
        ConnectorSecretField::Variables,
        given.variables,
        &current.variables,
    )?;
    let env = values(ConnectorSecretField::Env, given.env, &current.env)?;
    let headers = values(
        ConnectorSecretField::Headers,
        given.headers,
        &current.headers,
    )?;
    let oauth = match given.oauth {
        None => {
            references.extend(
                held.iter()
                    .filter(|entry| entry.field == ConnectorSecretField::OAuth)
                    .cloned(),
            );
            current.oauth.clone()
        }
        Some(None) => None,
        Some(Some(input)) => {
            let input = checked_oauth_client(input)?;
            let client_secret = match input.client_secret {
                Some(secret) => plan_entries(
                    ConnectorSecretField::OAuth,
                    BTreeMap::from([(crate::protocol::OAUTH_CLIENT_SECRET.to_string(), secret)]),
                    &held,
                    &mut references,
                    &mut to_keep,
                )?
                .into_values()
                .next(),
                None => None,
            };
            Some(ConnectorOAuth {
                client_id: input.client_id,
                client_secret,
            })
        }
    };
    let sign_out = current.oauth.as_ref().is_some_and(|before| {
        oauth
            .as_ref()
            .is_none_or(|after| after.client_id != before.client_id)
    });
    let subject = format!("plugin {} server {server}", package.name);
    keep_values(state, &subject, &to_keep)?;
    let new_references: Vec<String> = to_keep
        .iter()
        .map(|(_, _, reference, _)| reference.clone())
        .collect();
    let updated = PluginServerGiven {
        variables,
        env,
        headers,
        oauth,
        revision: current.revision,
    };
    let dropped = match state.store.update_plugin_server(
        extension,
        server,
        PluginServerChange {
            given: &updated,
            references: &references,
            base_revision,
            sign_out,
        },
    ) {
        Ok(Some(dropped)) => dropped,
        Ok(None) => {
            state.secrets.remove_all(new_references);
            return Err(crate::store::unknown_extension(extension));
        }
        Err(error) => {
            state.secrets.remove_all(new_references);
            return Err(error.into());
        }
    };
    state.secrets.remove_all(dropped);
    // A sign-in waiting for the browser is for the server as it was: a change of the client or of
    // a variable ends it, under the library's lock as `finish` takes it.
    if sign_out || variables_changed {
        cancel_waiting(state, extension, server);
    }
    if variables_changed {
        if let Some(env) = super::last_captured_environment() {
            recheck_addresses(state, &env, AddressChangedThrough::Variable);
        }
    }
    super::connection_test::test_in_background(state.daemon_state(), extension, Some(server));
    announce(state);
    Ok(())
}

#[cfg(test)]
mod tests;
