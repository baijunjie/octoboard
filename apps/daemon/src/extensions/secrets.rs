//! Where connectors' secret values are kept: one item each in the system's credential store
//! (`platform::secret_store`), under the service [`SERVICE`] with a random reference as its
//! account. `octoboard.db` holds only the reference (`Store::connector_secret_references`), and the
//! wire only whether a secret is set.
//!
//! [`Secrets`] is the one interface the library uses. In a test build it is a store in memory, so
//! no test ever reaches the system's credential store.

use anyhow::Result;

use crate::protocol::{error_code, CodedError, ConnectorSecretField};
use crate::store::Store;

/// The service every connector secret's item is kept under, the same for every build: an item is
/// told apart by its account, a random reference no other item has.
pub const SERVICE: &str = "dev.octoboard.connector-secret";

/// The credential store connector secrets are kept in.
#[derive(Default)]
pub struct Secrets {
    #[cfg(test)]
    memory: memory::Memory,
}

/// A fresh reference for a secret about to be kept.
pub fn new_reference() -> String {
    uuid::Uuid::new_v4().to_string()
}

impl Secrets {
    /// Keeps `value` under `reference`, replacing what was kept there; `label` is what the store's
    /// own manager shows for the item. Refused with `connector_secret_failed` where the store does
    /// not keep it.
    pub fn put(&self, reference: &str, label: &str, value: &str) -> Result<()> {
        #[cfg(test)]
        let kept = self.memory.put(reference, value);
        #[cfg(not(test))]
        let kept = crate::platform::secret_store::store(SERVICE, reference, label, value);
        #[cfg(test)]
        let _ = label;
        kept.map_err(|error| store_failed(&error.to_string()))
    }

    /// The value kept under `reference`: refused with `connector_secret_failed` where the store
    /// cannot be read or holds nothing there.
    pub fn resolve(&self, reference: &str) -> Result<String> {
        #[cfg(test)]
        let read = self.memory.read(reference);
        #[cfg(not(test))]
        let read = crate::platform::secret_store::read(SERVICE, reference);
        match read {
            Ok(Some(value)) => Ok(value),
            Ok(None) => Err(store_failed(
                "the credential store holds no item for this secret any more",
            )),
            Err(error) => Err(store_failed(&error.to_string())),
        }
    }

    /// Removes what is kept under `reference`; nothing kept there is no error.
    pub fn remove(&self, reference: &str) -> Result<()> {
        #[cfg(test)]
        let removed = self.memory.remove(reference);
        #[cfg(not(test))]
        let removed = crate::platform::secret_store::remove(SERVICE, reference);
        removed.map_err(|error| store_failed(&error.to_string()))
    }

    /// Removes each of `references`, logging the ones the store keeps: their items are left behind
    /// with nothing referring to them (see "Files Octoboard owns" for how to remove them by hand).
    pub fn remove_all(&self, references: impl IntoIterator<Item = String>) {
        for reference in references {
            if let Err(error) = self.remove(&reference) {
                tracing::warn!(
                    service = SERVICE,
                    account = %reference,
                    "a connector secret no longer used stays in the credential store: {error:#}"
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
/// variable or a request header), read from the credential store: what a launch the connector is
/// given to puts in its place. Refused with `connector_secret_failed` where the entry holds no set
/// secret or the store cannot give it.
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
        None => Err(store_failed(&format!(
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
        None => Err(store_failed(&format!(
            "the plugin server's `{}` entry `{name}` holds no secret that is set",
            field.as_str()
        ))),
    }
}

fn store_failed(reason: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::CONNECTOR_SECRET_FAILED,
        format!("the connector's secret could not be kept or read: {reason}"),
        &[],
    )
}

#[cfg(test)]
pub mod memory {
    use std::collections::BTreeMap;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;

    use crate::platform::secret_store::SecretStoreError;

    /// The test double of the credential store: items by reference, and a switch that makes every
    /// call fail as a locked or missing store does.
    #[derive(Default)]
    pub struct Memory {
        items: Mutex<BTreeMap<String, String>>,
        failing: AtomicBool,
    }

    impl Memory {
        /// The items kept, by reference.
        pub fn items(&self) -> BTreeMap<String, String> {
            self.items.lock().unwrap().clone()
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
