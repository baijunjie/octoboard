//! The file connector secrets are kept in where the host has no credential store
//! (`platform::secret_store::available`) or the store refuses an item: `secrets.json` in the data
//! directory (`paths::secrets_path`), readable by its owner only, mapping each secret's reference
//! to its value in plain text. It is what an agent's CLI falls back to as well on such a host; the
//! file's permissions are all that guard it.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::hostfs::replace::{remove_replaced, remove_stale_staged, replace_beside, Permissions};
use crate::platform::secret_store::SecretStoreError;

#[derive(Default, Serialize, Deserialize)]
struct Contents {
    /// Each secret's value, by its reference.
    items: BTreeMap<String, String>,
}

/// The file at one path. Its reads and writes are serialised, so two changes never lose one
/// another; the daemon is its only writer.
pub struct SecretFile {
    path: PathBuf,
    lock: Mutex<()>,
}

impl SecretFile {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            lock: Mutex::new(()),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Removes the hidden copies of the file a crashed write left beside it, which hold its
    /// secrets in plain text (see `hostfs::replace::remove_stale_staged`). Blocking.
    pub fn clear_leftovers(&self) -> usize {
        let _held = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        remove_stale_staged(&self.path)
    }

    pub fn put(&self, reference: &str, value: &str) -> Result<(), SecretStoreError> {
        let _held = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut contents = self.load()?;
        contents
            .items
            .insert(reference.to_string(), value.to_string());
        self.save(&contents)
    }

    pub fn read(&self, reference: &str) -> Result<Option<String>, SecretStoreError> {
        let _held = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        Ok(self.load()?.items.remove(reference))
    }

    /// Removes the value of `reference`, answering whether the file held one; none there is no
    /// error, and the file goes once it holds nothing.
    pub fn remove(&self, reference: &str) -> Result<bool, SecretStoreError> {
        let _held = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut contents = self.load()?;
        if contents.items.remove(reference).is_none() {
            return Ok(false);
        }
        self.save(&contents)?;
        Ok(true)
    }

    /// What the file holds; no file holds nothing.
    fn load(&self) -> Result<Contents, SecretStoreError> {
        let bytes = match std::fs::read(&self.path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Contents::default())
            }
            Err(error) => return Err(self.failed("read", &error)),
        };
        serde_json::from_slice(&bytes).map_err(|error| self.failed("read", &error))
    }

    fn save(&self, contents: &Contents) -> Result<(), SecretStoreError> {
        if contents.items.is_empty() {
            return remove_replaced(&self.path).map_err(|error| self.failed("remove", &error));
        }
        let bytes = serde_json::to_vec_pretty(contents).map_err(|e| self.failed("write", &e))?;
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir).map_err(|error| self.failed("write", &error))?;
        }
        replace_beside(&self.path, &bytes, Permissions::Private)
            .map_err(|error| self.failed("write", &error))
    }

    fn failed(&self, what: &str, error: &dyn std::fmt::Display) -> SecretStoreError {
        SecretStoreError(format!(
            "could not {what} the secrets file {}: {error}",
            self.path.display()
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::ScratchDir;

    fn file_in(dir: &ScratchDir) -> SecretFile {
        SecretFile::new(crate::paths::secrets_path_in(dir))
    }

    #[test]
    fn a_value_put_is_read_back_and_a_second_put_replaces_it() {
        let dir = ScratchDir::new("secret-file-put");
        let file = file_in(&dir);
        file.put("a", "one").unwrap();
        file.put("b", "two").unwrap();
        assert_eq!(file.read("a").unwrap(), Some("one".to_string()));
        assert_eq!(file.read("b").unwrap(), Some("two".to_string()));

        file.put("a", "three").unwrap();
        assert_eq!(file.read("a").unwrap(), Some("three".to_string()));
        assert_eq!(file.read("b").unwrap(), Some("two".to_string()));
    }

    #[test]
    fn what_is_kept_survives_a_new_handle_on_the_same_path() {
        let dir = ScratchDir::new("secret-file-reopen");
        file_in(&dir).put("a", "one").unwrap();
        assert_eq!(file_in(&dir).read("a").unwrap(), Some("one".to_string()));
    }

    #[test]
    fn a_missing_file_holds_nothing() {
        let dir = ScratchDir::new("secret-file-missing");
        let file = file_in(&dir);
        assert_eq!(file.read("a").unwrap(), None);
        assert!(!file.path().exists());
    }

    #[test]
    fn a_reference_not_kept_reads_as_none_while_others_are() {
        let dir = ScratchDir::new("secret-file-other");
        let file = file_in(&dir);
        file.put("a", "one").unwrap();
        assert_eq!(file.read("b").unwrap(), None);
    }

    #[test]
    fn the_file_maps_each_reference_to_its_value_under_items() {
        let dir = ScratchDir::new("secret-file-format");
        let file = file_in(&dir);
        file.put("a", "one").unwrap();
        file.put("b", "two").unwrap();
        let written: serde_json::Value =
            serde_json::from_slice(&std::fs::read(file.path()).unwrap()).unwrap();
        assert_eq!(
            written,
            serde_json::json!({"items": {"a": "one", "b": "two"}})
        );
    }

    #[test]
    fn removing_a_reference_not_kept_is_no_error_and_creates_no_file() {
        let dir = ScratchDir::new("secret-file-remove-absent");
        let file = file_in(&dir);
        assert!(!file.remove("a").unwrap());
        assert!(!file.path().exists());
    }

    #[test]
    fn removing_a_reference_not_kept_leaves_the_others() {
        let dir = ScratchDir::new("secret-file-remove-other");
        let file = file_in(&dir);
        file.put("a", "one").unwrap();
        file.remove("b").unwrap();
        assert_eq!(file.read("a").unwrap(), Some("one".to_string()));
    }

    #[test]
    fn a_removed_value_is_gone_and_the_others_stay() {
        let dir = ScratchDir::new("secret-file-remove");
        let file = file_in(&dir);
        file.put("a", "one").unwrap();
        file.put("b", "two").unwrap();
        assert!(file.remove("a").unwrap());
        assert_eq!(file.read("a").unwrap(), None);
        assert_eq!(file.read("b").unwrap(), Some("two".to_string()));
        assert!(file.path().exists());
    }

    #[test]
    fn the_file_is_deleted_once_it_holds_nothing() {
        let dir = ScratchDir::new("secret-file-empty");
        let file = file_in(&dir);
        file.put("a", "one").unwrap();
        assert!(file.path().exists());
        file.remove("a").unwrap();
        assert!(!file.path().exists());
        assert_eq!(file.read("a").unwrap(), None);
    }

    #[test]
    fn the_parent_directory_is_created_when_missing() {
        let dir = ScratchDir::new("secret-file-parent");
        let file = SecretFile::new(dir.join("not").join("yet").join("secrets.json"));
        file.put("a", "one").unwrap();
        assert_eq!(file.read("a").unwrap(), Some("one".to_string()));
    }

    #[test]
    fn a_write_leaves_only_the_file_in_its_directory() {
        let dir = ScratchDir::new("secret-file-atomic");
        let file = file_in(&dir);
        file.put("a", "one").unwrap();
        file.put("a", "two").unwrap();
        let names: Vec<_> = std::fs::read_dir(&*dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["secrets.json".to_string()]);
    }

    #[cfg(unix)]
    #[test]
    fn the_file_is_readable_by_its_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir = ScratchDir::new("secret-file-mode");
        let file = file_in(&dir);
        file.put("a", "one").unwrap();
        let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(file.path()), 0o600);
        file.put("a", "two").unwrap();
        assert_eq!(mode(file.path()), 0o600);
    }

    #[test]
    fn a_corrupt_file_is_an_error_naming_the_file_in_every_operation() {
        let dir = ScratchDir::new("secret-file-corrupt");
        let file = file_in(&dir);
        std::fs::write(file.path(), "not json").unwrap();
        let path = file.path().display().to_string();
        for error in [
            file.read("a").unwrap_err(),
            file.put("a", "one").unwrap_err(),
            file.remove("a").unwrap_err(),
        ] {
            assert!(error.0.contains(&path), "{error}");
        }
        assert_eq!(std::fs::read(file.path()).unwrap(), b"not json");
    }

    #[test]
    fn a_file_that_cannot_be_read_is_an_error_naming_the_file() {
        let dir = ScratchDir::new("secret-file-unreadable");
        // A directory where the file should be cannot be read as one.
        let path = crate::paths::secrets_path_in(&dir);
        std::fs::create_dir(&path).unwrap();
        let error = SecretFile::new(path.clone()).read("a").unwrap_err();
        assert!(error.0.contains(&path.display().to_string()), "{error}");
    }

    /// A pid no process holds, for the name of a copy a crashed write left staged.
    const NO_SUCH_PID: u32 = 0x7fff_fff0;

    /// A hidden copy of `path` staged beside it as a write names one, last written an hour ago.
    fn leave_staged(path: &Path, content: &str) -> PathBuf {
        let name = path.file_name().unwrap().to_string_lossy();
        let staged = path.with_file_name(format!(".{name}.octoboard-{NO_SUCH_PID}"));
        std::fs::write(&staged, content).unwrap();
        let file = std::fs::File::options().write(true).open(&staged).unwrap();
        file.set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(3600))
            .unwrap();
        staged
    }

    #[test]
    fn a_stale_staged_copy_is_removed_and_the_file_itself_kept() {
        let dir = ScratchDir::new("secret-file-leftovers");
        let file = file_in(&dir);
        file.put("a", "one").unwrap();
        let staged = leave_staged(file.path(), "{\"items\":{\"a\":\"one\"}}");
        assert_eq!(file.clear_leftovers(), 1);
        assert!(!staged.exists());
        assert!(file.path().exists());
        assert_eq!(file.read("a").unwrap(), Some("one".to_string()));
        assert_eq!(file.clear_leftovers(), 0);
    }

    #[test]
    fn clearing_leftovers_with_none_there_removes_nothing_and_creates_no_file() {
        let dir = ScratchDir::new("secret-file-no-leftovers");
        let file = file_in(&dir);
        assert_eq!(file.clear_leftovers(), 0);
        assert!(!file.path().exists());
    }
}
