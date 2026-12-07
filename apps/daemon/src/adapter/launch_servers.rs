//! The MCP servers the extension library gives a launch (`LaunchSpec::extensions`): its connectors
//! and its plugins' servers, settled for a provider that writes them into a configuration of the
//! session's own (a file in its scratch directory, or a variable of its process). Every value is
//! settled against the launch's environment, so the server works whichever way the agent itself
//! expands references, or does not:
//!
//! - a plugin's server, in the common format, has every reference to a variable (`${NAME}`,
//!   `${NAME:-default}`) expanded;
//! - a connector's value is settled by its kind ([`connector_value`]): a plain one as it is
//!   written, an `env` one with its references expanded, a secret one as the credential store
//!   gave it (`LaunchExtensions::connector_secrets`).
//!
//! A plugin's server the user gave values or a sign-in (`LaunchExtensions::plugin_servers`) is
//! settled with them (`crate::extensions::plugin_servers::settle`): an entry given a value replaces
//! the plugin's own, every reference is filled from the values given to the variables, then the
//! environment, then its default, and a server Octoboard signs in to is given as the bridge.
//!
//! A server naming a variable the environment lacks, with no default, or a connector whose secret
//! was not read, is left out with a warning, as it could not be started.
//!
//! Of servers of one name the launch gives one: a connector's, else the first plugin's
//! ([`launch_servers`]). Neither may take the name of Octoboard's own server, which the session's
//! tools must keep. Making the launch's server win over the account's own of the same name is each
//! provider's business, as is putting each server into its own format.

use std::collections::{BTreeSet, HashMap};

use serde_json::{json, Map, Value};

use super::LaunchSpec;
use crate::protocol::ConnectorSecretField;
use crate::protocol::{ConnectorServer, ConnectorTransport, ConnectorValue};
use crate::session_tools::catalogue::SERVER_KEY;

/// What settling a plugin's server needs of a launch: where Octoboard's bridge is reached, and the
/// environment references are filled from. A launch's [`LaunchSpec`] has it all; the copy of a
/// plugin an agent is given whole is settled before the spec is built.
pub(crate) struct Settling<'a> {
    pub self_exe: &'a str,
    pub daemon_port: u16,
    pub key_file: &'a std::path::Path,
    pub mcp_token: &'a str,
    pub shell_env: &'a HashMap<String, String>,
}

impl<'a> Settling<'a> {
    pub(crate) fn of(spec: &LaunchSpec<'a>) -> Self {
        Self {
            self_exe: spec.self_exe,
            daemon_port: spec.daemon_port,
            key_file: spec.key_file,
            mcp_token: spec.mcp_token,
            shell_env: spec.shell_env,
        }
    }
}

/// An MCP server of the launch's with its values settled.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum LaunchServer {
    /// A server the agent starts: its `command`, `args` and `env`, and the directory it is started
    /// in where it names one (a connector's; a plugin's server names none).
    Local {
        command: String,
        args: Vec<String>,
        env: Map<String, Value>,
        cwd: Option<String>,
    },
    /// A server the agent reaches at `url` over streamable HTTP, or over SSE where `sse`.
    Remote {
        url: String,
        headers: Map<String, Value>,
        sse: bool,
    },
}

impl LaunchServer {
    /// The server in the common MCP format (`crate::adapter::CompatibilitySource::mcp_servers`),
    /// for a provider that reads that format with its own expansion of references; `None` where a
    /// settled value holds `${`, which that format would read as a reference.
    pub(crate) fn common(&self) -> Option<Value> {
        let literal = |text: &str| !text.contains("${");
        let entries = |map: &Map<String, Value>| {
            map.values()
                .all(|value| value.as_str().is_some_and(literal))
        };
        match self {
            Self::Local {
                command,
                args,
                env,
                cwd,
            } => {
                if !literal(command)
                    || !args.iter().all(|arg| literal(arg))
                    || !entries(env)
                    || cwd.as_deref().is_some_and(|cwd| !literal(cwd))
                {
                    return None;
                }
                let mut server = json!({"type": "stdio", "command": command, "args": args});
                if !env.is_empty() {
                    server["env"] = Value::Object(env.clone());
                }
                if let Some(cwd) = cwd {
                    server["cwd"] = json!(cwd);
                }
                Some(server)
            }
            Self::Remote { url, headers, sse } => {
                if !literal(url) || !entries(headers) {
                    return None;
                }
                let mut server = json!({"type": if *sse { "sse" } else { "http" }, "url": url});
                if !headers.is_empty() {
                    server["headers"] = Value::Object(headers.clone());
                }
                Some(server)
            }
        }
    }
}

/// The launch's servers, by name, one per name and settled (see the module's text): each
/// connector's, then each plugin server whose name no connector given takes. A connector left out
/// leaves its name to a plugin's server.
pub(crate) fn launch_servers(spec: &LaunchSpec<'_>) -> Vec<(String, LaunchServer)> {
    let mut servers: Vec<(String, LaunchServer)> = spec
        .extensions
        .connectors
        .iter()
        .filter(|(name, _)| name.as_str() != SERVER_KEY)
        .filter_map(|(name, server)| {
            // One that signs in with OAuth is reached through Octoboard, never by its own address.
            let settled = match server {
                ConnectorServer::Remote { oauth: Some(_), .. } => forwarded(name, spec),
                _ => connector(name, server, spec),
            };
            match settled {
                Some(server) => Some((name.clone(), server)),
                None => {
                    tracing::warn!(server = %name, "skipping a connector that names a variable the launch lacks, whose secret was not read, or that has no id to be reached by");
                    None
                }
            }
        })
        .collect();
    let given: BTreeSet<String> = servers.iter().map(|(name, _)| name.clone()).collect();
    servers.extend(plugin_servers(
        spec,
        spec.extensions
            .mcp_servers
            .iter()
            .filter(|(name, _)| !given.contains(name.as_str()))
            .map(|(name, raw)| (name, raw, spec.extensions.plugin_servers.get(name))),
    ));
    servers
}

/// The servers of the plugins an agent loads whole (`LaunchExtensions::plugins`), by name, settled:
/// of two plugins declaring one name, the first's. For a provider that has to give them in its own
/// configuration in place of the plugin's registration, for them to win over the account's own.
pub(crate) fn whole_plugin_servers(spec: &LaunchSpec<'_>) -> Vec<(String, LaunchServer)> {
    let mut seen = BTreeSet::new();
    let declared: Vec<_> = spec
        .extensions
        .plugins
        .iter()
        .flat_map(|plugin| {
            plugin
                .mcp_servers
                .iter()
                .map(|(name, raw)| (name, raw, plugin.configured.get(name)))
        })
        .filter(|(name, _, _)| seen.insert(name.as_str()))
        .collect();
    plugin_servers(spec, declared.into_iter())
}

/// The MCP servers of the plugin `plugin` as settled for the copy of it an agent that loads the
/// plugin whole is given (`crate::adapter::settle_plugins`): by name, the server as the launch
/// settled it in the common format, or `None` for one the copy leaves out (one that cannot be
/// settled, or whose settled values hold `${`, which the agent would read as a variable of its
/// own). Only the servers given values or a sign-in are listed.
pub(crate) fn settled_for_copy(
    spec: &Settling<'_>,
    plugin: &crate::extensions::launch::LaunchPlugin,
) -> std::collections::BTreeMap<String, Option<Value>> {
    plugin
        .configured
        .iter()
        .map(|(name, configured)| {
            let settled = settle_configured(name, configured, spec)
                .and_then(|server| server.common());
            if settled.is_none() {
                tracing::warn!(server = %name, plugin = %plugin.name, "leaving a plugin's MCP server out of the plugin's copy: it cannot be settled, or its settled values hold `${{`");
            }
            (name.clone(), settled)
        })
        .collect()
}

/// `declared` plugin servers settled, each with what the user gave it where it was given anything,
/// Octoboard's own name and those that cannot be settled left out.
fn plugin_servers<'a>(
    spec: &LaunchSpec<'_>,
    declared: impl Iterator<
        Item = (
            &'a String,
            &'a Value,
            Option<&'a crate::extensions::launch::PluginServerLaunch>,
        ),
    >,
) -> Vec<(String, LaunchServer)> {
    let settling = Settling::of(spec);
    declared
        .filter(|(name, _, _)| name.as_str() != SERVER_KEY)
        .filter_map(|(name, raw, configured)| {
            let settled = match configured {
                Some(configured) => settle_configured(name, configured, &settling),
                None => settle(raw, spec.shell_env),
            };
            match settled {
                Some(server) => Some((name.clone(), server)),
                None => {
                    tracing::warn!(server = %name, "skipping a plugin's MCP server that names a variable the launch lacks");
                    None
                }
            }
        })
        .collect()
}

/// The plugin server `name` settled with what the user gave it, or as Octoboard's bridge where
/// Octoboard signs in to it; `None` where a variable is filled by nothing.
fn settle_configured(
    name: &str,
    configured: &crate::extensions::launch::PluginServerLaunch,
    spec: &Settling<'_>,
) -> Option<LaunchServer> {
    if configured.oauth {
        return Some(bridge(spec, &configured.package_id, Some(name)));
    }
    Some(
        match crate::extensions::plugin_servers::settle(
            &configured.definition,
            &configured.values,
            &configured.secrets,
            spec.shell_env,
        )? {
            crate::extensions::plugin_servers::Settled::Local { command, args, env } => {
                LaunchServer::Local {
                    command,
                    args,
                    env: env
                        .into_iter()
                        .map(|(key, value)| (key, Value::String(value)))
                        .collect(),
                    cwd: None,
                }
            }
            crate::extensions::plugin_servers::Settled::Remote { url, headers, sse } => {
                LaunchServer::Remote {
                    url,
                    headers: headers
                        .into_iter()
                        .map(|(key, value)| (key, Value::String(value)))
                        .collect(),
                    sse,
                }
            }
        },
    )
}

/// The server a session is given for a connector whose remote server signs in with OAuth:
/// Octoboard's own bridge (`octoboardd connector`), which forwards the agent's messages to the
/// daemon under the session's MCP token and the connector's package id, and the daemon to the
/// server with the sign-in's token, so that the agent never holds it. `None` for a connector whose
/// id the launch does not hold (left out then, as it could not be reached).
fn forwarded(name: &str, spec: &LaunchSpec<'_>) -> Option<LaunchServer> {
    let id = spec.extensions.connector_ids.get(name)?;
    Some(bridge(&Settling::of(spec), id, None))
}

/// Octoboard's bridge (`octoboardd connector`) for the connector of package `id`, or for the MCP
/// server `server` of the plugin of package `id`.
fn bridge(spec: &Settling<'_>, id: &str, server: Option<&str>) -> LaunchServer {
    let mut args: Vec<String> = ["connector", "--id", id].map(str::to_string).to_vec();
    if let Some(server) = server {
        args.extend(["--server".to_string(), server.to_string()]);
    }
    args.extend(
        [
            "--port",
            &spec.daemon_port.to_string(),
            "--key-file",
            &spec.key_file.to_string_lossy(),
            "--token",
            spec.mcp_token,
        ]
        .map(str::to_string),
    );
    LaunchServer::Local {
        command: spec.self_exe.to_string(),
        args,
        env: Map::new(),
        cwd: None,
    }
}

/// The connector `name`'s server settled against the launch's environment and its secrets;
/// `None` where a value cannot be ([`connector_value`]).
fn connector(name: &str, server: &ConnectorServer, spec: &LaunchSpec<'_>) -> Option<LaunchServer> {
    let values = |field: ConnectorSecretField,
                  entries: &std::collections::BTreeMap<String, ConnectorValue>| {
        entries
            .iter()
            .map(|(entry, value)| {
                let secret = || spec.extensions.connector_secrets.get(name, field, entry);
                Some((
                    entry.clone(),
                    Value::String(connector_value(value, spec.shell_env, secret)?),
                ))
            })
            .collect::<Option<Map<String, Value>>>()
    };
    match server {
        ConnectorServer::Local {
            command,
            args,
            env: entries,
            cwd,
        } => Some(LaunchServer::Local {
            command: command.clone(),
            args: args.clone(),
            env: values(ConnectorSecretField::Env, entries)?,
            cwd: cwd.clone(),
        }),
        ConnectorServer::Remote {
            url,
            transport,
            headers,
            ..
        } => Some(LaunchServer::Remote {
            url: url.clone(),
            headers: values(ConnectorSecretField::Headers, headers)?,
            sse: *transport == ConnectorTransport::Sse,
        }),
    }
}

/// The value one environment variable or request header of a connector's server is given, by its
/// kind: a plain one as written, an `env` one with its references expanded from `env`, a secret
/// one as `secret` gives it from the credential store, as it stands; `None` where it names a
/// variable `env` lacks, with no default, or its secret was not read.
fn connector_value<'a>(
    value: &ConnectorValue,
    env: &HashMap<String, String>,
    secret: impl FnOnce() -> Option<&'a str>,
) -> Option<String> {
    match value {
        ConnectorValue::Plain { text } => Some(text.clone()),
        ConnectorValue::Env { text } => expand(text, env),
        ConnectorValue::Secret { .. } => secret().map(str::to_string),
    }
}

fn settle(raw: &Value, env: &HashMap<String, String>) -> Option<LaunchServer> {
    let text = |value: &Value| expand(value.as_str()?, env);
    let entries = |value: Option<&Value>| -> Option<Map<String, Value>> {
        value
            .and_then(Value::as_object)
            .map(|object| {
                object
                    .iter()
                    .map(|(key, value)| Some((key.clone(), Value::String(text(value)?))))
                    .collect()
            })
            .unwrap_or(Some(Map::new()))
    };
    match raw.get("type").and_then(Value::as_str) {
        Some(kind @ ("http" | "sse")) => Some(LaunchServer::Remote {
            url: text(raw.get("url")?)?,
            headers: entries(raw.get("headers"))?,
            sse: kind == "sse",
        }),
        _ => Some(LaunchServer::Local {
            command: text(raw.get("command")?)?,
            args: raw
                .get("args")
                .and_then(Value::as_array)
                .map(|args| args.iter().map(text).collect::<Option<_>>())
                .unwrap_or(Some(Vec::new()))?,
            env: entries(raw.get("env"))?,
            cwd: None,
        }),
    }
}

/// `text` with `${NAME}` and `${NAME:-default}` replaced from `env`; `None` where a variable is
/// not set and has no default.
pub(crate) fn expand(text: &str, env: &HashMap<String, String>) -> Option<String> {
    crate::extensions::plugin_servers::fill(text, &Default::default(), env)
}

#[cfg(test)]
mod tests;
