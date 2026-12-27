//! The sole raw-pointer boundary. Callers lend readable input for the duration
//! of submission and retain their callback context until terminal completion.
use super::{Action, Handle};
use crate::{Result, SecretLink};
use std::{
    ffi::c_void,
    panic::{catch_unwind, AssertUnwindSafe},
};
use zeroize::Zeroizing;

#[repr(C)]
pub(crate) struct Span {
    pub(crate) ptr: *const u8,
    pub(crate) len: usize,
}

impl Span {
    unsafe fn copy(self, limit: usize) -> Option<Zeroizing<Vec<u8>>> {
        if self.ptr.is_null() || self.len == 0 || self.len > limit {
            return None;
        }
        // SAFETY: the C caller provides a readable span until this call returns.
        let bytes = unsafe { std::slice::from_raw_parts(self.ptr, self.len) };
        Some(Zeroizing::new(bytes.to_vec()))
    }

    unsafe fn link(self) -> Option<SecretLink> {
        // SAFETY: the same borrowed input contract as copy.
        let bytes = unsafe { self.copy(2048)? };
        Some(SecretLink::new(
            std::str::from_utf8(&bytes).ok()?.to_owned(),
        ))
    }
}

type Callback = extern "C" fn(*mut c_void, u32, u32, Handle, Span);
pub(super) struct Completion {
    context: usize,
    callback: Callback,
}
impl Completion {
    pub fn finish(self, result: Result<(Handle, Zeroizing<Vec<u8>>)>) {
        let (error, id, bytes) = match result {
            Ok((id, bytes)) => (0, id, bytes),
            Err(e) => (super::error_code(e), 0, Zeroizing::default()),
        };
        let span = Span {
            ptr: if bytes.is_empty() {
                std::ptr::null()
            } else {
                bytes.as_ptr()
            },
            len: bytes.len(),
        };
        (self.callback)(
            std::ptr::with_exposed_provenance_mut(self.context),
            2,
            error,
            id,
            span,
        );
    }
}

fn call(
    ctx: *mut c_void,
    cb: Option<Callback>,
    start: impl FnOnce(Completion) -> Option<Handle>,
) -> Handle {
    catch_unwind(AssertUnwindSafe(|| {
        start(Completion {
            context: ctx.expose_provenance(),
            callback: cb?,
        })
    }))
    .ok()
    .flatten()
    .unwrap_or(0)
}

#[unsafe(no_mangle)]
pub extern "C" fn od_v1_version() -> u32 {
    1
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn od_v1_inspect(
    uri: Span,
    ctx: *mut c_void,
    cb: Option<Callback>,
) -> Handle {
    call(ctx, cb, |c| super::inspect(unsafe { uri.link()? }, c))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn od_v1_pair(
    uri: Span,
    profile: Span,
    ctx: *mut c_void,
    cb: Option<Callback>,
) -> Handle {
    call(ctx, cb, |c| {
        super::pair(unsafe { uri.link()? }, unsafe { profile.copy(1024)? }, c)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn od_v1_wait_approval(
    id: Handle,
    ctx: *mut c_void,
    cb: Option<Callback>,
) -> Handle {
    call(ctx, cb, |c| super::wait(id, c))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn od_v1_reopen(
    grant: Span,
    ctx: *mut c_void,
    cb: Option<Callback>,
) -> Handle {
    call(ctx, cb, |c| super::reopen(unsafe { grant.copy(1024)? }, c))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn od_v1_reconnect(
    grant: Span,
    keys: Span,
    ctx: *mut c_void,
    cb: Option<Callback>,
) -> Handle {
    call(ctx, cb, |c| {
        super::reconnect(unsafe { grant.copy(1024)? }, unsafe { keys.copy(1024)? }, c)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn od_v1_open(id: Handle, ctx: *mut c_void, cb: Option<Callback>) -> Handle {
    call(ctx, cb, |c| super::open(id, c))
}

#[unsafe(no_mangle)]
pub extern "C" fn od_v1_read(
    id: Handle,
    limit: u32,
    ctx: *mut c_void,
    cb: Option<Callback>,
) -> Handle {
    call(ctx, cb, |c| {
        if !(1..=65536).contains(&limit) {
            return None;
        }
        super::transfer(id, Action::Read(limit as usize), c)
    })
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn od_v1_write(
    id: Handle,
    bytes: Span,
    ctx: *mut c_void,
    cb: Option<Callback>,
) -> Handle {
    call(ctx, cb, |c| {
        super::transfer(id, Action::Write(unsafe { bytes.copy(65536)? }), c)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn od_v1_finish(id: Handle, ctx: *mut c_void, cb: Option<Callback>) -> Handle {
    call(ctx, cb, |c| super::transfer(id, Action::Finish, c))
}

#[unsafe(no_mangle)]
pub extern "C" fn od_v1_cancel(id: Handle) {
    let _ = catch_unwind(|| super::cancel(id));
}
#[unsafe(no_mangle)]
pub extern "C" fn od_v1_close(id: Handle) {
    let _ = catch_unwind(|| super::close(id));
}
#[unsafe(no_mangle)]
pub extern "C" fn od_v1_release(id: Handle) {
    let _ = catch_unwind(|| super::release(id));
}
