//! Where Codex's agent roles come from, read once for both uses of them: the names an agent given to
//! Codex must not take ([`super::agents`]) and the roles described for another agent
//! ([`super::compatibility_agents`]).
//!
//! A layer is one directory holding a `config.toml`, whose `[agents.<name>]` tables are roles, and
//! `agents/`, whose TOML files at any depth are: the Codex home, and each `.codex` from the repository
//! root down to the working directory. No link and no path of a project's layer is followed out of the
//! repository, but for the names of one Codex trusts, whose roles it loads from there: anyone can
//! write an untrusted one, and a path of its choosing may name another machine.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

use super::config::{project_configs, read_config, ConfigFile};
use crate::adapter::files::{
    is_agent_config_dir, project_dirs, project_root, read_text_of_owner, stays_inside,
    SMALL_FILE_LIMIT,
};
use crate::adapter::skills::Budget;
use crate::providers::codex::CODEX_CONFIG_FILE;

/// Where role files lie in a layer, and the table of its `config.toml` that holds roles.
pub(super) const AGENTS: &str = "agents";

/// What the `agents` table holds beside the roles, in 0.175.0 (`AgentsToml` in
/// `codex-rs/config/src/config_toml.rs`). A role cannot have one of these names for its key: Codex
/// reads it as the setting, and does not start.
pub(super) const SETTINGS: [&str; 8] = [
    "default_subagent_model",
    "default_subagent_reasoning_effort",
    "enabled",
    "interrupt_message",
    "job_max_runtime_seconds",
    "max_concurrent_threads_per_session",
    "max_depth",
    "max_threads",
];

/// How many entries a search for role files looks at, and for how long.
const WALK_LIMIT: usize = 5_000;
const WALK_TIME: Duration = Duration::from_secs(2);

/// The budget of one search across layers.
pub(super) fn walk_budget() -> Budget {
    Budget::new(WALK_LIMIT, WALK_TIME)
}

/// What layers are read for.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Reading {
    /// The roles themselves: only what Codex loads, so nothing of a directory it does not trust.
    Roles,
    /// The names that are taken: a project's count whether or not Codex trusts it yet, since it may
    /// come to as the session starts.
    Names,
}

/// One place Codex layers its configuration from.
pub(super) struct Layer {
    /// The directory holding `config.toml` and `agents`.
    dir: PathBuf,
    pub config: ConfigFile,
    /// A link leads out of the project to its `config.toml`, which Codex loads and which was not read.
    pub config_outside: bool,
    /// Codex loads it: the home, or a directory of the project it trusts.
    pub trusted: bool,
    /// It is the project's, not the user's own.
    pub of_project: bool,
    /// The directory nothing of it is followed out of; `None` where it is followed anywhere.
    boundary: Option<PathBuf>,
}

/// The role files found below a layer's `agents`.
#[derive(Default)]
pub(super) struct RoleFiles {
    pub files: Vec<PathBuf>,
    /// The directories of a trusted project that were not entered, as a link leads out of the
    /// project to them.
    pub outside: Vec<PathBuf>,
}

/// Why a role file gives no settings.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Unread {
    /// It lies outside the project, by its path or through a link.
    Outside,
    /// It is not there; Codex passes it over.
    Missing,
    /// It is too large, is no text or cannot be read.
    Unreadable,
    /// It is no TOML; Codex passes it over.
    NoToml,
}

/// The layers of a session in `project` (canonical), the farthest first: the Codex home `home` with
/// its configuration `config`, then the project's, of which Codex trusts the directories `trusted`.
pub(super) fn layers(
    home: &Path,
    config: &ConfigFile,
    project: &Path,
    trusted: &[PathBuf],
    reading: Reading,
) -> Vec<Layer> {
    let mut layers = vec![Layer {
        dir: home.to_path_buf(),
        config: config.clone(),
        config_outside: false,
        trusted: true,
        of_project: false,
        boundary: None,
    }];
    let root = project_root(project);
    for dir in project_dirs(project).into_iter().rev() {
        let codex_dir = dir.join(".codex");
        let is_trusted = trusted.iter().any(|trusted| trusted == dir);
        // Trust first: nothing of an untrusted directory is read for its roles.
        if (reading == Reading::Roles && !is_trusted) || is_agent_config_dir(&codex_dir, home) {
            continue;
        }
        // Codex follows a link of a directory it trusts.
        let file = codex_dir.join(CODEX_CONFIG_FILE);
        let leads_out = is_trusted && !stays_inside(&file, root);
        let config = match reading {
            Reading::Names if leads_out => read_config(&codex_dir),
            Reading::Roles if leads_out => ConfigFile::Absent,
            _ => match project_configs(project, home, |read| read == dir) {
                None => ConfigFile::Unreadable,
                Some(mut read) => read.pop().map_or(ConfigFile::Absent, ConfigFile::Parsed),
            },
        };
        layers.push(Layer {
            config,
            // Told from the link itself, not from what it leads to.
            config_outside: reading == Reading::Roles
                && leads_out
                && file.symlink_metadata().is_ok(),
            dir: codex_dir,
            trusted: is_trusted,
            of_project: true,
            boundary: (reading == Reading::Roles || !is_trusted).then(|| root.to_path_buf()),
        });
    }
    layers
}

impl Layer {
    pub(super) fn config_file(&self) -> PathBuf {
        self.dir.join(CODEX_CONFIG_FILE)
    }

    /// The text its `config.toml` sets the top-level `key` to.
    pub(super) fn setting(&self, key: &str) -> Option<String> {
        match &self.config {
            ConfigFile::Parsed(config) => config.get(key)?.as_str().map(str::to_string),
            ConfigFile::Absent | ConfigFile::Unreadable => None,
        }
    }

    /// The role tables of its `config.toml`, by key, in the order of the keys, whichever the file has
    /// them in. What is no table is a setting, one this build may not know. `None` where `agents`
    /// itself is no table, with which Codex does not start.
    pub(super) fn tables(&self) -> Option<BTreeMap<&str, &toml::Table>> {
        let agents = match &self.config {
            ConfigFile::Parsed(config) => config.get(AGENTS),
            ConfigFile::Absent | ConfigFile::Unreadable => None,
        };
        let Some(agents) = agents else {
            return Some(BTreeMap::new());
        };
        let tables = agents.as_table()?.iter();
        Some(
            tables
                .filter(|(key, _)| !SETTINGS.contains(&key.as_str()))
                .filter_map(|(key, value)| Some((key.as_str(), value.as_table()?)))
                .collect(),
        )
    }

    /// The path a role table's `config_file` names, as Codex takes it: `~/` for `user_home`, else
    /// relative to the layer, with `.` and `..` taken by the letter.
    pub(super) fn named_file(&self, config_file: &str, user_home: &Path) -> PathBuf {
        let path = match config_file.strip_prefix("~/") {
            Some(rest) => user_home.join(rest),
            None => self.dir.join(config_file),
        };
        crate::hostfs::lexically_normalise(&path)
    }

    /// Its role files, at any depth, links followed as Codex follows them, sorted by path.
    pub(super) fn files(&self, budget: &mut Budget) -> RoleFiles {
        let mut found = RoleFiles::default();
        let mut entered = HashSet::new();
        let mut dirs: Vec<PathBuf> = vec![self.dir.join(AGENTS)];
        'walk: while let Some(dir) = dirs.pop() {
            if !self.holds(&dir) {
                found.outside.push(dir);
                continue;
            }
            let real = crate::hostfs::canonical(&dir).unwrap_or_else(|_| dir.clone());
            if !entered.insert(real) {
                continue;
            }
            // Hidden ones too, which Codex reads.
            for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
                let path = entry.path();
                if !budget.visit() {
                    break 'walk;
                }
                let is_toml = path
                    .extension()
                    .is_some_and(|extension| extension == "toml");
                // Where a link out of an untrusted project leads is not looked at.
                if !self.holds(&path) {
                    if is_toml {
                        found.files.push(path);
                    } else if self.trusted && path.is_dir() {
                        found.outside.push(path);
                    }
                } else if path.is_dir() {
                    dirs.push(path);
                } else if is_toml {
                    found.files.push(path);
                }
            }
        }
        found.files.sort();
        found.outside.sort();
        found
    }

    /// The settings the role file at `path` holds.
    pub(super) fn read(&self, path: &Path) -> Result<toml::Table, Unread> {
        if !self.holds(path) {
            return Err(Unread::Outside);
        }
        let text = match read_text_of_owner(path, self.boundary.as_deref(), SMALL_FILE_LIMIT) {
            Ok(text) => text,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                tracing::debug!(path = %path.display(), "a Codex role file that is not there is passed over");
                return Err(Unread::Missing);
            }
            Err(err) => {
                tracing::warn!(path = %path.display(), %err, "could not read a Codex role file");
                return Err(Unread::Unreadable);
            }
        };
        text.parse::<toml::Table>().map_err(|err| {
            tracing::warn!(path = %path.display(), %err, "a Codex role file that is no TOML is passed over");
            Unread::NoToml
        })
    }

    fn holds(&self, path: &Path) -> bool {
        self.boundary
            .as_deref()
            .is_none_or(|boundary| stays_inside(path, boundary))
    }

    /// The names its roles may go by, whether or not Codex would take each: the tables' keys, which an
    /// override of the same key would merge into, and what the files state. A file that cannot be
    /// read counts by its own name, as most are called by their role's.
    pub(super) fn names(&self, user_home: &Path, budget: &mut Budget) -> Vec<String> {
        let mut names = Vec::new();
        for (key, table) in self.tables().unwrap_or_default() {
            names.push(key.trim().to_string());
            let file = table.get("config_file").and_then(toml::Value::as_str);
            if let Some(Ok(settings)) =
                file.map(|file| self.read(&self.named_file(file, user_home)))
            {
                names.extend(text(&settings, "name"));
            }
        }
        for path in self.files(budget).files {
            match self.read(&path) {
                Ok(settings) => names.extend(text(&settings, "name")),
                Err(Unread::NoToml) => {}
                Err(Unread::Outside | Unread::Missing | Unread::Unreadable) => {
                    names.extend(own_name(&path))
                }
            }
        }
        names
    }
}

/// The text of `key`, trimmed; `None` where it is absent or blank.
pub(super) fn text(settings: &toml::Table, key: &str) -> Option<String> {
    let text = settings.get(key)?.as_str()?.trim();
    (!text.is_empty()).then(|| text.to_string())
}

/// The name of the file or directory `path`, a file's without its extension.
pub(super) fn own_name(path: &Path) -> Option<String> {
    path.file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests;
