//! Resolve only the saved computer's service through the system Bonjour daemon.
use super::*;
use std::ffi::{c_char, c_void, CStr, CString};

type Service = *mut c_void;
type Reply = unsafe extern "C" fn(
    Service,
    u32,
    u32,
    i32,
    *const c_char,
    *const c_char,
    u16,
    u16,
    *const u8,
    *mut c_void,
);

unsafe extern "C" {
    fn DNSServiceResolve(
        service: *mut Service,
        flags: u32,
        interface: u32,
        name: *const c_char,
        kind: *const c_char,
        domain: *const c_char,
        reply: Reply,
        context: *mut c_void,
    ) -> i32;
    fn DNSServiceRefSockFD(service: Service) -> i32;
    fn DNSServiceProcessResult(service: Service) -> i32;
    fn DNSServiceRefDeallocate(service: Service);
}

struct Lookup {
    host: CString,
    port: Option<u16>,
}

unsafe extern "C" fn resolved(
    _: Service,
    _: u32,
    _: u32,
    error: i32,
    _: *const c_char,
    host: *const c_char,
    port: u16,
    _: u16,
    _: *const u8,
    context: *mut c_void,
) {
    if error == 0 && !host.is_null() {
        // SAFETY: ProcessResult calls synchronously with our live Lookup and a
        // NUL-terminated target valid for the duration of this callback.
        unsafe {
            let lookup = &mut *context.cast::<Lookup>();
            if CStr::from_ptr(host)
                .to_bytes()
                .eq_ignore_ascii_case(lookup.host.as_bytes())
            {
                lookup.port = Some(u16::from_be(port));
            }
        }
    }
}

fn lookup(instance: String) -> Result<(String, u16)> {
    let host = format!("{instance}.local.");
    let mut lookup = Lookup {
        host: CString::new(host.as_str()).map_err(unavailable)?,
        port: None,
    };
    let name = CString::new(instance).map_err(unavailable)?;
    let mut service = std::ptr::null_mut();
    // SAFETY: No dispatch queue is installed. The service and callback context
    // stay on this thread, and every successful creation is deallocated here.
    unsafe {
        if DNSServiceResolve(
            &mut service,
            0,
            0,
            name.as_ptr(),
            c"_octoboard._tcp".as_ptr(),
            c"local.".as_ptr(),
            resolved,
            std::ptr::addr_of_mut!(lookup).cast(),
        ) != 0
        {
            return Err(Error::Discovery);
        }
        let mut fd = libc::pollfd {
            fd: DNSServiceRefSockFD(service),
            events: libc::POLLIN,
            revents: 0,
        };
        if libc::poll(&mut fd, 1, 2000) > 0 && fd.revents & libc::POLLIN != 0 {
            DNSServiceProcessResult(service);
        }
        DNSServiceRefDeallocate(service);
    }
    Ok((host, lookup.port.ok_or(Error::Discovery)?))
}

pub(super) async fn resolve(instance: String) -> Result<Vec<SocketAddr>> {
    let (host, port) = tokio::task::spawn_blocking(move || lookup(instance))
        .await
        .map_err(unavailable)??;
    let addresses = tokio::net::lookup_host((host.as_str(), port))
        .await
        .map_err(unavailable)?;
    Ok(addresses.filter(SocketAddr::is_ipv4).collect())
}
