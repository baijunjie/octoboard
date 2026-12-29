//! A single introduction followed by a mutually authenticated, direct QUIC connection.
#![cfg_attr(not(any(test, target_os = "ios")), forbid(unsafe_code))]
#![cfg_attr(any(test, target_os = "ios"), deny(unsafe_code))]

#[cfg(any(test, target_os = "ios"))]
pub(crate) mod abi;
pub mod clock;
pub(crate) mod forward;
pub use forward::{forward, write_bounded};
pub(crate) mod discovery;
pub(crate) mod network;
pub(crate) mod wire;
pub use network::Rendezvous;

/// Use as a global filter, independent of RUST_LOG. Transport dependencies can log
/// addresses, WebSocket frames and request headers even when the caller redacts errors.
pub fn public_log_target(target: &str) -> bool {
    !matches!(
        target.split("::").next(),
        Some(
            "mdns_sd"
                | "quinn"
                | "quinn_proto"
                | "quinn_udp"
                | "rustls"
                | "tokio_rustls"
                | "rustls_platform_verifier"
                | "hyper"
                | "hyper_util"
                | "tungstenite"
                | "tokio_tungstenite"
                | "octoboard_direct"
        )
    )
}
pub(crate) mod client;
pub mod computer;
pub(crate) mod decision;
pub use client::{Client, ClientResult, ClientStore, DirectClient, Provisional, Session};
pub use streams::ClientStream;
pub(crate) mod invitation;
pub(crate) mod signal;
pub use invitation::{DeviceKind, Grant, Profile, SecretLink, Target};
pub use signal::{Mailbox, Network};
pub(crate) mod lan;
pub mod offline;
pub(crate) mod path;
pub(crate) mod streams;
pub(crate) mod stun;
pub(crate) mod tls;

use std::{
    net::{SocketAddrV4, SocketAddrV6},
    time::Duration,
};

pub(crate) use discovery::{Offer, Role};
pub use streams::{Connection, Reader, Writer};
pub use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    #[error("malformed direct record")]
    Invalid,
    #[error("incompatible direct version")]
    Incompatible,
    #[error("network permission denied")]
    Permission,
    #[error("direct invitation expired")]
    Expired,
    #[error("owner declined")]
    Rejected,
    #[error("direct limit reached")]
    Limit,
    #[error("direct disabled")]
    Disabled,
    #[error("internal transport failure")]
    Internal,
    #[error("identity unavailable")]
    Identity,
    #[error("peer identity does not match the stored pin")]
    PinMismatch,
    #[error("invalid peer proof")]
    InvalidProof,
    #[error("TLS peer verification failed and no path succeeded")]
    TlsMismatch,
    #[error("direct grant revoked")]
    Revoked,
    #[error("unexpected peer role")]
    Role,
    #[error("invalid direct candidate")]
    Candidate,
    #[error("discovery unavailable")]
    Discovery,
    #[error("no direct path")]
    Unreachable,
    #[error("operation cancelled")]
    Cancelled,
    #[error("stream operation timed out")]
    TimedOut,
    #[error("stream or connection closed")]
    Closed,
}

pub type Result<T> = std::result::Result<T, Error>;

/// Resolved by the local caller. The signaling service cannot select a STUN server.
#[derive(Clone, Copy, Default)]
pub struct Servers {
    pub ipv4: Option<SocketAddrV4>,
    pub ipv6: Option<SocketAddrV6>,
}

pub(crate) const CONNECT_LIMIT: Duration = Duration::from_secs(12);

#[cfg(test)]
pub(crate) mod tests;
