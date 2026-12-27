//! Owner commands for Direct connection on the running daemon.

mod client;
mod pairing;
#[cfg(test)]
mod tests;

use std::io::{self, IsTerminal, Read, Write};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, ensure, Context, Result};
use clap::{Args, Subcommand};
use serde_json::json;

use super::background::{not_running, NOT_RUNNING, RESTART_WAIT};
use super::succession::{find_for_direct, Found};
use client::{Client, Device, Status};

#[derive(Args)]
pub(crate) struct Options {
    /// Print one JSON result. For pair this issues a detached invitation.
    #[arg(long, global = true)]
    json: bool,
    #[command(subcommand)]
    action: Action,
}

#[derive(Subcommand)]
enum Action {
    /// Show the Connection service address, state and any failure.
    Status,
    /// Show paired devices, including while Direct connection is off.
    List,
    /// Enable Direct connection and restore unrevoked devices.
    On {
        /// Connection service address, for example wss://direct.example.org.
        #[arg(long)]
        service: Option<String>,
        #[command(flatten)]
        confirm: Confirmation,
    },
    /// Disconnect all devices and cancel invitations. Keep pairings.
    Off {
        #[command(flatten)]
        confirm: Confirmation,
    },
    /// Remove a paired device and disconnect it immediately.
    Revoke {
        /// Full ID from `direct list`.
        #[arg(value_name = "DEVICE-ID", allow_hyphen_values = true)]
        device: String,
        #[command(flatten)]
        confirm: Confirmation,
    },
    /// Issue a private invitation. Compare both codes before approving.
    Pair(pairing::Pair),
}

#[derive(Args)]
struct Confirmation {
    /// Confirm this change without a prompt. Required for JSON or unattended use.
    #[arg(long)]
    yes: bool,
}

struct Console<'a> {
    input_terminal: bool,
    output_terminal: bool,
    error_terminal: bool,
    out: &'a mut dyn Write,
    err: &'a mut dyn Write,
    read: &'a mut dyn FnMut() -> Receiver<Result<String>>,
    clear: fn() -> io::Result<()>,
    heartbeat: Duration,
}

const INPUT_WAIT: Duration = Duration::from_secs(120);
const HEARTBEAT: Duration = Duration::from_secs(5);

/// A blocked stdin must not prevent heartbeats or hold up expiry. Only one reader can be
/// outstanding: a failed wait ends this command and its process.
fn read_input() -> Receiver<Result<String>> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        let result = std::io::BufRead::read_line(&mut io::stdin().lock().take(4097), &mut line)
            .context("could not read input")
            .and_then(|_| {
                ensure!(line.len() <= 4096, "input is too long");
                Ok(line)
            });
        let _ = tx.send(result);
    });
    rx
}

fn clear_input() -> io::Result<()> {
    use std::io::BufRead;
    let mut stdin = io::stdin().lock();
    // consume clamps to the buffered bytes without filling the buffer from the terminal.
    stdin.consume(usize::MAX / 2);
    crate::platform::term::flush_terminal_input()
}

impl Console<'_> {
    fn answer(
        &mut self,
        wait: Duration,
        interval: Duration,
        mut tick: impl FnMut() -> Result<()>,
    ) -> Result<String> {
        let deadline = Instant::now() + wait;
        let input = (self.read)();
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            ensure!(!left.is_zero(), "input timed out");
            match input.recv_timeout(interval.min(left)) {
                Ok(line) => return line,
                Err(RecvTimeoutError::Disconnected) => bail!("could not read input"),
                Err(RecvTimeoutError::Timeout) if Instant::now() >= deadline => {
                    bail!("input timed out")
                }
                Err(RecvTimeoutError::Timeout) => tick()?,
            }
        }
    }

    fn confirm(
        &mut self,
        yes: bool,
        json: bool,
        client: &mut Client,
        revision: &str,
    ) -> Result<()> {
        if yes {
            return Ok(());
        }
        ensure!(
            !json && self.input_terminal && self.error_terminal,
            "use --yes to confirm an unattended change"
        );
        write!(self.err, "Continue? [y/N] ")?;
        self.err.flush()?;
        let answer = self.answer(INPUT_WAIT, self.heartbeat, || {
            let (status, _) = client.state()?;
            if status.revision != revision {
                return Err(client::refusal("direct_stale"));
            }
            Ok(())
        })?;
        ensure!(affirmative(&answer), "cancelled");
        Ok(())
    }

    fn output(&mut self, reply: &impl serde::Serialize, json: bool, message: &str) -> Result<()> {
        if json {
            serde_json::to_writer(&mut self.out, reply)?;
            writeln!(self.out)?;
        } else {
            writeln!(self.out, "{message}")?;
        }
        self.out.flush()?;
        Ok(())
    }
}

fn affirmative(answer: &str) -> bool {
    matches!(answer.trim().to_ascii_lowercase().as_str(), "y" | "yes")
}

pub(super) fn run(options: Options) -> i32 {
    execute(options).unwrap_or_else(|err| {
        eprintln!("{err:#}");
        1
    })
}

fn execute(options: Options) -> Result<i32> {
    let mut console = Console {
        input_terminal: io::stdin().is_terminal(),
        output_terminal: io::stdout().is_terminal(),
        error_terminal: io::stderr().is_terminal(),
        out: &mut io::stdout(),
        err: &mut io::stderr(),
        read: &mut read_input,
        clear: clear_input,
        heartbeat: HEARTBEAT,
    };
    let found = find_for_direct(RESTART_WAIT);
    let Some(owner) = owner(found)? else {
        eprintln!("{} for this user", not_running());
        return Ok(NOT_RUNNING);
    };
    let key = owner.recorded_key().ok_or_else(|| {
        anyhow!("cannot read the launch key. Run as the daemon user and check file permissions")
    })?;

    let host = crate::platform::net::host_name().unwrap_or_else(|| "this computer".into());
    act(
        || Client::open(owner.port, &key),
        options,
        &mut console,
        &host,
    )?;
    Ok(0)
}

fn owner(found: Result<Found>) -> Result<Option<crate::owner_record::Owner>> {
    match found {
        Ok(Found::Running { owner, .. }) if !owner.clean_up_run => Ok(Some(owner)),
        Ok(Found::Running { .. }) => bail!("Direct connection is unavailable during cleanup"),
        Ok(Found::NotRunning { .. }) => Ok(None),
        Ok(Found::Unrecorded) => {
            bail!(
                "Daemon startup, shutdown or handover has not settled. \
                   Check octoboardd status and retry."
            )
        }
        Err(err)
            if err
                .downcast_ref::<io::Error>()
                .is_some_and(|e| e.kind() == io::ErrorKind::PermissionDenied) =>
        {
            bail!("Permission denied. Run as the daemon user.")
        }
        Err(err) => Err(err),
    }
}

fn describe(d: &Device) -> String {
    let connected = if d.connected {
        "connected"
    } else {
        "disconnected"
    };
    let last = d
        .last_used_at
        .map(crate::time::readable_utc_minute)
        .unwrap_or_else(|| "never".into());
    let source = match d.source.channel.as_str() {
        "local" => "local application or command line",
        "shared_owner" => "remote window or browser",
        _ => "unknown source",
    };
    format!(
        "{}  \u{2068}{:?}\u{2069} ({}, {connected})  paired {}  last used {last}  via {source}",
        d.device,
        d.name,
        d.kind,
        crate::time::readable_utc_minute(d.paired_at)
    )
}

const AUTHORITY: &str = "A paired device can run commands as your user and retain access after \
    browser and SSH key rotation. Revoke devices separately.";
const DISCLOSURE: &str = "The Connection service sees both IP addresses, timing, room IDs, candidate \
    addresses, public identity keys and temporary certificate fingerprints. It can link reconnects \
    to this computer. The STUN operator sees source addresses and timing. This also applies to \
    self-hosting. Traffic goes directly between devices. If the network blocks it, try SSH manually.";

fn roster_text(devices: &[Device]) -> String {
    if devices.is_empty() {
        "No paired devices.".into()
    } else {
        devices.iter().map(describe).collect::<Vec<_>>().join("\n")
    }
}

fn report(status: &Status, console: &mut Console<'_>, json: bool) -> Result<()> {
    let state = if status.enabled { "on" } else { "off" };
    let mut message = format!(
        "Direct connection is {state}. Connection service {} is {}.",
        status.origin, status.service
    );
    if let Some(reason) = &status.failure {
        if reason == "unknown" {
            message.push_str(" Unknown service failure. Update octoboardd.");
        } else {
            message.push_str(&format!(" {}.", client::refusal(reason)));
        }
    }
    console.output(status, json, &message)?;
    status.require_known()
}

/// Scripted steps consume their private input before the control socket is opened.
fn act(
    open: impl FnOnce() -> Result<Client>,
    options: Options,
    console: &mut Console<'_>,
    host: &str,
) -> Result<()> {
    let Options { json, action } = options;
    if let Action::Pair(pair) = &action {
        if let Some(step) = pair.prepare(console)? {
            return step.send(&mut open()?, console, json);
        }
    }
    let mut client = open()?;
    let (status, list) = client.state()?;
    let revision = &status.revision;
    let devices = &list.devices;
    let change = match action {
        Action::Status => return report(&status, console, json),
        Action::List => return console.output(&list, json, &roster_text(devices)),
        Action::Pair(pair) => {
            status.require_known()?;
            return pairing::run(&mut client, console, pair, json, revision);
        }
        Action::On { service, confirm } => {
            let target = enable_prompt(console, host, &status, service.as_deref(), devices)?;
            (
                json!({"kind":"enable","revision":revision,"origin":target}),
                confirm,
                "Direct connection enabled. Use octoboardd direct pair to invite a device.",
            )
        }
        Action::Off { confirm } => {
            writeln!(
                console.err,
                "Turn off Direct connection on {host:?}? This cancels invitations and disconnects \
                 devices. Turning it back on restores all unrevoked devices."
            )?;
            for d in devices {
                writeln!(console.err, "{}", describe(d))?;
            }
            (
                json!({"kind":"disable","revision":revision}),
                confirm,
                "Direct connection disabled.",
            )
        }
        Action::Revoke { device, confirm } => {
            ensure!(
                client::valid_id(&device),
                "invalid device ID. Use the full ID from octoboardd direct list"
            );
            let target = devices
                .iter()
                .find(|d| d.device == device)
                .ok_or_else(|| client::refusal("direct_unknown_device"))?;
            writeln!(
                console.err,
                "Revoke Direct connection on {host:?} for this device?\n{}\n\
                 This disconnects it immediately. Sessions and other access remain. \
                 Commands already run cannot be undone.",
                describe(target)
            )?;
            (
                json!({"kind":"revoke","device":device,"revision":revision}),
                confirm,
                "Device access revoked.",
            )
        }
    };
    let (operation, confirmation, done) = change;
    ensure!(
        confirmation.yes || console.output_terminal,
        "use --yes to confirm an unattended change"
    );
    console.confirm(confirmation.yes, json, &mut client, revision)?;
    let result = client.apply(operation)?;
    console.output(&result, json, done)
}

fn enable_prompt<'a>(
    console: &mut Console<'_>,
    host: &str,
    status: &'a Status,
    service: Option<&'a str>,
    devices: &[Device],
) -> Result<&'a str> {
    status.require_known()?;
    let target = service.unwrap_or(&status.origin);
    client::check_origin(target)?;
    writeln!(
        console.err,
        "Enable Direct connection on {host:?} through {target}?\n{AUTHORITY}\n{DISCLOSURE}"
    )?;
    if !devices.is_empty() {
        writeln!(
            console.err,
            "Access returns for these paired devices:\n{}",
            roster_text(devices)
        )?;
    }
    Ok(target)
}
