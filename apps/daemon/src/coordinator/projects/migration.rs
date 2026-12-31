//! Cross-volume copies are built beside the destination. Only a verified tree can take its
//! final name. The source remains recoverable even after a successful database commit.

use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read};
use std::path::{Path, PathBuf};

use anyhow::{ensure, Result};

use crate::hostfs;
use crate::platform::fs::{open_without_links, Opens};

pub(super) struct StagedCopy {
    path: PathBuf,
    identity: hostfs::identity::Identity,
}

impl StagedCopy {
    pub(super) fn path(&self) -> &Path {
        &self.path
    }

    pub(super) fn intact(&self, path: &Path) -> bool {
        hostfs::identity::of_directory(path) == Some(self.identity)
    }
}

impl Drop for StagedCopy {
    fn drop(&mut self) {
        if self.intact(&self.path) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}

pub(super) fn stage_copy(source: &Path, target: &Path) -> Result<StagedCopy> {
    let source = hostfs::canonical(source)?;
    let parent = hostfs::canonical(
        target
            .parent()
            .ok_or_else(|| io::Error::other("no parent"))?,
    )?;
    let path = parent.join(format!(".octoboard-move-{}", uuid::Uuid::new_v4()));
    crate::platform::fs::create_staging_dir(&path)?;
    let stage = StagedCopy {
        identity: hostfs::identity::of_directory(&path)
            .ok_or_else(|| io::Error::other("unknown copy identity"))?,
        path,
    };
    walk(&source, stage.path(), Path::new(""), true)?;
    verify(&source, stage.path())?;
    Ok(stage)
}

pub(super) fn verify(source: &Path, target: &Path) -> Result<()> {
    walk(
        &hostfs::canonical(source)?,
        &hostfs::canonical(target)?,
        Path::new(""),
        false,
    )
}

fn regular(root: &Path, relative: &Path) -> io::Result<File> {
    let path = crate::wire_path::RelPath::below(root, &root.join(relative))
        .ok_or_else(|| io::Error::other("invalid entry path"))?;
    crate::browse::live::open_searchable(root, &path, u64::MAX)?
        .ok_or_else(|| io::Error::other("unsupported entry type"))
}

fn equal(left: File, right: File) -> io::Result<bool> {
    let (mut left, mut right) = (BufReader::new(left), BufReader::new(right));
    loop {
        let a = left.fill_buf()?;
        let b = right.fill_buf()?;
        let len = a.len().min(b.len());
        if len == 0 {
            return Ok(a.is_empty() && b.is_empty());
        }
        if a[..len] != b[..len] {
            return Ok(false);
        }
        left.consume(len);
        right.consume(len);
    }
}

fn walk(source: &Path, target: &Path, below: &Path, copying: bool) -> Result<()> {
    let from = source.join(below);
    let to = target.join(below);
    let dir = open_without_links(source, below, Opens::Directory)?;
    let before = dir.metadata()?;
    if copying {
        if !below.as_os_str().is_empty() {
            fs::create_dir(&to)?;
        }
    } else {
        open_without_links(target, below, Opens::Directory)?;
    }
    let mut count = 0;
    for entry in fs::read_dir(&from)? {
        let entry = entry?;
        let relative = below.join(entry.file_name());
        let output = target.join(&relative);
        let kind = entry.file_type()?;
        if kind.is_dir() {
            walk(source, target, &relative, copying)?;
        } else if kind.is_symlink() {
            let link = fs::read_link(entry.path())?;
            if copying {
                crate::platform::fs::copy_symlink(&entry.path(), &link, &output)?;
            } else {
                ensure!(fs::read_link(&output)? == link, "link changed");
            }
        } else {
            ensure!(kind.is_file(), "unsupported project entry");
            let input = regular(source, &relative)?;
            let metadata = input.metadata()?;
            ensure!(metadata.is_file(), "not a regular file");
            if copying {
                let mut file = crate::platform::fs::create_private(
                    &output,
                    fs::OpenOptions::new().write(true).create_new(true),
                )?;
                ensure!(
                    io::copy(&mut input.take(metadata.len()), &mut file)? == metadata.len(),
                    "file changed"
                );
                file.set_permissions(metadata.permissions())?;
                file.sync_all()?;
            } else {
                let other = regular(target, &relative)?;
                ensure!(
                    metadata.len() == other.metadata()?.len() && equal(input, other)?,
                    "file changed"
                );
            }
        }
        count += 1;
    }
    ensure!(
        before.modified()? == dir.metadata()?.modified()?,
        "directory changed"
    );
    if copying {
        fs::set_permissions(&to, before.permissions())?;
    } else {
        let entries = fs::read_dir(&to)?.try_fold(0usize, |n, entry| entry.map(|_| n + 1))?;
        ensure!(entries == count, "directory changed");
    }
    Ok(())
}

/// On failure only remove directories this migration created, from the bottom up. Never remove
/// anything another process has put inside them or substituted in the meantime.
#[derive(Default)]
pub(super) struct NewParents(Vec<(PathBuf, hostfs::identity::Identity)>);

impl NewParents {
    pub(super) fn create(parent: &Path) -> Result<Self> {
        let mut missing = Vec::new();
        for path in parent.ancestors() {
            match fs::symlink_metadata(path) {
                Ok(_) => break,
                Err(err) if err.kind() == io::ErrorKind::NotFound => missing.push(path),
                Err(err) => return Err(err.into()),
            }
        }
        let mut created = Self::default();
        for path in missing.into_iter().rev() {
            fs::create_dir(path)?;
            let id = hostfs::identity::of_directory(path)
                .ok_or_else(|| io::Error::other("unknown new directory"))?;
            created.0.push((path.to_owned(), id));
        }
        Ok(created)
    }

    pub(super) fn keep(&mut self) {
        self.0.clear();
    }
}

impl Drop for NewParents {
    fn drop(&mut self) {
        for (path, identity) in self.0.iter().rev() {
            if hostfs::identity::of_directory(path) == Some(*identity) {
                let _ = fs::remove_dir(path);
            }
        }
    }
}
