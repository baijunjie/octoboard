//! Where a package or marketplace is read from, as a person or an agent writes it: a folder or
//! archive on the daemon's host, a git URL, or a GitHub repository. A git source is cloned by the
//! user's `git` into a clone the library keeps for a while ([`crate::extensions::Library::cloned`]),
//! so the requests that follow on one source share it.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::Result;

use crate::extensions::marketplace;
use crate::extensions::{fetch, Opened, Scratch};
use crate::host_tools::Pace;
use crate::protocol::{error_code, CodedError};
use crate::state::AppState;

/// The forms of a source a request accepts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Forms {
    /// A marketplace's: a folder, a git URL or `owner/repo`.
    Marketplace,
    /// A package's: those, and a folder inside a GitHub repository, as `owner/repo/<path>` or as
    /// the URL of its `tree/<ref>/<path>` page.
    Package,
}

/// A git repository to clone, and what of it is wanted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct GitSource {
    pub url: String,
    /// The branch or tag to clone, where the source names one.
    pub reference: Option<String>,
    /// The folder inside the repository, where the source names one.
    pub subdir: Option<PathBuf>,
}

impl GitSource {
    fn whole(url: &str) -> Self {
        Self {
            url: url.to_string(),
            reference: None,
            subdir: None,
        }
    }

    /// The name a package with none of its own takes: its folder's in the repository, else the
    /// repository's.
    pub(super) fn fallback_name(&self) -> Option<String> {
        let name = match &self.subdir {
            Some(subdir) => subdir.file_name()?.to_string_lossy().into_owned(),
            None => {
                let last = self.url.trim_end_matches('/').rsplit(['/', ':']).next()?;
                last.trim_end_matches(".git").to_string()
            }
        };
        (!name.is_empty()).then_some(name)
    }
}

/// Where a source is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Located {
    /// A folder or archive on the daemon's host.
    Path(PathBuf),
    Git(GitSource),
}

/// Reads `given` as a source of the `forms`: an absolute path (or one starting with `~`), a git
/// URL (`marketplace::is_git_url`), or a GitHub repository. A marketplace source that is none is
/// refused with `extension_marketplace_not_recognised`, a package's with `path_not_absolute`.
pub(super) fn parse(given: &str, forms: Forms) -> Result<Located> {
    let given = given.trim();
    if forms == Forms::Package {
        if let Some(git) = github_tree(given) {
            return Ok(Located::Git(git));
        }
    }
    if marketplace::is_git_url(given) {
        return Ok(Located::Git(GitSource::whole(given)));
    }
    if given.starts_with('~') || Path::new(given).is_absolute() {
        return Ok(Located::Path(super::super::validate::absolute_path(given)?));
    }
    if !given.starts_with('.') {
        let git = match forms {
            Forms::Marketplace => marketplace::github_url(given).map(|url| GitSource::whole(&url)),
            Forms::Package => github_folder(given),
        };
        if let Some(git) = git {
            return Ok(Located::Git(git));
        }
    }
    match forms {
        Forms::Marketplace => Err(marketplace::not_recognised(given)),
        // Nothing here is absolute, so the path is refused as relative.
        Forms::Package => Err(super::super::validate::absolute_path(given)
            .err()
            .unwrap_or_else(|| marketplace::not_recognised(given))),
    }
}

/// `owner/repo` or `owner/repo/<path>`, a GitHub repository and a folder in it.
fn github_folder(given: &str) -> Option<GitSource> {
    let mut parts = given.trim_end_matches('/').splitn(3, '/');
    let (owner, repo) = (parts.next()?, parts.next()?);
    let url = marketplace::github_url(&format!("{owner}/{repo}"))?;
    let subdir = match parts.next() {
        Some(rest) => Some(folder_inside(rest)?),
        None => None,
    };
    Some(GitSource {
        url,
        reference: None,
        subdir,
    })
}

/// `https://github.com/owner/repo/tree/<ref>/<path>`: the first segment after `tree/` is the
/// reference, the rest the folder, which may be left out. Any other page of a repository is no
/// such form, and reads as the URL it is.
fn github_tree(given: &str) -> Option<GitSource> {
    let rest = given.strip_prefix("https://github.com/")?;
    let rest = rest.split(['?', '#']).next()?.trim_end_matches('/');
    let mut parts = rest.splitn(5, '/');
    let (owner, repo) = (parts.next()?, parts.next()?);
    if parts.next()? != "tree" {
        return None;
    }
    let reference = parts
        .next()
        .filter(|reference| !reference.is_empty() && !reference.starts_with('-'))?;
    let url = marketplace::github_url(&format!("{owner}/{repo}"))?;
    let subdir = match parts.next() {
        Some(rest) => Some(folder_inside(rest)?),
        None => None,
    };
    Some(GitSource {
        url,
        reference: Some(reference.to_string()),
        subdir,
    })
}

/// `path` as a folder below a repository's top: relative, with no `..`, and not the top itself.
fn folder_inside(path: &str) -> Option<PathBuf> {
    marketplace::relative_inside(path).filter(|relative| !relative.as_os_str().is_empty())
}

/// Whether `add_extension_marketplace` takes `located` as it is given: a folder, or a git
/// repository at its top, with no folder inside it and no reference (an archive's unpacked copy,
/// a repository's subfolder and a branch's page are no marketplace to add).
pub(super) fn takes_marketplace(located: &Located) -> bool {
    match located {
        Located::Path(path) => std::fs::metadata(path).is_ok_and(|metadata| metadata.is_dir()),
        Located::Git(git) => git.subdir.is_none() && git.reference.is_none(),
    }
}

/// A source opened to read what it holds, with what keeps it there.
pub(super) struct Prepared {
    /// The folder to read: the source's, or the folder of a clone or an unpacked archive it names.
    pub root: PathBuf,
    /// The name a package with none of its own takes.
    pub fallback_name: Option<String>,
    _opened: Option<Opened>,
    _clone: Option<Arc<Scratch>>,
}

/// Opens `located` for reading. A git source is cloned (shallow, with the user's `git` at `pace`),
/// or its kept clone used; where it names a folder of the repository, that is the root.
pub(super) fn prepare(state: &AppState, located: &Located, pace: Pace) -> Result<Prepared> {
    match located {
        Located::Path(path) => {
            let opened = state.extensions.open(path)?;
            Ok(Prepared {
                root: opened.root().to_path_buf(),
                fallback_name: opened.fallback_name().map(str::to_string),
                _opened: Some(opened),
                _clone: None,
            })
        }
        Located::Git(git) => {
            let runner = super::marketplaces::git(state, pace)?;
            let clone = state
                .extensions
                .cloned(&git.url, git.reference.as_deref(), |into| {
                    fetch::clone(&runner, &git.url, git.reference.as_deref(), None, into)
                        .map(|_| ())
                })?;
            let root = match &git.subdir {
                Some(subdir) => folder_of_clone(clone.path(), subdir, &git.url)?,
                None => clone.path().to_path_buf(),
            };
            Ok(Prepared {
                root,
                fallback_name: git.fallback_name(),
                _opened: None,
                _clone: Some(clone),
            })
        }
    }
}

/// The folder `subdir` of the clone at `top`, refused with `path_not_found` where it is none, or
/// leads out of the clone through a link.
fn folder_of_clone(top: &Path, subdir: &Path, url: &str) -> Result<PathBuf> {
    let missing = || {
        let shown = subdir.to_string_lossy();
        CodedError::raised(
            error_code::PATH_NOT_FOUND,
            format!("`{shown}` is no folder of `{url}`"),
            &[("path", &shown)],
        )
    };
    let top = crate::hostfs::canonical(top)?;
    let folder = match crate::hostfs::canonical(top.join(subdir)) {
        Ok(folder) => folder,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Err(missing()),
        Err(err) => {
            return Err(anyhow::Error::new(err)
                .context(format!("resolving `{}` in `{url}`", subdir.display())))
        }
    };
    if !folder.starts_with(&top) || !folder.is_dir() {
        return Err(missing());
    }
    Ok(folder)
}

#[cfg(test)]
mod tests;
