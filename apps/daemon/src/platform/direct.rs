//! A daemon without a desktop credential store can keep Direct keys in its private tree.
pub(crate) const FILES: bool = cfg!(test) || cfg!(target_os = "linux");

pub(crate) fn file_backend() -> bool {
    cfg!(test) || (FILES && !super::secret_store::available())
}

pub(crate) fn check_directory(path: &std::path::Path) -> std::io::Result<()> {
    #[cfg(unix)]
    return super::local_socket::check_private_tree(path);
    #[cfg(windows)]
    if super::fs::is_private_to_user(path) {
        Ok(())
    } else {
        Err(std::io::ErrorKind::PermissionDenied.into())
    }
}
