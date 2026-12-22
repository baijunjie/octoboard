//! Directories a launch builds in its session's scratch space to hand the extension library's
//! skills and plugins (`LaunchSpec::extensions`) to an agent that takes them natively, shared by the
//! providers whose agents read them in the same shape. Each is built afresh for every launch, so
//! a package no longer assigned is gone from it, and nothing is written into the library: what an
//! agent needs beside a package's own files is a link to them.
//!
//! - [`skill_links`]: a directory holding a link to each skill's directory under the skill's
//!   name, which an agent scanning `<dir>/<name>/SKILL.md` loads (Grok Build's `[skills] paths`,
//!   Qwen Code's `skills.directories`).
//! - [`numbered_skill_links`]: the same for an agent that names a skill by its `SKILL.md` alone, or
//!   by the directory its link leads to (Codex's skill roots).
//! - [`skills_plugin`]: those links as the `skills/` of a plugin whose manifest lies where the
//!   calling provider's agent reads one, for an agent that loads a plugin directory per launch
//!   (Claude Code's and Copilot CLI's `--plugin-dir`).
//! - [`plugins_with_manifest`]: the library's plugins as such an agent loads them: a plugin's own
//!   directory where it has a manifest naming it at the path the agent reads, else a directory of
//!   links to its entries with a manifest there naming it (an agent may not load a plugin of
//!   another agent's format, or name one without a manifest of its own after its directory, a
//!   version's).
//!
//! - [`trim_plugins`]: a copy of each plugin that has skills or MCP servers turned off, made of
//!   links to its entries but those skills' directories, and with the files declaring those
//!   servers written without them, which stands in the launch for the plugin's own directory (the
//!   plugin's root, which an agent resolves `${…_PLUGIN_ROOT}` against, is then the copy).
//!
//! - [`settle_plugins`]: a copy of each plugin that has MCP servers given values or a sign-in, in
//!   which the files declaring them hold them as the launch settled them, readable by the user
//!   alone, standing in for the plugin's directory as the trimmed copy does.
//!
//! Two plugins of one name (from two marketplaces) each get a directory of their own: a copy or a
//! directory of links lies in a directory named after the plugin's place among the launch's
//! plugins, `<dir>/<position>/<name>`, so that the directory itself still bears the plugin's name,
//! and the name an agent gives it, its manifest's, is the plugin's whatever directory it lies in.
//!
//! Every link is to the resolved target, made on every host for a directory; a file is copied
//! where the host makes no file links. An entry that cannot be made is left out with a warning, so
//! a broken package never stops a launch.

use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use super::files::{read_regular_text, SMALL_FILE_LIMIT};
use super::launch_servers::{settled_for_copy, Settling};
use super::skills::{read_front_matter, skill_file_copied, SKILL_FILE};
use super::LaunchSpec;
use crate::extensions::launch::{
    server_declarations_replacing, server_declarations_without, skill_declarations_without,
    stated_name, LaunchExtensions, LaunchPlugin, LaunchSkill, PLUGIN_SKILLS,
};

/// The scratch directory of the skill links, and of the plugin holding them.
pub(super) const SKILLS_DIR: &str = "octoboard-skills";

/// The name of the plugin the skills are given as, so that an agent naming a plugin's skills
/// after the plugin invokes them as `octoboard-skills:<name>`.
pub(super) const SKILLS_PLUGIN_NAME: &str = "octoboard-skills";

/// The scratch directory holding a directory of links for each library plugin without a
/// manifest where the agent reads one.
const PLUGINS_DIR: &str = "octoboard-plugins";

/// The scratch directory holding the copy of each plugin that has skills or MCP servers turned
/// off.
const TRIMMED_PLUGINS_DIR: &str = "octoboard-trimmed-plugins";

/// The scratch directory holding the copy of each plugin that has MCP servers given values or a
/// sign-in.
const SETTLED_PLUGINS_DIR: &str = "octoboard-settled-plugins";

/// Puts in the place of each plugin of `extensions` that has skills or MCP servers turned off
/// ([`LaunchPlugin::omitted_skills`], [`LaunchPlugin::omitted_servers`]) a copy of it,
/// `<scratch>/octoboard-trimmed-plugins/<position>/<name>`, built afresh: a link to each entry of
/// the plugin but `skills/`, which is a directory of links to the skills that stay, and each file
/// declaring a server that is off written without it, the directories above it made of links to
/// their other entries. A plugin whose copy cannot be made is left out of the launch with a
/// warning, as giving it whole would give what is off. Nothing is written into the library, and the copies go with the session's
/// scratch directory; those of an earlier launch of the session are cleared, needed or not.
pub(crate) fn trim_plugins(extensions: &mut LaunchExtensions, scratch: &Path) {
    let copies = scratch.join(TRIMMED_PLUGINS_DIR);
    let needed = extensions
        .plugins
        .iter()
        .any(|plugin| plugin.needs_trimming());
    if let Err(err) = crate::hostfs::remove_any(&copies) {
        if needed {
            tracing::warn!(path = %copies.display(), %err, "could not clear the trimmed plugins directory; the plugins with skills or servers turned off are not given");
            extensions.plugins.retain(|plugin| !plugin.needs_trimming());
        } else {
            tracing::warn!(path = %copies.display(), %err, "could not clear the trimmed plugins directory");
        }
        return;
    }
    if !needed {
        return;
    }
    let mut position = 0;
    extensions.plugins.retain_mut(|plugin| {
        position += 1;
        if !plugin.needs_trimming() {
            return true;
        }
        match trimmed_plugin(&copies.join(position.to_string()), plugin) {
            Ok(dir) => {
                plugin.dir = dir;
                plugin.omitted_skills.clear();
                plugin.omitted_servers.clear();
                true
            }
            Err(err) => {
                tracing::warn!(plugin = %plugin.name, %err, "could not copy a plugin without its skills or servers turned off; it is not given");
                false
            }
        }
    });
}

/// Puts in the place of each plugin of `extensions` that has MCP servers given values or a sign-in
/// ([`LaunchPlugin::configured`]) a copy of it, `<scratch>/octoboard-settled-plugins/<position>/<name>`,
/// built afresh: a link to each entry, and each file declaring such a server written with the
/// server as the launch settled it (`settle` names what a launch is given), readable by the user
/// alone, a server that cannot be settled taken out. A plugin whose copy cannot be made is left
/// out of the launch with a warning, as giving it as it is would give the server without what the
/// user gave it. Run after the plugin's skills and servers turned off were taken out of it
/// ([`trim_plugins`]), which a copy of that copy keeps; the copies go with the session's scratch
/// directory, and those of an earlier launch of the session are cleared, needed or not.
pub(crate) fn settle_plugins(
    extensions: &mut LaunchExtensions,
    settling: &Settling<'_>,
    scratch: &Path,
) {
    let copies = scratch.join(SETTLED_PLUGINS_DIR);
    let needed = extensions
        .plugins
        .iter()
        .any(|plugin| !plugin.configured.is_empty());
    if let Err(err) = crate::hostfs::remove_any(&copies) {
        if needed {
            tracing::warn!(path = %copies.display(), %err, "could not clear the settled plugins directory; the plugins with servers given values are not given");
            extensions
                .plugins
                .retain(|plugin| plugin.configured.is_empty());
        } else {
            tracing::warn!(path = %copies.display(), %err, "could not clear the settled plugins directory");
        }
        return;
    }
    if !needed {
        return;
    }
    let mut position = 0;
    extensions.plugins.retain_mut(|plugin| {
        position += 1;
        if plugin.configured.is_empty() {
            return true;
        }
        let settled = settled_for_copy(settling, plugin);
        match settled_plugin(&copies.join(position.to_string()), plugin, &settled) {
            Ok(dir) => {
                plugin.dir = dir;
                for (name, server) in &settled {
                    if server.is_none() {
                        plugin.mcp_servers.remove(name);
                    }
                }
                true
            }
            Err(err) => {
                tracing::warn!(plugin = %plugin.name, %err, "could not copy a plugin with its servers settled; it is not given");
                false
            }
        }
    });
}

/// `<copies>/<name>`: `plugin`'s entries linked, and the files declaring a server of `settled`
/// written with it, or without it where it maps to `None`.
fn settled_plugin(
    copies: &Path,
    plugin: &LaunchPlugin,
    settled: &std::collections::BTreeMap<String, Option<Value>>,
) -> std::io::Result<PathBuf> {
    if !is_entry_name(&plugin.plugin_name) {
        return Err(std::io::Error::other(
            "the plugin's name cannot name a directory",
        ));
    }
    let dir = copies.join(&plugin.plugin_name);
    std::fs::create_dir_all(&dir)?;
    for entry in std::fs::read_dir(&plugin.dir)? {
        let entry = entry?;
        link_entry(&entry.path(), &dir.join(entry.file_name()))?;
    }
    for (path, declared) in server_declarations_replacing(&plugin.dir, settled) {
        write_over(&dir, &plugin.dir, &path, &declared, true)?;
    }
    Ok(dir)
}

/// `<copies>/<name>`: `plugin`'s entries linked but its `skills/`, whose entries are linked but
/// the omitted ones, the files declaring an omitted server written without it, and the manifests naming skill
/// directories written without the omitted ones.
fn trimmed_plugin(copies: &Path, plugin: &LaunchPlugin) -> std::io::Result<PathBuf> {
    if !is_entry_name(&plugin.plugin_name) {
        return Err(std::io::Error::other(
            "the plugin's name cannot name a directory",
        ));
    }
    let dir = copies.join(&plugin.plugin_name);
    std::fs::create_dir_all(&dir)?;
    for entry in std::fs::read_dir(&plugin.dir)? {
        let entry = entry?;
        let name = entry.file_name();
        if name == PLUGIN_SKILLS {
            continue;
        }
        link_entry(&entry.path(), &dir.join(&name))?;
    }
    let skills = dir.join(PLUGIN_SKILLS);
    std::fs::create_dir_all(&skills)?;
    if let Ok(entries) = std::fs::read_dir(plugin.dir.join(PLUGIN_SKILLS)) {
        for entry in entries {
            let entry = entry?;
            if plugin.omitted_skills.contains(&entry.path()) {
                continue;
            }
            link_entry(&entry.path(), &skills.join(entry.file_name()))?;
        }
    }
    if !plugin.omitted_servers.is_empty() {
        for (path, declared) in server_declarations_without(&plugin.dir, &plugin.omitted_servers) {
            write_over(&dir, &plugin.dir, &path, &declared, false)?;
        }
    }
    // After the servers, whose rewrite of a manifest the skills' goes on from.
    if !plugin.omitted_skills.is_empty() {
        for (path, declared) in
            skill_declarations_without(&plugin.dir, &dir, &plugin.omitted_skills)
        {
            write_over(&dir, &plugin.dir, &path, &declared, false)?;
        }
    }
    Ok(dir)
}

/// Writes `content` at `path` below the copy `dir` of the plugin at `source`, in place of the link
/// to the plugin's file there: each directory above it that is a link to the plugin's own is made
/// a directory of links to that one's entries first, so nothing is written into the library. The
/// file is readable by its owner alone where `private`, as one holding values the user gave is.
fn write_over(
    dir: &Path,
    source: &Path,
    path: &Path,
    content: &Value,
    private: bool,
) -> std::io::Result<()> {
    let mut below = PathBuf::new();
    if let Some(parent) = path.parent() {
        for part in parent.components() {
            below.push(part);
            let at = dir.join(&below);
            let is_real_dir = std::fs::symlink_metadata(&at).is_ok_and(|meta| meta.is_dir());
            if is_real_dir {
                continue;
            }
            crate::hostfs::remove_any(&at)?;
            std::fs::create_dir(&at)?;
            for entry in std::fs::read_dir(source.join(&below))? {
                let entry = entry?;
                link_entry(&entry.path(), &at.join(entry.file_name()))?;
            }
        }
    }
    let at = dir.join(path);
    crate::hostfs::remove_any(&at)?;
    if !private {
        return std::fs::write(at, content.to_string());
    }
    use std::io::Write;
    let mut file = crate::platform::fs::create_private(
        &at,
        std::fs::OpenOptions::new().write(true).create_new(true),
    )?;
    file.write_all(content.to_string().as_bytes())
}

/// Builds `<scratch>/<within>` afresh with a link to each of the launch's skills, named after the
/// skill. `None` while there is no skill to give, or the directory cannot be made.
pub(super) fn skill_links(spec: &LaunchSpec<'_>, within: &str) -> Option<PathBuf> {
    let dir = spec.scratch.join(within);
    if let Err(err) = crate::hostfs::remove_any(&dir) {
        tracing::warn!(path = %dir.display(), %err, "could not clear the extension skills directory");
        return None;
    }
    (link_skills(&dir, &spec.extensions.skills) > 0).then_some(dir)
}

/// A skill to link, with what its directory is to differ in from the skill's own.
pub(super) struct LinkedSkill<'a> {
    pub skill: &'a LaunchSkill,
    /// Its `SKILL.md` is to state the skill's name in the place of its own.
    pub renamed: bool,
    /// A file it is to hold.
    pub beside: Option<Beside>,
}

/// A file given within a skill.
#[derive(Clone, Copy)]
pub(super) struct Beside {
    /// Its path below the skill's directory, joined with `/`, in ASCII.
    pub path: &'static str,
    /// Its text, made from that of the file the skill holds there itself, where it does.
    pub text: fn(Option<&str>) -> String,
}

/// Builds `dir` afresh with an entry for each of `skills`, for an agent that finds a skill at any
/// depth, follows the links to its resolved directory but reads no `SKILL.md` through one, and names
/// one whose `SKILL.md` states no name after that directory (a version's, in the library). The
/// entries are numbered, so that any name a skill states can be given. A skill whose own `SKILL.md`
/// serves is linked; any other gets a directory of its own, bearing its name where it states none,
/// with a copy of its `SKILL.md` ([`skill_file_copied`]) beside links to the rest. Returns each
/// skill's `SKILL.md` as the agent resolves it, in the order of `skills`, or why it has no entry.
/// Nothing is written into a skill's own directory.
pub(super) fn numbered_skill_links(
    dir: &Path,
    skills: &[LinkedSkill<'_>],
) -> std::io::Result<Vec<std::io::Result<PathBuf>>> {
    crate::hostfs::remove_any(dir)?;
    std::fs::create_dir_all(dir)?;
    let entries = skills.iter().enumerate().map(|(position, skill)| {
        let at = dir.join((position + 1).to_string());
        let entry = skill_entry(&at, skill);
        if entry.is_err() {
            if let Err(err) = crate::hostfs::remove_any(&at) {
                tracing::warn!(path = %at.display(), %err, "could not remove what was made of a skill's entry");
            }
        }
        entry
    });
    Ok(entries.collect())
}

/// Makes the entry `at` of one skill, and says where its `SKILL.md` is.
fn skill_entry(at: &Path, linked: &LinkedSkill<'_>) -> std::io::Result<PathBuf> {
    let LinkedSkill {
        skill,
        renamed,
        beside,
    } = linked;
    let file = skill.skill_file();
    let to_name = is_entry_name(&skill.name) && read_front_matter(&file, None).name.is_none();
    let is_link = std::fs::symlink_metadata(&file)?.is_symlink();
    if !(to_name || *renamed || is_link || beside.is_some()) {
        link_entry(&skill.dir, at)?;
        return crate::hostfs::canonical(at.join(SKILL_FILE));
    }
    let given = if to_name {
        at.join(&skill.name)
    } else {
        at.to_path_buf()
    };
    std::fs::create_dir_all(&given)?;
    let text = read_regular_text(&file, SMALL_FILE_LIMIT)?;
    let name = renamed.then_some(skill.name.as_str());
    write_new(
        &given.join(SKILL_FILE),
        &skill_file_copied(&text, name, &skill.dir),
    )?;
    if let Some(beside) = beside {
        write_beside(&skill.dir, &given, beside.path, beside.text)?;
    }
    link_entries(&skill.dir, &given)?;
    crate::hostfs::canonical(given.join(SKILL_FILE))
}

/// Writes the file `path` below `to`, a directory of the launch's own, with the text `text` makes of
/// the file at that path below `from`; the directories on the way are made, with links to the entries
/// of those of `from`.
fn write_beside(
    from: &Path,
    to: &Path,
    path: &str,
    text: fn(Option<&str>) -> String,
) -> std::io::Result<()> {
    let Some((first, rest)) = path.split_once('/') else {
        let own = match read_regular_text(&from.join(path), SMALL_FILE_LIMIT) {
            Ok(own) => Some(own),
            // Not there, or below what is a file in the skill, which stays out of what is given.
            Err(err)
                if matches!(
                    err.kind(),
                    std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
                ) =>
            {
                None
            }
            Err(err) => return Err(err),
        };
        return write_new(&to.join(path), &text(own.as_deref()));
    };
    let (from, to) = (from.join(first), to.join(first));
    std::fs::create_dir(&to)?;
    write_beside(&from, &to, rest, text)?;
    if from.is_dir() {
        link_entries(&from, &to)?;
    }
    Ok(())
}

/// Writes a file that is not there yet, so never through a link.
fn write_new(path: &Path, text: &str) -> std::io::Result<()> {
    use std::io::Write;
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?
        .write_all(text.as_bytes())
}

/// Links the entries of `from` into `to`, but those `to` holds already, as the disk compares names:
/// what the launch made in their place.
fn link_entries(from: &Path, to: &Path) -> std::io::Result<()> {
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let at = to.join(entry.file_name());
        if std::fs::symlink_metadata(&at).is_err() {
            link_entry(&entry.path(), &at)?;
        }
    }
    Ok(())
}

/// Adds a link to each of `skills` to the existing directory `dir`, named after the skill, beside
/// what is there: a name already taken keeps its entry. Returns how many were made.
pub(super) fn add_skill_links(dir: &Path, skills: &[LaunchSkill]) -> usize {
    let entries: Vec<(String, &Path)> = skills
        .iter()
        .map(|skill| (skill.name.clone(), skill.dir.as_path()))
        .collect();
    add_entry_links(dir, &entries).len()
}

/// Adds to the existing directory `dir` a link named `name` to each `(name, path)` of `entries`
/// ([`link_entry`]), beside what is there: a name already taken, by an entry there or an earlier
/// one of `entries`, keeps its entry. Returns the names linked.
pub(super) fn add_entry_links(dir: &Path, entries: &[(String, &Path)]) -> Vec<String> {
    let mut linked = Vec::new();
    for (name, path) in entries {
        if !is_entry_name(name) {
            tracing::warn!(entry = %name, "a name cannot name a directory entry; it is not given");
            continue;
        }
        let at = dir.join(name);
        if std::fs::symlink_metadata(&at).is_ok() {
            tracing::warn!(entry = %name, "the name is taken; the entry there is kept");
            continue;
        }
        match link_entry(path, &at) {
            Ok(()) => linked.push(name.clone()),
            Err(err) => {
                tracing::warn!(path = %path.display(), %err, "could not link an entry for the launch");
            }
        }
    }
    linked
}

/// Builds `<scratch>/octoboard-skills` afresh as a plugin named [`SKILLS_PLUGIN_NAME`] by its
/// manifest at `manifest` (the path below a plugin's top where the calling provider's agent reads
/// one), its `skills/` a link to each of the launch's skills. `None` while there is no skill to
/// give, or the plugin cannot be made.
pub(super) fn skills_plugin(spec: &LaunchSpec<'_>, manifest: &str) -> Option<PathBuf> {
    let dir = spec.scratch.join(SKILLS_DIR);
    if let Err(err) = crate::hostfs::remove_any(&dir) {
        tracing::warn!(path = %dir.display(), %err, "could not clear the extension skills plugin");
        return None;
    }
    if link_skills(&dir.join("skills"), &spec.extensions.skills) == 0 {
        return None;
    }
    match write_manifest(&dir, manifest, &json!({ "name": SKILLS_PLUGIN_NAME })) {
        Ok(()) => Some(dir),
        Err(err) => {
            tracing::warn!(path = %dir.display(), %err, "could not write the extension skills plugin's manifest");
            None
        }
    }
}

/// The directories of the launch's plugins as an agent reading a plugin's manifest at `manifest`
/// (a path below the plugin's top) loads them ([`plugin_with_manifest`]), in their order; a plugin
/// that cannot be given is left out.
pub(super) fn plugins_with_manifest(spec: &LaunchSpec<'_>, manifest: &str) -> Vec<PathBuf> {
    let shims = spec.scratch.join(PLUGINS_DIR);
    if let Err(err) = crate::hostfs::remove_any(&shims) {
        tracing::warn!(path = %shims.display(), %err, "could not clear the extension plugins directory");
        return Vec::new();
    }
    spec.extensions
        .plugins
        .iter()
        .enumerate()
        .filter_map(|(index, plugin)| {
            plugin_with_manifest(&shims.join((index + 1).to_string()), plugin, manifest)
        })
        .collect()
}

/// The name of `plugin` as an agent reading its manifest at `manifest` names it: the name that
/// manifest states, where it has one; else [`LaunchPlugin::plugin_name`], which
/// [`plugins_with_manifest`] gives it under.
pub(super) fn name_with_manifest(plugin: &LaunchPlugin, manifest: &str) -> String {
    stated_name(&plugin.dir, manifest).unwrap_or_else(|| plugin.plugin_name.clone())
}

/// `plugin`'s own directory where it has a manifest at `manifest` stating a name; else
/// `<shims>/<name>`, a link to each entry of the plugin but its manifests, and a manifest at
/// `manifest` stating [`LaunchPlugin::plugin_name`] with the version, description and MCP servers
/// its own manifest states.
fn plugin_with_manifest(shims: &Path, plugin: &LaunchPlugin, manifest: &str) -> Option<PathBuf> {
    if stated_name(&plugin.dir, manifest).is_some() {
        return Some(plugin.dir.clone());
    }
    if !is_entry_name(&plugin.plugin_name) {
        tracing::warn!(plugin = %plugin.name, "a plugin's name cannot name a directory; it is not given");
        return None;
    }
    let dir = shims.join(&plugin.plugin_name);
    // The top entries the manifests of every plugin format lie in: the manifest written here takes
    // their place.
    let manifest_entries: Vec<&str> = crate::providers::plugin_manifests()
        .into_iter()
        .filter_map(|path| path.split('/').next())
        .collect();
    let made = (|| -> std::io::Result<()> {
        std::fs::create_dir_all(&dir)?;
        for entry in std::fs::read_dir(&plugin.dir)? {
            let entry = entry?;
            let name = entry.file_name();
            if manifest_entries.iter().any(|manifest| name == *manifest) {
                continue;
            }
            link_entry(&entry.path(), &dir.join(&name))?;
        }
        let mut stated = Map::new();
        stated.insert("name".to_string(), json!(plugin.plugin_name));
        if let Some(own) = plugin.manifest() {
            for key in ["version", "description", "mcpServers"] {
                if let Some(value) = own.get(key).filter(|value| carried(key, value)) {
                    stated.insert(key.to_string(), value.clone());
                }
            }
        }
        write_manifest(&dir, manifest, &Value::Object(stated))
    })();
    match made {
        Ok(()) => Some(dir),
        Err(err) => {
            tracing::warn!(plugin = %plugin.name, %err, "could not give a plugin with a manifest where the agent reads one; it is not given");
            None
        }
    }
}

/// Whether a key of a plugin's own manifest goes into the manifest a directory of links is given in
/// the form plugin formats take: a string version and description, and servers as an object of them
/// or the path of a file of them.
fn carried(key: &str, value: &Value) -> bool {
    match key {
        "mcpServers" => value.is_object() || value.is_string(),
        _ => value.is_string(),
    }
}

/// Makes `dir` with a link to each of `skills` in it, named after the skill; of two skills of
/// one name the first is kept. Returns how many were made; with none, `dir` is not left.
fn link_skills(dir: &Path, skills: &[LaunchSkill]) -> usize {
    if let Err(err) = std::fs::create_dir_all(dir) {
        tracing::warn!(path = %dir.display(), %err, "could not make the directory of the launch's skills");
        return 0;
    }
    let made = add_skill_links(dir, skills);
    if made == 0 {
        crate::hostfs::remove_any(dir).ok();
    }
    made
}

/// Makes `at` lead to `from`'s resolved target: a link to a directory, a link to a file where the
/// host makes file links, else a copy of the file.
fn link_entry(from: &Path, at: &Path) -> std::io::Result<()> {
    let target = crate::hostfs::canonical(from).unwrap_or_else(|_| from.to_path_buf());
    let is_dir = target.is_dir();
    if is_dir || crate::platform::fs::file_links_available() {
        crate::hostfs::alias(&target, at, is_dir)
    } else {
        std::fs::copy(&target, at).map(drop)
    }
}

/// Writes `stated` as `dir`'s manifest at `manifest`, a path below it.
fn write_manifest(dir: &Path, manifest: &str, stated: &Value) -> std::io::Result<()> {
    let path = dir.join(manifest);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, stated.to_string())
}

/// Whether `name` can name one directory entry: not empty, not `.` or `..`, and with no path
/// separator or character a file name cannot hold on any host.
fn is_entry_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.chars().any(|c| {
            c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
}

#[cfg(test)]
mod tests;
