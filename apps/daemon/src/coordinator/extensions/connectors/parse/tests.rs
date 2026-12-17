//! `parse_mcp_json` end to end: pasted text and a chosen file, every server shown with its
//! definition or why it would be skipped, and nothing stored.

use std::collections::BTreeMap;

use super::*;
use crate::coordinator::handle;
use crate::protocol::{
    ConnectorServer, ConnectorServerInput, ConnectorTransport, ConnectorValue, RequestBody,
};
use crate::test_support::{app_state, code_of};

async fn parsed(
    state: &Arc<AppState>,
    text: Option<&str>,
    path: Option<String>,
) -> anyhow::Result<Vec<ParsedMcpServer>> {
    let reply = handle(
        state,
        Some("p".to_string()),
        RequestBody::ParseMcpJson {
            text: text.map(str::to_string),
            path,
        },
    )
    .await?;
    match reply {
        Some(Event::McpJsonParsed { servers, .. }) => Ok(servers),
        other => panic!("a parse is answered with mcp_json_parsed, not {other:?}"),
    }
}

fn reasons(servers: &[ParsedMcpServer]) -> Vec<(&str, Option<McpJsonSkipReason>)> {
    servers
        .iter()
        .map(|server| {
            (
                server.name.as_str(),
                server.skip.as_ref().map(|skip| skip.reason),
            )
        })
        .collect()
}

#[tokio::test]
async fn pasted_json_lists_every_server_marking_taken_names_and_forms_a_launch_cannot_give() {
    let (state, _dir) = app_state("parse-mcp-json");
    handle(
        &state,
        None,
        RequestBody::CreateConnector {
            detect_oauth: false,
            name: "Kept".to_string(),
            description: None,
            server: ConnectorServerInput::Local {
                command: "x".to_string(),
                args: Vec::new(),
                env: BTreeMap::new(),
                cwd: None,
            },
        },
    )
    .await
    .unwrap();
    let text = r#"{"mcpServers": {
        "github": {"command": "npx", "args": ["-y", "gh"], "env": {"TOKEN": "${GH_TOKEN}"}},
        "kept": {"command": "y"},
        "docs": {"type": "sse", "url": "https://docs.example/sse"},
        "socket": {"type": "ws", "url": "wss://a"},
        "bad name!": {"command": "z"},
        "relative": {"command": "z", "cwd": "rel/dir"},
        "GitHub": {"command": "again"}
    }}"#;
    let servers = parsed(&state, Some(text), None).await.unwrap();
    assert_eq!(
        reasons(&servers),
        [
            ("github", None),
            ("kept", Some(McpJsonSkipReason::NameTaken)),
            ("docs", None),
            ("socket", Some(McpJsonSkipReason::UnsupportedTransport)),
            ("bad name!", Some(McpJsonSkipReason::NameInvalid)),
            ("relative", Some(McpJsonSkipReason::InvalidField)),
            ("GitHub", Some(McpJsonSkipReason::NameTaken)),
        ],
        "a name taken by a connector or an earlier server of the JSON is skipped, without regard to case"
    );
    assert_eq!(
        servers[5].skip.as_ref().unwrap().field.as_deref(),
        Some("cwd")
    );
    assert_eq!(
        servers[2].server,
        Some(ConnectorServer::Remote {
            url: "https://docs.example/sse".to_string(),
            transport: ConnectorTransport::Sse,
            headers: BTreeMap::new(),
            oauth: None,
        })
    );
    let Some(ConnectorServer::Local { env, .. }) = &servers[0].server else {
        panic!("{:?}", servers[0]);
    };
    assert_eq!(
        env["TOKEN"],
        ConnectorValue::Env {
            text: "${GH_TOKEN}".to_string()
        }
    );
    let stored = state.store.list_extensions().unwrap();
    assert_eq!(stored.len(), 1, "a parse stores nothing");
}

#[tokio::test]
async fn a_chosen_file_is_read_and_a_bare_server_map_is_taken() {
    let (state, dir) = app_state("parse-mcp-json-file");
    let file = dir.join("servers.json");
    std::fs::write(&file, r#"{"files": {"command": "fs-server"}}"#).unwrap();
    let servers = parsed(&state, None, Some(file.to_string_lossy().into_owned()))
        .await
        .unwrap();
    assert_eq!(reasons(&servers), [("files", None)]);
}

#[tokio::test]
async fn text_that_is_no_server_map_and_a_wrong_source_are_refused() {
    let (state, dir) = app_state("parse-mcp-json-refused");
    for text in ["{", "[]", r#"{"mcpServers": 3}"#] {
        let refused = parsed(&state, Some(text), None).await.unwrap_err();
        assert_eq!(code_of(&refused), error_code::MCP_JSON_INVALID, "{text}");
    }
    let neither = parsed(&state, None, None).await.unwrap_err();
    assert_eq!(code_of(&neither), error_code::MCP_JSON_INVALID);
    let both = parsed(&state, Some("{}"), Some("/x".to_string()))
        .await
        .unwrap_err();
    assert_eq!(code_of(&both), error_code::MCP_JSON_INVALID);
    let missing = parsed(
        &state,
        None,
        Some(dir.join("missing.json").to_string_lossy().into_owned()),
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&missing), error_code::MCP_JSON_INVALID);
    let relative = parsed(&state, None, Some("servers.json".to_string()))
        .await
        .unwrap_err();
    assert_eq!(code_of(&relative), error_code::PATH_NOT_ABSOLUTE);
}
