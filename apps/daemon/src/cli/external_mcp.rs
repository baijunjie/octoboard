//! External access uses the same private control replies as the desktop settings panel.

use std::io::{self, Write};
use std::net::TcpStream;
use std::time::Instant;

use anyhow::{bail, ensure, Context, Result};
use clap::Subcommand;
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::{Message, WebSocket};

use crate::mcp::external::enrollment::{provision, Device};
use crate::mcp::external::{token_name, valid_secret, TOKEN_NAME_LIMIT};

use super::background::{not_running, NOT_RUNNING, RESTART_WAIT};
use super::control::{self, read_frame, WAIT};
use super::succession::{find_for_access, Found};

#[derive(Subcommand)]
pub(crate) enum Action {
    /// Enable the loopback listener. Unrevoked local tokens regain access to all workspaces.
    On,
    /// Stop new MCP calls and keep existing tokens.
    Off,
    /// Show whether MCP is enabled and the local URL when available.
    Status,
    /// Manage local access tokens even while the listener is off.
    #[command(subcommand)]
    Token(Token),
    /// Provision a managed relay locally. Enabling access still requires desktop consent.
    #[command(subcommand)]
    Device(Device),
}

#[derive(Subcommand)]
pub(crate) enum Token {
    /// Grant access as you across all workspaces. The secret is printed once to stdout.
    Create { name: String },
    /// Show the ID and name of each token without its secret.
    List,
    /// Revoke a token using its full ID from the list.
    Revoke { id: String },
}

pub(super) fn run(action: Action) -> Result<i32> {
    let owner = match find_for_access(RESTART_WAIT)? {
        Found::NotRunning { .. } => {
            eprintln!("{}", not_running());
            return Ok(NOT_RUNNING);
        }
        Found::Unrecorded => bail!("check octoboardd status and retry after startup or shutdown"),
        Found::Running { owner, .. } => owner,
    };
    ensure!(!owner.clean_up_run, "MCP is unavailable during cleanup");
    let key = owner
        .recorded_key()
        .context("cannot read the launch key. Run as the daemon user")?;
    let result = request(owner.port, &key, &action)?;
    if let Action::Device(device) = &action {
        provision(
            &crate::paths::data_dir().join("mcp"),
            device,
            io::stdin().lock(),
            io::stdout().lock(),
        )?;
    } else {
        report(&action, &result, &mut io::stdout().lock())?;
    }
    Ok(0)
}

fn request(port: u16, key: &str, action: &Action) -> Result<Value> {
    let mut socket = control::open(port, key)?;
    let deadline = Instant::now() + WAIT;
    let hello = read_frame(&mut socket, deadline)?;
    ensure!(
        hello["type"] == "hello" && hello["generation"] == crate::protocol::GENERATION,
        "incompatible daemon protocol. Update octoboardd and the daemon"
    );
    let snapshot = read_frame(&mut socket, deadline)?;
    ensure!(
        snapshot["type"] == "snapshot" && snapshot["host"]["external_mcp"] == true,
        "this daemon does not offer local MCP management. Check the daemon version and user"
    );
    let body = match action {
        Action::On | Action::Off => {
            json!({"type":"set_external_mcp","enabled":matches!(action, Action::On)})
        }
        Action::Status | Action::Device(_) | Action::Token(Token::List) => {
            json!({"type":"get_external_mcp"})
        }
        Action::Token(Token::Create { name }) => {
            let name = token_name(name).with_context(|| {
                format!("use a token name of 1 to {TOKEN_NAME_LIMIT} characters")
            })?;
            json!({"type":"issue_external_mcp_token","name":name})
        }
        Action::Token(Token::Revoke { id }) => {
            // The daemon makes revocation idempotent. Catch typos before reporting success.
            let list = send(&mut socket, "mcp-list", json!({"type":"get_external_mcp"}))?;
            ensure!(
                list["tokens"]
                    .as_array()
                    .is_some_and(|tokens| tokens.iter().any(|t| t["id"] == id.as_str())),
                "unknown token ID. Use the full ID from octoboardd mcp token list"
            );
            json!({"type":"revoke_external_mcp_token","token_id":id})
        }
    };
    send(&mut socket, "mcp-1", body)
}

fn send(socket: &mut WebSocket<TcpStream>, id: &str, mut body: Value) -> Result<Value> {
    body["id"] = json!(id);
    socket
        .send(Message::text(body.to_string()))
        .context("sending MCP request failed")?;
    let deadline = Instant::now() + WAIT;
    loop {
        let reply = read_frame(socket, deadline)
            .context("check MCP status and the token list before retrying")?;
        if reply["id"] != id {
            continue;
        }
        match reply["type"].as_str() {
            Some("external_mcp_status") => return Ok(reply),
            Some("error") => bail!("the daemon refused the MCP request"),
            _ => bail!("unexpected MCP management reply"),
        }
    }
}

fn report(action: &Action, reply: &Value, out: &mut impl Write) -> Result<()> {
    let invalid = "invalid MCP management reply";
    match action {
        Action::Device(_) => bail!("device setup has its own output"),
        Action::Token(Token::Create { .. }) => {
            let secret = reply["secret"].as_str().context(invalid)?;
            ensure!(valid_secret(secret), invalid);
            eprintln!("Save this token now. It grants access to all workspaces and cannot be shown again.");
            writeln!(out, "{secret}")?;
        }
        Action::Token(Token::List) => {
            let tokens = reply["tokens"].as_array().context(invalid)?;
            if tokens.is_empty() {
                writeln!(out, "No MCP tokens.")?;
            }
            for token in tokens {
                let id = token["id"].as_str().context(invalid)?;
                let name = token["name"].as_str().context(invalid)?;
                writeln!(out, "{id}\t{name:?}")?;
            }
        }
        Action::Token(Token::Revoke { .. }) => writeln!(out, "MCP token revoked.")?,
        Action::On | Action::Off | Action::Status => {
            let enabled = reply["enabled"].as_bool().context(invalid)?;
            ensure!(!matches!(action, Action::On) || enabled, invalid);
            ensure!(!matches!(action, Action::Off) || !enabled, invalid);
            if !enabled {
                writeln!(out, "MCP access is off. Existing tokens are kept.")?;
            } else if let Some(address) = reply["address"].as_str() {
                writeln!(out, "MCP access is on at {address}")?;
                if matches!(action, Action::On) {
                    eprintln!("Every unrevoked local MCP token grants access to all workspaces.");
                }
            } else {
                let port = reply["unavailable_port"].as_u64().context(invalid)?;
                bail!("MCP is enabled but port {port} is unavailable. Free it and run octoboardd mcp on again");
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
