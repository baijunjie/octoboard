//! Each case was put to Grok Build 1.0.92 with a plugin of its own, whose agent then started or not
//! (`docs/agent-cli-reference.md`, "Agents").

use super::*;
use crate::adapter::tests::{spec_fixture, SpecFixture};

struct World {
    fixture: SpecFixture,
    claude: PathBuf,
    farm: PathBuf,
}

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

impl World {
    /// The plugin `kit`, installed and turned on in the user's settings.
    fn new() -> Self {
        let mut fixture = spec_fixture();
        let home = fixture.scratch.join("user");
        let world = Self {
            claude: home.join(".claude"),
            farm: fixture.scratch.join("farm"),
            fixture: {
                let home = home.to_string_lossy().into_owned();
                fixture.shell_env.insert("HOME".to_string(), home);
                fixture
            },
        };
        world.manifest(r#"{"name": "kit"}"#);
        world.install(&[("kit@one", &world.dir())]);
        world.turn(r#"{"kit@one": true}"#);
        world
    }

    fn dir(&self) -> PathBuf {
        self.claude.join("plugins/cache/one/kit/1.0.0")
    }

    fn manifest(&self, text: &str) {
        write(&self.dir().join(".claude-plugin/plugin.json"), text);
    }

    fn install(&self, plugins: &[(&str, &Path)]) {
        let mut entries = serde_json::Map::new();
        for (key, dir) in plugins {
            let entry = serde_json::json!({ "scope": "user", "installPath": dir });
            let list = entries.entry(*key).or_insert_with(|| Value::Array(vec![]));
            list.as_array_mut().unwrap().push(entry);
        }
        let text = serde_json::json!({ "version": 2, "plugins": entries }).to_string();
        write(&self.claude.join("plugins/installed_plugins.json"), &text);
    }

    fn turn(&self, enabled: &str) {
        let text = format!(r#"{{"enabledPlugins": {enabled}}}"#);
        write(&self.claude.join("settings.json"), &text);
    }

    fn loads_with(&self, config: &str) -> bool {
        let document = config.parse().unwrap();
        let file = self.dir().join("agents/a.md");
        let rules = PluginRules::of(&self.fixture.spec(), &document);
        ClaudePlugins::of(&rules, &self.claude, &self.farm, &document).loads("kit", &file)
    }

    fn loads(&self) -> bool {
        self.loads_with("")
    }
}

#[test]
fn a_plugin_the_users_settings_turn_on_is_loaded_under_its_keys_name() {
    let world = World::new();
    assert!(world.loads());
    world.manifest(r#"{"name": "called-otherwise"}"#);
    assert!(world.loads());
    world.manifest(r#"{"version": "1"}"#);
    assert!(!world.loads());
}

#[test]
fn false_under_any_key_of_the_name_wins() {
    let world = World::new();
    world.turn(r#"{"kit@one": true, "kit@two": false}"#);
    assert!(!world.loads());
    assert!(world.loads_with("[plugins]\nenabled = [\"kit\"]"));
    world.turn("{}");
    assert!(!world.loads());
}

/// The project's settings turn a plugin on in Claude Code alone.
#[test]
fn the_projects_settings_do_not_count() {
    let world = World::new();
    world.turn("{}");
    for file in ["settings.json", "settings.local.json"] {
        write(
            &world.fixture.cwd.join(".claude").join(file),
            r#"{"enabledPlugins": {"kit@one": true}}"#,
        );
    }
    assert!(!world.loads());
}

#[test]
fn once_imported_only_groks_own_list_counts() {
    let world = World::new();
    let imported = "[claude_compat]\nimported = true\n";
    assert!(!world.loads_with(imported));
    assert!(world.loads_with(&format!("{imported}[plugins]\nenabled = [\"kit\"]")));
    // Its full id there is not its name.
    assert!(!world.loads_with(&format!("{imported}[plugins]\nenabled = [\"kit@one\"]")));
}

#[test]
fn a_plugin_installed_twice_is_not_sure() {
    let world = World::new();
    let other = world.claude.join("plugins/cache/two/kit/1.0.0");
    world.install(&[("kit@one", &world.dir()), ("kit@one", &other)]);
    assert!(!world.loads());
    world.install(&[("kit@one", &world.dir()), ("kit@two", &other)]);
    assert!(!world.loads());
    world.install(&[("kit@one", &other)]);
    assert!(!world.loads());
}

/// One of the name in the Grok home takes its place, by its directory's name or its manifest's.
#[test]
fn a_plugin_of_the_name_in_the_grok_home_takes_its_place() {
    for (path, text) in [
        ("plugins/kit/plugin.json", "{}"),
        ("plugins/other/plugin.json", r#"{"name": "kit"}"#),
        (
            "installed-plugins/registry.json",
            r#"{"repos": {"kit": {"path": "/x"}}}"#,
        ),
    ] {
        let world = World::new();
        write(&world.farm.join("plugins/unrelated/plugin.json"), "{}");
        assert!(world.loads());
        write(&world.farm.join(path), text);
        assert!(!world.loads(), "{path}");
    }
}

#[test]
fn a_project_that_may_have_plugins_leaves_none_sure() {
    for (path, text) in [
        (".claude/plugins/any/plugin.json", "{}"),
        (".grok/plugins/any/plugin.json", "{}"),
        (".claude/settings.json", r#"{"extraKnownMarketplaces": {}}"#),
    ] {
        let world = World::new();
        write(&world.fixture.cwd.join(path), text);
        assert!(!world.loads(), "{path}");
    }
    let world = World::new();
    let config = world.fixture.cwd.join(".grok/config.toml");
    for text in [
        "[plugins]\nenabled = [\"kit\"]\npaths = [\"tools/kit\"]\ndisabled = [\"other\"]",
        "[plugins]\ndisabled = [\"kit\"]\nnot = = toml",
    ] {
        write(&config, text);
        assert!(world.loads(), "{text}");
    }
    std::fs::write(&config, [0xff, 0xfe]).unwrap();
    assert!(!world.loads(), "unreadable");
    std::fs::remove_file(&config).unwrap();
    let theirs = world.fixture.scratch.join("theirs.toml");
    write(&theirs, "");
    crate::hostfs::alias(&theirs, &config, false).unwrap();
    assert!(!world.loads());
    let world = World::new();
    let outside = world.fixture.scratch.join("out");
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::create_dir_all(world.fixture.cwd.join(".claude")).unwrap();
    crate::hostfs::alias(&outside, &world.fixture.cwd.join(".claude/plugins"), true).unwrap();
    assert!(!world.loads());
}
