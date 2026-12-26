//! The graphical login session a process runs in. On macOS a process that outlives the session it
//! was started in keeps that session's launchd context, through which it and everything it starts
//! reach the system's services (preferences, the keychain, name resolution): once the session is
//! over they reach none of them, and a new login does not give them back.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as host;

#[cfg(not(target_os = "macos"))]
mod unsupported;
#[cfg(not(target_os = "macos"))]
use unsupported as host;

/// The number of the graphical login session this process runs in, higher for a session begun later
/// since the system started. A user has one at a time, so of two of a user's the one with the lower
/// number is over; a process inherits its parent's, so one started later may still be in it. `None`
/// for a process outside any (an SSH session, a system service), whose session says nothing of the
/// others', and on a host where a process does not lose the system's services with its login
/// session.
pub(crate) fn graphical() -> Option<u32> {
    host::graphical()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `/usr/bin/id -A` prints the audit session it inherited from this process. A host with no
    /// graphical session (CI, SSH) takes the `None` side.
    #[cfg(target_os = "macos")]
    #[test]
    fn it_names_the_audit_session_a_child_process_is_in_when_that_one_is_graphical() {
        let output = std::process::Command::new("/usr/bin/id")
            .arg("-A")
            .output()
            .expect("id runs");
        assert!(output.status.success(), "{output:?}");
        let printed = String::from_utf8(output.stdout).expect("text");
        let field = |name: &str| {
            printed
                .lines()
                .find_map(|line| line.strip_prefix(name)?.strip_prefix('='))
                .unwrap_or_else(|| panic!("no {name} in {printed}"))
        };
        let flags = field("flags").trim_start_matches("0x");
        let flags = u64::from_str_radix(flags, 16).expect("hexadecimal flags");
        // `AU_SESSION_FLAG_HAS_GRAPHIC_ACCESS` of `<bsm/audit.h>`.
        let expected = (flags & 0x0010 != 0).then(|| field("asid").parse().expect("a number"));
        assert_eq!(graphical(), expected);
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn there_is_none_on_a_host_that_keeps_the_services() {
        assert_eq!(graphical(), None);
    }
}
