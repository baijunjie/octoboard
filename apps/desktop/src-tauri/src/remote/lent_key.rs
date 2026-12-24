//! Signing in to a saved daemon once with the key of another one: a new saved daemon whose owner
//! chose, in the form that adds it, to use the key of a device they already have, for an address
//! that leads to the same account of the same host (a host reached over the local network and over
//! a VPN, say).
//!
//! The other one, the lender, gives three things and no more: the account its key was accepted for,
//! the host key it was accepted under, and its private key, read from the credential store for this
//! connection. The account and the host key are those recorded when the key itself signed in
//! (`Entry::proven_key_place`), not what the lender's entry or the SSH configuration says now: a
//! lender whose key an earlier build installed lends nothing until it has signed in with it. The
//! connection goes to the address of the daemon being added, never to the lender's, which may not
//! be reachable any more. Nothing is sent that proves who the owner is unless the account is the
//! lender's and the host shows that very host key; the owner is not asked to confirm one instead.
//!
//! The connection is made to give the new daemon a key of its own (`connect::settle_key`), which it
//! signs in with from then on. The lender's key is not copied, no entry says who lent one, and the
//! connection does not sign in with it a second time (`ssh::Secret::Spent`), so taking either
//! daemon's key back leaves the other's as it is.

use super::device_key;
use super::entries::{same_fingerprint, Entry};
use super::outcome::{ConnectOutcome, ConnectRequest, LentKeyProblem};
use super::saved::Saved;
use super::ssh::{ConnectError, Secret, Target};
use super::ssh_config;

/// Another saved daemon's key asked for a connection.
pub struct Loan {
    /// The saved daemon asked, as it is saved now; `None` where it is not saved any more.
    pub lender: Option<Entry>,
}

impl Loan {
    /// What `request` asks to be lent for `entry`: nothing where it names no lender, and nothing
    /// where `entry` has a key of its own by now, which is then the only one it signs in with.
    pub fn asked(entry: &Entry, request: &ConnectRequest, lender: Option<Entry>) -> Option<Self> {
        (request.lent_by.is_some() && !entry.has_device_key()).then_some(Self { lender })
    }

    /// The SSH target of a connection to `entry` that signs in with the lender's key, or why the
    /// key is not lent.
    pub fn target(&self, saved: &Saved<'_>, entry: &Entry) -> Result<Target, ConnectOutcome> {
        let home = saved.home.as_deref();
        let lender = self
            .lender
            .as_ref()
            .filter(|lender| lender.id != entry.id && lender.has_device_key())
            .ok_or(LentKeyProblem::Gone)?;
        let (account, pinned) = lender.proven_key_place().ok_or(LentKeyProblem::NotProven)?;
        let resolved = ssh_config::resolve_entry(home, entry)?;
        if resolved.user != account {
            return Err(LentKeyProblem::Account {
                lender: account.to_owned(),
                entry: resolved.user,
            }
            .into());
        }
        // A host key the owner pinned for the new daemon has to be the lender's too.
        if let Some(own) = &entry.fingerprint {
            if !same_fingerprint(own, pinned) {
                return Err(LentKeyProblem::HostKey {
                    expected: pinned.to_owned(),
                    actual: own.clone(),
                }
                .into());
            }
        }
        let key = device_key::load(saved.store, &saved.service, &lender.id)
            .ok_or(LentKeyProblem::Gone)?;
        Ok(Target {
            host: resolved.hostname,
            port: resolved.port,
            user: resolved.user,
            secret: Secret::LentKey(key),
            pinned: Some(pinned.to_owned()),
        })
    }
}

/// Why a connection that would have signed in with a lent key was not made.
pub fn refusal(err: ConnectError) -> ConnectOutcome {
    match err {
        ConnectError::HostKeyMismatch { expected, actual } => {
            LentKeyProblem::HostKey { expected, actual }.into()
        }
        ConnectError::AuthFailed(_) => LentKeyProblem::Refused.into(),
        other => other.into(),
    }
}
