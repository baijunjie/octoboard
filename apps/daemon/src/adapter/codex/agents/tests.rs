use std::path::Path;

use super::super::{CodexProvider, PrivateServerPlan};
use super::*;
use crate::adapter::tests::{spec_fixture, SpecFixture};
use crate::adapter::{AgentProvider, LaunchPlan};
use crate::extensions::launch::PluginDir;
use crate::protocol::{ItemPlace, ItemSource, SkippedItemKind};
use crate::providers::{codex, ProviderSettings, SettingValue};

/// The user's Claude Code configuration, or its plugin `plugin`, as the user is told of it.
fn claudes(plugin: Option<&str>) -> ItemSource {
    ItemSource {
        place: ItemPlace::User,
        agent: Some(AgentId::CLAUDE.label().to_string()),
        plugin: plugin.map(str::to_string),
    }
}

const CATALOGUE: &str = include_str!("../../../../testdata/codex_debug_models.json");

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// Codex's settings as they are until the user chooses.
fn default_settings() -> ProviderSettings {
    let settings = AgentId::CODEX.descriptor().settings;
    ProviderSettings::new(
        settings
            .iter()
            .map(|setting| (setting.id.to_string(), setting.in_effect(None))),
    )
}

/// Codex's own roles are found wherever it reads them: built in, in the tables of its configuration
/// by key and by the name their file states, and in role files at any depth, the home's and those of
/// every project directory.
#[test]
fn codexs_own_roles_are_found_in_all_its_places() {
    let scratch = crate::test_support::ScratchDir::new("codex-own-roles");
    let base = crate::hostfs::canonical(&scratch).unwrap();
    let (home, repo) = (base.join("home"), base.join("repo"));
    let cwd = repo.join("sub");
    std::fs::create_dir_all(repo.join(".git")).unwrap();
    std::fs::create_dir_all(&cwd).unwrap();
    let role = |name: &str| format!("name = \"{name}\"\ndescription = \"D\"\n");
    write(&home.join("agents/a.toml"), &role(" filed "));
    write(&home.join("agents/in/.deep/b.toml"), &role("nested"));
    write(&home.join("agents/broken.toml"), "= no toml");
    write(&home.join("other.toml"), &role("stated"));
    write(
        &home.join("config.toml"),
        "[agents]\nmax_threads = 4\n[agents.keyed]\nconfig_file = \"other.toml\"\n",
    );
    write(&repo.join(".codex/agents/a.toml"), &role("of-repo"));
    write(&cwd.join(".codex/agents/a.toml"), &role("of-cwd"));
    write(
        &repo.join(".codex/config.toml"),
        "[agents.repo-table]\ndescription = \"D\"\n",
    );
    write(&base.join(".codex/agents/a.toml"), &role("above-the-repo"));
    let config = super::super::config::read_config(&home);
    let layers = layers(&home, &config, &cwd, &[], Reading::Names);
    let names = own_role_names(&layers, &home);
    let expected = [
        "default",
        "explorer",
        "filed",
        "keyed",
        "nested",
        "of-cwd",
        "of-repo",
        "repo-table",
        "stated",
        "worker",
    ];
    assert_eq!(
        names.iter().map(String::as_str).collect::<Vec<_>>(),
        expected
    );
}

/// The launch's fixture with a Codex home holding the models' cache and a Claude Code configuration
/// with `agents`, by file name.
fn fixture(agents: &[(&str, &str)]) -> SpecFixture {
    let mut fixture = spec_fixture();
    let home = fixture.scratch.join("codex-home");
    write(&home.join(codex::CODEX_MODELS_CACHE), CATALOGUE);
    let claude = fixture.scratch.join("claude");
    for (file, text) in agents {
        write(&claude.join("agents").join(file), text);
    }
    fixture.config_dir = Some(home);
    fixture.settings = default_settings();
    fixture.shell_env.insert(
        "CLAUDE_CONFIG_DIR".to_string(),
        claude.to_string_lossy().into_owned(),
    );
    fixture
}

fn compatible(fixture: &mut SpecFixture) {
    let on = ProviderSettings::new([(
        "claude_compatibility".to_string(),
        Some(SettingValue::Switch(true)),
    )]);
    fixture.compatibility_sources = crate::adapter::compatibility_sources_of(AgentId::CODEX, &on);
}

/// The roles an argument list names to Codex, read back from their files.
fn roles_of(args: &[String]) -> Vec<toml::Table> {
    let Some(value) = args.iter().find(|arg| arg.starts_with("agents={")) else {
        return Vec::new();
    };
    let table: toml::Table = value.parse().expect("an inline table");
    let mut roles: Vec<toml::Table> = table["agents"]
        .as_table()
        .unwrap()
        .iter()
        .map(|(name, entry)| {
            let file = entry["config_file"].as_str().unwrap();
            let role: toml::Table = std::fs::read_to_string(file).unwrap().parse().unwrap();
            assert_eq!(role["name"].as_str(), Some(name.as_str()));
            role
        })
        .collect();
    roles.sort_by_key(|role| role["name"].as_str().unwrap().to_string());
    roles
}

fn names_of(args: &[String]) -> Vec<String> {
    roles_of(args)
        .iter()
        .map(|role| role["name"].as_str().unwrap().to_string())
        .collect()
}

fn server_args(plan: &LaunchPlan) -> (&[String], &[String]) {
    let server: &PrivateServerPlan = plan
        .private_server
        .as_ref()
        .expect("a private server")
        .as_any()
        .downcast_ref()
        .expect("Codex's plan");
    (&server.args, &server.tui_args)
}

const REVIEWER: &str = "---\nname: reviewer\ndescription: Reviews.\nmodel: opus\neffort: high\n\
                        tools: Read, Grep\n---\nReview it all.\n";

/// With compatibility on, Claude Code's agents are roles of every form of the launch, each with its
/// model, effort, instructions, limits and what binds it in this session, but nothing of the
/// session's own role description; and Codex is not sent to look for them.
#[test]
fn claude_codes_agents_are_roles_of_the_launch() {
    let mut fixture = fixture(&[("reviewer.md", REVIEWER)]);
    let off = CodexProvider.plan(&fixture.spec()).unwrap();
    assert!(roles_of(&off.args).is_empty() && off.given.is_none());

    compatible(&mut fixture);
    let plan = CodexProvider.plan(&fixture.spec()).unwrap();
    let (server, terminal) = server_args(&plan);
    for args in [&plan.args[..], server, terminal] {
        assert_eq!(names_of(args), ["reviewer"]);
    }
    assert!(plan.given.is_none());
    let role = &roles_of(&plan.args)[0];
    assert_eq!(role["description"].as_str(), Some("Reviews."));
    assert_eq!(role["model"].as_str(), Some("gpt-6-astra"));
    assert_eq!(role["model_reasoning_effort"].as_str(), Some("high"));
    let text = role["developer_instructions"].as_str().unwrap();
    assert!(text.starts_with("Review it all."));
    assert!(text.contains("`Read`, `Grep`"));
    assert!(text.contains("hand the result back to the agent that started you"));
    assert!(text.contains("permissions.deny"));
    let description = crate::session_tools::role::role_description(
        fixture.kind,
        fixture.owner.as_ref(),
        AgentId::CODEX,
        &fixture.spec().role_options(),
    );
    for paragraph in description.split("\n\n").filter(|part| part.len() > 40) {
        assert!(!text.contains(paragraph), "{paragraph}");
    }
    let told = |args: &[String], text: &str| args.iter().any(|arg| arg.contains(text));
    assert!(told(
        &plan.args,
        "added to the kinds of agent you can start"
    ));
    assert!(told(server, "added to the kinds of agent you can start"));
}

/// The library's agents are given with compatibility off, without a word of Claude Code's
/// configuration; of one name the source's is kept, a role of Codex's own over either, and the loser
/// is told of.
#[test]
fn the_librarys_agents_are_given_and_the_loser_of_a_name_is_told_of() {
    let explorer = "---\nname: explorer\ndescription: D\n---\nX\n";
    let mut fixture = fixture(&[("explorer.md", explorer), ("reviewer.md", REVIEWER)]);
    let kit = fixture.scratch.join("kit");
    let plain = "---\ndescription: Checks.\n---\nCheck.\n";
    write(&kit.join("agents/check.md"), plain);
    write(&kit.join("agents/sub/check.md"), plain);
    write(
        &kit.join("agents/sub/again.md"),
        "---\nname: check\ndescription: D\n---\nX\n",
    );
    fixture.extensions.agent_plugins = vec![PluginDir {
        name: "kit".to_string(),
        package: "kit".to_string(),
        dir: kit,
    }];
    let plan = CodexProvider.plan(&fixture.spec()).unwrap();
    assert_eq!(names_of(&plan.args), ["kit:check", "kit:sub:check"]);
    let text = roles_of(&plan.args)[0]["developer_instructions"].to_string();
    assert!(text.contains("Check.") && !text.contains("permissions.deny"));

    compatible(&mut fixture);
    let plan = CodexProvider.plan(&fixture.spec()).unwrap();
    assert_eq!(
        names_of(&plan.args),
        ["kit:check", "kit:sub:check", "reviewer"]
    );
    let skipped: Vec<_> = plan
        .given
        .unwrap()
        .skipped
        .into_iter()
        .map(|item| (item.kind, item.name, item.reason, item.source, item.kept))
        .collect();
    let kind = SkippedItemKind::Agent;
    let librarys = ItemSource::library(Some("kit".to_string()));
    assert_eq!(
        skipped,
        [
            (
                kind,
                "explorer".to_string(),
                SkipReason::NameTaken,
                Some(claudes(None)),
                None
            ),
            (
                kind,
                "kit:sub:check".to_string(),
                SkipReason::NameRepeated,
                Some(librarys.clone()),
                Some(librarys)
            ),
        ]
    );
}

/// Without the models' cache an agent is given on its starter's model, and told of apart from what is
/// left out.
#[test]
fn an_agent_whose_model_cannot_be_matched_is_given_and_told_of() {
    let mut fixture = fixture(&[("reviewer.md", REVIEWER)]);
    compatible(&mut fixture);
    let home = fixture.config_dir.clone().unwrap();
    std::fs::remove_file(home.join(codex::CODEX_MODELS_CACHE)).unwrap();
    let plan = CodexProvider.plan(&fixture.spec()).unwrap();
    let role = &roles_of(&plan.args)[0];
    assert!(!role.contains_key("model") && !role.contains_key("model_reasoning_effort"));
    let given = plan.given.unwrap();
    assert!(given.skipped.is_empty());
    assert_eq!(
        given.on_starters_model,
        [UnmatchedModel {
            agent: "reviewer".to_string(),
            model: "opus".to_string(),
        }]
    );
}

/// An agent of Claude Code's configuration wins over the library's of its name, a plugin of one name
/// being enabled in Claude Code too, and the role files are those of the latest plan alone.
#[test]
fn claude_codes_agent_wins_over_the_librarys_of_its_name() {
    let mut fixture = fixture(&[("reviewer.md", REVIEWER)]);
    let claude = fixture.scratch.join("claude");
    let enabled = claude.join("cache/kit");
    write(&enabled.join("agents/check.md"), "Claude Code's own.");
    let installed = serde_json::json!({"version": 2, "plugins": {
        "kit@m": [{"scope": "user", "installPath": &enabled}]
    }});
    write(
        &claude.join("plugins/installed_plugins.json"),
        &installed.to_string(),
    );
    write(
        &claude.join("settings.json"),
        r#"{"enabledPlugins": {"kit@m": true}}"#,
    );
    let library = fixture.scratch.join("library/kit");
    write(&library.join("agents/check.md"), "The library's.");
    fixture.extensions.agent_plugins = vec![PluginDir {
        name: "kit".to_string(),
        package: "kit".to_string(),
        dir: library,
    }];
    compatible(&mut fixture);
    let plan = CodexProvider.plan(&fixture.spec()).unwrap();
    assert_eq!(names_of(&plan.args), ["kit:check", "reviewer"]);
    let text = roles_of(&plan.args)[0]["developer_instructions"].to_string();
    assert!(text.contains("Claude Code's own."), "{text}");
    let skipped = plan.given.expect("the loser is told of").skipped;
    assert_eq!(skipped.len(), 1);
    assert_eq!(skipped[0].name, "kit:check");
    assert_eq!(skipped[0].reason, SkipReason::NameRepeated);
    assert_eq!(
        skipped[0].source,
        Some(ItemSource::library(Some("kit".to_string())))
    );
    assert_eq!(skipped[0].kept, Some(claudes(Some("kit"))));

    // A later plan of the launch leaves no role file of an earlier one behind.
    std::fs::remove_file(claude.join("agents/reviewer.md")).unwrap();
    let plan = CodexProvider.plan(&fixture.spec()).unwrap();
    assert_eq!(names_of(&plan.args), ["kit:check"]);
    let files = std::fs::read_dir(fixture.scratch.join(ROLES_DIR)).unwrap();
    assert_eq!(files.count(), 1);
}

/// A project's agent that a link leads out of the project to, and one that cannot be read, are told of
/// and are no roles.
#[cfg(unix)]
#[test]
fn an_agent_that_is_not_read_is_no_role_and_is_told_of() {
    let mut fixture = fixture(&[]);
    let outside = fixture.scratch.join("elsewhere.md");
    write(&outside, REVIEWER);
    std::fs::create_dir_all(fixture.cwd.join(".git")).unwrap();
    let agents = fixture.cwd.join(".claude/agents");
    std::fs::create_dir_all(&agents).unwrap();
    std::os::unix::fs::symlink(&outside, agents.join("linked.md")).unwrap();
    std::fs::write(agents.join("binary.md"), b"\xff\xfe").unwrap();
    compatible(&mut fixture);
    let plan = CodexProvider.plan(&fixture.spec()).unwrap();
    assert!(names_of(&plan.args).is_empty());
    let mut skipped: Vec<_> = plan
        .given
        .expect("told of")
        .skipped
        .into_iter()
        .map(|item| (item.name, item.kind, item.reason))
        .collect();
    skipped.sort_by(|a, b| a.0.cmp(&b.0));
    let agent = SkippedItemKind::Agent;
    assert_eq!(
        skipped,
        [
            ("binary".to_string(), agent, SkipReason::Unreadable),
            ("linked".to_string(), agent, SkipReason::OutsideProject),
        ]
    );
}

/// The effort the session would hand an agent counts whether the launch or Codex's configuration
/// sets it, the launch's first: an agent whose model does not take it is given one the model takes.
#[test]
fn the_sessions_effort_is_the_launchs_or_else_the_configured_one() {
    let haiku = "---\nname: quick\ndescription: D\nmodel: haiku\n---\nX\n";
    let mut fixture = fixture(&[("quick.md", haiku)]);
    compatible(&mut fixture);
    let effort = |fixture: &SpecFixture| {
        let plan = CodexProvider.plan(&fixture.spec()).unwrap();
        let role = roles_of(&plan.args).remove(0);
        assert_eq!(role["model"].as_str(), Some("gpt-6-luna"));
        role.get("model_reasoning_effort")
            .and_then(|effort| effort.as_str().map(str::to_string))
    };
    // Nothing set: the model's own default, as other offered models take efforts it does not.
    assert_eq!(effort(&fixture).as_deref(), Some("medium"));
    let home = fixture.config_dir.clone().unwrap();
    write(
        &home.join("config.toml"),
        "model_reasoning_effort = \"ultra\"\n",
    );
    assert_eq!(effort(&fixture).as_deref(), Some("max"));
    fixture.effort = Some("low".to_string());
    assert_eq!(effort(&fixture).as_deref(), Some("low"));
}

/// The names left out of `plan`, each with why.
fn skipped_of(plan: LaunchPlan) -> Vec<(String, SkipReason)> {
    let given = plan.given.expect("told of");
    given
        .skipped
        .into_iter()
        .map(|item| (item.name, item.reason))
        .collect()
}

fn named(name: &str) -> String {
    let name = serde_json::json!(name);
    format!("---\nname: {name}\ndescription: D\n---\nX\n")
}

/// A name that Codex takes for one of the settings of its agents costs that agent alone, as does one
/// that is Codex's own but for the white space around it, a table's file below `~/` naming one too;
/// one with a character TOML does not allow as it is reaches Codex.
#[test]
fn a_name_that_would_keep_codex_from_starting_or_replace_its_own_is_left_out() {
    let mut fixture = fixture(&[
        ("a.md", &named("enabled")),
        ("b.md", &named("job_max_runtime_seconds")),
        ("c.md", &named(" worker ")),
        ("d.md", &named("tilde")),
        ("e.md", &named("del\u{7f}")),
    ]);
    compatible(&mut fixture);
    let user = fixture.scratch.join("user");
    fixture
        .shell_env
        .insert("HOME".to_string(), user.to_string_lossy().into_owned());
    write(&user.join("roles/t.toml"), "name = \"tilde\"\n");
    let home = fixture.config_dir.clone().unwrap();
    write(
        &home.join("config.toml"),
        "[agents.key]\ndescription = \"D\"\nconfig_file = \"~/roles/t.toml\"\n",
    );
    let plan = CodexProvider.plan(&fixture.spec()).unwrap();
    assert_eq!(names_of(&plan.args), ["del\u{7f}"]);
    assert_eq!(
        skipped_of(plan),
        [
            ("enabled".to_string(), SkipReason::NameUnusable),
            (
                "job_max_runtime_seconds".to_string(),
                SkipReason::NameUnusable
            ),
            ("worker".to_string(), SkipReason::NameTaken),
            ("tilde".to_string(), SkipReason::NameTaken),
        ]
    );
}

/// The agents beyond what the command line holds are told of, and the rest are given.
#[test]
fn agents_stop_where_the_command_line_is_full() {
    let mut fixture = fixture(&[]);
    let kit = fixture.scratch.join("kit");
    let long = "n".repeat(200);
    for n in 0..500 {
        write(
            &kit.join(format!("agents/{n:03}.md")),
            &named(&format!("{long}{n:03}")),
        );
    }
    // Read after the others: one of the name of the first agent, which is given, and one of the name
    // of the last, which has no room.
    for (file, n) in [("zz-first.md", 0), ("zz-last.md", 499)] {
        write(
            &kit.join("agents").join(file),
            &named(&format!("{long}{n:03}")),
        );
    }
    fixture.extensions.agent_plugins = vec![PluginDir {
        name: "kit".to_string(),
        package: "kit".to_string(),
        dir: kit,
    }];
    let plan = CodexProvider.plan(&fixture.spec()).unwrap();
    assert!(crate::adapter::fits_beside(&plan.args, COMMAND_LINE_ROOM));
    let given = names_of(&plan.args).len();
    let skipped = plan.given.expect("told of").skipped;
    assert!(given > 0 && !skipped.is_empty());
    assert_eq!(given + skipped.len(), 502);
    let (repeated, no_room): (Vec<_>, Vec<_>) = skipped
        .into_iter()
        .partition(|item| item.reason == SkipReason::NameRepeated);
    let librarys = Some(ItemSource::library(Some("kit".to_string())));
    let [repeated] = &repeated[..] else {
        panic!("one repeated: {repeated:?}")
    };
    assert_eq!(repeated.name, format!("kit:{long}000"));
    assert_eq!(repeated.kept, librarys);
    // Nothing has the name of one that had no room, so none is told of as repeating it.
    assert!(no_room.iter().all(|item| item.reason == SkipReason::NoRoom
        && item.source == librarys
        && item.kept.is_none()));
    let last = format!("kit:{long}499");
    assert_eq!(no_room.iter().filter(|item| item.name == last).count(), 2);
}

/// The agents are told of as given only where one of the source's is: with none, Codex is sent to look
/// for them itself, whatever a plugin of the library gives.
#[test]
fn agents_none_of_which_is_given_are_told_of_as_ones_to_find() {
    let given = "added to the kinds of agent you can start";
    for (name, is_given) in [("reviewer", true), ("explorer", false)] {
        let mut fixture = fixture(&[("one.md", &named(name))]);
        compatible(&mut fixture);
        let kit = fixture.scratch.join("kit");
        write(&kit.join("agents/other.md"), &named("other"));
        fixture.extensions.agent_plugins = vec![PluginDir {
            name: "kit".to_string(),
            package: "kit".to_string(),
            dir: kit,
        }];
        let plan = CodexProvider.plan(&fixture.spec()).unwrap();
        let (server, terminal) = server_args(&plan);
        for args in [&plan.args[..], server, terminal] {
            assert!(names_of(args).contains(&"kit:other".to_string()));
            assert_eq!(
                args.iter().any(|arg| arg.contains(given)),
                is_given,
                "{name}"
            );
        }
    }
}

/// Where Codex refuses the override of its agents, whichever key it names, the reduced launch goes
/// without the agents alone, and Codex is sent to look for them.
#[test]
fn a_launch_whose_agents_codex_refuses_goes_without_them() {
    let mut fixture = fixture(&[("reviewer.md", REVIEWER)]);
    compatible(&mut fixture);
    let full = CodexProvider.plan(&fixture.spec()).unwrap();
    for exit in super::super::tests::refused_agents() {
        let output = &exit.output;
        let plan = CodexProvider.reduced_plan(&fixture.spec(), &exit).unwrap();
        assert!(roles_of(&plan.args).is_empty(), "{output}");
        let hooks = |plan: &LaunchPlan| {
            let hooks = plan.args.iter().filter(|arg| arg.starts_with("hooks."));
            hooks.count()
        };
        assert_eq!(hooks(&plan), hooks(&full), "{output}");
        let (server, _) = server_args(&plan);
        let given = "added to the kinds of agent you can start";
        assert!(roles_of(server).is_empty());
        assert!(!server.iter().any(|arg| arg.contains(given)));
    }
}

/// An agent on the starter's model and effort is measured by those a trusted project sets, not an
/// untrusted one.
#[test]
fn a_trusted_projects_configuration_sets_the_sessions_effort() {
    let haiku = "---\nname: quick\ndescription: D\nmodel: haiku\n---\nX\n";
    let mut fixture = fixture(&[("quick.md", haiku)]);
    compatible(&mut fixture);
    let cwd = crate::hostfs::canonical(&fixture.cwd).unwrap();
    std::fs::create_dir_all(cwd.join(".git")).unwrap();
    write(
        &cwd.join(".codex/config.toml"),
        "model_reasoning_effort = \"low\"\n",
    );
    let home = fixture.config_dir.clone().unwrap();
    for (trust, expected) in [("trusted", "low"), ("untrusted", "medium")] {
        write(
            &home.join("config.toml"),
            &format!(
                "[projects.{}]\ntrust_level = \"{trust}\"\n",
                toml_string(&cwd.to_string_lossy())
            ),
        );
        let plan = CodexProvider.plan(&fixture.spec()).unwrap();
        let role = roles_of(&plan.args).remove(0);
        assert_eq!(role["model_reasoning_effort"].as_str(), Some(expected));
    }
}
