use super::*;
use crate::adapter::tests::fixture_with_home;
use crate::protocol::AgentId;
use crate::test_support::ScratchDir;

/// The manifest path a caller passes: Claude Code's, which Claude Code and Copilot CLI read.
const MANIFEST: &str = crate::providers::claude::PLUGIN_FORMAT.manifest;

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn skill(library: &Path, dir: &str, name: &str) -> LaunchSkill {
    let dir = library.join(dir);
    write(&dir.join("SKILL.md"), &format!("---\nname: {name}\n---\n"));
    LaunchSkill {
        name: name.to_string(),
        description: None,
        dir,
    }
}

/// The skill links are named after the skills, not after their directories (a version's), lead
/// to the skills' directories, and keep the first of two skills of one name; a name that cannot
/// name a directory is left out, and with no skill there is no directory.
#[test]
fn skills_are_linked_by_name_into_a_directory_rebuilt_per_launch() {
    let library = ScratchDir::new("extension-dirs-skill-links");
    let mut fixture = fixture_with_home(AgentId::GROK);
    fixture.extensions.skills = vec![
        skill(&library, "lint/v-1", "lint"),
        skill(&library, "other/v-2", "lint"),
        skill(&library, "review/unversioned", "review"),
        skill(&library, "odd", "../escape"),
    ];
    let dir = skill_links(&fixture.spec(), SKILLS_DIR).expect("a directory");
    assert_eq!(dir, fixture.scratch.join(SKILLS_DIR));
    let mut names: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert_eq!(names, ["lint", "review"]);
    assert!(crate::hostfs::is_same_path(
        &dir.join("lint"),
        &library.join("lint/v-1")
    ));
    assert!(dir.join("review/SKILL.md").is_file());

    fixture.extensions.skills.clear();
    assert!(skill_links(&fixture.spec(), SKILLS_DIR).is_none());
    assert!(!dir.exists());
}

/// An agent loading a plugin directory per launch loads the skills as one plugin: its manifest, at
/// the path the caller names, names it, and its `skills/` holds the links.
#[test]
fn the_skills_plugin_holds_the_skills_under_a_manifest_naming_it() {
    let library = ScratchDir::new("extension-dirs-skills-plugin");
    let mut fixture = fixture_with_home(AgentId::CLAUDE);
    fixture.extensions.skills = vec![skill(&library, "lint/v-1", "lint")];
    let dir = skills_plugin(&fixture.spec(), MANIFEST).expect("a plugin");
    let manifest: Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join(MANIFEST)).unwrap()).unwrap();
    assert_eq!(manifest, json!({"name": SKILLS_PLUGIN_NAME}));
    assert!(dir.join("skills/lint/SKILL.md").is_file());

    fixture.extensions.skills.clear();
    assert!(skills_plugin(&fixture.spec(), MANIFEST).is_none());
}

/// A plugin with a manifest naming it at the path the caller names is given as it is; one with
/// another (Codex's) is given as a directory bearing its name, linking each of its entries but its
/// manifests, with a manifest at that path carrying its name, version, description and servers.
/// It lies in a directory of its place among the launch's plugins, so that a second plugin of one
/// name gets a directory of its own.
#[test]
fn a_plugin_is_given_with_a_manifest_where_the_agent_reads_one() {
    let library = ScratchDir::new("extension-dirs-with-manifest");
    let claude = library.join("claude/v-1");
    write(&claude.join(MANIFEST), r#"{"name": "claude-made"}"#);
    let codex = library.join("codex/v-2");
    write(
        &codex.join(".codex-plugin/plugin.json"),
        r#"{"name": "codex-made", "version": "2.0.0", "description": "From Codex.", "mcpServers": "./.mcp.json", "interface": {"displayName": "X"}}"#,
    );
    write(
        &codex.join("skills/review/SKILL.md"),
        "---\nname: review\n---\n",
    );
    write(&codex.join(".mcp.json"), r#"{"mcpServers": {}}"#);
    let other_codex = library.join("other-codex/v-1");
    write(
        &other_codex.join(".codex-plugin/plugin.json"),
        r#"{"name": "codex-made"}"#,
    );
    let mut fixture = fixture_with_home(AgentId::COPILOT);
    fixture.extensions.plugins = vec![
        LaunchPlugin {
            name: "claude-made".to_string(),
            plugin_name: "claude-made".to_string(),
            dir: claude.clone(),
            omitted_skills: Vec::new(),
            omitted_servers: Vec::new(),
            configured: Default::default(),
            mcp_servers: Default::default(),
        },
        LaunchPlugin {
            name: "codex-made".to_string(),
            plugin_name: "codex-made".to_string(),
            dir: codex.clone(),
            omitted_skills: Vec::new(),
            omitted_servers: Vec::new(),
            configured: Default::default(),
            mcp_servers: Default::default(),
        },
        LaunchPlugin {
            name: "codex-made-2".to_string(),
            plugin_name: "codex-made".to_string(),
            dir: other_codex.clone(),
            omitted_skills: Vec::new(),
            omitted_servers: Vec::new(),
            configured: Default::default(),
            mcp_servers: Default::default(),
        },
    ];
    let dirs = plugins_with_manifest(&fixture.spec(), MANIFEST);
    let shim = fixture.scratch.join(PLUGINS_DIR).join("2/codex-made");
    let other_shim = fixture.scratch.join(PLUGINS_DIR).join("3/codex-made");
    assert_eq!(dirs, vec![claude.clone(), shim.clone(), other_shim.clone()]);
    let manifest: Value =
        serde_json::from_str(&std::fs::read_to_string(shim.join(MANIFEST)).unwrap()).unwrap();
    assert_eq!(
        manifest,
        json!({"name": "codex-made", "version": "2.0.0", "description": "From Codex.", "mcpServers": "./.mcp.json"})
    );
    assert!(shim.join("skills/review/SKILL.md").is_file());
    assert!(shim.join(".mcp.json").is_file());
    assert!(!shim.join(".codex-plugin").exists());
    assert!(other_shim.join(MANIFEST).is_file());
    // Nothing is written into the library.
    assert!(!codex.join(".claude-plugin").exists());
    // The agent names each after the manifest it reads.
    assert_eq!(
        name_with_manifest(&fixture.extensions.plugins[0], MANIFEST),
        "claude-made"
    );
    assert_eq!(
        name_with_manifest(&fixture.extensions.plugins[2], MANIFEST),
        "codex-made"
    );
}

/// Links added beside a directory's own entries never replace one.
#[test]
fn added_links_keep_the_entries_already_there() {
    let library = ScratchDir::new("extension-dirs-add");
    let dir = library.join("skills");
    write(&dir.join("lint/SKILL.md"), "theirs");
    let ours = skill(&library, "lint/v-1", "lint");
    let other = skill(&library, "review/v-1", "review");
    assert_eq!(add_skill_links(&dir, &[ours, other]), 1);
    assert_eq!(
        std::fs::read_to_string(dir.join("lint/SKILL.md")).unwrap(),
        "theirs"
    );
    assert!(dir.join("review/SKILL.md").is_file());
}

/// A plugin with skills turned off is given as a copy in the scratch space: its entries linked but
/// the omitted skills, which the library's own directory still holds; a plugin with none is left as
/// it is, and the copy is built afresh at each launch, so a skill turned back on returns.
#[test]
fn a_plugin_with_skills_turned_off_is_given_as_a_copy_without_them() {
    let library = ScratchDir::new("extension-dirs-trimmed");
    let plugin = library.join("kit/v-1");
    write(&plugin.join(".claude-plugin/plugin.json"), "{}");
    write(&plugin.join("hooks/run.sh"), "echo run\n");
    write(&plugin.join("skills/keep/SKILL.md"), "keep");
    write(&plugin.join("skills/drop/SKILL.md"), "drop");
    let whole = LaunchPlugin {
        name: "kit".to_string(),
        plugin_name: "kit".to_string(),
        dir: plugin.clone(),
        omitted_skills: Vec::new(),
        omitted_servers: Vec::new(),
        configured: Default::default(),
        mcp_servers: Default::default(),
    };
    let untouched = LaunchPlugin {
        name: "other".to_string(),
        plugin_name: "other".to_string(),
        dir: library.join("other/v-1"),
        omitted_skills: Vec::new(),
        omitted_servers: Vec::new(),
        configured: Default::default(),
        mcp_servers: Default::default(),
    };
    let scratch = ScratchDir::new("extension-dirs-trimmed-scratch");
    let mut extensions = LaunchExtensions {
        plugins: vec![
            LaunchPlugin {
                omitted_skills: vec![plugin.join("skills/drop")],
                omitted_servers: Vec::new(),
                configured: Default::default(),
                mcp_servers: Default::default(),
                ..whole.clone()
            },
            untouched.clone(),
        ],
        ..Default::default()
    };
    trim_plugins(&mut extensions, &scratch);
    let copy = scratch.join("octoboard-trimmed-plugins/1/kit");
    assert_eq!(extensions.plugins[0].dir, copy);
    assert!(extensions.plugins[0].omitted_skills.is_empty());
    assert_eq!(extensions.plugins[1], untouched);
    assert!(copy.join(".claude-plugin/plugin.json").is_file());
    assert!(copy.join("hooks/run.sh").is_file());
    assert!(copy.join("skills/keep/SKILL.md").is_file());
    assert!(!copy.join("skills/drop").exists());
    assert!(
        plugin.join("skills/drop/SKILL.md").is_file(),
        "the library is untouched"
    );

    // Built afresh: with nothing omitted any longer there is nothing to copy, and a launch that
    // omits another skill leaves no trace of the earlier copy.
    let mut again = LaunchExtensions {
        plugins: vec![LaunchPlugin {
            omitted_skills: vec![plugin.join("skills/keep")],
            omitted_servers: Vec::new(),
            configured: Default::default(),
            mcp_servers: Default::default(),
            ..whole
        }],
        ..Default::default()
    };
    trim_plugins(&mut again, &scratch);
    assert!(copy.join("skills/drop/SKILL.md").is_file());
    assert!(!copy.join("skills/keep").exists());

    // A launch omitting nothing clears the copies an earlier one left.
    let mut whole_again = LaunchExtensions {
        plugins: vec![untouched],
        ..Default::default()
    };
    trim_plugins(&mut whole_again, &scratch);
    assert!(!scratch.join("octoboard-trimmed-plugins").exists());
}

/// A plugin with MCP servers turned off is given as a copy whose every declaration of its servers
/// leaves them out: a manifest's inline `mcpServers`, a file it names below a directory, and
/// `.mcp.json`, written in the copy while the library's files stay as they are and the
/// directories above them hold links to their other entries.
#[test]
fn a_plugin_with_servers_turned_off_is_copied_without_them() {
    let library = ScratchDir::new("extension-dirs-trimmed-servers");
    let plugin = library.join("kit/v-1");
    let manifest = r#"{"name": "kit", "mcpServers": "./config/servers.json"}"#;
    write(&plugin.join(MANIFEST), manifest);
    write(&plugin.join(".claude-plugin/extra.txt"), "kept");
    write(
        &plugin.join("config/servers.json"),
        r#"{"mcpServers": {"keep": {"command": "k"}, "drop": {"command": "d"}}}"#,
    );
    write(&plugin.join("config/other.txt"), "other");
    let mcp_file = r#"{"drop": {"command": "d"}, "also": {"command": "a"}}"#;
    write(&plugin.join(".mcp.json"), mcp_file);
    write(
        &plugin.join("skills/keep/SKILL.md"),
        "---\nname: keep\n---\n",
    );
    let scratch = ScratchDir::new("extension-dirs-trimmed-servers-scratch");
    let mut extensions = LaunchExtensions {
        plugins: vec![LaunchPlugin {
            name: "kit".to_string(),
            plugin_name: "kit".to_string(),
            dir: plugin.clone(),
            omitted_skills: Vec::new(),
            omitted_servers: vec!["drop".to_string()],
            configured: Default::default(),
            mcp_servers: Default::default(),
        }],
        ..Default::default()
    };
    trim_plugins(&mut extensions, &scratch);
    let copy = scratch.join("octoboard-trimmed-plugins/1/kit");
    assert_eq!(extensions.plugins[0].dir, copy);
    assert!(extensions.plugins[0].omitted_servers.is_empty());
    let read = |path: &Path| -> Value {
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    };
    assert_eq!(
        read(&copy.join("config/servers.json")),
        json!({"mcpServers": {"keep": {"command": "k"}}})
    );
    assert_eq!(
        read(&copy.join(".mcp.json")),
        json!({"also": {"command": "a"}})
    );
    assert_eq!(
        std::fs::read_to_string(copy.join("config/other.txt")).unwrap(),
        "other"
    );
    assert_eq!(
        std::fs::read_to_string(copy.join(MANIFEST)).unwrap(),
        manifest
    );
    assert!(copy.join("skills/keep/SKILL.md").is_file());
    assert_eq!(
        std::fs::read_to_string(plugin.join(".mcp.json")).unwrap(),
        mcp_file
    );
    assert!(
        std::fs::read_to_string(plugin.join("config/servers.json"))
            .unwrap()
            .contains("drop"),
        "the library is untouched"
    );

    // A manifest declaring its servers inline is written without the ones turned off, the files
    // beside it in its directory still linked.
    write(
        &plugin.join(MANIFEST),
        r#"{"name": "kit", "mcpServers": {"keep": {"command": "k"}, "drop": {"command": "d"}}}"#,
    );
    let mut inline = LaunchExtensions {
        plugins: vec![LaunchPlugin {
            name: "kit".to_string(),
            plugin_name: "kit".to_string(),
            dir: plugin.clone(),
            omitted_skills: Vec::new(),
            omitted_servers: vec!["drop".to_string()],
            configured: Default::default(),
            mcp_servers: Default::default(),
        }],
        ..Default::default()
    };
    trim_plugins(&mut inline, &scratch);
    assert_eq!(
        read(&copy.join(MANIFEST)),
        json!({"name": "kit", "mcpServers": {"keep": {"command": "k"}}})
    );
    assert_eq!(
        std::fs::read_to_string(copy.join(".claude-plugin/extra.txt")).unwrap(),
        "kept"
    );
    assert!(std::fs::read_to_string(plugin.join(MANIFEST))
        .unwrap()
        .contains("drop"));
}

/// A plugin with a server given values is given as a copy in which the file declaring it holds it
/// as settled, readable by the user alone; the server given nothing stays as declared, one that
/// cannot be settled is taken out, and the library's own file is untouched.
#[test]
fn a_plugin_server_given_values_is_written_settled_into_a_private_copy() {
    use crate::extensions::launch::PluginServerLaunch;
    use crate::extensions::plugin_servers::{Secrets, Values};
    use crate::protocol::{ConnectorServer, ConnectorTransport, ConnectorValue};
    use std::collections::BTreeMap;

    let library = ScratchDir::new("extension-dirs-settled-library");
    let plugin = library.join("kit");
    write(&plugin.join(MANIFEST), r#"{"name": "kit"}"#);
    let declared = r#"{"mcpServers": {"api": {"type": "http", "url": "https://${HOST}/mcp"}, "own": {"command": "own"}, "gone": {"type": "http", "url": "https://${NOPE}/mcp"}}}"#;
    write(&plugin.join(".mcp.json"), declared);
    let remote = |url: &str| ConnectorServer::Remote {
        url: url.to_string(),
        transport: ConnectorTransport::StreamableHttp,
        headers: BTreeMap::new(),
        oauth: None,
    };
    let configured = BTreeMap::from([
        (
            "api".to_string(),
            PluginServerLaunch {
                package_id: "kit-id".to_string(),
                definition: remote("https://${HOST}/mcp"),
                values: Values {
                    variables: BTreeMap::from([(
                        "HOST".to_string(),
                        ConnectorValue::Plain {
                            text: "x.test".to_string(),
                        },
                    )]),
                    env: BTreeMap::new(),
                    headers: BTreeMap::from([(
                        "Authorization".to_string(),
                        ConnectorValue::Secret { set: true },
                    )]),
                },
                secrets: Secrets {
                    headers: BTreeMap::from([(
                        "Authorization".to_string(),
                        "Bearer t0k".to_string(),
                    )]),
                    ..Secrets::default()
                },
                oauth: false,
            },
        ),
        (
            "gone".to_string(),
            PluginServerLaunch {
                package_id: "kit-id".to_string(),
                definition: remote("https://${NOPE}/mcp"),
                values: Values::default(),
                secrets: Secrets::default(),
                oauth: false,
            },
        ),
    ]);
    let scratch = ScratchDir::new("extension-dirs-settled-scratch");
    let mut extensions = LaunchExtensions {
        plugins: vec![LaunchPlugin {
            name: "kit".to_string(),
            plugin_name: "kit".to_string(),
            dir: plugin.clone(),
            omitted_skills: Vec::new(),
            omitted_servers: Vec::new(),
            configured,
            mcp_servers: BTreeMap::from([
                ("api".to_string(), json!({})),
                ("own".to_string(), json!({})),
                ("gone".to_string(), json!({})),
            ]),
        }],
        ..Default::default()
    };
    let env = std::collections::HashMap::new();
    settle_plugins(
        &mut extensions,
        &Settling {
            self_exe: "octoboardd",
            daemon_port: 1,
            key_file: Path::new("key"),
            mcp_token: "t",
            shell_env: &env,
        },
        &scratch,
    );
    let copy = scratch.join("octoboard-settled-plugins/1/kit");
    assert_eq!(extensions.plugins[0].dir, copy);
    assert!(!extensions.plugins[0].mcp_servers.contains_key("gone"));
    let written: Value =
        serde_json::from_str(&std::fs::read_to_string(copy.join(".mcp.json")).unwrap()).unwrap();
    let servers = &written["mcpServers"];
    assert_eq!(servers["api"]["url"], "https://x.test/mcp");
    assert_eq!(servers["api"]["headers"]["Authorization"], "Bearer t0k");
    assert_eq!(servers["own"], json!({"command": "own"}));
    assert!(servers.get("gone").is_none());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(copy.join(".mcp.json"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o077, 0, "readable by the user alone");
    }
    assert_eq!(
        std::fs::read_to_string(plugin.join(".mcp.json")).unwrap(),
        declared,
        "the library is untouched"
    );
}

/// A skill a manifest names outside `skills/` that is turned off is left out of the copy's
/// manifest, beside a server turned off whose rewrite of the same manifest it goes on from.
#[test]
fn a_skill_named_by_the_manifest_is_left_out_of_the_copy() {
    let library = ScratchDir::new("extension-dirs-trimmed-declared");
    let plugin = library.join("kit/v-1");
    write(
        &plugin.join(".claude-plugin/plugin.json"),
        r#"{"name":"kit","skills":["./router","./groups"],"mcpServers":{"a":{"command":"a"},"b":{"command":"b"}}}"#,
    );
    write(&plugin.join("router/SKILL.md"), "x");
    write(&plugin.join("groups/one/SKILL.md"), "x");
    write(&plugin.join("groups/two/SKILL.md"), "x");
    let scratch = ScratchDir::new("extension-dirs-trimmed-declared-scratch");
    let mut extensions = LaunchExtensions {
        plugins: vec![LaunchPlugin {
            name: "kit".to_string(),
            plugin_name: "kit".to_string(),
            dir: plugin.clone(),
            omitted_skills: vec![plugin.join("router"), plugin.join("groups/two")],
            omitted_servers: vec!["a".to_string()],
            configured: Default::default(),
            mcp_servers: Default::default(),
        }],
        ..Default::default()
    };
    trim_plugins(&mut extensions, &scratch);
    let copy = scratch.join("octoboard-trimmed-plugins/1/kit");
    let manifest: Value = serde_json::from_str(
        &std::fs::read_to_string(copy.join(".claude-plugin/plugin.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(manifest["skills"], json!(["./groups/one"]));
    assert_eq!(manifest["mcpServers"], json!({"b": {"command": "b"}}));
    assert!(
        std::fs::read_to_string(plugin.join(".claude-plugin/plugin.json"))
            .unwrap()
            .contains("./router"),
        "the library is untouched"
    );
}

/// A manifest's `skills` keeps its form unless a skill turned off is reached through it: a string
/// naming the plugin's own `skills/` stays a string, an untouched path stays, and a path that is
/// a directory of skills holding an omitted one is expanded into the others.
#[test]
fn a_manifests_skills_are_rewritten_only_where_an_omitted_skill_is_reached() {
    let library = ScratchDir::new("extension-dirs-trimmed-forms");
    let scratch = ScratchDir::new("extension-dirs-trimmed-forms-scratch");
    let trimmed = |case: &str, manifest: &str, omitted: &[&str]| -> Value {
        let plugin = library.join(case);
        write(&plugin.join(".claude-plugin/plugin.json"), manifest);
        for skill in ["skills/a", "skills/b", "other/c", "other/d", "solo"] {
            write(&plugin.join(skill).join("SKILL.md"), "x");
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(plugin.join("solo"), plugin.join("alias")).unwrap();
        let mut extensions = LaunchExtensions {
            plugins: vec![LaunchPlugin {
                name: "kit".to_string(),
                plugin_name: "kit".to_string(),
                dir: plugin.clone(),
                omitted_skills: omitted.iter().map(|skill| plugin.join(skill)).collect(),
                omitted_servers: Vec::new(),
                configured: Default::default(),
                mcp_servers: Default::default(),
            }],
            ..Default::default()
        };
        trim_plugins(&mut extensions, &scratch);
        let copy = extensions.plugins[0].dir.clone();
        serde_json::from_str(
            &std::fs::read_to_string(copy.join(".claude-plugin/plugin.json")).unwrap(),
        )
        .unwrap()
    };
    let both = r#"{"name":"kit","skills":["./solo","./other"]}"#;
    // The plugin's own `skills/` is rebuilt in the copy, so a string for it stays as it is.
    assert_eq!(
        trimmed(
            "string-own",
            r#"{"name":"kit","skills":"./skills/"}"#,
            &["skills/a"]
        )["skills"],
        json!("./skills/")
    );
    // An omitted skill reached by no path of the list leaves it as it is.
    assert_eq!(
        trimmed("untouched", both, &["skills/a"])["skills"],
        json!(["./solo", "./other"])
    );
    // A directory of skills holding an omitted one is expanded, the other paths kept.
    assert_eq!(
        trimmed("expanded", both, &["other/c"])["skills"],
        json!(["./solo", "./other/d"])
    );
    // A string for such a directory becomes a list, and an omitted skill's own path is dropped.
    assert_eq!(
        trimmed(
            "string-expanded",
            r#"{"name":"kit","skills":"./other"}"#,
            &["other/d"]
        )["skills"],
        json!(["./other/c"])
    );
    assert_eq!(
        trimmed("dropped", both, &["solo"])["skills"],
        json!(["./other"])
    );
    // A path aliasing an omitted skill through a link is dropped with it.
    #[cfg(unix)]
    assert_eq!(
        trimmed(
            "alias",
            r#"{"name":"kit","skills":["./alias","./other"]}"#,
            &["solo"]
        )["skills"],
        json!(["./other"])
    );
}
