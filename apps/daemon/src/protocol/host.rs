//! What the snapshot tells of the machine the daemon runs on.

use serde::Serialize;

use crate::platform::names::PathStyle;
use crate::platform::{HostFacts, HostOs, SettingsName, TrashName};

/// The operating system of the daemon's host.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HostOsName {
    Macos,
    Linux,
    Windows,
}

/// How the daemon's host writes an absolute path.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HostPathStyle {
    Unix,
    Windows,
}

/// How the daemon's host names the place a move to the Trash puts things.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HostTrashName {
    Trash,
    RecycleBin,
}

/// What the daemon's host calls the app its system settings are changed in, for wording a remedy
/// that has the user change one there.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HostSettingsName {
    SystemSettings,
    Settings,
}

/// The listener or authenticated transport carrying this control connection. SSH includes
/// browsers forwarded to the owner socket. Browser is the independent loopback browser port.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AccessVia {
    Local,
    Ssh,
    Browser,
    Direct,
}

/// The daemon host's own facts, which a client takes from the host and never from its own
/// platform, since the two may be different machines, and what a client gates on
/// (`export_projects`).
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct HostInfo {
    pub os: HostOsName,
    /// How the host writes an absolute path. Paths travel in the host's own spelling; a client
    /// uses this only to split and shorten them for display.
    pub path_style: HostPathStyle,
    /// Whether the host can make the file links configuration sharing needs. When false,
    /// `set_account_sharing` is refused with `sharing_unavailable_on_host`.
    pub file_links: bool,
    /// How the host names its Trash, for wording what a removal does there.
    pub trash: HostTrashName,
    /// The host's system settings app, for wording a setting to change there.
    pub settings: HostSettingsName,
    /// Whether the host can be held awake (Prevent sleep, `Settings.keep_awake`): always on macOS
    /// and Windows, and on Linux only where logind answers on the system bus. When false, the
    /// setting changes nothing there and a client does not offer it.
    pub keep_awake: bool,
    /// Whether the daemon is a desktop application's own: one started it and it follows that
    /// application, so that what is done to the installation on this host (uninstalling it, the
    /// clean-up before that) is done in that application. False for a daemon that runs on its own
    /// (the server form). A fact of the daemon on its host, which the snapshot fills in.
    pub application: bool,
    /// Whether `export_configuration` reads `projects`: always true for this daemon. Absent from
    /// a daemon that predates it, which exports every project of the workspace asked for whatever
    /// the request lists, so a client offers the choice of projects only where this is true.
    pub export_projects: bool,
    /// The access path protected from disconnection. Absent on older daemons, where remote
    /// windows and browsers only inspect access settings.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub access_via: Option<AccessVia>,
    /// True when this connection can read Direct status and devices. Absent means unavailable.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub direct_access: Option<bool>,
    /// This connection can rename devices in the Direct roster.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub direct_device_rename: Option<bool>,
    /// Only present on a local management connection that can issue MCP tokens.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub external_mcp: Option<bool>,
}

impl HostInfo {
    /// The host as `facts` describe it, with what the platform does not say: whether the daemon
    /// is a desktop application's own (`application`), which whoever announces the host knows.
    pub fn of(facts: HostFacts, application: bool) -> Self {
        Self {
            os: match facts.os {
                HostOs::Macos => HostOsName::Macos,
                HostOs::Linux => HostOsName::Linux,
                HostOs::Windows => HostOsName::Windows,
            },
            path_style: match facts.path_style {
                PathStyle::Unix => HostPathStyle::Unix,
                PathStyle::Windows => HostPathStyle::Windows,
            },
            file_links: facts.file_links,
            trash: match facts.trash {
                TrashName::Trash => HostTrashName::Trash,
                TrashName::RecycleBin => HostTrashName::RecycleBin,
            },
            settings: match facts.settings {
                SettingsName::SystemSettings => HostSettingsName::SystemSettings,
                SettingsName::Settings => HostSettingsName::Settings,
            },
            keep_awake: facts.keep_awake,
            application,
            export_projects: true,
            access_via: None,
            direct_access: Some(false),
            direct_device_rename: None,
            external_mcp: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_host_is_announced_in_the_wire_spelling() {
        let host = serde_json::to_value(HostInfo::of(
            HostFacts {
                os: HostOs::Windows,
                path_style: PathStyle::Windows,
                file_links: false,
                trash: TrashName::RecycleBin,
                settings: SettingsName::Settings,
                keep_awake: false,
            },
            false,
        ))
        .unwrap();
        assert_eq!(
            host,
            serde_json::json!({
                "os": "windows",
                "path_style": "windows",
                "file_links": false,
                "trash": "recycle_bin",
                "settings": "settings",
                "keep_awake": false,
                "application": false,
                "export_projects": true,
                "direct_access": false,
            })
        );
        let linux = serde_json::to_value(HostInfo::of(
            HostFacts {
                os: HostOs::Linux,
                path_style: PathStyle::Unix,
                file_links: true,
                trash: TrashName::Trash,
                settings: SettingsName::Settings,
                keep_awake: true,
            },
            true,
        ))
        .unwrap();
        assert_eq!(linux["trash"], "trash");
        assert_eq!(linux["settings"], "settings");
        assert_eq!(linux["keep_awake"], true);
        // Said by whoever announces the host, not by the platform's facts.
        assert_eq!(linux["application"], true);
        let here = serde_json::to_value(HostInfo::of(HostFacts::current(), false)).unwrap();
        assert_eq!(here["os"] == "macos", cfg!(target_os = "macos"));
        assert_eq!(
            here["path_style"],
            if cfg!(windows) { "windows" } else { "unix" }
        );
        assert_eq!(
            here["trash"],
            if cfg!(windows) {
                "recycle_bin"
            } else {
                "trash"
            }
        );
        assert_eq!(
            here["settings"] == "system_settings",
            cfg!(target_os = "macos")
        );
    }
}
