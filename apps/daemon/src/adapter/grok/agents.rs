//! The agents a launch gives Grok Build beside its own: Claude Code's while its `claude_compatibility`
//! is on, Codex's while `codex_compatibility` is, and those of the extension library's plugins always.
//!
//! Grok reads the first and the last by itself, from their own files, so most need no file here: what
//! the session's `config.toml` says of an agent's name is laid over its definition (1.0.92, measured:
//! `docs/agent-cli-reference.md`, "Agents"). `[subagents.models]` gives it a model, and a
//! `[subagents.roles.<name>]` a capability mode, an effort and a text put before its instructions, which
//! says what Grok does not hold it to. A plugin's agent goes by `<plugin>:<agent>` in both. An entry the
//! user has made for a name stays as it is, and so does a role the user or the project keeps in a file,
//! which one in `config.toml` would take the place of.
//!
//! What Grok cannot start is written for it, as a plugin of the session's own home: [`CLAUDE_PLUGIN`]
//! for an agent of Claude Code's format whose file Grok does not find for sure
//! ([`agent_places`](super::agent_places), [`agent_plugins`](super::agent_plugins)) or does not load
//! ([`agent_files`](super::agent_files)), whose name is not its file's, or whose name another file or an
//! agent built in has before it ([`agent_decision`](super::agent_decision)), and [`CODEX_PLUGIN`] for
//! every agent of Codex's, whose files Grok does not read. There an agent takes no name of another
//! place's, being `<plugin>:<name>`, and `/` or `:` cannot be part of it. The name Grok lists for a file
//! it cannot start the agent by is turned off, unless another agent goes by it.
//!
//! `GROK_CLAUDE_AGENTS_ENABLED` does not keep Grok from reading `.claude/agents`: with Claude
//! compatibility off those agents are there all the same, and nothing here touches them.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use toml_edit::{value, DocumentMut, Item, Table};

use super::agent_decision::{decide, Candidate, Seat};
use super::agent_models::Models;
use super::agent_places::{claude_dir_name, is_same_dir, Places, Roles, AGENTS_DIR};
use super::agent_plugins::ClaudePlugins;
use super::compatibility_consumer::{table_in, table_of};
use super::extensions::{append, own_directory, PLUGINS_DIR};
use super::plugin_rules::PluginRules;
use super::{agent_files, agent_tools};
use crate::adapter::agent_choice::Chosen;
use crate::adapter::files::{read_regular_text, LARGE_FILE_LIMIT};
use crate::adapter::skills::{front_matter_string, FRONT_MATTER_LIMIT};
use crate::adapter::{
    default_account_dir, snapshot_home, AgentDefinition, ConfigLevel, LaunchSpec,
};
use crate::extensions::launch::{plugin_manifest, PluginDir};
use crate::extensions::outcome::{GivenExtensions, UnmatchedModel};
use crate::protocol::{system_words, AgentId, ItemSource, SkipReason, SkippedItem};
use crate::session_tools::role::spawned_agent_description;

/// The plugins holding the agents written here.
pub(super) const CLAUDE_PLUGIN: &str = "claude-compat";
pub(super) const CODEX_PLUGIN: &str = "codex-compat";

/// The directory, in the session's scratch directory, of the texts put before agents' instructions.
const TEXTS_DIR: &str = "octoboard-agents";

/// The longest name of an agent written here, in bytes: a file is named after it.
const NAME_LIMIT: usize = 200;

/// What a launch gives Grok of the agents found for it.
#[derive(Default)]
pub(super) struct Given {
    /// The plugins added to `[plugins] enabled`.
    pub plugins: Vec<String>,
    /// Agents of Codex's are among them.
    pub of_codex: bool,
    pub outcome: GivenExtensions,
}

/// Gives the agents found for the launch of `spec` to the session whose home is `farm` and whose
/// configuration copy is `config`, copied from `source_home` (see the module's text).
/// `library` is the extension library's plugins that are linked there and not turned off.
pub(super) fn give(
    spec: &LaunchSpec<'_>,
    farm: &Path,
    config: &Path,
    source_home: &Path,
    library: &[PluginDir],
) -> Given {
    let mut given = Given::default();
    let found = |source: AgentId| {
        let source = spec.compatibility_source(source);
        source.map_or_else(Vec::new, |source| {
            source.extensions(spec.shell_env, spec.cwd).agents
        })
    };
    let mut of_compatibility = found(AgentId::CLAUDE);
    // The library's first, whose plugins take the place of Claude Code's of their names.
    let mut of_library = Vec::new();
    if let Some(format) = crate::adapter::provider(AgentId::CLAUDE).compatibility_source() {
        for plugin in library {
            of_library.extend(format.plugin_agents(plugin));
        }
    }
    let codexs = found(AgentId::CODEX);
    if of_library.is_empty() && of_compatibility.is_empty() && codexs.is_empty() {
        return given;
    }

    let document = read_regular_text(config, LARGE_FILE_LIMIT)
        .map_err(|err| err.to_string())
        .and_then(|text| text.parse::<DocumentMut>().map_err(|err| err.to_string()));
    let mut document = match document {
        Ok(document) => document,
        Err(err) => {
            tracing::warn!(path = %config.display(), %err, "could not read the Grok configuration copy; no agent is given");
            // Grok refuses to start with such a file, so naming these is for a version that would.
            for agent in codexs {
                given.skip(agent.skipped(SkipReason::NotPrepared));
            }
            return given;
        }
    };

    // A plugin the user has turned off in Grok is not to come back by way of Claude Code.
    let rules = PluginRules::of(spec, &document);
    of_compatibility.retain(|agent| {
        !matches!(&agent.origin, ConfigLevel::Plugin(plugin) if rules.turn_off(plugin, &agent.file))
    });

    let configured_model = string_at(&document, &["models", "default"]);
    let models = Models::of(spec, source_home, configured_model);
    // Whether the agents Claude Code has are where Grok looks for them.
    let read_by_grok = snapshot_home(spec.shell_env).join(claude_dir_name());
    let claude_home = default_account_dir(AgentId::CLAUDE, spec.shell_env);
    let in_place = is_same_dir(&claude_home, &read_by_grok);
    let places = Places::of(spec, source_home, &read_by_grok);
    let roles = Roles::of(spec, source_home);
    let claude_plugins = if in_place {
        ClaudePlugins::of(&rules, &read_by_grok, farm, &document)
    } else {
        ClaudePlugins::default()
    };
    let seat = |agent: &AgentDefinition, is_librarys: bool| {
        let stem = agent.file.file_stem().and_then(|stem| stem.to_str());
        let Some(stem) = stem.map(str::to_string) else {
            return Seat::Nowhere;
        };
        match &agent.origin {
            ConfigLevel::Plugin(plugin) | ConfigLevel::LibraryPlugin { name: plugin, .. } => {
                let is_loaded = if is_librarys {
                    !rules.may_replace(plugin)
                } else {
                    claude_plugins.loads(plugin, &agent.file)
                };
                if is_loaded && agent.file.parent().is_some_and(is_plugins_agent_dir) {
                    Seat::Plugin(format!("{plugin}:{stem}"))
                } else {
                    Seat::Nowhere
                }
            }
            ConfigLevel::User if !in_place => Seat::Nowhere,
            _ => places
                .find(agent)
                .map_or(Seat::Nowhere, |at| Seat::Dir { at, stem }),
        }
    };
    let librarys = of_library.iter().map(|agent| (agent, true));
    let candidates: Vec<Candidate<'_>> = librarys
        .chain(of_compatibility.iter().map(|agent| (agent, false)))
        .map(|(agent, is_librarys)| Candidate {
            agent,
            seat: seat(agent, is_librarys),
            starts: agent.not_read.is_none()
                && agent_tools::starts_with_its_tools(agent)
                && read_regular_text(&agent.file, FRONT_MATTER_LIMIT)
                    .is_ok_and(|text| agent_files::loads(&text)),
        })
        .collect();
    let decided = decide(&candidates, &places.names(), roles.unknown, |name| {
        is_turned_off(&document, name)
    });
    for item in decided.skipped {
        given.skip(item);
    }
    let claudes = decided.to_write.into_iter();
    let mut to_write: Vec<_> = claudes.map(|agent| (CLAUDE_PLUGIN, agent)).collect();
    let mut codex_names: HashMap<&str, ItemSource> = HashMap::new();
    for agent in &codexs {
        if let Some(why) = agent.not_read {
            given.skip(agent.skipped(why.into()));
        } else if let Some(first) = codex_names.get(agent.name.trim()) {
            let repeated = agent.skipped(SkipReason::NameRepeated);
            given.skip(repeated.beside(Some(first.clone())));
        } else {
            codex_names.insert(agent.name.trim(), agent.told_source());
            to_write.push((CODEX_PLUGIN, agent));
        }
    }

    let texts = Texts::new(spec);
    for agent in decided.laid_over {
        let chosen = lay_over(&mut document, agent, spec, &models, &roles, &texts);
        given.note(agent, chosen);
    }
    let written = write_plugins(
        &document, farm, spec, &models, &roles, &to_write, &mut given,
    );
    for name in decided.hidden {
        // Only once it is there under its other name.
        if written.contains(&(CLAUDE_PLUGIN, name.to_string())) {
            set_new(&mut document, "toggle", name, value(false));
        }
    }
    given.of_codex = written.iter().any(|(plugin, _)| *plugin == CODEX_PLUGIN);
    let plugins: Vec<String> = [CLAUDE_PLUGIN, CODEX_PLUGIN]
        .into_iter()
        .filter(|plugin| written.iter().any(|(of, _)| of == plugin))
        .map(str::to_string)
        .collect();
    given.plugins = append(&mut document, "plugins", "enabled", &plugins);

    let saved = crate::hostfs::replace::replace_beside(
        config,
        document.to_string().as_bytes(),
        crate::hostfs::replace::Permissions::Private,
    );
    if let Err(err) = saved {
        tracing::warn!(path = %config.display(), %err, "could not write the agents into the Grok configuration copy; none is given");
        given.plugins.clear();
        given.of_codex = false;
        given.outcome.on_starters_model.clear();
        for (plugin, agent) in &to_write {
            if written.contains(&(*plugin, agent.name.clone())) {
                given.skip(agent.skipped(SkipReason::NotPrepared));
            }
        }
    }
    given
}

impl Given {
    fn skip(&mut self, item: SkippedItem) {
        self.outcome.skipped.push(item);
    }

    /// Notes the model an agent asks for where none was matched to it.
    fn note(&mut self, agent: &AgentDefinition, chosen: Chosen) {
        if let Some(model) = chosen.unmatched {
            self.outcome.on_starters_model.push(UnmatchedModel {
                agent: agent.name.clone(),
                model,
            });
        }
    }
}

/// Whether `dir` is one a plugin's agents lie in: the plugin's `agents`, or where its manifest names
/// others, a directory it names in a list. A file named there Grok does not load.
fn is_plugins_agent_dir(dir: &Path) -> bool {
    for root in dir.ancestors().skip(1) {
        let Some(manifest) = plugin_manifest(root) else {
            continue;
        };
        return match manifest.get(AGENTS_DIR) {
            None => is_same_dir(dir, &root.join(AGENTS_DIR)),
            Some(declared) => declared.as_array().is_some_and(|declared| {
                let mut declared = declared.iter().filter_map(|path| path.as_str());
                declared.any(|path| is_same_dir(dir, &root.join(path)))
            }),
        };
    }
    dir.ends_with(AGENTS_DIR)
}

/// The texts put before the instructions of agents Grok reads from their own files.
struct Texts<'a> {
    dir: PathBuf,
    spec: &'a LaunchSpec<'a>,
    written: std::cell::Cell<usize>,
}

impl<'a> Texts<'a> {
    fn new(spec: &'a LaunchSpec<'a>) -> Self {
        let dir = spec.scratch.join(TEXTS_DIR);
        // An earlier plan of this launch may have written others.
        if let Err(err) = crate::hostfs::remove_any(&dir) {
            tracing::warn!(path = %dir.display(), %err, "could not clear the directory of the agents' texts");
        }
        Self {
            dir,
            spec,
            written: std::cell::Cell::new(0),
        }
    }

    /// Writes what `agent` is told beside its own instructions, and says where.
    fn write(&self, agent: &AgentDefinition, limits: Option<String>) -> Option<PathBuf> {
        let file = self.dir.join(format!("{}.md", self.written.get()));
        let text = joined(&[limits.as_deref(), Some(&session_text(self.spec))]);
        let written = std::fs::create_dir_all(&self.dir).and_then(|()| std::fs::write(&file, text));
        if let Err(err) = written {
            tracing::warn!(agent = %agent.name, %err, "could not write what an agent is told of its limits");
            return None;
        }
        self.written.set(self.written.get() + 1);
        Some(file)
    }
}

/// What every agent the session starts is told of it: Grok gives them none of the session's rules.
fn session_text(spec: &LaunchSpec<'_>) -> String {
    spawned_agent_description(spec.kind, AgentId::GROK)
}

fn joined(parts: &[Option<&str>]) -> String {
    let parts: Vec<&str> = parts
        .iter()
        .flatten()
        .copied()
        .filter(|part| !part.is_empty())
        .collect();
    let mut text = parts.join("\n\n");
    text.push('\n');
    text
}

/// Lays over an agent Grok reads from its own file what the launch has to say of it.
fn lay_over(
    document: &mut DocumentMut,
    agent: &AgentDefinition,
    spec: &LaunchSpec<'_>,
    models: &Models,
    roles: &Roles,
    texts: &Texts<'_>,
) -> Chosen {
    let name = agent.name.as_str();
    let has_role = is_stated(document, "roles", name) || roles.get(name).is_some();
    let pinned = pinned_model(document, roles, name);
    let chosen = models.choose(agent, spec, pinned.as_deref());
    // A model of Grok's the definition names itself needs no entry.
    let asks_for_it = matches!(&agent.model, crate::adapter::RequestedModel::Unknown(named)
        if Some(named) == chosen.model.as_ref());
    if let Some(model) = chosen.model.as_deref().filter(|_| !asks_for_it) {
        set_new(document, "models", name, value(model));
    }
    if has_role {
        tracing::debug!(agent = %name, "the user or the project has a role of this agent's name, which stays");
        return chosen;
    }
    let held = agent_tools::from_its_file(agent);
    let mut role = Table::new();
    if let Some(mode) = held.mode {
        role["default_capability_mode"] = value(mode);
    }
    if let Some(effort) = chosen
        .effort
        .as_ref()
        .filter(|_| chosen.effort != agent.effort)
    {
        role["reasoning_effort"] = value(effort);
    }
    if let Some(file) = texts.write(agent, agent.limits(AgentId::GROK, held.upheld)) {
        role["prompt_file"] = value(file.to_string_lossy().as_ref());
    }
    set_new(document, "roles", name, Item::Table(role));
    chosen
}

/// Writes the agents of `to_write` into the plugins they go to, and returns those written, by plugin and
/// the name their definition has.
fn write_plugins(
    document: &DocumentMut,
    farm: &Path,
    spec: &LaunchSpec<'_>,
    models: &Models,
    roles: &Roles,
    to_write: &[(&'static str, &AgentDefinition)],
    given: &mut Given,
) -> HashSet<(&'static str, String)> {
    let mut written = HashSet::new();
    let mut taken: HashMap<(&str, String), ItemSource> = HashMap::new();
    let mut ready: HashMap<&str, std::io::Result<PathBuf>> = HashMap::new();
    for (plugin, agent) in to_write {
        let Some(name) = file_name(&agent.name) else {
            given.skip(agent.skipped(SkipReason::NameUnusable));
            continue;
        };
        // Two files whose names differ in case alone are one on some hosts.
        let place = (*plugin, name.to_lowercase());
        if let Some(first) = taken.get(&place) {
            let repeated = agent.skipped(SkipReason::NameRepeated);
            given.skip(repeated.beside(Some(first.clone())));
            continue;
        }
        let dir = ready
            .entry(plugin)
            .or_insert_with(|| new_plugin(&farm.join(PLUGINS_DIR), plugin));
        // The user may say of an agent here what they may of any.
        let key = format!("{plugin}:{name}");
        let pinned = pinned_model(document, roles, &key);
        let chosen = models.choose(agent, spec, pinned.as_deref());
        let result = match dir {
            Ok(dir) => std::fs::write(
                dir.join(format!("{name}.md")),
                agent_file(&name, agent, &chosen, spec),
            ),
            Err(err) => Err(std::io::Error::new(err.kind(), err.to_string())),
        };
        if let Err(err) = result {
            tracing::warn!(agent = %agent.name, %err, "could not write an agent for Grok");
            let item = agent.skipped(SkipReason::NotPrepared);
            given.skip(item.saying(system_words(&err)));
            continue;
        }
        taken.insert(place, agent.told_source());
        given.note(agent, chosen);
        written.insert((*plugin, agent.name.clone()));
    }
    written
}

/// Makes the plugin `name` in the session's `plugins`, and returns its directory of agents. One of the
/// user's of that name stays, and the agents are then not given.
fn new_plugin(plugins: &Path, name: &str) -> std::io::Result<PathBuf> {
    own_directory(plugins)?;
    let dir = plugins.join(name);
    std::fs::create_dir(&dir)?;
    std::fs::create_dir(dir.join(".claude-plugin"))?;
    let manifest = serde_json::json!({ "name": name, "version": env!("CARGO_PKG_VERSION") });
    std::fs::write(dir.join(".claude-plugin/plugin.json"), manifest.to_string())?;
    let agents = dir.join(AGENTS_DIR);
    std::fs::create_dir(&agents)?;
    Ok(agents)
}

/// The name an agent goes by in a plugin written here, which its file has to bear: its own, the parts of
/// a plugin's agent joined by `-`; `None` where no file can bear it on every host.
fn file_name(name: &str) -> Option<String> {
    let name = name.trim().replace(':', "-");
    let fits = !name.is_empty()
        && name.len() <= NAME_LIMIT
        && !name.starts_with(['.', '-'])
        && !name.ends_with('.')
        && !name.contains(|c: char| c.is_control() || "/\\*?\"<>|".contains(c));
    fits.then_some(name)
}

/// An agent in the format Grok shares with Claude Code, by the fields Grok reads.
fn agent_file(
    name: &str,
    agent: &AgentDefinition,
    chosen: &Chosen,
    spec: &LaunchSpec<'_>,
) -> String {
    let held = agent_tools::written(agent);
    let mut text = String::from("---\n");
    let mut set = |key: &str, value: &str| text.push_str(&format!("{key}: {value}\n"));
    let list = |items: Vec<&str>| {
        let items: Vec<String> = items.into_iter().map(front_matter_string).collect();
        format!("[{}]", items.join(", "))
    };
    set("name", &front_matter_string(name));
    // Grok drops an agent without one.
    let description = Some(agent.description.as_str()).filter(|text| !text.trim().is_empty());
    let named = format!("The agent {name}.");
    set(
        "description",
        &front_matter_string(description.unwrap_or(&named)),
    );
    if let Some(model) = &chosen.model {
        set("model", &front_matter_string(model));
    }
    if let Some(effort) = &chosen.effort {
        set("effort", effort);
    }
    if let Some(mode) = held.mode {
        set("capabilityMode", mode);
    }
    if let Some(tools) = &held.tools {
        set("tools", &list(tools.iter().map(String::as_str).collect()));
    }
    if !held.disallowed.is_empty() {
        set("disallowedTools", &list(held.disallowed));
    }
    text.push_str("---\n\n");
    let limits = agent.limits(AgentId::GROK, held.upheld);
    text.push_str(&joined(&[
        Some(&agent.instructions),
        limits.as_deref(),
        Some(&session_text(spec)),
    ]));
    text
}

/// The table `[subagents.<table>]`, made where absent; `None` where either is something else.
fn subagents<'a>(document: &'a mut DocumentMut, table: &str) -> Option<&'a mut Table> {
    table_in(table_of(document, "subagents")?, table)
}

/// Sets `key` of `[subagents.<table>]` where the user has not.
fn set_new(document: &mut DocumentMut, table: &str, key: &str, item: Item) {
    if let Some(table) = subagents(document, table) {
        table.entry(key).or_insert(item);
    }
}

pub(super) fn item_at<'a>(document: &'a DocumentMut, path: &[&str]) -> Option<&'a Item> {
    let mut item = document.as_item();
    for key in path {
        item = item.as_table_like()?.get(key)?;
    }
    Some(item)
}

fn string_at(document: &DocumentMut, path: &[&str]) -> Option<String> {
    item_at(document, path)?.as_str().map(str::to_string)
}

/// The model the user or the project gives the agent `name`, by a role of the name, of which one in the
/// configuration takes the place of a file's, or by a pin.
fn pinned_model(document: &DocumentMut, roles: &Roles, name: &str) -> Option<String> {
    let of_role = if is_stated(document, "roles", name) {
        string_at(document, &["subagents", "roles", name, "model"])
    } else {
        roles.get(name).flatten().map(str::to_string)
    };
    of_role.or_else(|| string_at(document, &["subagents", "models", name]))
}

fn is_stated(document: &DocumentMut, table: &str, key: &str) -> bool {
    item_at(document, &["subagents", table, key]).is_some()
}

fn is_turned_off(document: &DocumentMut, name: &str) -> bool {
    item_at(document, &["subagents", "toggle", name]).and_then(Item::as_bool) == Some(false)
}

#[cfg(test)]
mod tests;
