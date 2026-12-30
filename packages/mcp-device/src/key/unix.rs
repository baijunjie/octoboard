use std::{fs::File, io, path::Path};

pub(super) fn private_file(path: &Path) -> io::Result<File> {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};

    let file = File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.mode() & 0o077 != 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    use crate::DeviceKey;
    use std::{
        fs,
        os::unix::fs::{symlink, PermissionsExt},
    };

    #[test]
    fn the_device_key_must_be_private_and_cannot_be_opened_through_a_symlink() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("device.key");
        DeviceKey::create(&path).unwrap();
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o077, 0);
        let link = directory.path().join("link.key");
        symlink(&path, &link).unwrap();
        assert_eq!(
            DeviceKey::open(&link).err().unwrap().raw_os_error(),
            Some(libc::ELOOP)
        );
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(
            DeviceKey::open(&path).err().unwrap().kind(),
            std::io::ErrorKind::PermissionDenied
        );
    }
}
