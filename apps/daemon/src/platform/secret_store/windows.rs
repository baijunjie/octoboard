//! The Credential Manager, as generic credentials named `<service>:<account>`, kept for this user
//! on this machine. The credential's comment carries the label.

use std::iter::once;
use std::ptr;

use windows_sys::Win32::Foundation::{GetLastError, ERROR_NOT_FOUND};
use windows_sys::Win32::Security::Credentials::{
    CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE,
    CRED_TYPE_GENERIC,
};

use super::SecretStoreError;

/// The most bytes a generic credential's blob holds (`CRED_MAX_CREDENTIAL_BLOB_SIZE`).
const MAX_BLOB: usize = 5 * 512;

/// `text` as NUL-terminated UTF-16.
fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(once(0)).collect()
}

fn target(service: &str, account: &str) -> Vec<u16> {
    wide(&format!("{service}:{account}"))
}

fn failed(what: &str) -> SecretStoreError {
    // SAFETY: reads the calling thread's last error code.
    let code = unsafe { GetLastError() };
    SecretStoreError(format!(
        "the Credential Manager refused to {what} the credential (Windows error {code})"
    ))
}

pub(super) fn available() -> bool {
    true
}

pub(super) fn store(
    service: &str,
    account: &str,
    label: &str,
    secret: &str,
) -> Result<(), SecretStoreError> {
    let mut blob = secret.as_bytes().to_vec();
    if blob.len() > MAX_BLOB {
        return Err(SecretStoreError(format!(
            "the Credential Manager keeps at most {MAX_BLOB} bytes of a secret"
        )));
    }
    let mut target = target(service, account);
    let mut comment = wide(label);
    let credential = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: target.as_mut_ptr(),
        Comment: comment.as_mut_ptr(),
        // At most `MAX_BLOB`, checked above.
        CredentialBlobSize: blob.len() as u32,
        CredentialBlob: blob.as_mut_ptr(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        ..Default::default()
    };
    // SAFETY: every pointer in `credential` points at a buffer alive for the call.
    if unsafe { CredWriteW(&credential, 0) } == 0 {
        return Err(failed("keep"));
    }
    Ok(())
}

pub(super) fn read(service: &str, account: &str) -> Result<Option<String>, SecretStoreError> {
    let target = target(service, account);
    let mut credential: *mut CREDENTIALW = ptr::null_mut();
    // SAFETY: `target` is NUL-terminated; on success `credential` points at a block the system
    // allocated, copied from here and freed with `CredFree` before anything else is done.
    let bytes = unsafe {
        if CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) == 0 {
            if GetLastError() == ERROR_NOT_FOUND {
                return Ok(None);
            }
            return Err(failed("read"));
        }
        let read = &*credential;
        let bytes = if read.CredentialBlob.is_null() {
            Vec::new()
        } else {
            std::slice::from_raw_parts(read.CredentialBlob, read.CredentialBlobSize as usize)
                .to_vec()
        };
        CredFree(credential.cast());
        bytes
    };
    super::text_of(bytes).map(Some)
}

pub(super) fn remove(service: &str, account: &str) -> Result<(), SecretStoreError> {
    let target = target(service, account);
    // SAFETY: `target` is NUL-terminated.
    unsafe {
        if CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) == 0
            && GetLastError() != ERROR_NOT_FOUND
        {
            return Err(failed("remove"));
        }
    }
    Ok(())
}
