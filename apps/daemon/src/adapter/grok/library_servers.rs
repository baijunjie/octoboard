//! The extension library's MCP servers in a Grok Build launch: its connectors, and the servers of
//! the plugins Grok loads whole, written as `[mcp_servers.<name>]` tables into the session's copy
//! of `config.toml`, each in place of the user's table of its name. Grok keeps one server a name,
//! and a table of `config.toml` beats every other source, `.claude.json`, a project's `.mcp.json`
//! and a plugin's registration among them (1.0.100, measured), so the launch's wins over the
//! account's own, and a plugin's registration of a name written here is dropped rather than run
//! twice. Of two servers of one name the connector's is written, else the first plugin's. The copy
//! is the session's own, and what is written into its `mcp_servers` is never carried back to the
//! user's file (`writeback` carries only its own keys).
//!
//! Values that may be secrets stay out of the file, as a compatibility source's do: each `env` and
//! header value goes into the Grok process's environment under `OCTOBOARD_LIBRARY_MCP_<n>_<m>`,
//! `<n>` the server's position among those written and `<m>` the entry's, and the table refers to
//! it. Grok expands `${…}` in `args` itself, so a server whose settled `command`, argument or URL
//! holds one is left out, and so is one started in a directory of its own, which no measured field
//! of Grok's table names.

use std::collections::BTreeSet;
use std::path::Path;

use toml_edit::{value, Array, DocumentMut, Item, Table};

use crate::adapter::files::{read_regular_text, LARGE_FILE_LIMIT};
use crate::adapter::launch_servers::{launch_servers, whole_plugin_servers, LaunchServer};
use crate::adapter::LaunchSpec;

/// Prefix of the variables set on the Grok process to carry `env` and header values.
const VALUE_ENV_PREFIX: &str = "OCTOBOARD_LIBRARY_MCP_";

/// Writes the library's servers into the session's `config.toml` at `config`, and answers the
/// variables the Grok process needs for their values; nothing is written when the copy cannot be
/// read, parsed or replaced.
pub(super) fn add_to_config(config: &Path, spec: &LaunchSpec<'_>) -> Vec<(String, String)> {
    let mut servers = launch_servers(spec);
    let given: BTreeSet<String> = servers.iter().map(|(name, _)| name.clone()).collect();
    servers.extend(
        whole_plugin_servers(spec)
            .into_iter()
            .filter(|(name, _)| !given.contains(name)),
    );
    if servers.is_empty() {
        return Vec::new();
    }
    let text = match read_regular_text(config, LARGE_FILE_LIMIT) {
        Ok(text) => text,
        Err(err) => {
            tracing::warn!(path = %config.display(), %err, "could not read the Grok configuration copy; the library's MCP servers are not given");
            return Vec::new();
        }
    };
    let mut document = match text.parse::<DocumentMut>() {
        Ok(document) => document,
        Err(err) => {
            tracing::warn!(path = %config.display(), %err, "could not parse the Grok configuration copy; the library's MCP servers are not given");
            return Vec::new();
        }
    };
    let env = write_servers(&mut document, servers);
    if env.is_none() {
        return Vec::new();
    }
    let written = crate::hostfs::replace::replace_beside(
        config,
        document.to_string().as_bytes(),
        crate::hostfs::replace::Permissions::Private,
    );
    if let Err(err) = written {
        tracing::warn!(path = %config.display(), %err, "could not write the library's MCP servers into the Grok configuration copy");
        return Vec::new();
    }
    env.unwrap_or_default()
}

/// Puts each of `servers` into `document`'s `mcp_servers` in place of a table of its name, and
/// answers the variables its values need; `None` when nothing was written.
fn write_servers(
    document: &mut DocumentMut,
    servers: Vec<(String, LaunchServer)>,
) -> Option<Vec<(String, String)>> {
    let item = document
        .as_table_mut()
        .entry("mcp_servers")
        .or_insert_with(|| {
            let mut table = Table::new();
            table.set_implicit(true);
            Item::Table(table)
        });
    if item.is_inline_table() {
        *item = match std::mem::take(item).into_table() {
            Ok(table) => Item::Table(table),
            Err(item) => item,
        };
    }
    let Some(tables) = item.as_table_mut() else {
        tracing::warn!("the Grok configuration's `mcp_servers` is not a table; the library's MCP servers are not given");
        return None;
    };
    let mut env = Vec::new();
    let mut written = false;
    for (index, (name, server)) in servers.into_iter().enumerate() {
        match table(&server, index, &mut env) {
            Some(table) => {
                tables.insert(&name, Item::Table(table));
                written = true;
            }
            None => {
                tracing::warn!(server = %name, "an MCP server Grok's table cannot hold as it is is not given to Grok");
            }
        }
    }
    written.then_some(env)
}

/// `server` as a Grok `mcp_servers` table, its `env` and header values carried by variables pushed
/// on `env`; `None` for one that cannot be written as it is (see the module's text).
fn table(server: &LaunchServer, index: usize, env: &mut Vec<(String, String)>) -> Option<Table> {
    let literal = |text: &str| !text.contains("${");
    let mut table = Table::new();
    let entries = match server {
        LaunchServer::Local {
            command,
            args,
            env: entries,
            ..
        } => {
            if !literal(command) || !args.iter().all(|arg| literal(arg)) {
                return None;
            }
            table["command"] = value(command.as_str());
            table["args"] = value(args.iter().map(String::as_str).collect::<Array>());
            ("env", entries)
        }
        LaunchServer::Remote { url, headers, .. } => {
            if !literal(url) {
                return None;
            }
            table["url"] = value(url.as_str());
            ("headers", headers)
        }
    };
    let (key, entries) = entries;
    if !entries.is_empty() {
        let mut carried = Table::new();
        for (position, (name, text)) in entries.iter().enumerate() {
            let variable = format!("{VALUE_ENV_PREFIX}{index}_{position}");
            env.push((variable.clone(), text.as_str()?.to_string()));
            carried[name.as_str()] = value(format!("${{{variable}}}"));
        }
        table[key] = Item::Table(carried);
    }
    Some(table)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use serde_json::json;

    use super::*;
    use crate::extensions::launch::{LaunchExtensions, LaunchPlugin};
    use crate::protocol::{ConnectorServer, ConnectorTransport, ConnectorValue};

    /// A connector and a whole plugin's server take the place of the user's tables of their names,
    /// the connector's winning over the plugin's, with their values carried by variables; the
    /// user's other tables stay.
    #[test]
    fn the_librarys_servers_replace_the_users_tables_of_their_names() {
        let fixture = crate::adapter::tests::spec_fixture();
        let mut spec = fixture.spec();
        let config = fixture.scratch.join("config.toml");
        std::fs::write(
            &config,
            "[mcp_servers.shared]\ncommand = \"user-shared\"\nenv = { KEEP = \"1\" }\n\n\
             [mcp_servers.dup]\ncommand = \"user-dup\"\n\n[mcp_servers.mine]\ncommand = \"user-mine\"\n",
        )
        .unwrap();
        let extensions = LaunchExtensions {
            plugins: vec![LaunchPlugin {
                name: "plug".to_string(),
                plugin_name: "plug".to_string(),
                dir: std::path::PathBuf::from("/library/plug"),
                omitted_skills: Vec::new(),
                omitted_servers: Vec::new(),
                configured: Default::default(),
                mcp_servers: BTreeMap::from([
                    ("dup".to_string(), json!({"command": "plugin-dup"})),
                    ("shared".to_string(), json!({"command": "plugin-shared"})),
                ]),
            }],
            connectors: BTreeMap::from([(
                "shared".to_string(),
                ConnectorServer::Remote {
                    url: "https://x.test/mcp".to_string(),
                    transport: ConnectorTransport::StreamableHttp,
                    headers: BTreeMap::from([(
                        "Authorization".to_string(),
                        ConnectorValue::Plain {
                            text: "Bearer abc".to_string(),
                        },
                    )]),
                    oauth: None,
                },
            )]),
            ..Default::default()
        };
        spec.extensions = &extensions;
        let env = add_to_config(&config, &spec);
        assert_eq!(
            env,
            [(
                "OCTOBOARD_LIBRARY_MCP_0_0".to_string(),
                "Bearer abc".to_string()
            )]
        );
        let written: toml::Table = std::fs::read_to_string(&config).unwrap().parse().unwrap();
        let servers = written["mcp_servers"].as_table().unwrap();
        assert_eq!(
            servers["shared"],
            toml::Value::Table(toml::toml! {
                url = "https://x.test/mcp"
                [headers]
                Authorization = "${OCTOBOARD_LIBRARY_MCP_0_0}"
            })
        );
        assert_eq!(
            servers["dup"],
            toml::Value::Table(toml::toml! {
                command = "plugin-dup"
                args = []
            })
        );
        assert_eq!(servers["mine"]["command"].as_str(), Some("user-mine"));
    }

    /// Grok Build's tables have no field for a working directory, so a connector that names one is
    /// not given to it: nothing is written for it, and none of its values is put in the process's
    /// environment. A connector without one beside it is still given.
    #[test]
    fn a_connector_with_a_working_directory_is_not_given() {
        let fixture = crate::adapter::tests::spec_fixture();
        let mut spec = fixture.spec();
        let config = fixture.scratch.join("config.toml");
        std::fs::write(&config, "[mcp_servers.mine]\ncommand = \"user-mine\"\n").unwrap();
        let local = |cwd: Option<&str>| ConnectorServer::Local {
            command: "acme".to_string(),
            args: Vec::new(),
            env: BTreeMap::from([(
                "KEY".to_string(),
                ConnectorValue::Plain {
                    text: "value".to_string(),
                },
            )]),
            cwd: cwd.map(str::to_string),
        };
        let extensions = LaunchExtensions {
            connectors: BTreeMap::from([
                ("placed".to_string(), local(Some("/srv/acme"))),
                ("free".to_string(), local(None)),
            ]),
            ..Default::default()
        }
        // As a launch gives it: the generic layer leaves out a connector with a directory of its
        // own, as this agent cannot start one in it.
        .for_provider(crate::providers::ExtensionSupport::NATIVE_SKILLS, false)
        .0;
        spec.extensions = &extensions;
        let env = add_to_config(&config, &spec);
        let written: toml::Table = std::fs::read_to_string(&config).unwrap().parse().unwrap();
        let servers = written["mcp_servers"].as_table().unwrap();
        assert!(!servers.contains_key("placed"), "{servers:?}");
        assert_eq!(servers["free"]["command"].as_str(), Some("acme"));
        assert_eq!(servers["mine"]["command"].as_str(), Some("user-mine"));
        assert_eq!(
            env.len(),
            1,
            "only the given connector's value is carried: {env:?}"
        );
    }
}
