//! Sending a session's MCP messages on to a connector's remote server over streamable HTTP, with the
//! sign-in's token: one `POST` of what the agent wrote, and the messages the server answers with,
//! from a JSON body or from the server-sent events of its stream.

use std::collections::{BTreeSet, HashMap};
use std::io::{BufRead, BufReader, Read};
use std::time::Duration;

use serde_json::{json, Value};

use crate::http_client::{exchange, Request};

/// The protocol version a request names before the server's `initialize` answer has said one.
pub const PROTOCOL_VERSION: &str = "2025-06-18";
/// The bound on one forwarded request, the server's whole answer included: ten minutes, as long as
/// a call to Octoboard's own tools may take (`session_tools::CALL_TIMEOUT`).
pub const FORWARD_TIMEOUT: Duration = Duration::from_secs(600);
/// The most of a server's answer that is read.
const ANSWER_LIMIT: u64 = 16 * 1024 * 1024;

/// The JSON-RPC error code a request that cannot be forwarded is answered with: one of the codes
/// the specification leaves to servers.
const FORWARD_ERROR: i64 = -32001;

/// A JSON-RPC error answering each request among the messages of `body` (one message or a batch)
/// with `text`; none for notifications and responses.
pub fn errors_for(body: &[u8], text: &str) -> Vec<Value> {
    let messages = match serde_json::from_slice::<Value>(body) {
        Ok(Value::Array(messages)) => messages,
        Ok(message) => vec![message],
        Err(_) => Vec::new(),
    };
    messages
        .iter()
        .filter(|message| message.get("method").is_some())
        .filter_map(|message| message.get("id"))
        .map(|id| {
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": {"code": FORWARD_ERROR, "message": text},
            })
        })
        .collect()
}

/// One request to forward.
pub struct Outgoing<'a> {
    pub url: &'a str,
    pub access_token: &'a str,
    /// The connector's own request headers, settled.
    pub headers: &'a [(String, String)],
    /// The server's `Mcp-Session-Id` for this session, once its `initialize` answer gave one.
    pub session_id: Option<&'a str>,
    /// The protocol version the server's `initialize` answer named.
    pub protocol_version: Option<&'a str>,
    /// What the agent wrote: one JSON-RPC message or a batch of them.
    pub body: &'a [u8],
}

/// What the server answered.
#[derive(Debug, PartialEq)]
pub enum Answer {
    /// The messages it answered with (none for a notification or a response it accepted), and
    /// the session id it gave.
    Messages {
        messages: Vec<Value>,
        session_id: Option<String>,
    },
    /// `401`: the token is not, or no longer, taken.
    Unauthorized,
    /// `404` to a request that named a session: the server ended the session.
    SessionGone,
    /// Any other status of 400 or more, with what the server said.
    Refused { status: u16, text: String },
}

/// Sends `outgoing` through the proxy `env` names, and reads the answer.
pub fn send(env: &HashMap<String, String>, outgoing: &Outgoing<'_>) -> Result<Answer, String> {
    super::check_endpoint(outgoing.url)?;
    let awaited = request_ids(outgoing.body);
    let authorization = format!("Bearer {}", outgoing.access_token);
    let mut headers: Vec<(&str, &str)> = outgoing
        .headers
        .iter()
        // The forwarding sets these itself.
        .filter(|(name, _)| {
            !["authorization", "content-type", "accept", "mcp-session-id"]
                .contains(&name.to_ascii_lowercase().as_str())
        })
        .map(|(name, value)| (name.as_str(), value.as_str()))
        .collect();
    headers.extend([
        ("Content-Type", "application/json"),
        ("Accept", "application/json, text/event-stream"),
        ("Authorization", authorization.as_str()),
        (
            "MCP-Protocol-Version",
            outgoing.protocol_version.unwrap_or(PROTOCOL_VERSION),
        ),
    ]);
    if let Some(session_id) = outgoing.session_id {
        headers.push(("Mcp-Session-Id", session_id));
    }
    let request = Request {
        method: "POST",
        timeout: FORWARD_TIMEOUT,
        https_only: false,
        headers: &headers,
        body: outgoing.body,
    };
    let proxy = crate::env_shell::proxy_for_url(env, outgoing.url)?;
    exchange(outgoing.url, proxy, &request, ANSWER_LIMIT, |head, body| {
        let status = head.status;
        if status == 401 {
            return Ok(Answer::Unauthorized);
        }
        if status == 404 && outgoing.session_id.is_some() {
            return Ok(Answer::SessionGone);
        }
        if status >= 400 {
            let mut text = String::new();
            let _ = body.take(4096).read_to_string(&mut text);
            return Ok(Answer::Refused {
                status,
                text: text.trim().to_string(),
            });
        }
        let session_id = head.header("mcp-session-id").map(str::to_string);
        let event_stream = head
            .header("content-type")
            .is_some_and(|kind| kind.to_ascii_lowercase().starts_with("text/event-stream"));
        let messages = if event_stream {
            read_events(body, awaited)?
        } else {
            let mut bytes = Vec::new();
            body.read_to_end(&mut bytes)
                .map_err(|err| format!("the server's answer could not be read: {err}"))?;
            read_json(&bytes)?
        };
        Ok(Answer::Messages {
            messages,
            session_id,
        })
    })
}

/// The ids of the requests among the messages of `body`, whose responses the forwarding waits for.
fn request_ids(body: &[u8]) -> BTreeSet<String> {
    let messages = match serde_json::from_slice::<Value>(body) {
        Ok(Value::Array(messages)) => messages,
        Ok(message) => vec![message],
        Err(_) => Vec::new(),
    };
    messages
        .iter()
        .filter(|message| message.get("method").is_some())
        .filter_map(|message| message.get("id").map(Value::to_string))
        .collect()
}

/// The messages of a JSON body: one message or a batch; none for an empty body.
fn read_json(bytes: &[u8]) -> Result<Vec<Value>, String> {
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return Ok(Vec::new());
    }
    match serde_json::from_slice::<Value>(bytes) {
        Ok(Value::Array(messages)) => Ok(messages),
        Ok(message) => Ok(vec![message]),
        Err(err) => Err(format!("the server's answer is not JSON: {err}")),
    }
}

/// The messages of the server-sent events of `body`, read until the stream ends or every request
/// of `awaited` has its response.
fn read_events(body: &mut dyn Read, mut awaited: BTreeSet<String>) -> Result<Vec<Value>, String> {
    let mut messages = Vec::new();
    let mut data = String::new();
    for line in BufReader::new(body).lines() {
        let line = line.map_err(|err| format!("the server's stream could not be read: {err}"))?;
        if line.is_empty() {
            if !data.is_empty() {
                if let Ok(message) = serde_json::from_str::<Value>(&data) {
                    let found: Vec<Value> = match message {
                        Value::Array(batch) => batch,
                        message => vec![message],
                    };
                    for message in found {
                        if message.get("method").is_none() {
                            if let Some(id) = message.get("id") {
                                awaited.remove(&id.to_string());
                            }
                        }
                        messages.push(message);
                    }
                }
                data.clear();
            }
            if awaited.is_empty() && !messages.is_empty() {
                break;
            }
            continue;
        }
        if let Some(value) = line.strip_prefix("data:") {
            if !data.is_empty() {
                data.push('\n');
            }
            data.push_str(value.strip_prefix(' ').unwrap_or(value));
        }
    }
    if !data.is_empty() {
        if let Ok(message) = serde_json::from_str::<Value>(&data) {
            messages.push(message);
        }
    }
    Ok(messages)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stream_is_read_until_every_request_has_its_response() {
        let stream =
            "event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\n\n\
                      data: {\"jsonrpc\":\"2.0\",\"id\":7,\"result\":{}}\n\n\
                      data: {\"jsonrpc\":\"2.0\",\"id\":8,\"result\":{}}\n\n";
        let awaited = request_ids(br#"{"jsonrpc":"2.0","id":7,"method":"tools/list"}"#);
        let messages = read_events(&mut stream.as_bytes(), awaited).unwrap();
        assert_eq!(messages.len(), 2, "{messages:?}");
        assert_eq!(messages[1]["id"], 7);
    }

    #[test]
    fn a_json_body_is_one_message_or_a_batch_and_an_empty_one_none() {
        assert_eq!(read_json(b"  ").unwrap(), Vec::<Value>::new());
        assert_eq!(read_json(br#"{"id":1}"#).unwrap().len(), 1);
        assert_eq!(read_json(br#"[{"id":1},{"id":2}]"#).unwrap().len(), 2);
        assert!(read_json(b"nope").is_err());
    }

    #[test]
    fn only_requests_are_awaited() {
        let ids = request_ids(
            br#"[{"id":1,"method":"a"},{"method":"notifications/x"},{"id":2,"result":{}}]"#,
        );
        assert_eq!(ids, BTreeSet::from(["1".to_string()]));
    }
}
