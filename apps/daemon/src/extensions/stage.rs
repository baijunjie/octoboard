//! Unpacking a package to import, from a folder or a zip archive, into a staging directory of the
//! library: every entry is kept inside the package (no absolute path, no `..`, no link leading
//! out), and the whole is held to the library's size limits. A source that breaks a rule is
//! refused and its staging directory removed.

use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};

use super::manifest::{self, Manifest};
use crate::protocol::{error_code, CodedError, EXTENSION_MAX_BYTES, EXTENSION_MAX_ENTRIES};
use crate::wire_path::RelPath;

/// The longest link target an archive entry may hold.
const MAX_LINK_TARGET: u64 = 4096;

/// Entries an archive made on macOS carries beside its content, which are no part of a package.
const ARCHIVE_NOISE: &[&str] = &["__MACOSX", ".DS_Store"];

/// A package unpacked into a staging directory, with its manifest read. The directory is removed
/// when this is dropped; [`super::Library::install`] moves the package out of it first.
#[derive(Debug)]
pub struct Staged {
    dir: PathBuf,
    root: PathBuf,
    manifest: Manifest,
}

impl Staged {
    pub fn manifest(&self) -> &Manifest {
        &self.manifest
    }

    /// The package's own directory: the staging directory, or the single folder at its top.
    pub(super) fn package_root(&self) -> &Path {
        &self.root
    }
}

impl Drop for Staged {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Removes a staging directory unless it is handed over.
struct StagingDir(Option<PathBuf>);

impl StagingDir {
    fn path(&self) -> &Path {
        self.0
            .as_deref()
            .expect("a staging directory not yet handed over")
    }

    fn hand_over(mut self) -> PathBuf {
        self.0.take().expect("handed over once")
    }
}

impl Drop for StagingDir {
    fn drop(&mut self) {
        if let Some(dir) = self.0.take() {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

pub(super) fn stage(staging: &Path, source: &Path) -> Result<Staged> {
    let metadata = std::fs::metadata(source).map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            CodedError::raised(
                error_code::PATH_NOT_FOUND,
                format!("`{}` does not exist", source.display()),
                &[("path", &source.to_string_lossy())],
            )
        } else {
            anyhow::Error::new(err).context(format!("looking at `{}`", source.display()))
        }
    })?;
    let dir = staging.join(uuid::Uuid::new_v4().simple().to_string());
    std::fs::create_dir_all(&dir).with_context(|| format!("creating `{}`", dir.display()))?;
    let dir = StagingDir(Some(dir));
    let mut budget = Budget::default();
    let fallback_name = if metadata.is_dir() {
        let source = crate::hostfs::canonical(source)
            .with_context(|| format!("resolving `{}`", source.display()))?;
        copy_folder(&source, &source, dir.path(), &mut budget)?;
        source
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
    } else if metadata.is_file() {
        extract_zip(source, dir.path(), &mut budget)?;
        source
            .file_stem()
            .map(|name| name.to_string_lossy().into_owned())
    } else {
        return Err(not_recognised(source));
    };
    let mut root = dir.path().to_path_buf();
    let mut fallback_name = fallback_name;
    let mut found = manifest::find(&root)?;
    if found.is_none() {
        if let Some(only) = single_folder(&root)? {
            fallback_name = only
                .file_name()
                .map(|name| name.to_string_lossy().into_owned());
            found = manifest::find(&only)?;
            root = only;
        }
    }
    let Some(found) = found else {
        return Err(not_recognised(source));
    };
    let manifest = manifest::read(&root, found, fallback_name.as_deref())?;
    Ok(Staged {
        dir: dir.hand_over(),
        root,
        manifest,
    })
}

fn not_recognised(source: &Path) -> anyhow::Error {
    CodedError::raised(
        error_code::EXTENSION_NOT_RECOGNISED,
        format!(
            "`{}` holds neither a plugin.json manifest nor a SKILL.md",
            source.display()
        ),
        &[("path", &source.to_string_lossy())],
    )
}

fn unsafe_entry(entry: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::EXTENSION_PACKAGE_UNSAFE,
        format!("the package's entry `{entry}` would land outside it"),
        &[("entry", entry)],
    )
}

fn unreadable_archive(source: &Path, err: impl std::fmt::Display) -> anyhow::Error {
    CodedError::raised(
        error_code::EXTENSION_ARCHIVE_UNREADABLE,
        format!(
            "`{}` is no zip archive that can be read: {err}",
            source.display()
        ),
        &[("path", &source.to_string_lossy())],
    )
}

/// The single folder at the top of `root`, archive noise aside, if that is all it holds.
fn single_folder(root: &Path) -> Result<Option<PathBuf>> {
    let mut only = None;
    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
        let name = entry.file_name();
        if ARCHIVE_NOISE.iter().any(|noise| name == *noise) {
            continue;
        }
        if only.is_some() || !entry.file_type()?.is_dir() {
            return Ok(None);
        }
        only = Some(entry.path());
    }
    Ok(only)
}

/// What a package has taken of the library's limits so far.
#[derive(Default)]
struct Budget {
    bytes: u64,
    entries: usize,
}

impl Budget {
    fn add_entry(&mut self) -> Result<()> {
        self.entries += 1;
        if self.entries > EXTENSION_MAX_ENTRIES {
            return Err(too_large());
        }
        Ok(())
    }

    /// The bytes a file may still hold.
    fn left(&self) -> u64 {
        EXTENSION_MAX_BYTES - self.bytes
    }

    fn add_bytes(&mut self, bytes: u64) -> Result<()> {
        self.bytes += bytes;
        if self.bytes > EXTENSION_MAX_BYTES {
            return Err(too_large());
        }
        Ok(())
    }
}

fn too_large() -> anyhow::Error {
    CodedError::raised(
        error_code::EXTENSION_TOO_LARGE,
        format!(
            "a package holds at most {EXTENSION_MAX_BYTES} bytes in at most \
             {EXTENSION_MAX_ENTRIES} files and directories"
        ),
        &[
            ("limit", &EXTENSION_MAX_BYTES.to_string()),
            ("entries", &EXTENSION_MAX_ENTRIES.to_string()),
        ],
    )
}

/// Copies at most what `budget` leaves of `from` into `to`, a file that must not exist yet.
fn copy_bounded(mut from: impl Read, to: &Path, budget: &mut Budget) -> Result<()> {
    let mut file = File::create_new(to).with_context(|| format!("creating `{}`", to.display()))?;
    let copied = std::io::copy(&mut (&mut from).take(budget.left() + 1), &mut file)
        .with_context(|| format!("writing `{}`", to.display()))?;
    budget.add_bytes(copied)?;
    file.flush()?;
    Ok(())
}

/// Copies the folder `dir`, inside the package folder `top` (both canonical), into `to`. A link
/// is copied as the file it leads to where that is a regular file inside `top`; any other link,
/// and anything but a file or a directory, is refused. A `.git` at the top, a repository's own
/// records (a plugin at the top of the repository it is fetched from), is no part of the package
/// and is left out.
fn copy_folder(top: &Path, dir: &Path, to: &Path, budget: &mut Budget) -> Result<()> {
    let mut entries = std::fs::read_dir(dir)
        .with_context(|| format!("reading `{}`", dir.display()))?
        .collect::<std::io::Result<Vec<_>>>()?;
    entries.sort_by_key(|entry| entry.file_name());
    if dir == top {
        entries.retain(|entry| entry.file_name() != ".git");
    }
    for entry in entries {
        budget.add_entry()?;
        let path = entry.path();
        let shown = || {
            RelPath::below(top, &path)
                .map(|rel| rel.to_wire())
                .unwrap_or_else(|| path.to_string_lossy().into_owned())
        };
        let target = to.join(entry.file_name());
        let kind = entry.file_type()?;
        if kind.is_dir() {
            std::fs::create_dir(&target)
                .with_context(|| format!("creating `{}`", target.display()))?;
            copy_folder(top, &path, &target, budget)?;
        } else if kind.is_file() {
            copy_bounded(
                crate::platform::fs::open_regular(&path)
                    .with_context(|| format!("opening `{}`", path.display()))?,
                &target,
                budget,
            )?;
            copy_executable_bit(&path, &target)?;
        } else if kind.is_symlink() {
            let Ok(resolved) = crate::hostfs::canonical(&path) else {
                return Err(unsafe_entry(&shown()));
            };
            let inside = resolved.starts_with(top);
            let is_file = std::fs::metadata(&resolved).is_ok_and(|meta| meta.is_file());
            if !inside || !is_file {
                return Err(unsafe_entry(&shown()));
            }
            copy_bounded(
                crate::platform::fs::open_regular(&resolved)
                    .with_context(|| format!("opening `{}`", resolved.display()))?,
                &target,
                budget,
            )?;
            copy_executable_bit(&resolved, &target)?;
        } else {
            return Err(unsafe_entry(&shown()));
        }
    }
    Ok(())
}

fn copy_executable_bit(from: &Path, to: &Path) -> Result<()> {
    if crate::platform::fs::is_executable(from) {
        crate::platform::fs::mark_executable(to)?;
    }
    Ok(())
}

/// Unpacks the zip archive `source` into `to`. A link entry is materialised, once every other
/// entry is in place, as a copy of the regular file it leads to inside the package; one that
/// leads anywhere else is refused, as is an entry named with a backslash or a drive.
fn extract_zip(source: &Path, to: &Path, budget: &mut Budget) -> Result<()> {
    let file = crate::platform::fs::open_regular(source)
        .with_context(|| format!("opening `{}`", source.display()))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|err| unreadable_archive(source, err))?;
    let mut links = Vec::new();
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|err| unreadable_archive(source, err))?;
        let raw = entry.name_raw().to_vec();
        let shown = String::from_utf8_lossy(&raw).into_owned();
        let trimmed = raw.strip_suffix(b"/").unwrap_or(&raw).to_vec();
        if ARCHIVE_NOISE.iter().any(|noise| {
            trimmed
                .split(|&b| b == b'/')
                .any(|part| part == noise.as_bytes())
        }) {
            continue;
        }
        budget.add_entry()?;
        if names_foreign_path(&trimmed) {
            return Err(unsafe_entry(&shown));
        }
        let rel = RelPath::from_bytes(trimmed)
            .filter(|rel| !rel.is_root())
            .ok_or_else(|| unsafe_entry(&shown))?;
        let target = to.join(rel.host_path().ok_or_else(|| unsafe_entry(&shown))?);
        if entry.is_dir() {
            std::fs::create_dir_all(&target)
                .with_context(|| format!("creating `{}`", target.display()))?;
        } else if entry.is_symlink() {
            let mut link = String::new();
            (&mut entry)
                .take(MAX_LINK_TARGET)
                .read_to_string(&mut link)
                .map_err(|_| unsafe_entry(&shown))?;
            links.push((rel, link, shown));
        } else if entry.is_file() {
            if entry.size() > budget.left() {
                return Err(too_large());
            }
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)
                    .with_context(|| format!("creating `{}`", parent.display()))?;
            }
            if std::fs::symlink_metadata(&target).is_ok() {
                // The same entry twice: which would win is the archive's secret.
                return Err(unsafe_entry(&shown));
            }
            let executable = entry
                .unix_mode()
                .is_some_and(crate::platform::fs::mode_lets_run);
            copy_bounded(&mut entry, &target, budget).map_err(|err| {
                match err.downcast_ref::<CodedError>() {
                    Some(_) => err,
                    None => unreadable_archive(source, err),
                }
            })?;
            if executable {
                crate::platform::fs::mark_executable(&target)?;
            }
        } else {
            return Err(unsafe_entry(&shown));
        }
    }
    for (rel, link, shown) in links {
        let resolved = resolve_link(&rel, &link).ok_or_else(|| unsafe_entry(&shown))?;
        let from = to.join(resolved.host_path().ok_or_else(|| unsafe_entry(&shown))?);
        let is_file = std::fs::symlink_metadata(&from).is_ok_and(|meta| meta.is_file());
        let target = to.join(rel.host_path().ok_or_else(|| unsafe_entry(&shown))?);
        if !is_file || std::fs::symlink_metadata(&target).is_ok() {
            return Err(unsafe_entry(&shown));
        }
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)?;
        }
        copy_bounded(File::open(&from)?, &target, budget)?;
        copy_executable_bit(&from, &target)?;
    }
    Ok(())
}

/// Whether the archive entry name `name` would be a separator or a drive on some host: it holds a
/// backslash, or its first component is a drive spec (a letter and a `:`). Refused on every host,
/// so a package lands the same everywhere.
fn names_foreign_path(name: &[u8]) -> bool {
    let first = name.split(|&b| b == b'/').next().unwrap_or_default();
    name.contains(&b'\\')
        || (first.len() >= 2 && first[0].is_ascii_alphabetic() && first[1] == b':')
}

/// Where the link entry `rel` with the target `link` leads, read lexically below the package's
/// top, or `None` where it leads out of it or is absolute.
fn resolve_link(rel: &RelPath, link: &str) -> Option<RelPath> {
    if link.starts_with('/') || link.starts_with('\\') || link.contains(':') {
        return None;
    }
    let mut parts: Vec<Vec<u8>> = rel
        .parent()?
        .as_bytes()
        .split(|&b| b == b'/')
        .filter(|part| !part.is_empty())
        .map(<[u8]>::to_vec)
        .collect();
    for part in link.split(['/', '\\']) {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            name => parts.push(name.as_bytes().to_vec()),
        }
    }
    RelPath::from_bytes(parts.join(&b'/')).filter(|resolved| !resolved.is_root())
}

#[cfg(test)]
mod resolve_tests {
    use super::*;

    fn rel(text: &str) -> RelPath {
        RelPath::parse(text).unwrap()
    }

    #[test]
    fn a_link_resolves_below_the_package_top_or_not_at_all() {
        assert_eq!(
            resolve_link(&rel("skills/a/link"), "../b/SKILL.md"),
            Some(rel("skills/b/SKILL.md"))
        );
        assert_eq!(
            resolve_link(&rel("link"), "SKILL.md"),
            Some(rel("SKILL.md"))
        );
        assert_eq!(resolve_link(&rel("link"), "../outside"), None);
        assert_eq!(resolve_link(&rel("a/link"), "../../outside"), None);
        assert_eq!(resolve_link(&rel("link"), "/etc/passwd"), None);
        assert_eq!(resolve_link(&rel("link"), "C:\\Windows"), None);
        assert_eq!(resolve_link(&rel("a/link"), ".."), None);
    }
}
