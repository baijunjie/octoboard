//! `parse_mcp_json`: the servers of an MCP JSON as the connectors `create_connector` would create,
//! each checked as it would check them, without storing anything.

use std::collections::HashSet;
use std::path::Path;
use std::sync::Arc;

use anyhow::Result;

use super::{checked_name, checked_server};
use crate::coordinator::validate;
use crate::extensions::mcp_json;
use crate::protocol::{
    error_code, CodedError, Event, ExtensionKind, McpJsonSkip, McpJsonSkipReason, ParsedMcpServer,
    MCP_JSON_MAX_BYTES,
};
use crate::state::AppState;

/// `parse_mcp_json`: reads `text`, or the file at `path`, and answers with every server it holds.
pub async fn parse_mcp_json(
    state: &Arc<AppState>,
    request_id: Option<String>,
    text: Option<String>,
    path: Option<String>,
) -> Result<Option<Event>> {
    let state = state.clone();
    let servers = tokio::task::spawn_blocking(move || {
        let text = source_text(text, path)?;
        let taken = state
            .store
            .list_extensions()?
            .into_iter()
            .filter(|package| package.kind == ExtensionKind::Connector)
            .map(|package| package.name.to_lowercase())
            .collect();
        parse(&text, taken)
    })
    .await??;
    Ok(Some(Event::McpJsonParsed {
        id: request_id,
        servers,
    }))
}

/// The text to read: `text`, or the file at `path`, exactly one of them, at most
/// [`MCP_JSON_MAX_BYTES`].
fn source_text(text: Option<String>, path: Option<String>) -> Result<String> {
    match (text, path) {
        (Some(text), None) => {
            if text.len() > MCP_JSON_MAX_BYTES {
                return Err(invalid("the text is longer than 1 MiB"));
            }
            Ok(text)
        }
        (None, Some(path)) => {
            let path = validate::absolute_path(path.trim())?;
            read_file(&path)
        }
        _ => Err(invalid("give exactly one of `text` and `path`")),
    }
}

fn read_file(path: &Path) -> Result<String> {
    crate::hostfs::read_regular_text(path, MCP_JSON_MAX_BYTES).map_err(|error| {
        invalid(&format!(
            "the file `{}` could not be read: {error}",
            path.display()
        ))
    })
}

/// Every server of `text`, each with its definition as `create_connector` would store it, or why
/// it would be skipped; a name created earlier in the list counts as taken for a later one, as
/// `taken` (lower-cased) holds the library's.
pub(super) fn parse(text: &str, mut taken: HashSet<String>) -> Result<Vec<ParsedMcpServer>> {
    let entries = mcp_json::server_entries(text).map_err(|detail| invalid(&detail))?;
    Ok(entries
        .into_iter()
        .map(|(name, entry)| {
            let checked = checked_name(&name)
                .map_err(|_| skip(McpJsonSkipReason::NameInvalid, None))
                .and_then(|checked| {
                    if taken.contains(&checked.to_lowercase()) {
                        return Err(skip(McpJsonSkipReason::NameTaken, None));
                    }
                    let server = mcp_json::server_of(&entry)
                        .map_err(|unusable| skip(unusable.reason, unusable.field))?;
                    let server = checked_server(server.into_input()).map_err(|error| {
                        let (code, params, _) = crate::protocol::error_parts(&error);
                        let field = if code == error_code::PATH_NOT_ABSOLUTE {
                            Some("cwd".to_string())
                        } else {
                            params.get("field").cloned()
                        };
                        skip(McpJsonSkipReason::InvalidField, field)
                    })?;
                    Ok((checked, server))
                });
            match checked {
                Ok((checked, server)) => {
                    taken.insert(checked.to_lowercase());
                    ParsedMcpServer {
                        name,
                        server: Some(server.shown()),
                        skip: None,
                    }
                }
                Err(skip) => ParsedMcpServer {
                    name,
                    server: None,
                    skip: Some(skip),
                },
            }
        })
        .collect())
}

fn skip(reason: McpJsonSkipReason, field: Option<String>) -> McpJsonSkip {
    McpJsonSkip { reason, field }
}

fn invalid(detail: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::MCP_JSON_INVALID,
        format!("the MCP JSON cannot be read: {detail}"),
        &[],
    )
}

#[cfg(test)]
mod tests;
