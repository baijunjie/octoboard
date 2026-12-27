//! An ordinary invitation lives on its issuing connection. Only a JSON issuer detaches.

use super::{
    affirmative,
    client::{refusal, valid_id, Client, Scanner},
    Console, AUTHORITY,
};
use anyhow::{anyhow, bail, ensure, Context, Result};
use clap::{Args, Subcommand};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

#[derive(Args)]
pub(super) struct Pair {
    /// Print only the URI on stdout. Stay connected for the comparison.
    #[arg(long)]
    text: bool,
    /// Allow private output on redirected stdout. Keep pipes and recordings private.
    #[arg(long, global = true)]
    show_secret: bool,
    /// Confirm issuance or an explicit scripted decision. Never approves a scan by itself.
    #[arg(long, global = true)]
    yes: bool,
    #[command(subcommand)]
    step: Option<Step>,
}

#[derive(Subcommand, Clone, Copy)]
enum Step {
    /// Read {"pairing":"..."} from a private pipe. Check at most twice a second.
    Pending,
    /// Read pairing and the observed client from stdin after comparing both codes.
    Approve,
    /// Reject only that observed client. Read pairing and client from stdin.
    Reject,
    /// Withdraw the invitation identified by pairing on stdin.
    Cancel,
}

const POLL: Duration = Duration::from_millis(500);
pub(super) const LIFETIME: Duration = Duration::from_secs(120);
const WARNING: &str = "Keep the invitation, handle and comparison private. Terminal scrollback \
    and recorded sessions may save them.";

pub(super) fn run(
    client: &mut Client,
    console: &mut Console<'_>,
    pair: Pair,
    json: bool,
    revision: &str,
) -> Result<()> {
    let Pair {
        text,
        show_secret,
        yes,
        ..
    } = pair;
    ensure!(!text || !json, "--text is for interactive pairing only");
    ensure!(
        console.output_terminal || show_secret,
        "use --show-secret to send an invitation to redirected stdout"
    );
    ensure!(
        json || (console.input_terminal && console.error_terminal),
        "Interactive pairing needs terminal input and stderr. \
         Use pair --json --yes --show-secret for a private pipe."
    );
    writeln!(console.err, "{WARNING}\n{AUTHORITY}")?;
    if json {
        writeln!(
            console.err,
            "Issue a single-use invitation. Approval requires a separate decision after comparison."
        )?;
    }
    console.confirm(yes, json, client, revision)?;
    if !json {
        clear_terminal(console)?;
    }
    let start = Instant::now();
    let invitation = client.issue(revision, json, |invitation| {
        let remaining = remaining(start, invitation.expires_at)?;
        if json {
            return console.output(invitation, true, "");
        }
        let uri = &invitation.uri;
        writeln!(
            console.err,
            "Scan or paste on the other device within {} seconds. Press Ctrl-C to cancel.",
            remaining.as_secs()
        )?;
        if !text {
            for line in crate::cli::connection::qr_lines(uri, console.output_terminal)? {
                writeln!(console.out, "{line}")?;
            }
        }
        if text {
            writeln!(console.out, "{uri}")?;
        }
        console.out.flush()?;
        Ok(())
    })?;
    if json {
        return Ok(());
    }
    compare(
        client,
        console,
        &invitation.pairing,
        start,
        invitation.expires_at,
    )
}

fn clear_terminal(console: &Console<'_>) -> Result<()> {
    (console.clear)().context("could not discard earlier terminal input")
}

fn remaining(start: Instant, expires_at: i64) -> Result<Duration> {
    let wall = expires_at.saturating_sub(crate::time::now_millis());
    let left = LIFETIME
        .saturating_sub(start.elapsed())
        .min(Duration::from_millis(wall.max(0) as u64));
    if left.is_zero() {
        return Err(refusal("direct_expired"));
    }
    Ok(left)
}

fn compare(
    client: &mut Client,
    console: &mut Console<'_>,
    pairing: &str,
    start: Instant,
    expires_at: i64,
) -> Result<()> {
    loop {
        remaining(start, expires_at)?;
        let pending = client.pending(pairing, true)?;
        let deadline = pending.expires_at;
        let scanner = pending.client;
        ensure!(deadline == expires_at, "the invitation deadline changed");
        let left = remaining(start, expires_at)?;
        let Some(scanner) = scanner else {
            std::thread::sleep(POLL.min(left));
            continue;
        };
        // No answer typed before comparison may count as a decision.
        clear_terminal(console)?;
        writeln!(console.err, "{}", comparison(&scanner))?;
        write!(
            console.err,
            "Do the codes match and do you approve this device? [y/N] "
        )?;
        console.err.flush()?;
        let answer = console.answer(left, POLL, || {
            remaining(start, expires_at)?;
            let current = client.pending(pairing, true)?;
            ensure!(
                current.expires_at == expires_at && current.client.as_ref() == Some(&scanner),
                "the pending pairing changed or was cancelled"
            );
            Ok(())
        });
        remaining(start, expires_at)?;
        let answer = answer?;
        if answer.is_empty() {
            client.apply(json!({"kind":"cancel","pairing":pairing}))?;
            bail!("pairing cancelled");
        }
        let approve = affirmative(&answer);
        client.apply(decision(approve, pairing, &scanner))?;
        ensure!(approve, "pairing rejected");
        writeln!(console.err, "Device approved.")?;
        return Ok(());
    }
}

fn comparison(scanner: &Scanner) -> String {
    let name = if scanner.name.is_empty() {
        "Unknown device"
    } else {
        scanner.name.as_str()
    };
    format!(
        "Unverified name \u{2068}{:?}\u{2069} ({})\nDevice {}\nCompare {} on both devices.",
        name, scanner.kind, scanner.device, scanner.code
    )
}

fn decision(approve: bool, pairing: &str, scanner: &Scanner) -> Value {
    json!({
        "kind": if approve { "approve" } else { "reject" },
        "pairing": pairing,
        "device": scanner.device,
        "exchange": scanner.exchange,
        "code": scanner.code,
    })
}

#[derive(Deserialize)]
struct PrivateInput {
    pairing: String,
    client: Option<Scanner>,
}

pub(super) enum FollowUp {
    Pending(String),
    Change(Value, &'static str),
}

impl Pair {
    pub fn prepare(&self, console: &mut Console<'_>) -> Result<Option<FollowUp>> {
        let Some(step) = self.step else {
            return Ok(None);
        };
        ensure!(!self.text, "--text is for interactive pairing only");
        let yes = self.yes;
        let show_secret = self.show_secret;
        ensure!(
            !console.input_terminal,
            "supply private JSON on stdin through a pipe"
        );
        let pending = matches!(step, Step::Pending);
        ensure!(pending || yes, "confirm the scripted decision with --yes");
        if pending {
            ensure!(
                console.output_terminal || show_secret,
                "use --show-secret to send the comparison to redirected stdout"
            );
            writeln!(console.err, "{WARNING}")?;
        }
        let input = console.answer(LIFETIME, LIFETIME, || Ok(()))?;
        let PrivateInput {
            pairing,
            client: scanner,
        } = serde_json::from_str(&input).map_err(|_| anyhow!("invalid private pairing input"))?;
        ensure!(valid_id(&pairing), "invalid pairing handle");
        let (operation, message) = match step {
            Step::Pending => return Ok(Some(FollowUp::Pending(pairing))),
            Step::Cancel => (
                json!({"kind":"cancel","pairing":pairing}),
                "Invitation cancelled.",
            ),
            Step::Approve | Step::Reject => {
                let mut observed =
                    scanner.context("supply the observed client from pair pending")?;
                let approve = matches!(step, Step::Approve);
                observed.validate(approve)?;
                (
                    decision(approve, &pairing, &observed),
                    if approve {
                        "Device approved."
                    } else {
                        "Pairing rejected."
                    },
                )
            }
        };
        Ok(Some(FollowUp::Change(operation, message)))
    }
}

impl FollowUp {
    pub fn send(self, client: &mut Client, console: &mut Console<'_>, json: bool) -> Result<()> {
        match self {
            Self::Pending(pairing) => {
                let reply = client.pending(&pairing, false)?;
                let seconds = remaining(Instant::now(), reply.expires_at)?.as_secs();
                let description = reply
                    .client
                    .as_ref()
                    .map(comparison)
                    .unwrap_or_else(|| "Waiting for a device.".into());
                console.output(
                    &reply,
                    json,
                    &format!("{description}\n{seconds} seconds remaining."),
                )
            }
            Self::Change(operation, message) => {
                let reply = client.apply(operation)?;
                console.output(&reply, json, message)
            }
        }
    }
}
