//! A plugin's MCP servers as the library knows them: the definition read from the plugin's files
//! when a version is stored ([`definitions`]), the variables a definition names
//! ([`named_variables`]) and, for a launch, the server settled with what the user gave it
//! ([`settle`]) and the variables it would still find missing ([`missing_variables`]).
//!
//! A definition is a [`ConnectorServer`] without a working directory or a sign-in, the plugin's
//! root put in for a `${..._PLUGIN_ROOT}` reference, and each value of its environment or headers an
//! `env` value, since a launch expands the references in them.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;

use serde_json::Value;

use crate::protocol::{
    ConnectorServer, ConnectorTransport, ConnectorValue, PluginServerPlace, PluginServerVariable,
};

/// The definitions of the MCP servers the plugin at `dir` declares, by name (see
/// `launch::plugin_servers`), the plugin's root being `dir`.
pub fn definitions(dir: &Path) -> BTreeMap<String, ConnectorServer> {
    super::launch::plugin_servers(dir)
        .into_iter()
        .filter_map(|(name, server)| Some((name, definition_of(&server)?)))
        .collect()
}

/// `server`, in the common format `launch::plugin_servers` gives, as a definition.
pub(crate) fn definition_of(server: &Value) -> Option<ConnectorServer> {
    let strings = |value: Option<&Value>| -> Option<BTreeMap<String, ConnectorValue>> {
        match value {
            None => Some(BTreeMap::new()),
            Some(value) => value
                .as_object()?
                .iter()
                .map(|(key, value)| {
                    Some((
                        key.clone(),
                        ConnectorValue::Env {
                            text: value.as_str()?.to_string(),
                        },
                    ))
                })
                .collect(),
        }
    };
    match server.get("type").and_then(Value::as_str) {
        Some(kind @ ("http" | "sse")) => Some(ConnectorServer::Remote {
            url: server.get("url")?.as_str()?.to_string(),
            transport: if kind == "sse" {
                ConnectorTransport::Sse
            } else {
                ConnectorTransport::StreamableHttp
            },
            headers: strings(server.get("headers"))?,
            oauth: None,
        }),
        _ => Some(ConnectorServer::Local {
            command: server.get("command")?.as_str()?.to_string(),
            args: match server.get("args") {
                None => Vec::new(),
                Some(args) => args
                    .as_array()?
                    .iter()
                    .map(|arg| arg.as_str().map(str::to_string))
                    .collect::<Option<_>>()?,
            },
            env: strings(server.get("env"))?,
            cwd: None,
        }),
    }
}

/// The names `${NAME}` and `${NAME:-default}` in `text` refer to, each with whether it has a
/// default, in order.
pub fn references(text: &str) -> Vec<(String, bool)> {
    let mut found = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("${") {
        let after = &rest[start + 2..];
        let Some(end) = after.find('}') else {
            break;
        };
        let (name, default) = match after[..end].split_once(":-") {
            Some((name, _)) => (name, true),
            None => (&after[..end], false),
        };
        found.push((name.to_string(), default));
        rest = &after[end + 1..];
    }
    found
}

/// Whether `name` is an environment variable's name: letters, digits and `_`, starting with no
/// digit.
pub fn is_variable_name(name: &str) -> bool {
    name.chars()
        .next()
        .is_some_and(|first| first.is_ascii_alphabetic() || first == '_')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Every text of `definition` with the place it stands in.
fn texts(definition: &ConnectorServer) -> Vec<(PluginServerPlace, &str)> {
    let mut texts = Vec::new();
    match definition {
        ConnectorServer::Local {
            command, args, env, ..
        } => {
            texts.push((PluginServerPlace::Command, command.as_str()));
            texts.extend(
                args.iter()
                    .map(|arg| (PluginServerPlace::Args, arg.as_str())),
            );
            texts.extend(env.values().filter_map(|value| match value {
                ConnectorValue::Env { text } => Some((PluginServerPlace::Env, text.as_str())),
                _ => None,
            }));
        }
        ConnectorServer::Remote { url, headers, .. } => {
            texts.push((PluginServerPlace::Url, url.as_str()));
            texts.extend(headers.values().filter_map(|value| match value {
                ConnectorValue::Env { text } => Some((PluginServerPlace::Headers, text.as_str())),
                _ => None,
            }));
        }
    }
    texts
}

/// The variables `definition` names that can be given a value, sorted by name, each with the
/// places it is named in.
pub fn named_variables(definition: &ConnectorServer) -> Vec<PluginServerVariable> {
    let mut by_name: BTreeMap<String, BTreeSet<PluginServerPlace>> = BTreeMap::new();
    for (place, text) in texts(definition) {
        for (name, _) in references(text) {
            if is_variable_name(&name) {
                by_name.entry(name).or_default().insert(place);
            }
        }
    }
    by_name
        .into_iter()
        .map(|(name, places)| PluginServerVariable {
            name,
            places: places.into_iter().collect(),
        })
        .collect()
}

/// What the user gave a server, as a launch or a listing reads it: the values of its variables and
/// of its environment variables and headers, a secret that is set carrying its value.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Values {
    pub variables: BTreeMap<String, ConnectorValue>,
    pub env: BTreeMap<String, ConnectorValue>,
    pub headers: BTreeMap<String, ConnectorValue>,
}

/// The variables a launch would find missing for `definition` given `values`: the names with no
/// value given (a secret that is set counts as one), none in `env`, and no default. Sorted. The
/// references of an entry `values` replaces are not the definition's any more, and those of an
/// entry it adds count.
pub fn missing_variables(
    definition: &ConnectorServer,
    values: &Values,
    env: &HashMap<String, String>,
) -> Vec<String> {
    let mut missing = BTreeSet::new();
    let mut check = |text: &str| {
        for (name, default) in references(text) {
            let given = values.variables.contains_key(&name)
                && !matches!(
                    values.variables[&name],
                    ConnectorValue::Secret { set: false }
                );
            if !default && !given && !env.contains_key(&name) {
                missing.insert(name);
            }
        }
    };
    let (own, entries) = match definition {
        ConnectorServer::Local { env, .. } => (env, &values.env),
        ConnectorServer::Remote { headers, .. } => (headers, &values.headers),
    };
    for (place, text) in texts(definition) {
        if !matches!(place, PluginServerPlace::Env | PluginServerPlace::Headers) {
            check(text);
        }
    }
    for (name, value) in own {
        let replaced = entries.keys().any(|given| match definition {
            ConnectorServer::Local { .. } => given == name,
            ConnectorServer::Remote { .. } => given.eq_ignore_ascii_case(name),
        });
        if let (false, ConnectorValue::Env { text }) = (replaced, value) {
            check(text);
        }
    }
    for value in entries.values() {
        if let ConnectorValue::Env { text } = value {
            check(text);
        }
    }
    missing.into_iter().collect()
}

/// `text` with each `${NAME}` and `${NAME:-default}` filled: from `variables` first, then `env`,
/// then the default. `None` where one is filled by none of the three.
pub fn fill(
    text: &str,
    variables: &BTreeMap<String, String>,
    env: &HashMap<String, String>,
) -> Option<String> {
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find("${") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find('}') else {
            out.push_str(&rest[start..]);
            return Some(out);
        };
        let (name, default) = match after[..end].split_once(":-") {
            Some((name, default)) => (name, Some(default)),
            None => (&after[..end], None),
        };
        out.push_str(
            variables
                .get(name)
                .or_else(|| env.get(name))
                .map(String::as_str)
                .or(default)?,
        );
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    Some(out)
}

/// The values of the secrets that are set among `given`, read from the credential store or secrets
/// file: an `Err` (`connector_secret_failed`, or `connector_secret_file_failed` where the file
/// cannot be read) where one is not set or cannot be read, since the server cannot be settled
/// then.
pub fn read_secrets(
    store: &crate::store::Store,
    secrets: &super::secrets::Secrets,
    extension: &str,
    server: &str,
    given: &Values,
) -> anyhow::Result<Secrets> {
    use crate::protocol::ConnectorSecretField as Field;
    let read = |field: Field, entries: &BTreeMap<String, ConnectorValue>| {
        entries
            .iter()
            .filter(|(_, value)| matches!(value, ConnectorValue::Secret { .. }))
            .map(|(name, _)| {
                super::secrets::resolve_plugin(store, secrets, extension, server, field, name)
                    .map(|value| (name.clone(), value))
            })
            .collect::<anyhow::Result<BTreeMap<_, _>>>()
    };
    Ok(Secrets {
        variables: read(Field::Variables, &given.variables)?,
        env: read(Field::Env, &given.env)?,
        headers: read(Field::Headers, &given.headers)?,
    })
}

/// The URL of the remote `definition` settled as a launch settles it, with the values given to
/// `variables` and the environment `env`, without settling the rest of the server: only a secret
/// given to a variable the URL names is read from the credential store or secrets file. `Ok(None)`
/// where the server is local or the URL names a variable nothing fills, and an `Err` where a secret
/// it needs is not set or cannot be read: in either case the URL cannot be settled.
pub fn settle_url(
    store: &crate::store::Store,
    secrets: &super::secrets::Secrets,
    extension: &str,
    server: &str,
    definition: &ConnectorServer,
    variables: &BTreeMap<String, ConnectorValue>,
    env: &HashMap<String, String>,
) -> anyhow::Result<Option<String>> {
    let ConnectorServer::Remote { url, .. } = definition else {
        return Ok(None);
    };
    let named: BTreeSet<String> = references(url).into_iter().map(|(name, _)| name).collect();
    let mut filled = BTreeMap::new();
    for (name, value) in variables.iter().filter(|(name, _)| named.contains(*name)) {
        match value {
            ConnectorValue::Plain { text } => {
                filled.insert(name.clone(), text.clone());
            }
            ConnectorValue::Secret { .. } => {
                let value = super::secrets::resolve_plugin(
                    store,
                    secrets,
                    extension,
                    server,
                    crate::protocol::ConnectorSecretField::Variables,
                    name,
                )?;
                filled.insert(name.clone(), value);
            }
            ConnectorValue::Env { .. } => {}
        }
    }
    Ok(fill(url, &filled, env))
}

/// The digest the database keeps of the address a sign-in is for: of `url` as compared (its
/// origin and path in lower case, without a query, a fragment or a trailing `/`).
pub fn address_digest(url: &str) -> String {
    use sha2::Digest;
    let canonical = super::oauth::canonical_resource(url).to_lowercase();
    sha2::Sha256::digest(canonical.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// A server settled for a launch: its command, arguments and environment, or its URL and headers,
/// every value final.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Settled {
    Local {
        command: String,
        args: Vec<String>,
        env: BTreeMap<String, String>,
    },
    Remote {
        url: String,
        headers: BTreeMap<String, String>,
        sse: bool,
    },
}

/// `definition` settled with `values` (secrets already read, as `secrets`: by field name and entry
/// name, `variables`, `env` and `headers` each): an entry given a value replaces the definition's
/// own, or is added; every reference is filled from the variables given, then `env`, then its
/// default. `None` where a variable is filled by none of them or a secret is not in `secrets`.
pub fn settle(
    definition: &ConnectorServer,
    values: &Values,
    secrets: &Secrets,
    env: &HashMap<String, String>,
) -> Option<Settled> {
    let mut variables = BTreeMap::new();
    for (name, value) in &values.variables {
        variables.insert(
            name.clone(),
            match value {
                ConnectorValue::Plain { text } => text.clone(),
                ConnectorValue::Secret { .. } => secrets.variables.get(name)?.clone(),
                ConnectorValue::Env { .. } => continue,
            },
        );
    }
    let entry = |value: &ConnectorValue, secret: Option<&String>| -> Option<String> {
        match value {
            ConnectorValue::Plain { text } => Some(text.clone()),
            ConnectorValue::Env { text } => fill(text, &variables, env),
            ConnectorValue::Secret { .. } => secret.cloned(),
        }
    };
    match definition {
        ConnectorServer::Local {
            command,
            args,
            env: own,
            ..
        } => {
            let mut settled = BTreeMap::new();
            for (name, value) in own {
                if !values.env.contains_key(name) {
                    settled.insert(name.clone(), entry(value, None)?);
                }
            }
            for (name, value) in &values.env {
                settled.insert(name.clone(), entry(value, secrets.env.get(name))?);
            }
            Some(Settled::Local {
                command: fill(command, &variables, env)?,
                args: args
                    .iter()
                    .map(|arg| fill(arg, &variables, env))
                    .collect::<Option<_>>()?,
                env: settled,
            })
        }
        ConnectorServer::Remote {
            url,
            transport,
            headers: own,
            ..
        } => {
            let mut settled: BTreeMap<String, String> = BTreeMap::new();
            for (name, value) in own {
                let replaced = values
                    .headers
                    .keys()
                    .any(|given| given.eq_ignore_ascii_case(name));
                if !replaced {
                    settled.insert(name.clone(), entry(value, None)?);
                }
            }
            for (name, value) in &values.headers {
                settled.retain(|existing, _| !existing.eq_ignore_ascii_case(name));
                settled.insert(name.clone(), entry(value, secrets.headers.get(name))?);
            }
            Some(Settled::Remote {
                url: fill(url, &variables, env)?,
                headers: settled,
                sse: *transport == ConnectorTransport::Sse,
            })
        }
    }
}

/// The values of a server's secrets, read from the credential store or secrets file, by entry name.
#[derive(Clone, Default, PartialEq, Eq)]
pub struct Secrets {
    pub variables: BTreeMap<String, String>,
    pub env: BTreeMap<String, String>,
    pub headers: BTreeMap<String, String>,
}

impl std::fmt::Debug for Secrets {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Secrets")
            .field("variables", &self.variables.keys().collect::<Vec<_>>())
            .field("env", &self.env.keys().collect::<Vec<_>>())
            .field("headers", &self.headers.keys().collect::<Vec<_>>())
            .finish()
    }
}

#[cfg(test)]
mod tests;
