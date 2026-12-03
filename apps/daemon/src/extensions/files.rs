//! Reading a stored package's files, read only: its file tree and one file's content.

use std::io::Read;
use std::path::Path;

use anyhow::{Context, Result};

use crate::browse::content::{file_content, sniff_image};
use crate::protocol::{
    error_code, CodedError, ContentKind, ExtensionFile, ExtensionFileContent, ExtensionFileKind,
    FileContent, EXTENSION_MAX_ENTRIES, EXTENSION_MAX_READ_BYTES,
};
use crate::wire_path::RelPath;

/// Every file and directory below the package directory `root`, sorted by path. Anything else
/// (a link, which the library never stores) is left out, and so is what lies past
/// [`EXTENSION_MAX_ENTRIES`].
pub fn list_files(root: &Path) -> Result<Vec<ExtensionFile>> {
    let mut files = Vec::new();
    walk(root, root, &mut files)?;
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}

fn walk(root: &Path, dir: &Path, files: &mut Vec<ExtensionFile>) -> Result<()> {
    let entries = std::fs::read_dir(dir).with_context(|| format!("reading `{}`", dir.display()))?;
    for entry in entries {
        if files.len() >= EXTENSION_MAX_ENTRIES {
            return Ok(());
        }
        let entry = entry?;
        let path = entry.path();
        let Some(rel) = RelPath::below(root, &path) else {
            continue;
        };
        let metadata = entry.metadata()?;
        let kind = entry.file_type()?;
        if kind.is_dir() {
            files.push(ExtensionFile {
                path: rel.to_wire(),
                kind: ExtensionFileKind::Directory,
                size: None,
            });
            walk(root, &path, files)?;
        } else if kind.is_file() {
            files.push(ExtensionFile {
                path: rel.to_wire(),
                kind: ExtensionFileKind::File,
                size: Some(metadata.len()),
            });
        }
    }
    Ok(())
}

/// The file `path` (the wire form of a path below the package directory `root`), its body as a
/// project file's is (`file_content`). A file over [`EXTENSION_MAX_READ_BYTES`] is read in part:
/// its start as text where that is UTF-8, cut at a character, else with no data, so no image is
/// cut. Refused with `extension_file_not_found` for a path that is no regular file there, a link in
/// its way included.
pub fn read_file(root: &Path, path: &str) -> Result<ExtensionFileContent> {
    let not_found = || {
        CodedError::raised(
            error_code::EXTENSION_FILE_NOT_FOUND,
            format!("the package has no file `{path}`"),
            &[("path", path)],
        )
    };
    let rel = RelPath::parse(path)
        .filter(|rel| !rel.is_root())
        .ok_or_else(not_found)?;
    let below = rel.host_path().ok_or_else(not_found)?;
    let root = crate::hostfs::canonical(root)
        .with_context(|| format!("resolving `{}`", root.display()))?;
    let file =
        crate::platform::fs::open_without_links(&root, &below, crate::platform::fs::Opens::File)
            .map_err(|_| not_found())?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(not_found());
    }
    let size = metadata.len();
    let mut bytes = Vec::new();
    file.take(EXTENSION_MAX_READ_BYTES as u64)
        .read_to_end(&mut bytes)
        .with_context(|| format!("reading `{path}`"))?;
    let truncated = (bytes.len() as u64) < size;
    let body = if truncated {
        // The start of a long file: as text where it is, else only what it is called.
        match text_of_start(&bytes) {
            Some(text) => FileContent {
                size,
                kind: ContentKind::Text,
                media_type: None,
                text: Some(text),
                data: None,
            },
            None => FileContent {
                size,
                kind: ContentKind::Binary,
                media_type: sniff_image(&bytes),
                text: None,
                data: None,
            },
        }
    } else {
        file_content(bytes)
    };
    Ok(ExtensionFileContent {
        path: path.to_string(),
        truncated,
        body,
    })
}

/// `bytes`, the start of a longer file, as text, or `None` where they are not UTF-8 or hold a NUL;
/// a character the cut split is dropped.
fn text_of_start(bytes: &[u8]) -> Option<String> {
    if bytes.contains(&0) {
        return None;
    }
    let valid = match std::str::from_utf8(bytes) {
        Ok(_) => bytes.len(),
        Err(err) if err.error_len().is_none() => err.valid_up_to(),
        Err(_) => return None,
    };
    String::from_utf8(bytes[..valid].to_vec()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cut_character_is_dropped_but_bad_text_is_not_text() {
        let word = "日本".as_bytes();
        assert_eq!(text_of_start(&word[..4]), Some("日".to_string()));
        assert_eq!(text_of_start(b"a\0b"), None);
        assert_eq!(text_of_start(&[0xff, b'a']), None);
        assert_eq!(text_of_start(b"plain"), Some("plain".to_string()));
    }
}
