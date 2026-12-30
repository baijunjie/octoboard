use std::{fs::File, io, path::Path};

pub(super) fn private_file(path: &Path) -> io::Result<File> {
    if !path.symlink_metadata()?.is_file() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    File::open(path)
}
