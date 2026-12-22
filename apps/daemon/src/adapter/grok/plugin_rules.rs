//! What the user's Grok configuration and the project say of plugins, whoever brings the plugin (Grok
//! Build 1.0.92, measured: `docs/agent-cli-reference.md`, "Agents").
//!
//! `[plugins] disabled` turns a plugin off by its name or its id, `user/<hash>/<name>`, whose hash is the
//! start of the SHA-256 of the plugin's directory once links are followed. The lists of the user's
//! configuration and of each `.grok/config.toml` between the working directory and the repository's root
//! add up, whether or not the folder is trusted. A plugin the project keeps takes the place of any other
//! of its name, and is itself loaded only in a trusted folder.

use std::path::Path;

use sha2::{Digest, Sha256};
use toml_edit::DocumentMut;

use super::agent_places::{claude_dir_name, grok_dir_name};
use super::agent_plugins::{plugin_names, strings_at};
use super::extensions::PLUGINS_DIR;
use crate::adapter::files::{
    canonical_project, project_dirs, project_root, read_text_of_owner, stays_inside,
    SMALL_FILE_LIMIT,
};
use crate::adapter::LaunchSpec;
use crate::providers::claude::CLAUDE_SETTINGS_FILE;

/// The scope of a plugin of the Grok home or of Claude Code's in a plugin's id.
const USER_SCOPE: &str = "user";

#[derive(Default)]
pub(super) struct PluginRules {
    /// The names and ids turned off.
    disabled: Vec<String>,
    /// The names of the plugins in the project's own directories.
    projects: Vec<String>,
    /// One of these directories leads out of the project, and so may hold any plugin.
    leads_out: bool,
    /// The project names a marketplace, or has a configuration that could not be read.
    says_more: bool,
}

impl PluginRules {
    /// `document` is the configuration of the session's Grok home.
    pub(super) fn of(spec: &LaunchSpec<'_>, document: &DocumentMut) -> Self {
        let mut rules = Self {
            disabled: strings_at(document, &["plugins", "disabled"]),
            ..Self::default()
        };
        let project = canonical_project(spec.cwd);
        let root = project_root(&project);
        // A home directory opened as the project holds the user's.
        let home = canonical_project(&crate::adapter::snapshot_home(spec.shell_env));
        for dir in project_dirs(&project) {
            if *dir == *home {
                continue;
            }
            for name in [claude_dir_name(), grok_dir_name()] {
                rules.add_directory(&dir.join(name).join(PLUGINS_DIR), root);
            }
            rules.add_configuration(&dir.join(grok_dir_name()).join("config.toml"), root);
            for name in [CLAUDE_SETTINGS_FILE, "settings.local.json"] {
                rules.says_more |=
                    names_a_marketplace(&dir.join(claude_dir_name()).join(name), root);
            }
        }
        rules
    }

    /// Adds the plugins in the project's directory `plugins`, opening nothing outside of `root`.
    fn add_directory(&mut self, plugins: &Path, root: &Path) {
        if !stays_inside(plugins, root) {
            self.leads_out = true;
            return;
        }
        let entries = std::fs::read_dir(plugins).into_iter().flatten();
        let manifests = crate::providers::plugin_manifests();
        for entry in entries.filter_map(Result::ok) {
            let plugin = entry.path();
            let is_inside = |path: &&str| stays_inside(&plugin.join(path), root);
            if manifests.iter().all(is_inside) {
                self.projects.extend(plugin_names(&plugin));
            } else {
                self.leads_out = true;
            }
        }
    }

    /// Adds what the project's Grok configuration at `path` turns off, which is all it decides. One that
    /// does not parse Grok passes over; one that is not read here Grok may read all the same.
    fn add_configuration(&mut self, path: &Path, root: &Path) {
        match read_text_of_owner(path, Some(root), SMALL_FILE_LIMIT) {
            Ok(text) => {
                let document = text.parse::<DocumentMut>().unwrap_or_default();
                self.disabled
                    .extend(strings_at(&document, &["plugins", "disabled"]));
            }
            Err(err) => self.says_more |= err.kind() != std::io::ErrorKind::NotFound,
        }
    }

    /// Whether the plugin `name`, in whose directory `path` lies or which it is, is turned off in Grok.
    pub(super) fn turn_off(&self, name: &str, path: &Path) -> bool {
        self.disabled.iter().any(|entry| {
            let hash = || {
                let id = entry.strip_prefix(USER_SCOPE)?.strip_prefix('/')?;
                id.strip_suffix(name)?.strip_suffix('/')
            };
            entry == name || hash().is_some_and(|hash| path.ancestors().any(|dir| is_of(hash, dir)))
        })
    }

    /// Whether a plugin the project keeps takes the place of another of the name `name`, or may.
    pub(super) fn may_replace(&self, name: &str) -> bool {
        self.leads_out || self.projects.iter().any(|known| known == name)
    }

    /// Whether the project may decide on a plugin of the user's by any means.
    pub(super) fn may_decide(&self) -> bool {
        self.leads_out || self.says_more || !self.projects.is_empty()
    }
}

fn names_a_marketplace(settings: &Path, root: &Path) -> bool {
    match read_text_of_owner(settings, Some(root), SMALL_FILE_LIMIT) {
        Ok(text) => text.contains("extraKnownMarketplaces"),
        Err(err) => err.kind() != std::io::ErrorKind::NotFound,
    }
}

/// Whether `hash` is the one Grok gives a plugin in `dir`.
fn is_of(hash: &str, dir: &Path) -> bool {
    let Ok(dir) = crate::hostfs::canonical(dir) else {
        return false;
    };
    let digest = Sha256::digest(dir.as_os_str().as_encoded_bytes());
    let known: String = digest[..4]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    hash == known
}

#[cfg(test)]
mod tests;
