//! The audit session, which macOS makes anew for every login and a process inherits from its
//! parent: its id names the login session, and its flags say whether it is a graphical one. The
//! kernel counts the ids up from the system's start (`audit_session_nextid` of XNU's
//! `bsd/security/audit/audit_session.c`).

/// `AU_SESSION_FLAG_HAS_GRAPHIC_ACCESS` of `<bsm/audit.h>`.
const HAS_GRAPHIC_ACCESS: u64 = 0x0010;

/// `struct auditinfo_addr` of `<bsm/audit.h>`, its mask and terminal id flattened.
#[repr(C)]
#[derive(Default)]
struct AuditInfo {
    user: u32,
    mask: [u32; 2],
    terminal_port: i32,
    terminal_type: u32,
    terminal_address: [u32; 4],
    session: u32,
    flags: u64,
}

extern "C" {
    fn getaudit_addr(info: *mut AuditInfo, length: libc::c_int) -> libc::c_int;
}

pub(super) fn graphical() -> Option<u32> {
    let mut info = AuditInfo::default();
    // SAFETY: `info` is a writable `auditinfo_addr` of the length given, and the call keeps no
    // pointer to it.
    let read = unsafe { getaudit_addr(&mut info, std::mem::size_of::<AuditInfo>() as libc::c_int) };
    (read == 0 && info.flags & HAS_GRAPHIC_ACCESS != 0).then_some(info.session)
}
