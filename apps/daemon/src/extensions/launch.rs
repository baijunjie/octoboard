//! What a launch is given of the extension library: the content of the packages the session's
//! assignment rules resolve (`Store::resolve_extensions`), read out of their directories. A skill
//! package is one skill; a plugin is a directory the agent may load whole, the skills it holds
//! under `skills/<name>/SKILL.md`, and the MCP servers it declares, which every launch merges into
//! the MCP configuration it injects. Which of these a provider takes, and how, is its declared
//! `Capabilities::extensions` ([`LaunchExtensions::for_provider`]).
//!
//! A connector is one standalone MCP server defined in Octoboard, given as its record holds it
//! ([`LaunchExtensions::connectors`]): its values are settled against the launch's environment
//! where the launch is assembled (`crate::adapter::launch_servers`). Of servers of one name, a
//! connector's wins over a plugin's, which wins over the account's own; how a provider makes the
//! launch's win over the account's is its own business.
//!
//! A plugin's skills can be turned off one by one (`ResolvedExtension::disabled_skills`): they are
//! left out of the skills a launch is given, and recorded in the plugin's `omitted_skills`, so
//! that the launch can give an agent that loads the plugin whole a copy without them. Its MCP
//! servers can be turned off one by one alike (`ResolvedExtension::disabled_servers`): they are
//! left out of the servers a launch is given, the plugin's own included, and recorded in its
//! `omitted_servers`, for that copy to declare without them ([`server_declarations_without`]).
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

use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::extensions::plugin_servers as pure;
use crate::extensions::secrets::{self, Secrets};
use crate::protocol::{ConnectorSecretField, ConnectorServer, ConnectorValue, ExtensionKind};
use crate::providers::{ExtensionDelivery, ExtensionSupport};
use crate::store::{ResolvedExtension, Store};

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

/// What the user gave a plugin's MCP server, with the server's definition, for a launch to settle
/// the server with (`crate::adapter::launch_servers`): present only for a server given something,
/// and for one Octoboard signs in to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PluginServerLaunch {
    /// The plugin's package id.
    pub package_id: String,
    /// The definition, read from the plugin's current version's files.
    pub definition: ConnectorServer,
    /// The values given, a secret only as set or not.
    pub values: pure::Values,
    /// The values of the secrets that are set, read from the credential store.
    pub secrets: pure::Secrets,
    /// Whether Octoboard signs in to the server, which a launch is given as Octoboard's bridge.
    pub oauth: bool,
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
    /// The MCP servers the plugin declares, by name, in the common format (see the module's
    /// text), but those turned off: what an agent loading the plugin whole starts of it, which its
    /// provider may have to take out or give in its own place for a server of the same name to
    /// win.
    pub mcp_servers: BTreeMap<String, Value>,
    /// The names of the MCP servers the plugin declares that are turned off, which the agent must
    /// not start with the plugin. Where there are any, the launch gives the agent a copy of the
    /// plugin declaring none of them (`crate::adapter::trim_plugins`) in place of `dir`.
    pub omitted_servers: Vec<String>,
    /// The plugin's MCP servers that are given, by name, that were given values or a sign-in: what
    /// the launch settles them with. The agent that loads the plugin whole is given a copy of it in
    /// which the files declaring them hold them as settled (`crate::adapter::settle_plugins`).
    pub configured: BTreeMap<String, PluginServerLaunch>,
}

impl LaunchPlugin {
    /// Whether the agent has to be given a copy of the plugin in place of its own directory: a
    /// skill or an MCP server of it is turned off.
    pub fn needs_trimming(&self) -> bool {
        !self.omitted_skills.is_empty() || !self.omitted_servers.is_empty()
    }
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
    /// The connectors, by name (unique among connectors), as their records hold them, winning over
    /// a plugin's server of the same name.
    pub connectors: BTreeMap<String, ConnectorServer>,
    /// The values of the connectors' secrets, read from the credential store.
    pub connector_secrets: ConnectorSecrets,
    /// The package id of each of `connectors`, by name: what a connector forwarded by Octoboard
    /// (one that signs in with OAuth) is reached by, so that a rename does not break it.
    pub connector_ids: BTreeMap<String, String>,
    /// What the user gave the plugin servers of `mcp_servers`, by name, which the launch settles
    /// them with; a server given nothing has no entry.
    pub plugin_servers: BTreeMap<String, PluginServerLaunch>,
}

/// The values of the launch's connectors' secrets, by connector name, field and entry name. Its
/// `Debug` shows only which entries it holds, never a value.
#[derive(Clone, Default, PartialEq, Eq)]
pub struct ConnectorSecrets(BTreeMap<(String, ConnectorSecretField, String), String>);

impl ConnectorSecrets {
    /// None read.
    pub const fn new() -> Self {
        Self(BTreeMap::new())
    }

    /// The value of connector `connector`'s secret in its `field` entry `name`, where it was read.
    pub fn get(&self, connector: &str, field: ConnectorSecretField, name: &str) -> Option<&str> {
        self.0
            .get(&(connector.to_string(), field, name.to_string()))
            .map(String::as_str)
    }

    /// Records `value` as the secret of connector `connector`'s `field` entry `name`.
    pub fn insert(
        &mut self,
        connector: &str,
        field: ConnectorSecretField,
        name: &str,
        value: String,
    ) {
        self.0
            .insert((connector.to_string(), field, name.to_string()), value);
    }

    fn remove_connector(&mut self, connector: &str) {
        self.0.retain(|(name, _, _), _| name != connector);
    }
}

impl std::fmt::Debug for ConnectorSecrets {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_set()
            .entries(
                self.0.keys().map(|(connector, field, name)| {
                    format!("{connector}.{}.{name}", field.as_str())
                }),
            )
            .finish()
    }
}

/// The entries of a connector's server whose value is a secret, by field and name.
fn secret_entries(server: &ConnectorServer) -> Vec<(ConnectorSecretField, &String)> {
    let (field, entries) = match server {
        ConnectorServer::Local { env, .. } => (ConnectorSecretField::Env, env),
        ConnectorServer::Remote { headers, .. } => (ConnectorSecretField::Headers, headers),
    };
    entries
        .iter()
        .filter(|(_, value)| matches!(value, ConnectorValue::Secret { .. }))
        .map(|(name, _)| (field, name))
        .collect()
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
                    let (omitted_servers, servers): (Vec<_>, Vec<_>) = plugin_servers(&package.dir)
                        .into_iter()
                        .partition(|(name, _)| package.disabled_servers.contains(name));
                    let servers: BTreeMap<String, Value> = servers.into_iter().collect();
                    let configured = configured_servers(package, &servers);
                    for (name, server) in &servers {
                        if gathered.mcp_servers.contains_key(name) {
                            tracing::warn!(server = %name, plugin = %package.name, "two plugins declare one MCP server name; the first's is kept");
                            continue;
                        }
                        gathered.mcp_servers.insert(name.clone(), server.clone());
                        if let Some(configured) = configured.get(name) {
                            gathered
                                .plugin_servers
                                .insert(name.clone(), configured.clone());
                        }
                    }
                    let mut plugin = LaunchPlugin {
                        name: package.name.clone(),
                        plugin_name: package.name.clone(),
                        dir: package.dir.clone(),
                        omitted_skills: omitted.into_iter().map(|skill| skill.dir).collect(),
                        mcp_servers: servers,
                        omitted_servers: omitted_servers
                            .into_iter()
                            .map(|(name, _)| name)
                            .collect(),
                        configured,
                    };
                    if let Some(stated) = plugin.stated_name() {
                        plugin.plugin_name = stated;
                    }
                    gathered.plugins.push(plugin);
                    gathered.skills.extend(kept);
                }
                ExtensionKind::Connector => {
                    if let Some(server) = &package.connector {
                        gathered
                            .connectors
                            .insert(package.name.clone(), server.clone());
                        gathered
                            .connector_ids
                            .insert(package.name.clone(), package.id.clone());
                    }
                }
            }
        }
        gathered
    }

    /// Reads the secrets of the connectors gathered from `resolved` out of the credential store, for
    /// the launch to put in their places. A connector one of whose secrets is not set or cannot be
    /// read is left out of the launch, with a warning, leaving its name to a plugin's server.
    /// Blocks on the credential store.
    pub fn resolve_connector_secrets(
        &mut self,
        resolved: &[ResolvedExtension],
        store: &Store,
        secrets: &Secrets,
    ) {
        for package in resolved {
            if package.kind != ExtensionKind::Connector {
                continue;
            }
            let Some(server) = self.connectors.get(&package.name) else {
                continue;
            };
            let read: Result<Vec<_>, _> = secret_entries(server)
                .into_iter()
                .map(|(field, name)| {
                    secrets::resolve(store, secrets, &package.id, field, name)
                        .map(|value| (field, name.clone(), value))
                })
                .collect();
            match read {
                Ok(values) => {
                    for (field, name, value) in values {
                        self.connector_secrets
                            .insert(&package.name, field, &name, value);
                    }
                }
                Err(error) => {
                    tracing::warn!(connector = %package.name, "leaving a connector out of the launch, as a secret of it cannot be read: {error:#}");
                    self.connectors.remove(&package.name);
                    self.connector_secrets.remove_connector(&package.name);
                    self.connector_ids.remove(&package.name);
                }
            }
        }
    }

    /// Reads the secrets given to the plugin servers gathered from `resolved` out of the credential
    /// store. A server one of whose secrets is not set or cannot be read is left out of the launch,
    /// with a warning (an agent that loads the plugin whole is given it without that server).
    /// Blocks on the credential store.
    pub fn resolve_plugin_secrets(&mut self, store: &Store, secrets: &Secrets) {
        // A server a plugin gives a launch whole is also one the launch settles for itself, and
        // its secrets are read from the credential store once.
        let mut cache: HashMap<(String, String), Option<pure::Secrets>> = HashMap::new();
        let mut read_once = |configured: &PluginServerLaunch, name: &str| {
            cache
                .entry((configured.package_id.clone(), name.to_string()))
                .or_insert_with(|| {
                    match pure::read_secrets(
                        store,
                        secrets,
                        &configured.package_id,
                        name,
                        &configured.values,
                    ) {
                        Ok(read) => Some(read),
                        Err(error) => {
                            tracing::warn!(server = %name, "leaving a plugin's MCP server out of the launch, as a secret given to it cannot be read: {error:#}");
                            None
                        }
                    }
                })
                .clone()
        };
        let mut broken: Vec<String> = Vec::new();
        for plugin in &mut self.plugins {
            for (name, configured) in &mut plugin.configured {
                match read_once(configured, name) {
                    Some(read) => configured.secrets = read,
                    None => broken.push(name.clone()),
                }
            }
            plugin.configured.retain(|name, _| !broken.contains(name));
            for name in &broken {
                if plugin.mcp_servers.remove(name).is_some() {
                    plugin.omitted_servers.push(name.clone());
                }
            }
        }
        for (name, configured) in &mut self.plugin_servers {
            if broken.contains(name) {
                continue;
            }
            match read_once(configured, name) {
                Some(read) => configured.secrets = read,
                None => broken.push(name.clone()),
            }
        }
        for name in &broken {
            self.mcp_servers.remove(name);
            self.plugin_servers.remove(name);
        }
    }

    /// The keys (`crate::extensions::oauth::target_key`) of the plugin servers this launch is given
    /// as Octoboard's bridge (those Octoboard signs in to), among those it holds, whichever way the
    /// agent is given the plugin: what the launch is granted to forward to.
    pub fn forwarded_plugin_server_keys(&self) -> Vec<String> {
        let own = self
            .plugin_servers
            .iter()
            .filter(|(name, _)| self.mcp_servers.contains_key(*name));
        let whole = self
            .plugins
            .iter()
            .flat_map(|plugin| plugin.configured.iter())
            .filter(|(name, _)| !self.plugin_servers.contains_key(*name));
        own.chain(whole)
            .filter(|(_, configured)| configured.oauth)
            .map(|(name, configured)| {
                crate::extensions::oauth::target_key(&configured.package_id, Some(name))
            })
            .collect()
    }

    /// The package ids of the connectors this launch reaches through Octoboard's forwarding (the
    /// remote ones that sign in with OAuth), among the connectors it holds: what the launch is
    /// granted, taken from what [`Self::for_provider`] left, so that a connector the launch is not
    /// given is not one it may forward to either. A connector cannot be named for Octoboard's own
    /// server (`create_connector`, `update_connector` and the imports refuse it), so none is
    /// left out here for that.
    pub fn forwarded_connector_ids(&self) -> Vec<String> {
        self.connectors
            .iter()
            .filter(|(_, server)| matches!(server, ConnectorServer::Remote { oauth: Some(_), .. }))
            .filter_map(|(name, _)| self.connector_ids.get(name).cloned())
            .collect()
    }

    /// The names of the connectors that name a working directory of their own, which a provider
    /// that cannot start a server in one leaves out ([`Self::for_provider`]).
    pub fn connectors_with_cwd(&self) -> Vec<String> {
        self.connectors
            .iter()
            .filter(|(_, server)| matches!(server, ConnectorServer::Local { cwd: Some(_), .. }))
            .map(|(name, _)| name.clone())
            .collect()
    }

    /// What a provider declaring `support` is given, and the skills that go into the skill index
    /// of its session: skills it takes natively stay here and none are indexed, skills it takes
    /// through the fallback are indexed and taken out, and a kind it does not take is dropped.
    /// A provider that loads plugins whole is given each plugin with what it holds: the skills
    /// and the MCP servers the plugins hold come with the plugins its agent loads, so they are
    /// taken out of the skills and the servers it is given besides, and nothing is given twice.
    /// The connectors are given beside whole plugins too, and only a provider that takes no
    /// plugin's MCP server takes no connector either: both go through the MCP configuration its
    /// launch injects. Where the provider cannot start a server in a working directory
    /// (`connector_cwd`, its `Capabilities::connector_cwd`), a connector that names one is left
    /// out with a warning, before the precedence of same-name servers is settled, so that its
    /// name goes to a plugin's server.
    pub fn for_provider(
        mut self,
        support: ExtensionSupport,
        connector_cwd: bool,
    ) -> (Self, Vec<LaunchSkill>) {
        if support.plugins == ExtensionDelivery::Native {
            let plugins = &self.plugins;
            self.skills.retain(|skill| {
                !plugins
                    .iter()
                    .any(|plugin| skill.dir.starts_with(&plugin.dir))
            });
            self.mcp_servers.clear();
            self.plugin_servers.clear();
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
            self.connectors.clear();
            self.connector_secrets = ConnectorSecrets::default();
            self.connector_ids.clear();
            self.plugin_servers.clear();
            for plugin in &mut self.plugins {
                plugin.configured.clear();
            }
        }
        if support.plugins != ExtensionDelivery::Native {
            self.plugins.clear();
        }
        if !connector_cwd {
            self.connectors.retain(|name, server| {
                let named = matches!(server, ConnectorServer::Local { cwd: Some(_), .. });
                if named {
                    // Said at launch (`session::term`), not here: this runs for every listing of
                    // a session's skills too.
                    tracing::debug!(connector = %name, "leaving out a connector with a working directory of its own: the agent cannot start a server in one");
                    self.connector_secrets.remove_connector(name);
                    self.connector_ids.remove(name);
                }
                !named
            });
        }
        (self, index)
    }
}

/// The servers of `package` among `servers` (the common format, by name) that were given values or
/// a sign-in, with their definitions read from `servers`.
fn configured_servers(
    package: &ResolvedExtension,
    servers: &BTreeMap<String, Value>,
) -> BTreeMap<String, PluginServerLaunch> {
    servers
        .iter()
        .filter_map(|(name, raw)| {
            let given = package.plugin_servers.get(name)?;
            if given.variables.is_empty()
                && given.env.is_empty()
                && given.headers.is_empty()
                && given.oauth.is_none()
            {
                return None;
            }
            Some((
                name.clone(),
                PluginServerLaunch {
                    package_id: package.id.clone(),
                    definition: pure::definition_of(raw)?,
                    values: pure::Values {
                        variables: given.variables.clone(),
                        env: given.env.clone(),
                        headers: given.headers.clone(),
                    },
                    secrets: pure::Secrets::default(),
                    oauth: given.oauth.is_some(),
                },
            ))
        })
        .collect()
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
pub(crate) fn plugin_servers(dir: &Path) -> Vec<(String, Value)> {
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
    let Some(path) = file_inside(dir, relative) else {
        return Map::new();
    };
    match read_json(&dir.join(path)) {
        Some(Value::Object(mut object)) => match object.remove("mcpServers") {
            Some(Value::Object(servers)) => servers,
            Some(_) => Map::new(),
            None => object,
        },
        _ => Map::new(),
    }
}

/// `relative` (a path a plugin's manifest gives, `./` or not) below `dir`, where it names a file
/// inside it.
fn file_inside(dir: &Path, relative: &str) -> Option<PathBuf> {
    let relative = PathBuf::from(relative.trim_start_matches("./"));
    match (
        crate::hostfs::canonical(dir.join(&relative)),
        crate::hostfs::canonical(dir),
    ) {
        (Ok(path), Ok(dir)) if path.starts_with(&dir) && path != dir => Some(relative),
        _ => None,
    }
}

/// The files below the plugin at `dir` that declare one of the MCP servers `omitted`, each with
/// what it is to hold in a copy of the plugin that declares none of them: by its path below the
/// plugin, the file's JSON with those servers taken out. Every place an agent may read the
/// plugin's servers from is looked at, whichever agent's: each manifest's `mcpServers` (an
/// object of servers, or the path of a file of them, or a list of such paths) and `.mcp.json`. A
/// file of servers keeps them under its `mcpServers`, or as its whole object.
pub(crate) fn server_declarations_without(dir: &Path, omitted: &[String]) -> Vec<(PathBuf, Value)> {
    let replaced: BTreeMap<String, Option<Value>> =
        omitted.iter().map(|name| (name.clone(), None)).collect();
    server_declarations_replacing(dir, &replaced)
}

/// [`server_declarations_without`] for servers some of which are written in a copy as `replaced`
/// says instead of taken out: each name of `replaced` is taken out where it maps to `None`, and
/// given the server it maps to otherwise.
pub(crate) fn server_declarations_replacing(
    dir: &Path,
    replaced: &BTreeMap<String, Option<Value>>,
) -> Vec<(PathBuf, Value)> {
    let take_out = |servers: &mut Map<String, Value>| {
        let mut changed = false;
        for (name, with) in replaced {
            if !servers.contains_key(name) {
                continue;
            }
            match with {
                None => {
                    servers.remove(name);
                }
                Some(with) => {
                    servers.insert(name.clone(), with.clone());
                }
            }
            changed = true;
        }
        changed
    };
    let mut declarations = Vec::new();
    let mut files = Vec::new();
    for manifest in crate::providers::plugin_manifests() {
        let Some(Value::Object(mut object)) = read_json(&dir.join(manifest)) else {
            continue;
        };
        match object.get_mut("mcpServers") {
            Some(Value::Object(servers)) => {
                if take_out(servers) {
                    declarations.push((PathBuf::from(manifest), Value::Object(object)));
                }
            }
            Some(Value::String(file)) => files.push(file.clone()),
            Some(Value::Array(list)) => {
                files.extend(list.iter().filter_map(Value::as_str).map(str::to_string));
            }
            _ => {}
        }
    }
    files.push(PLUGIN_MCP_FILE.to_string());
    let mut seen = std::collections::BTreeSet::new();
    for file in files {
        let Some(path) = file_inside(dir, &file) else {
            continue;
        };
        if !seen.insert(path.clone()) {
            continue;
        }
        let Some(Value::Object(mut object)) = read_json(&dir.join(&path)) else {
            continue;
        };
        let changed = match object.get_mut("mcpServers") {
            Some(Value::Object(servers)) => take_out(servers),
            Some(_) => false,
            None => take_out(&mut object),
        };
        if changed {
            declarations.push((path, Value::Object(object)));
        }
    }
    declarations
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
pub(crate) fn is_server_name(name: &str) -> bool {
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
