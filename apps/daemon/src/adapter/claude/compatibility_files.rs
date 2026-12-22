//! The search for the Markdown files Claude Code's configuration and its plugins hold, one agent
//! ([`super::compatibility_agents`]) or command ([`super::compatibility_commands`]) each, bounded as
//! a whole.

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};

use super::places::Place;
use crate::adapter::skills::{children, Budget};
use crate::extensions::launch::file_inside;

/// One search, across places.
pub(super) struct FileWalk<'a> {
    budget: &'a mut Budget,
    /// The files read, each found once however many links lead to it.
    seen: HashSet<PathBuf>,
}

/// What one directory holds.
#[derive(Default)]
pub(super) struct Markdown {
    pub files: Vec<MarkdownFile>,
    /// The directories that were not entered, as they lead out of the project that keeps them; the
    /// searched one itself among them.
    pub outside: Vec<MarkdownFile>,
}

/// A Markdown file or a directory of them, with the subdirectories it lies in below its place.
pub(super) struct MarkdownFile {
    pub path: PathBuf,
    pub below: Vec<String>,
}

impl<'a> FileWalk<'a> {
    pub(super) fn new(budget: &'a mut Budget) -> Self {
        Self {
            budget,
            seen: HashSet::new(),
        }
    }

    /// Whether the search stopped at its limit.
    pub(super) fn spent(&self) -> bool {
        self.budget.spent()
    }

    /// The files the paths of a plugin's manifest name, below the plugin.
    pub(super) fn declared(&mut self, dir: &Path, paths: &[String]) -> Vec<MarkdownFile> {
        let mut files = Vec::new();
        for path in paths {
            let climbs = !Path::new(path)
                .components()
                .all(|part| matches!(part, Component::CurDir | Component::Normal(_)));
            let Some(relative) = file_inside(dir, path).filter(|_| !climbs) else {
                tracing::warn!(plugin = %dir.display(), %path, "a path of a plugin's manifest leads out of the plugin or to nothing; it is left out");
                continue;
            };
            let at = dir.join(relative);
            if at.is_dir() {
                files.extend(self.markdown_in(&at, None).files);
            } else {
                files.push(MarkdownFile {
                    path: at,
                    below: Vec::new(),
                });
            }
        }
        files
    }

    /// The Markdown files below `dir`, at any depth, each directory's own before those of its
    /// subdirectories, by name. With `place`, one the project may keep, no directory that leads out of
    /// the project is entered; a file that does is among the files all the same.
    pub(super) fn markdown_in(&mut self, dir: &Path, place: Option<&Place>) -> Markdown {
        let leads_out = |path: &Path| place.is_some_and(|place| place.leads_out(path));
        let mut found = Markdown::default();
        if leads_out(dir) {
            found.outside.push(MarkdownFile {
                path: dir.to_path_buf(),
                below: Vec::new(),
            });
            return found;
        }
        let mut entered = HashSet::new();
        let mut dirs = vec![(dir.to_path_buf(), Vec::<String>::new())];
        while let Some((dir, below)) = dirs.pop() {
            // A link back up is entered once.
            let real = crate::hostfs::canonical(&dir).unwrap_or_else(|_| dir.clone());
            if !entered.insert(real) {
                continue;
            }
            let mut inner = Vec::new();
            for (name, path) in children(&dir) {
                if !self.budget.visit() {
                    return found;
                }
                let is_markdown = path.extension().is_some_and(|extension| extension == "md");
                let outside = leads_out(&path);
                // What lies outside is not looked at, so a directory is told by its name.
                if outside && !is_markdown {
                    if path.extension().is_none() {
                        found.outside.push(MarkdownFile {
                            path,
                            below: below.clone(),
                        });
                    }
                } else if !outside && path.is_dir() {
                    let mut below = below.clone();
                    below.push(name);
                    inner.push((path, below));
                } else if is_markdown {
                    found.files.push(MarkdownFile {
                        path,
                        below: below.clone(),
                    });
                }
            }
            dirs.extend(inner.into_iter().rev());
        }
        found
    }

    /// What `path` is once its links are followed, where no earlier file was that.
    pub(super) fn first_seen(&mut self, path: &Path) -> Option<PathBuf> {
        let real = crate::hostfs::canonical(path).unwrap_or_else(|_| path.to_path_buf());
        self.seen.insert(real.clone()).then_some(real)
    }
}

/// The name of the file `path` without its extension.
pub(super) fn stem(path: &Path) -> String {
    path.file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default()
}
