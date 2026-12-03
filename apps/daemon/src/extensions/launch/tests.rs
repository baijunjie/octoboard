use super::*;
use crate::test_support::ScratchDir;

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn package(kind: ExtensionKind, name: &str, dir: &Path) -> ResolvedExtension {
    ResolvedExtension {
        kind,
        name: name.to_string(),
        description: Some(format!("{name}, the package")),
        version_id: format!("{name}-v1"),
        dir: dir.to_path_buf(),
        disabled_skills: Vec::new(),
    }
}

/// A skill package is one skill, named and described by its front matter or else by its package;
/// a plugin is its directory, the name its manifest states, the skills under its `skills/`, and the
/// MCP servers its `.mcp.json` declares in the common format, its root put in where they name it.
#[test]
fn the_packages_content_is_gathered_for_a_launch() {
    let root = ScratchDir::new("extension-launch-gather");
    let skill = root.join("lint");
    write(&skill.join("SKILL.md"), "# no front matter\n");
    let plugin = root.join("tools");
    write(
        &plugin.join("skills/review/SKILL.md"),
        "---\nname: code-review\ndescription: Reviews a diff.\n---\n",
    );
    write(&plugin.join("skills/notes.md"), "not a skill");
    // The name the plugin's manifest states, which an agent names it by, beside its package's.
    write(
        &plugin.join(".claude-plugin/plugin.json"),
        r#"{"name": "tool-kit"}"#,
    );
    write(
        &plugin.join(".mcp.json"),
        r#"{"mcpServers": {
            "local": {"command": "${ANY_PLUGIN_ROOT}/bin/server", "args": ["--root", "${ANY_PLUGIN_ROOT}", "${HOME}"], "env": {"TOKEN": "${TOKEN}"}},
            "remote": {"type": "http", "url": "https://example.test/mcp", "headers": {"X-Key": "k"}},
            "odd": {"type": "websocket", "url": "ws://x"},
            "bad name": {"command": "x"}
        }}"#,
    );

    let gathered = LaunchExtensions::gather(&[
        package(ExtensionKind::Skill, "lint", &skill),
        package(ExtensionKind::Plugin, "tools", &plugin),
    ]);
    assert_eq!(
        gathered.skills,
        vec![
            LaunchSkill {
                name: "lint".to_string(),
                description: Some("lint, the package".to_string()),
                dir: skill.clone(),
            },
            LaunchSkill {
                name: "code-review".to_string(),
                description: Some("Reviews a diff.".to_string()),
                dir: plugin.join("skills/review"),
            },
        ]
    );
    assert_eq!(gathered.skills[0].skill_file(), skill.join("SKILL.md"));
    assert_eq!(
        gathered.plugins,
        vec![LaunchPlugin {
            name: "tools".to_string(),
            plugin_name: "tool-kit".to_string(),
            dir: plugin.clone(),
            omitted_skills: Vec::new(),
        }]
    );
    let root_text = plugin.to_string_lossy();
    assert_eq!(
        gathered.mcp_servers,
        BTreeMap::from([
            (
                "local".to_string(),
                json!({
                    "type": "stdio",
                    "command": format!("{root_text}/bin/server"),
                    "args": ["--root", root_text, "${HOME}"],
                    "env": {"TOKEN": "${TOKEN}"},
                })
            ),
            (
                "remote".to_string(),
                json!({"type": "http", "url": "https://example.test/mcp", "headers": {"X-Key": "k"}})
            ),
        ])
    );
}

/// A plugin's manifest may name the file of its servers, which must lie inside the plugin, or give
/// them itself; of two plugins declaring one name, the first's is kept.
#[test]
fn a_plugins_manifest_names_its_servers() {
    let root = ScratchDir::new("extension-launch-manifest");
    let first = root.join("first");
    write(
        &first.join("plugin.json"),
        r#"{"name": "first", "mcpServers": "./config/servers.json"}"#,
    );
    write(
        &first.join("config/servers.json"),
        r#"{"shared": {"command": "first"}}"#,
    );
    let second = root.join("second");
    write(
        &second.join("plugin.json"),
        r#"{"name": "second", "mcpServers": {"shared": {"command": "second"}, "own": {"command": "own"}}}"#,
    );
    let outside = root.join("outside");
    write(
        &outside.join("plugin.json"),
        r#"{"name": "outside", "mcpServers": "../first/config/servers.json"}"#,
    );

    let gathered = LaunchExtensions::gather(&[
        package(ExtensionKind::Plugin, "first", &first),
        package(ExtensionKind::Plugin, "second", &second),
        package(ExtensionKind::Plugin, "outside", &outside),
    ]);
    assert_eq!(
        gathered.mcp_servers.keys().collect::<Vec<_>>(),
        ["own", "shared"]
    );
    assert_eq!(gathered.mcp_servers["shared"]["command"], "first");
}

/// A broken package is left out, never failing the launch.
#[test]
fn a_package_that_cannot_be_read_is_left_out() {
    let root = ScratchDir::new("extension-launch-broken");
    let gathered =
        LaunchExtensions::gather(&[package(ExtensionKind::Skill, "gone", &root.join("gone"))]);
    assert!(gathered.skills.is_empty());
}

/// What a provider is given follows its declaration for each kind: native skills stay as
/// directories, fallback skills go into the index, and a kind it does not take is dropped. A
/// provider that loads plugins whole gets the plugins' skills and servers with the plugins alone.
#[test]
fn a_provider_is_given_what_it_declares() {
    let skill = LaunchSkill {
        name: "lint".to_string(),
        description: None,
        dir: PathBuf::from("/library/lint"),
    };
    let held = LaunchSkill {
        name: "review".to_string(),
        description: None,
        dir: PathBuf::from("/library/tools/skills/review"),
    };
    let plugin = LaunchPlugin {
        name: "tools".to_string(),
        plugin_name: "tools".to_string(),
        dir: PathBuf::from("/library/tools"),
        omitted_skills: Vec::new(),
    };
    let all = LaunchExtensions {
        skills: vec![skill.clone(), held.clone()],
        plugins: vec![plugin.clone()],
        mcp_servers: BTreeMap::from([("s".to_string(), json!({"command": "x"}))]),
    };

    let (given, index) = all.clone().for_provider(ExtensionSupport::FALLBACK);
    assert_eq!(index, vec![skill.clone(), held.clone()]);
    assert!(given.skills.is_empty());
    assert!(given.plugins.is_empty());
    assert_eq!(given.mcp_servers, all.mcp_servers);

    let (given, index) = all.clone().for_provider(ExtensionSupport::NATIVE_SKILLS);
    assert!(index.is_empty());
    assert_eq!(given.skills, vec![skill.clone(), held.clone()]);
    assert!(given.plugins.is_empty());
    assert_eq!(given.mcp_servers, all.mcp_servers);

    let (given, index) = all.clone().for_provider(ExtensionSupport::NATIVE);
    assert!(index.is_empty());
    assert_eq!(given.skills, vec![skill.clone()]);
    assert_eq!(given.plugins, vec![plugin]);
    assert!(given.mcp_servers.is_empty());

    let (given, index) = all.for_provider(ExtensionSupport::NONE);
    assert!(index.is_empty());
    assert_eq!(given, LaunchExtensions::default());
}

/// A skill turned off is left out of the launch's skills and its directory recorded in the plugin's
/// `omitted_skills`; a name no skill bears is ignored, and the plugin's servers are still given.
#[test]
fn a_skill_turned_off_is_left_out_of_the_launch() {
    let root = ScratchDir::new("extension-launch-disabled");
    let plugin = root.join("tools");
    write(
        &plugin.join("skills/review/SKILL.md"),
        "---\nname: code-review\n---\n",
    );
    write(
        &plugin.join("skills/lint/SKILL.md"),
        "---\nname: lint\n---\n",
    );
    write(
        &plugin.join(".mcp.json"),
        r#"{"mcpServers": {"s": {"command": "run"}}}"#,
    );
    let mut resolved = package(ExtensionKind::Plugin, "tools", &plugin);
    resolved.disabled_skills = vec!["code-review".to_string(), "gone".to_string()];
    let gathered = LaunchExtensions::gather(&[resolved]);
    // Named after its package, as no manifest states a name.
    assert_eq!(gathered.plugins[0].plugin_name, "tools");
    assert_eq!(
        gathered
            .skills
            .iter()
            .map(|skill| skill.name.as_str())
            .collect::<Vec<_>>(),
        ["lint"]
    );
    assert_eq!(
        gathered.plugins[0].omitted_skills,
        [plugin.join("skills/review")]
    );
    assert!(gathered.mcp_servers.contains_key("s"));
}
