use std::collections::BTreeMap;

use serde_json::json;

use super::*;
use crate::extensions::launch::{LaunchExtensions, LaunchPlugin};

fn env_value(text: &str) -> ConnectorValue {
    ConnectorValue::Env {
        text: text.to_string(),
    }
}

fn plain(text: &str) -> ConnectorValue {
    ConnectorValue::Plain {
        text: text.to_string(),
    }
}

/// References are expanded from the launch's environment, a default standing in for a variable
/// it lacks, and a server naming a variable it lacks with no default is left out.
#[test]
fn a_plugins_servers_are_settled_against_the_launch_environment() {
    let fixture = super::super::tests::spec_fixture();
    let mut spec = fixture.spec();
    let env = HashMap::from([("TOKEN".to_string(), "t0k".to_string())]);
    spec.shell_env = &env;
    let extensions = LaunchExtensions {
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
        launch_servers(&spec),
        vec![
            (
                "local".to_string(),
                LaunchServer::Local {
                    command: "run".to_string(),
                    args: vec!["--key=t0k".to_string(), "80".to_string()],
                    env: Map::from_iter([("A".to_string(), json!("t0k"))]),
                    cwd: None,
                }
            ),
            (
                "remote".to_string(),
                LaunchServer::Remote {
                    url: "https://x.test/1".to_string(),
                    headers: Map::from_iter([("K".to_string(), json!("t0k"))]),
                    sse: true,
                }
            ),
        ]
    );
}

/// A connector is settled value by value: a plain value as written, `${…}` and all, an `env`
/// value expanded; one naming a variable the launch lacks is left out, leaving its name to a
/// plugin's server. A connector wins over a plugin's server of its name, and neither takes
/// Octoboard's own.
#[test]
fn connectors_are_settled_and_win_over_a_plugins_server_of_their_name() {
    let fixture = super::super::tests::spec_fixture();
    let mut spec = fixture.spec();
    let env = HashMap::from([("TOKEN".to_string(), "t0k".to_string())]);
    spec.shell_env = &env;
    let extensions = LaunchExtensions {
        mcp_servers: BTreeMap::from([
            (
                "shared".to_string(),
                json!({"type": "stdio", "command": "plugin-shared"}),
            ),
            (
                "fallback".to_string(),
                json!({"type": "stdio", "command": "plugin-fallback"}),
            ),
            (
                SERVER_KEY.to_string(),
                json!({"type": "stdio", "command": "plugin-own"}),
            ),
        ]),
        connectors: BTreeMap::from([
            (
                "shared".to_string(),
                ConnectorServer::Local {
                    command: "connector-shared".to_string(),
                    args: vec!["${LITERAL}".to_string()],
                    env: BTreeMap::from([
                        ("A".to_string(), env_value("Bearer ${TOKEN}")),
                        ("B".to_string(), plain("${kept}")),
                    ]),
                    cwd: Some("/srv/acme".to_string()),
                },
            ),
            (
                "fallback".to_string(),
                ConnectorServer::Remote {
                    url: "https://x.test/mcp".to_string(),
                    transport: ConnectorTransport::StreamableHttp,
                    headers: BTreeMap::from([("K".to_string(), env_value("${NOT_SET}"))]),
                    oauth: None,
                },
            ),
            (
                "remote".to_string(),
                ConnectorServer::Remote {
                    url: "https://y.test/sse".to_string(),
                    transport: ConnectorTransport::Sse,
                    headers: BTreeMap::from([("K".to_string(), env_value("${UNSET:-d}"))]),
                    oauth: None,
                },
            ),
        ]),
        ..Default::default()
    };
    spec.extensions = &extensions;
    assert_eq!(
        launch_servers(&spec),
        vec![
            (
                "remote".to_string(),
                LaunchServer::Remote {
                    url: "https://y.test/sse".to_string(),
                    headers: Map::from_iter([("K".to_string(), json!("d"))]),
                    sse: true,
                }
            ),
            (
                "shared".to_string(),
                LaunchServer::Local {
                    command: "connector-shared".to_string(),
                    args: vec!["${LITERAL}".to_string()],
                    env: Map::from_iter([
                        ("A".to_string(), json!("Bearer t0k")),
                        ("B".to_string(), json!("${kept}")),
                    ]),
                    cwd: Some("/srv/acme".to_string()),
                }
            ),
            (
                "fallback".to_string(),
                LaunchServer::Local {
                    command: "plugin-fallback".to_string(),
                    args: Vec::new(),
                    env: Map::new(),
                    cwd: None,
                }
            ),
        ]
    );
}

/// A connector's secret value is given as the credential store gave it, as it stands, `${…}` and
/// all; a connector whose secret was not read is left out, leaving its name to a plugin's server.
#[test]
fn a_connectors_secret_is_given_as_read_and_one_not_read_leaves_it_out() {
    use crate::protocol::ConnectorSecretField;
    let fixture = super::super::tests::spec_fixture();
    let mut spec = fixture.spec();
    let secret = || ConnectorValue::Secret { set: true };
    let mut extensions = LaunchExtensions {
        mcp_servers: BTreeMap::from([(
            "unread".to_string(),
            json!({"type": "stdio", "command": "plugin-unread"}),
        )]),
        connectors: BTreeMap::from([
            (
                "local".to_string(),
                ConnectorServer::Local {
                    command: "run".to_string(),
                    args: Vec::new(),
                    env: BTreeMap::from([("TOKEN".to_string(), secret())]),
                    cwd: None,
                },
            ),
            (
                "remote".to_string(),
                ConnectorServer::Remote {
                    url: "https://x.test/mcp".to_string(),
                    transport: ConnectorTransport::StreamableHttp,
                    headers: BTreeMap::from([("Authorization".to_string(), secret())]),
                    oauth: None,
                },
            ),
            (
                "unread".to_string(),
                ConnectorServer::Local {
                    command: "connector-unread".to_string(),
                    args: Vec::new(),
                    env: BTreeMap::from([("TOKEN".to_string(), secret())]),
                    cwd: None,
                },
            ),
        ]),
        ..Default::default()
    };
    extensions.connector_secrets.insert(
        "local",
        ConnectorSecretField::Env,
        "TOKEN",
        "s3cret-${X}".to_string(),
    );
    extensions.connector_secrets.insert(
        "remote",
        ConnectorSecretField::Headers,
        "Authorization",
        "Bearer s3cret".to_string(),
    );
    // A value read for another field of the connector is not this entry's.
    extensions.connector_secrets.insert(
        "unread",
        ConnectorSecretField::Headers,
        "TOKEN",
        "elsewhere".to_string(),
    );
    spec.extensions = &extensions;
    assert_eq!(
        launch_servers(&spec),
        vec![
            (
                "local".to_string(),
                LaunchServer::Local {
                    command: "run".to_string(),
                    args: Vec::new(),
                    env: Map::from_iter([("TOKEN".to_string(), json!("s3cret-${X}"))]),
                    cwd: None,
                }
            ),
            (
                "remote".to_string(),
                LaunchServer::Remote {
                    url: "https://x.test/mcp".to_string(),
                    headers: Map::from_iter([(
                        "Authorization".to_string(),
                        json!("Bearer s3cret")
                    )]),
                    sse: false,
                }
            ),
            (
                "unread".to_string(),
                LaunchServer::Local {
                    command: "plugin-unread".to_string(),
                    args: Vec::new(),
                    env: Map::new(),
                    cwd: None,
                }
            ),
        ]
    );
}

/// The servers of the plugins an agent loads whole are settled, the first plugin's kept of two
/// declaring one name.
#[test]
fn the_servers_of_plugins_loaded_whole_go_to_the_first_plugin() {
    let fixture = super::super::tests::spec_fixture();
    let mut spec = fixture.spec();
    let plugin = |name: &str, servers: &[(&str, Value)]| LaunchPlugin {
        name: name.to_string(),
        plugin_name: name.to_string(),
        dir: std::path::PathBuf::from(format!("/library/{name}")),
        omitted_skills: Vec::new(),
        omitted_servers: Vec::new(),
        configured: Default::default(),
        mcp_servers: servers
            .iter()
            .map(|(name, server)| (name.to_string(), server.clone()))
            .collect(),
    };
    let extensions = LaunchExtensions {
        plugins: vec![
            plugin("first", &[("dup", json!({"command": "first-dup"}))]),
            plugin(
                "second",
                &[
                    ("dup", json!({"command": "second-dup"})),
                    ("own", json!({"command": "second-own"})),
                ],
            ),
        ],
        ..Default::default()
    };
    spec.extensions = &extensions;
    let commands: Vec<(String, String)> = whole_plugin_servers(&spec)
        .into_iter()
        .map(|(name, server)| match server {
            LaunchServer::Local { command, .. } => (name, command),
            LaunchServer::Remote { url, .. } => (name, url),
        })
        .collect();
    assert_eq!(
        commands,
        [
            ("dup".to_string(), "first-dup".to_string()),
            ("own".to_string(), "second-own".to_string()),
        ]
    );
}

/// A plugin's server the user gave values is settled with them, ahead of the environment and a
/// default; one Octoboard signs in to is given as the bridge naming the plugin and the server, and
/// a secret that was not read leaves the server unsettled.
#[test]
fn a_plugin_server_is_settled_with_what_the_user_gave_it() {
    use crate::extensions::launch::PluginServerLaunch;
    use crate::extensions::plugin_servers::{Secrets, Values};
    use crate::protocol::{ConnectorServer, ConnectorTransport, ConnectorValue};

    let fixture = super::super::tests::spec_fixture();
    let mut spec = fixture.spec();
    let remote = ConnectorServer::Remote {
        url: "https://${HOST:-default.test}/mcp".to_string(),
        transport: ConnectorTransport::StreamableHttp,
        headers: Default::default(),
        oauth: None,
    };
    let given = |oauth: bool, host: Option<&str>| PluginServerLaunch {
        package_id: "pkg".to_string(),
        definition: remote.clone(),
        values: Values {
            variables: host
                .map(|host| {
                    [(
                        "HOST".to_string(),
                        ConnectorValue::Plain {
                            text: host.to_string(),
                        },
                    )]
                    .into()
                })
                .unwrap_or_default(),
            ..Values::default()
        },
        secrets: Secrets::default(),
        oauth,
    };
    let declared = json!({"type": "http", "url": "https://${HOST:-default.test}/mcp"});
    let extensions = LaunchExtensions {
        mcp_servers: [("docs".to_string(), declared)].into(),
        plugin_servers: [("docs".to_string(), given(false, Some("given.test")))].into(),
        ..Default::default()
    };
    spec.extensions = &extensions;
    let url_of = |spec: &LaunchSpec<'_>| match launch_servers(spec).remove(0).1 {
        LaunchServer::Remote { url, .. } => url,
        other => panic!("expected a remote server, got {other:?}"),
    };
    assert_eq!(url_of(&spec), "https://given.test/mcp");

    let bridged = LaunchExtensions {
        plugin_servers: [("docs".to_string(), given(true, None))].into(),
        ..extensions.clone()
    };
    spec.extensions = &bridged;
    match launch_servers(&spec).remove(0).1 {
        LaunchServer::Local { args, .. } => {
            let at = args.iter().position(|arg| arg == "--id").unwrap();
            assert_eq!(args[at + 1], "pkg");
            let at = args.iter().position(|arg| arg == "--server").unwrap();
            assert_eq!(args[at + 1], "docs");
        }
        other => panic!("expected the bridge, got {other:?}"),
    }
    assert_eq!(
        bridged.forwarded_plugin_server_keys(),
        [crate::extensions::oauth::target_key("pkg", Some("docs"))]
    );
}

/// The common format takes a settled server as it is, and refuses one with a value it would read
/// as a reference.
#[test]
fn a_settled_server_reads_back_in_the_common_format() {
    let local = LaunchServer::Local {
        command: "run".to_string(),
        args: vec!["--x".to_string()],
        env: Map::from_iter([("A".to_string(), json!("a"))]),
        cwd: Some("/srv".to_string()),
    };
    assert_eq!(
        local.common(),
        Some(
            json!({"type": "stdio", "command": "run", "args": ["--x"], "env": {"A": "a"}, "cwd": "/srv"})
        )
    );
    let remote = LaunchServer::Remote {
        url: "https://x.test".to_string(),
        headers: Map::new(),
        sse: false,
    };
    assert_eq!(
        remote.common(),
        Some(json!({"type": "http", "url": "https://x.test"}))
    );
    let literal = LaunchServer::Local {
        command: "run".to_string(),
        args: Vec::new(),
        env: Map::from_iter([("A".to_string(), json!("${kept}"))]),
        cwd: None,
    };
    assert_eq!(literal.common(), None);
}

/// A connector that signs in with OAuth is given as Octoboard's bridge, which carries the
/// session's token and key file but never the server's URL, headers or any sign-in token.
#[test]
fn a_connector_that_signs_in_with_oauth_is_given_as_octoboards_bridge() {
    let fixture = super::super::tests::spec_fixture();
    let mut spec = fixture.spec();
    let extensions = LaunchExtensions {
        connectors: BTreeMap::from([(
            "github".to_string(),
            ConnectorServer::Remote {
                url: "https://api.example/mcp".to_string(),
                transport: ConnectorTransport::StreamableHttp,
                headers: BTreeMap::from([("X-Team".to_string(), plain("blue"))]),
                oauth: Some(crate::protocol::ConnectorOAuth::default()),
            },
        )]),
        connector_ids: BTreeMap::from([("github".to_string(), "pkg-7".to_string())]),
        ..Default::default()
    };
    spec.extensions = &extensions;
    let servers = launch_servers(&spec);
    let [(
        name,
        LaunchServer::Local {
            command,
            args,
            env,
            cwd,
        },
    )] = servers.as_slice()
    else {
        panic!("one bridge, not {servers:?}");
    };
    assert_eq!(name, "github");
    assert_eq!(command, spec.self_exe);
    let key_file = spec.key_file.to_string_lossy().into_owned();
    assert_eq!(
        args,
        &[
            "connector",
            "--id",
            "pkg-7",
            "--port",
            &spec.daemon_port.to_string(),
            "--key-file",
            &key_file,
            "--token",
            spec.mcp_token,
        ]
    );
    assert!(env.is_empty() && cwd.is_none());
    assert!(!args
        .iter()
        .any(|arg| arg.contains("api.example") || arg.contains("blue")));
}
