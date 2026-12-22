//! The places Claude Code loads a session's skills, agents and commands from, in the order that
//! decides a clash between skills or commands (the first of a name wins):
//!
//! - the user-level configuration directory;
//! - `.claude/` of the working directory and of each directory above it up to the repository root,
//!   nearest first; outside a repository, of each directory above it up to, but not including, the
//!   home directory;
//! - the directory of each enabled plugin, in the order Claude Code loads them. A plugin is enabled
//!   by the first of the working directory's `settings.local.json`, the repository root's
//!   `settings.local.json`, the working directory's `settings.json` and the user's `settings.json`
//!   that names it, `true` enabling, and its directory is the `installPath` of its entry in
//!   `plugins/installed_plugins.json`.
//!
//! Each holds them in `skills/`, `agents/` and `commands/`. That the climb stops at a home directory
//! spelt through a link, found by what the directory is on disk, is Octoboard's reading of that
//! rule, not measured.
//!
//! Measured in isolated configuration directories, on Claude Code 2.1.335: project skills and
//! commands are gathered from the working directory up to the repository root and not above it, and
//! outside a repository up to the home directory (not including it); the project's `settings.json`
//! is read in the working directory only (not the repository root's), its `settings.local.json` in
//! the working directory and at the repository root; a project setting beats the user's either way
//! round; a plugin of `installed_plugins.json` is loaded from its `installPath` whatever the
//! `projectPath` of its entry says, so that field does not gate it here either (an entry for this
//! project is taken before a user-level one). On 2.1.354: plugins load in the order the settings
//! files name them, the user's file before the project's, one that both name at its place in the
//! user's; that a local file comes after both is taken from how the files are merged.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{Map, Value};

use crate::adapter::files::{
    canonical_project, is_agent_config_dir, read_text_of_owner, stays_inside, SMALL_FILE_LIMIT,
};
use crate::adapter::skills::{children, Budget};
use crate::adapter::{snapshot_home, ConfigLevel};
use crate::hostfs::identity::{DirectoryIdentities, Resolved};
use crate::protocol::AgentId;
use crate::providers::claude::CLAUDE_SETTINGS_FILE;

/// Where skills lie in a configuration directory and in a plugin.
pub(super) const SKILLS: &str = "skills";

/// The settings key turning plugins on and off.
const ENABLED_PLUGINS: &str = "enabledPlugins";

/// The settings key turning the skills of the user's configuration and the project's off, by name.
const SKILL_OVERRIDES: &str = "skillOverrides";

/// What bounds the walk of these places.
const WALK_ENTRIES: usize = 20_000;
#[cfg_attr(test, allow(dead_code))]
const WALK_TIME: Duration = Duration::from_secs(3);

#[cfg(test)]
thread_local! {
    /// The entries a test lets one walk visit, in place of [`WALK_ENTRIES`].
    pub(super) static WALK_ENTRIES_OVERRIDE: std::cell::Cell<Option<usize>> = const { std::cell::Cell::new(None) };
}

/// The budget of one walk of these places.
pub(super) fn walk_budget() -> Budget {
    #[cfg(test)]
    {
        // A test's walk never runs out of time on a slow machine; it runs out of entries.
        let entries = WALK_ENTRIES_OVERRIDE
            .with(std::cell::Cell::get)
            .unwrap_or(WALK_ENTRIES);
        Budget::new(entries, crate::test_support::PATIENCE)
    }
    #[cfg(not(test))]
    Budget::new(WALK_ENTRIES, WALK_TIME)
}

/// One directory holding `skills/`, `agents/` and `commands/`.
pub(super) struct Place {
    pub root: PathBuf,
    pub level: ConfigLevel,
    /// Where the project keeps the files, the directory whose links out of it are not followed: the
    /// repository root, or outside a repository the directory holding this `.claude`; `None` where
    /// they are the agent's own.
    pub owner: Option<PathBuf>,
}

impl Place {
    /// Whether `path`, one of this place, leads out of the project that keeps it.
    pub(super) fn leads_out(&self, path: &Path) -> bool {
        self.owner
            .as_deref()
            .is_some_and(|owner| !stays_inside(path, owner))
    }

    /// The directories its skills may be in: those of `skills/`, then those a plugin's manifest
    /// names.
    pub(super) fn skill_dirs(&self) -> Vec<PathBuf> {
        let mut dirs: Vec<PathBuf> = children(&self.root.join(SKILLS))
            .into_iter()
            .map(|(_, dir)| dir)
            .collect();
        if matches!(self.level, ConfigLevel::Plugin(_)) {
            let known: HashSet<PathBuf> = dirs.iter().cloned().collect();
            dirs.extend(
                crate::extensions::launch::plugin_skills(&self.root)
                    .into_iter()
                    .map(|skill| skill.dir)
                    .filter(|dir| !known.contains(dir)),
            );
        }
        dirs
    }
}

/// The places of one session, and what the settings read for them say of its skills.
pub(super) struct Places {
    /// In the order that decides a name clash.
    pub places: Vec<Place>,
    skill_overrides: Map<String, Value>,
}

impl Places {
    /// Those of a session of Claude Code's default account in `cwd`.
    pub(super) fn of_default_account(shell_env: &HashMap<String, String>, cwd: &Path) -> Self {
        let config_dir = crate::adapter::default_account_dir(AgentId::CLAUDE, shell_env);
        Self::read(&config_dir, shell_env, &canonical_project(cwd))
    }

    /// Those of a session in `project` (canonical) with the user-level directory `config_dir`.
    pub(super) fn read(
        config_dir: &Path,
        shell_env: &HashMap<String, String>,
        project: &Path,
    ) -> Self {
        let (dirs, root) = project_dirs(project, &snapshot_home(shell_env));
        // A home directory opened as the project holds Claude Code's own directory, the agent's.
        let owner_of = |dir: &Path| {
            (!is_agent_config_dir(&dir.join(".claude"), config_dir))
                .then(|| root.unwrap_or(dir).to_path_buf())
        };
        let mut places = vec![Place {
            root: config_dir.to_path_buf(),
            level: ConfigLevel::User,
            owner: None,
        }];
        for dir in &dirs {
            places.push(Place {
                root: dir.join(".claude"),
                level: ConfigLevel::Project,
                owner: owner_of(dir),
            });
        }

        // From the file that yields to every other to the one that yields to none.
        let mut files = vec![(config_dir.join(CLAUDE_SETTINGS_FILE), None)];
        let mut add = |dir: &Path, file: &str| {
            files.push((dir.join(".claude").join(file), owner_of(dir)));
        };
        let cwd = dirs.first().copied();
        if let Some(cwd) = cwd {
            add(cwd, CLAUDE_SETTINGS_FILE);
        }
        if let Some(root) = root.filter(|root| cwd != Some(*root)) {
            add(root, "settings.local.json");
        }
        if let Some(cwd) = cwd {
            add(cwd, "settings.local.json");
        }
        let settings: Vec<Value> = files
            .iter()
            .filter_map(|(file, owner)| read_json(file, owner.as_deref()))
            .collect();

        let mut here = DirectoryIdentities::default();
        dirs.iter().for_each(|dir| {
            here.insert(dir);
        });
        for (plugin, root) in
            enabled_plugins(config_dir, &merged(&settings, ENABLED_PLUGINS), &here)
        {
            places.push(Place {
                root,
                level: ConfigLevel::Plugin(plugin),
                owner: None,
            });
        }
        Self {
            places,
            skill_overrides: merged(&settings, SKILL_OVERRIDES),
        }
    }

    /// What the settings make of the skill `name` of the user's configuration or the project's
    /// (`off`, `user-invocable-only`, …), where they name it; a plugin's skills are not theirs to
    /// turn off.
    pub(super) fn skill_override(&self, name: &str) -> Option<&str> {
        self.skill_overrides.get(name)?.as_str()
    }
}

/// The object `key` of each of `settings`, a later one's entries replacing an earlier one's in their
/// place.
fn merged(settings: &[Value], key: &str) -> Map<String, Value> {
    let mut all = Map::new();
    for entries in settings
        .iter()
        .filter_map(|settings| settings.get(key)?.as_object())
    {
        for (name, value) in entries {
            all.insert(name.clone(), value.clone());
        }
    }
    all
}

/// The directories whose `.claude` the session loads from, nearest first, and the repository root
/// among them when there is one: the working directory up to the repository root (the nearest
/// directory holding `.git`), else up to, not including, `home`.
fn project_dirs<'a>(project: &'a Path, home: &Path) -> (Vec<&'a Path>, Option<&'a Path>) {
    let mut dirs = Vec::new();
    let homes = DirectoryIdentities::from_paths([&*home.to_string_lossy()]);
    for dir in project.ancestors() {
        if homes.contains_resolved(&Resolved::of(dir)) {
            break;
        }
        dirs.push(dir);
        if dir.join(".git").exists() {
            return (dirs, Some(dir));
        }
    }
    (dirs, None)
}

/// A JSON file read as the adapter reads settings, by its owner; `None` while it is absent or
/// unreadable.
fn read_json(path: &Path, owner: Option<&Path>) -> Option<Value> {
    serde_json::from_str(&read_text_of_owner(path, owner, SMALL_FILE_LIMIT).ok()?).ok()
}

/// The plugins `decided` turns on that are installed, as `(name, install directory)`, in its order.
fn enabled_plugins(
    config_dir: &Path,
    decided: &Map<String, Value>,
    here: &DirectoryIdentities,
) -> Vec<(String, PathBuf)> {
    let Some(installed) = read_json(&config_dir.join("plugins/installed_plugins.json"), None)
    else {
        return Vec::new();
    };
    decided
        .iter()
        .filter(|(_, enabled)| **enabled == Value::Bool(true))
        .filter_map(|(key, _)| {
            let entries = installed.get("plugins")?.get(key)?;
            let path = install_path(entries, here)?;
            let name = key.split('@').next().filter(|name| !name.is_empty())?;
            Some((name.to_string(), path))
        })
        .collect()
}

/// The `installPath` of the entry of a plugin to load: one made for this project (its `projectPath`
/// is one of the directories in `here`, told apart by what they are on disk), else a user-level one,
/// else the first. Claude Code gates none of them on the entry's `projectPath` (see the module's
/// text).
fn install_path(entries: &Value, here: &DirectoryIdentities) -> Option<PathBuf> {
    // A version 1 file holds the entry itself.
    let entries: Vec<&Value> = match entries {
        Value::Array(list) => list.iter().collect(),
        entry => vec![entry],
    };
    let for_here = |entry: &&Value| {
        entry
            .get("projectPath")
            .and_then(Value::as_str)
            .is_some_and(|path| here.contains_resolved(&Resolved::of(path)))
    };
    let at_user_level = |entry: &&Value| entry.get("projectPath").is_none();
    let path = |entry: &Value| entry.get("installPath")?.as_str().map(PathBuf::from);
    entries
        .iter()
        .copied()
        .find(for_here)
        .or_else(|| entries.iter().copied().find(at_user_level))
        .or_else(|| entries.first().copied())
        .and_then(path)
}
