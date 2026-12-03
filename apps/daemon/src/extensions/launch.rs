//! What a launch is given of the extension library: the content of the packages the session's
//! assignment rules resolve (`Store::resolve_extensions`), read out of their directories. A skill
//! package is one skill; a plugin is a directory the agent may load whole, the skills it holds
//! under `skills/<name>/SKILL.md`, and the MCP servers it declares, which every launch merges into
//! the MCP configuration it injects. Which of these a provider takes, and how, is its declared
//! `Capabilities::extensions` ([`LaunchExtensions::for_provider`]).
//!
//! A plugin's skills can be turned off one by one (`ResolvedExtension::disabled_skills`): they are
//! left out of the skills a launch is given, and recorded in the plugin's `omitted_skills`, so
//! that the launch can give an agent that loads the plugin whole a copy without them. The plugin's
//! MCP servers are given whatever skills are off.
//!
//! The MCP servers come in the common MCP configuration format the compatibility sources use
//! (`crate::adapter::CompatibilitySource::mcp_servers`): `command`, `args` and `env` for a local
//! server, `type` `http` or `sse` with `url` and `headers` for a remote one, a `${NAME}` in a value
//! a reference to a variable of the agent's environment. The one reference resolved here is the
//! plugin's own root, `${<PREFIX>_PLUGIN_ROOT}` whatever the prefix, which plugin formats use to
//! name the plugin's directory and no agent's environment holds for a plugin Octoboard gives.
//!
//! Reading blocks on the file system; whatever cannot be read is left out with a warning, so a
//! broken package never stops a launch.

use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::protocol::ExtensionKind;
use crate::providers::{ExtensionDelivery, ExtensionSupport};
use crate::store::ResolvedExtension;

/// A skill's own file, in its directory.
const SKILL_FILE: &str = "SKILL.md";

/// Where a plugin keeps its skills, one directory each.
pub(crate) const PLUGIN_SKILLS: &str = "skills";

/// Where a plugin declares its MCP servers when its manifest names none.
const PLUGIN_MCP_FILE: &str = ".mcp.json";

/// The most bytes of a `SKILL.md` or an MCP configuration file read.
const MAX_READ_BYTES: u64 = 1024 * 1024;

/// One skill a launch is given.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LaunchSkill {
    /// The name its `SKILL.md` states, else its directory's.
    pub name: String,
    /// The description its `SKILL.md` states, else the package's for a skill package.
    pub description: Option<String>,
    /// The skill's directory, which holds its `SKILL.md`.
    pub dir: PathBuf,
}

impl LaunchSkill {
    /// The skill's `SKILL.md`.
    pub fn skill_file(&self) -> PathBuf {
        self.dir.join(SKILL_FILE)
    }
}

/// One plugin a launch is given, for an agent that loads a plugin whole.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LaunchPlugin {
    /// The package's name: its manifest's for an imported or built-in package, the catalogue
    /// entry's for a marketplace's.
    pub name: String,
    /// The name an agent loading the plugin names it by: the `name` of the first manifest file
    /// present, else the package's.
    pub plugin_name: String,
    /// The directory of the package's version, which holds the plugin.
    pub dir: PathBuf,
    /// The directories below `dir`'s `skills/` of the skills turned off, which the agent must not
    /// load with the plugin. Where there are any, the launch gives the agent a copy of the plugin
    /// without them (`crate::adapter::trim_plugins`) in place of `dir`.
    pub omitted_skills: Vec<PathBuf>,
}

impl LaunchPlugin {
    /// The name the plugin's manifest states: the `name` of the first manifest file present
    /// ([`Self::manifest_path`]), where it states one.
    fn stated_name(&self) -> Option<String> {
        stated_name(&self.dir, self.manifest_path()?)
    }

    /// The path below the plugin's top of the first manifest file present, in the order of
    /// `crate::providers::plugin_manifests`.
    fn manifest_path(&self) -> Option<&'static str> {
        crate::providers::plugin_manifests()
            .into_iter()
            .find(|path| self.dir.join(path).is_file())
    }

    /// The plugin's own manifest: the first manifest file present, where it holds a JSON object;
    /// `None` where it does not, or none is present.
    pub fn manifest(&self) -> Option<Map<String, Value>> {
        match read_json(&self.dir.join(self.manifest_path()?))? {
            Value::Object(object) => Some(object),
            _ => None,
        }
    }
}

/// The `name` the manifest at `manifest` (a path below the plugin's top) of the plugin in `dir`
/// states, trimmed, where it is a JSON object stating one that is not blank.
pub(crate) fn stated_name(dir: &Path, manifest: &str) -> Option<String> {
    read_json(&dir.join(manifest))?
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_string)
}

/// What the packages resolved for a launch hold.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct LaunchExtensions {
    /// Every skill: each skill package's, then those the plugins hold.
    pub skills: Vec<LaunchSkill>,
    /// Each plugin, for an agent that loads a plugin whole.
    pub plugins: Vec<LaunchPlugin>,
    /// The MCP servers the plugins declare, by name, in the common format (see the module's text).
    /// Of two plugins declaring one name, the first's is kept.
    pub mcp_servers: BTreeMap<String, Value>,
}

impl LaunchExtensions {
    /// Reads the content of the packages `resolved`, in their order.
    pub fn gather(resolved: &[ResolvedExtension]) -> Self {
        let mut gathered = Self::default();
        for package in resolved {
            match package.kind {
                ExtensionKind::Skill => {
                    // A skill package's directory is a version's, so a `SKILL.md` stating no name
                    // is named after the package.
                    if let Some(skill) =
                        read_skill(&package.dir, &package.name, package.description.as_deref())
                    {
                        gathered.skills.push(skill);
                    }
                }
                ExtensionKind::Plugin => {
                    let (omitted, kept): (Vec<_>, Vec<_>) = plugin_skills(&package.dir)
                        .into_iter()
                        .partition(|skill| package.disabled_skills.contains(&skill.name));
                    let mut plugin = LaunchPlugin {
                        name: package.name.clone(),
                        plugin_name: package.name.clone(),
                        dir: package.dir.clone(),
                        omitted_skills: omitted.into_iter().map(|skill| skill.dir).collect(),
                    };
                    if let Some(stated) = plugin.stated_name() {
                        plugin.plugin_name = stated;
                    }
                    gathered.plugins.push(plugin);
                    gathered.skills.extend(kept);
                    for (name, server) in plugin_servers(&package.dir) {
                        if gathered.mcp_servers.contains_key(&name) {
                            tracing::warn!(server = %name, plugin = %package.name, "two plugins declare one MCP server name; the first's is kept");
                            continue;
                        }
                        gathered.mcp_servers.insert(name, server);
                    }
                }
            }
        }
        gathered
    }

    /// What a provider declaring `support` is given, and the skills that go into the skill index
    /// of its session: skills it takes natively stay here and none are indexed, skills it takes
    /// through the fallback are indexed and taken out, and a kind it does not take is dropped.
    /// A provider that loads plugins whole is given each plugin with what it holds: the skills
    /// and the MCP servers the plugins hold come with the plugins its agent loads, so they are
    /// taken out of the skills and the servers it is given besides, and nothing is given twice.
    pub fn for_provider(mut self, support: ExtensionSupport) -> (Self, Vec<LaunchSkill>) {
        if support.plugins == ExtensionDelivery::Native {
            let plugins = &self.plugins;
            self.skills.retain(|skill| {
                !plugins
                    .iter()
                    .any(|plugin| skill.dir.starts_with(&plugin.dir))
            });
            self.mcp_servers.clear();
        }
        let index = match support.skills {
            ExtensionDelivery::Native => Vec::new(),
            ExtensionDelivery::Fallback => std::mem::take(&mut self.skills),
            ExtensionDelivery::Unsupported => {
                self.skills.clear();
                Vec::new()
            }
        };
        if support.plugin_mcp_servers == ExtensionDelivery::Unsupported {
            self.mcp_servers.clear();
        }
        if support.plugins != ExtensionDelivery::Native {
            self.plugins.clear();
        }
        (self, index)
    }
}

/// The skill in `dir`, `None` for a directory without a readable `SKILL.md`; named
/// `fallback_name` where its `SKILL.md` states no name.
fn read_skill(
    dir: &Path,
    fallback_name: &str,
    fallback_description: Option<&str>,
) -> Option<LaunchSkill> {
    let file = dir.join(SKILL_FILE);
    let text = match read_bounded(&file) {
        Ok(text) => text,
        Err(err) => {
            tracing::warn!(path = %file.display(), %err, "a skill's SKILL.md cannot be read; the skill is left out of the launch");
            return None;
        }
    };
    let (name, description) = super::manifest::skill_summary(&text);
    Some(LaunchSkill {
        name: name.unwrap_or_else(|| fallback_name.to_string()),
        description: description.or_else(|| fallback_description.map(str::to_string)),
        dir: dir.to_path_buf(),
    })
}

/// The skills the plugin at `dir` holds, one per directory of its `skills/` holding a `SKILL.md`,
/// in the order of their directories: each named as its front matter states, else after its
/// directory.
pub(super) fn plugin_skills(dir: &Path) -> Vec<LaunchSkill> {
    let Ok(entries) = std::fs::read_dir(dir.join(PLUGIN_SKILLS)) else {
        return Vec::new();
    };
    let mut dirs: Vec<PathBuf> = entries
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| entry.path())
        .filter(|path| path.join(SKILL_FILE).is_file())
        .collect();
    dirs.sort();
    dirs.iter()
        .filter_map(|dir| {
            let named = dir.file_name()?.to_string_lossy().into_owned();
            read_skill(dir, &named, None)
        })
        .collect()
}

/// The MCP servers the plugin at `dir` declares: those its manifest's `mcpServers` gives (an
/// object of servers, or the path of a file of them, or a list of such paths), else those of its
/// `.mcp.json`. A file's servers are its `mcpServers` object, or the file's whole object. A server
/// that is not in the common format, or whose name is not letters, digits, `-` and `_`, is left
/// out.
fn plugin_servers(dir: &Path) -> Vec<(String, Value)> {
    let declared = crate::providers::plugin_manifests()
        .into_iter()
        .map(|path| dir.join(path))
        .find(|path| path.is_file())
        .and_then(|path| read_json(&path))
        .and_then(|manifest| manifest.get("mcpServers").cloned());
    let mut raw = Map::new();
    match declared {
        Some(Value::Object(servers)) => raw = servers,
        Some(Value::String(file)) => raw = servers_file(dir, &file),
        Some(Value::Array(files)) => {
            for file in files.iter().filter_map(Value::as_str) {
                for (name, server) in servers_file(dir, file) {
                    raw.entry(name).or_insert(server);
                }
            }
        }
        _ => {
            if dir.join(PLUGIN_MCP_FILE).is_file() {
                raw = servers_file(dir, PLUGIN_MCP_FILE);
            }
        }
    }
    raw.into_iter()
        .filter(|(name, _)| is_server_name(name))
        .filter_map(|(name, server)| match common_server(&server, dir) {
            Some(server) => Some((name, server)),
            None => {
                tracing::warn!(server = %name, plugin = %dir.display(), "a plugin's MCP server is not in a form a launch can give; it is left out");
                None
            }
        })
        .collect()
}

/// The servers of the file `relative` below the plugin at `dir`; none for a file outside it.
fn servers_file(dir: &Path, relative: &str) -> Map<String, Value> {
    let relative = relative.trim_start_matches("./");
    let path = dir.join(relative);
    let inside = match (
        crate::hostfs::canonical(&path),
        crate::hostfs::canonical(dir),
    ) {
        (Ok(path), Ok(dir)) => path.starts_with(dir),
        _ => false,
    };
    if !inside {
        return Map::new();
    }
    match read_json(&path) {
        Some(Value::Object(mut object)) => match object.remove("mcpServers") {
            Some(Value::Object(servers)) => servers,
            Some(_) => Map::new(),
            None => object,
        },
        _ => Map::new(),
    }
}

/// `raw` in the common format, the plugin's root put in for its reference; `None` for a server of
/// another form.
fn common_server(raw: &Value, dir: &Path) -> Option<Value> {
    let object = raw.as_object()?;
    let root = dir.to_string_lossy();
    let text = |value: &Value| value.as_str().map(|text| with_plugin_root(text, &root));
    let strings = |value: Option<&Value>| -> Option<Map<String, Value>> {
        match value {
            None => Some(Map::new()),
            Some(value) => value
                .as_object()?
                .iter()
                .map(|(key, value)| Some((key.clone(), Value::String(text(value)?))))
                .collect(),
        }
    };
    let kind = object.get("type").and_then(Value::as_str);
    match kind {
        None | Some("stdio") => {
            let command = text(object.get("command")?)?;
            let args = match object.get("args") {
                None => Vec::new(),
                Some(args) => args
                    .as_array()?
                    .iter()
                    .map(|arg| text(arg).map(Value::String))
                    .collect::<Option<_>>()?,
            };
            let mut server = json!({"type": "stdio", "command": command, "args": args});
            let env = strings(object.get("env"))?;
            if !env.is_empty() {
                server["env"] = Value::Object(env);
            }
            Some(server)
        }
        Some(kind @ ("http" | "sse")) => {
            let url = text(object.get("url")?)?;
            let mut server = json!({"type": kind, "url": url});
            let headers = strings(object.get("headers"))?;
            if !headers.is_empty() {
                server["headers"] = Value::Object(headers);
            }
            Some(server)
        }
        _ => None,
    }
}

/// `text` with every `${<PREFIX>_PLUGIN_ROOT}` replaced by `root`.
fn with_plugin_root(text: &str, root: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("${") {
        let after = &rest[start + 2..];
        match after.find('}') {
            Some(end)
                if after[..end].ends_with("_PLUGIN_ROOT")
                    && after[..end]
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '_') =>
            {
                out.push_str(&rest[..start]);
                out.push_str(root);
                rest = &after[end + 1..];
            }
            _ => {
                out.push_str(&rest[..start + 2]);
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// A server name of letters, digits, `-` and `_`, as every agent's configuration keys its servers.
fn is_server_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn read_json(path: &Path) -> Option<Value> {
    let text = read_bounded(path).ok()?;
    serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()
}

/// The text of the file at `path`, at most [`MAX_READ_BYTES`] of it.
fn read_bounded(path: &Path) -> std::io::Result<String> {
    let mut bytes = Vec::new();
    std::fs::File::open(path)?
        .take(MAX_READ_BYTES)
        .read_to_end(&mut bytes)?;
    String::from_utf8(bytes)
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidData, err))
}

#[cfg(test)]
mod tests;
