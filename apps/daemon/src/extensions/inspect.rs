//! Looking at what a folder holds before it is imported: whether it is a package itself, or
//! else which skills lie below it, and whether it holds a plugin marketplace's catalogue. Nothing
//! is copied, so a repository too large to import whole can still be looked through; a link is
//! never followed.

use std::path::Path;
use std::time::{Duration, Instant};

use anyhow::Result;

use super::manifest;
use super::stage::{not_recognised, single_folder};
use crate::protocol::ExtensionKind;
use crate::wire_path::RelPath;

/// The deepest a skill's folder lies below the top, in folders.
pub const MAX_SKILL_DEPTH: usize = 6;

/// The most skills listed; the first by path are kept.
pub const MAX_SKILLS: usize = 500;

/// The most entries one search looks at, and the longest it takes: a source is a person's folder or
/// a repository, which may hold far more than a search is worth.
const MAX_VISITS: usize = 20_000;
const MAX_SEARCH_TIME: Duration = Duration::from_secs(10);

/// Folders never searched for skills, beside the hidden ones.
const SKIPPED: &[&str] = &["node_modules"];

/// A package a folder is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Package {
    pub kind: ExtensionKind,
    pub name: String,
    pub description: Option<String>,
}

/// A skill below a folder's top.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Skill {
    /// Its folder below the top.
    pub path: RelPath,
    pub name: String,
    pub description: Option<String>,
}

/// What a folder holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Inspection {
    /// Set where the folder is a package itself, as [`super::Library::stage`] would take it, in
    /// which case `skills` is empty.
    pub package: Option<Package>,
    pub skills: Vec<Skill>,
    /// Whether the list is not complete: the search stopped on its budget ([`MAX_VISITS`],
    /// [`MAX_SEARCH_TIME`]) or skills past [`MAX_SKILLS`] were dropped. The list is what was kept,
    /// which may be none.
    pub truncated: bool,
    /// Whether the top holds the catalogue of a plugin marketplace of any registered format and the
    /// caller says the source may be added as one.
    pub marketplace: bool,
}

/// What bounds one search: the entries it looks at and the time it takes. Once spent it stays
/// spent, and the search answers what it found.
struct Budget {
    ends: Instant,
    left: usize,
    /// Whether a search was refused an entry: it stopped before it had looked at everything.
    stopped: bool,
}

/// The skills a search kept, sorted by path.
#[derive(Default)]
struct Found {
    skills: Vec<Skill>,
    /// Whether a skill found was dropped for the list's cap, [`MAX_SKILLS`].
    cut: bool,
}

impl Budget {
    fn new(entries: usize, within: Duration) -> Self {
        Self {
            ends: Instant::now() + within,
            left: entries,
            stopped: false,
        }
    }

    /// Takes one entry; false once the search may look at no more.
    fn visit(&mut self) -> bool {
        if self.left == 0 || Instant::now() >= self.ends {
            self.left = 0;
            self.stopped = true;
            return false;
        }
        self.left -= 1;
        true
    }
}

/// Looks at the folder `root`; a package with no name of its own takes `fallback_name`. The
/// result says `marketplace` only where `may_be_marketplace` does (the source as given is one a
/// marketplace can be added from) and the top holds a catalogue. Refused with
/// `extension_not_recognised` (naming `shown`) where it is no package, holds no skill and is no
/// marketplace.
pub fn inspect(
    root: &Path,
    fallback_name: Option<&str>,
    shown: &Path,
    may_be_marketplace: bool,
) -> Result<Inspection> {
    inspect_within(
        root,
        fallback_name,
        shown,
        may_be_marketplace,
        Budget::new(MAX_VISITS, MAX_SEARCH_TIME),
    )
}

fn inspect_within(
    root: &Path,
    fallback_name: Option<&str>,
    shown: &Path,
    may_be_marketplace: bool,
    mut budget: Budget,
) -> Result<Inspection> {
    let marketplace = may_be_marketplace && super::marketplace::detect(root).is_some();
    let mut package_root = root.to_path_buf();
    let mut name = fallback_name.map(str::to_string);
    let mut found = manifest::find(root)?;
    if found.is_none() {
        if let Some(only) = single_folder(root)? {
            name = only
                .file_name()
                .map(|name| name.to_string_lossy().into_owned());
            found = manifest::find(&only)?;
            package_root = only;
        }
    }
    if let Some(found) = found {
        let read = manifest::read(&package_root, found, name.as_deref())?;
        return Ok(Inspection {
            package: Some(Package {
                kind: read.kind,
                name: read.name,
                description: read.description,
            }),
            skills: Vec::new(),
            truncated: false,
            marketplace,
        });
    }
    let mut found = Found::default();
    collect(root, root, 1, &mut budget, &mut found)?;
    let skills = found.skills;
    // A marketplace's catalogue is a result of its own: the caller tells the user to add it as one.
    // A search that ran out of budget has not shown there is nothing: it answers what it found.
    if skills.is_empty() && !marketplace && !budget.stopped {
        return Err(not_recognised(shown));
    }
    Ok(Inspection {
        package: None,
        skills,
        truncated: budget.stopped || found.cut,
        marketplace,
    })
}

/// Adds the skills in the folders of `dir` (`depth` folders below `root`) to `found`, which keeps
/// the first [`MAX_SKILLS`] by path (byte order of the whole path, which a depth-first walk in
/// each folder's own order does not give) and is sorted: a folder holding a `SKILL.md` and no
/// plugin manifest is one, and is not searched further. Stops where `budget` is spent.
fn collect(
    root: &Path,
    dir: &Path,
    depth: usize,
    budget: &mut Budget,
    found: &mut Found,
) -> Result<()> {
    let read =
        std::fs::read_dir(dir).and_then(|entries| entries.collect::<std::io::Result<Vec<_>>>());
    let mut entries = match read {
        Ok(entries) => entries,
        // A folder deeper down that cannot be read holds no skill listed; the top must be read.
        Err(_) if depth > 1 => return Ok(()),
        Err(err) => return Err(err.into()),
    };
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        if !budget.visit() {
            return Ok(());
        }
        // `file_type` is the entry's own: a link is neither a folder nor a file.
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || SKIPPED.contains(&name.as_str()) {
            continue;
        }
        let path = entry.path();
        if let Some(manifest_found) = manifest::find(&path)? {
            if manifest_found.kind() == ExtensionKind::Skill {
                let Some(rel) = RelPath::below(root, &path).filter(|rel| !rel.is_root()) else {
                    continue;
                };
                let at = found
                    .skills
                    .partition_point(|skill| skill.path.as_bytes() < rel.as_bytes());
                // Past the last of the first `MAX_SKILLS` by path: not kept.
                if at >= MAX_SKILLS {
                    found.cut = true;
                    continue;
                }
                // A skill whose manifest cannot be read is left out: importing it is refused.
                if let Ok(read) = manifest::read(&path, manifest_found, Some(&name)) {
                    found.skills.insert(
                        at,
                        Skill {
                            path: rel,
                            name: read.name,
                            description: read.description,
                        },
                    );
                    if found.skills.len() > MAX_SKILLS {
                        found.skills.truncate(MAX_SKILLS);
                        found.cut = true;
                    }
                }
                continue;
            }
        }
        if depth < MAX_SKILL_DEPTH {
            collect(root, &path, depth + 1, budget, found)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
