//! Items of the daemon's own in the host's credential store, each a secret text named by a service
//! and an account: the login keychain on macOS, as a generic password; the Credential Manager on
//! Windows, as a generic credential named `<service>:<account>`; Secret Service on Linux, as an item
//! of the default collection with the attributes `service` and `username`.
//!
//! Unlike [`super::credential_store`], which only asks whether an agent's item is there, this
//! module writes, reads and removes items, and only ones the daemon names itself. Each call may
//! wait on the store (an unlock prompt, a busy D-Bus), so callers run it off the async runtime.

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "linux")]
use linux as host;
#[cfg(target_os = "macos")]
use macos as host;
#[cfg(windows)]
use windows as host;

/// Why the credential store did not do what it was asked, in its own words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecretStoreError(pub String);

impl std::fmt::Display for SecretStoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for SecretStoreError {}

/// Keeps `secret` as the item of `service` and `account`, replacing one already there; `label` is
/// what the store's own manager shows for it, where it shows one.
pub fn store(
    service: &str,
    account: &str,
    label: &str,
    secret: &str,
) -> Result<(), SecretStoreError> {
    check_name(service)?;
    check_name(account)?;
    host::store(service, account, label, secret)
}

/// The secret of the item of `service` and `account`; `None` where there is no such item.
pub fn read(service: &str, account: &str) -> Result<Option<String>, SecretStoreError> {
    check_name(service)?;
    check_name(account)?;
    host::read(service, account)
}

/// Whether the host has a credential store to keep items in at all. Always on macOS and Windows;
/// on Linux, whether the session bus has a Secret Service with a default collection, which a
/// server without a desktop session usually lacks. A store that is there but locked is there: its
/// calls say what went wrong. One that does not answer the probe in time counts as missing, which
/// is no worse than a store whose calls fail: the secrets are then kept in the secrets file.
// A test build keeps connector secrets in memory (`extensions::secrets`), so nothing calls it there.
#[cfg_attr(test, allow(dead_code))]
pub fn available() -> bool {
    host::available()
}

/// Removes the item of `service` and `account`; no such item is no error.
pub fn remove(service: &str, account: &str) -> Result<(), SecretStoreError> {
    check_name(service)?;
    check_name(account)?;
    host::remove(service, account)
}

/// A name a store may read as "any" (empty) or not keep as written (a control character) never
/// names an item, so a write or removal cannot reach an item of someone else.
fn check_name(name: &str) -> Result<(), SecretStoreError> {
    if name.is_empty() || name.chars().any(char::is_control) {
        return Err(SecretStoreError(format!(
            "`{}` cannot name an item of the credential store",
            name.escape_debug()
        )));
    }
    Ok(())
}

/// A secret read back as bytes, as text; a store's item holding something else is no secret the
/// daemon wrote.
fn text_of(bytes: Vec<u8>) -> Result<String, SecretStoreError> {
    String::from_utf8(bytes)
        .map_err(|_| SecretStoreError("the credential store's item does not hold text".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_no_item_can_have_is_refused_before_the_store_is_asked() {
        for name in ["", "a\nb", "\0"] {
            assert!(check_name(name).is_err(), "{name:?}");
            assert!(store(name, "account", "label", "x").is_err());
            assert!(read("service", name).is_err());
            assert!(remove(name, name).is_err());
        }
        assert!(check_name("dev.octoboard.connector-secret").is_ok());
    }

    #[test]
    fn only_text_is_read_back_as_a_secret() {
        assert_eq!(text_of(b"token".to_vec()), Ok("token".to_string()));
        assert!(text_of(vec![0xff, 0xfe]).is_err());
    }

    #[cfg(any(target_os = "macos", windows))]
    #[test]
    fn the_store_is_always_there_on_macos_and_windows() {
        assert!(available());
    }
}
