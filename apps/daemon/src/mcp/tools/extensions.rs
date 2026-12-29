//! The tools with which sessions read and hub sessions change Octoboard's extension library:
//! the reads `list_extensions`, `list_extension_files`, `read_extension_file`,
//! `list_extension_marketplaces` and `list_marketplace_plugins` for every session; and for hub
//! sessions `refresh_extension_marketplace` and `check_extension_updates`, which change no package
//! and run at once, and the writes `add_extension_marketplace`, `remove_extension_marketplace`,
//! `install_marketplace_plugin`, `import_extension`, `install_extension_update`,
//! `set_extension_auto_update`, `set_extension_enabled`, `delete_extension` and
//! `set_extension_rules`, and the connector writes `create_connector` and `update_connector`
//! (`connectors`).
//!
//! What each does and refuses is the coordinator's (`crate::coordinator::extensions` and
//! `crate::coordinator::extension_rules`, the functions the control socket calls); what is here is
//! the caller's side: the arguments read as the control requests carry them, the results shaped
//! for the model, and, for the writes, the user being asked first unless they chose to have
//! extension changes approved without asking (`session_request`). Whatever the operation would
//! refuse is refused before the user is asked, as far as can be told without carrying it out.

use std::sync::Arc;

use anyhow::{anyhow, bail, Result};
use serde_json::{json, Map, Value};

use crate::coordinator::{extension_rules, extensions};
use crate::host_tools::Pace;
use crate::mcp::lookup::{optional_text, required_str};
use crate::protocol::{
    error_code, AgentId, CodedError, Event, ExtensionAsked, ExtensionKind, ExtensionMarketplace,
    ExtensionPackage, ExtensionRule, Session, SessionRequestAction, EXTENSION_MAX_RULES,
};
use crate::session_request::{
    self, run_replacing, ExtensionChange, ExtensionPerform, ANSWER_TIME_LIMIT,
};
use crate::state::AppState;
use crate::store::PluginPart;

use super::CallFuture;

mod sign_in;
pub(in crate::mcp) use sign_in::sign_in_connector;
mod connectors;
pub(in crate::mcp) use connectors::{create_connector, update_connector};
mod plugin_servers;
pub(in crate::mcp) use plugin_servers::update_plugin_server;

/// `package` as the tools show it, with its `rules`. A connector's `connector` is its server as
/// the protocol reports it, a secret only as set or not set.
fn describe_package(package: &ExtensionPackage, rules: &[ExtensionRule]) -> Value {
    // A skill package is turned on or off as a whole; only a plugin's skills are listed.
    let (plugin_skills, plugin_servers): (Vec<Value>, Vec<Value>) = match package.kind {
        ExtensionKind::Plugin => (
            package
                .skills
                .iter()
                .map(|skill| {
                    json!({
                        "name": skill.name,
                        "enabled": !package.disabled_skills.contains(&skill.name),
                    })
                })
                .collect(),
            package
                .servers
                .iter()
                .map(|server| {
                    let mut shown = json!({
                        "name": server,
                        "enabled": !package.disabled_servers.contains(server),
                    });
                    if let Some(entry) = package
                        .plugin_servers
                        .iter()
                        .find(|entry| &entry.name == server)
                    {
                        plugin_servers::describe(entry, &mut shown);
                    }
                    shown
                })
                .collect(),
        ),
        ExtensionKind::Skill | ExtensionKind::Connector => (Vec::new(), Vec::new()),
    };
    json!({
        "id": package.id,
        "kind": package.kind,
        "origin": package.origin,
        "name": package.name,
        "description": package.description,
        "version": package.version,
        "auto_update": package.auto_update,
        "enabled": package.enabled,
        "skills": plugin_skills,
        "servers": plugin_servers,
        "marketplace": package.marketplace,
        "marketplace_name": package.marketplace_name,
        "connector": package.connector,
        "connector_sign_in": package.connector_sign_in,
        "connector_missing_variables": package.connector_missing_variables,
        "overridden_by": package.overridden_by,
        "connection": package.connection,
        "rules": rules,
    })
}

/// The package `id` as the tools show it, read as it stands now.
fn package_now(state: &Arc<AppState>, id: &str) -> Result<Value> {
    let package = state.store.require_extension(id)?;
    let rules = state.store.extension_rules(id)?;
    Ok(describe_package(&package, &rules))
}

fn describe_marketplace(marketplace: &ExtensionMarketplace) -> Value {
    json!({
        "id": marketplace.id,
        "name": marketplace.name,
        "format": marketplace.format,
        "source": marketplace.source,
        "revision": marketplace.revision,
        "refreshed_at": marketplace.refreshed_at,
    })
}

/// What a write that changes which packages a session is given says of when it applies.
const NEW_SESSIONS_ONLY: &str = "It reaches sessions started or restarted from now on; running \
                                 sessions keep what they were launched with.";

/// What a new package that the call named no rules for is told.
const DEFAULT_RULE: &str = "It was given the default rule, every workspace's hub and project \
                            sessions of every agent, so it reaches them; `set_extension_rules` \
                            changes it.";

pub(in crate::mcp) async fn list_extensions(state: &Arc<AppState>) -> Result<Value> {
    let state = state.clone();
    tokio::task::spawn_blocking(move || list_extensions_blocking(&state)).await?
}

fn list_extensions_blocking(state: &AppState) -> Result<Value> {
    let extensions = extensions::read_listing(state)?
        .iter()
        .map(|package| {
            let rules = state.store.extension_rules(&package.id)?;
            Ok(describe_package(package, &rules))
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(json!({ "extensions": extensions }))
}

pub(in crate::mcp) async fn list_extension_files(
    state: &Arc<AppState>,
    arguments: &Map<String, Value>,
) -> Result<Value> {
    let extension = required_str(arguments, "extension")?.to_string();
    match extensions::list_files(state, None, extension).await? {
        Some(Event::ExtensionFiles {
            extension, files, ..
        }) => {
            let files: Vec<Value> = files
                .iter()
                .map(|file| json!({ "path": file.path, "kind": file.kind, "size": file.size }))
                .collect();
            Ok(json!({ "extension": extension, "files": files }))
        }
        _ => bail!("the package's files could not be listed"),
    }
}

pub(in crate::mcp) async fn read_extension_file(
    state: &Arc<AppState>,
    arguments: &Map<String, Value>,
) -> Result<Value> {
    let extension = required_str(arguments, "extension")?.to_string();
    let path = required_str(arguments, "path")?.to_string();
    match extensions::read_file(state, None, extension, path).await? {
        Some(Event::ExtensionFileRead {
            extension, file, ..
        }) => Ok(json!({
            "extension": extension,
            "path": file.path,
            "size": file.body.size,
            "content": file.body.text,
            "media_type": file.body.media_type,
            "truncated": file.truncated,
        })),
        _ => bail!("the file could not be read"),
    }
}

pub(in crate::mcp) fn list_extension_marketplaces(state: &Arc<AppState>) -> Result<Value> {
    let marketplaces: Vec<Value> = state
        .store
        .list_extension_marketplaces()?
        .iter()
        .map(describe_marketplace)
        .collect();
    Ok(json!({ "marketplaces": marketplaces }))
}

pub(in crate::mcp) async fn list_marketplace_plugins(
    state: &Arc<AppState>,
    arguments: &Map<String, Value>,
) -> Result<Value> {
    let marketplace = required_str(arguments, "marketplace")?.to_string();
    match extensions::list_plugins(state, None, marketplace).await? {
        Some(Event::MarketplacePluginsListed {
            marketplace,
            plugins,
            ..
        }) => {
            let plugins: Vec<Value> = plugins
                .iter()
                .map(|plugin| {
                    json!({
                        "name": plugin.name,
                        "description": plugin.description,
                        "version": plugin.version,
                        "installable": plugin.installable,
                        "extension": plugin.extension,
                    })
                })
                .collect();
            Ok(json!({ "marketplace": marketplace, "plugins": plugins }))
        }
        _ => bail!("the marketplace's plugins could not be listed"),
    }
}

pub(in crate::mcp) async fn refresh_extension_marketplace(
    state: &Arc<AppState>,
    arguments: &Map<String, Value>,
) -> Result<Value> {
    let marketplace = required_str(arguments, "marketplace")?.to_string();
    match extensions::refresh_marketplace(state, None, marketplace, Pace::Scheduled).await? {
        Some(Event::ExtensionMarketplaceRefreshed { marketplace, .. }) => {
            Ok(json!({ "marketplace": describe_marketplace(&marketplace) }))
        }
        _ => bail!("the marketplace could not be read again"),
    }
}

pub(in crate::mcp) async fn check_extension_updates(state: &Arc<AppState>) -> Result<Value> {
    match extensions::check_updates(state, None, Pace::Scheduled).await? {
        Some(Event::ExtensionUpdatesChecked { updates, .. }) => {
            let updates: Vec<Value> = updates
                .iter()
                .map(|update| {
                    json!({
                        "extension": update.extension,
                        "version": update.version,
                        "latest_version": update.latest_version,
                    })
                })
                .collect();
            Ok(json!({ "updates": updates }))
        }
        _ => bail!("the marketplaces could not be checked"),
    }
}

pub(in crate::mcp) async fn test_connector(
    state: &Arc<AppState>,
    arguments: &Map<String, Value>,
) -> Result<Value> {
    let extension = required_str(arguments, "extension")?;
    let server = optional_text(arguments, "server")?;
    let check = extensions::test_connector_now(state, extension, server.as_deref()).await?;
    Ok(json!({
        "result": check.result,
        "tools": check.tools,
        "reason": check.reason,
        "failure": check.failure,
        "status": check.status,
        "exit_code": check.exit_code,
        "message": check.message,
        "at": check.at,
    }))
}

/// Carries out `operation`, the write `tool` asks for as `asked` says: at once when the user chose
/// to have extension changes approved without asking, else after the user approves it.
async fn submit(
    state: &Arc<AppState>,
    caller: &Session,
    tool: &'static str,
    action: SessionRequestAction,
    asked: ExtensionAsked,
    operation: impl std::future::Future<Output = Result<Value>> + Send + 'static,
) -> Result<Value> {
    if state.store.auto_approve_extension_changes()? {
        let target = ExtensionChange::target_of(action, &asked);
        return run_replacing(state, caller, tool, target.as_deref(), operation).await;
    }
    let change = ExtensionChange {
        tool,
        action,
        asked,
        perform: ExtensionPerform::new(move |()| async move { Ok((operation.await?, None)) }),
    };
    session_request::ask_to_change_extension(state, caller, change, ANSWER_TIME_LIMIT).await
}

/// The rules an argument names, checked as the store would refuse them, so that a refusal comes
/// before the user is asked.
fn rules_argument(state: &Arc<AppState>, value: &Value) -> Result<Vec<ExtensionRule>> {
    let rules: Vec<ExtensionRule> = serde_json::from_value(value.clone())
        .map_err(|err| anyhow!("`rules` is not a list of rules: {err}"))?;
    if rules.len() > EXTENSION_MAX_RULES {
        bail!("a package has at most {EXTENSION_MAX_RULES} rules");
    }
    let rules = rules
        .into_iter()
        .map(ExtensionRule::checked_workspaces)
        .collect::<Result<Vec<_>>>()?;
    for workspace in rules
        .iter()
        .filter_map(|rule| rule.workspace_ids.as_deref())
        .flatten()
    {
        if state.store.get_workspace(workspace)?.is_none() {
            return Err(CodedError::raised(
                error_code::UNKNOWN_WORKSPACE,
                format!("there is no workspace `{workspace}`"),
                &[("workspace", workspace)],
            ));
        }
    }
    Ok(rules)
}

fn optional_rules(
    state: &Arc<AppState>,
    arguments: &Map<String, Value>,
) -> Result<Option<Vec<ExtensionRule>>> {
    match arguments.get("rules") {
        None | Some(Value::Null) => Ok(None),
        Some(value) => rules_argument(state, value).map(Some),
    }
}

/// What the writes that add a package answer: the package as it stands, after `rules` were set on
/// it when the call named some.
async fn added(
    state: &Arc<AppState>,
    package: &ExtensionPackage,
    rules: Option<Vec<ExtensionRule>>,
    how: &str,
) -> Result<Value> {
    let ruled = rules.is_some();
    if let Some(rules) = rules {
        extension_rules::set(state, None, package.id.clone(), rules, None).await?;
    }
    let next = if ruled {
        NEW_SESSIONS_ONLY
    } else {
        DEFAULT_RULE
    };
    Ok(json!({
        "extension": package_now(state, &package.id)?,
        "note": format!("{how} the {} `{}` as the package `{}`. {next}", package.kind.as_str(), package.name, package.id),
    }))
}

fn asked_of(package: &ExtensionPackage) -> ExtensionAsked {
    ExtensionAsked {
        extension: Some(package.id.clone()),
        name: Some(package.name.clone()),
        kind: Some(package.kind),
        marketplace: package.marketplace.clone(),
        marketplace_name: package.marketplace_name.clone(),
        ..Default::default()
    }
}

/// Refuses `package` for an update unless it came from a marketplace that is still recorded, as
/// the coordinator would.
fn require_updatable(state: &Arc<AppState>, package: &ExtensionPackage) -> Result<()> {
    let recorded = match &package.marketplace {
        Some(id) => state.store.require_extension_marketplace(id).is_ok(),
        None => false,
    };
    if recorded {
        return Ok(());
    }
    Err(CodedError::raised(
        error_code::EXTENSION_NOT_UPDATABLE,
        format!(
            "the package `{}` ({}) was not installed from a marketplace that is still recorded, \
             so it cannot be updated",
            package.id, package.name
        ),
        &[("extension", &package.id)],
    ))
}

/// The marketplace format the `format` argument names, an id of a provider whose agent defines
/// one; refused before the user is asked as the coordinator would refuse it.
fn format_argument(arguments: &Map<String, Value>) -> Result<Option<AgentId>> {
    let text = match arguments.get("format") {
        None | Some(Value::Null) => return Ok(None),
        Some(value) => value.as_str().unwrap_or_default(),
    };
    let Some(format) = AgentId::from_wire_name(text) else {
        let formats: Vec<String> = crate::providers::marketplace_formats()
            .map(|(agent, _)| format!("`{}`", agent.wire_name()))
            .collect();
        bail!("`format` is one of {}", formats.join(", "));
    };
    crate::extensions::marketplace::format_of(format)?;
    Ok(Some(format))
}

pub(in crate::mcp) fn add_extension_marketplace<'a>(
    state: &'a Arc<AppState>,
    caller: &'a Session,
    arguments: &'a Map<String, Value>,
) -> CallFuture<'a> {
    Box::pin(async move {
        let source = required_str(arguments, "source")?.trim().to_string();
        if source.is_empty() {
            bail!("`source` is blank");
        }
        let format = format_argument(arguments)?;
        let asked = ExtensionAsked {
            source: Some(source.clone()),
            format,
            ..Default::default()
        };
        let state_for_run = state.clone();
        submit(
            state,
            caller,
            "add_extension_marketplace",
            SessionRequestAction::AddExtensionMarketplace,
            asked,
            async move {
                match extensions::add_marketplace(
                    &state_for_run,
                    None,
                    source,
                    format,
                    Pace::Scheduled,
                )
                .await?
                {
                    Some(Event::ExtensionMarketplaceAdded { marketplace, .. }) => Ok(json!({
                        "marketplace": describe_marketplace(&marketplace),
                        "note": format!(
                            "Added the marketplace `{}` ({}). `list_marketplace_plugins` lists \
                             what it offers.",
                            marketplace.id, marketplace.name
                        ),
                    })),
                    _ => bail!("the marketplace was not added"),
                }
            },
        )
        .await
    })
}

pub(in crate::mcp) fn remove_extension_marketplace<'a>(
    state: &'a Arc<AppState>,
    caller: &'a Session,
    arguments: &'a Map<String, Value>,
) -> CallFuture<'a> {
    Box::pin(async move {
        let marketplace = state
            .store
            .require_extension_marketplace(required_str(arguments, "marketplace")?)?;
        let asked = ExtensionAsked {
            marketplace: Some(marketplace.id.clone()),
            marketplace_name: Some(marketplace.name.clone()),
            source: Some(marketplace.source.clone()),
            ..Default::default()
        };
        let (state_for_run, id) = (state.clone(), marketplace.id.clone());
        submit(
            state,
            caller,
            "remove_extension_marketplace",
            SessionRequestAction::RemoveExtensionMarketplace,
            asked,
            async move {
                extensions::remove_marketplace(&state_for_run, id.clone()).await?;
                Ok(json!({
                    "removed": id,
                    "note": format!(
                        "Removed the marketplace `{id}`. The packages installed from it stay in \
                         the library and can no longer be updated."
                    ),
                }))
            },
        )
        .await
    })
}

pub(in crate::mcp) fn install_marketplace_plugin<'a>(
    state: &'a Arc<AppState>,
    caller: &'a Session,
    arguments: &'a Map<String, Value>,
) -> CallFuture<'a> {
    Box::pin(async move {
        let marketplace = state
            .store
            .require_extension_marketplace(required_str(arguments, "marketplace")?)?;
        let wanted = required_str(arguments, "plugin")?.trim().to_string();
        let rules = optional_rules(state, arguments)?;
        let plugins = match extensions::list_plugins(state, None, marketplace.id.clone()).await? {
            Some(Event::MarketplacePluginsListed { plugins, .. }) => plugins,
            _ => bail!("the marketplace's plugins could not be listed"),
        };
        let Some(plugin) = plugins
            .iter()
            .find(|plugin| plugin.name.eq_ignore_ascii_case(&wanted))
        else {
            return Err(CodedError::raised(
                error_code::UNKNOWN_MARKETPLACE_PLUGIN,
                format!(
                    "the marketplace {} offers no plugin named {wanted}; \
                     `list_marketplace_plugins` lists what it offers",
                    marketplace.name
                ),
                &[("marketplace", &marketplace.id), ("plugin", &wanted)],
            ));
        };
        if let Some(installed) = &plugin.extension {
            bail!(
                "the plugin {} of {} is installed already, as the package `{installed}`; \
                 `install_extension_update` brings it up to date",
                plugin.name,
                marketplace.name
            );
        }
        if !plugin.installable {
            return Err(CodedError::raised(
                error_code::MARKETPLACE_PLUGIN_SOURCE_UNSUPPORTED,
                format!(
                    "Octoboard cannot install the plugin {}: its source is neither in the \
                     marketplace nor a git repository",
                    plugin.name
                ),
                &[("plugin", &plugin.name)],
            ));
        }
        let asked = ExtensionAsked {
            name: Some(plugin.name.clone()),
            kind: None,
            marketplace: Some(marketplace.id.clone()),
            marketplace_name: Some(marketplace.name.clone()),
            plugin: Some(plugin.name.clone()),
            rules: Some(rules.clone().unwrap_or_else(extensions::default_rules)),
            ..Default::default()
        };
        let (state_for_run, id, name) =
            (state.clone(), marketplace.id.clone(), plugin.name.clone());
        submit(
            state,
            caller,
            "install_marketplace_plugin",
            SessionRequestAction::InstallMarketplacePlugin,
            asked,
            async move {
                match extensions::install_plugin(&state_for_run, None, id, name, Pace::Scheduled)
                    .await?
                {
                    Some(Event::ExtensionInstalled { extension, .. }) => {
                        added(&state_for_run, &extension, rules, "Installed").await
                    }
                    _ => bail!("the plugin was not installed"),
                }
            },
        )
        .await
    })
}

pub(in crate::mcp) fn import_extension<'a>(
    state: &'a Arc<AppState>,
    caller: &'a Session,
    arguments: &'a Map<String, Value>,
) -> CallFuture<'a> {
    Box::pin(async move {
        let path = required_str(arguments, "path")?.trim().to_string();
        // What is at the path, or in the repository, is read by the import itself, which refuses
        // a source with nothing there (`path_not_found`) or nothing it can read.
        extensions::require_package_source(&path)?;
        let rules = optional_rules(state, arguments)?;
        let asked = ExtensionAsked {
            source: Some(path.clone()),
            rules: Some(rules.clone().unwrap_or_else(extensions::default_rules)),
            ..Default::default()
        };
        let state_for_run = state.clone();
        submit(
            state,
            caller,
            "import_extension",
            SessionRequestAction::ImportExtension,
            asked,
            async move {
                match extensions::import(&state_for_run, None, path, Pace::Scheduled).await? {
                    Some(Event::ExtensionImported { extension, .. }) => {
                        added(&state_for_run, &extension, rules, "Imported").await
                    }
                    _ => bail!("the package was not imported"),
                }
            },
        )
        .await
    })
}

pub(in crate::mcp) fn install_extension_update<'a>(
    state: &'a Arc<AppState>,
    caller: &'a Session,
    arguments: &'a Map<String, Value>,
) -> CallFuture<'a> {
    Box::pin(async move {
        let package = state
            .store
            .require_extension(required_str(arguments, "extension")?)?;
        require_updatable(state, &package)?;
        let (state_for_run, id, before) = (
            state.clone(),
            package.id.clone(),
            package.current_version.clone(),
        );
        submit(
            state,
            caller,
            "install_extension_update",
            SessionRequestAction::InstallExtensionUpdate,
            asked_of(&package),
            async move {
                match extensions::install_update(&state_for_run, None, id.clone(), Pace::Scheduled)
                    .await?
                {
                    Some(Event::ExtensionInstalled { extension, .. }) => {
                        let note = if extension.current_version == before {
                            format!(
                                "The package `{id}` is up to date already; nothing was changed."
                            )
                        } else {
                            format!(
                                "Updated the package `{id}` to {}. {NEW_SESSIONS_ONLY}",
                                extension
                                    .version
                                    .as_deref()
                                    .unwrap_or("the version offered")
                            )
                        };
                        Ok(json!({
                            "extension": package_now(&state_for_run, &id)?,
                            "note": note,
                        }))
                    }
                    _ => bail!("the package was not updated"),
                }
            },
        )
        .await
    })
}

pub(in crate::mcp) fn set_extension_auto_update<'a>(
    state: &'a Arc<AppState>,
    caller: &'a Session,
    arguments: &'a Map<String, Value>,
) -> CallFuture<'a> {
    Box::pin(async move {
        let package = state
            .store
            .require_extension(required_str(arguments, "extension")?)?;
        let auto_update = arguments
            .get("auto_update")
            .and_then(Value::as_bool)
            .ok_or_else(|| anyhow!("`auto_update` is required, `true` or `false`"))?;
        if auto_update {
            require_updatable(state, &package)?;
        }
        let asked = ExtensionAsked {
            auto_update: Some(auto_update),
            ..asked_of(&package)
        };
        let (state_for_run, id) = (state.clone(), package.id.clone());
        submit(
            state,
            caller,
            "set_extension_auto_update",
            SessionRequestAction::SetExtensionAutoUpdate,
            asked,
            async move {
                extensions::set_auto_update(&state_for_run, id.clone(), auto_update).await?;
                Ok(json!({
                    "extension": id,
                    "auto_update": auto_update,
                    "note": format!(
                        "Turned the automatic updates of the package `{id}` {}.",
                        if auto_update { "on" } else { "off" }
                    ),
                }))
            },
        )
        .await
    })
}

pub(in crate::mcp) fn set_extension_enabled<'a>(
    state: &'a Arc<AppState>,
    caller: &'a Session,
    arguments: &'a Map<String, Value>,
) -> CallFuture<'a> {
    Box::pin(async move {
        let package = state
            .store
            .require_extension(required_str(arguments, "extension")?)?;
        let enabled = arguments
            .get("enabled")
            .and_then(Value::as_bool)
            .ok_or_else(|| anyhow!("`enabled` is required, `true` or `false`"))?;
        let skill = optional_text(arguments, "skill")?;
        let server = optional_text(arguments, "server")?;
        let part = extensions::plugin_part(skill.clone(), server.clone())?;
        match &part {
            Some((PluginPart::Skill, name)) => {
                extensions::require_toggleable_skill(&package, name, enabled)?
            }
            Some((PluginPart::Server, name)) => {
                extensions::require_toggleable_server(&package, name, enabled)?
            }
            None => {}
        }
        let asked = ExtensionAsked {
            enabled: Some(enabled),
            skill: skill.clone(),
            server: server.clone(),
            ..asked_of(&package)
        };
        let (state_for_run, id) = (state.clone(), package.id.clone());
        submit(
            state,
            caller,
            "set_extension_enabled",
            SessionRequestAction::SetExtensionEnabled,
            asked,
            async move {
                let what = match &part {
                    Some((PluginPart::Skill, skill)) => {
                        format!("the skill `{skill}` of the plugin `{id}`")
                    }
                    Some((PluginPart::Server, server)) => {
                        format!("the MCP server `{server}` of the plugin `{id}`")
                    }
                    None => format!("the package `{id}`"),
                };
                extensions::set_enabled(&state_for_run, id.clone(), part, enabled).await?;
                Ok(json!({
                    "extension": id,
                    "skill": skill,
                    "server": server,
                    "enabled": enabled,
                    "note": format!(
                        "Turned {what} {}. {NEW_SESSIONS_ONLY}",
                        if enabled { "on" } else { "off" }
                    ),
                }))
            },
        )
        .await
    })
}

pub(in crate::mcp) fn delete_extension<'a>(
    state: &'a Arc<AppState>,
    caller: &'a Session,
    arguments: &'a Map<String, Value>,
) -> CallFuture<'a> {
    Box::pin(async move {
        let package = state
            .store
            .require_extension(required_str(arguments, "extension")?)?;
        extensions::refuse_deleting_built_in(&package)?;
        let (state_for_run, id) = (state.clone(), package.id.clone());
        submit(
            state,
            caller,
            "delete_extension",
            SessionRequestAction::DeleteExtension,
            asked_of(&package),
            async move {
                extensions::delete(&state_for_run, id.clone()).await?;
                Ok(json!({
                    "deleted": id,
                    "note": format!(
                        "Deleted the package `{id}` with its rules and stored versions. \
                         {NEW_SESSIONS_ONLY}"
                    ),
                }))
            },
        )
        .await
    })
}

pub(in crate::mcp) fn set_extension_rules<'a>(
    state: &'a Arc<AppState>,
    caller: &'a Session,
    arguments: &'a Map<String, Value>,
) -> CallFuture<'a> {
    Box::pin(async move {
        let package = state
            .store
            .require_extension(required_str(arguments, "extension")?)?;
        let rules = rules_argument(
            state,
            arguments
                .get("rules")
                .ok_or_else(|| anyhow!("`rules` is required; an empty list gives it none"))?,
        )?;
        let asked = ExtensionAsked {
            rules: Some(rules.clone()),
            ..asked_of(&package)
        };
        let (state_for_run, id) = (state.clone(), package.id.clone());
        submit(
            state,
            caller,
            "set_extension_rules",
            SessionRequestAction::SetExtensionRules,
            asked,
            async move {
                let stored = match extension_rules::set(&state_for_run, None, id.clone(), rules, None)
                    .await?
                {
                    Some(Event::ExtensionRules { rules, .. }) => rules,
                    _ => bail!("the rules were not set"),
                };
                let note = if stored.is_empty() {
                    format!("The package `{id}` now has no rule and reaches no session. {NEW_SESSIONS_ONLY}")
                } else {
                    format!("Set the rules of the package `{id}`. {NEW_SESSIONS_ONLY}")
                };
                Ok(json!({ "extension": id, "rules": stored, "note": note }))
            },
        )
        .await
    })
}

#[cfg(test)]
mod tests;
