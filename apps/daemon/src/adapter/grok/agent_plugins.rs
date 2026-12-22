//! Which of the plugins turned on in Claude Code Grok Build surely loads by itself (1.0.92, measured:
//! `docs/agent-cli-reference.md`, "Agents").
//!
//! Grok loads an installed plugin of Claude Code's under the name of its key in Claude Code's settings,
//! whatever its manifest says, though it wants a name there. It goes by `enabledPlugins` of
//! `~/.claude/settings.json` alone, where `false` under any key of the name wins, and no longer once it
//! has imported Claude Code's settings or was told not to, which `[claude_compat] imported` records in
//! its configuration; then, as before, by the names in `[plugins] enabled`. A plugin of the name in the
//! Grok home takes the place of Claude Code's, while one in `[plugins] paths` yields to it. What turns
//! it off, and what the project has to do with it, is in [`plugin_rules`](super::plugin_rules).
//!
//! [`loads`](ClaudePlugins::loads) errs on the side of no: the agents of a plugin it turns down are
//! given under a longer name, while those of one wrongly accepted would be missing or unmapped.

use std::path::{Path, PathBuf};

use serde_json::Value;
use toml_edit::{DocumentMut, Item};

use super::agents::item_at;
use super::extensions::PLUGINS_DIR;
use super::plugin_paths;
use super::plugin_rules::PluginRules;
use crate::adapter::files::{read_regular_text, LARGE_FILE_LIMIT};
use crate::extensions::launch::plugin_manifest;
use crate::providers::claude::CLAUDE_SETTINGS_FILE;

/// What decides it for one session.
#[derive(Default)]
pub(super) struct ClaudePlugins {
    /// `enabledPlugins` of the user's settings, by key; empty where Grok does not go by it.
    decided: Vec<(String, bool)>,
    /// What `[plugins]` turns on.
    enabled: Vec<String>,
    /// Where each installed plugin lies, by key.
    installed: Vec<(String, PathBuf)>,
    /// The names of the plugins that take the place of Claude Code's.
    taken: Vec<String>,
}

impl ClaudePlugins {
    /// `claude_home` is the user's `.claude`, `farm` the session's Grok home and `document` its
    /// configuration, whose word that a plugin is off [`PluginRules`] has.
    pub(super) fn of(
        rules: &PluginRules,
        claude_home: &Path,
        farm: &Path,
        document: &DocumentMut,
    ) -> Self {
        if rules.may_decide() {
            return Self::default();
        }
        let is_imported = item_at(document, &["claude_compat", "imported"])
            .and_then(Item::as_bool)
            .unwrap_or_default();
        let settings = read_json(&claude_home.join(CLAUDE_SETTINGS_FILE)).filter(|_| !is_imported);
        let decided = settings
            .as_ref()
            .and_then(|settings| settings.get("enabledPlugins")?.as_object());
        let plugins = claude_home.join(PLUGINS_DIR);
        let installed = read_json(&plugins.join("installed_plugins.json"));
        let entries = installed
            .as_ref()
            .and_then(|installed| installed.get("plugins")?.as_object());
        let mut taken = names_in(&farm.join(PLUGINS_DIR));
        taken.extend(names_in(&plugins));
        taken.extend(installed_by_grok(farm));
        Self {
            decided: decided
                .into_iter()
                .flatten()
                .map(|(key, on)| (key.clone(), *on == Value::Bool(true)))
                .collect(),
            enabled: strings_at(document, &["plugins", "enabled"]),
            installed: entries
                .into_iter()
                .flatten()
                .flat_map(|(key, entries)| {
                    // One installed more than once is there once for each, and so is none for sure.
                    let entries = entries.as_array().map_or(&[][..], Vec::as_slice);
                    entries.iter().map(|entry| {
                        let path = entry.get("installPath").and_then(Value::as_str);
                        (key.clone(), PathBuf::from(path.unwrap_or_default()))
                    })
                })
                .collect(),
            taken,
        }
    }

    /// Whether Grok loads the plugin `name`, which is not turned off in it, for sure, and from where
    /// `file` lies.
    pub(super) fn loads(&self, name: &str, file: &Path) -> bool {
        let listed = |names: &[String]| names.iter().any(|known| known == name);
        if listed(&self.taken) {
            return false;
        }
        let mut decided = self
            .decided
            .iter()
            .filter(|(key, _)| name_of(key) == name)
            .map(|(_, on)| *on)
            .peekable();
        let is_on = listed(&self.enabled) || (decided.peek().is_some() && decided.all(|on| on));
        let mut installed = self
            .installed
            .iter()
            .filter(|(key, _)| name_of(key) == name);
        let (Some((_, dir)), None) = (installed.next(), installed.next()) else {
            return false;
        };
        is_on
            && !dir.as_os_str().is_empty()
            && file.starts_with(dir)
            && manifest_name(dir).is_some()
    }
}

/// The names of the plugins in the directory `dir`.
fn names_in(dir: &Path) -> Vec<String> {
    let entries = std::fs::read_dir(dir).into_iter().flatten();
    entries
        .filter_map(Result::ok)
        .flat_map(|entry| plugin_names(&entry.path()))
        .collect()
}

/// The names the plugin at `plugin` may go by: its directory's, and what its manifest says.
pub(super) fn plugin_names(plugin: &Path) -> impl Iterator<Item = String> {
    let name = plugin.file_name();
    let name = name.map(|name| name.to_string_lossy().into_owned());
    [name, manifest_name(plugin)].into_iter().flatten()
}

/// The names of the plugins Grok has installed itself, by its registry.
fn installed_by_grok(farm: &Path) -> Vec<String> {
    let dir = farm.join(plugin_paths::PLUGINS_DIR);
    let mut names = names_in(&dir);
    let registry = read_json(&dir.join(plugin_paths::REGISTRY_FILE));
    let repos = registry
        .as_ref()
        .and_then(|registry| registry.get("repos")?.as_object());
    names.extend(repos.into_iter().flatten().map(|(name, _)| name.clone()));
    names
}

fn manifest_name(plugin: &Path) -> Option<String> {
    let manifest = plugin_manifest(plugin)?;
    let name = manifest.get("name")?.as_str()?.trim();
    (!name.is_empty()).then(|| name.to_string())
}

/// The plugin's part of a key `<plugin>@<marketplace>`.
fn name_of(key: &str) -> &str {
    key.split('@').next().unwrap_or(key)
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(&read_regular_text(path, LARGE_FILE_LIMIT).ok()?).ok()
}

/// The texts of the list at `path`.
pub(super) fn strings_at(document: &DocumentMut, path: &[&str]) -> Vec<String> {
    let list = item_at(document, path).and_then(Item::as_array);
    let texts = list.into_iter().flatten().filter_map(|item| item.as_str());
    texts.map(str::to_string).collect()
}

#[cfg(test)]
mod tests;
