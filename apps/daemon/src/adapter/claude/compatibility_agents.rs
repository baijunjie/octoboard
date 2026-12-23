//! The agents Claude Code would load, described for another agent (`FoundExtensions::agents` and
//! `CompatibilitySource::plugin_agents`).
//!
//! An agent is one Markdown file: its front matter names it and sets what it may do, its text is its
//! instructions. As Claude Code's documentation has it (2026-12): the `agents/` of the user's
//! configuration and of the project's are searched at any depth, and an agent there goes by its
//! `name` alone; a file without one is no agent, and one without a `description`, or with a name that
//! starts with `-`, holds a `:` or is longer than 256 characters, is passed over. A plugin's go by the
//! plugin's name, the subdirectories of `agents/` and their own `name`, else the file's, joined by
//! `:`; the `agents` of its manifest, files or directories, takes the place of `agents/`, and a file it
//! names goes without subdirectories. Of one name the project's wins, the nearest first, then the
//! user's, then the plugins'. `hooks` and `permissionMode` count for no plugin's agent.
//!
//! Every agent is described, those of a name taken by an earlier one too: which wins is the order's to
//! say, and what becomes of the others the consumer's.

use std::io::ErrorKind;
use std::path::Path;

use super::compatibility_files::{stem, FileWalk};
use super::places::{walk_budget, Place, Places};
use crate::adapter::files::read_text_of_owner;
use crate::adapter::skills::{front_matter, sets_hooks, Budget, FRONT_MATTER_LIMIT};
use crate::adapter::{
    AgentDefinition, ConfigLevel, Hindrance, ModelTier, NamedTool, RequestedModel, ToolKind,
};
use crate::extensions::launch::{plugin_manifest, with_plugin_root, PluginDir};
use crate::protocol::AgentId;

/// Where agents lie in a configuration directory and in a plugin, and the manifest field naming other
/// places.
const AGENTS: &str = "agents";

/// The longest name Claude Code takes.
pub(super) const NAME_LIMIT: usize = 256;

/// The agents Claude Code would have of `places`, those that win first.
pub(super) fn found(places: &Places, budget: &mut Budget) -> Vec<AgentDefinition> {
    let mut places: Vec<&Place> = places.places.iter().collect();
    // The places come as skills are taken, the user's first; an agent of the project's wins. Stable,
    // so the nearest of the project's and the plugins' order stay.
    places.sort_by_key(|place| match place.level {
        ConfigLevel::Project => 0,
        ConfigLevel::User => 1,
        ConfigLevel::Plugin(_) | ConfigLevel::LibraryPlugin { .. } => 2,
    });
    let mut walk = Walk::new(budget);
    for place in places {
        match &place.level {
            ConfigLevel::Plugin(name) => walk.plugin(name, &place.root, &place.level),
            _ => walk.level(place),
        }
    }
    walk.found
}

/// The agents of a plugin of the extension library, none of whose links is followed out of it.
pub(super) fn of_plugin(plugin: &PluginDir) -> Vec<AgentDefinition> {
    let mut budget = walk_budget();
    let mut walk = Walk::new(&mut budget);
    let level = ConfigLevel::of_library(plugin);
    walk.plugin(&plugin.name, &plugin.dir, &level);
    if walk.files.spent() {
        tracing::warn!(plugin = %plugin.name, "looking for a plugin's agents stopped at its limit");
    }
    walk.found
}

/// One search, across places.
struct Walk<'a> {
    files: FileWalk<'a>,
    found: Vec<AgentDefinition>,
}

impl<'a> Walk<'a> {
    fn new(budget: &'a mut Budget) -> Self {
        Self {
            files: FileWalk::new(budget),
            found: Vec::new(),
        }
    }

    /// Tells of the file or directory at `path`, which is not read for `why`, as `name`.
    fn not_read(&mut self, name: String, path: &Path, level: &ConfigLevel, why: Hindrance) {
        self.found.push(AgentDefinition {
            name,
            not_read: Some(why),
            ..parse("", path, level.clone()).definition
        });
    }

    /// The agents of the user's configuration or the project's.
    fn level(&mut self, place: &Place) {
        let markdown = self
            .files
            .markdown_in(&place.root.join(AGENTS), Some(place));
        for dir in markdown.outside {
            let name = stem(&dir.path);
            self.not_read(name, &dir.path, &place.level, Hindrance::OutsideProject);
        }
        for file in markdown.files {
            if place.leads_out(&file.path) {
                let name = stem(&file.path);
                self.not_read(name, &file.path, &place.level, Hindrance::OutsideProject);
                continue;
            }
            if self.files.first_seen(&file.path).is_none() {
                continue;
            }
            match read_text_of_owner(&file.path, place.owner.as_deref(), FRONT_MATTER_LIMIT) {
                Ok(text) => {
                    let agent = parse(&text, &file.path, place.level.clone());
                    let Some(name) = agent.name.filter(|name| is_name(name)) else {
                        tracing::debug!(path = %file.path.display(), "a file without a name an agent can have is no agent");
                        continue;
                    };
                    let Some(description) = agent.description else {
                        tracing::debug!(path = %file.path.display(), "an agent without a description is passed over");
                        continue;
                    };
                    self.found.push(AgentDefinition {
                        name,
                        description,
                        ..agent.definition
                    });
                }
                Err(err) if err.kind() == ErrorKind::NotFound => {
                    tracing::debug!(path = %file.path.display(), "a link to no file is no agent");
                }
                Err(err) => {
                    tracing::warn!(path = %file.path.display(), %err, "could not read a Claude Code agent");
                    let name = stem(&file.path);
                    self.not_read(name, &file.path, &place.level, Hindrance::Unreadable);
                }
            }
        }
    }

    /// The agents of the plugin `plugin` at `dir`, found at `level`; of the library's, only files that
    /// lie in it.
    fn plugin(&mut self, plugin: &str, dir: &Path, level: &ConfigLevel) {
        let confined = matches!(level, ConfigLevel::LibraryPlugin { .. });
        let declared = plugin_manifest(dir).and_then(|manifest| manifest.get(AGENTS).cloned());
        let files = match declared {
            Some(serde_json::Value::String(path)) => self.files.declared(dir, &[path]),
            Some(serde_json::Value::Array(paths)) => {
                let paths: Vec<String> = paths
                    .iter()
                    .filter_map(|path| path.as_str().map(str::to_string))
                    .collect();
                self.files.declared(dir, &paths)
            }
            _ => self.files.markdown_in(&dir.join(AGENTS), None).files,
        };
        let root = crate::hostfs::canonical(dir).unwrap_or_else(|_| dir.to_path_buf());
        for file in files {
            let Some(real) = self.files.first_seen(&file.path) else {
                continue;
            };
            if confined && !real.starts_with(&root) {
                tracing::warn!(path = %file.path.display(), "an agent of a plugin leads out of it; it is left out");
                continue;
            }
            let named = |own: String| {
                let mut name = vec![plugin.to_string()];
                name.extend(file.below.iter().cloned());
                name.push(own);
                name.join(":")
            };
            let text = match read_text_of_owner(&file.path, None, FRONT_MATTER_LIMIT) {
                Ok(text) => text,
                Err(err) if err.kind() == ErrorKind::NotFound => {
                    tracing::debug!(path = %file.path.display(), "a link to no file is no agent of a plugin");
                    continue;
                }
                Err(err) => {
                    tracing::warn!(path = %file.path.display(), %err, "could not read a plugin's agent");
                    let name = named(stem(&file.path));
                    self.not_read(name, &file.path, level, Hindrance::Unreadable);
                    continue;
                }
            };
            let agent = parse(&text, &file.path, level.clone());
            let name = named(agent.name.unwrap_or_else(|| stem(&file.path)));
            self.found.push(AgentDefinition {
                description: agent
                    .description
                    .unwrap_or_else(|| format!("The agent {name} of the plugin {plugin}.")),
                name,
                instructions: with_plugin_root(
                    &agent.definition.instructions,
                    &dir.to_string_lossy(),
                ),
                read_only: false,
                own_hooks: false,
                ..agent.definition
            });
        }
    }
}

fn is_name(name: &str) -> bool {
    !name.starts_with('-') && !name.contains(':') && name.chars().count() <= NAME_LIMIT
}

/// What a file says, its name and description as far as it states them.
struct Parsed {
    name: Option<String>,
    description: Option<String>,
    /// With an empty name and description.
    definition: AgentDefinition,
}

fn parse(text: &str, file: &Path, origin: ConfigLevel) -> Parsed {
    let (entries, body) = front_matter(text).unwrap_or((Vec::new(), text));
    let mut parsed = Parsed {
        name: None,
        description: None,
        definition: AgentDefinition {
            name: String::new(),
            description: String::new(),
            instructions: body.trim().to_string(),
            model: RequestedModel::Inherited,
            effort: None,
            allowed_tools: None,
            disallowed_tools: Vec::new(),
            read_only: false,
            no_commands: false,
            own_limits: Vec::new(),
            own_hooks: false,
            skills: Vec::new(),
            origin,
            source: AgentId::CLAUDE,
            file: file.to_path_buf(),
            not_read: None,
        },
    };
    let agent = &mut parsed.definition;
    for entry in entries {
        let stated = || Some(entry.text()).filter(|value| !value.is_empty());
        match entry.key {
            "name" => parsed.name = stated(),
            "description" => parsed.description = stated(),
            "model" => agent.model = stated().map_or(RequestedModel::Inherited, requested),
            "effort" => agent.effort = stated().map(|effort| effort.to_ascii_lowercase()),
            // `tools: []` allows none, a bare `tools:` says nothing.
            "tools" => {
                agent.allowed_tools = stated()
                    .map(|_| entry.list())
                    .filter(|tools| !tools.iter().any(|tool| tool == "*"));
            }
            // An entry with a specifier (`Bash(git push *)`) takes the whole tool away.
            "disallowedTools" => {
                agent.disallowed_tools = entry
                    .list()
                    .iter()
                    .filter_map(|tool| tool.split('(').next())
                    .map(|tool| tool.trim().to_string())
                    .collect();
            }
            "permissionMode" => agent.read_only = entry.text() == "plan",
            "hooks" => agent.own_hooks = sets_hooks(&entry.text()),
            "skills" => agent.skills = entry.list(),
            _ => {}
        }
    }
    parsed
}

/// The model `named` asks for: `inherit`, an alias (`opus`, `opus[1m]`), or a full id, which holds its
/// tier's name (`claude-opus-…`, a cloud provider's id of one).
fn requested(named: String) -> RequestedModel {
    if named.eq_ignore_ascii_case("inherit") {
        return RequestedModel::Inherited;
    }
    let tier = named
        .split(|c: char| !c.is_ascii_alphanumeric())
        .find_map(|part| {
            [
                ("haiku", ModelTier::Light),
                ("sonnet", ModelTier::Everyday),
                ("opus", ModelTier::Strong),
                ("fable", ModelTier::Strongest),
            ]
            .into_iter()
            .find(|(name, _)| part.eq_ignore_ascii_case(name))
        });
    match tier {
        Some((_, tier)) => RequestedModel::Tier { tier, named },
        None => RequestedModel::Unknown(named),
    }
}

/// What Claude Code's tool `name` does. One with a specifier (`Bash(git *)`) stands for a part of the
/// tool.
pub(super) fn tool(name: &str) -> Option<NamedTool> {
    let (name, specifier) = match name.split_once('(') {
        Some((name, _)) => (name.trim(), true),
        None => (name.trim(), false),
    };
    let kind = match name {
        "Read" | "NotebookRead" => ToolKind::Read,
        "Glob" | "LS" => ToolKind::FindFiles,
        "Grep" => ToolKind::SearchFiles,
        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" => ToolKind::Edit,
        "Bash" | "PowerShell" => ToolKind::Command,
        "WebFetch" => ToolKind::FetchPage,
        "WebSearch" => ToolKind::SearchWeb,
        "Agent" | "Task" => ToolKind::StartAgent,
        "Skill" => ToolKind::Skill,
        "TodoWrite" => ToolKind::TaskList,
        _ => {
            let rest = name.strip_prefix("mcp__")?;
            let (server, tool) = rest.split_once("__").unwrap_or((rest, "*"));
            // Some servers, or some tools of one, by a pattern are of no kind here.
            if server.is_empty() || server.contains('*') || (tool != "*" && tool.contains('*')) {
                return None;
            }
            ToolKind::Mcp {
                server: server.to_string(),
                tool: (tool != "*" && !tool.is_empty()).then(|| tool.to_string()),
            }
        }
    };
    Some(NamedTool {
        kind,
        whole: !specifier && !name.starts_with("Notebook"),
    })
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::path::PathBuf;

    use super::*;
    use crate::test_support::ScratchDir;

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    struct World {
        scratch: ScratchDir,
        env: HashMap<String, String>,
        project: PathBuf,
    }

    fn world(name: &str) -> World {
        let scratch = ScratchDir::new(name);
        let project = scratch.join("home/project");
        std::fs::create_dir_all(project.join(".git")).unwrap();
        let home = scratch.join("home").to_string_lossy().into_owned();
        World {
            env: HashMap::from([("HOME".to_string(), home)]),
            scratch,
            project,
        }
    }

    impl World {
        fn user(&self, path: &str) -> PathBuf {
            self.scratch.join("home/.claude").join(path)
        }

        fn own(&self, path: &str) -> PathBuf {
            self.project.join(".claude").join(path)
        }

        /// Installs and enables the plugin `name`, and says where it lies.
        fn install(&self, name: &str) -> PathBuf {
            let dir = self.user("cache").join(name);
            std::fs::create_dir_all(&dir).unwrap();
            let entry = serde_json::json!([{"scope": "user", "installPath": dir}]);
            let key = format!("{name}@m");
            write(
                &self.user("plugins/installed_plugins.json"),
                &serde_json::json!({"version": 2, "plugins": {&key: entry}}).to_string(),
            );
            write(
                &self.user("settings.json"),
                &serde_json::json!({"enabledPlugins": {&key: true}}).to_string(),
            );
            dir
        }

        fn found(&self) -> Vec<AgentDefinition> {
            let places = Places::of_default_account(&self.env, &self.project);
            found(&places, &mut walk_budget())
        }

        fn names(&self) -> Vec<(String, ConfigLevel)> {
            self.found()
                .into_iter()
                .map(|agent| (agent.name, agent.origin))
                .collect()
        }
    }

    fn agent(name: &str) -> String {
        format!("---\nname: {name}\ndescription: Does {name}.\n---\nBe {name}.\n")
    }

    fn parsed(front: &str) -> AgentDefinition {
        let text = format!("---\n{front}\n---\n");
        parse(&text, Path::new("a.md"), ConfigLevel::User).definition
    }

    /// The project's agents come first, the nearest directory's before a farther one's, then the
    /// user's, then the plugins', at any depth, and one whose name is taken is described too.
    #[test]
    fn agents_come_in_the_order_that_decides_between_two_of_a_name() {
        let w = world("claude-agents-order");
        let deep = w.project.join("sub");
        write(&w.user("agents/a.md"), &agent("shared"));
        write(&w.user("agents/team/b.md"), &agent("mine"));
        write(&w.own("agents/x.md"), &agent("shared"));
        write(&deep.join(".claude/agents/x.md"), &agent("shared"));
        let kit = w.install("kit");
        write(&kit.join("agents/review/security.md"), "Look for holes.");
        write(&kit.join("agents/audit.md"), &agent("auditor"));
        let places = Places::of_default_account(&w.env, &deep);
        let found = found(&places, &mut walk_budget());
        let seen: Vec<_> = found
            .iter()
            .map(|agent| (agent.name.as_str(), agent.file.clone()))
            .collect();
        let project = crate::hostfs::canonical(&w.project).unwrap();
        assert_eq!(
            seen,
            [
                ("shared", project.join("sub/.claude/agents/x.md")),
                ("shared", project.join(".claude/agents/x.md")),
                ("shared", w.user("agents/a.md")),
                ("mine", w.user("agents/team/b.md")),
                ("kit:auditor", kit.join("agents/audit.md")),
                ("kit:review:security", kit.join("agents/review/security.md")),
            ]
        );
        assert_eq!(found[0].instructions, "Be shared.");
        assert_eq!(found[5].instructions, "Look for holes.");
        assert!(!found[5].description.is_empty());
    }

    /// A file Claude Code takes for no agent is none here.
    #[test]
    fn files_without_a_usable_name_and_description_are_no_agents() {
        let w = world("claude-agents-none");
        write(&w.user("agents/README.md"), "# Our agents\n");
        write(&w.user("agents/nameless.md"), "---\ndescription: D\n---\n");
        write(&w.user("agents/undescribed.md"), "---\nname: a\n---\n");
        write(&w.user("agents/colon.md"), &agent("a:b"));
        write(&w.user("agents/dash.md"), &agent("-a"));
        write(&w.user("agents/notes.txt"), &agent("text"));
        write(&w.user("agents/good.md"), &agent("good"));
        assert_eq!(w.names(), [("good".to_string(), ConfigLevel::User)]);
    }

    /// The model comes with its tier, whether an alias or a full id names it.
    #[test]
    fn a_model_is_read_by_the_tier_in_its_name() {
        let tier = |model: &str| match requested(model.to_string()) {
            RequestedModel::Tier { tier, named } => {
                assert_eq!(named, model);
                Some(tier)
            }
            RequestedModel::Inherited => None,
            RequestedModel::Unknown(named) => panic!("{named} has no tier"),
        };
        assert_eq!(tier("haiku"), Some(ModelTier::Light));
        assert_eq!(tier("claude-sonnet-5-6"), Some(ModelTier::Everyday));
        assert_eq!(tier("opus[1m]"), Some(ModelTier::Strong));
        assert_eq!(
            tier("us.anthropic.claude-fable-5-2-v1:0"),
            Some(ModelTier::Strongest)
        );
        assert_eq!(tier("inherit"), None);
        assert_eq!(parsed("name: a").model, RequestedModel::Inherited);
        assert_eq!(
            parsed("model: gpt-9").model,
            RequestedModel::Unknown("gpt-9".to_string())
        );
    }

    /// Tools and skills are read from every form a list is written in.
    #[test]
    fn restrictions_are_read_from_every_form_of_list() {
        let tools = |front: &str| parsed(front).allowed_tools;
        let list = |items: &[&str]| Some(items.iter().map(|it| it.to_string()).collect::<Vec<_>>());
        assert_eq!(
            tools("tools: Read, Bash(a, b), Grep"),
            list(&["Read", "Bash(a, b)", "Grep"])
        );
        assert_eq!(tools("tools: [\"Read\", Grep]"), list(&["Read", "Grep"]));
        assert_eq!(tools("tools:\n  - Read\n  - Grep"), list(&["Read", "Grep"]));
        assert_eq!(
            tools("tools:\n- Read\n- Grep\nmodel: opus"),
            list(&["Read", "Grep"])
        );
        assert_eq!(tools("tools: []"), list(&[]));
        assert_eq!(tools("tools: \"*\""), None);
        assert_eq!(tools("tools:"), None);
        let agent = parsed(
            "disallowedTools: Write, Bash(git push *)\npermissionMode: plan\nskills:\n  - lint\n\
             effort: High\nhooks:\n  PreToolUse:\n    - matcher: Bash",
        );
        assert_eq!(agent.disallowed_tools, ["Write", "Bash"]);
        assert!(agent.read_only && agent.own_hooks);
        assert_eq!(agent.skills, ["lint"]);
        assert_eq!(agent.effort.as_deref(), Some("high"));
    }

    /// The manifest's `agents` takes the place of the directory, its files go without subdirectories,
    /// and nothing outside the plugin is read; the fields a plugin's agent may not set do not count.
    #[test]
    fn a_librarys_plugin_gives_the_agents_its_manifest_names() {
        let scratch = ScratchDir::new("claude-agents-library");
        let dir = scratch.join("kit");
        write(
            &dir.join(".claude-plugin/plugin.json"),
            r#"{"name": "kit", "agents": ["./custom/deep/one.md", "./more", "../out.md"]}"#,
        );
        write(&dir.join("agents/unlisted.md"), &agent("unlisted"));
        write(
            &dir.join("custom/deep/one.md"),
            "---\ndescription: One.\npermissionMode: plan\nhooks: {a: b}\n---\nRun ${CLAUDE_PLUGIN_ROOT}/x.\n",
        );
        write(&dir.join("more/in/two.md"), &agent("second"));
        write(&scratch.join("out.md"), &agent("out"));
        let plugin = PluginDir {
            name: "kit".to_string(),
            package: "kit-package".to_string(),
            dir: dir.clone(),
        };
        let found = of_plugin(&plugin);
        let names: Vec<_> = found.iter().map(|agent| agent.name.as_str()).collect();
        assert_eq!(names, ["kit:one", "kit:in:second"]);
        assert_eq!(found[0].instructions, format!("Run {}/x.", dir.display()));
        assert!(!found[0].read_only && !found[0].own_hooks);
    }

    /// A link out of the project is told of and not read; a plugin of the library's leading out of
    /// itself is passed over; a link back up ends the search nowhere.
    #[cfg(unix)]
    #[test]
    fn links_are_followed_only_as_far_as_their_owner_reaches() {
        let w = world("claude-agents-links");
        let outside = w.scratch.join("outside.md");
        write(&outside, &agent("outside"));
        write(&w.own("agents/in.md"), &agent("in"));
        std::os::unix::fs::symlink(&outside, w.own("agents/linked.md")).unwrap();
        std::os::unix::fs::symlink(w.own("agents"), w.own("agents/loop")).unwrap();
        let found = w.found();
        let seen: Vec<_> = found
            .iter()
            .map(|agent| (agent.name.as_str(), agent.not_read))
            .collect();
        let leads_out = Some(Hindrance::OutsideProject);
        assert_eq!(seen, [("in", None), ("linked", leads_out)]);
        assert!(found[1].instructions.is_empty());

        let dir = w.scratch.join("kit");
        std::fs::create_dir_all(dir.join("agents")).unwrap();
        std::os::unix::fs::symlink(&outside, dir.join("agents/a.md")).unwrap();
        let (name, package) = ("kit".to_string(), "kit".to_string());
        assert!(of_plugin(&PluginDir { name, package, dir }).is_empty());
    }

    /// A file that is too large or no text is told of by its own name, a plugin's as the plugin's
    /// agents are named; one that is no agent is not.
    #[test]
    fn a_file_that_cannot_be_read_is_told_of() {
        let w = world("claude-agents-unreadable");
        let large = "x".repeat(FRONT_MATTER_LIMIT + 1);
        write(&w.own("agents/large.md"), &large);
        write(&w.own("agents/notes.md"), "Notes.");
        std::fs::create_dir_all(w.user("agents")).unwrap();
        std::fs::write(w.user("agents/binary.md"), b"\xff\xfe").unwrap();
        let dir = w.install("kit");
        write(&dir.join("agents/in/large.md"), &large);
        // A link to no file is passed over.
        #[cfg(unix)]
        for agents in [w.own("agents"), w.user("agents"), dir.join("agents")] {
            std::os::unix::fs::symlink("gone.md", agents.join("broken.md")).unwrap();
        }
        let unreadable = Some(Hindrance::Unreadable);
        let found = w.found();
        let seen: Vec<_> = found
            .iter()
            .map(|agent| (agent.name.as_str(), agent.not_read))
            .collect();
        let expected = ["large", "binary", "kit:in:large"].map(|name| (name, unreadable));
        assert_eq!(seen, expected);

        let (name, package) = ("kit".to_string(), "kit".to_string());
        let found = of_plugin(&PluginDir { name, package, dir });
        assert_eq!(found.len(), 1);
        assert_eq!(
            (found[0].name.as_str(), found[0].not_read),
            ("kit:in:large", unreadable)
        );
    }

    /// A tool is told by what it does; one with a specifier, or for one format, stands for a part.
    #[test]
    fn a_tool_has_a_kind_the_agents_have_in_common() {
        let kind = |name: &str| tool(name).map(|tool| (tool.kind, tool.whole));
        assert_eq!(kind("Write"), Some((ToolKind::Edit, true)));
        assert_eq!(kind("Bash(git *)"), Some((ToolKind::Command, false)));
        assert_eq!(kind("NotebookEdit"), Some((ToolKind::Edit, false)));
        let mcp = |server: &str, tool: Option<&str>| {
            let server = server.to_string();
            let tool = tool.map(str::to_string);
            Some((ToolKind::Mcp { server, tool }, true))
        };
        assert_eq!(kind("mcp__docs"), mcp("docs", None));
        assert_eq!(kind("mcp__docs__*"), mcp("docs", None));
        assert_eq!(kind("mcp__docs__find_all"), mcp("docs", Some("find_all")));
        for other in ["mcp__*", "mcp__docs__get_*", "mcp__", "BashOutput", ""] {
            assert_eq!(kind(other), None, "{other}");
        }
    }
}
