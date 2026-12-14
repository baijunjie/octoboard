//! The outcome of `octoboardd update --to <version> --json`, printed as one JSON object on standard
//! output for the desktop application on another device to read over SSH. The object is a contract
//! between releases, described in "Updating to a given version over SSH" in
//! `docs/product/daemon-command-line.md`: what it holds only grows.

use std::io::Write;

use anyhow::{Context, Result};
use serde::Serialize;

use super::super::restart_check::{Decision, Restarted, Seen};
use crate::coordinator::handover_check::{
    ImpactRefusal, ImpactSession, ImpactTerminal, RestartVerdict,
};
use crate::platform::proc;

/// What `octoboardd update --to <version> --json` prints: one JSON object, the contract described
/// in "Updating to a given version over SSH" in `docs/product/daemon-command-line.md`. `error` is
/// there where the command failed; `version` where a build of that version is at the
/// installation's path, put there now (`replaced`) or found there already, and then `restarted`,
/// with `not_restarted` saying why where it is false.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Report {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<Failure>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replaced: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub restarted: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub not_restarted: Option<NotRestarted>,
}

/// Why the command failed: a code a program tells the cases apart by, and the sentence the command
/// says on its error output.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Failure {
    pub code: &'static str,
    pub message: String,
}

/// Why the daemon that runs was not restarted into the build put in place, with what the restart
/// would interrupt, or may, as the daemon told it (empty where it was not asked).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct NotRestarted {
    /// `would_interrupt`, `may_interrupt`, `refused` (the daemon would refuse it; `refusal` says
    /// why), `failed` (requested, and it failed or was refused), `not_requested`
    /// (`--no-restart`), `no_daemon` or `already_running` (the daemon runs that version already).
    pub reason: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refusal: Option<ImpactRefusal>,
    pub sessions: Vec<ImpactSession>,
    pub shell_terminals: Vec<ImpactTerminal>,
    pub unreached_shell_terminals: usize,
}

impl NotRestarted {
    pub(super) fn because(reason: &'static str, seen: &Seen) -> Self {
        let impact = seen.impact.as_ref();
        Self {
            reason,
            refusal: impact.and_then(|impact| impact.refusal.clone()),
            sessions: impact
                .map(|impact| impact.sessions.clone())
                .unwrap_or_default(),
            shell_terminals: impact
                .map(|impact| impact.shell_terminals.clone())
                .unwrap_or_default(),
            unreached_shell_terminals: impact.map_or(0, |impact| impact.unreached_shell_terminals),
        }
    }
}

impl Report {
    /// Records what came of the restart after a build was put in place.
    pub(super) fn restart(&mut self, restarted: Option<NotRestarted>) {
        self.restarted = Some(restarted.is_none());
        self.not_restarted = restarted;
    }
}

/// Why a restart that came to `restarted`, having seen `seen`, did not restart the daemon; `None`
/// where it did.
pub(super) fn not_restarted(restarted: Restarted, seen: &Seen) -> Option<NotRestarted> {
    let reason = match (restarted, seen.decision) {
        (Restarted::Ran(0), _) => return None,
        (Restarted::Ran(_), Some(Decision::Refused)) => "refused",
        (Restarted::Ran(_), _) => "failed",
        (Restarted::Left, None) => "not_requested",
        (Restarted::Left, _) => match seen.impact.as_ref().map(|impact| impact.verdict) {
            Some(RestartVerdict::Interrupts) => "would_interrupt",
            _ => "may_interrupt",
        },
    };
    Some(NotRestarted::because(reason, seen))
}

/// Runs `run`, which records its outcome in the report it is given, with standard output pointed
/// at the error output, so that nothing the command and the restart it makes say mixes with the
/// report, then prints the report on the original standard output; the exit status. A failure of
/// `run` itself is recorded as `failed`, with its text.
pub(super) fn print(run: impl FnOnce(&mut Report) -> Result<i32>) -> Result<i32> {
    let report_to = proc::divert_stdout_to_stderr();
    let mut report = Report::default();
    let status = match run(&mut report) {
        Ok(status) => status,
        Err(error) => {
            let message = format!("{error:#}");
            eprintln!("{message}");
            report.error = Some(Failure {
                code: "failed",
                message,
            });
            1
        }
    };
    std::io::stdout().flush().ok();
    let line = serde_json::to_string(&report).context("writing the report")?;
    match report_to {
        Some(mut file) => writeln!(file, "{line}")?,
        None => println!("{line}"),
    }
    Ok(status)
}
