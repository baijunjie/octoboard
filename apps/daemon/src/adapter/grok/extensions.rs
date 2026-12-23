//! The extension library's skills and plugins (`LaunchSpec::extensions`) given to a Grok Build
//! session natively, through its per-session `GROK_HOME` (measured on Grok Build 1.0.97 with
//! `grok inspect --json`):
//!
//! - The skills are linked into a directory of the scratch space ([`SKILLS_DIR`]), which is added
//!   to `[skills] paths` of the session's `config.toml`: Grok loads `<path>/<name>/SKILL.md`.
//! - Each plugin is linked into the home's `plugins/` under the name its manifest states, else its
//!   package's ([`LaunchPlugin::plugin_name`](crate::extensions::launch::LaunchPlugin)), and named
//!   so in `[plugins] enabled`. Grok trusts what is in the home's `plugins/` itself, and loads an
//!   enabled plugin there whole: its skills, commands, agents, hooks and MCP servers. A plugin of
//!   `[plugins] paths` is enabled but not trusted and loads nothing, and `--plugin-dir` is a flag
//!   of `grok agent … stdio` alone. Grok names a plugin after its manifest, else after its
//!   directory, the link's, so the link bearing the manifest's name is enabled by that name either
//!   way, whatever the package was renamed to. Grok enables by name alone, so of two plugins of one
//!   name (from two marketplaces) the first is given and the second left out with a warning.
//!   Where the user has a `plugins/` of their own, the home's becomes a
//!   directory of the session's with a link to each of the user's entries, so nothing is added to
//!   theirs; a plugin copied into it during the session stays with the session.
//!
//! The copy of `config.toml` is the session's own and edited as a document; one that cannot be
//! read or parsed is left as it is, and the launch goes on without the library's skills and
//! plugins.

use std::path::Path;

use toml_edit::{value, Array, DocumentMut, Item, Table};

use super::agent_plugins::strings_at;
use super::plugin_rules::PluginRules;
use crate::adapter::extension_dirs::{add_entry_links, skill_links, SKILLS_DIR};
use crate::adapter::files::{read_regular_text, LARGE_FILE_LIMIT};
use crate::adapter::LaunchSpec;
use crate::extensions::launch::PluginDir;

/// The entry of a Grok home holding plugins that Grok trusts.
pub(super) const PLUGINS_DIR: &str = "plugins";

/// What a session was given of the library's plugins.
#[derive(Debug, Default)]
pub(super) struct Given {
    /// The names added to `[plugins] enabled`, which were not there.
    pub enabled: Vec<String>,
    /// Those linked and not turned off, one that a project's plugin may displace included.
    pub plugins: Vec<PluginDir>,
}

/// Gives the launch's skills and plugins to the session whose home is `farm` and whose
/// configuration copy is `config` (see the module's text).
pub(super) fn give(spec: &LaunchSpec<'_>, farm: &Path, config: &Path) -> Given {
    let skills = skill_links(spec, SKILLS_DIR);
    let plugins = plugins(spec, farm);
    if skills.is_none() && plugins.is_empty() {
        return Given::default();
    }
    let text = match read_regular_text(config, LARGE_FILE_LIMIT) {
        Ok(text) => text,
        Err(err) => {
            tracing::warn!(path = %config.display(), %err, "could not read the Grok configuration copy; the library's skills and plugins are not given");
            return Given::default();
        }
    };
    let mut document = match text.parse::<DocumentMut>() {
        Ok(document) => document,
        Err(err) => {
            tracing::warn!(path = %config.display(), %err, "could not parse the Grok configuration copy; the library's skills and plugins are not given");
            return Given::default();
        }
    };
    let mut changed = false;
    if let Some(dir) = skills {
        changed |= !append(
            &mut document,
            "skills",
            "paths",
            &[dir.to_string_lossy().into_owned()],
        )
        .is_empty();
    }
    let names: Vec<String> = plugins.iter().map(|plugin| plugin.name.clone()).collect();
    let enabled = append(&mut document, "plugins", "enabled", &names);
    changed |= !enabled.is_empty();
    let on = strings_at(&document, &["plugins", "enabled"]);
    let rules = PluginRules::of(spec, &document);
    let mut given = Given { enabled, plugins };
    given
        .plugins
        .retain(|plugin| on.contains(&plugin.name) && !rules.turn_off(&plugin.name, &plugin.dir));
    if !changed {
        return given;
    }
    let written = crate::hostfs::replace::replace_beside(
        config,
        document.to_string().as_bytes(),
        crate::hostfs::replace::Permissions::Private,
    );
    if let Err(err) = written {
        tracing::warn!(path = %config.display(), %err, "could not write the library's skills and plugins into the Grok configuration copy");
        return Given::default();
    }
    given
}

/// Links each of the launch's plugins into `farm`'s `plugins/` under the name Grok gives it, and
/// returns those linked, by that name.
fn plugins(spec: &LaunchSpec<'_>, farm: &Path) -> Vec<PluginDir> {
    if spec.extensions.plugins.is_empty() {
        return Vec::new();
    }
    let dir = farm.join(PLUGINS_DIR);
    if let Err(err) = own_directory(&dir) {
        tracing::warn!(path = %dir.display(), %err, "could not make the Grok home's plugin directory the session's; no plugin is given");
        return Vec::new();
    }
    let entries: Vec<(String, &Path)> = spec
        .extensions
        .plugins
        .iter()
        .map(|plugin| (plugin.plugin_name.clone(), plugin.dir.as_path()))
        .collect();
    let linked = add_entry_links(&dir, &entries).into_iter();
    linked
        .filter_map(|name| {
            // Of two of one name, the one the link leads to.
            let at = crate::hostfs::canonical(dir.join(&name)).ok()?;
            let is_it = |path: &Path| crate::hostfs::canonical(path).is_ok_and(|path| path == at);
            let plugin = spec
                .extensions
                .plugins
                .iter()
                .find(|plugin| plugin.plugin_name == name && is_it(&plugin.dir))?;
            Some(PluginDir {
                name,
                package: plugin.name.clone(),
                dir: plugin.dir.clone(),
            })
        })
        .collect()
}

/// Makes `dir` a directory of the session's own: where it is a link to the user's directory, a
/// directory with a link to each of its entries in the link's place.
pub(super) fn own_directory(dir: &Path) -> std::io::Result<()> {
    let linked = std::fs::symlink_metadata(dir).is_ok_and(|metadata| !metadata.is_dir())
        || crate::platform::fs::read_alias(dir)
            .ok()
            .flatten()
            .is_some();
    if !linked {
        return std::fs::create_dir_all(dir);
    }
    let user = crate::hostfs::canonical(dir)?;
    crate::hostfs::remove_any(dir)?;
    std::fs::create_dir_all(dir)?;
    let entries: Vec<(String, std::path::PathBuf)> = std::fs::read_dir(&user)?
        .filter_map(Result::ok)
        .map(|entry| {
            (
                entry.file_name().to_string_lossy().into_owned(),
                entry.path(),
            )
        })
        .collect();
    let entries: Vec<(String, &Path)> = entries
        .iter()
        .map(|(name, path)| (name.clone(), path.as_path()))
        .collect();
    add_entry_links(dir, &entries);
    Ok(())
}

/// Appends each of `items` that is not there yet to the list `key` of the table `table`, made
/// where absent, and returns those appended; none where either is something else, which is left
/// alone.
pub(super) fn append(
    document: &mut DocumentMut,
    table: &str,
    key: &str,
    items: &[String],
) -> Vec<String> {
    if items.is_empty() {
        return Vec::new();
    }
    let entry = document.as_table_mut().entry(table).or_insert_with(|| {
        let mut table = Table::new();
        table.set_implicit(true);
        Item::Table(table)
    });
    if entry.is_inline_table() {
        *entry = match std::mem::take(entry).into_table() {
            Ok(table) => Item::Table(table),
            Err(item) => item,
        };
    }
    let Some(table) = entry.as_table_mut() else {
        return Vec::new();
    };
    let Some(list) = table
        .entry(key)
        .or_insert_with(|| value(Array::new()))
        .as_array_mut()
    else {
        return Vec::new();
    };
    let mut added = Vec::new();
    for item in items {
        if !list.iter().any(|there| there.as_str() == Some(item)) {
            list.push(item.as_str());
            added.push(item.clone());
        }
    }
    added
}

#[cfg(test)]
mod tests;
