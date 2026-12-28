//! Direct management checks at dispatch and again under the pairing claim.
use crate::authority::Principal;
use crate::protocol::{error_code, CodedError, DirectClient, DirectOperation};

pub(crate) mod host;

#[cfg(test)]
mod tests;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    Unavailable,
    Forbidden,
    Stale,
    InvalidOrigin,
    InvalidName,
    OriginPinned,
    Disabled,
    Offline,
    Busy,
    Expired,
    Cancelled,
    Replay,
    Mismatch,
    UnknownDevice,
    KeyUnavailable,
    Unsaved,
    Storage(&'static str),
    Stopping,
    Incompatible,
    Limit,
}

impl Refusal {
    pub(crate) fn storage(error: crate::store::StoreError) -> Self {
        tracing::warn!(%error, "Direct storage operation failed");
        let error = anyhow::Error::from(error);
        let cause = error
            .downcast_ref::<CodedError>()
            .filter(|error| error.code == error_code::STORE_WRITE_FAILED)
            .and_then(|error| error.params.get("cause"));
        Self::Storage(match cause.map(String::as_str) {
            Some("access") => "access",
            Some("disk_full") => "disk_full",
            _ => "other",
        })
    }

    pub(crate) fn from_storage(error: octoboard_direct::Error) -> Self {
        match error {
            octoboard_direct::Error::Internal => Self::Storage("other"),
            _ => Self::KeyUnavailable,
        }
    }

    pub fn error(self) -> anyhow::Error {
        let (code, message) = match self {
            Self::Unavailable => (error_code::DIRECT_UNAVAILABLE, "This daemon does not support direct connection."),
            Self::Forbidden => (error_code::DIRECT_FORBIDDEN, "This connection does not have permission to manage direct connection."),
            Self::Stale => (error_code::DIRECT_STALE, "This request is out of date. Check the current status."),
            Self::InvalidName => return CodedError::raised(
                error_code::UNREADABLE_REQUEST, "Invalid Direct device name.",
                &[("detail", "Expected a display name of 1 to 64 characters and at most 128 UTF-8 bytes without control characters.")],
            ),
            Self::InvalidOrigin => (error_code::DIRECT_INVALID_ORIGIN, "Enter a valid service address."),
            Self::OriginPinned => (error_code::DIRECT_ORIGIN_PINNED, "You cannot change the service address while direct connection is on or devices are paired."),
            Self::Disabled => (error_code::DIRECT_DISABLED, "Direct connection is off."),
            Self::Offline => (error_code::DIRECT_OFFLINE, "The connection service is offline."),
            Self::Busy => (error_code::DIRECT_BUSY, "Pairing is already in progress."),
            Self::Expired => (error_code::DIRECT_EXPIRED, "The invitation expired. Create a new one."),
            Self::Cancelled => (error_code::DIRECT_CANCELLED, "Pairing was cancelled."),
            Self::Replay => (error_code::DIRECT_REPLAY, "This invitation has already been used."),
            Self::Mismatch => (error_code::DIRECT_MISMATCH, "The pairing details do not match."),
            Self::UnknownDevice => (error_code::DIRECT_UNKNOWN_DEVICE, "The device is no longer paired."),
            Self::KeyUnavailable => (error_code::DIRECT_KEY_UNAVAILABLE, "The daemon could not read the direct connection keys."),
            Self::Storage(cause) => return CodedError::raised(error_code::STORE_WRITE_FAILED,
                "The daemon could not read or write its direct connection data.",
                &[("cause",cause),("detail","Direct connection data is unavailable.")]),
            Self::Stopping => (error_code::DAEMON_SHUTTING_DOWN, "The daemon is stopping."),
            Self::Unsaved => (error_code::DIRECT_DISCONNECT_UNSAVED, "Access was blocked, but the change could not be saved. Restarting the daemon may restore access."),
            Self::Incompatible => (error_code::DIRECT_INCOMPATIBLE, "The direct connection versions are incompatible."),
            Self::Limit => (error_code::DIRECT_LIMIT, "The paired device limit has been reached. Revoke a pairing before pairing another device."),
        };
        CodedError::raised(code, message, &[])
    }
}

/// Observations at the commit point, while the pairing claim is held. A missing claim covers
/// withdrawal, restart or an invalid handle. Keep a consumed claim through its replay window.
pub struct PairingClaim<'a> {
    pub issuer: Issuer<'a>,
    pub enabled: bool,
    pub channel_active: bool,
    pub consumed: bool,
    /// Invitation expiry projected onto the local monotonic clock at issue.
    pub expires_at: i64,
    /// Local monotonic limit for the owner’s decision, independent of the dial timeout.
    pub decision_deadline: i64,
    pub client: Option<&'a DirectClient>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Issuer<'a> {
    Connection(&'a str),
    /// An authenticated handle on the same daemon's local launch-key endpoint.
    Detached,
}

impl DirectOperation {
    /// The caller must resolve the private handle and recheck live admission under the same
    /// claim. A decision never authorizes a different exchange, even for the same device.
    pub fn authorize(
        &self,
        principal: Principal,
        connection: &str,
        revision: &str,
        now: i64,
        claim: Option<PairingClaim<'_>>,
    ) -> Result<(), Refusal> {
        use Refusal::*;
        if !principal.allows(self.authority()) {
            return Err(Forbidden);
        }
        match self {
            Self::Status | Self::List => return Ok(()),
            Self::Enable { revision: base, .. }
            | Self::Disable { revision: base }
            | Self::Issue { revision: base, .. }
            | Self::Rename { revision: base, .. }
            | Self::Revoke { revision: base, .. } => {
                return if base == revision { Ok(()) } else { Err(Stale) };
            }
            Self::Pending { .. }
            | Self::Cancel { .. }
            | Self::Approve { .. }
            | Self::Reject { .. } => {}
        }
        let claim = claim.ok_or(Cancelled)?;
        match claim.issuer {
            Issuer::Connection(issuer) if issuer != connection => return Err(Forbidden),
            Issuer::Detached if principal != Principal::LocalLaunch => return Err(Forbidden),
            _ => {}
        }
        if claim.consumed {
            return Err(Replay);
        }
        if !claim.enabled {
            return Err(Disabled);
        }
        if now >= claim.expires_at || now >= claim.decision_deadline {
            return Err(Expired);
        }
        if let Self::Approve {
            exchange,
            device,
            code,
            ..
        }
        | Self::Reject {
            exchange,
            device,
            code,
            ..
        } = self
        {
            if !claim.channel_active {
                return Err(Cancelled);
            }
            let client = claim.client.ok_or(Stale)?;
            if *exchange != client.exchange || *device != client.device || *code != client.code {
                return Err(Mismatch);
            }
        }
        Ok(())
    }
}
