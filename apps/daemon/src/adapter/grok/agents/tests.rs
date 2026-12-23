//! The agents a launch gives Grok, as its plan leaves them in the session's home. How Grok Build
//! 1.0.92 takes each was measured with the CLI (`docs/agent-cli-reference.md`, "Agents").

use super::super::tests::{plan_isolated, with_default_home};
use super::super::writeback_tests::session_config;
use super::*;
use crate::adapter::tests::{spec_fixture, SpecFixture};
use crate::adapter::LaunchPlan;
use crate::extensions::launch::LaunchPlugin;
use crate::providers::{ProviderSettings, SettingValue};

const CACHE: &str = include_str!("../../../../testdata/grok_models_cache.json");

struct World {
    fixture: SpecFixture,
    home: PathBuf,
    grok: PathBuf,
}

/// What a launch left, read as Grok reads it.
struct Launched {
    plan: LaunchPlan,
    config: toml::Table,
    farm: PathBuf,
}

impl World {
    /// Both switches on and every kind of model mapped to the newest Grok, but Haiku to the fast one.
    fn new() -> Self {
        let mut world = Self::with(&["claude_compatibility", "codex_compatibility"]);
        std::fs::write(world.grok.join("models_cache.json"), CACHE).unwrap();
        world.fixture.settings = settings(
            &["claude_compatibility", "codex_compatibility"],
            &[
                ("agent_model_haiku", "fast"),
                ("agent_model_opus", "newest"),
                ("agent_model_sol", "newest"),
            ],
        );
        world
    }

    fn with(switches: &[&str]) -> Self {
        let mut fixture = spec_fixture();
        let grok = with_default_home(&mut fixture);
        let home = fixture.scratch.join("home");
        std::fs::create_dir_all(&home).unwrap();
        fixture
            .shell_env
            .insert("HOME".to_string(), home.to_string_lossy().into_owned());
        fixture.settings = settings(switches, &[]);
        fixture.compatibility_sources =
            crate::adapter::compatibility_sources_of(AgentId::GROK, &fixture.settings);
        Self {
            fixture,
            home,
            grok,
        }
    }

    fn agent(&self, path: &str, front: &str) {
        write(
            &self.home.join(".claude/agents").join(path),
            &format!("---\n{front}\n---\nThe body.\n"),
        );
    }

    fn codexs(&self, name: &str, more: &str) {
        write(
            &self.home.join(format!(".codex/agents/{name}.toml")),
            &format!("name = \"{name}\"\ndescription = \"D.\"\ndeveloper_instructions = \"Do it.\"\n{more}\n"),
        );
    }

    fn config(&self, text: &str) {
        write(&self.grok.join("config.toml"), text);
    }

    fn launch(&self) -> Launched {
        let plan = plan_isolated(&self.fixture.spec()).expect("plan");
        let path = session_config(&plan);
        let config = std::fs::read_to_string(&path).unwrap().parse().unwrap();
        Launched {
            plan,
            config,
            farm: path.parent().unwrap().to_path_buf(),
        }
    }
}

impl Launched {
    /// `[subagents.<table>] <key>`.
    fn said(&self, table: &str, key: &str) -> Option<&toml::Value> {
        self.config.get("subagents")?.get(table)?.get(key)
    }

    fn prompt(&self, key: &str) -> String {
        let role = self.said("roles", key).expect("a role");
        std::fs::read_to_string(role["prompt_file"].as_str().unwrap()).unwrap()
    }

    /// The file written for an agent of one of the launch's own plugins.
    fn written(&self, plugin: &str, name: &str) -> Option<String> {
        let file = format!("plugins/{plugin}/agents/{name}.md");
        std::fs::read_to_string(self.farm.join(file)).ok()
    }

    fn enabled(&self) -> Vec<&str> {
        let enabled = self.config.get("plugins").and_then(|it| it.get("enabled"));
        let enabled = enabled.and_then(toml::Value::as_array);
        enabled
            .into_iter()
            .flatten()
            .filter_map(toml::Value::as_str)
            .collect()
    }

    fn outcome(&self) -> GivenExtensions {
        self.plan.given.clone().unwrap_or_default()
    }

    fn skipped(&self) -> Vec<(String, SkipReason)> {
        let skipped = self.outcome().skipped;
        skipped
            .into_iter()
            .map(|item| (item.name, item.reason))
            .collect()
    }
}

fn settings(switches: &[&str], choices: &[(&str, &str)]) -> ProviderSettings {
    let switches = switches
        .iter()
        .map(|id| (id.to_string(), Some(SettingValue::Switch(true))));
    let choices = choices.iter().map(|(id, value)| {
        (
            id.to_string(),
            Some(SettingValue::Choice(value.to_string())),
        )
    });
    ProviderSettings::new(switches.chain(choices))
}

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn plugin(name: &str, dir: PathBuf) -> LaunchPlugin {
    LaunchPlugin {
        name: name.to_string(),
        plugin_name: name.to_string(),
        dir,
        omitted_skills: Vec::new(),
        mcp_servers: Default::default(),
        omitted_servers: Vec::new(),
        configured: Default::default(),
    }
}

/// An agent Grok starts from its own file is not written again: its name is pinned to the mapped
/// model, and a role of its name holds what Grok makes nothing of in the file.
#[test]
fn an_agent_grok_reads_itself_gets_a_pin_and_a_role() {
    let world = World::new();
    world.agent(
        "looker.md",
        "name: looker\ndescription: Looks.\nmodel: haiku\neffort: max\ntools: Read, Grep",
    );
    world.agent(
        "git.md",
        "name: git\ndescription: Commits.\nmodel: inherit\neffort: high\ntools: Read, Bash(git *)",
    );
    let launched = world.launch();
    let pin = launched.said("models", "looker").and_then(|it| it.as_str());
    assert_eq!(pin, Some("grok-4.7-build-fast"));
    let role = launched.said("roles", "looker").unwrap();
    assert_eq!(role["default_capability_mode"].as_str(), Some("read-only"));
    assert_eq!(role["reasoning_effort"].as_str(), Some("xhigh"));
    let told = launched.prompt("looker");
    assert!(told.contains("You were started by another agent"), "{told}");
    assert!(!told.contains("does not enforce"), "{told}");

    assert!(launched.said("models", "git").is_none());
    let role = launched.said("roles", "git").unwrap();
    assert_eq!(role["default_capability_mode"].as_str(), Some("execute"));
    assert!(role.get("reasoning_effort").is_none());
    assert!(launched.prompt("git").contains("`Bash(git *)`"));

    assert!(launched.enabled().is_empty());
    assert_eq!(launched.outcome(), GivenExtensions::default());
}

/// What the user's own configuration says of a name stays, and an agent it turns off is not given.
#[test]
fn the_users_own_word_on_an_agent_stays() {
    let world = World::new();
    for name in ["pinned", "cast", "off"] {
        world.agent(
            &format!("{name}.md"),
            &format!("name: {name}\ndescription: D.\nmodel: opus"),
        );
    }
    world.config(
        "[subagents.models]\npinned = \"grok-4.5\"\n[subagents.roles.cast]\nmodel = \"grok-4.6\"\n\
         [subagents.toggle]\noff = false\n",
    );
    let launched = world.launch();
    assert_eq!(
        launched.said("models", "pinned").unwrap().as_str(),
        Some("grok-4.5")
    );
    let cast = launched.said("roles", "cast").unwrap().as_table().unwrap();
    assert_eq!(cast.len(), 1);
    assert!(launched.said("models", "cast").is_none());
    assert!(launched.said("roles", "off").is_none());
    assert_eq!(launched.outcome(), GivenExtensions::default());
}

/// What Grok cannot start by itself is written into the session's own plugin, under a name of its own,
/// and the name Grok lists in vain is turned off.
#[test]
fn an_agent_grok_cannot_start_is_written_into_a_plugin() {
    let world = World::new();
    world.agent(
        "colon.md",
        "name: colon\ndescription: Use when: asked.\nmodel: opus\neffort: max\ntools: Read, Edit",
    );
    world.agent("file-name.md", "name: renamed\ndescription: D.");
    world.agent("deep/below.md", "name: below\ndescription: D.");
    world.agent("editor.md", "name: editor\ndescription: D.\ntools: Edit");
    let launched = world.launch();
    let text = launched.written(CLAUDE_PLUGIN, "colon").unwrap();
    for line in [
        "name: \"colon\"",
        "description: \"Use when: asked.\"",
        "model: \"grok-4.7\"",
        "effort: xhigh",
        "capabilityMode: read-write",
        "tools: [\"Read\", \"Edit\"]",
    ] {
        assert!(text.lines().any(|it| it == line), "{line} in {text}");
    }
    assert!(text.contains("The body.") && text.contains("You were started by another agent"));
    let editor = launched.written(CLAUDE_PLUGIN, "editor").unwrap();
    assert!(editor.contains("tools: [\"Edit\", \"Read\"]"), "{editor}");
    for name in ["renamed", "below"] {
        assert!(launched.written(CLAUDE_PLUGIN, name).is_some(), "{name}");
    }

    assert_eq!(launched.enabled(), [CLAUDE_PLUGIN]);
    let off = |name| launched.said("toggle", name).and_then(|it| it.as_bool());
    assert_eq!(off("colon"), Some(false));
    assert_eq!(off("editor"), Some(false));
    // Grok does not look below the directory, and so lists no such name.
    assert_eq!(off("below"), None);
    assert!(launched.said("roles", "colon").is_none());
}

/// A name that is another agent's file is that agent's in Grok, and is not turned off for the sake of
/// the one that states it.
#[test]
fn a_name_another_file_bears_is_not_turned_off() {
    let world = World::new();
    world.agent("one.md", "name: two\ndescription: States another's name.");
    world.agent("two.md", "name: three\ndescription: Bears that name.");
    let launched = world.launch();
    assert!(launched.written(CLAUDE_PLUGIN, "two").is_some());
    assert!(launched.written(CLAUDE_PLUGIN, "three").is_some());
    assert!(launched.said("toggle", "two").is_none());
}

/// An agent of the name of one Grok has, built in or the user's own, is given beside it.
#[test]
fn an_agent_of_a_name_grok_has_is_given_beside_it() {
    let world = World::new();
    world.agent("explore.md", "name: explore\ndescription: D.");
    world.agent("mine.md", "name: mine\ndescription: D.");
    write(
        &world.grok.join("agents/mine.md"),
        "---\nname: mine\ndescription: Grok's.\n---\n",
    );
    let launched = world.launch();
    for name in ["explore", "mine"] {
        assert!(launched.written(CLAUDE_PLUGIN, name).is_some(), "{name}");
        assert!(launched.said("toggle", name).is_none(), "{name}");
        assert!(launched.said("roles", name).is_none(), "{name}");
    }
}

/// Of the directories Grok looks in, the project's nearest wins a name, which is the agent the role is
/// of.
#[test]
fn a_projects_agent_wins_over_the_users() {
    let world = World::new();
    world.agent(
        "same.md",
        "name: same\ndescription: The user's.\nmodel: haiku",
    );
    write(
        &world.fixture.cwd.join(".claude/agents/same.md"),
        "---\nname: same\ndescription: The project's.\nmodel: opus\n---\nBody.\n",
    );
    let launched = world.launch();
    let pin = launched.said("models", "same").and_then(|it| it.as_str());
    assert_eq!(pin, Some("grok-4.7"));
    assert!(launched.enabled().is_empty());
}

/// Where Claude Code keeps its configuration elsewhere, Grok does not find the user's agents, and all
/// of them are written.
#[test]
fn agents_of_a_moved_claude_home_are_written() {
    let mut world = World::new();
    let moved = world.fixture.scratch.join("claude-elsewhere");
    write(
        &moved.join("agents/far.md"),
        "---\nname: far\ndescription: D.\n---\nBody.\n",
    );
    world.fixture.shell_env.insert(
        "CLAUDE_CONFIG_DIR".to_string(),
        moved.to_string_lossy().into_owned(),
    );
    let launched = world.launch();
    assert!(launched.written(CLAUDE_PLUGIN, "far").is_some());
    assert!(launched.said("toggle", "far").is_none());
}

/// Every agent of Codex's is written, with its limits held to as far as Grok can and in words beyond,
/// and the rules no longer send the session to Codex's files for them.
#[test]
fn codexs_agents_are_written_into_a_plugin_of_their_own() {
    let world = World::new();
    world.codexs(
        "reader",
        "model = \"gpt-6-sol\"\nmodel_reasoning_effort = \"low\"\nsandbox_mode = \"read-only\"",
    );
    let launched = world.launch();
    let text = launched.written(CODEX_PLUGIN, "reader").unwrap();
    for line in [
        "model: \"grok-4.7\"",
        "effort: low",
        "disallowedTools: [\"search_replace\", \"write\"]",
    ] {
        assert!(text.lines().any(|it| it == line), "{line} in {text}");
    }
    assert!(!text.contains("capabilityMode"), "{text}");
    assert!(text.contains("change no file and no other state"), "{text}");
    assert_eq!(launched.enabled(), [CODEX_PLUGIN]);
    let at = launched.plan.args.iter().position(|arg| arg == "--rules");
    let rules = &launched.plan.args[at.unwrap() + 1];
    assert!(rules.contains("# Codex compatibility"));
    assert!(!rules.contains("the TOML files at any depth"), "{rules}");
}

/// The agents of the extension library's plugins are Grok's to read whatever the switches say, by the
/// plugin's name; one whose file Grok does not load is written under both names.
#[test]
fn a_library_plugins_agents_are_laid_over_with_the_switches_off() {
    let mut world = World::with(&[]);
    std::fs::write(world.grok.join("models_cache.json"), CACHE).unwrap();
    world.fixture.settings = settings(&[], &[("agent_model_opus", "newest")]);
    let dir = world.fixture.scratch.join("library/kit");
    write(
        &dir.join(".claude-plugin/plugin.json"),
        r#"{"name": "kit"}"#,
    );
    write(
        &dir.join("agents/helper.md"),
        "---\nname: helper\ndescription: D.\nmodel: opus\ntools: Read\n---\nBody.\n",
    );
    write(
        &dir.join("agents/broken.md"),
        "---\nname: broken\ndescription: Use when: asked.\n---\nBody.\n",
    );
    write(
        &dir.join("agents/zz.md"),
        "---\nname: helper\ndescription: D.\n---\nBody.\n",
    );
    // A package named other than its manifest states: agents and Grok go by the manifest's name, the
    // user by the package's.
    world.fixture.extensions.plugins = vec![LaunchPlugin {
        name: "kit-package".to_string(),
        ..plugin("kit", dir)
    }];
    // Neither switch is on, so these are none of the launch's business.
    world.agent("own.md", "name: own\ndescription: D.\nmodel: opus");
    let launched = world.launch();
    let pin = launched
        .said("models", "kit:helper")
        .and_then(|it| it.as_str());
    assert_eq!(pin, Some("grok-4.7"));
    let role = launched.said("roles", "kit:helper").unwrap();
    assert_eq!(role["default_capability_mode"].as_str(), Some("read-only"));
    assert!(launched.written(CLAUDE_PLUGIN, "kit-broken").is_some());
    assert!(launched.said("roles", "own").is_none());
    assert!(launched.said("models", "own").is_none());
    let outcome = launched.outcome();
    let [repeated] = &outcome.skipped[..] else {
        panic!("one left out: {:?}", outcome.skipped)
    };
    assert_eq!(
        (repeated.name.as_str(), repeated.reason),
        ("kit:helper", SkipReason::NameRepeated)
    );
    let package = Some(crate::protocol::ItemSource::library(Some(
        "kit-package".to_string(),
    )));
    assert_eq!((&repeated.source, &repeated.kept), (&package, &package));
}

/// What could not be given, and what runs on another model than it asks for, is told.
#[test]
fn what_was_left_out_or_unmatched_is_told() {
    let world = World::new();
    world.agent("odd.md", "name: \"a/b\"\ndescription: D.");
    world.agent("other.md", "name: other\ndescription: D.\nmodel: gpt-6");
    world.codexs("Twice", "");
    world.codexs("twice2", "");
    write(
        &world.home.join(".codex/agents/z.toml"),
        "name = \"twice\"\ndescription = \"D.\"\ndeveloper_instructions = \"x\"\n",
    );
    let launched = world.launch();
    let skipped = launched.skipped();
    assert!(
        skipped.contains(&("a/b".to_string(), SkipReason::NameUnusable)),
        "{skipped:?}"
    );
    let repeated: Vec<_> = launched
        .outcome()
        .skipped
        .into_iter()
        .filter(|item| item.reason == SkipReason::NameRepeated)
        .collect();
    let names: Vec<_> = repeated
        .iter()
        .map(|item| item.name.to_lowercase())
        .collect();
    assert_eq!(names, ["twice"], "{skipped:?}");
    let codexs = Some(crate::protocol::ItemSource {
        place: crate::protocol::ItemPlace::User,
        agent: Some(AgentId::CODEX.label().to_string()),
        plugin: None,
    });
    for item in repeated {
        assert_eq!((&item.source, &item.kept), (&codexs, &codexs), "{item:?}");
    }
    assert_eq!(
        launched.outcome().on_starters_model,
        [UnmatchedModel {
            agent: "other".to_string(),
            model: "gpt-6".to_string()
        }]
    );
}

/// A plugin of the user's of the name stays as it is, and the agents are told as not given.
#[test]
fn a_plugin_of_the_users_of_the_name_is_not_written_into() {
    let world = World::new();
    write(&world.grok.join("plugins/codex-compat/mine.txt"), "mine");
    world.codexs("worker", "");
    // One name in another case, which would be one file with the first.
    write(
        &world.home.join(".codex/agents/z.toml"),
        "name = \"Worker\"\ndescription = \"D.\"\ndeveloper_instructions = \"x\"\n",
    );
    let launched = world.launch();
    assert!(launched.written(CODEX_PLUGIN, "worker").is_none());
    // Neither holds the name, as neither was written.
    assert_eq!(
        launched.skipped(),
        ["Worker", "worker"].map(|name| (name.to_string(), SkipReason::NotPrepared))
    );
    assert!(launched
        .outcome()
        .skipped
        .iter()
        .all(|it| it.kept.is_none()));
    assert!(launched.enabled().is_empty());
    assert!(!world.grok.join("plugins/codex-compat/agents").exists());
}

/// Whether a launch left the agent `name` to its own file, laid over, or wrote it.
fn is_laid_over(launched: &Launched, name: &str, written_as: &str) -> bool {
    let is_written = launched.written(CLAUDE_PLUGIN, written_as).is_some();
    let is_laid_over = launched.said("roles", name).is_some();
    assert_ne!(is_written, is_laid_over, "{name}");
    is_laid_over
}

/// A directory of agents that a link leads out of the project is Grok's to follow, not an agent that was
/// left out; since it may hold any name, the user's agents are given under names of their own.
#[test]
fn a_projects_agents_directory_that_leads_out_is_not_reported() {
    for dir in [".claude", ".grok"] {
        let world = World::new();
        world.agent("mine.md", "name: mine\ndescription: D.");
        let outside = world.fixture.scratch.join("outside");
        write(&outside.join("mine.md"), "---\nname: mine\n---\n");
        let at = world.fixture.cwd.join(dir);
        std::fs::create_dir_all(&at).unwrap();
        crate::hostfs::alias(&outside, &at.join("agents"), true).unwrap();
        let launched = world.launch();
        assert_eq!(launched.skipped(), [], "{dir}");
        assert!(!is_laid_over(&launched, "mine", "mine"));
        assert!(launched.said("toggle", "mine").is_none());
    }
}

/// The user's own Grok agents yield to a project's agent, but not to one of the user's.
#[test]
fn a_projects_agent_wins_over_the_users_grok_agents() {
    let world = World::new();
    let front = "---\nname: same\ndescription: D.\nmodel: opus\n---\nBody.\n";
    write(&world.grok.join("agents/same.md"), front);
    write(&world.home.join(".grok/agents/same.md"), front);
    let project = world.fixture.cwd.clone();
    write(&project.join(".claude/agents/same.md"), front);
    let launched = world.launch();
    assert!(is_laid_over(&launched, "same", "same"));
    // In one directory Grok's own comes first.
    write(&project.join(".grok/agents/same.md"), front);
    assert!(!is_laid_over(&world.launch(), "same", "same"));
}

/// A role kept in a file stays, its model included: one written here would take its place whole.
#[test]
fn a_role_kept_in_a_file_stays() {
    let world = World::new();
    for name in ["users", "projects", "bare"] {
        world.agent(
            &format!("{name}.md"),
            &format!("name: {name}\ndescription: D.\nmodel: opus"),
        );
    }
    let model = "model = \"grok-4.5\"\n";
    write(&world.grok.join("roles/users.toml"), model);
    let projects = world.fixture.cwd.join(".grok/roles");
    write(&projects.join("projects.toml"), model);
    write(&projects.join("bare.toml"), "reasoning_effort = \"low\"\n");
    let launched = world.launch();
    for name in ["users", "projects", "bare"] {
        assert!(launched.said("roles", name).is_none(), "{name}");
        assert!(launched.written(CLAUDE_PLUGIN, name).is_none(), "{name}");
    }
    assert!(launched.said("models", "users").is_none());
    assert!(launched.said("models", "projects").is_none());
    let pin = launched.said("models", "bare").and_then(|it| it.as_str());
    assert_eq!(pin, Some("grok-4.7"));
}

/// Below a directory of agents Grok does not look, so one there that a link leads out is told of.
#[test]
fn a_directory_below_the_agents_that_leads_out_is_reported() {
    let world = World::new();
    let outside = world.fixture.scratch.join("outside");
    write(&outside.join("one.md"), "---\nname: one\n---\n");
    let agents = world.fixture.cwd.join(".claude/agents");
    std::fs::create_dir_all(&agents).unwrap();
    crate::hostfs::alias(&outside, &agents.join("team"), true).unwrap();
    crate::hostfs::alias(&outside.join("one.md"), &agents.join("one.md"), false).unwrap();
    let skipped = world.launch().skipped();
    assert_eq!(skipped, [("team".to_string(), SkipReason::OutsideProject)]);
}

/// Installs the plugin `kit` for Claude Code, with the agent `helper`, and returns its directory.
fn install_kit(world: &World) -> PathBuf {
    let dir = world.home.join(".claude/plugins/cache/one/kit/1");
    write_kit(&dir);
    let installed =
        serde_json::json!({"plugins": {"kit@one": [{"scope": "user", "installPath": dir}]}});
    write(
        &world.home.join(".claude/plugins/installed_plugins.json"),
        &installed.to_string(),
    );
    dir
}

fn write_kit(dir: &Path) {
    write(
        &dir.join(".claude-plugin/plugin.json"),
        r#"{"name": "kit"}"#,
    );
    write(
        &dir.join("agents/helper.md"),
        "---\nname: helper\ndescription: D.\nmodel: opus\n---\nBody.\n",
    );
}

const KIT_ON: &str = r#"{"enabledPlugins": {"kit@one": true}}"#;

/// Of a plugin turned on in Claude Code, Grok reads the agents itself only where the user's settings
/// turn it on; else they are written.
#[test]
fn agents_of_a_plugin_only_claude_code_loads_are_written() {
    let world = World::new();
    install_kit(&world);
    let projects = world.fixture.cwd.join(".claude/settings.json");
    write(&projects, KIT_ON);
    let launched = world.launch();
    assert!(!is_laid_over(&launched, "kit:helper", "kit-helper"));
    write(&world.home.join(".claude/settings.json"), KIT_ON);
    let launched = world.launch();
    assert!(is_laid_over(&launched, "kit:helper", "kit-helper"));
}

/// The id Grok gives the user's plugin `name` in `dir`.
fn id_of(name: &str, dir: &Path) -> String {
    use sha2::{Digest, Sha256};
    let dir = crate::hostfs::canonical(dir).unwrap();
    let hash = format!("{:x}", Sha256::digest(dir.to_string_lossy().as_bytes()));
    format!("user/{}/{name}", &hash[..8])
}

/// A plugin turned off in Grok, by name or id, by the user or the project, gives no agents, whether it
/// is Claude Code's or the library's.
#[test]
fn a_plugin_turned_off_in_grok_does_not_come_back() {
    let is_given = |launched: &Launched| {
        launched.written(CLAUDE_PLUGIN, "kit-helper").is_some()
            || launched.said("roles", "kit:helper").is_some()
    };
    let off = |entry: &str| format!("[plugins]\ndisabled = [\"{entry}\"]\n");
    for is_librarys in [false, true] {
        let mut world = World::new();
        let dir = if is_librarys {
            let dir = world.fixture.scratch.join("library/kit");
            write_kit(&dir);
            world.fixture.extensions.plugins = vec![plugin("kit", dir.clone())];
            dir
        } else {
            write(&world.home.join(".claude/settings.json"), KIT_ON);
            install_kit(&world)
        };
        assert!(is_given(&world.launch()));
        world.config(&off("user/ffffffff/kit"));
        assert!(is_given(&world.launch()), "another plugin's id");
        for entry in ["kit".to_string(), id_of("kit", &dir)] {
            world.config(&off(&entry));
            let launched = world.launch();
            assert!(!is_given(&launched), "{entry}, {is_librarys}");
            assert_eq!(launched.skipped(), []);
        }
        world.config("");
        write(&world.fixture.cwd.join(".grok/config.toml"), &off("kit"));
        assert!(!is_given(&world.launch()), "the project's, {is_librarys}");
    }
}

/// A plugin the project keeps takes the place of the library's of its name, whose agents are then
/// written; one of another name changes nothing.
#[test]
fn a_projects_plugin_takes_the_place_of_the_librarys() {
    let mut world = World::with(&[]);
    let dir = world.fixture.scratch.join("library/kit");
    write_kit(&dir);
    // The project's plugin takes the manifest's name, whatever the package's.
    world.fixture.extensions.plugins = vec![LaunchPlugin {
        name: "kit-package".to_string(),
        ..plugin("kit", dir)
    }];
    let plugins = world.fixture.cwd.join(".claude/plugins");
    write(&plugins.join("else/plugin.json"), r#"{"name": "else"}"#);
    assert!(is_laid_over(&world.launch(), "kit:helper", "kit-helper"));
    write(&plugins.join("theirs/plugin.json"), r#"{"name": "kit"}"#);
    assert!(!is_laid_over(&world.launch(), "kit:helper", "kit-helper"));
}

/// A library plugin that was not linked, since the user or an earlier one has the name, is not Grok's,
/// and nothing is said of its agents.
#[test]
fn agents_of_a_library_plugin_that_was_not_linked_are_left_alone() {
    let mut world = World::with(&[]);
    let mut library = |place: &str, agent: &str| {
        let dir = world.fixture.scratch.join("library").join(place);
        write(
            &dir.join(".claude-plugin/plugin.json"),
            r#"{"name": "kit"}"#,
        );
        write(
            &dir.join(format!("agents/{agent}.md")),
            &format!("---\nname: {agent}\ndescription: D.\n---\nBody.\n"),
        );
        world.fixture.extensions.plugins.push(plugin("kit", dir));
    };
    library("first", "one");
    library("second", "two");
    let launched = world.launch();
    assert!(launched.said("roles", "kit:one").is_some());
    assert!(launched.said("roles", "kit:two").is_none());
    write(
        &world.grok.join("plugins/kit/plugin.json"),
        r#"{"name": "kit"}"#,
    );
    let launched = world.launch();
    assert!(launched.said("roles", "kit:one").is_none());
    assert!(launched.written(CLAUDE_PLUGIN, "kit-one").is_none());
}

/// Each switch gives the agents of its own source and none of the other's.
#[test]
fn each_switch_gives_only_its_own_agents() {
    for (switch, plugin, other) in [
        ("claude_compatibility", CLAUDE_PLUGIN, CODEX_PLUGIN),
        ("codex_compatibility", CODEX_PLUGIN, CLAUDE_PLUGIN),
    ] {
        let world = World::with(&[switch]);
        world.agent("claudes.md", "name: claudes\ndescription: Use when: asked.");
        world.agent("plain.md", "name: plain\ndescription: D.");
        world.codexs("codexs", "");
        let launched = world.launch();
        assert_eq!(launched.enabled(), [plugin], "{switch}");
        assert!(!launched.farm.join("plugins").join(other).exists());
        let is_claudes = plugin == CLAUDE_PLUGIN;
        assert_eq!(launched.written(plugin, "claudes").is_some(), is_claudes);
        assert_eq!(launched.written(plugin, "codexs").is_some(), !is_claudes);
        assert_eq!(launched.said("roles", "plain").is_some(), is_claudes);
        assert_eq!(launched.said("toggle", "claudes").is_some(), is_claudes);
        assert_eq!(launched.outcome(), GivenExtensions::default());
    }
}

/// The model the user's configuration gives a written agent, under the name Grok starts it by, stays:
/// the file states none of its own, and its effort is one that the user's model takes.
#[test]
fn the_users_model_for_a_written_agent_stays() {
    let world = World::new();
    world.agent(
        "colon.md",
        "name: colon\ndescription: Use when: asked.\nmodel: opus\neffort: max",
    );
    for name in ["pinned", "cast"] {
        world.codexs(
            name,
            "model = \"gpt-6-sol\"\nmodel_reasoning_effort = \"xhigh\"",
        );
    }
    world.config(
        "[subagents.models]\n\"codex-compat:pinned\" = \"grok-4.5\"\n\
         \"claude-compat:colon\" = \"grok-4.5\"\n\
         [subagents.roles.\"codex-compat:cast\"]\nmodel = \"grok-4.5\"\n",
    );
    let launched = world.launch();
    for (plugin, name) in [
        (CODEX_PLUGIN, "pinned"),
        (CODEX_PLUGIN, "cast"),
        (CLAUDE_PLUGIN, "colon"),
    ] {
        let text = launched.written(plugin, name).unwrap();
        assert!(!text.lines().any(|it| it.starts_with("model:")), "{text}");
        // grok-4.5 takes no effort above high.
        assert!(text.lines().any(|it| it == "effort: high"), "{text}");
    }
    for key in ["codex-compat:pinned", "claude-compat:colon"] {
        let pin = launched.said("models", key).and_then(|it| it.as_str());
        assert_eq!(pin, Some("grok-4.5"), "{key}");
    }
    let cast = launched.said("roles", "codex-compat:cast").unwrap();
    assert_eq!(cast.as_table().unwrap().len(), 1);
    assert_eq!(launched.outcome(), GivenExtensions::default());
}

/// The hooks and skills of an agent Grok reads from its own file are Grok's to see to; a written
/// agent is told of them.
#[test]
fn only_a_written_agent_is_told_of_its_hooks_and_skills() {
    let world = World::new();
    let asks = "skills:\n  - lint\nhooks:\n  PreToolUse:\n    - matcher: Bash";
    world.agent("own.md", &format!("name: own\ndescription: D.\n{asks}"));
    world.agent(
        "colon.md",
        &format!("name: colon\ndescription: Use when: asked.\n{asks}"),
    );
    let launched = world.launch();
    let written = launched.written(CLAUDE_PLUGIN, "colon").unwrap();
    let laid_over = launched.prompt("own");
    for told in ["sets hooks of Claude Code", "`lint`"] {
        assert!(written.contains(told), "{told} in {written}");
        assert!(!laid_over.contains(told), "{told} in {laid_over}");
    }
}

/// An agent of either source that cannot be read, and one whose model has no family, cost the session
/// no other agent: the first is named as left out, the second runs on its starter's model and is told.
#[test]
fn an_agent_that_cannot_be_used_costs_only_itself() {
    let world = World::new();
    world.agent("good.md", "name: good\ndescription: D.");
    world.codexs("worker", "model = \"o9\"");
    std::fs::write(
        world.home.join(".claude/agents/claudes-bytes.md"),
        [0xff, 0xfe],
    )
    .unwrap();
    std::fs::write(
        world.home.join(".codex/agents/codexs-bytes.toml"),
        [0xff, 0xfe],
    )
    .unwrap();
    let launched = world.launch();
    assert!(launched.said("roles", "good").is_some());
    let worker = launched.written(CODEX_PLUGIN, "worker").unwrap();
    assert!(
        !worker.lines().any(|it| it.starts_with("model:")),
        "{worker}"
    );
    let mut skipped = launched.skipped();
    skipped.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(
        skipped,
        ["claudes-bytes", "codexs-bytes"].map(|name| (name.to_string(), SkipReason::Unreadable))
    );
    assert_eq!(
        launched.outcome().on_starters_model,
        [UnmatchedModel {
            agent: "worker".to_string(),
            model: "o9".to_string()
        }]
    );
}
