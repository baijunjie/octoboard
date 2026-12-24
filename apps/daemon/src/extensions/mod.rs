//! The extension library on disk: the skill and plugin packages Octoboard owns under
//! `~/.octoboard/extensions/`, which it hands to the sessions it launches without copying them
//! into a project or an account's configuration. The records of the packages are the store's
//! (`Store::insert_extension` and its neighbours); the wire types are `protocol::extensions`; the
//! requests that change the library are `coordinator::extensions`.
//!
//! Layout: one directory per package per version, grouped by origin and name,
//! `<root>/<origin>/<name>/<version>/`, where `<origin>` is `import` or `built-in` and
//! `<version>` is `v-<version>` for a version its manifest states or `unversioned`, so that
//! several versions of a package sit side by side. A marketplace's package is grouped by its
//! marketplace's name as well, `<root>/marketplace/<marketplace>/<name>/<version>/`, as two
//! marketplaces may each offer a plugin of one name. A package's files are never edited once
//! stored. Work in progress lives in directories of the root that no package can be named after:
//! `.staging/`, where an import is unpacked and checked, or a repository cloned (a git source's
//! clone is kept there for ten minutes, [`Library::cloned`]), before it is moved into place, and
//! `.removing/`, where a deleted package's versions are moved before they are removed; whatever is
//! left in either is a crashed daemon's and is cleared at startup ([`Library::clear_leftovers`]).
//! `.marketplaces/<id>/` holds the copy of a marketplace's git repository its catalogue is read
//! from (see [`marketplace`]); a marketplace in a folder is read where it is.
//!
//! Every function here blocks on the file system: a request runs it on a blocking thread.

pub mod built_in;
mod clones;
pub mod fetch;
mod files;
pub mod inspect;
pub mod launch;
mod manifest;
pub mod marketplace;
pub mod mcp_json;
pub mod oauth;
pub mod outcome;
pub mod plugin_servers;
pub mod secrets;
mod stage;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Context, Result};

use crate::protocol::{error_code, CodedError, ExtensionOrigin, EXTENSION_MAX_NAME_CHARS};

pub use files::{list_files, read_file};
pub use manifest::{Manifest, SKILL_MANIFEST};
pub use stage::{GeneratedManifest, Opened, Staged};

const STAGING: &str = ".staging";
const REMOVING: &str = ".removing";
const MARKETPLACES: &str = ".marketplaces";

/// The extension library rooted at a directory (`~/.octoboard/extensions` for the daemon).
#[derive(Debug, Clone)]
pub struct Library {
    root: PathBuf,
    clones: Arc<clones::Clones>,
}

impl Library {
    pub fn new(root: PathBuf) -> Self {
        Self::keeping_clones(root, clones::KEEP)
    }

    /// A library that keeps a git source's clone for `keep` instead of the usual time.
    #[cfg(test)]
    pub fn with_clones_kept_for(root: PathBuf, keep: std::time::Duration) -> Self {
        Self::keeping_clones(root, keep)
    }

    fn keeping_clones(root: PathBuf, keep: std::time::Duration) -> Self {
        Self {
            root,
            clones: clones::Clones::new(keep),
        }
    }

    #[cfg(test)]
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The directory of every version of the package of `origin` named `name`.
    pub fn package_dir(&self, origin: ExtensionOrigin, name: &str) -> PathBuf {
        self.root.join(origin_dir(origin)).join(name)
    }

    /// The directory of the version `version` (none for a manifest that states none) of the
    /// package of `origin` named `name`.
    #[cfg(test)]
    pub fn version_dir(
        &self,
        origin: ExtensionOrigin,
        name: &str,
        version: Option<&str>,
    ) -> PathBuf {
        self.package_dir(origin, name)
            .join(version_dir_name(version))
    }

    /// The directory of every version of the package named `name` installed from the
    /// marketplace named `marketplace`.
    pub fn marketplace_package_dir(&self, marketplace: &str, name: &str) -> PathBuf {
        self.root
            .join(origin_dir(ExtensionOrigin::Marketplace))
            .join(marketplace)
            .join(name)
    }

    /// The directory a git marketplace's repository is kept in.
    pub fn marketplace_copy_dir(&self, marketplace: &str) -> PathBuf {
        self.root.join(MARKETPLACES).join(marketplace)
    }

    /// Moves the fresh copy at `fresh` (a [`Scratch`] path) into place as the repository of the
    /// git marketplace `marketplace`, replacing the copy there.
    pub fn put_marketplace_copy(&self, fresh: &Path, marketplace: &str) -> Result<()> {
        let target = self.marketplace_copy_dir(marketplace);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("creating `{}`", parent.display()))?;
        }
        match std::fs::remove_dir_all(&target) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => {
                return Err(
                    anyhow::Error::new(err).context(format!("removing `{}`", target.display()))
                )
            }
        }
        std::fs::rename(fresh, &target)
            .with_context(|| format!("moving a marketplace's copy into `{}`", target.display()))
    }

    /// Removes the repository copy of the marketplace `marketplace`, where there is one; a failure
    /// is logged.
    pub fn discard_marketplace_copy(&self, marketplace: &str) {
        let copy = self.marketplace_copy_dir(marketplace);
        if let Err(err) = std::fs::remove_dir_all(&copy) {
            if err.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!("could not remove `{}`: {err}", copy.display());
            }
        }
    }

    /// A fresh directory path in the staging area, for a clone; nothing is created at it, and it
    /// is removed when the returned guard is dropped.
    pub fn scratch(&self) -> Result<Scratch> {
        let staging = self.root.join(STAGING);
        std::fs::create_dir_all(&staging)
            .with_context(|| format!("creating `{}`", staging.display()))?;
        Ok(Scratch(
            staging.join(uuid::Uuid::new_v4().simple().to_string()),
        ))
    }

    /// The clone of the git repository `url` at `reference`, kept for ten minutes in the staging
    /// area for the requests that follow on it: the kept one, or the one `clone` makes into the
    /// path it is given. The clone goes once the time is up and the last holder of the returned
    /// guard lets go.
    pub fn cloned(
        &self,
        url: &str,
        reference: Option<&str>,
        clone: impl FnOnce(&Path) -> Result<()>,
    ) -> Result<Arc<Scratch>> {
        clones::Clones::get(&self.clones, url, reference, || self.scratch(), clone)
    }

    /// Opens the folder or zip archive `source` to read what it holds: a folder where it is, an
    /// archive unpacked into the staging area for as long as the returned [`Opened`] lives.
    pub fn open(&self, source: &Path) -> Result<Opened> {
        stage::open(&self.root.join(STAGING), source)
    }

    /// [`Library::stage`] for the folder `source`, a package with no name of its own taking
    /// `fallback_name` in place of the folder's.
    pub fn stage_named(&self, source: &Path, fallback_name: Option<&str>) -> Result<Staged> {
        stage::stage_as(&self.root.join(STAGING), source, None, fallback_name)
    }

    /// Unpacks the folder or zip archive `source` into a fresh staging directory and reads its
    /// manifest, refusing a source that is no package or breaks the library's rules. Nothing is
    /// left behind when it is refused, and the staged copy goes when the [`Staged`] is dropped
    /// without being installed.
    pub fn stage(&self, source: &Path) -> Result<Staged> {
        stage::stage(&self.root.join(STAGING), source, None)
    }

    /// [`Library::stage`] for the folder `source` of a marketplace's plugin, `generated` written
    /// into the staged copy as its plugin manifest where it says so; `source` itself is not touched.
    pub fn stage_plugin(&self, source: &Path, generated: &GeneratedManifest<'_>) -> Result<Staged> {
        stage::stage(&self.root.join(STAGING), source, Some(generated))
    }

    /// Moves `staged` into place as the version its manifest states of the package of `origin`,
    /// and returns the version's directory. Refused with `extension_name_taken` when that
    /// directory is there already.
    pub fn install(&self, staged: Staged, origin: ExtensionOrigin) -> Result<PathBuf> {
        let manifest = staged.manifest();
        let package = self.package_dir(origin, &manifest.name);
        let version = manifest.version.clone();
        self.install_into(staged, &package, version.as_deref())
    }

    /// Moves `staged` into place as the version `version` (none for no version) of the package
    /// named `name` of the marketplace named `marketplace`, and returns the version's directory.
    /// Refused with `extension_name_taken` when that directory is there already.
    pub fn install_from_marketplace(
        &self,
        staged: Staged,
        marketplace: &str,
        name: &str,
        version: Option<&str>,
    ) -> Result<PathBuf> {
        let package = self.marketplace_package_dir(marketplace, name);
        self.install_into(staged, &package, version)
    }

    fn install_into(
        &self,
        staged: Staged,
        package: &Path,
        version: Option<&str>,
    ) -> Result<PathBuf> {
        let manifest = staged.manifest();
        let target = package.join(version_dir_name(version));
        std::fs::create_dir_all(package)
            .with_context(|| format!("creating `{}`", package.display()))?;
        match std::fs::symlink_metadata(&target) {
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            _ => {
                return Err(CodedError::raised(
                    error_code::EXTENSION_NAME_TAKEN,
                    format!("`{}` is in the extension library already", target.display()),
                    &[("name", &manifest.name), ("kind", manifest.kind.as_str())],
                ))
            }
        }
        std::fs::rename(staged.package_root(), &target)
            .with_context(|| format!("moving a package into `{}`", target.display()))?;
        Ok(target)
    }

    /// Removes a version's directory `dir` that [`Library::install`] put in place, and its
    /// package's directory (and a marketplace's, for a marketplace's package) where nothing else
    /// is left in it; used where recording the version failed.
    pub fn discard(&self, dir: &Path) {
        let _ = std::fs::remove_dir_all(dir);
        remove_empty_parents(&self.root, dir);
    }

    /// Moves the version directories `dirs`, of one package or of several deleted together, out of
    /// the library, to be removed with [`Removal::finish`] once their records are gone, or put
    /// back with [`Removal::put_back`] if they cannot be. A directory outside the library, or one
    /// that is not there any more, is left alone.
    pub fn begin_removal(&self, dirs: &[PathBuf]) -> Result<Removal> {
        let aside = self
            .root
            .join(REMOVING)
            .join(uuid::Uuid::new_v4().simple().to_string());
        std::fs::create_dir_all(&aside)
            .with_context(|| format!("creating `{}`", aside.display()))?;
        let mut removal = Removal {
            root: self.root.clone(),
            aside,
            moved: Vec::new(),
        };
        for (index, dir) in dirs.iter().enumerate() {
            if !self.holds(dir) {
                continue;
            }
            let parked = removal.aside.join(index.to_string());
            match std::fs::rename(dir, &parked) {
                Ok(()) => removal.moved.push((dir.clone(), parked)),
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(err) => {
                    removal.put_back();
                    return Err(anyhow::Error::new(err)
                        .context(format!("moving `{}` out of the library", dir.display())));
                }
            }
        }
        Ok(removal)
    }

    /// Removes what a crashed daemon left in the staging and removal directories.
    pub fn clear_leftovers(&self) {
        for leftover in [STAGING, REMOVING] {
            let dir = self.root.join(leftover);
            if let Err(err) = std::fs::remove_dir_all(&dir) {
                if err.kind() != std::io::ErrorKind::NotFound {
                    tracing::warn!("could not clear `{}`: {err}", dir.display());
                }
            }
        }
    }

    /// Whether `dir` is a package version's directory of this library, judged by its text: two
    /// levels below an origin's directory, or three below the marketplaces' one.
    fn holds(&self, dir: &Path) -> bool {
        let Ok(rest) = dir.strip_prefix(&self.root) else {
            return false;
        };
        let parts: Vec<_> = rest.components().collect();
        let depth = match parts.first() {
            Some(std::path::Component::Normal(first))
                if *first == origin_dir(ExtensionOrigin::Marketplace) =>
            {
                4
            }
            _ => 3,
        };
        parts.len() == depth
            && parts.iter().all(|part| {
                matches!(part, std::path::Component::Normal(name)
                    if !name.to_string_lossy().starts_with('.'))
            })
    }
}

/// Versions of deleted packages moved out of the library, on their way to being removed.
#[derive(Debug)]
pub struct Removal {
    root: PathBuf,
    aside: PathBuf,
    moved: Vec<(PathBuf, PathBuf)>,
}

impl Removal {
    /// Removes the moved versions for good, and each package directory (and marketplace's
    /// directory) left empty.
    pub fn finish(self) {
        for (dir, _) in &self.moved {
            remove_empty_parents(&self.root, dir);
        }
        if let Err(err) = std::fs::remove_dir_all(&self.aside) {
            tracing::warn!(
                "could not remove the deleted package's files in `{}`: {err}",
                self.aside.display()
            );
        }
    }

    /// Moves the versions back where they were.
    pub fn put_back(&self) {
        for (dir, parked) in &self.moved {
            if let Err(err) = std::fs::rename(parked, dir) {
                tracing::warn!(
                    "could not put `{}` back from `{}`: {err}",
                    dir.display(),
                    parked.display()
                );
            }
        }
        let _ = std::fs::remove_dir(&self.aside);
    }
}

/// A path in the staging area that is removed, with whatever is at it, when this is dropped.
#[derive(Debug)]
pub struct Scratch(PathBuf);

impl Scratch {
    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The name of the directory of the version `version` (none for no version) of a package.
fn version_dir_name(version: Option<&str>) -> String {
    match version {
        Some(version) => format!("v-{version}"),
        None => "unversioned".to_string(),
    }
}

/// Removes the package directory above the version directory `dir`, and for a marketplace's
/// package its marketplace's directory, where each is left empty; never `root` or an origin's
/// directory.
fn remove_empty_parents(root: &Path, dir: &Path) {
    let Some(package) = dir.parent() else {
        return;
    };
    let _ = std::fs::remove_dir(package);
    if let Some(scope) = package.parent() {
        if scope.parent() == Some(&root.join(origin_dir(ExtensionOrigin::Marketplace))) {
            let _ = std::fs::remove_dir(scope);
        }
    }
}

/// The directory name of `origin`'s packages.
fn origin_dir(origin: ExtensionOrigin) -> &'static str {
    match origin {
        ExtensionOrigin::Marketplace => "marketplace",
        ExtensionOrigin::Import => "import",
        ExtensionOrigin::BuiltIn => "built-in",
        // A connector has no files; the name is never a directory of the library.
        ExtensionOrigin::Created => "created",
    }
}

/// Whether `name` may name a package: 1 to [`EXTENSION_MAX_NAME_CHARS`] ASCII letters, digits,
/// `.`, `_` and `-`, starting with a letter or a digit, and no name Windows reserves for a
/// device. It names a directory of the library on every host.
pub fn is_valid_name(name: &str) -> bool {
    is_valid_token(name, &['.', '_', '-']) && !is_reserved_on_windows(name)
}

/// Whether `version` may name a version: the characters of a name, and `+`, which brings in a
/// semantic version's build metadata (`1.2.0+build.5`); it names a directory too, and `+` is a
/// file name character on every host.
pub fn is_valid_version(version: &str) -> bool {
    is_valid_token(version, &['.', '_', '-', '+'])
}

fn is_valid_token(text: &str, others: &[char]) -> bool {
    let mut chars = text.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    text.chars().count() <= EXTENSION_MAX_NAME_CHARS
        && first.is_ascii_alphanumeric()
        && chars.all(|c| c.is_ascii_alphanumeric() || others.contains(&c))
        && !text.ends_with('.')
}

fn is_reserved_on_windows(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit())
}
