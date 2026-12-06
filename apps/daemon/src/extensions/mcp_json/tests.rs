use serde_json::json;

use super::*;
use crate::protocol::ConnectorValueInput;

#[test]
fn a_document_holds_mcp_servers_or_is_the_map_itself_in_its_written_order() {
    let wrapped =
        server_entries(r#"{"mcpServers":{"b":{"command":"x"},"a":{"url":"http://h"}}}"#).unwrap();
    let names: Vec<_> = wrapped.iter().map(|(name, _)| name.as_str()).collect();
    assert_eq!(names, ["b", "a"]);
    let bare = server_entries("\u{feff}{\"one\":{\"command\":\"x\"}}").unwrap();
    assert_eq!(bare.len(), 1);
    assert!(server_entries("{}").unwrap().is_empty());
}

#[test]
fn a_document_that_is_no_server_map_is_refused() {
    for text in [
        "not json",
        "[1]",
        r#"{"mcpServers":[]}"#,
        r#"{"command":"npx"}"#,
    ] {
        assert!(server_entries(text).is_err(), "{text}");
    }
}

#[test]
fn a_local_entry_reads_its_command_arguments_environment_and_directory() {
    let server = server_of(&json!({
        "type": "stdio",
        "command": " npx ",
        "args": ["-y", "pkg", 3],
        "env": {"TOKEN": "${GITHUB_TOKEN}", "MODE": "fast", "DEBUG": true},
        "cwd": "/srv",
        "disabled": false
    }))
    .unwrap();
    assert_eq!(
        server,
        ConnectorServer::Local {
            command: "npx".into(),
            args: vec!["-y".into(), "pkg".into(), "3".into()],
            env: BTreeMap::from([
                (
                    "DEBUG".into(),
                    ConnectorValue::Plain {
                        text: "true".into()
                    }
                ),
                (
                    "MODE".into(),
                    ConnectorValue::Plain {
                        text: "fast".into()
                    }
                ),
                (
                    "TOKEN".into(),
                    ConnectorValue::Env {
                        text: "${GITHUB_TOKEN}".into()
                    }
                ),
            ]),
            cwd: Some("/srv".into()),
        }
    );
}

#[test]
fn a_remote_entry_takes_its_transport_from_type_or_transport_and_defaults_to_streamable_http() {
    let remote = |entry| match server_of(&entry).unwrap() {
        ConnectorServer::Remote { transport, url, .. } => (transport, url),
        local => panic!("{local:?}"),
    };
    assert_eq!(
        remote(json!({"url": "https://a/mcp"})),
        (ConnectorTransport::StreamableHttp, "https://a/mcp".into())
    );
    assert_eq!(
        remote(json!({"type": "sse", "url": "https://a"})).0,
        ConnectorTransport::Sse
    );
    assert_eq!(
        remote(json!({"transport": "streamable-http", "url": "https://a"})).0,
        ConnectorTransport::StreamableHttp
    );
    assert_eq!(
        remote(json!({"httpUrl": "https://q"})).1,
        "https://q".to_string()
    );
    let ConnectorServer::Remote { headers, .. } = server_of(&json!({
        "type": "http", "url": "https://a", "headers": {"Authorization": "Bearer ${T}"}
    }))
    .unwrap() else {
        panic!()
    };
    assert_eq!(
        headers["Authorization"],
        ConnectorValue::Env {
            text: "Bearer ${T}".into()
        }
    );
}

#[test]
fn an_entry_a_launch_cannot_give_says_why() {
    let reason = |entry| server_of(&entry).unwrap_err();
    assert_eq!(
        reason(json!({"type": "ws", "url": "wss://a"})).reason,
        McpJsonSkipReason::UnsupportedTransport
    );
    assert_eq!(
        reason(json!({"name": "x"})).reason,
        McpJsonSkipReason::NoCommandOrUrl
    );
    assert_eq!(
        reason(json!({"command": "  "})).reason,
        McpJsonSkipReason::NoCommandOrUrl
    );
    let field = reason(json!({"command": "x", "env": {"A": {"nested": 1}}}));
    assert_eq!(field.reason, McpJsonSkipReason::InvalidField);
    assert_eq!(field.field.as_deref(), Some("env"));
    assert_eq!(
        reason(json!({"command": "x", "args": "a b"}))
            .field
            .as_deref(),
        Some("args")
    );
}

fn env_input(text: &str) -> ConnectorValueInput {
    ConnectorValueInput::Env {
        text: text.to_string(),
    }
}

fn plain_input(text: &str) -> ConnectorValueInput {
    ConnectorValueInput::Plain {
        text: text.to_string(),
    }
}

#[test]
fn the_servers_to_create_read_as_create_connector_takes_them_in_order() {
    let servers = parse_mcp_json_servers(
        r#"{"mcpServers": {
            "github": {"type": "stdio", "command": "npx", "args": ["-y", "@gh/mcp", 3],
                       "env": {"GITHUB_TOKEN": "${GH_TOKEN}", "MODE": "ro", "DEBUG": true},
                       "cwd": "/tmp", "disabled": false},
            "linear": {"type": "sse", "url": "https://mcp.linear.app/sse",
                       "headers": {"Authorization": "Bearer ${LINEAR_TOKEN}"}},
            "docs": {"type": "http", "url": "https://docs.example.com/mcp"}
        }}"#,
    )
    .unwrap();
    let names: Vec<&str> = servers.iter().map(|server| server.name.as_str()).collect();
    assert_eq!(names, ["github", "linear", "docs"]);
    assert_eq!(
        servers[0].server,
        ConnectorServerInput::Local {
            command: "npx".to_string(),
            args: vec!["-y".to_string(), "@gh/mcp".to_string(), "3".to_string()],
            env: BTreeMap::from([
                ("GITHUB_TOKEN".to_string(), env_input("${GH_TOKEN}")),
                ("MODE".to_string(), plain_input("ro")),
                ("DEBUG".to_string(), plain_input("true")),
            ]),
            cwd: Some("/tmp".to_string()),
        }
    );
    assert_eq!(
        servers[1].server,
        ConnectorServerInput::Remote {
            url: "https://mcp.linear.app/sse".to_string(),
            transport: ConnectorTransport::Sse,
            headers: BTreeMap::from([(
                "Authorization".to_string(),
                env_input("Bearer ${LINEAR_TOKEN}")
            )]),
            oauth: None,
        }
    );
    assert!(matches!(
        servers[2].server,
        ConnectorServerInput::Remote {
            transport: ConnectorTransport::StreamableHttp,
            ..
        }
    ));
}

#[test]
fn a_bare_map_of_servers_vs_codes_servers_and_geminis_http_url_read_alike() {
    for text in [
        r#"{"files": {"command": "mcp-files"}}"#,
        r#"{"servers": {"files": {"command": "mcp-files"}}}"#,
    ] {
        let servers = parse_mcp_json_servers(text).unwrap();
        assert_eq!(servers.len(), 1, "{text}");
        assert_eq!(servers[0].name, "files");
    }
    let gemini =
        parse_mcp_json_servers(r#"{"mcpServers": {"g": {"httpUrl": "https://g.example/mcp"}}}"#)
            .unwrap();
    assert!(matches!(
        &gemini[0].server,
        ConnectorServerInput::Remote { url, .. } if url == "https://g.example/mcp"
    ));
}

#[test]
fn servers_to_create_that_are_none_or_give_no_definition_are_refused_saying_why() {
    for (text, says) in [
        ("not json", "not JSON"),
        ("[1]", "not an object"),
        (r#"{"mcpServers": {}}"#, "no MCP server"),
        (r#"{"mcpServers": []}"#, "not an object of servers"),
        (r#"{"mcpServers": {"a": 1}}"#, "`a` is not a server entry"),
        (r#"{"mcpServers": {"a": {"args": []}}}"#, "neither"),
        (
            r#"{"mcpServers": {"a": {"type": "websocket", "url": "wss://x"}}}"#,
            "transport",
        ),
        (
            r#"{"mcpServers": {"a": {"command": "x", "env": {"K": {}}}}}"#,
            "`env` is not one",
        ),
        (
            r#"{"mcpServers": {"a": {"command": "x", "args": "-y"}}}"#,
            "`args` is not one",
        ),
    ] {
        let err = parse_mcp_json_servers(text).expect_err(text).to_string();
        assert!(err.contains(says), "{text}: {err}");
    }
}
