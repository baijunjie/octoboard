//! A short-lived management connection. Only explicitly selected fields may reach command output.

use std::net::TcpStream;
use std::time::Instant;

use anyhow::{anyhow, bail, ensure, Context, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::{Message, WebSocket};

use crate::cli::control;

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename = "status")]
pub(super) struct Status {
    pub revision: String,
    pub origin: String,
    pub enabled: bool,
    pub service: String,
    pub failure: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename = "devices")]
pub(super) struct Roster {
    pub revision: String,
    pub devices: Vec<Device>,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename = "invitation")]
pub(super) struct Invitation {
    pub pairing: String,
    pub expires_at: i64,
    pub uri: String,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename = "pending")]
pub(super) struct Pending {
    pub expires_at: i64,
    pub client: Option<Scanner>,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename = "applied")]
pub(super) struct Applied {
    revision: String,
}

#[derive(Deserialize, Serialize)]
pub(super) struct Device {
    pub device: String,
    pub name: String,
    pub kind: String,
    pub connected: bool,
    pub paired_at: i64,
    pub last_used_at: Option<i64>,
    pub source: Source,
}

#[derive(Deserialize, Serialize)]
pub(super) struct Source {
    pub channel: String,
}

#[derive(Deserialize, Serialize, PartialEq)]
pub(super) struct Scanner {
    pub exchange: String,
    pub device: String,
    pub name: String,
    pub kind: String,
    pub code: String,
}

pub(super) fn valid_id(id: &str) -> bool {
    id.len() == 43
        && URL_SAFE_NO_PAD
            .decode(id)
            .is_ok_and(|bytes| bytes.len() == 32)
}

fn valid_name(name: &str) -> bool {
    let unsafe_text = |c: char| {
        c.is_control()
            || matches!(
                c, '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
            )
    };
    !name.is_empty()
        && name.trim() == name
        && name.len() <= 128
        && name.chars().count() <= 64
        && !name.chars().any(unsafe_text)
}

fn normalize_kind(kind: &mut String) {
    if !matches!(kind.as_str(), "computer" | "tablet" | "phone") {
        *kind = "unknown".into();
    }
}

impl Scanner {
    pub fn validate(&mut self, strict: bool) -> Result<()> {
        ensure!(valid_id(&self.device), "invalid device ID");
        normalize_kind(&mut self.kind);
        if !valid_name(&self.name) {
            ensure!(!strict, "invalid device profile");
            // An empty name is safe to return and still fails strict validation if this
            // observation is submitted for approval instead of rejection.
            self.name.clear();
        }
        ensure!(
            valid_id(&self.exchange)
                && self.code.len() == 6
                && self.code.bytes().all(|b| b.is_ascii_digit()),
            "invalid pairing comparison"
        );
        Ok(())
    }
}

pub(super) fn check_origin(origin: &str) -> Result<()> {
    // Leave DNS and port policy to the daemon. Never echo credentials or terminal escapes.
    ensure!(
        origin
            .strip_prefix("wss://")
            .is_some_and(|host| !host.is_empty()
                && host.len() <= 259
                && host.bytes().all(|b| b.is_ascii_lowercase()
                    || b.is_ascii_digit()
                    || matches!(b, b'.' | b'-' | b':'))),
        "use a Connection service address like wss://direct.example.org"
    );
    Ok(())
}

impl Status {
    fn normalize(&mut self) -> Result<()> {
        check_origin(&self.origin)?;
        if !matches!(
            self.service.as_str(),
            "online" | "offline" | "connecting" | "off"
        ) {
            self.service = "unknown".into();
        }
        if let Some(reason) = &mut self.failure {
            if !matches!(
                reason.as_str(),
                "direct_offline"
                    | "direct_key_unavailable"
                    | "direct_incompatible"
                    | "service_limited"
            ) {
                *reason = "unknown".into();
            }
        }
        Ok(())
    }

    pub fn require_known(&self) -> Result<()> {
        ensure!(
            self.service != "unknown" && self.failure.as_deref() != Some("unknown"),
            "unknown Connection service state. Update octoboardd"
        );
        Ok(())
    }
}

fn decode<T: serde::de::DeserializeOwned>(value: Value, expected: &str) -> Result<T> {
    ensure!(
        value["kind"] == expected,
        "unexpected Direct connection result"
    );
    serde_json::from_value(value).map_err(|_| anyhow!("invalid Direct connection result"))
}

const UNSUPPORTED: &str = "direct_unavailable: this daemon does not support Direct connection";

pub(super) fn refusal(code: &str) -> anyhow::Error {
    let remedy = match code {
        "direct_unavailable" => return anyhow!(UNSUPPORTED),
        "direct_forbidden" => "run as the daemon user with the original launch credential",
        "direct_limit" => "revoke a device before pairing another",
        "direct_busy" => "finish or cancel the current invitation",
        "direct_invalid_origin" => "check the Connection service address",
        "direct_origin_pinned" => {
            "turn off Direct connection and revoke all devices before changing the service"
        }
        "direct_offline" => "check the network and Connection service",
        "direct_disabled" => "turn on Direct connection first",
        "direct_key_unavailable" => "check access to protected keys",
        "direct_incompatible" => "update the incompatible endpoint",
        "direct_unknown_device" => "check the device ID with octoboardd direct list",
        "direct_stale" => "review the current state and confirm again",
        "direct_mismatch" => "the comparison did not match. Check both devices",
        "direct_expired" => "the invitation expired. Check both clocks and create a new invitation",
        "direct_cancelled" => "the invitation was cancelled or is no longer available",
        "direct_replay" => "the decision was already made. Check the device list",
        "service_limited" => "the Connection service is busy. Try again later",
        _ if !code.is_empty()
            && code.bytes().all(|b| {
                b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'.')
            }) =>
        {
            "the daemon refused the Direct connection request"
        }
        _ => return anyhow!("the daemon refused the Direct connection request"),
    };
    anyhow!("{code}: {remedy}")
}

pub(super) struct Client {
    socket: WebSocket<TcpStream>,
    sequence: u32,
    changed: bool,
}

fn supported(frame: &Value) -> Result<()> {
    ensure!(frame["host"]["direct_access"] == true, UNSUPPORTED);
    Ok(())
}

impl Client {
    pub fn open(port: u16, key: &str) -> Result<Self> {
        let mut client = Self {
            socket: control::open(port, key)?,
            sequence: 0,
            changed: false,
        };
        let start = Instant::now();
        let hello = client.read(start)?;
        ensure!(
            hello["type"] == "hello" && hello["generation"] == crate::protocol::GENERATION,
            "incompatible daemon protocol generation. Update octoboardd and the daemon"
        );
        let snapshot = client.read(start)?;
        ensure!(snapshot["type"] == "snapshot", "missing daemon snapshot");
        supported(&snapshot)?;
        Ok(client)
    }

    fn read(&mut self, start: Instant) -> Result<Value> {
        control::read_frame(&mut self.socket, start + control::WAIT)
            .map_err(|err| anyhow!("{err:#}. Check status and paired devices before retrying"))
    }

    /// Wait only for this request. A later refresh cannot change an acknowledged write.
    fn request(&mut self, operation: Value) -> Result<Value> {
        self.sequence += 1;
        let id = format!("direct-{}", self.sequence);
        let request = json!({"type":"direct","id":id,"operation":operation});
        self.socket
            .send(Message::text(request.to_string()))
            .context("sending the Direct connection request failed")?;
        let start = Instant::now();
        loop {
            let mut frame = self.read(start)?;
            match frame["type"].as_str() {
                Some("snapshot") => {
                    supported(&frame)?;
                    self.changed = true;
                }
                Some("direct_access_changed") => self.changed = true,
                _ if frame["id"] != id => continue,
                Some("direct_result") => return Ok(frame["result"].take()),
                Some("error") => return Err(refusal(frame["code"].as_str().unwrap_or_default())),
                _ => bail!("unexpected daemon reply"),
            }
        }
    }

    /// Read a consistent revision before showing the owner a change to confirm.
    pub fn state(&mut self) -> Result<(Status, Roster)> {
        for _ in 0..3 {
            self.changed = false;
            let mut status: Status = decode(self.request(json!({"kind":"status"}))?, "status")?;
            let mut roster: Roster = decode(self.request(json!({"kind":"list"}))?, "devices")?;
            if self.changed || status.revision != roster.revision {
                continue;
            }
            status.normalize()?;
            for item in &mut roster.devices {
                ensure!(valid_id(&item.device), "invalid device ID");
                if !valid_name(&item.name) {
                    item.name = "Unknown device".into();
                }
                normalize_kind(&mut item.kind);
                if !matches!(item.source.channel.as_str(), "local" | "shared_owner") {
                    item.source.channel = "unknown".into();
                }
            }
            return Ok((status, roster));
        }
        Err(refusal("direct_stale"))
    }

    pub fn apply(&mut self, operation: Value) -> Result<Applied> {
        decode(self.request(operation)?, "applied")
    }

    pub fn pending(&mut self, pairing: &str, strict: bool) -> Result<Pending> {
        let mut pending: Pending = decode(
            self.request(json!({"kind":"pending","pairing":pairing}))?,
            "pending",
        )?;
        if let Some(scanner) = &mut pending.client {
            scanner.validate(strict)?;
        }
        Ok(pending)
    }

    /// Keep the handle available for withdrawal even if decoding the rest of the reply fails.
    pub fn issue(
        &mut self,
        revision: &str,
        detached: bool,
        show: impl FnOnce(&Invitation) -> Result<()>,
    ) -> Result<Invitation> {
        let raw = self.request(json!({"kind":"issue","revision":revision,"detached":detached}))?;
        let handle = raw["pairing"].as_str().map(str::to_owned);
        let result = (|| {
            let invitation: Invitation = decode(raw, "invitation")?;
            ensure!(
                valid_id(&invitation.pairing)
                    && invitation.uri.len() <= 2048
                    && invitation
                        .uri
                        .strip_prefix("octoboard+direct://v1/")
                        .is_some_and(|s| !s.is_empty() && URL_SAFE_NO_PAD.decode(s).is_ok()),
                "invalid invitation"
            );
            show(&invitation)?;
            Ok(invitation)
        })();
        if detached && result.is_err() {
            if let Some(pairing) = handle {
                let _ = self.apply(json!({"kind":"cancel","pairing":pairing}));
            }
        }
        result
    }
}
