//! The requests that create and change a connector of the extension library: one standalone MCP
//! server, defined in Octoboard and recorded with no files and no versions. Turning it on and off,
//! its rules and its deletion go through the library's package requests, as for any package.
//!
//! A secret value is kept in the system's credential store, or in Octoboard's secrets file where
//! the store is missing or refuses it (`crate::extensions::secrets`), under a fresh reference,
//! which the database records beside the server; the server itself says only whether the secret is
//! set. A new item is kept before the record that refers to it is written, and an item no record
//! refers to any more is removed after, so a failure in between can leave an item behind (logged)
//! but never a record referring to an item that is not there.

use std::collections::BTreeMap;
use std::sync::Arc;

use anyhow::Result;

use super::{announce, announce_off_thread, give_default_rules, lock_library_writes};
use crate::coordinator::validate;
use crate::extensions::plugin_servers::is_variable_name;
use crate::extensions::secrets;
use crate::protocol::{
    error_code, CodedError, ConnectorOAuth, ConnectorOAuthInput, ConnectorSecretField,
    ConnectorServer, ConnectorServerInput, ConnectorSignIn, ConnectorSignInState,
    ConnectorTransport, ConnectorValue, ConnectorValueInput, Event, ExtensionKind, ExtensionOrigin,
    ExtensionPackage, ExtensionRule, CONNECTOR_MAX_ENTRIES, CONNECTOR_MAX_TEXT_CHARS,
    EXTENSION_MAX_NAME_CHARS, OAUTH_CLIENT_SECRET,
};
use crate::session_tools::catalogue::SERVER_KEY;
use crate::state::AppState;
use crate::store::ConnectorSecretReference;
use crate::text::trimmed_or_none;
use crate::time::now_millis;

/// `create_connector`: records the connector named `name` with the server `server` and the
/// default rules, tells every client, and answers with its record.
pub async fn create(
    state: &Arc<AppState>,
    request_id: Option<String>,
    name: String,
    description: Option<String>,
    server: ConnectorServerInput,
    detect_oauth: bool,
) -> Result<Option<Event>> {
    let owned = state.clone();
    let created = tokio::task::spawn_blocking(move || {
        create_with(
            &owned,
            &name,
            description.as_deref(),
            server,
            true,
            None,
            detect_oauth,
        )
    })
    .await??;
    Ok(Some(Event::ConnectorCreated {
        id: request_id,
        extension: super::replied(state, created),
    }))
}

/// Creates a connector a configuration import carries, as `create_connector` does and refused as
/// it is, but turned on or off as `enabled` says and given `rules` in place of the default ones. A
/// document carries no secret's value, so its caller sends every secret as one that is not set,
/// and an OAuth connector starts signed out, as every new one does. Blocks: called from the
/// import's own blocking work.
pub(crate) fn create_imported(
    state: &Arc<AppState>,
    name: &str,
    description: Option<&str>,
    server: ConnectorServerInput,
    enabled: bool,
    rules: &[ExtensionRule],
) -> Result<ExtensionPackage> {
    create_with(
        state,
        name,
        description,
        server,
        enabled,
        Some(rules),
        false,
    )
}

/// Records a connector turned on or off as `enabled` says, with `rules`, or the default rules where
/// `None`, and tells every client. The rules are written after the record, as for any package: a
/// failure is logged and leaves the connector without rules, reaching no session.
fn create_with(
    state: &Arc<AppState>,
    name: &str,
    description: Option<&str>,
    server: ConnectorServerInput,
    enabled: bool,
    rules: Option<&[ExtensionRule]>,
    detect_oauth: bool,
) -> Result<ExtensionPackage> {
    let name = checked_name(name)?;
    let description = checked_description(description)?;
    let server = checked_server(server)?;
    // The credential store can be slow, and a new connector's secrets are under references of
    // their own: kept before the library's lock is taken.
    let planned = plan_secrets(server, &[])?;
    keep_secrets(state, &name, &planned)?;
    let _writes = lock_library_writes();
    let package = ExtensionPackage {
        id: uuid::Uuid::new_v4().to_string(),
        kind: ExtensionKind::Connector,
        origin: ExtensionOrigin::Created,
        name,
        description,
        skills: Vec::new(),
        version: None,
        auto_update: false,
        enabled,
        servers: Vec::new(),
        disabled_skills: Vec::new(),
        disabled_servers: Vec::new(),
        created_at: now_millis(),
        current_version: String::new(),
        versions: Vec::new(),
        // A new connector that signs in with OAuth is not signed in yet, as the library reports it.
        connector_revision: Some(0),
        connector_sign_in: matches!(
            planned.server,
            ConnectorServer::Remote { oauth: Some(_), .. }
        )
        .then_some(ConnectorSignIn {
            state: ConnectorSignInState::SignedOut,
            signed_in_at: None,
            error: None,
            expiry: None,
            address_changed_through: None,
            waiting_run: None,
        }),
        connector: Some(planned.server.clone()),
        connector_missing_variables: Vec::new(),
        overridden_by: Vec::new(),
        connection: None,
        plugin_servers: Vec::new(),
        marketplace: None,
        marketplace_name: None,
    };
    if let Err(error) = state.store.insert_connector(&package, &planned.references) {
        state.secrets.remove_all(planned.kept_references());
        return Err(error.into());
    }
    match rules {
        None => give_default_rules(state, &package.id),
        Some(rules) => {
            if let Err(err) = state.store.set_extension_rules(&package.id, rules) {
                tracing::warn!(
                    package = %package.id,
                    "could not give an imported connector its rules: {err:#}"
                );
            }
        }
    }
    if detect_oauth
        && package
            .connector
            .as_ref()
            .and_then(super::auto_oauth::candidate)
            .is_some()
    {
        super::auto_oauth::installed(state, &package);
    } else {
        super::connection_test::test_in_background(state.daemon_state(), &package.id, None);
    }
    announce(state);
    Ok(package)
}

/// `update_connector`: changes the connector `extension`'s name, description or server, each left
/// alone where `None` (`description` cleared by `Some(None)`), and tells every client; refused
/// with `connector_changed` where `base_revision` is not the connector's revision.
pub async fn update(
    state: &Arc<AppState>,
    extension: String,
    name: Option<String>,
    description: Option<Option<String>>,
    server: Option<ConnectorServerInput>,
    base_revision: Option<i64>,
) -> Result<()> {
    let state = state.clone();
    tokio::task::spawn_blocking(move || {
        update_blocking(
            &state,
            &extension,
            name,
            description,
            server,
            base_revision,
            false,
        )
    })
    .await?
}

pub(super) fn enable_detected(state: &Arc<AppState>, id: &str, url: String) -> Result<()> {
    let server = ConnectorServerInput::Remote {
        url,
        transport: ConnectorTransport::StreamableHttp,
        headers: BTreeMap::new(),
        oauth: Some(ConnectorOAuthInput::default()),
    };
    update_blocking(state, id, None, None, Some(server), Some(0), true)
}

fn update_blocking(
    state: &Arc<AppState>,
    extension: &str,
    name: Option<String>,
    description: Option<Option<String>>,
    server: Option<ConnectorServerInput>,
    base_revision: Option<i64>,
    detected: bool,
) -> Result<()> {
    let name = name.as_deref().map(checked_name).transpose()?;
    let description = description
        .map(|text| checked_description(text.as_deref()))
        .transpose()?;
    let server = server.map(checked_server).transpose()?;
    let _writes = lock_library_writes();
    let package = state.store.require_extension(extension)?;
    if detected && !package.enabled {
        return Ok(());
    }
    let Some(current) = package
        .connector
        .filter(|_| package.kind == ExtensionKind::Connector)
    else {
        return Err(not_a_connector(extension));
    };
    // Refused before any secret is kept; the store's own check stays as the backstop.
    if let (Some(base), Some(revision)) = (base_revision, package.connector_revision) {
        if base != revision {
            return Err(crate::store::connector_changed(extension, base, revision));
        }
    }
    let name = name.unwrap_or(package.name);
    let description = description.unwrap_or(package.description);
    let references = state.store.connector_secret_references(extension)?;
    let planned = match server {
        Some(server) => plan_secrets(server, &references)?,
        None => Planned {
            server: current.clone(),
            references,
            to_keep: Vec::new(),
        },
    };
    keep_secrets(state, &name, &planned)?;
    let dropped = match state.store.update_connector(
        extension,
        &name,
        description.as_deref(),
        &planned.server,
        &planned.references,
        base_revision,
    ) {
        Ok(Some(dropped)) => dropped,
        Ok(None) => {
            state.secrets.remove_all(planned.kept_references());
            return Err(crate::store::unknown_extension(extension));
        }
        Err(error) => {
            state.secrets.remove_all(planned.kept_references());
            return Err(error.into());
        }
    };
    state.secrets.remove_all(dropped);
    if !sign_in::same_sign_in(&current, &planned.server) {
        sign_in::drop_sign_in(state, extension);
    }
    super::connection_test::test_in_background(state.daemon_state(), extension, None);
    announce(state);
    Ok(())
}

/// A server checked and its secrets sorted out: the server as it is stored and reported, the
/// references its set secrets are kept under, and the values still to be kept under the new ones.
struct Planned {
    server: ConnectorServer,
    references: Vec<ConnectorSecretReference>,
    /// `(field, name, reference, value)` for each secret given a value.
    to_keep: Vec<(ConnectorSecretField, String, String, String)>,
}

impl Planned {
    fn kept_references(&self) -> Vec<String> {
        self.to_keep
            .iter()
            .map(|(_, _, reference, _)| reference.clone())
            .collect()
    }
}

/// `server` with each secret value given a fresh reference, a secret sent as kept taking the one
/// its entry has in `current`. Refused with `connector_invalid` for a secret sent as kept that its
/// entry does not have.
fn plan_secrets(
    server: ConnectorServerInput,
    current: &[ConnectorSecretReference],
) -> Result<Planned> {
    let mut references = Vec::new();
    let mut to_keep = Vec::new();
    let mut plan = |field: ConnectorSecretField,
                    entries: BTreeMap<String, ConnectorValueInput>|
     -> Result<BTreeMap<String, ConnectorValue>> {
        plan_entries(field, entries, current, &mut references, &mut to_keep)
    };
    let server = match server {
        ConnectorServerInput::Local {
            command,
            args,
            env,
            cwd,
        } => ConnectorServer::Local {
            command,
            args,
            env: plan(ConnectorSecretField::Env, env)?,
            cwd,
        },
        ConnectorServerInput::Remote {
            url,
            transport,
            headers,
            oauth,
        } => {
            let headers = plan(ConnectorSecretField::Headers, headers)?;
            let oauth = match oauth {
                Some(ConnectorOAuthInput {
                    client_id,
                    client_secret,
                }) => {
                    let client_secret = match client_secret {
                        Some(secret) => plan(
                            ConnectorSecretField::OAuth,
                            BTreeMap::from([(OAUTH_CLIENT_SECRET.to_string(), secret)]),
                        )?
                        .into_values()
                        .next(),
                        None => None,
                    };
                    Some(ConnectorOAuth {
                        client_id,
                        client_secret,
                    })
                }
                None => None,
            };
            ConnectorServer::Remote {
                url,
                transport,
                headers,
                oauth,
            }
        }
    };
    Ok(Planned {
        server,
        references,
        to_keep,
    })
}

/// `entries` of `field` with each secret value given a fresh reference (recorded in `references`
/// and, with its value, in `to_keep`), a secret sent as kept taking the one its entry has in
/// `current`. Refused with `connector_invalid` for a secret sent as kept that its entry does not
/// have.
pub(super) fn plan_entries(
    field: ConnectorSecretField,
    entries: BTreeMap<String, ConnectorValueInput>,
    current: &[ConnectorSecretReference],
    references: &mut Vec<ConnectorSecretReference>,
    to_keep: &mut Vec<(ConnectorSecretField, String, String, String)>,
) -> Result<BTreeMap<String, ConnectorValue>> {
    entries
        .into_iter()
        .map(|(name, value)| {
            let value = match value {
                ConnectorValueInput::Plain { text } => ConnectorValue::Plain { text },
                ConnectorValueInput::Env { text } => ConnectorValue::Env { text },
                ConnectorValueInput::Secret {
                    value: Some(value), ..
                } => {
                    let reference = secrets::new_reference();
                    references.push(ConnectorSecretReference {
                        field,
                        name: name.clone(),
                        reference: reference.clone(),
                    });
                    to_keep.push((field, name.clone(), reference, value));
                    ConnectorValue::Secret { set: true }
                }
                ConnectorValueInput::Secret {
                    value: None,
                    set: true,
                } => {
                    let Some(kept) = current
                        .iter()
                        .find(|entry| entry.field == field && entry.name == name)
                    else {
                        return Err(invalid(
                            field.as_str(),
                            &format!("keeps a secret `{name}` that is not set"),
                        ));
                    };
                    references.push(kept.clone());
                    ConnectorValue::Secret { set: true }
                }
                ConnectorValueInput::Secret {
                    value: None,
                    set: false,
                } => ConnectorValue::Secret { set: false },
            };
            Ok((name, value))
        })
        .collect()
}

/// Keeps each value `planned` holds in the credential store, or in the secrets file where the store
/// does not take it, labelled with the connector's name and the entry's; where one is not kept,
/// removes those kept before it and refuses with `connector_secret_file_failed`.
fn keep_secrets(state: &AppState, connector: &str, planned: &Planned) -> Result<()> {
    keep_values(state, &format!("connector {connector}"), &planned.to_keep)
}

/// [`keep_secrets`] for `to_keep` (`(field, name, reference, value)` each) of `subject` (`connector
/// <name>`, `plugin <name> server <name>`), which the store's own manager shows in the label.
pub(super) fn keep_values(
    state: &AppState,
    subject: &str,
    to_keep: &[(ConnectorSecretField, String, String, String)],
) -> Result<()> {
    for (index, (field, name, reference, value)) in to_keep.iter().enumerate() {
        let label = format!("{} {subject}: {} {name}", crate::APP_NAME, field.as_str());
        if let Err(error) = state.secrets.put(reference, &label, value) {
            state.secrets.remove_all(
                to_keep[..index]
                    .iter()
                    .map(|(_, _, reference, _)| reference.clone()),
            );
            return Err(error);
        }
    }
    Ok(())
}

/// `unknown_extension` for a package that is there but is no connector.
pub(super) fn not_a_connector(extension: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::UNKNOWN_EXTENSION,
        format!(
            "the package `{extension}` is no connector; only a connector's definition is \
             changed with `update_connector`"
        ),
        &[("extension", extension)],
    )
}

pub(super) fn invalid(field: &str, rule: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::CONNECTOR_INVALID,
        format!("the connector's `{field}` {rule}"),
        &[("field", field)],
    )
}

/// A connector's name as it is stored: trimmed, 1 to [`EXTENSION_MAX_NAME_CHARS`] letters,
/// digits, `-` and `_`, the rule every agent's configuration keys its MCP servers by, and never
/// the name of Octoboard's own server.
pub(crate) fn checked_name(name: &str) -> Result<String> {
    let name = name.trim();
    if name.chars().count() > EXTENSION_MAX_NAME_CHARS
        || !crate::extensions::launch::is_server_name(name)
    {
        return Err(invalid(
            "name",
            &format!(
                "must be 1 to {EXTENSION_MAX_NAME_CHARS} letters, digits, `-` and `_`, and `{name}` \
                 is not"
            ),
        ));
    }
    if name.eq_ignore_ascii_case(SERVER_KEY) {
        return Err(invalid(
            "name",
            &format!("cannot be `{SERVER_KEY}`, which names Octoboard's own MCP server"),
        ));
    }
    Ok(name.to_string())
}

pub(crate) fn checked_description(description: Option<&str>) -> Result<Option<String>> {
    let description = trimmed_or_none(description);
    if let Some(text) = &description {
        validate::check_text_length("description", text, validate::PROJECT_DESCRIPTION_LIMIT)?;
    }
    Ok(description)
}

/// `server` as it is stored, refused with `connector_invalid` (or `path_not_absolute` for its
/// working directory) where a field breaks the rules: the command and the URL trimmed, a blank
/// working directory dropped and any other made absolute, as a project's directory is.
pub(crate) fn checked_server(server: ConnectorServerInput) -> Result<ConnectorServerInput> {
    match server {
        ConnectorServerInput::Local {
            command,
            args,
            env,
            cwd,
        } => {
            let command = command.trim().to_string();
            if command.is_empty() {
                return Err(invalid("command", "must not be blank"));
            }
            check_text("command", &command)?;
            check_count("args", args.len())?;
            for arg in &args {
                check_text("args", arg)?;
            }
            check_entries("env", &env, is_variable_name)?;
            let cwd = match trimmed_or_none(cwd.as_deref()) {
                Some(text) => {
                    check_text("cwd", &text)?;
                    Some(
                        validate::absolute_path(&text)?
                            .to_string_lossy()
                            .into_owned(),
                    )
                }
                None => None,
            };
            Ok(ConnectorServerInput::Local {
                command,
                args,
                env,
                cwd,
            })
        }
        ConnectorServerInput::Remote {
            url,
            transport,
            headers,
            oauth,
        } => {
            let url = url.trim().to_string();
            check_text("url", &url)?;
            if !is_http_url(&url) {
                return Err(invalid("url", "must be an `http` or `https` URL"));
            }
            check_entries("headers", &headers, is_header_name)?;
            let oauth = oauth
                .map(|oauth| checked_oauth(&url, transport, oauth))
                .transpose()?;
            Ok(ConnectorServerInput::Remote {
                url,
                transport,
                headers,
                oauth,
            })
        }
    }
}

/// The OAuth settings of a remote server at `url`, refused with `connector_invalid` (field `oauth`)
/// for a server over SSE, which the forwarding does not speak, one whose URL is `http` other than
/// at a loopback address, which would carry the token in the clear, and a client secret that is
/// not a secret or has no client id to go with it. A blank client id is none.
fn checked_oauth(
    url: &str,
    transport: ConnectorTransport,
    oauth: ConnectorOAuthInput,
) -> Result<ConnectorOAuthInput> {
    if transport != ConnectorTransport::StreamableHttp {
        return Err(invalid(
            "oauth",
            "is for a server over streamable HTTP only, not over SSE",
        ));
    }
    if let Err(reason) = crate::extensions::oauth::check_endpoint(url) {
        return Err(invalid("oauth", &format!("cannot be used: {reason}")));
    }
    checked_oauth_client(oauth)
}

/// The client id and secret of `oauth`, refused with `connector_invalid` (field `oauth`) for a
/// client secret that is not a secret or has no client id to go with it. A blank client id is none.
pub(super) fn checked_oauth_client(oauth: ConnectorOAuthInput) -> Result<ConnectorOAuthInput> {
    let client_id = trimmed_or_none(oauth.client_id.as_deref());
    if let Some(id) = &client_id {
        check_text("oauth", id)?;
    }
    if let Some(secret) = &oauth.client_secret {
        let ConnectorValueInput::Secret { value, .. } = secret else {
            return Err(invalid("oauth", "takes a client secret only as a secret"));
        };
        if client_id.is_none() {
            return Err(invalid(
                "oauth",
                "takes a client secret only with a client id",
            ));
        }
        if let Some(value) = value {
            if value.trim().is_empty() {
                return Err(invalid("oauth", "has a client secret whose value is blank"));
            }
            check_text("oauth", value)?;
        }
    }
    Ok(ConnectorOAuthInput {
        client_id,
        client_secret: oauth.client_secret,
    })
}

fn check_count(field: &str, count: usize) -> Result<()> {
    if count > CONNECTOR_MAX_ENTRIES {
        return Err(invalid(
            field,
            &format!("has more than {CONNECTOR_MAX_ENTRIES} entries"),
        ));
    }
    Ok(())
}

fn check_text(field: &str, text: &str) -> Result<()> {
    if text.chars().count() > CONNECTOR_MAX_TEXT_CHARS {
        return Err(invalid(
            field,
            &format!("has a text longer than {CONNECTOR_MAX_TEXT_CHARS} characters"),
        ));
    }
    if text.contains('\0') {
        return Err(invalid(field, "has a text holding a NUL character"));
    }
    Ok(())
}

pub(super) fn check_entries(
    field: &str,
    entries: &BTreeMap<String, ConnectorValueInput>,
    valid_name: fn(&str) -> bool,
) -> Result<()> {
    check_count(field, entries.len())?;
    for (name, value) in entries {
        if !valid_name(name) {
            return Err(invalid(
                field,
                &format!("has a name `{name}` it may not have"),
            ));
        }
        check_text(field, name)?;
        if field == "headers" {
            let text = match value {
                ConnectorValueInput::Plain { text } | ConnectorValueInput::Env { text } => {
                    Some(text)
                }
                ConnectorValueInput::Secret { value, .. } => value.as_ref(),
            };
            if text.is_some_and(|text| has_control_character(text)) {
                return Err(invalid(
                    field,
                    &format!(
                        "has a value for `{name}` with a control character (a line break, for \
                         one), which an agent drops the header for"
                    ),
                ));
            }
        }
        match value {
            ConnectorValueInput::Plain { text } | ConnectorValueInput::Env { text } => {
                check_text(field, text)?
            }
            ConnectorValueInput::Secret {
                value: Some(value), ..
            } => {
                if value.trim().is_empty() {
                    return Err(invalid(
                        field,
                        &format!("has a secret `{name}` whose value is blank"),
                    ));
                }
                check_text(field, value)?
            }
            ConnectorValueInput::Secret { value: None, .. } => {}
        }
    }
    Ok(())
}

/// Whether `text` holds a character below U+0020 other than a tab, or U+007F: what an HTTP header
/// value may not hold.
pub(super) fn has_control_character(text: &str) -> bool {
    text.chars()
        .any(|c| (c < ' ' && c != '\t') || c == '\u{7f}')
}

/// A request header's name: an HTTP token (letters, digits and ``!#$%&'*+-.^_`|~``).
pub(super) fn is_header_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "!#$%&'*+-.^_`|~".contains(c))
}

/// Whether `url` is an `http` or `https` URL with something after its scheme.
fn is_http_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    ["http://", "https://"].iter().any(|scheme| {
        lower
            .strip_prefix(scheme)
            .is_some_and(|rest| !rest.is_empty() && !rest.starts_with('/'))
    }) && !url.chars().any(char::is_whitespace)
}

mod callback_page;
mod parse;
pub use parse::parse_mcp_json;

pub(crate) mod clean_up;
pub(crate) mod forward;
pub(crate) mod sign_in;

#[cfg(test)]
mod oauth_tests;
#[cfg(test)]
mod tests;
