//! `octoboardd connector` — the server a launch gives a session for a connector whose remote server
//! signs in with OAuth, in place of that server: one child process per session and connector.
//!
//! It holds no state and speaks no MCP of its own. Each JSON-RPC message the agent writes on its
//! standard input (one per line, as MCP's stdio transport has it) is posted as it is to the daemon,
//! or the holder that runs the session (`POST /connector/:token/:id`, with `/:server` for a plugin's
//! MCP server, started with `--server`), which forwards it to the
//! connector's server with Octoboard's sign-in and answers with the messages to write back
//! (`crate::coordinator::extensions::forward_to_connector`). So the agent reaches the server signed
//! in, whatever its own OAuth support, and never holds or refreshes the token. A stdio child
//! rather than an HTTP endpoint for the same reasons as Octoboard's own server (see
//! `crate::mcp`).
//!
//! The token says which launch the messages come from, the key is read from the session's key
//! file, as for Octoboard's own server. Each message is forwarded on a thread of its own, so a
//! long call does not hold the others back; where the daemon cannot be reached, each request is
//! answered with an error saying why.
//!
//! **Stdout belongs to the MCP protocol alone**, which is why this mode installs no tracing
//! subscriber.

use std::io::{BufRead, Write};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;

/// The bound on each step of one forwarding: past the daemon's own bound on the server's answer.
const BRIDGE_TIMEOUT: Duration =
    Duration::from_secs(crate::extensions::oauth::forward::FORWARD_TIMEOUT.as_secs() + 60);

/// Runs the bridge until the agent closes its standard input.
pub fn run(
    id: &str,
    server: Option<&str>,
    port: u16,
    key_file: &Path,
    token: &str,
) -> anyhow::Result<()> {
    // A key file that cannot be read is a key the daemon refuses, which every message is then
    // answered with.
    let key = Arc::new(crate::key_file::read(key_file).unwrap_or_default());
    let mut path = format!(
        "/connector/{}/{}",
        crate::text::percent_encode(token, ""),
        crate::text::percent_encode(id, "")
    );
    if let Some(server) = server {
        path.push('/');
        path.push_str(&crate::text::percent_encode(server, ""));
    }
    let path = Arc::new(path);
    let out = Arc::new(Mutex::new(std::io::stdout()));
    let mut forwarding = Vec::new();
    for line in std::io::stdin().lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let (key, path, out) = (key.clone(), path.clone(), out.clone());
        forwarding.push(std::thread::spawn(move || {
            let answer = crate::loopback::post(port, &key, &path, line.as_bytes(), BRIDGE_TIMEOUT);
            let messages = messages_of(answer, line.as_bytes());
            write_messages(&out, &messages);
        }));
        forwarding.retain(|thread| !thread.is_finished());
    }
    // The answers still on their way are written before the bridge ends.
    for thread in forwarding {
        let _ = thread.join();
    }
    Ok(())
}

/// The messages to write back for `sent`: the daemon's, or where it answered none, an error for
/// each request `sent` holds.
fn messages_of(answer: std::io::Result<Vec<u8>>, sent: &[u8]) -> Vec<Value> {
    let failure = match answer {
        Ok(body) => match serde_json::from_slice::<Value>(&body) {
            Ok(Value::Object(mut answer)) => match answer.remove("messages") {
                Some(Value::Array(messages)) => return messages,
                _ => "Octoboard answered with something unreadable".to_string(),
            },
            _ => "Octoboard answered with something unreadable".to_string(),
        },
        Err(err) if crate::loopback::is_no_daemon(&err) => {
            "Octoboard could not be reached: no daemon is running".to_string()
        }
        Err(err) if crate::loopback::error_status(&err) == Some(404) => {
            "this version of Octoboard does not forward to connectors; restart the session"
                .to_string()
        }
        Err(err) => format!("Octoboard could not be reached: {err}"),
    };
    crate::extensions::oauth::forward::errors_for(
        sent,
        &format!("The connector could not be reached: {failure}."),
    )
}

/// Writes each of `messages` as a line of its own, all of them together.
fn write_messages(out: &Mutex<std::io::Stdout>, messages: &[Value]) {
    if messages.is_empty() {
        return;
    }
    let mut out = out
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    for message in messages {
        let _ = writeln!(out, "{message}");
    }
    let _ = out.flush();
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_daemons_messages_are_written_back_and_a_failure_answers_each_request() {
        let sent = br#"{"jsonrpc":"2.0","id":3,"method":"tools/list"}"#;
        let answered = messages_of(
            Ok(br#"{"messages":[{"jsonrpc":"2.0","id":3,"result":{}}]}"#.to_vec()),
            sent,
        );
        assert_eq!(answered, vec![json!({"jsonrpc":"2.0","id":3,"result":{}})]);

        let failed = messages_of(
            Err(std::io::Error::new(
                std::io::ErrorKind::ConnectionRefused,
                "refused",
            )),
            sent,
        );
        assert_eq!(failed.len(), 1);
        assert_eq!(failed[0]["id"], 3);
        let text = failed[0]["error"]["message"].as_str().unwrap();
        assert!(text.contains("could not be reached"), "{text}");

        let notification = br#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#;
        assert!(messages_of(Ok(b"nonsense".to_vec()), notification).is_empty());
    }
}
