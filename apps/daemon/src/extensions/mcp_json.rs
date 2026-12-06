//! Reading MCP servers written in the MCP JSON most agents and editors configure them with, as
//! connector definitions (`ConnectorServer`): what `parse_mcp_json` answers with, what the console
//! session's `create_connector` creates from its `mcp_json`, and what an account's configured
//! server is turned into for a copy (`read_account_mcp_server`). The one reader of MCP JSON, so
//! that all of them read a text alike.
//!
//! A document is an object holding `mcpServers` (`servers` in VS Code's), a map of server names to
//! entries, or that map itself. An entry is a local command (`command`, `args`, `env`, `cwd`, with `type` `stdio` or
//! none) or a remote server (`url`, or Gemini's and Qwen Code's `httpUrl` or Windsurf's `serverUrl`, with `headers`, and a
//! `type` or `transport` naming streamable HTTP or SSE; a URL with no transport named is streamable
//! HTTP). A value is a string, or a number or boolean written as one; a string holding a `${`
//! reference is read as a `${VAR}` value, any other as plain text. Keys a launch has no use for
//! (`disabled`, `timeout`, `trust` and the like) are passed over. Nothing here is stored.

use std::collections::BTreeMap;

use serde_json::{Map, Value};

use anyhow::{anyhow, bail, Result};

use crate::protocol::{
    ConnectorServer, ConnectorServerInput, ConnectorTransport, ConnectorValue, McpJsonSkipReason,
};

/// Why an entry gives no definition, and which of its fields is at fault where one is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Unusable {
    pub reason: McpJsonSkipReason,
    pub field: Option<String>,
}

impl Unusable {
    fn field(field: &str) -> Self {
        Self {
            reason: McpJsonSkipReason::InvalidField,
            field: Some(field.to_string()),
        }
    }

    fn reason(reason: McpJsonSkipReason) -> Self {
        Self {
            reason,
            field: None,
        }
    }
}

/// The servers of the MCP JSON `text`, by name, in the order it writes them. Refused, with what
/// is wrong in English, for text that is not JSON or holds no map of servers.
pub(crate) fn server_entries(text: &str) -> Result<Vec<(String, Value)>, String> {
    let value: Value = serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .map_err(|error| format!("the text is not JSON: {error}"))?;
    let Value::Object(mut object) = value else {
        return Err("the JSON is not an object of MCP servers".to_string());
    };
    let servers = match object
        .remove("mcpServers")
        .or_else(|| object.remove("servers"))
    {
        Some(Value::Object(servers)) => servers,
        Some(_) => return Err("its `mcpServers` is not an object of servers".to_string()),
        None => object,
    };
    if let Some((name, _)) = servers.iter().find(|(_, entry)| !entry.is_object()) {
        return Err(format!(
            "`{name}` is not a server entry; the JSON holds neither `mcpServers` nor a map of servers"
        ));
    }
    Ok(servers.into_iter().collect())
}

/// The connector definition the MCP JSON entry `entry` describes.
pub(crate) fn server_of(entry: &Value) -> Result<ConnectorServer, Unusable> {
    let Some(object) = entry.as_object() else {
        return Err(Unusable::reason(McpJsonSkipReason::NoCommandOrUrl));
    };
    let kind = object
        .get("type")
        .or_else(|| object.get("transport"))
        .map(|kind| kind.as_str().ok_or_else(|| Unusable::field("type")))
        .transpose()?;
    let url = object
        .get("url")
        .or_else(|| object.get("httpUrl"))
        .or_else(|| object.get("serverUrl"));
    let remote = match kind {
        None => url.is_some() && !object.contains_key("command"),
        Some("stdio" | "local") => false,
        Some(kind) => {
            transport_of(kind)
                .ok_or_else(|| Unusable::reason(McpJsonSkipReason::UnsupportedTransport))?;
            true
        }
    };
    if remote {
        let url = url
            .ok_or_else(|| Unusable::reason(McpJsonSkipReason::NoCommandOrUrl))?
            .as_str()
            .ok_or_else(|| Unusable::field("url"))?
            .trim()
            .to_string();
        return Ok(ConnectorServer::Remote {
            url,
            transport: kind
                .and_then(transport_of)
                .unwrap_or(ConnectorTransport::StreamableHttp),
            headers: values(object, "headers")?,
            oauth: None,
        });
    }
    let command = object
        .get("command")
        .ok_or_else(|| Unusable::reason(McpJsonSkipReason::NoCommandOrUrl))?
        .as_str()
        .ok_or_else(|| Unusable::field("command"))?
        .trim()
        .to_string();
    if command.is_empty() {
        return Err(Unusable::reason(McpJsonSkipReason::NoCommandOrUrl));
    }
    let args = match object.get("args") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(args)) => args
            .iter()
            .map(|arg| scalar_text(arg).ok_or_else(|| Unusable::field("args")))
            .collect::<Result<_, _>>()?,
        Some(_) => return Err(Unusable::field("args")),
    };
    let cwd = match object.get("cwd") {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) if text.trim().is_empty() => None,
        Some(Value::String(text)) => Some(text.trim().to_string()),
        Some(_) => return Err(Unusable::field("cwd")),
    };
    Ok(ConnectorServer::Local {
        command,
        args,
        env: values(object, "env")?,
        cwd,
    })
}

/// One server an MCP JSON defines, by the name it is keyed by there, as `create_connector` takes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpJsonServer {
    pub name: String,
    pub server: ConnectorServerInput,
}

/// The servers the MCP JSON `text` defines, in the order it writes them, for a caller that creates
/// them as they are. Refused, saying what is wrong in English, where it is not JSON, holds no map
/// of servers, holds none, or a server gives no definition a connector can have. What is read is not
/// checked against the library's rules: `checked_server` does that.
pub fn parse_mcp_json_servers(text: &str) -> Result<Vec<McpJsonServer>> {
    let entries =
        server_entries(text).map_err(|detail| anyhow!("the MCP JSON cannot be read: {detail}"))?;
    if entries.is_empty() {
        bail!("the MCP JSON defines no MCP server");
    }
    entries
        .into_iter()
        .map(|(name, entry)| {
            let server = server_of(&entry).map_err(|unusable| anyhow!(unusable.saying(&name)))?;
            Ok(McpJsonServer {
                name,
                server: server.into_input(),
            })
        })
        .collect()
}

impl Unusable {
    /// Why the server `name` gives no definition, in English.
    fn saying(&self, name: &str) -> String {
        match (&self.reason, &self.field) {
            (McpJsonSkipReason::InvalidField, Some(field)) => {
                format!("the MCP server `{name}`'s `{field}` is not one a connector can have")
            }
            (McpJsonSkipReason::UnsupportedTransport, _) => {
                format!("the MCP server `{name}`'s transport is not one a connector can have")
            }
            _ => format!("the MCP server `{name}` has neither a `command` nor a `url`"),
        }
    }
}

/// The transport a `type` or `transport` names; `None` for one no connector can be.
fn transport_of(kind: &str) -> Option<ConnectorTransport> {
    match kind.to_ascii_lowercase().replace(['-', '_'], "").as_str() {
        "http" | "streamablehttp" | "streamable" => Some(ConnectorTransport::StreamableHttp),
        "sse" => Some(ConnectorTransport::Sse),
        _ => None,
    }
}

/// The map `field` of `object` as connector values; an absent or null one is empty.
fn values(
    object: &Map<String, Value>,
    field: &str,
) -> Result<BTreeMap<String, ConnectorValue>, Unusable> {
    match object.get(field) {
        None | Some(Value::Null) => Ok(BTreeMap::new()),
        Some(Value::Object(entries)) => entries
            .iter()
            .map(|(name, value)| {
                let text = scalar_text(value).ok_or_else(|| Unusable::field(field))?;
                Ok((name.clone(), value_of(text)))
            })
            .collect(),
        Some(_) => Err(Unusable::field(field)),
    }
}

/// `text` as a connector value: a `${VAR}` value where it holds a reference, else plain.
pub(crate) fn value_of(text: String) -> ConnectorValue {
    if text.contains("${") {
        ConnectorValue::Env { text }
    } else {
        ConnectorValue::Plain { text }
    }
}

/// A string as it is, a number or boolean as it is written; `None` for anything else.
fn scalar_text(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        Value::Bool(flag) => Some(flag.to_string()),
        _ => None,
    }
}

#[cfg(test)]
mod tests;
