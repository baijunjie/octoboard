//! The extension library's MCP servers in a Claude Code launch, and how they win over the
//! account's own of the same name (2.1.337, measured; `docs/agent-cli-reference.md`, "MCP servers
//! of one name, and making the launch's own win"):
//!
//! - A connector goes into `--mcp-config`, which takes the place of a server of the same name in
//!   the user, local and project scopes, whole, and of a compatibility source's.
//! - A plugin is loaded whole (`--plugin-dir`) and registers its server as
//!   `plugin:<plugin>:<server>`, beside a server of the bare name. Where a connector of that name
//!   is given, or an earlier plugin declares it, the plugin's registration is denied
//!   (`deniedMcpServers` in `--settings`); otherwise the bare name is denied, which takes the
//!   account's server of that name out and leaves the plugin's. Octoboard's own name is never
//!   denied.
//!
//! Values that may be secrets stay off Claude Code's argv, as a compatibility source's do: a
//! literal `env` or header value goes into the Claude Code process's environment under
//! `OCTOBOARD_LIBRARY_MCP_<n>_<m>` and the JSON refers to it (`compatibility_offer::translate`).
//! Claude Code expands `${…}` in the flag's values itself, so a server whose settled `command`,
//! argument or URL holds one is left out, and so is one started in a directory of its own, which
//! its configuration has no field for.

use std::collections::BTreeSet;

use serde_json::{json, Map, Value};

use crate::adapter::compatibility_offer::translate;
use crate::adapter::extension_dirs::name_with_manifest;
use crate::adapter::launch_servers::launch_servers;
use crate::adapter::LaunchSpec;
use crate::session_tools::catalogue::SERVER_KEY;

/// Prefix of the variables set on the Claude Code process to carry literal `env` and header values.
const VALUE_ENV_PREFIX: &str = "OCTOBOARD_LIBRARY_MCP_";

/// What a Claude Code launch adds for the library's servers.
#[derive(Debug, Default, PartialEq)]
pub(super) struct LibraryServers {
    /// The connectors to put into the `mcpServers` of `--mcp-config`, by name, in place of a
    /// compatibility source's of the same name.
    pub servers: Map<String, Value>,
    /// Variables to set on the Claude Code process.
    pub env: Vec<(String, String)>,
    /// The `deniedMcpServers` entries for `--settings`.
    pub denied: Vec<Value>,
    /// The bare names denied, which no compatibility source's server may take either: it would be
    /// denied with the account's.
    pub denied_names: BTreeSet<String>,
}

/// The library's servers for this launch (see the module's text).
pub(super) fn library_servers(spec: &LaunchSpec<'_>) -> LibraryServers {
    let mut out = LibraryServers::default();
    for (index, (name, server)) in launch_servers(spec).into_iter().enumerate() {
        let mut env = Vec::new();
        match server
            .common()
            .and_then(|common| translate(&common, VALUE_ENV_PREFIX, index, None, &mut env))
        {
            Some(server) => {
                out.servers.insert(name, server);
                out.env.extend(env);
            }
            None => {
                tracing::warn!(server = %name, "an MCP server with a value Claude Code would read as a reference is not given to Claude Code");
            }
        }
    }
    let manifest = crate::providers::claude::PLUGIN_FORMAT.manifest;
    let mut claimed: BTreeSet<String> = out.servers.keys().cloned().collect();
    for plugin in &spec.extensions.plugins {
        let plugin_name = name_with_manifest(plugin, manifest);
        for server in plugin.mcp_servers.keys() {
            if server != SERVER_KEY && claimed.insert(server.clone()) {
                out.denied.push(json!({ "serverName": server }));
                out.denied_names.insert(server.clone());
            } else {
                out.denied
                    .push(json!({ "serverName": format!("plugin:{plugin_name}:{server}") }));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::collections::HashMap;

    use super::*;
    use crate::extensions::launch::{LaunchExtensions, LaunchPlugin};
    use crate::protocol::{ConnectorServer, ConnectorValue};

    /// A connector goes into `--mcp-config` with its literal values carried by variables; a
    /// plugin's server under a connector's name, an earlier plugin's or Octoboard's own has the
    /// plugin's registration denied, and any other has the bare name denied, so the account's
    /// server of that name gives way to the plugin's.
    #[test]
    fn connectors_are_given_and_plugin_servers_win_by_denials() {
        let fixture = crate::adapter::tests::spec_fixture();
        let mut spec = fixture.spec();
        let env = HashMap::from([("TOKEN".to_string(), "t0k".to_string())]);
        spec.shell_env = &env;
        let plugin = |name: &str, servers: &[&str]| LaunchPlugin {
            name: name.to_string(),
            plugin_name: name.to_string(),
            dir: std::path::PathBuf::from(format!("/library/{name}")),
            omitted_skills: Vec::new(),
            omitted_servers: Vec::new(),
            configured: Default::default(),
            mcp_servers: servers
                .iter()
                .map(|server| (server.to_string(), json!({"command": "x"})))
                .collect(),
        };
        let extensions = LaunchExtensions {
            plugins: vec![
                plugin("first", &["shared", "dup", SERVER_KEY]),
                plugin("second", &["dup"]),
            ],
            connectors: BTreeMap::from([
                (
                    "shared".to_string(),
                    ConnectorServer::Local {
                        command: "acme".to_string(),
                        args: Vec::new(),
                        env: BTreeMap::from([(
                            "KEY".to_string(),
                            ConnectorValue::Env {
                                text: "${TOKEN}".to_string(),
                            },
                        )]),
                        cwd: None,
                    },
                ),
                (
                    "placed".to_string(),
                    ConnectorServer::Local {
                        command: "acme".to_string(),
                        args: Vec::new(),
                        env: BTreeMap::new(),
                        cwd: Some("/srv".to_string()),
                    },
                ),
            ]),
            ..Default::default()
        }
        // As a launch gives it: a connector with a directory of its own is left out by the generic
        // layer, as this agent cannot start one in it.
        .for_provider(crate::providers::ExtensionSupport::NATIVE, false)
        .0;
        spec.extensions = &extensions;
        let given = library_servers(&spec);
        assert_eq!(
            given.servers,
            Map::from_iter([(
                "shared".to_string(),
                json!({"type": "stdio", "command": "acme", "args": [],
                    "env": {"KEY": "${OCTOBOARD_LIBRARY_MCP_0_0}"}})
            )])
        );
        assert_eq!(
            given.env,
            [("OCTOBOARD_LIBRARY_MCP_0_0".to_string(), "t0k".to_string())]
        );
        assert_eq!(
            given.denied,
            [
                json!({"serverName": "dup"}),
                json!({"serverName": format!("plugin:first:{SERVER_KEY}")}),
                json!({"serverName": "plugin:first:shared"}),
                json!({"serverName": "plugin:second:dup"}),
            ]
        );
        assert_eq!(given.denied_names, BTreeSet::from(["dup".to_string()]));
    }
}
