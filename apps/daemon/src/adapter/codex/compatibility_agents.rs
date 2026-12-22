//! The agent roles Codex would load for a session, described for a consumer whose agent takes agent
//! definitions (`FoundExtensions::agents`): those of the Codex home and, where Codex trusts the
//! directory, of the project's `.codex` directories, each from the `[agents.<name>]` tables of a
//! `config.toml` and the role files below `agents/`.
//!
//! Which of two roles of a name is the one, and what is passed over as malformed, follows Codex
//! 0.175.0 (`docs/agent-cli-reference.md`, "Agent roles"): a layer nearer the working directory wins,
//! and lends from the farther ones the description or the file it does not state itself; within a
//! layer the tables come before the files, and the first of a name stays. A configuration Codex
//! refuses to start with gives no role at all.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};

use super::compatibility::Launch;
use super::config::ConfigFile;
use super::role_fields::{are_nicknames, malformed, unknown};
use super::role_models::version_in_family;
use super::role_sources::{layers, own_name, text, walk_budget, Layer, Reading, Unread};
use crate::adapter::account_cli::snapshot_home;
use crate::adapter::skills::Budget;
use crate::adapter::{AgentDefinition, ConfigLevel, Hindrance, ModelTier, RequestedModel};
use crate::protocol::AgentId;

/// One role as a layer states it, or as it stands over the layers below.
#[derive(Clone)]
struct Role {
    description: Option<String>,
    file: Option<RoleFile>,
}

/// The file that says what a role runs with.
#[derive(Clone)]
struct RoleFile {
    path: PathBuf,
    /// Empty where the file was not read.
    settings: toml::Table,
    not_read: Option<Hindrance>,
}

/// What one layer states.
struct Stated {
    /// By name.
    roles: BTreeMap<String, Role>,
    /// What was not read and is told of alone, taking no part in which of two roles is the one, as the
    /// names in it are not known: a directory leading out of the project, and a file that could not
    /// be read.
    not_read: Vec<NotRead>,
}

/// A file or directory that was not read.
struct NotRead {
    /// What it is known by here.
    name: String,
    path: PathBuf,
    why: Hindrance,
}

/// The roles Codex would load for `launch`, one of a name.
pub(super) fn found(launch: &Launch, shell_env: &HashMap<String, String>) -> Vec<AgentDefinition> {
    let user_home = snapshot_home(shell_env);
    let mut budget = walk_budget();
    let mut roles: BTreeMap<String, (Role, ConfigLevel)> = BTreeMap::new();
    let layers = layers(
        &launch.home,
        &launch.config,
        &launch.project,
        &launch.trusted,
        Reading::Roles,
    );
    // With a file it cannot read Codex does not start.
    if layers
        .iter()
        .any(|layer| matches!(layer.config, ConfigFile::Unreadable))
    {
        return Vec::new();
    }
    let mut not_read = Vec::new();
    for layer in &layers {
        // Which roles it holds, and which of the farther ones they replace, only that file says.
        if layer.config_outside {
            let path = layer.config_file();
            let told = NotRead {
                name: format!(".codex/{}", crate::providers::codex::CODEX_CONFIG_FILE),
                path,
                why: Hindrance::OutsideProject,
            };
            not_read.push((told, ConfigLevel::Project));
            continue;
        }
        let Some(stated) = roles_of(layer, &user_home, &mut budget) else {
            tracing::warn!(project = %launch.project.display(), "Codex does not start with the agent roles of its configuration; none is offered");
            return Vec::new();
        };
        let level = if layer.of_project {
            ConfigLevel::Project
        } else {
            ConfigLevel::User
        };
        let told = stated.not_read.into_iter();
        not_read.extend(told.map(|told| (told, level.clone())));
        for (name, mut role) in stated.roles {
            if let Some((below, _)) = roles.get(&name) {
                role.description = role.description.or_else(|| below.description.clone());
                role.file = role.file.or_else(|| below.file.clone());
            }
            let is_unread = role
                .file
                .as_ref()
                .is_some_and(|file| file.not_read.is_some());
            if role.description.is_none() && !is_unread {
                tracing::debug!(role = %name, "a Codex agent role without a description is passed over");
                continue;
            }
            roles.insert(name, (role, level.clone()));
        }
    }
    if budget.spent() {
        tracing::warn!(project = %launch.project.display(), "looking for Codex's agent roles stopped at its limit");
    }
    roles
        .into_iter()
        .chain(not_read.into_iter().map(|(told, origin)| {
            let role = Role {
                description: None,
                file: Some(RoleFile::not_read(&told.path, told.why)),
            };
            (told.name, (role, origin))
        }))
        .map(|(name, (role, origin))| definition(launch, name, role, origin))
        .collect()
}

/// The roles `layer` states; `None` where Codex does not start with its tables.
fn roles_of(layer: &Layer, user_home: &Path, budget: &mut Budget) -> Option<Stated> {
    let mut roles = BTreeMap::new();
    let mut not_read = Vec::new();
    let mut declared_files = BTreeSet::new();
    for (key, table) in layer.tables()? {
        let table = Table::of(table)?;
        let (name, role) = match declared(layer, key, table, user_home) {
            Ok(declared) => declared,
            Err(PassedOver::Unreadable(path)) => {
                declared_files.insert(path.clone());
                not_read.push(NotRead {
                    name: key.to_string(),
                    path,
                    why: Hindrance::Unreadable,
                });
                continue;
            }
            Err(PassedOver::ByCodex) => continue,
        };
        declared_files.extend(role.file.as_ref().map(|file| file.path.clone()));
        roles.entry(name).or_insert(role);
    }
    let found = layer.files(budget);
    for path in found.files {
        if declared_files.contains(&path) {
            continue;
        }
        let file = match role_file(layer, &path) {
            Ok(file) => file,
            Err(PassedOver::Unreadable(path)) => {
                not_read.extend(own_name(&path).map(|name| NotRead {
                    name,
                    path,
                    why: Hindrance::Unreadable,
                }));
                continue;
            }
            Err(PassedOver::ByCodex) => continue,
        };
        let name = if file.not_read.is_some() {
            own_name(&path)
        } else if text(&file.settings, "developer_instructions").is_some() {
            text(&file.settings, "name")
        } else {
            None
        };
        let Some(name) = name else {
            tracing::debug!(path = %path.display(), "a Codex role file without a name or instructions is passed over");
            continue;
        };
        let role = Role {
            description: text(&file.settings, "description"),
            file: Some(file),
        };
        roles.entry(name).or_insert(role);
    }
    // A directory is told of by its own name, as what is in it is not looked at.
    not_read.extend(found.outside.into_iter().filter_map(|path| {
        Some(NotRead {
            name: own_name(&path)?,
            path,
            why: Hindrance::OutsideProject,
        })
    }));
    Some(Stated { roles, not_read })
}

/// Why a table or a file gives no role.
enum PassedOver {
    /// Codex passes it over too.
    ByCodex,
    /// The file at the path could not be read.
    Unreadable(PathBuf),
}

/// The role of the table `[agents.<key>]` of `layer`, by the name its file states, else by `key`.
fn declared(
    layer: &Layer,
    key: &str,
    table: Table,
    user_home: &Path,
) -> Result<(String, Role), PassedOver> {
    let blank = table
        .description
        .as_ref()
        .is_some_and(|description| description.trim().is_empty());
    if blank || !table.nicknames {
        tracing::debug!(role = %key, "a malformed Codex agent role is passed over");
        return Err(PassedOver::ByCodex);
    }
    let description = table
        .description
        .map(|description| description.trim().to_string());
    let Some(path) = table.config_file else {
        let role = Role {
            description,
            file: None,
        };
        return Ok((key.to_string(), role));
    };
    let file = role_file(layer, &layer.named_file(&path, user_home))?;
    Ok((
        text(&file.settings, "name").unwrap_or_else(|| key.to_string()),
        Role {
            description: text(&file.settings, "description").or(description),
            file: Some(file),
        },
    ))
}

/// The role file at `path` of `layer`.
fn role_file(layer: &Layer, path: &Path) -> Result<RoleFile, PassedOver> {
    let settings = match layer.read(path) {
        Ok(settings) => settings,
        Err(Unread::Outside) => return Ok(RoleFile::not_read(path, Hindrance::OutsideProject)),
        Err(Unread::Unreadable) => return Err(PassedOver::Unreadable(path.to_path_buf())),
        Err(Unread::Missing | Unread::NoToml) => return Err(PassedOver::ByCodex),
    };
    if let Some(field) = malformed(&settings) {
        tracing::warn!(path = %path.display(), %field, "a Codex role file with a value Codex does not take is passed over");
        return Err(PassedOver::ByCodex);
    }
    Ok(RoleFile {
        path: path.to_path_buf(),
        settings,
        not_read: None,
    })
}

impl RoleFile {
    fn not_read(path: &Path, why: Hindrance) -> Self {
        Self {
            path: path.to_path_buf(),
            settings: toml::Table::new(),
            not_read: Some(why),
        }
    }
}

/// What an `[agents.<name>]` table says.
struct Table {
    description: Option<String>,
    config_file: Option<String>,
    /// Its nicknames are ones Codex takes.
    nicknames: bool,
}

impl Table {
    /// `None` where a value is of the wrong type, with which Codex does not start. A field it does
    /// not know it reads past.
    fn of(table: &toml::Table) -> Option<Self> {
        let string = |key: &str| match table.get(key) {
            None => Some(None),
            Some(value) => Some(Some(value.as_str()?.to_string())),
        };
        let nicknames = table.get("nickname_candidates");
        if nicknames.is_some_and(|value| {
            !value
                .as_array()
                .is_some_and(|names| names.iter().all(toml::Value::is_str))
        }) {
            return None;
        }
        Some(Self {
            description: string("description")?,
            config_file: string("config_file")?,
            nicknames: nicknames.is_none_or(are_nicknames),
        })
    }
}

fn definition(launch: &Launch, name: String, role: Role, origin: ConfigLevel) -> AgentDefinition {
    // A role of a description alone has no file: the home's configuration stands for it.
    let file = role.file.unwrap_or_else(|| RoleFile {
        path: launch.home.join(crate::providers::codex::CODEX_CONFIG_FILE),
        settings: toml::Table::new(),
        not_read: None,
    });
    let stated = &file.settings;
    let string = |key: &str| stated.get(key).and_then(toml::Value::as_str);
    let within = |table: &str, key: &str| stated.get(table)?.get(key);
    let read_only = string("sandbox_mode") == Some("read-only")
        || string("default_permissions") == Some(READ_ONLY_PROFILE);
    AgentDefinition {
        name,
        description: role.description.unwrap_or_default(),
        instructions: text(stated, "developer_instructions").unwrap_or_default(),
        model: match string("model").map(str::trim) {
            None | Some("") => RequestedModel::Inherited,
            Some(named) => requested(named.to_string()),
        },
        effort: text(stated, "model_reasoning_effort"),
        allowed_tools: None,
        disallowed_tools: Vec::new(),
        read_only,
        no_commands: within("features", "shell_tool").and_then(toml::Value::as_bool) == Some(false),
        own_limits: own_limits(&file, launch),
        own_hooks: false,
        skills: Vec::new(),
        origin,
        source: AgentId::CODEX,
        file: file.path,
        not_read: file.not_read,
    }
}

/// The model `named` asks for, a tier for each of Codex's families, whatever the version.
fn requested(named: String) -> RequestedModel {
    let family = [
        ("luna", ModelTier::Light),
        ("terra", ModelTier::Everyday),
        ("sol", ModelTier::Strong),
        ("astra", ModelTier::Strongest),
    ]
    .into_iter()
    .find(|(family, _)| version_in_family(&named, family).is_some());
    match family {
        Some((_, tier)) => RequestedModel::Tier { tier, named },
        None => RequestedModel::Unknown(named),
    }
}

/// The permission profiles Codex has built in that restrict an agent.
const READ_ONLY_PROFILE: &str = ":read-only";
const WORKSPACE_PROFILE: &str = ":workspace";

/// What the settings of `file` limit an agent to beside reading alone and running no command, each in
/// a sentence.
fn own_limits(file: &RoleFile, launch: &Launch) -> Vec<String> {
    let stated = &file.settings;
    let string = |key: &str| stated.get(key).and_then(toml::Value::as_str);
    let of_workspace = |key: &str| stated.get("sandbox_workspace_write")?.get(key);
    let (sandbox, profile) = (string("sandbox_mode"), string("default_permissions"));
    let mut limits = Vec::new();
    let writes_workspace = sandbox == Some("workspace-write");
    if writes_workspace || profile == Some(WORKSPACE_PROFILE) {
        let roots: String = of_workspace("writable_roots")
            .and_then(toml::Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|root| Some(format!(", `{}`", root.as_str()?)))
            .collect();
        limits.push(format!(
            "Change no file outside the working directory{roots} and the system's temporary \
             directories."
        ));
    }
    // Codex gives a sandboxed agent no network unless its settings do, which only those of a
    // writable workspace can.
    let has_network = of_workspace("network_access").and_then(toml::Value::as_bool) == Some(true);
    if sandbox == Some("read-only")
        || matches!(profile, Some(READ_ONLY_PROFILE | WORKSPACE_PROFILE))
        || (writes_workspace && !has_network)
    {
        limits.push("Run no command that uses the network.".to_string());
    }
    if let Some(profile) = profile.filter(|profile| !profile.starts_with(':')) {
        limits.push(format!(
            "You are bound by Codex's permission profile `{profile}`, the table \
             `[permissions.{profile}]` of `{}` or of `{}`. Read it before you start, and do nothing \
             it does not allow.",
            file.path.display(),
            launch
                .home
                .join(crate::providers::codex::CODEX_CONFIG_FILE)
                .display()
        ));
    }
    if string("web_search") == Some("disabled") {
        limits.push("Do not search the web.".to_string());
    }
    let unknown: Vec<String> = unknown(stated)
        .into_iter()
        .map(|field| format!("`{field}`"))
        .collect();
    if !unknown.is_empty() {
        limits.push(format!(
            "Your definition, `{}`, has settings whose meaning is not known here: {}. They may \
             restrict you: read them there before you start, and keep to what they rule out.",
            file.path.display(),
            unknown.join(", ")
        ));
    }
    limits
}

#[cfg(test)]
mod tests;
