//! Where connectors' secret values are kept: one item each in the system's credential store
//! (`platform::secret_store`), under the service [`SERVICE`] with a random reference as its
//! account; or, where the host has no credential store or the store refuses an item, in the data
//! directory's secrets file ([`file`]). `octoboard.db` holds only the reference
//! (`Store::connector_secret_references`), and the wire only whether a secret is set.
//!
//! [`Secrets`] is the one interface the library uses. In a test build the credential store is a
//! store in memory, so no test ever reaches the system's.

use anyhow::Result;

use crate::platform::secret_store::SecretStoreError;
use crate::protocol::{error_code, CodedError, ConnectorSecretField};
use crate::store::Store;

pub mod file;

/// The service every connector secret's item is kept under, the same for every build: an item is
/// told apart by its account, a random reference no other item has.
pub const SERVICE: &str = "dev.octoboard.connector-secret";

/// Where connector secrets are kept: the credential store where the host has one that takes the
/// item, else the file. A secret is read from the file first, wherever it was written, so one kept
/// there while the store was missing or refusing is still found once the store is back.
pub struct Secrets {
    #[cfg(test)]
    memory: memory::Memory,
    file: file::SecretFile,
}

/// A fresh reference for a secret about to be kept.
pub fn new_reference() -> String {
    uuid::Uuid::new_v4().to_string()
}

impl Secrets {
    /// Secrets kept in the credential store, or the secrets file at `path`.
    pub fn with_file(path: std::path::PathBuf) -> Self {
        Self {
            #[cfg(test)]
            memory: memory::Memory::default(),
            file: file::SecretFile::new(path),
        }
    }

    /// Removes what a crash during a write of the secrets file left beside it, at startup. Blocking.
    pub fn clear_leftovers(&self) {
        let removed = self.file.clear_leftovers();
        if removed > 0 {
            tracing::info!(
                removed,
                "removed leftovers of an interrupted write of the secrets file"
            );
        }
    }

    /// Keeps `value` under `reference`, which is put once: a new value takes a new reference.
    /// `label` is what the store's own manager shows for the item. It goes to the credential store
    /// where there is one, and to the file where there is none or the store refuses it (locked, its
    /// prompt dismissed or unanswered), in plain text. Refused with `connector_secret_file_failed`
    /// where the file cannot keep it either.
    pub fn put(&self, reference: &str, label: &str, value: &str) -> Result<()> {
        let mut refused = None;
        if self.store_available() {
            match self.store_put(reference, label, value) {
                Ok(()) => return Ok(()),
                Err(error) => {
                    tracing::warn!(
                        file = %self.file.path().display(),
                        "the system credential store did not keep a connector secret, so it is kept in the secrets file: {error}"
                    );
                    refused = Some(error);
                }
            }
        } else {
            tracing::info!(
                file = %self.file.path().display(),
                "no system credential store, so the connector secret is kept in the secrets file"
            );
        }
        self.file
            .put(reference, value)
            .map_err(|error| self.file_failed(&error, refused.as_ref()))
    }

    /// The value kept under `reference`, from the file, else the credential store. Refused with
    /// `connector_secret_failed` where the store cannot read it (or, with the `cause` `missing`,
    /// where nothing is kept there), and with `connector_secret_file_failed` where the file cannot
    /// be read and the store has nothing.
    pub fn resolve(&self, reference: &str) -> Result<String> {
        let in_file = match self.file.read(reference) {
            Ok(Some(value)) => return Ok(value),
            other => other,
        };
        let in_store = self.store_available().then(|| self.store_read(reference));
        match (in_file, in_store) {
            (_, Some(Ok(Some(value)))) => Ok(value),
            (Err(error), _) => Err(self.file_failed(&error, None)),
            (Ok(_), Some(Err(error))) => Err(store_failed(&error.to_string())),
            (Ok(_), Some(Ok(None)) | None) => Err(secret_missing(
                "neither the credential store nor the secrets file holds an item for this secret any more",
            )),
        }
    }

    /// Removes what is kept under `reference`; nothing kept there is no error. A reference the file
    /// held is not asked of the store: a secret goes to the file only where the store was missing
    /// or refused it, and every write takes a fresh reference, so the store holds no item for it,
    /// and asking would prompt the user to unlock the store and could fail a removal that is done.
    /// A store write that succeeded but timed out could leave a copy behind; that is accepted as
    /// rare. Any other reference is removed from the file and from the store (where there is one),
    /// whichever of them fails, and refused with the first failure:
    /// `connector_secret_file_failed` for the file, else `connector_secret_failed`.
    pub fn remove(&self, reference: &str) -> Result<()> {
        let from_file = self.file.remove(reference);
        if matches!(from_file, Ok(true)) {
            return Ok(());
        }
        let from_store = if self.store_available() {
            self.store_remove(reference)
        } else {
            if matches!(from_file, Ok(false)) {
                tracing::warn!(
                    service = SERVICE,
                    account = %reference,
                    "there is no system credential store, so an item of this connector secret may stay in one that is missing now"
                );
            }
            Ok(())
        };
        from_file.map_err(|error| self.file_failed(&error, None))?;
        from_store.map_err(|error| store_failed(&error.to_string()))
    }

    fn store_available(&self) -> bool {
        #[cfg(test)]
        return self.memory.available();
        #[cfg(not(test))]
        crate::platform::secret_store::available()
    }

    fn store_put(&self, reference: &str, label: &str, value: &str) -> Result<(), SecretStoreError> {
        #[cfg(test)]
        {
            let _ = label;
            self.memory.put(reference, value)
        }
        #[cfg(not(test))]
        crate::platform::secret_store::store(SERVICE, reference, label, value)
    }

    fn store_read(&self, reference: &str) -> Result<Option<String>, SecretStoreError> {
        #[cfg(test)]
        return self.memory.read(reference);
        #[cfg(not(test))]
        crate::platform::secret_store::read(SERVICE, reference)
    }

    fn store_remove(&self, reference: &str) -> Result<(), SecretStoreError> {
        #[cfg(test)]
        return self.memory.remove(reference);
        #[cfg(not(test))]
        crate::platform::secret_store::remove(SERVICE, reference)
    }

    /// The refusal for a failure of the file, naming its path; `store` is why the credential store
    /// had refused the secret first, where it had.
    fn file_failed(
        &self,
        error: &SecretStoreError,
        store: Option<&SecretStoreError>,
    ) -> anyhow::Error {
        let mut message =
            format!("the connector's secret could not be kept, read or removed in the secrets file: {error}");
        if let Some(store) = store {
            message.push_str(&format!(" (the credential store had refused it: {store})"));
        }
        CodedError::raised(
            error_code::CONNECTOR_SECRET_FILE_FAILED,
            message,
            &[("path", &self.file.path().to_string_lossy())],
        )
    }

    /// Removes each of `references`, logging the ones that stay: an item in the credential store or
    /// an entry in the secrets file is left behind with nothing referring to it
    /// (`docs/product/what-remains-after-uninstalling.md`, "What else stays", says how to delete
    /// them by hand).
    pub fn remove_all(&self, references: impl IntoIterator<Item = String>) {
        for reference in references {
            if let Err(error) = self.remove(&reference) {
                tracing::warn!(
                    service = SERVICE,
                    account = %reference,
                    "a connector secret no longer used stays in the credential store or the secrets file: {error:#}"
                );
            }
        }
    }

    /// The store in memory a test build keeps secrets in.
    #[cfg(test)]
    pub fn memory(&self) -> &memory::Memory {
        &self.memory
    }
}

/// The value of the secret of the connector `extension`'s `field` entry `name` (an environment
/// variable or a request header), read from the secrets file or the credential store: what a launch
/// the connector is given to puts in its place. Refused as [`Secrets::resolve`] refuses, and with
/// `connector_secret_failed` (`cause` `missing`) where the entry holds no set secret.
pub fn resolve(
    store: &Store,
    secrets: &Secrets,
    extension: &str,
    field: ConnectorSecretField,
    name: &str,
) -> Result<String> {
    let reference = store
        .connector_secret_references(extension)?
        .into_iter()
        .find(|entry| entry.field == field && entry.name == name)
        .map(|entry| entry.reference);
    match reference {
        Some(reference) => secrets.resolve(&reference),
        None => Err(secret_missing(&format!(
            "the connector's `{}` entry `{name}` holds no secret that is set",
            field.as_str()
        ))),
    }
}

/// The value of the secret of the plugin `extension`'s MCP server `server`, in its `field` entry
/// `name`; as [`resolve`] refuses.
pub fn resolve_plugin(
    store: &Store,
    secrets: &Secrets,
    extension: &str,
    server: &str,
    field: ConnectorSecretField,
    name: &str,
) -> Result<String> {
    let reference = store
        .plugin_server_secret_references(extension, server)?
        .into_iter()
        .find(|entry| entry.field == field && entry.name == name)
        .map(|entry| entry.reference);
    match reference {
        Some(reference) => secrets.resolve(&reference),
        None => Err(secret_missing(&format!(
            "the plugin server's `{}` entry `{name}` holds no secret that is set",
            field.as_str()
        ))),
    }
}

/// The refusal for a secret that is not kept anywhere (`cause` `missing`), which the user sets
/// again, as against one the store failed to read or remove.
fn secret_missing(reason: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::CONNECTOR_SECRET_FAILED,
        format!("the connector's secret is not kept: {reason}"),
        &[("cause", "missing")],
    )
}

fn store_failed(reason: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::CONNECTOR_SECRET_FAILED,
        format!("the connector's secret could not be read or removed: {reason}"),
        &[],
    )
}

#[cfg(test)]
pub mod memory {
    use std::collections::BTreeMap;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;

    use crate::platform::secret_store::SecretStoreError;

    /// The test double of the credential store: items by reference, a switch that makes every call
    /// fail as a locked store does, and one that makes the store missing, as on a host without one.
    #[derive(Default)]
    pub struct Memory {
        items: Mutex<BTreeMap<String, String>>,
        failing: AtomicBool,
        missing: AtomicBool,
    }

    impl Memory {
        /// The items kept, by reference.
        pub fn items(&self) -> BTreeMap<String, String> {
            self.items.lock().unwrap().clone()
        }

        /// Makes the store missing, as on a host without one, or there again.
        pub fn set_missing(&self, missing: bool) {
            self.missing.store(missing, Ordering::SeqCst);
        }

        pub(super) fn available(&self) -> bool {
            !self.missing.load(Ordering::SeqCst)
        }

        /// Makes every later call fail, or succeed again.
        pub fn fail(&self, failing: bool) {
            self.failing.store(failing, Ordering::SeqCst);
        }

        fn check(&self) -> Result<(), SecretStoreError> {
            if self.failing.load(Ordering::SeqCst) {
                return Err(SecretStoreError("the stand-in store is locked".into()));
            }
            Ok(())
        }

        pub(super) fn put(&self, reference: &str, value: &str) -> Result<(), SecretStoreError> {
            self.check()?;
            self.items
                .lock()
                .unwrap()
                .insert(reference.to_string(), value.to_string());
            Ok(())
        }

        pub(super) fn read(&self, reference: &str) -> Result<Option<String>, SecretStoreError> {
            self.check()?;
            Ok(self.items.lock().unwrap().get(reference).cloned())
        }

        pub(super) fn remove(&self, reference: &str) -> Result<(), SecretStoreError> {
            self.check()?;
            self.items.lock().unwrap().remove(reference);
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::ScratchDir;

    fn secrets_in(dir: &ScratchDir) -> Secrets {
        Secrets::with_file(secrets_path(dir))
    }

    fn secrets_path(dir: &ScratchDir) -> std::path::PathBuf {
        crate::paths::secrets_path_in(dir)
    }

    fn file_of(dir: &ScratchDir) -> file::SecretFile {
        file::SecretFile::new(secrets_path(dir))
    }

    fn refused(result: Result<impl std::fmt::Debug>) -> CodedError {
        CodedError::of(&result.expect_err("refused"))
    }

    #[test]
    fn a_secret_goes_to_the_store_when_there_is_one_and_never_the_file() {
        let dir = ScratchDir::new("secrets-store");
        let secrets = secrets_in(&dir);
        secrets.put("ref", "label", "value").unwrap();
        assert_eq!(secrets.memory().items()["ref"], "value");
        assert!(!secrets_path(&dir).exists());
        assert_eq!(secrets.resolve("ref").unwrap(), "value");
    }

    #[test]
    fn a_secret_goes_to_the_file_when_the_store_is_missing_and_never_the_store() {
        let dir = ScratchDir::new("secrets-file");
        let secrets = secrets_in(&dir);
        secrets.memory().set_missing(true);
        secrets.put("ref", "label", "value").unwrap();
        assert!(secrets.memory().items().is_empty());
        assert_eq!(
            file_of(&dir).read("ref").unwrap(),
            Some("value".to_string())
        );
        assert_eq!(secrets.resolve("ref").unwrap(), "value");
    }

    #[test]
    fn a_secret_kept_in_the_file_is_still_found_once_the_store_is_there() {
        let dir = ScratchDir::new("secrets-file-then-store");
        let secrets = secrets_in(&dir);
        secrets.memory().set_missing(true);
        secrets.put("ref", "label", "value").unwrap();
        secrets.memory().set_missing(false);
        assert_eq!(secrets.resolve("ref").unwrap(), "value");
    }

    #[test]
    fn a_secret_kept_in_the_store_is_not_resolved_while_the_store_is_missing() {
        let dir = ScratchDir::new("secrets-store-gone");
        let secrets = secrets_in(&dir);
        secrets.put("ref", "label", "value").unwrap();
        secrets.memory().set_missing(true);
        let error = refused(secrets.resolve("ref"));
        assert_eq!(error.code, error_code::CONNECTOR_SECRET_FAILED);
        secrets.memory().set_missing(false);
        assert_eq!(secrets.resolve("ref").unwrap(), "value");
    }

    #[test]
    fn a_secret_kept_nowhere_is_refused_with_the_secret_failed_code_and_the_missing_cause() {
        let dir = ScratchDir::new("secrets-nowhere");
        let secrets = secrets_in(&dir);
        for _ in 0..2 {
            let error = refused(secrets.resolve("ref"));
            assert_eq!(error.code, error_code::CONNECTOR_SECRET_FAILED);
            assert_eq!(error.params["cause"], "missing");
            secrets.memory().set_missing(true);
        }
    }

    #[test]
    fn the_file_is_read_before_the_store() {
        let dir = ScratchDir::new("secrets-file-first");
        let secrets = secrets_in(&dir);
        secrets.put("ref", "label", "from the store").unwrap();
        file_of(&dir).put("ref", "from the file").unwrap();
        assert_eq!(secrets.resolve("ref").unwrap(), "from the file");
    }

    #[test]
    fn a_store_that_is_there_but_refusing_has_a_put_written_to_the_file() {
        let dir = ScratchDir::new("secrets-locked-put");
        let secrets = secrets_in(&dir);
        secrets.memory().fail(true);
        secrets.put("ref", "label", "value").unwrap();
        secrets.memory().fail(false);
        assert!(secrets.memory().items().is_empty());
        assert_eq!(
            file_of(&dir).read("ref").unwrap(),
            Some("value".to_string())
        );
        assert_eq!(secrets.resolve("ref").unwrap(), "value");
    }

    #[test]
    fn a_failing_store_refuses_a_resolve_of_a_secret_not_in_the_file() {
        let dir = ScratchDir::new("secrets-locked-resolve");
        let secrets = secrets_in(&dir);
        secrets.put("ref", "label", "value").unwrap();
        secrets.memory().fail(true);
        let error = refused(secrets.resolve("ref"));
        assert_eq!(error.code, error_code::CONNECTOR_SECRET_FAILED);
        assert!(!error.params.contains_key("cause"));
    }

    #[test]
    fn a_file_that_cannot_be_written_refuses_a_put_with_the_file_failed_code() {
        let dir = ScratchDir::new("secrets-file-corrupt");
        let secrets = secrets_in(&dir);
        secrets.memory().set_missing(true);
        std::fs::write(secrets_path(&dir), "not json").unwrap();
        let error = refused(secrets.put("ref", "label", "value"));
        assert_eq!(error.code, error_code::CONNECTOR_SECRET_FILE_FAILED);
        assert_eq!(
            error.params["path"],
            secrets_path(&dir).to_string_lossy().as_ref()
        );
        assert_eq!(
            refused(secrets.resolve("ref")).code,
            error_code::CONNECTOR_SECRET_FILE_FAILED
        );
    }

    #[test]
    fn a_put_that_met_a_refusing_store_and_a_failing_file_names_both() {
        let dir = ScratchDir::new("secrets-both-fail");
        let secrets = secrets_in(&dir);
        secrets.memory().fail(true);
        std::fs::write(secrets_path(&dir), "not json").unwrap();
        let error = refused(secrets.put("ref", "label", "value"));
        assert_eq!(error.code, error_code::CONNECTOR_SECRET_FILE_FAILED);
        assert!(error.message.contains("the stand-in store is locked"));
        assert!(error.message.contains("secrets.json"));
    }

    #[test]
    fn a_secret_in_the_store_is_resolved_while_the_file_cannot_be_read() {
        let dir = ScratchDir::new("secrets-file-corrupt-resolve");
        let secrets = secrets_in(&dir);
        secrets.put("ref", "label", "value").unwrap();
        std::fs::write(secrets_path(&dir), "not json").unwrap();
        assert_eq!(secrets.resolve("ref").unwrap(), "value");
        assert_eq!(
            refused(secrets.resolve("other")).code,
            error_code::CONNECTOR_SECRET_FILE_FAILED
        );
    }

    #[test]
    fn removing_clears_the_store_item_and_the_file_entry() {
        let dir = ScratchDir::new("secrets-remove-both");
        let secrets = secrets_in(&dir);
        secrets.put("in-store", "label", "one").unwrap();
        file_of(&dir).put("in-file", "two").unwrap();
        secrets.remove("in-store").unwrap();
        secrets.remove("in-file").unwrap();
        assert!(secrets.memory().items().is_empty());
        assert!(!secrets_path(&dir).exists());
        assert!(secrets.resolve("in-store").is_err());
        assert!(secrets.resolve("in-file").is_err());
    }

    #[test]
    fn removing_leaves_the_store_alone_while_it_is_missing() {
        let dir = ScratchDir::new("secrets-remove-missing-store");
        let secrets = secrets_in(&dir);
        secrets.put("in-store", "label", "one").unwrap();
        secrets.memory().set_missing(true);
        secrets.put("in-file", "label", "two").unwrap();
        secrets.remove("in-file").unwrap();
        assert!(!secrets_path(&dir).exists());
        assert_eq!(secrets.memory().items()["in-store"], "one");
    }

    #[test]
    fn removing_what_is_kept_nowhere_is_no_error() {
        let dir = ScratchDir::new("secrets-remove-nothing");
        let secrets = secrets_in(&dir);
        secrets.remove("ref").unwrap();
        secrets.memory().set_missing(true);
        secrets.remove("ref").unwrap();
        assert!(!secrets_path(&dir).exists());
    }

    #[test]
    fn removing_reaches_the_store_while_the_file_cannot_be_read() {
        let dir = ScratchDir::new("secrets-remove-corrupt-file");
        let secrets = secrets_in(&dir);
        secrets.put("ref", "label", "value").unwrap();
        std::fs::write(secrets_path(&dir), "not json").unwrap();
        let error = refused(secrets.remove("ref"));
        assert_eq!(error.code, error_code::CONNECTOR_SECRET_FILE_FAILED);
        assert!(secrets.memory().items().is_empty());
    }

    #[test]
    fn a_reference_the_file_held_is_removed_without_asking_the_store() {
        let dir = ScratchDir::new("secrets-remove-failing-store");
        let secrets = secrets_in(&dir);
        secrets.memory().fail(true);
        secrets.put("ref", "label", "value").unwrap();
        secrets.remove("ref").unwrap();
        assert!(!secrets_path(&dir).exists());
    }

    #[test]
    fn removing_from_a_failing_store_is_refused() {
        let dir = ScratchDir::new("secrets-remove-locked");
        let secrets = secrets_in(&dir);
        secrets.put("ref", "label", "value").unwrap();
        secrets.memory().fail(true);
        assert_eq!(
            refused(secrets.remove("ref")).code,
            error_code::CONNECTOR_SECRET_FAILED
        );
    }

    #[test]
    fn remove_all_removes_each_reference_and_goes_on_past_one_that_fails() {
        let dir = ScratchDir::new("secrets-remove-all");
        let secrets = secrets_in(&dir);
        secrets.put("a", "label", "one").unwrap();
        secrets.put("b", "label", "two").unwrap();
        secrets.remove_all(["a".to_string(), "b".to_string()]);
        assert!(secrets.memory().items().is_empty());

        secrets.put("c", "label", "three").unwrap();
        secrets.memory().fail(true);
        secrets.remove_all(["c".to_string()]);
        secrets.memory().fail(false);
        assert_eq!(secrets.memory().items()["c"], "three");
    }

    #[test]
    fn a_file_failure_on_resolve_names_the_file_in_its_path_parameter() {
        let dir = ScratchDir::new("secrets-resolve-file-path");
        let secrets = secrets_in(&dir);
        std::fs::write(secrets_path(&dir), "not json").unwrap();
        let error = refused(secrets.resolve("ref"));
        assert_eq!(error.code, error_code::CONNECTOR_SECRET_FILE_FAILED);
        assert_eq!(
            error.params["path"],
            secrets_path(&dir).to_string_lossy().as_ref()
        );
    }

    #[test]
    fn a_reference_is_new_every_time() {
        assert_ne!(new_reference(), new_reference());
    }
}
