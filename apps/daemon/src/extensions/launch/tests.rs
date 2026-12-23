use super::*;
use crate::test_support::ScratchDir;

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn package(kind: ExtensionKind, name: &str, dir: &Path) -> ResolvedExtension {
    ResolvedExtension {
        id: format!("{name}-id"),
        kind,
        name: name.to_string(),
        description: Some(format!("{name}, the package")),
        version_id: format!("{name}-v1"),
        dir: dir.to_path_buf(),
        disabled_skills: Vec::new(),
        disabled_servers: Vec::new(),
        connector: None,
        plugin_servers: Default::default(),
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
                plugin: None,
                name: "lint".to_string(),
                description: Some("lint, the package".to_string()),
                dir: skill.clone(),
            },
            LaunchSkill {
                // The package's name, not the one the manifest states.
                plugin: Some("tools".to_string()),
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
            omitted_servers: Vec::new(),
            configured: Default::default(),
            mcp_servers: gathered.mcp_servers.clone(),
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
        plugin: None,
        name: "lint".to_string(),
        description: None,
        dir: PathBuf::from("/library/lint"),
    };
    let held = LaunchSkill {
        plugin: None,
        name: "review".to_string(),
        description: None,
        dir: PathBuf::from("/library/tools/skills/review"),
    };
    let plugin = LaunchPlugin {
        name: "tools".to_string(),
        plugin_name: "tool-kit".to_string(),
        dir: PathBuf::from("/library/tools"),
        omitted_skills: Vec::new(),
        omitted_servers: Vec::new(),
        configured: Default::default(),
        mcp_servers: Default::default(),
    };
    let all = LaunchExtensions {
        agent_plugins: Vec::new(),
        command_plugins: Vec::new(),
        skills: vec![skill.clone(), held.clone()],
        plugins: vec![plugin.clone()],
        mcp_servers: BTreeMap::from([("s".to_string(), json!({"command": "x"}))]),
        connectors: BTreeMap::from([("c".to_string(), connector_server())]),
        connector_secrets: Default::default(),
        connector_ids: Default::default(),
        plugin_servers: Default::default(),
    };

    let through_the_index = ExtensionSupport {
        skills: ExtensionDelivery::Fallback,
        ..ExtensionSupport::NATIVE_SKILLS
    };
    let (given, index) = all.clone().for_provider(through_the_index, true);
    assert_eq!(index, vec![skill.clone(), held.clone()]);
    assert!(given.skills.is_empty());
    assert!(given.plugins.is_empty());
    assert_eq!(given.mcp_servers, all.mcp_servers);

    let (given, index) = all
        .clone()
        .for_provider(ExtensionSupport::NATIVE_SKILLS, true);
    assert!(index.is_empty());
    assert_eq!(given.skills, vec![skill.clone(), held.clone()]);
    assert!(given.plugins.is_empty());
    assert_eq!(given.mcp_servers, all.mcp_servers);

    assert!(given.agent_plugins.is_empty());

    // The agents alone, without the plugin they come in.
    let agents_too = ExtensionSupport {
        plugin_agents: ExtensionDelivery::Native,
        ..ExtensionSupport::NATIVE_SKILLS
    };
    let (given, _) = all.clone().for_provider(agents_too, true);
    assert!(given.plugins.is_empty());
    assert_eq!(
        given.agent_plugins,
        [PluginDir {
            name: "tool-kit".to_string(),
            package: "tools".to_string(),
            dir: plugin.dir.clone(),
        }]
    );
    assert!(given.command_plugins.is_empty());

    // The commands alone.
    let commands_too = ExtensionSupport {
        plugin_commands: ExtensionDelivery::Native,
        ..ExtensionSupport::NATIVE_SKILLS
    };
    let (given, _) = all.clone().for_provider(commands_too, true);
    assert!(given.plugins.is_empty() && given.agent_plugins.is_empty());
    assert_eq!(
        given.command_plugins,
        [PluginDir {
            name: "tool-kit".to_string(),
            package: "tools".to_string(),
            dir: plugin.dir.clone(),
        }]
    );

    let (given, index) = all.clone().for_provider(ExtensionSupport::NATIVE, true);
    assert!(index.is_empty());
    assert_eq!(given.skills, vec![skill.clone()]);
    assert_eq!(given.plugins, vec![plugin]);
    assert!(given.agent_plugins.is_empty(), "they come with the plugin");
    assert!(given.command_plugins.is_empty(), "they too");
    assert!(given.mcp_servers.is_empty());
    assert_eq!(
        given.connectors, all.connectors,
        "connectors beside whole plugins"
    );

    let (given, index) = all.for_provider(ExtensionSupport::NONE, true);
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

fn connector_server() -> crate::protocol::ConnectorServer {
    crate::protocol::ConnectorServer::Local {
        command: "acme-mcp".to_string(),
        args: Vec::new(),
        env: BTreeMap::new(),
        cwd: None,
    }
}

/// A provider that cannot start a server in a working directory is given no connector that names
/// one, so the name is left to a plugin's server of it.
#[test]
fn a_connector_with_a_working_directory_is_left_out_where_the_provider_cannot_take_it() {
    let in_directory = crate::protocol::ConnectorServer::Local {
        command: "acme-mcp".to_string(),
        args: Vec::new(),
        env: BTreeMap::new(),
        cwd: Some("/work".to_string()),
    };
    let all = LaunchExtensions {
        mcp_servers: BTreeMap::from([("c".to_string(), json!({"command": "plugin-c"}))]),
        connectors: BTreeMap::from([
            ("c".to_string(), in_directory),
            ("plain".to_string(), connector_server()),
        ]),
        connector_ids: BTreeMap::from([
            ("c".to_string(), "c-id".to_string()),
            ("plain".to_string(), "plain-id".to_string()),
        ]),
        ..Default::default()
    };
    let (kept, _) = all
        .clone()
        .for_provider(ExtensionSupport::NATIVE_SKILLS, true);
    assert_eq!(kept.connectors.keys().collect::<Vec<_>>(), ["c", "plain"]);
    let (left, _) = all.for_provider(ExtensionSupport::NATIVE_SKILLS, false);
    assert_eq!(left.connectors.keys().collect::<Vec<_>>(), ["plain"]);
    assert_eq!(left.connector_ids.keys().collect::<Vec<_>>(), ["plain"]);
    assert!(left.mcp_servers.contains_key("c"));
}

/// A connector is gathered with its server as resolved, beside the packages with files, and a
/// plugin keeps the servers it declares for an agent that loads it whole.
#[test]
fn a_connector_is_gathered_with_its_server() {
    let root = ScratchDir::new("extension-launch-connector");
    let plugin = root.join("tools");
    write(
        &plugin.join(".mcp.json"),
        r#"{"mcpServers": {"acme": {"command": "plugin-acme"}}}"#,
    );
    let connector = ResolvedExtension {
        version_id: String::new(),
        dir: PathBuf::new(),
        connector: Some(connector_server()),
        plugin_servers: Default::default(),
        ..package(ExtensionKind::Connector, "acme", Path::new(""))
    };
    let gathered =
        LaunchExtensions::gather(&[connector, package(ExtensionKind::Plugin, "tools", &plugin)]);
    assert_eq!(
        gathered.connectors,
        BTreeMap::from([("acme".to_string(), connector_server())])
    );
    assert_eq!(
        gathered.plugins[0].mcp_servers,
        BTreeMap::from([(
            "acme".to_string(),
            json!({"type": "stdio", "command": "plugin-acme", "args": []})
        )])
    );
    assert!(gathered.skills.is_empty());
}

/// A plugin's MCP servers turned off are left out of the servers a launch is given apart and of
/// the plugin's own for an agent that loads it whole, and recorded for the plugin's copy to leave
/// out; the rest of the plugin is given. A name the plugin does not declare does nothing.
#[test]
fn a_plugins_servers_turned_off_are_left_out_of_the_launch() {
    let root = ScratchDir::new("extension-launch-servers-off");
    let plugin = root.join("tools");
    write(
        &plugin.join(".mcp.json"),
        r#"{"mcpServers": {"keep": {"command": "k"}, "drop": {"command": "d"}}}"#,
    );
    write(
        &plugin.join("skills/review/SKILL.md"),
        "---\nname: review\n---\n",
    );
    let package = ResolvedExtension {
        disabled_servers: vec!["drop".to_string(), "gone".to_string()],
        ..package(ExtensionKind::Plugin, "tools", &plugin)
    };
    let gathered = LaunchExtensions::gather(&[package]);
    assert_eq!(gathered.mcp_servers.keys().collect::<Vec<_>>(), ["keep"]);
    assert_eq!(
        gathered.plugins[0].mcp_servers.keys().collect::<Vec<_>>(),
        ["keep"]
    );
    assert_eq!(gathered.plugins[0].omitted_servers, ["drop"]);
    assert!(gathered.plugins[0].omitted_skills.is_empty());
    assert!(gathered.plugins[0].needs_trimming());
    assert_eq!(
        gathered.skills.len(),
        1,
        "the plugin's skills are still given"
    );

    // Given apart, the launch's servers lack it; loaded whole, the plugin carries it as omitted.
    let (apart, _) = gathered
        .clone()
        .for_provider(ExtensionSupport::NATIVE_SKILLS, true);
    assert_eq!(apart.mcp_servers.keys().collect::<Vec<_>>(), ["keep"]);
    let (whole, _) = gathered.for_provider(ExtensionSupport::NATIVE, true);
    assert!(whole.mcp_servers.is_empty());
    assert_eq!(whole.plugins[0].omitted_servers, ["drop"]);
}

/// A launch is granted only the connectors that sign in with OAuth and that it still holds after
/// the provider's choice: one left out for its working directory, or dropped for an unreadable
/// secret (its id removed with it), is not one it may forward to.
#[test]
fn a_launch_is_granted_only_the_oauth_connectors_it_is_given() {
    let oauth = |url: &str| crate::protocol::ConnectorServer::Remote {
        url: url.to_string(),
        transport: crate::protocol::ConnectorTransport::StreamableHttp,
        headers: BTreeMap::new(),
        oauth: Some(crate::protocol::ConnectorOAuth {
            client_id: None,
            client_secret: None,
        }),
    };
    let all = LaunchExtensions {
        connectors: BTreeMap::from([
            ("remote".to_string(), oauth("https://a.test/mcp")),
            ("plain".to_string(), connector_server()),
        ]),
        connector_ids: BTreeMap::from([
            ("remote".to_string(), "remote-id".to_string()),
            ("plain".to_string(), "plain-id".to_string()),
        ]),
        ..Default::default()
    };
    assert_eq!(all.forwarded_connector_ids(), ["remote-id"]);
    let (none, _) = all.for_provider(
        ExtensionSupport {
            plugin_mcp_servers: ExtensionDelivery::Unsupported,
            ..ExtensionSupport::NATIVE_SKILLS
        },
        true,
    );
    assert!(none.forwarded_connector_ids().is_empty());
}

/// A plugin's manifest names skill directories beside `skills/`: a skill's own directory or a
/// directory of skills; a directory named twice counts once, and a path climbing out, absolute, or
/// leading out through a link is left out.
#[test]
fn a_manifest_names_skill_directories_beside_the_skills_directory() {
    let root = ScratchDir::new("extension-launch-declared-skills");
    let plugin = root.join("pack");
    write(
        &plugin.join(".claude-plugin/plugin.json"),
        r#"{"name":"pack","skills":["./router","./groups","./skills/own","../outside",
            "/etc","./escape"]}"#,
    );
    write(&plugin.join("skills/own/SKILL.md"), "---\nname: own\n---\n");
    write(&plugin.join("router/SKILL.md"), "---\nname: router\n---\n");
    write(&plugin.join("groups/a/x/SKILL.md"), "---\nname: x\n---\n");
    write(&plugin.join("groups/b/SKILL.md"), "---\nname: b\n---\n");
    write(&plugin.join("groups/c/SKILL.md"), "---\nname: c\n---\n");
    write(&root.join("outside/SKILL.md"), "---\nname: outside\n---\n");
    #[cfg(unix)]
    std::os::unix::fs::symlink(root.join("outside"), plugin.join("escape")).unwrap();
    let names: Vec<String> = plugin_skills(&plugin)
        .into_iter()
        .map(|skill| skill.name)
        .collect();
    assert_eq!(names, ["own", "router", "b", "c"]);
}

/// A gathered plugin records the skills turned off that lie outside `skills/` too.
#[test]
fn a_skill_outside_the_skills_directory_can_be_turned_off() {
    let root = ScratchDir::new("extension-launch-declared-off");
    let plugin = root.join("pack");
    write(
        &plugin.join(".claude-plugin/plugin.json"),
        r#"{"name":"pack","skills":["./router"]}"#,
    );
    write(&plugin.join("router/SKILL.md"), "---\nname: router\n---\n");
    let mut package = package(ExtensionKind::Plugin, "pack", &plugin);
    package.disabled_skills = vec!["router".to_string()];
    let gathered = LaunchExtensions::gather(&[package]);
    assert!(gathered.skills.is_empty());
    assert_eq!(gathered.plugins[0].omitted_skills, [plugin.join("router")]);
}

/// A manifest's `skills` may be one path in a string; with none, only `skills/` is read, and a skill
/// inside a directory of skills that is a link out is left out.
#[test]
fn a_manifests_skills_as_a_string_and_a_group_holding_a_link_out_are_read() {
    let root = ScratchDir::new("extension-launch-declared-string");
    let single = root.join("single");
    write(
        &single.join(".claude-plugin/plugin.json"),
        r#"{"name":"single","skills":"./router"}"#,
    );
    write(&single.join("router/SKILL.md"), "---\nname: router\n---\n");
    write(&single.join("skills/own/SKILL.md"), "---\nname: own\n---\n");
    let names: Vec<String> = plugin_skills(&single)
        .into_iter()
        .map(|skill| skill.name)
        .collect();
    assert_eq!(names, ["own", "router"]);

    let bare = root.join("bare");
    write(
        &bare.join(".claude-plugin/plugin.json"),
        r#"{"name":"bare"}"#,
    );
    write(&bare.join("router/SKILL.md"), "---\nname: router\n---\n");
    assert!(plugin_skills(&bare).is_empty());

    #[cfg(unix)]
    {
        let grouped = root.join("grouped");
        write(
            &grouped.join(".claude-plugin/plugin.json"),
            r#"{"name":"grouped","skills":["./groups"]}"#,
        );
        write(&grouped.join("groups/in/SKILL.md"), "---\nname: in\n---\n");
        write(
            &root.join("elsewhere/SKILL.md"),
            "---\nname: elsewhere\n---\n",
        );
        std::os::unix::fs::symlink(root.join("elsewhere"), grouped.join("groups/out")).unwrap();
        let names: Vec<String> = plugin_skills(&grouped)
            .into_iter()
            .map(|skill| skill.name)
            .collect();
        assert_eq!(names, ["in"]);
    }
}
