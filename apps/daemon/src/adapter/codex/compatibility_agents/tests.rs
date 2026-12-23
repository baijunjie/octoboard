use super::super::compatibility::CodexCompatibility;
use super::super::toml_string;
use super::*;
use crate::adapter::files::canonical_project;
use crate::adapter::{CompatibilitySource, Upheld};
use crate::test_support::ScratchDir;

/// A user's home with a repository in it, whose directory `sub` the session works in.
struct World {
    _root: ScratchDir,
    home: PathBuf,
    /// Read only by the tests that run on Unix alone.
    #[cfg_attr(windows, allow(dead_code))]
    repo: PathBuf,
    cwd: PathBuf,
    config: String,
}

impl World {
    fn new() -> Self {
        let root = ScratchDir::new("codex-source-agents");
        let home = canonical_project(&root);
        let repo = home.join("work");
        let cwd = repo.join("sub");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::create_dir_all(&cwd).unwrap();
        Self {
            config: format!(
                "[projects.{}]\ntrust_level = \"trusted\"\n",
                toml_string(&repo.to_string_lossy())
            ),
            _root: root,
            home,
            repo,
            cwd,
        }
    }

    fn write(&self, path: &str, text: &str) {
        let path = self.home.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    /// A role file at `path` with the name, description and further fields given.
    fn role(&self, path: &str, name: &str, description: &str, more: &str) {
        let name = toml_string(name);
        let description = toml_string(description);
        self.write(
            path,
            &format!(
                "name={name}\ndescription={description}\ndeveloper_instructions=\"Do it.\"\n{more}"
            ),
        );
    }

    fn found(&self) -> Vec<AgentDefinition> {
        self.write(".codex/config.toml", &self.config);
        let home = self.home.to_string_lossy().into_owned();
        let env = HashMap::from([("HOME".to_string(), home)]);
        CodexCompatibility.extensions(&env, &self.cwd).agents
    }

    fn described(&self) -> Vec<(String, String)> {
        let described = |agent: AgentDefinition| (agent.name, agent.description);
        self.found().into_iter().map(described).collect()
    }

    fn only(&self) -> AgentDefinition {
        let mut found = self.found();
        assert_eq!(found.len(), 1, "{found:?}");
        found.remove(0)
    }
}

fn pairs(expected: &[(&str, &str)]) -> Vec<(String, String)> {
    let owned = |(name, description): &(&str, &str)| (name.to_string(), description.to_string());
    expected.iter().map(owned).collect()
}

/// Within one layer a table comes before a file and the first of a name stays, tables by their key
/// and files by their path; a role goes by the name its file states, and its file's description
/// comes before its table's.
#[test]
fn within_a_layer_the_tables_come_first_and_the_first_of_a_name_stays() {
    let mut world = World::new();
    world.role(".codex/agents/b.toml", "files", "b", "");
    world.role(".codex/agents/a/z.toml", "files", "a/z", "");
    world.role(".codex/agents/.hidden/c.toml", "hidden", "hidden", "");
    world.role(".codex/agents/UP.TOML", "upper", "upper", "");
    world.role(".codex/agents/both.toml", "both", "directory", "");
    world.role(".codex/r/both.toml", "both", "table's file", "");
    world.role(".codex/r/1.toml", "stated", "k1", "");
    world.role(".codex/r/2.toml", "stated", "k2", "");
    world.role(".codex/agents/declared.toml", "declared", "its own", "");
    world.write(".codex/r/bare.toml", "model=\"gpt-6-sol\"\n");
    world.config.push_str(
        r#"
[agents]
max_threads = 4
[agents.k2]
config_file = "r/2.toml"
[agents.k1]
config_file = "./r/../r/1.toml"
[agents.both]
description = "table"
config_file = "r/both.toml"
[agents.bare]
description = " from the table "
config_file = "~/.codex/r/bare.toml"
[agents.alone]
description = "no file"
[agents.other]
config_file = "agents/declared.toml"
[agents.gone]
description = "x"
config_file = "r/gone.toml"
[agents.nothing]
"#,
    );
    assert_eq!(
        world.described(),
        pairs(&[
            ("alone", "no file"),
            ("bare", "from the table"),
            ("both", "table's file"),
            ("declared", "its own"),
            ("files", "a/z"),
            ("hidden", "hidden"),
            ("stated", "k1"),
        ])
    );
}

/// The nearest directory wins a name, and takes from the layers below what it does not state.
#[test]
fn the_nearest_layer_wins_and_lends_what_it_leaves_out_from_below() {
    let mut world = World::new();
    for (place, dir) in [
        ("home", ".codex"),
        ("repo", "work/.codex"),
        ("sub", "work/sub/.codex"),
    ] {
        world.role(&format!("{dir}/agents/all.toml"), "all", place, "");
        if place != "sub" {
            world.role(&format!("{dir}/agents/two.toml"), "two", place, "");
        }
    }
    world.role(".codex/r/m.toml", "merged", "home", "model=\"gpt-6-sol\"\n");
    world
        .config
        .push_str("[agents.merged]\nconfig_file=\"r/m.toml\"\n");
    world.write(
        "work/.codex/config.toml",
        "[agents.merged]\ndescription=\"project\"\n",
    );
    let found = world.found();
    let said: Vec<_> = found
        .iter()
        .map(|agent| (agent.name.as_str(), agent.description.as_str()))
        .collect();
    assert_eq!(
        said,
        [("all", "sub"), ("merged", "project"), ("two", "repo")]
    );
    assert_eq!(found[1].instructions, "Do it.");
    assert_ne!(found[1].model, RequestedModel::Inherited);
    assert_eq!(found[1].origin, ConfigLevel::Project);
}

/// Nothing of a project Codex does not trust counts, and a configuration Codex would not start with
/// leaves no role, whichever layer it is of.
#[test]
fn an_untrusted_project_gives_none_and_a_broken_configuration_leaves_none() {
    let mut world = World::new();
    world.role(".codex/agents/own.toml", "own", "home", "");
    world.role("work/.codex/agents/own.toml", "own", "project", "");
    let trusting = world.config.clone();
    world.config = trusting.replace("trusted", "untrusted");
    assert_eq!(world.described(), pairs(&[("own", "home")]));
    world.config = trusting.clone();
    assert_eq!(world.described(), pairs(&[("own", "project")]));
    world.write("work/.codex/config.toml", "= broken");
    assert!(world.found().is_empty());
    world.write("work/.codex/config.toml", "agents = 3");
    assert!(world.found().is_empty());
    // A setting this build does not know is one Codex may.
    world.write("work/.codex/config.toml", "agents = { a = 3 }");
    assert_eq!(world.described(), pairs(&[("own", "project")]));
    world.write("work/.codex/config.toml", "");
    world.config = format!("agents = {{ a = {{ description = 3 }} }}\n{trusting}");
    assert!(world.found().is_empty());
    world.config = "= broken".to_string();
    assert!(world.found().is_empty());
}

/// A file Codex calls malformed is passed over and hides nothing; one with an effort no model has is
/// a role all the same.
#[test]
fn a_file_codex_would_pass_over_is_no_role() {
    let world = World::new();
    for (index, more) in [
        "model=3",
        "sandbox_mode=\"nonsense\"",
        "web_search=true",
        "features=1",
        "hide_agent_reasoning=\"yes\"",
        "nickname_candidates=[]",
        "nickname_candidates=[\"a\",\"a \"]",
        "nickname_candidates=[\"é\"]",
        "= broken",
    ]
    .into_iter()
    .enumerate()
    {
        world.role(&format!(".codex/agents/{index}.toml"), "kept", "bad", more);
    }
    world.role(".codex/agents/blank.toml", "blank", "  ", "");
    world.role(".codex/agents/unnamed.toml", " ", "no name", "");
    world.write(
        ".codex/agents/mute.toml",
        "name=\"mute\"\ndescription=\"x\"\n",
    );
    world.role(
        ".codex/agents/z.toml",
        "kept",
        "good",
        "model_reasoning_effort=\"weird\"\nnickname_candidates=[\"Al-1\"]\n[features]\nx=true\n",
    );
    assert_eq!(world.described(), pairs(&[("kept", "good")]));
    assert_eq!(world.only().effort.as_deref(), Some("weird"));
}

/// A model is of the tier its family stands for, whatever its version; one of no family is unknown.
#[test]
fn a_model_is_of_the_tier_of_its_family() {
    let world = World::new();
    let asked = |model: &str| {
        let line = format!("model={}\n", toml_string(model));
        world.role(".codex/agents/a.toml", "a", "x", &line);
        world.only().model
    };
    for (named, tier) in [
        ("gpt-6-luna", ModelTier::Light),
        ("gpt-5.4-luna", ModelTier::Light),
        ("gpt-6-terra", ModelTier::Everyday),
        ("gpt-6-sol", ModelTier::Strong),
        ("gpt-99-astra", ModelTier::Strongest),
    ] {
        let named = named.to_string();
        assert_eq!(asked(&named), RequestedModel::Tier { tier, named });
    }
    for unknown in ["gpt-5", "sol", "gpt-6-solar", "gpt-next-sol"] {
        let named = RequestedModel::Unknown(unknown.to_string());
        assert_eq!(asked(unknown), named);
    }
    assert_eq!(asked(""), RequestedModel::Inherited);
}

/// What a role's settings keep it from is told; those that keep it from nothing are dropped.
#[test]
fn restricting_settings_become_limits() {
    let world = World::new();
    let limits = |more: &str| {
        world.role(".codex/agents/a.toml", "a", "x", more);
        world.only().limits(AgentId::CLAUDE, Upheld::default())
    };
    assert_eq!(limits("sandbox_mode=\"danger-full-access\"\nweb_search=\"live\"\napproval_policy=\"never\"\npersonality=\"friendly\"\n"), None);
    for read_only in [
        "sandbox_mode=\"read-only\"\n",
        "default_permissions=\":read-only\"\n",
    ] {
        let said = limits(read_only).unwrap();
        assert!(said.contains("change no file") && said.contains("uses the network"));
    }
    let all = limits(
        "sandbox_mode=\"workspace-write\"\nweb_search=\"disabled\"\n[sandbox_workspace_write]\nwritable_roots=[\"/data\"]\n[features]\nshell_tool=false\n",
    )
    .unwrap();
    for said in [
        "outside the working directory, `/data` and",
        "uses the network",
        "Do not search the web",
        "Run no command, in a shell or otherwise",
        "Claude Code does not enforce them",
    ] {
        assert!(all.contains(said), "{said}: {all}");
    }
    assert!(!all.contains("Using the shell only"));
}

/// A link out of the project is told by its file's name and not read; one of the user's own is
/// followed.
#[cfg(unix)]
#[test]
fn a_link_out_of_the_project_is_marked_and_not_read() {
    let world = World::new();
    world.role("elsewhere/r.toml", "stated", "secret", "");
    let link = |dir: PathBuf, name: &str| {
        std::fs::create_dir_all(&dir).unwrap();
        std::os::unix::fs::symlink(world.home.join("elsewhere/r.toml"), dir.join(name)).unwrap();
    };
    link(world.cwd.join(".codex/agents"), "out.toml");
    link(world.home.join(".codex/agents"), "own.toml");
    let found = world.found();
    assert_eq!(found.len(), 2, "{:?}", world.repo);
    let out = found.iter().find(|agent| agent.name == "out").unwrap();
    assert_eq!(out.not_read, Some(Hindrance::OutsideProject));
    assert!(out.description.is_empty() && out.instructions.is_empty());
    let own = found.iter().find(|agent| agent.name == "stated").unwrap();
    assert_eq!(own.not_read, None);
}

/// Every way of restricting an agent is said: the workspace profile as the sandbox mode it stands
/// for, one of the user's own by its name, and no network unless the settings give it.
#[test]
fn permission_profiles_and_the_network_become_limits() {
    let world = World::new();
    let limits = |more: &str| {
        world.role(".codex/agents/a.toml", "a", "x", more);
        world.only().limits(AgentId::CLAUDE, Upheld::default())
    };
    let workspace = limits("default_permissions=\":workspace\"\n").unwrap();
    assert!(workspace.contains("outside the working directory and the system's"));
    assert!(workspace.contains("uses the network"));
    let open = limits(
        "sandbox_mode=\"workspace-write\"\n[sandbox_workspace_write]\nnetwork_access=true\n",
    );
    assert!(!open.unwrap().contains("network"));
    let named = limits("default_permissions=\"audit\"\n").unwrap();
    assert!(named.contains("`[permissions.audit]`") && named.contains("a.toml"));
    assert_eq!(
        limits("default_permissions=\":danger-full-access\"\n"),
        None
    );
}

/// A field this build does not know costs no role: the agent is told where to read it. One it does
/// know is still held to its type.
#[test]
fn an_unknown_field_is_told_to_the_agent() {
    let world = World::new();
    world.role(".codex/agents/a.toml", "a", "x", "foo_bar=1\nbaz={}\n");
    let said = world
        .only()
        .limits(AgentId::CLAUDE, Upheld::default())
        .unwrap();
    assert!(
        said.contains("`baz`, `foo_bar`") && said.contains("a.toml"),
        "{said}"
    );
    world.role(".codex/agents/a.toml", "a", "x", "foo_bar=1\nmodel=3\n");
    assert!(world.found().is_empty());
}

/// What a trusted repository's configuration names outside the repository is told of and not read,
/// from a subdirectory too, a directory once and not by what is in it.
#[cfg(unix)]
#[test]
fn nothing_outside_the_repository_is_read_from_a_subdirectory() {
    let world = World::new();
    world.role("elsewhere/in/r.toml", "stated", "secret", "");
    world.role("elsewhere/in/s.toml", "other", "secret", "");
    world.write(
        "work/.codex/config.toml",
        "[agents.table]\ndescription=\"D\"\nconfig_file=\"../../elsewhere/in/r.toml\"\n",
    );
    let agents = world.home.join("work/.codex/agents");
    std::fs::create_dir_all(&agents).unwrap();
    for (target, name) in [
        ("in/r.toml", "file.toml"),
        ("in", "kit"),
        ("in/r.toml", "notes.md"),
    ] {
        std::os::unix::fs::symlink(world.home.join("elsewhere").join(target), agents.join(name))
            .unwrap();
    }
    let found = world.found();
    let names: Vec<_> = found.iter().map(|agent| agent.name.as_str()).collect();
    assert_eq!(names, ["file", "table", "kit"]);
    assert!(found
        .iter()
        .all(|agent| agent.not_read == Some(Hindrance::OutsideProject)
            && agent.instructions.is_empty()));
}

/// A file that is too large or no text is told of, one a table names by the table's key and one below
/// `agents` by its own name, and leaves a role of its name from another layer in place. A malformed
/// one, or one that is not there, a link to none included, is not told of.
#[test]
fn a_role_file_that_cannot_be_read_is_told_of_and_a_malformed_one_is_not() {
    let mut world = World::new();
    let large = "#".repeat(crate::adapter::files::SMALL_FILE_LIMIT + 1);
    world.write(".codex/agents/large.toml", &large);
    world.write(".codex/r/table.toml", &large);
    world.write(".codex/agents/broken.toml", "name = ");
    world.write(".codex/agents/wrong.toml", "name = 1\n");
    world.write(".codex/agents/unnamed.toml", "description = \"D\"\n");
    world.role(".codex/agents/kept.toml", "kept", "of the home", "");
    std::fs::create_dir_all(world.cwd.join(".codex/agents")).unwrap();
    std::fs::write(world.cwd.join(".codex/agents/kept.toml"), b"\xff\xfe").unwrap();
    #[cfg(unix)]
    for layer in [&*world.home, &*world.cwd] {
        let link = layer.join(".codex/agents/link.toml");
        std::os::unix::fs::symlink("nowhere.toml", link).unwrap();
    }
    world.config.push_str(
        r#"
[agents.named]
description = "D"
config_file = "r/table.toml"
[agents.gone]
description = "D"
config_file = "r/gone.toml"
"#,
    );
    let mut found: Vec<_> = world
        .found()
        .into_iter()
        .map(|agent| (agent.name, agent.not_read, agent.origin))
        .collect();
    found.sort_by_key(|(name, not_read, _)| (name.clone(), not_read.is_some()));
    let unreadable = Some(Hindrance::Unreadable);
    let expected = [
        ("kept", None, ConfigLevel::User),
        ("kept", unreadable, ConfigLevel::Project),
        ("large", unreadable, ConfigLevel::User),
        ("named", unreadable, ConfigLevel::User),
    ];
    assert_eq!(
        found,
        expected.map(|(name, not_read, origin)| (name.to_string(), not_read, origin))
    );
}

/// A `config.toml` of a trusted project that a link leads out of the repository costs its own layer
/// alone, and is told of; a directory leading out hides no role of its name.
#[cfg(unix)]
#[test]
fn a_projects_configuration_leading_out_costs_no_other_layer() {
    use std::os::unix::fs::symlink;
    let world = World::new();
    world.role(".codex/agents/a.toml", "a", "of the home", "");
    world.role(".codex/agents/kit.toml", "kit", "of the home", "");
    world.role("work/sub/.codex/agents/b.toml", "b", "of the directory", "");
    world.role("elsewhere/in/r.toml", "r", "secret", "");
    world.write("elsewhere/config.toml", "[agents.x]\ndescription=\"D\"\n");
    std::fs::create_dir_all(world.repo.join(".codex")).unwrap();
    symlink(
        world.home.join("elsewhere/config.toml"),
        world.repo.join(".codex/config.toml"),
    )
    .unwrap();
    symlink(
        world.home.join("elsewhere/in"),
        world.cwd.join(".codex/agents/kit"),
    )
    .unwrap();
    let found = world.found();
    let seen: Vec<_> = found
        .iter()
        .map(|agent| (agent.name.as_str(), agent.not_read))
        .collect();
    let outside = Some(Hindrance::OutsideProject);
    assert_eq!(
        seen,
        [
            ("a", None),
            ("b", None),
            ("kit", None),
            (".codex/config.toml", outside),
            ("kit", outside),
        ]
    );
}
