//! Where Grok Build finds agents and roles for a session, and which file it has a name from (1.0.92,
//! measured: `docs/agent-cli-reference.md`, "Agents").
//!
//! For each directory of the project, the nearest first, `.grok/agents` and then `.claude/agents`;
//! then the Grok home's `agents`, the `.grok/agents` of the user's home and its `.claude/agents`. The
//! first to have a file of a name has the name. A role lies in `roles/<name>.toml` of the Grok home and,
//! in a folder Grok trusts, of the working directory's `.grok`.
//!
//! What the project keeps is looked at only where no link leads out of the project: Grok asks whether
//! to trust the folder before it follows one, and this is read before it has asked. A directory that
//! does lead out counts as holding any name.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use toml_edit::DocumentMut;

use crate::adapter::files::{
    canonical_project, project_dirs, project_root, read_text_of_owner, stays_inside,
    SMALL_FILE_LIMIT,
};
use crate::adapter::{snapshot_home, AgentDefinition, ConfigLevel, Hindrance, LaunchSpec};
use crate::protocol::AgentId;

/// The directory of agents in a configuration directory and in a plugin.
pub(super) const AGENTS_DIR: &str = "agents";

/// The directory of roles in a Grok home and in a project's `.grok`.
const ROLES_DIR: &str = "roles";

/// The names each directory of agents has a file of, in the order Grok goes by; `None` for one that
/// was not looked at.
#[derive(Debug, Default)]
pub(super) struct Names(pub Vec<Option<Vec<String>>>);

impl Names {
    /// The directory `name` is surely taken from.
    pub(super) fn first(&self, name: &str) -> Option<usize> {
        for (at, names) in self.0.iter().enumerate() {
            if names.as_ref()?.iter().any(|known| known == name) {
                return Some(at);
            }
        }
        None
    }

    /// Whether surely no file has `name` but the one of the stem `stem` in the directory `at`.
    pub(super) fn has_no_other(&self, name: &str, at: usize, stem: &str) -> bool {
        self.0.iter().enumerate().all(|(place, names)| {
            names.as_ref().is_some_and(|names| {
                (place == at && stem == name) || !names.iter().any(|known| known == name)
            })
        })
    }
}

/// The directories Grok looks for agents in, apart from plugins.
pub(super) struct Places {
    dirs: Vec<AgentsDir>,
}

struct AgentsDir {
    path: PathBuf,
    /// What it is once links are followed; `None` where it was not looked at.
    real: Option<PathBuf>,
}

impl Places {
    /// Those of the session of `spec`, whose Grok home was made from `source_home`; `claude_home` is
    /// the user's `.claude`.
    pub(super) fn of(spec: &LaunchSpec<'_>, source_home: &Path, claude_home: &Path) -> Self {
        let project = canonical_project(spec.cwd);
        let root = project_root(&project);
        let home = snapshot_home(spec.shell_env);
        let own = [
            source_home.join(AGENTS_DIR),
            home.join(grok_dir_name()).join(AGENTS_DIR),
            claude_home.join(AGENTS_DIR),
        ];
        let projects = project_dirs(&project).into_iter().flat_map(|dir| {
            [grok_dir_name(), claude_dir_name()].map(|name| dir.join(name).join(AGENTS_DIR))
        });
        let mut dirs: Vec<AgentsDir> = projects
            .map(|path| AgentsDir {
                // A home directory opened as the project holds the agents' own directories.
                real: (own.contains(&path) || stays_inside(&path, root)).then(|| real(&path)),
                path,
            })
            .collect();
        dirs.extend(own.into_iter().map(|path| AgentsDir {
            real: Some(real(&path)),
            path,
        }));
        Self { dirs }
    }

    /// A directory reached by two of the paths has its names at the first.
    pub(super) fn names(&self) -> Names {
        let mut seen = HashSet::new();
        let names = |dir: &AgentsDir| {
            if !seen.insert(dir.real.clone()?) {
                return Some(Vec::new());
            }
            let entries = std::fs::read_dir(dir.real.as_ref()?);
            let files = entries.into_iter().flatten().filter_map(Result::ok);
            Some(
                files
                    .filter_map(|entry| stem_of(&entry.path(), "md"))
                    .collect(),
            )
        };
        Names(self.dirs.iter().map(names).collect())
    }

    /// The directory Grok finds the file of `agent` in, one of the user's configuration or of the
    /// project's; `None` where it does not look there, which it does in none below those it knows.
    pub(super) fn find(&self, agent: &AgentDefinition) -> Option<usize> {
        let dir = agent.file.parent()?;
        if agent.not_read == Some(Hindrance::OutsideProject) {
            // Told by the text alone: what it leads to is not to be asked. It may be a directory of
            // agents itself, but not one below such a directory, where Grok does not look.
            let is_file = stem_of(&agent.file, "md").is_some();
            let is_it =
                |known: &AgentsDir| (is_file && known.path == dir) || known.path == agent.file;
            return self.dirs.iter().position(is_it);
        }
        if matches!(
            agent.origin,
            ConfigLevel::Plugin(_) | ConfigLevel::LibraryPlugin { .. }
        ) {
            return None;
        }
        let dir = real(dir);
        self.dirs
            .iter()
            .position(|known| known.real.as_ref() == Some(&dir))
    }
}

/// The roles the user and the project keep in files, each with the model it names.
#[derive(Debug, Default)]
pub(super) struct Roles {
    files: HashMap<String, Option<String>>,
    /// The project's were not looked at.
    pub unknown: bool,
}

impl Roles {
    pub(super) fn of(spec: &LaunchSpec<'_>, source_home: &Path) -> Self {
        let project = canonical_project(spec.cwd);
        let root = project_root(&project);
        let mut roles = Self::default();
        let users = source_home.join(ROLES_DIR);
        roles.read(&users, None);
        let grok = project.join(grok_dir_name());
        if grok == source_home {
            return roles;
        }
        let projects = grok.join(ROLES_DIR);
        if stays_inside(&projects, root) {
            roles.read(&projects, Some(root));
        } else {
            roles.unknown = true;
        }
        roles
    }

    /// Adds the roles of the directory `dir`, kept by the project at `owner` or the user's own. One that
    /// cannot be read is there all the same.
    fn read(&mut self, dir: &Path, owner: Option<&Path>) {
        let entries = std::fs::read_dir(dir).into_iter().flatten();
        for entry in entries.filter_map(Result::ok) {
            let path = entry.path();
            let Some(name) = stem_of(&path, "toml") else {
                continue;
            };
            let model = read_text_of_owner(&path, owner, SMALL_FILE_LIMIT)
                .ok()
                .and_then(|text| text.parse::<DocumentMut>().ok())
                .and_then(|role| Some(role.get("model")?.as_str()?.to_string()));
            self.files.insert(name, model);
        }
    }

    /// The model the role `name` names, where there is such a role: `Some(None)` for one that names none.
    pub(super) fn get(&self, name: &str) -> Option<Option<&str>> {
        self.files.get(name).map(Option::as_deref)
    }
}

/// The name of Claude Code's configuration directory, a project's and the user's.
pub(super) fn claude_dir_name() -> &'static str {
    AgentId::CLAUDE.descriptor().layout.default_dir
}

/// The name of Grok Build's own.
pub(super) fn grok_dir_name() -> &'static str {
    AgentId::GROK.descriptor().layout.default_dir
}

/// The file name of `path` without its extension, where that is `extension`.
fn stem_of(path: &Path, extension: &str) -> Option<String> {
    let has_it = path.extension().is_some_and(|known| known == extension);
    has_it.then(|| path.file_stem()?.to_str().map(str::to_string))?
}

fn real(path: &Path) -> PathBuf {
    crate::hostfs::canonical(path).unwrap_or_else(|_| path.to_path_buf())
}

/// Whether two directories, neither of them one a project may lead elsewhere, are the same.
pub(super) fn is_same_dir(a: &Path, b: &Path) -> bool {
    real(a) == real(b)
}

#[cfg(test)]
mod tests;
