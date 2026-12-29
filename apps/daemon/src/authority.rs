//! Credentials and rights shared by the request classifier and authenticated dispatch.

/// A credential observed by the daemon. A revoked credential is Anonymous. Never deserialize this
/// from a frame. In particular, a helper's own token grants no control access.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Principal {
    #[allow(dead_code)]
    Anonymous,
    #[allow(dead_code)]
    Agent,
    /// The launch key on the local daemon port, where the CLI can resume its own pending handle.
    LocalLaunch,
    /// A launch or owner key presented on the owner socket or pipe.
    Launch,
    Owner,
    /// The separate browser port, including connections forwarded to it over SSH.
    Browser,
    /// The authenticated device ID of the live Direct grant.
    Paired([u8; 32]),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Authority {
    Application,
    DirectRead,
    DirectManagement,
    DisableDirect,
    EnableAccess,
    DisableSsh,
    ChangeBrowserPort,
    RotateOwnerKey,
    DetachedPairing,
    LaunchOnly,
}

impl Principal {
    pub fn allows(self, authority: Authority) -> bool {
        use Authority::*;
        match self {
            Self::Anonymous | Self::Agent => false,
            Self::LocalLaunch => true,
            Self::Launch | Self::Owner | Self::Browser | Self::Paired(_) => match authority {
                Application | DirectRead | DirectManagement | EnableAccess => true,
                DisableDirect => !matches!(self, Self::Paired(_)),
                DisableSsh => !matches!(self, Self::Launch | Self::Owner),
                ChangeBrowserPort => self != Self::Browser,
                RotateOwnerKey => matches!(self, Self::Paired(_)),
                DetachedPairing | LaunchOnly => false,
            },
        }
    }
}

/// Only application WebSocket upgrades may cross an authenticated Direct stream. The existing
/// upgrade guard still validates the headers, query and target session.
pub fn direct_route(method: &str, path: &str) -> bool {
    method == "GET"
        && (path == "/ws/control"
            || path.strip_prefix("/ws/term/").is_some_and(|session| {
                !session.is_empty()
                    && session
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
            }))
}
