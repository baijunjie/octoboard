//! A launch's skills given through the private server, against a loopback stand-in that lists
//! skills as Codex 0.175.0 was measured to.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use super::*;
use crate::adapter::codex::context_hook::{output, ContextHook};
use crate::adapter::codex::private_server::{NativeSkill, NativeSkills, ResumePermissions};
use crate::adapter::skills::read_front_matter;
use crate::extensions::launch::LaunchSkill;
use crate::extensions::outcome::GivenExtensions;
use crate::protocol::{ItemSource, SkipReason, SkippedItemKind};
use crate::session::term::PrivateServer;
use crate::test_support::ScratchDir;

/// What the stand-in has and does.
#[derive(Default)]
struct Catalog {
    /// Codex's own skills, and whether each is enabled.
    own: Vec<(&'static str, bool)>,
    /// The names its configuration turns off.
    off: Vec<&'static str>,
    /// The method it refuses.
    refuses: Option<&'static str>,
    /// The file of its own skills, where it is one of the test's.
    own_file: Option<PathBuf>,
}

/// The skill directories below `root`, links followed.
fn found(root: &Path, into: &mut Vec<PathBuf>) {
    let root = crate::hostfs::canonical(root).expect("a root there is");
    if root.join("SKILL.md").is_file() {
        into.push(root.join("SKILL.md"));
    }
    for entry in std::fs::read_dir(&root).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            found(&path, into);
        }
    }
}

impl Catalog {
    fn answer(&self, roots: &mut Vec<PathBuf>, method: &str, params: &Value) -> Answer {
        if self.refuses == Some(method) {
            return Answer::Coded(-32600, "unknown method");
        }
        match method {
            "hooks/list" => Answer::Result(json!({"data":[{"hooks":[{"handlerType":"command",
                "source":"sessionFlags","command":"the-hook",
                "key":"/<session-flags>/config.toml:stop:0:0","currentHash":"sha256:h"}]}]})),
            "thread/resume" => Answer::Result(json!({"thread":{"id":"thread-1"}})),
            "skills/extraRoots/set" => {
                *roots = serde_json::from_value(params["extraRoots"].clone()).unwrap();
                Answer::Result(json!({}))
            }
            "skills/list" => {
                assert_eq!(params["cwds"].as_array().map(Vec::len), Some(1));
                let mut skills: Vec<Value> = self
                    .own
                    .iter()
                    .map(|(name, enabled)| {
                        let file = self.own_file.clone();
                        let file = file.unwrap_or_else(|| format!("/own/{name}/SKILL.md").into());
                        json!({"name": name, "enabled": enabled, "path": file})
                    })
                    .collect();
                let mut errors = Vec::new();
                let mut files = Vec::new();
                roots.iter().for_each(|root| found(root, &mut files));
                for file in files {
                    let front = read_front_matter(&file, None);
                    if front.description.is_none() {
                        errors
                            .push(json!({"path": file, "message": "missing field `description`"}));
                        continue;
                    }
                    let name = front.name.unwrap_or_else(|| {
                        let dir = file.parent().unwrap().file_name().unwrap();
                        dir.to_string_lossy().into_owned()
                    });
                    let enabled = !self.off.contains(&name.as_str());
                    skills.push(json!({"name": name, "enabled": enabled, "path": file}));
                }
                Answer::Result(json!({"data":[{"skills": skills, "errors": errors}]}))
            }
            _ => Answer::Result(json!({"data": []})),
        }
    }
}

fn skill(library: &Path, dir: &str, name: &str, front: &str) -> LaunchSkill {
    let dir = library.join(dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("SKILL.md"), format!("---\n{front}\n---\n")).unwrap();
    LaunchSkill {
        plugin: None,
        name: name.to_string(),
        description: Some(format!("{name} does.")),
        dir,
    }
}

fn named(library: &Path, dir: &str, name: &str) -> LaunchSkill {
    let front = format!("name: {name}\ndescription: {name} does.");
    skill(library, dir, name, &front)
}

/// A start against the stand-in.
struct Run {
    started: Result<(CodexTransport, Option<GivenExtensions>)>,
    requests: Vec<(String, Value)>,
    /// The command of each server started.
    starts: Vec<String>,
    calls: Vec<String>,
    links: PathBuf,
}

impl Run {
    fn of(catalog: Catalog, skills: Vec<LaunchSkill>, scratch: &Path, resume: bool) -> Self {
        let skills = skills.into_iter().map(NativeSkill::from).collect();
        Self::giving(catalog, skills, scratch, resume)
    }

    fn giving(catalog: Catalog, skills: Vec<NativeSkill>, scratch: &Path, resume: bool) -> Self {
        let (listener, port, token) = listening();
        let mut roots = Vec::new();
        let serving = ServedAll::start(listener, token.clone(), move |method, params| {
            catalog.answer(&mut roots, method, params)
        });
        let host = RecordingHost {
            port,
            token,
            calls: Arc::default(),
            starts: Arc::default(),
        };
        let links = scratch.join("links");
        let plan = PrivateServerPlan {
            args: vec!["-c".into(), "developer_instructions=\"native\"".into()],
            tui_args: Vec::new(),
            task: None,
            hook_command: "the-hook".into(),
            guard_command: None,
            context_commands: Vec::new(),
            resume_thread: resume.then(|| "thread-1".into()),
            resume_permissions: resume.then_some(ResumePermissions {
                profile: ":workspace",
                approval_policy: "on-request",
                reviewer: "user",
            }),
            skills: (!skills.is_empty()).then(|| NativeSkills {
                skills,
                links: links.clone(),
                fallback_instructions: "with-the-index".into(),
                fallback_context: None,
            }),
        };
        let started = CodexTransport::start(
            &ResolvedBinary::new("codex"),
            &plan,
            &HashMap::new(),
            scratch,
            &host,
            "launch",
        );
        let starts = host.starts.lock().unwrap().clone();
        let calls = host.calls.lock().unwrap().clone();
        Self {
            started,
            requests: serving.requests(),
            starts,
            calls,
            links,
        }
    }

    fn outcome(&self) -> &GivenExtensions {
        let (_, given) = self.started.as_ref().expect("the server started");
        given.as_ref().expect("the skills were given")
    }

    fn given(&self) -> Vec<&str> {
        let skills = &self.outcome().skills;
        skills.iter().map(|skill| skill.name.as_str()).collect()
    }

    fn skipped(&self) -> Vec<(&str, SkipReason)> {
        let skipped = &self.outcome().skipped;
        skipped
            .iter()
            .map(|item| (item.name.as_str(), item.reason))
            .collect()
    }

    /// Where each item left out comes from, and where the one in use of its name does.
    fn sources(&self) -> Vec<(Option<ItemSource>, Option<ItemSource>)> {
        let skipped = &self.outcome().skipped;
        skipped
            .iter()
            .map(|item| (item.source.clone(), item.kept.clone()))
            .collect()
    }

    /// The roots of each request that set them.
    fn roots(&self) -> Vec<Vec<PathBuf>> {
        self.requests
            .iter()
            .filter(|(method, _)| method == "skills/extraRoots/set")
            .map(|(_, params)| serde_json::from_value(params["extraRoots"].clone()).unwrap())
            .collect()
    }

    fn methods(&self) -> Vec<&str> {
        self.requests
            .iter()
            .map(|(method, _)| method.as_str())
            .collect()
    }
}

/// Codex's own names are read before anything is given; a taken name and a repeated one are left
/// out, one Codex has turned off is free, names differing in case are two, and a skill whose file
/// states no name keeps the library's. The library's directories are not written to.
#[test]
fn the_skills_are_given_but_those_whose_name_is_taken_or_repeated() {
    let library = ScratchDir::new("codex-given-skills");
    let nameless = skill(&library, "plain/v-1", "plain", "description: Plain.");
    let skills = vec![
        named(&library, "lint/v-1", "lint"),
        named(&library, "taken/v-1", "taken"),
        named(&library, "off/v-1", "off"),
        skill(
            &library,
            "again/v-1",
            "lint",
            "name: lint\ndescription: Other.",
        ),
        named(&library, "upper/v-1", "Lint"),
        nameless,
    ];
    let catalog = Catalog {
        own: vec![("taken", true), ("off", false)],
        ..Catalog::default()
    };
    let run = Run::of(catalog, skills, &library, false);
    assert_eq!(run.given(), ["lint", "off", "Lint", "plain"]);
    assert_eq!(
        run.skipped(),
        [
            ("taken", SkipReason::NameTaken),
            ("lint", SkipReason::NameRepeated)
        ]
    );
    let alone = Some(ItemSource::library(None));
    assert_eq!(
        run.sources(),
        [(alone.clone(), None), (alone.clone(), alone)]
    );
    assert_eq!(
        run.methods()[..3],
        ["skills/list", "skills/extraRoots/set", "skills/list"]
    );
    assert_eq!(run.roots(), [vec![run.links.clone()]]);
    assert_eq!(run.starts.len(), 1);
    assert!(run.starts[0].contains("native") && !run.starts[0].contains("with-the-index"));
    assert_eq!(
        std::fs::read_dir(library.join("lint/v-1")).unwrap().count(),
        1
    );
}

/// What Codex does not take, or its configuration turns off, is left out with Codex's words, and
/// the root is given again without it.
#[test]
fn what_codex_refuses_or_has_turned_off_is_taken_out_of_the_root() {
    let library = ScratchDir::new("codex-refused-skills");
    let skills = vec![
        named(&library, "lint", "lint"),
        skill(&library, "mute", "mute", "name: mute"),
        named(&library, "quiet", "quiet"),
    ];
    let catalog = Catalog {
        off: vec!["quiet"],
        ..Catalog::default()
    };
    let run = Run::of(catalog, skills, &library, false);
    assert_eq!(run.given(), ["lint"]);
    assert_eq!(
        run.skipped(),
        [
            ("mute", SkipReason::NotAccepted),
            ("quiet", SkipReason::TurnedOff)
        ]
    );
    assert_eq!(
        run.outcome().skipped[0].detail.as_deref(),
        Some("missing field `description`")
    );
    assert_eq!(run.roots().len(), 2);
    assert_eq!(std::fs::read_dir(&run.links).unwrap().count(), 1);
}

/// A skill holding another whose name is in use would spoil that one, so it is left out.
#[test]
fn a_skill_holding_one_of_a_name_in_use_is_left_out() {
    let library = ScratchDir::new("codex-nested-skills");
    let outer = named(&library, "outer", "outer");
    named(&library, "outer/inner", "taken");
    let catalog = Catalog {
        own: vec![("taken", true)],
        ..Catalog::default()
    };
    let run = Run::of(catalog, vec![outer], &library, false);
    assert!(run.given().is_empty());
    assert_eq!(run.skipped(), [("outer", SkipReason::HoldsNameTaken)]);
    assert_eq!(run.outcome().skipped[0].other.as_deref(), Some("taken"));
    // With nothing left, the root is taken back.
    assert_eq!(run.roots().last(), Some(&Vec::new()));
}

/// The skills below one that is taken are the session's too, below one given as a copy as well, whose
/// nested ones Codex lists where they lie. Two of one name below different skills cost the later.
#[test]
fn nested_skills_are_the_sessions_and_clash_with_each_other() {
    let library = ScratchDir::new("codex-nested-clash");
    let first = skill(
        &library,
        "first",
        "first",
        "name: first\ndescription: D\ndisable-model-invocation: true",
    );
    named(&library, "first/deep/inner", "inner");
    let second = named(&library, "second", "second");
    named(&library, "second/inner", "inner");
    let skills = vec![first, second, named(&library, "third", "third")];
    let run = Run::of(Catalog::default(), skills, &library, false);
    assert_eq!(run.given(), ["first", "inner", "third"]);
    assert_eq!(run.skipped(), [("second", SkipReason::HoldsNameTaken)]);
    let policy = run.links.join("1/agents/openai.yaml");
    assert!(std::fs::read_to_string(policy)
        .unwrap()
        .contains("allow_implicit_invocation: false"));
    assert!(!library.join("first/agents").exists());
}

/// Skills given that lie in one another share those below the innermost, which are no clash.
#[test]
fn a_skill_below_two_of_those_given_does_not_clash_with_itself() {
    let library = ScratchDir::new("codex-nested-chain");
    let outer = named(&library, "a", "a");
    let inner = named(&library, "a/b", "b");
    named(&library, "a/b/c", "c");
    for skills in [vec![outer.clone(), inner.clone()], vec![inner, outer]] {
        let run = Run::of(Catalog::default(), skills, &library, false);
        let mut given = run.given();
        given.sort();
        assert_eq!(given, ["a", "b", "c"]);
        assert!(run.skipped().is_empty());
    }
}

/// One skill that cannot be linked or copied costs itself alone, with the system's words.
#[test]
fn a_skill_that_cannot_be_prepared_is_told_of_and_the_rest_are_given() {
    let library = ScratchDir::new("codex-unprepared-skill");
    let gone = LaunchSkill {
        plugin: None,
        name: "gone".to_string(),
        description: None,
        dir: library.join("gone"),
    };
    let skills = vec![gone, named(&library, "lint", "lint")];
    let run = Run::of(Catalog::default(), skills, &library, false);
    assert_eq!(run.given(), ["lint"]);
    assert_eq!(run.skipped(), [("gone", SkipReason::NotPrepared)]);
    assert!(run.outcome().skipped[0].detail.is_some());
}

/// A skill only the user is to invoke goes by a name they can type after `$`; one with nothing to make
/// such a name of is told of. A skill the model may load keeps its name.
#[test]
fn a_user_only_skill_goes_by_a_name_that_can_be_called() {
    let library = ScratchDir::new("codex-callable-skills");
    let only = |dir: &str, name: &str| {
        let front = format!("name: {name}\ndescription: D\ndisable-model-invocation: true");
        skill(&library, dir, name, &front)
    };
    let skills = vec![
        only("a", "re view.it"),
        only("b", "日本"),
        named(&library, "c", "sp ace"),
    ];
    let run = Run::of(Catalog::default(), skills, &library, false);
    assert_eq!(run.given(), ["re-view-it", "sp ace"]);
    assert_eq!(run.skipped(), [("日本", SkipReason::NameUnusable)]);
}

/// With every name taken nothing is registered, and the server stays.
#[test]
fn a_library_wholly_taken_registers_nothing() {
    let library = ScratchDir::new("codex-all-taken");
    let catalog = Catalog {
        own: vec![("lint", true)],
        ..Catalog::default()
    };
    let run = Run::of(
        catalog,
        vec![named(&library, "lint", "lint")],
        &library,
        false,
    );
    assert_eq!(run.skipped(), [("lint", SkipReason::NameTaken)]);
    assert!(run.roots().is_empty() && !run.links.exists());
    assert_eq!(run.starts.len(), 1);
}

/// On a resume the skills go to the server started again with the hooks' trust, before the
/// conversation is resumed on it.
#[test]
fn a_resume_gives_the_skills_to_the_restarted_server_before_the_conversation() {
    let library = ScratchDir::new("codex-resumed-skills");
    let skills = vec![named(&library, "lint", "lint")];
    let run = Run::of(Catalog::default(), skills, &library, true);
    assert_eq!(run.given(), ["lint"]);
    assert_eq!(run.starts.len(), 2);
    assert_eq!(
        run.methods(),
        [
            "hooks/list",
            "skills/list",
            "skills/extraRoots/set",
            "skills/list",
            "thread/resume"
        ]
    );
}

/// A server that has no such method, for the listing or the root, is started again with the index
/// in its instructions and stays the session's: nothing is given natively then, and a resume keeps
/// the hooks' trust.
#[test]
fn a_server_that_refuses_the_skills_is_started_again_with_their_index() {
    for (refuses, resume) in [
        ("skills/list", false),
        ("skills/extraRoots/set", false),
        ("skills/extraRoots/set", true),
    ] {
        let library = ScratchDir::new("codex-refusing-server");
        let catalog = Catalog {
            refuses: Some(refuses),
            ..Catalog::default()
        };
        let skills = vec![named(&library, "lint", "lint")];
        let run = Run::of(catalog, skills, &library, resume);
        let (_, given) = run.started.as_ref().expect("the server started");
        assert_eq!(*given, None, "{refuses}");
        let (last, before) = run.starts.split_last().unwrap();
        assert_eq!(before.len(), 1 + usize::from(resume), "{refuses}");
        assert!(before.iter().all(|start| start.contains("native")));
        assert!(last.contains("with-the-index") && !last.contains("native"));
        assert_eq!(last.contains("hooks.state="), resume);
        // Each server but the last was ended before the next was started.
        let ended = run.calls.iter().filter(|call| *call == "end server");
        assert_eq!(ended.count(), before.len(), "{refuses}");
        assert_eq!(run.calls.last().map(String::as_str), Some("start"));
        let refused = run
            .methods()
            .iter()
            .filter(|call| **call == refuses)
            .count();
        assert_eq!(refused, 1, "{refuses}");
    }
}

/// A launch with no library skill asks the server nothing about skills.
#[test]
fn a_launch_without_library_skills_registers_nothing() {
    let library = ScratchDir::new("codex-no-skills");
    let run = Run::of(Catalog::default(), Vec::new(), &library, false);
    assert!(run.started.as_ref().unwrap().1.is_none());
    let asked: HashSet<_> = run.methods().into_iter().collect();
    assert!(!asked.iter().any(|method| method.starts_with("skills/")));
    assert_eq!(run.starts.len(), 1);
}

/// What the launch knows Codex cannot use is told of and never given, and leaves its name to the
/// next; a skill only the user may invoke says so to Codex beside a copy of its file.
#[test]
fn an_unusable_skill_is_told_of_and_a_users_own_one_is_marked() {
    let scratch = ScratchDir::new("codex-unusable-skills");
    let unusable = |dir: &str, name: &str, reason| NativeSkill {
        unusable: Some((reason, None)),
        ..named(&scratch, dir, name).into()
    };
    let skills = vec![
        unusable("a", "diff", SkipReason::RunsCommands),
        NativeSkill {
            kind: SkippedItemKind::Command,
            ..unusable("b", "taken", SkipReason::OwnHooks)
        },
        NativeSkill {
            user_only: true,
            ..named(&scratch, "c", "deploy").into()
        },
        named(&scratch, "d", "diff").into(),
    ];
    let catalog = Catalog {
        own: vec![("taken", true)],
        ..Catalog::default()
    };
    let run = Run::giving(catalog, skills, &scratch, false);
    assert_eq!(run.given(), ["deploy", "diff"]);
    assert_eq!(
        run.skipped(),
        [
            ("diff", SkipReason::RunsCommands),
            ("taken", SkipReason::NameTaken)
        ]
    );
    let kinds: Vec<_> = run.outcome().skipped.iter().map(|item| item.kind).collect();
    assert_eq!(kinds, [SkippedItemKind::Skill, SkippedItemKind::Command]);
    let policy = std::fs::read_to_string(run.links.join("1/agents/openai.yaml")).unwrap();
    assert!(policy.contains("allow_implicit_invocation: false"));
    assert!(!run.links.join("2/agents").exists());
    assert!(!scratch.join("c/agents").exists());
}

/// The second skill of a name is given where Codex does not take the first, and is told of as
/// repeated where it does; the root holds one of them at a time.
#[test]
fn the_next_skill_of_a_name_is_given_when_codex_refuses_the_first() {
    let scratch = ScratchDir::new("codex-next-of-a-name");
    let of = |plugin: &str, skill: LaunchSkill| LaunchSkill {
        plugin: Some(plugin.to_string()),
        ..skill
    };
    let skills = vec![
        of("---", skill(&scratch, "bad", "lint", "name: lint")),
        of("...", named(&scratch, "good", "lint")),
        of(
            "!!!",
            skill(&scratch, "last", "lint", "name: lint\ndescription: Other."),
        ),
    ];
    let run = Run::of(Catalog::default(), skills, &scratch, false);
    assert_eq!(run.given(), ["lint"]);
    assert_eq!(
        run.skipped(),
        [
            ("lint", SkipReason::NotAccepted),
            ("lint", SkipReason::NameRepeated)
        ]
    );
    // The one in use is the one that took the turn, not the first of the name.
    let from = |plugin: &str| Some(ItemSource::library(Some(plugin.to_string())));
    assert_eq!(
        run.sources(),
        [(from("---"), None), (from("!!!"), from("..."))]
    );
    assert!(crate::hostfs::is_same_path(
        &run.links.join("1"),
        &scratch.join("good")
    ));
}

/// A skill Codex has itself, its directory linked to the very same file, is neither given again nor
/// told of as left out.
#[test]
fn a_skill_codex_already_has_from_the_same_file_is_not_told_of() {
    let scratch = ScratchDir::new("codex-same-file");
    let skill = named(&scratch, "lint", "lint");
    let catalog = Catalog {
        own: vec![("lint", true)],
        own_file: Some(skill.skill_file()),
        ..Catalog::default()
    };
    let run = Run::of(catalog, vec![skill], &scratch, false);
    assert!(run.given().is_empty() && run.skipped().is_empty());
}

/// The terminal's instructions are those of the server it attaches to: the native ones where the
/// server took the skills, the index where it refused them; only then is there nothing to tell of.
/// What the server's context hook gives follows them.
#[test]
fn the_terminal_is_given_the_instructions_that_match_what_the_server_took() {
    let instructions = |text: &str| format!("developer_instructions={}", json!(text));
    for (refuses, told) in [
        (None, "native"),
        (Some("skills/extraRoots/set"), "with-the-index"),
    ] {
        let library = ScratchDir::new("codex-terminal-instructions");
        let catalog = Catalog {
            refuses,
            ..Catalog::default()
        };
        let (listener, port, token) = listening();
        let mut roots = Vec::new();
        let _serving = ServedAll::start(listener, token.clone(), move |method, params| {
            catalog.answer(&mut roots, method, params)
        });
        let host = RecordingHost {
            port,
            token,
            calls: Arc::default(),
            starts: Arc::default(),
        };
        let args = vec!["-c".to_string(), instructions("native")];
        let fixture = crate::adapter::tests::spec_fixture();
        let hook = ContextHook::new(&fixture.spec(), "SessionStart", "context").unwrap();
        hook.file("native", &[]).write().unwrap();
        let plan = PrivateServerPlan {
            args: args.clone(),
            tui_args: args,
            task: None,
            hook_command: "the-hook".into(),
            guard_command: None,
            context_commands: Vec::new(),
            resume_thread: None,
            resume_permissions: None,
            skills: Some(NativeSkills {
                skills: vec![named(&library, "lint", "lint").into()],
                links: library.join("links"),
                fallback_instructions: "with-the-index".into(),
                fallback_context: Some(hook.file("with-the-index", &[])),
            }),
        };
        let started = PrivateServer::start(
            &plan,
            &ResolvedBinary::new("codex"),
            &HashMap::new(),
            &library,
            &host,
            "launch",
        )
        .expect("the server started");
        assert_eq!(started.args[..2], ["-c".to_string(), instructions(told)]);
        assert_eq!(started.given.is_some(), refuses.is_none());
        let context = output(&fixture.scratch.join("context.json"), b"").expect("the context");
        assert!(
            context.contains(&format!("\"additionalContext\":\"{told}\"")),
            "{context}"
        );
    }
}

/// Codex may read out of a skill's file another name than the library has for it: where another skill
/// given has that name, this one is told of as repeating it, under its own name and so without the
/// other, whose name that is not.
#[test]
fn a_skill_codex_reads_the_name_of_another_out_of_is_told_of_without_that_one() {
    let scratch = ScratchDir::new("codex-read-name-repeated");
    let first = LaunchSkill {
        plugin: Some("...".to_string()),
        ..named(&scratch, "first", "lint")
    };
    let renamed = skill(
        &scratch,
        "second",
        "review",
        "name: lint\ndescription: Lints.",
    );
    let run = Run::of(Catalog::default(), vec![first, renamed], &scratch, false);
    assert_eq!(run.given(), ["lint"]);
    assert_eq!(run.skipped(), [("review", SkipReason::NameRepeated)]);
    assert_eq!(run.sources(), [(Some(ItemSource::library(None)), None)]);
}

#[test]
fn plugin_skill_names_distinguish_sources_and_keep_a_callable_fallback() {
    let root = ScratchDir::new("codex-plugin-names");
    let plugin = |p: &str| LaunchSkill {
        plugin: Some(p.into()),
        ..named(&root, p, "project-init")
    };
    let first = plugin("create");
    let second = crate::adapter::FoundSkill {
        level: crate::adapter::ConfigLevel::Plugin("bjj-batch-setup".into()),
        skill: named(&root, "compatible", "project-init"),
        hindrance: None,
        user_only: false,
    };
    let run = Run::giving(
        Catalog::default(),
        vec![first.into(), second.into(), plugin(&"x".repeat(52)).into()],
        &root,
        false,
    );
    assert_eq!(
        run.given(),
        [
            "create:project-init",
            "bjj-batch-setup:project-init",
            "project-init"
        ]
    );
    assert!(run.skipped().is_empty());
}

#[test]
fn identical_skill_directories_are_quiet_only_with_the_same_policy() {
    let root = ScratchDir::new("codex-same-directory");
    let own = named(&root, "own", "lint");
    let copy = named(&root, "copy", "lint");
    let another = named(&root, "another", "lint");
    for s in [&own, &copy, &another] {
        std::fs::create_dir(s.dir.join("bin")).unwrap();
        std::fs::write(s.dir.join("bin/check"), [0, 255]).unwrap();
    }
    std::fs::write(copy.dir.join(".DS_Store"), "ignored").unwrap();
    let catalog = || Catalog {
        own: vec![("lint", true)],
        own_file: Some(own.skill_file()),
        ..Default::default()
    };
    assert!(Run::of(catalog(), vec![copy.clone()], &root, false)
        .skipped()
        .is_empty());
    let repeated = || {
        Run::of(
            Catalog::default(),
            vec![copy.clone(), another.clone()],
            &root,
            false,
        )
    };
    assert!(repeated().skipped().is_empty());
    let mut restricted = NativeSkill::from(copy.clone());
    restricted.user_only = true;
    assert_eq!(
        Run::giving(catalog(), vec![restricted.clone()], &root, false).skipped(),
        [("lint", SkipReason::NameTaken)]
    );
    for s in [&own, &copy, &another] {
        std::fs::create_dir(s.dir.join("agents")).unwrap();
        std::fs::write(
            s.dir.join("agents/openai.yaml"),
            "policy:\n  allow_implicit_invocation: false\n",
        )
        .unwrap();
    }
    assert!(Run::giving(catalog(), vec![restricted], &root, false)
        .skipped()
        .is_empty());
    std::fs::write(copy.dir.join("bin/check"), [0, 254]).unwrap();
    assert_eq!(
        Run::of(catalog(), vec![copy.clone()], &root, false).skipped(),
        [("lint", SkipReason::NameTaken)]
    );
    assert_eq!(repeated().skipped(), [("lint", SkipReason::NameRepeated)]);
}
