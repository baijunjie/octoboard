//! The MCP servers of the extension library's plugins (`LaunchSpec::extensions`), settled for a
//! provider that writes them into a configuration of the session's own (a file in its scratch
//! directory, or a variable of its process) rather than on its command line: every reference to a
//! variable (`${NAME}`, `${NAME:-default}`) is expanded against the launch's environment, so the
//! server works whichever way the agent itself expands references, or does not. A server naming a
//! variable the environment lacks, with no default, is left out, as it could not be started. The
//! provider puts each server into its own format.

use std::collections::HashMap;

use serde_json::{Map, Value};

use super::LaunchSpec;

/// A plugin's MCP server with its references expanded.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum PluginServer {
    /// A server the agent starts: its `command`, `args` and `env`.
    Local {
        command: String,
        args: Vec<String>,
        env: Map<String, Value>,
    },
    /// A server the agent reaches at `url` over streamable HTTP, or over SSE where `sse`.
    Remote {
        url: String,
        headers: Map<String, Value>,
        sse: bool,
    },
}

/// The launch's plugin servers, by name, settled (see the module's text).
pub(crate) fn plugin_servers(spec: &LaunchSpec<'_>) -> Vec<(String, PluginServer)> {
    spec.extensions
        .mcp_servers
        .iter()
        .filter_map(|(name, raw)| match settle(raw, spec.shell_env) {
            Some(server) => Some((name.clone(), server)),
            None => {
                tracing::warn!(server = %name, "skipping a plugin's MCP server that names a variable the launch lacks");
                None
            }
        })
        .collect()
}

fn settle(raw: &Value, env: &HashMap<String, String>) -> Option<PluginServer> {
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
        Some(kind @ ("http" | "sse")) => Some(PluginServer::Remote {
            url: text(raw.get("url")?)?,
            headers: entries(raw.get("headers"))?,
            sse: kind == "sse",
        }),
        _ => Some(PluginServer::Local {
            command: text(raw.get("command")?)?,
            args: raw
                .get("args")
                .and_then(Value::as_array)
                .map(|args| args.iter().map(text).collect::<Option<_>>())
                .unwrap_or(Some(Vec::new()))?,
            env: entries(raw.get("env"))?,
        }),
    }
}

/// `text` with `${NAME}` and `${NAME:-default}` replaced from `env`; `None` where a variable is
/// not set and has no default.
fn expand(text: &str, env: &HashMap<String, String>) -> Option<String> {
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find("${") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find('}') else {
            out.push_str(&rest[start..]);
            return Some(out);
        };
        let inner = &after[..end];
        let (name, default) = match inner.split_once(":-") {
            Some((name, default)) => (name, Some(default)),
            None => (inner, None),
        };
        out.push_str(env.get(name).map(String::as_str).or(default)?);
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    Some(out)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use serde_json::json;

    use super::*;

    /// References are expanded from the launch's environment, a default standing in for a variable
    /// it lacks, and a server naming a variable it lacks with no default is left out.
    #[test]
    fn a_plugins_servers_are_settled_against_the_launch_environment() {
        let fixture = super::super::tests::spec_fixture();
        let mut spec = fixture.spec();
        let env = HashMap::from([("TOKEN".to_string(), "t0k".to_string())]);
        spec.shell_env = &env;
        let extensions = crate::extensions::launch::LaunchExtensions {
            mcp_servers: BTreeMap::from([
                (
                    "local".to_string(),
                    json!({"type": "stdio", "command": "run", "args": ["--key=${TOKEN}", "${PORT:-80}"], "env": {"A": "${TOKEN}"}}),
                ),
                (
                    "remote".to_string(),
                    json!({"type": "sse", "url": "https://x.test/${PORT:-1}", "headers": {"K": "${TOKEN}"}}),
                ),
                (
                    "missing".to_string(),
                    json!({"type": "stdio", "command": "${NOT_SET}", "args": []}),
                ),
            ]),
            ..Default::default()
        };
        spec.extensions = &extensions;
        assert_eq!(
            plugin_servers(&spec),
            vec![
                (
                    "local".to_string(),
                    PluginServer::Local {
                        command: "run".to_string(),
                        args: vec!["--key=t0k".to_string(), "80".to_string()],
                        env: Map::from_iter([("A".to_string(), json!("t0k"))]),
                    }
                ),
                (
                    "remote".to_string(),
                    PluginServer::Remote {
                        url: "https://x.test/1".to_string(),
                        headers: Map::from_iter([("K".to_string(), json!("t0k"))]),
                        sse: true,
                    }
                ),
            ]
        );
    }
}
