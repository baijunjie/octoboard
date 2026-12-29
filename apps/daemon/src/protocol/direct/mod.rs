//! Direct management and the public receipt of a completed pairing.

use serde::{Deserialize, Serialize};

#[cfg(test)]
mod tests;

/// A management operation. The daemon derives authority and source from the live connection.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DirectOperation {
    Status,
    /// Set the WSS origin and turn on Direct after confirmation. A pinned origin cannot be moved.
    Enable {
        revision: String,
        origin: String,
    },
    Disable {
        revision: String,
    },
    /// A detached handle is available only on the local launch-key path for scripted pairing.
    Issue {
        revision: String,
        detached: bool,
    },
    Pending {
        pairing: String,
    },
    Cancel {
        pairing: String,
    },
    /// Echo the exact pending client and the code the owner compared.
    Approve {
        pairing: String,
        exchange: String,
        device: String,
        code: String,
    },
    Reject {
        pairing: String,
        exchange: String,
        device: String,
        code: String,
    },
    List,
    /// Change only the name the host displays for this pairing.
    Rename {
        revision: String,
        device: String,
        name: String,
    },
    Revoke {
        revision: String,
        device: String,
    },
}

/// The outcome of a Direct operation, visible only on the connection that asked.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DirectResult {
    Status {
        revision: String,
        origin: String,
        enabled: bool,
        service: DirectService,
        failure: Option<DirectFailure>,
    },
    Devices {
        revision: String,
        devices: Vec<DirectDevice>,
    },
    /// Secret. The QR rows encode the URI, one character (0 or 1) per module, no quiet zone.
    Invitation {
        pairing: String,
        expires_at: i64,
        uri: String,
        qr: Vec<String>,
    },
    /// A null client means no authenticated exchange awaits a decision yet.
    Pending {
        expires_at: i64,
        client: Option<DirectClient>,
    },
    Applied {
        revision: String,
    },
}

// A request can contain a bearer handle. Even the QR pixels in a reply recover the secret.
impl std::fmt::Debug for DirectOperation {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("DirectOperation [redacted]")
    }
}
impl std::fmt::Debug for DirectResult {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("DirectResult [redacted]")
    }
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DirectService {
    Off,
    Connecting,
    Online,
    Offline,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DirectFailure {
    #[serde(rename = "direct_offline")]
    Offline,
    #[serde(rename = "direct_key_unavailable")]
    KeyUnavailable,
    #[serde(rename = "direct_incompatible")]
    Incompatible,
    // The connection service is busy or has reached a usage limit. Retry later.
    ServiceLimited,
}

/// An authenticated pairing attempt on the current channel. The name is unverified.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct DirectClient {
    pub exchange: String,
    pub device: String,
    pub name: String,
    pub kind: DirectDeviceKind,
    /// Six ASCII digits, including leading zeroes.
    pub code: String,
}

/// The public roster entry. Times are Unix milliseconds. The device name is unverified.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct DirectDevice {
    pub device: String,
    pub name: String,
    pub kind: DirectDeviceKind,
    /// Derived from live authenticated sessions, never persisted.
    pub connected: bool,
    /// Present and true on the device carrying this Direct control connection. It cannot revoke itself.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub current: Option<bool>,
    pub paired_at: i64,
    pub last_used_at: Option<i64>,
    pub source: DirectSource,
}

/// Display data supplied by the client. It has no effect on admission or authorization.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DirectDeviceKind {
    Phone,
    Tablet,
    Computer,
    Unknown,
}

/// Observed ingress, with ambiguous owner channels reported as shared.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct DirectSource {
    pub channel: DirectChannel,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DirectChannel {
    Local,
    SharedOwner,
}
