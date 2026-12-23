use super::*;
use crate::adapter::tests::fixture_with_home;
use crate::extensions::launch::{LaunchPlugin, LaunchSkill};
use crate::protocol::AgentId;
use crate::test_support::ScratchDir;

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// The skills go to `[skills] paths` after the user's own, and each plugin is linked into the
/// home's `plugins/` under the name its manifest states, not its package's, and named so in
/// `[plugins] enabled` after the user's own. The
/// user's `plugins/` keeps its entries, reached through links from a directory of the session's,
/// and gets nothing added. Only the names added are returned.
#[test]
fn skills_and_plugins_are_given_through_the_sessions_home() {
    let library = ScratchDir::new("grok-extensions-give");
    let skill = library.join("lint/v-1");
    write(&skill.join("SKILL.md"), "---\nname: lint\n---\n");
    let plugin = library.join("tools/v-1");
    write(&plugin.join("plugin.json"), r#"{"name": "tools"}"#);
    let user_plugins = library.join("user-home/plugins");
    write(
        &user_plugins.join("theirs/plugin.json"),
        r#"{"name": "theirs"}"#,
    );

    let mut fixture = fixture_with_home(AgentId::GROK);
    fixture.extensions.skills = vec![LaunchSkill {
        plugin: None,
        name: "lint".to_string(),
        description: None,
        dir: skill.clone(),
    }];
    fixture.extensions.plugins = vec![
        LaunchPlugin {
            name: "tool-pack".to_string(),
            plugin_name: "tools".to_string(),
            dir: plugin.clone(),
            omitted_skills: Vec::new(),
            omitted_servers: Vec::new(),
            configured: Default::default(),
            mcp_servers: Default::default(),
        },
        LaunchPlugin {
            name: "theirs".to_string(),
            plugin_name: "theirs".to_string(),
            dir: plugin.clone(),
            omitted_skills: Vec::new(),
            omitted_servers: Vec::new(),
            configured: Default::default(),
            mcp_servers: Default::default(),
        },
    ];
    let farm = fixture.scratch.join("farm");
    std::fs::create_dir_all(&farm).unwrap();
    crate::hostfs::alias(&user_plugins, &farm.join(PLUGINS_DIR), true).unwrap();
    let config = farm.join("config.toml");
    write(
        &config,
        "[skills]\npaths = [\"/their/skills\"]\n\n[plugins]\nenabled = [\"theirs\"]\n",
    );

    let added = give(&fixture.spec(), &farm, &config);
    assert_eq!(added.enabled, ["tools"]);
    let given: Vec<&str> = added.plugins.iter().map(|plugin| &*plugin.name).collect();
    assert_eq!(given, ["tools"]);

    let document: toml::Table = std::fs::read_to_string(&config).unwrap().parse().unwrap();
    let skills_dir = fixture.scratch.join(SKILLS_DIR);
    assert_eq!(
        document["skills"]["paths"],
        toml::Value::Array(vec![
            "/their/skills".into(),
            skills_dir.to_string_lossy().as_ref().into()
        ])
    );
    assert_eq!(
        document["plugins"]["enabled"],
        toml::Value::Array(vec!["theirs".into(), "tools".into()])
    );
    assert!(skills_dir.join("lint/SKILL.md").is_file());

    let plugins = farm.join(PLUGINS_DIR);
    assert!(crate::platform::fs::read_alias(&plugins).unwrap().is_none());
    assert!(crate::hostfs::is_same_path(&plugins.join("tools"), &plugin));
    // The user's plugin of that name keeps its place, and their directory got nothing.
    assert!(crate::hostfs::is_same_path(
        &plugins.join("theirs"),
        &user_plugins.join("theirs")
    ));
    assert!(!user_plugins.join("tools").exists());
    assert!(!plugins.join("tool-pack").exists());
}

/// With nothing to give the copy is left as it is.
#[test]
fn nothing_to_give_leaves_the_copy_alone() {
    let fixture = fixture_with_home(AgentId::GROK);
    let farm = fixture.scratch.join("farm");
    let config = farm.join("config.toml");
    write(&config, "# the user's\n");
    let given = give(&fixture.spec(), &farm, &config);
    assert!(given.enabled.is_empty() && given.plugins.is_empty());
    assert_eq!(std::fs::read_to_string(&config).unwrap(), "# the user's\n");
    assert!(!farm.join(PLUGINS_DIR).exists());
}
