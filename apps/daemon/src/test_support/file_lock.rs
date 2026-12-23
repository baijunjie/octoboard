//! Taking a file lock whose holder has just let go.

use std::fs::File;
use std::path::Path;

use crate::platform::fs::{try_lock_file, Busy};

/// The exclusive lock on the lock file at `path`, taken once it is free. For a test that takes a lock
/// after its holder let go, in the test or in the code under test: the lock belongs to the open file
/// description, which a process another test is starting shares between its fork and the `exec` that
/// closes it, so a lock just let go can stay held for a moment.
pub(crate) fn lock_once_free(path: &Path) -> File {
    let mut taken = None;
    crate::session::wait::wait_for(super::PATIENCE, || {
        taken = match try_lock_file(path) {
            Ok(file) => Some(file),
            Err(Busy::Held) => None,
            Err(err) => panic!("locking {}: {err:?}", path.display()),
        };
        taken.is_some()
    });
    taken.unwrap_or_else(|| panic!("the lock {} did not come free", path.display()))
}
