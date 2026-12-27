//! The only place OS-specific code lives: everything the daemon asks of the host that differs by
//! operating system goes through a neutral signature here, and the rest of the crate neither names
//! `libc` or `std::os` nor asks which OS it runs on. A capability module is selected by `cfg` at
//! module level, as `proc_table` selects its reader; a fact business code must branch on is
//! exposed as a value ([`HostFacts`]), not as an OS test.
//!
//! This module uses nothing else in the crate: it sits in the foundation layer, so any module may
//! use it.

pub(crate) mod application;
pub(crate) mod build_files;
#[cfg(target_os = "macos")]
pub(crate) mod cf;
pub(crate) mod credential_store;
#[cfg(unix)]
pub(crate) mod descriptors;
pub(crate) mod direct;
pub(crate) mod fs;
pub(crate) mod ipc;
pub(crate) mod listener_handover;
pub(crate) mod local_socket;
pub(crate) mod login_session;
pub(crate) mod names;
pub(crate) mod net;
pub(crate) mod open;
pub(crate) mod owner_pipe;
pub(crate) mod policy;
pub(crate) mod proc;
pub(crate) mod proc_table;
pub(crate) mod random;
#[cfg(windows)]
mod registry;
pub(crate) mod secret_store;
pub(crate) mod shell;
pub(crate) mod sleep;
pub(crate) mod term;
#[cfg(test)]
pub(crate) mod test_helper;

/// The operating system the daemon runs on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostOs {
    Macos,
    Linux,
    Windows,
}

impl HostOs {
    /// The operating system this daemon runs on.
    pub fn current() -> Self {
        if cfg!(target_os = "macos") {
            Self::Macos
        } else if cfg!(windows) {
            Self::Windows
        } else {
            Self::Linux
        }
    }
}

/// Whether the desktop application's daemon serves the browser at a loopback port of its own while
/// browser access is on: on Windows, whose SSH server cannot forward to a socket, in place of the
/// owner socket, and on macOS beside it, so that a browser on the same Mac needs no forward.
pub const APPLICATION_BROWSER_PORT: bool = cfg!(any(windows, target_os = "macos"));

/// Whether a store migrated from a version before Allow browser access (version 5) starts with
/// browser access equal to the remote access it had: on Windows, where the browser port belonged
/// to remote access, so that the update changes nothing a user had on. Elsewhere it starts off.
pub const BROWSER_ACCESS_STARTS_FROM_REMOTE_ACCESS: bool = cfg!(windows);

/// How the host's own interface names the place a move to the Trash ([`fs::trash_context`])
/// puts things.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrashName {
    Trash,
    RecycleBin,
}

impl TrashName {
    /// The name on the host this daemon runs on.
    pub fn current() -> Self {
        if cfg!(windows) {
            Self::RecycleBin
        } else {
            Self::Trash
        }
    }
}

/// What the host's own interface calls the app its system settings are changed in: System
/// Settings on macOS, Settings on Windows and, by no name of its own, on Linux.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SettingsName {
    SystemSettings,
    Settings,
}

impl SettingsName {
    /// The name on the host this daemon runs on.
    pub fn current() -> Self {
        if cfg!(target_os = "macos") {
            Self::SystemSettings
        } else {
            Self::Settings
        }
    }
}

/// What the host is, as the protocol announces it (`snapshot.host`). The home directory is not
/// among them: `crate::paths::known_home_dir` is what the snapshot's `home_dir` reports.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostFacts {
    pub os: HostOs,
    pub path_style: names::PathStyle,
    /// Whether the host can make the file links configuration sharing needs.
    pub file_links: bool,
    pub trash: TrashName,
    pub settings: SettingsName,
    /// Whether the host can be held awake (`sleep::available`).
    pub keep_awake: bool,
}

impl HostFacts {
    /// The facts of the host this daemon runs on.
    pub fn current() -> Self {
        Self {
            os: HostOs::current(),
            path_style: names::PATH_STYLE,
            file_links: fs::file_links_available(),
            trash: TrashName::current(),
            settings: SettingsName::current(),
            keep_awake: sleep::available(),
        }
    }
}

/// Whether the executable at `exe` is the copy of the daemon the desktop application named
/// `app_name` carries, whose daemon runs only while the application does: one inside a macOS
/// application bundle (`<app>.app/Contents/MacOS/`), or one beside the application's executable
/// (`<app_name>.exe`) on Windows. Elsewhere, and for any other copy, false.
pub fn is_application_copy(exe: &std::path::Path, app_name: &str) -> bool {
    let Some(dir) = exe.parent() else {
        return false;
    };
    if cfg!(target_os = "macos") {
        let bundle = dir
            .parent()
            .zip(dir.parent().and_then(std::path::Path::parent));
        return dir.file_name() == Some(std::ffi::OsStr::new("MacOS"))
            && bundle.is_some_and(|(contents, app)| {
                contents.file_name() == Some(std::ffi::OsStr::new("Contents"))
                    && app.extension() == Some(std::ffi::OsStr::new("app"))
            });
    }
    cfg!(windows) && dir.join(format!("{app_name}.exe")).is_file()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_current_host_facts_name_this_machine() {
        let facts = HostFacts::current();
        assert_eq!(facts.os == HostOs::Macos, cfg!(target_os = "macos"));
        assert_eq!(facts.path_style, names::PATH_STYLE);
        assert_eq!(facts.file_links, fs::file_links_available());
        assert_eq!(facts.trash == TrashName::RecycleBin, cfg!(windows));
        assert_eq!(
            facts.settings == SettingsName::SystemSettings,
            cfg!(target_os = "macos")
        );
    }

    #[test]
    fn only_a_copy_in_an_application_bundle_or_beside_the_application_is_the_applications() {
        let in_bundle =
            std::path::Path::new("/Applications/Octoboard.app/Contents/MacOS/octoboardd");
        assert_eq!(
            is_application_copy(in_bundle, "Octoboard"),
            cfg!(target_os = "macos")
        );
        assert!(!is_application_copy(
            std::path::Path::new("/home/me/.local/bin/octoboardd"),
            "Octoboard"
        ));
        assert!(!is_application_copy(
            std::path::Path::new("/opt/Contents/MacOS/octoboardd"),
            "Octoboard"
        ));
        let dir = crate::test_support::ScratchDir::new("application-copy");
        std::fs::write(dir.join("Octoboard.exe"), b"").unwrap();
        assert_eq!(
            is_application_copy(&dir.join("octoboardd.exe"), "Octoboard"),
            cfg!(windows)
        );
    }
}
