use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

use super::*;
use crate::adapter::tests::SpecFixture;
use crate::adapter::{compatibility_sources_of, AgentProvider};
use crate::platform::shell::ResolvedBinary;
use crate::platform::term::Command;
use crate::protocol::{ItemPlace, ItemSource};
use crate::providers::SettingValue;
use crate::terminal::server_host::{
    RunningServer, ServerEndpoint, ServerHost, ServerListen, ServerReady,
};

/// An agent of the user's Claude Code configuration as left out.
fn skipped_agent(name: String, reason: SkipReason) -> SkippedItem {
    SkippedItem::new(SkippedItemKind::Agent, name, reason).of(users())
}

/// The user's Claude Code configuration, as the user is told of it.
fn users() -> ItemSource {
    ItemSource {
        place: ItemPlace::User,
        agent: Some(AgentId::CLAUDE.label().to_string()),
        plugin: None,
    }
}

/// A launch of 1.19.6, or of 2.4.1, with `agents` in the user's Claude Code configuration and the
/// compatibility switch on, under `choices` of the other settings.
fn fixture(
    generation: Generation,
    agents: &[(&str, &str)],
    choices: &[(&str, &str)],
) -> SpecFixture {
    let mut fixture = crate::adapter::tests::spec_fixture();
    fixture.agent_version = Some(match generation {
        Generation::V1 => (1, 19, 6),
        Generation::V2 => (2, 4, 1),
    });
    let home = fixture.scratch.join("home");
    let dir = home.join(".claude/agents");
    std::fs::create_dir_all(&dir).unwrap();
    for (name, text) in agents {
        std::fs::write(dir.join(name), text).unwrap();
    }
    let home = home.to_string_lossy().into_owned();
    fixture.shell_env.insert("HOME".to_string(), home);
    let switch = (
        "claude_compatibility".to_string(),
        Some(SettingValue::Switch(true)),
    );
    let choices = choices.iter().map(|(id, value)| {
        let value = SettingValue::Choice(value.to_string());
        (id.to_string(), Some(value))
    });
    fixture.settings = ProviderSettings::new(choices.chain([switch]));
    fixture.compatibility_sources = compatibility_sources_of(AgentId::OPENCODE, &fixture.settings);
    fixture
}

/// The agents a launch of `fixture` writes for the script, and what it knows of the others.
fn written(fixture: &SpecFixture) -> (Vec<Value>, GivenExtensions) {
    let plan = super::super::OpenCodeProvider
        .plan(&fixture.spec())
        .unwrap();
    let dir = fixture.scratch.join("opencode");
    assert!(dir.join(SCRIPT_FILE).is_file());
    let text = std::fs::read_to_string(dir.join(AGENTS_FILE)).unwrap();
    let data: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(
        data["report"],
        super::super::path_text(&dir.join(REPORT_FILE))
    );
    let agents = data["agents"].as_array().unwrap().clone();
    (agents, plan.given.unwrap_or_default())
}

fn definition(allowed: Option<&[&str]>, disallowed: &[&str]) -> AgentDefinition {
    let owned = |names: &[&str]| names.iter().map(|name| name.to_string()).collect();
    AgentDefinition {
        name: "a".to_string(),
        description: "D".to_string(),
        instructions: "I".to_string(),
        model: RequestedModel::Inherited,
        effort: None,
        allowed_tools: allowed.map(owned),
        disallowed_tools: owned(disallowed),
        read_only: false,
        no_commands: false,
        own_limits: Vec::new(),
        own_hooks: false,
        skills: Vec::new(),
        origin: crate::adapter::ConfigLevel::User,
        source: AgentId::CLAUDE,
        file: PathBuf::from("/agents/a.md"),
        not_read: None,
    }
}

fn actions(rules: &Rules) -> Vec<&str> {
    let allow = rules.allow.as_ref().unwrap();
    allow.iter().map(|(action, _)| action.as_str()).collect()
}

/// Claude Code's tools become the permissions each generation asks for, and what is kept so is not
/// said in words as well.
#[test]
fn an_agents_tools_become_opencodes_permissions() {
    let limited = definition(
        Some(&[
            "Read",
            "Grep",
            "Glob",
            "Bash",
            "WebFetch",
            "Agent",
            "TodoWrite",
            "mcp__my kit__find",
            "mcp__docs",
            "ExitPlanMode",
        ]),
        &["Write", "mcp__docs__drop"],
    );
    let v1 = Rules::of(&limited, Generation::V1);
    assert_eq!(
        actions(&v1),
        [
            "read",
            "grep",
            "glob",
            "bash",
            "webfetch",
            "task",
            "todowrite",
            "my_kit_find",
            "docs_*"
        ]
    );
    assert_eq!(v1.deny, ["edit", "docs_drop"]);
    assert_eq!(limited.limits(AgentId::OPENCODE, v1.upheld), None);
    let v2 = Rules::of(&limited, Generation::V2);
    assert_eq!(
        actions(&v2),
        [
            "read",
            "grep",
            "glob",
            "shell",
            "webfetch",
            "subagent",
            "my_kit_find",
            "docs_*"
        ]
    );
    let free = Rules::of(&definition(None, &[]), Generation::V2);
    assert_eq!((free.allow, free.deny), (None, Vec::new()));
}

/// An agent allowed no tool gets none.
#[test]
fn an_agent_of_no_tools_is_allowed_nothing() {
    let rules = Rules::of(&definition(Some(&[]), &[]), Generation::V1);
    assert_eq!(rules.allow, Some(Vec::new()));
}

/// What the permissions cannot say, or say too widely, is told to the agent.
#[test]
fn limits_the_permissions_do_not_keep_are_said_in_words() {
    let said = |agent: &AgentDefinition| {
        let rules = Rules::of(agent, Generation::V2);
        agent.limits(AgentId::OPENCODE, rules.upheld)
    };
    let part = definition(Some(&["Read", "Bash(git log *)"]), &[]);
    assert_eq!(
        actions(&Rules::of(&part, Generation::V2)),
        ["read", "shell"]
    );
    assert!(said(&part).unwrap().contains("`Bash(git log *)`"));
    let unknown = definition(None, &["Edit", "Monitor", "NotebookEdit"]);
    assert_eq!(Rules::of(&unknown, Generation::V2).deny, ["edit"]);
    assert!(said(&unknown).unwrap().contains("`Monitor`"));

    let planning = AgentDefinition {
        read_only: true,
        no_commands: true,
        ..definition(None, &[])
    };
    assert_eq!(Rules::of(&planning, Generation::V1).deny, ["edit", "bash"]);
    let words = said(&planning).unwrap();
    assert!(words.contains("Only read and plan") && !words.contains("Run no command"));
}

/// An agent limited to other tools may still load the skills it is to read, and those alone.
#[test]
fn an_agent_limited_to_tools_may_load_its_own_skills() {
    let reading = |tools: &[&str]| AgentDefinition {
        skills: vec!["lint".to_string()],
        ..definition(Some(tools), &[])
    };
    let pair = |action: &str, resource: &str| (action.to_string(), resource.to_string());
    assert_eq!(
        Rules::of(&reading(&["Read"]), Generation::V1).allow,
        Some(vec![pair("read", "*"), pair("skill", "lint")])
    );
    assert_eq!(
        Rules::of(&reading(&["Skill"]), Generation::V1).allow,
        Some(vec![pair("skill", "*")])
    );
}

const REVIEWER: &str = "---\nname: reviewer\ndescription: Reviews\nmodel: opus\neffort: high\ntools: Read\n---\nReview {env:HOME} and {file:gone}.\n";

/// An agent goes to the script whole, its text as written, with the session's own rules for one that
/// another agent starts.
#[test]
fn a_launch_writes_the_agents_for_both_generations() {
    for generation in [Generation::V1, Generation::V2] {
        let (agents, given) = written(&fixture(generation, &[("r.md", REVIEWER)], &[]));
        assert_eq!(given, GivenExtensions::default());
        let [agent] = &agents[..] else {
            panic!("{agents:?}")
        };
        assert_eq!(agent["name"], "reviewer");
        assert_eq!(agent["description"], "Reviews");
        assert_eq!(agent["effort"], "high");
        assert_eq!(agent["model"], json!({"same": "claude-opus"}));
        assert_eq!(agent["allow"], json!([["read", "*"]]));
        let prompt = agent["prompt"].as_str().unwrap();
        assert!(prompt.starts_with("Review {env:HOME} and {file:gone}.\n\nYou were started"));
    }
}

/// Without the switch no agent is written, and the session waits for none.
#[test]
fn a_launch_without_the_switch_gives_none() {
    let mut fixture = fixture(Generation::V2, &[("r.md", REVIEWER)], &[]);
    fixture.settings = ProviderSettings::default();
    fixture.compatibility_sources.clear();
    assert_eq!(written(&fixture), (Vec::new(), GivenExtensions::default()));
    let dir = fixture.scratch.join("opencode");
    let (given, _) = write(&fixture.spec(), &dir, Generation::V2).unwrap();
    assert!(given.is_none());
}

/// Each tier's setting says what its agents run on: the family chosen, or the starter's own model.
#[test]
fn the_settings_say_which_family_an_agent_runs_on() {
    let agent = |model: &str| format!("---\nname: {model}\ndescription: D\nmodel: {model}\n---\n");
    let texts =
        ["haiku", "sonnet", "opus", "fable", "inherit"].map(|m| (format!("{m}.md"), agent(m)));
    let files: Vec<(&str, &str)> = texts
        .iter()
        .map(|(n, t)| (n.as_str(), t.as_str()))
        .collect();
    let choices = [
        ("agent_model_haiku", "openai/gpt-luna"),
        ("agent_model_sonnet", "parent"),
    ];
    let (agents, given) = written(&fixture(Generation::V1, &files, &choices));
    let model = |name: &str| {
        let agent = agents.iter().find(|agent| agent["name"] == name);
        agent.unwrap()["model"].clone()
    };
    assert_eq!(model("haiku"), json!({"family": "openai/gpt-luna"}));
    assert_eq!(model("sonnet"), Value::Null);
    assert_eq!(model("opus"), json!({"same": "claude-opus"}));
    assert_eq!(model("fable"), json!({"same": "claude-fable"}));
    assert_eq!(model("inherit"), Value::Null);
    assert_eq!(given, GivenExtensions::default());
}

/// A name OpenCode stops on is left out, and an agent of a model no tier is known of is given on its
/// starter's: both are known before OpenCode starts.
#[test]
fn what_is_known_without_opencode_is_told_by_the_plan() {
    let files = [
        ("c.md", "---\nname: constructor\ndescription: D\n---\nX"),
        (
            "g.md",
            "---\nname: other\ndescription: D\nmodel: gpt-9\n---\nX",
        ),
        ("h.md", "---\nname: other\ndescription: D\n---\nX"),
    ];
    let (agents, given) = written(&fixture(Generation::V1, &files, &[]));
    assert_eq!(agents.len(), 1);
    assert_eq!(agents[0]["model"], Value::Null);
    assert_eq!(
        given.skipped,
        [
            skipped_agent("constructor".to_string(), SkipReason::NameUnusable),
            skipped_agent("other".to_string(), SkipReason::NameRepeated).beside(Some(users())),
        ]
    );
    assert_eq!(given.on_starters_model.len(), 1);
    assert_eq!(given.on_starters_model[0].model, "gpt-9");
}

fn given(fixture: &SpecFixture) -> Given {
    let dir = fixture.scratch.join("opencode");
    std::fs::create_dir_all(&dir).unwrap();
    let (given, _) = write(&fixture.spec(), &dir, Generation::V1).unwrap();
    given.unwrap()
}

/// The script's report says whose name was taken and whose chosen family is not offered; an agent it
/// says nothing of is there.
#[test]
fn the_scripts_report_says_what_came_of_the_agents() {
    let agent = |name: &str| format!("---\nname: {name}\ndescription: D\nmodel: haiku\n---\n");
    let texts = ["fine", "theirs", "gone"].map(agent);
    let files = [
        ("1.md", &*texts[0]),
        ("2.md", &*texts[1]),
        ("3.md", &*texts[2]),
    ];
    let fixture = fixture(
        Generation::V1,
        &files,
        &[("agent_model_haiku", "openai/gpt-nova")],
    );
    let given = given(&fixture);
    std::fs::write(
        &given.report,
        r#"{"taken":["theirs"],"unmatched":["gone"],"done":true}"#,
    )
    .unwrap();
    let outcome = given.outcome(Instant::now() + Duration::from_secs(5), || false);
    assert_eq!(
        outcome.skipped,
        [skipped_agent("theirs".to_string(), SkipReason::NameTaken)]
    );
    let unmatched = UnmatchedModel {
        agent: "gone".to_string(),
        model: "haiku".to_string(),
    };
    assert_eq!(outcome.on_starters_model, [unmatched]);

    // The catalogue not known in time: the agents are there all the same.
    std::fs::write(&given.report, r#"{"taken":["theirs"]}"#).unwrap();
    let outcome = given.outcome(Instant::now(), || false);
    assert_eq!(
        (outcome.skipped.len(), outcome.on_starters_model.len()),
        (1, 0)
    );
}

/// With no report in time the session goes ahead and is told which agents it may be without; one of
/// an earlier launch does not stand for this one's.
#[test]
fn without_a_report_every_agent_may_be_missing() {
    let fixture = fixture(Generation::V1, &[("r.md", REVIEWER)], &[]);
    let first = given(&fixture);
    std::fs::write(&first.report, r#"{"taken":[],"unmatched":[]}"#).unwrap();
    let second = given(&fixture);
    let outcome = second.outcome(Instant::now(), || false);
    assert_eq!(
        outcome.skipped,
        [skipped_agent(
            "reviewer".to_string(),
            SkipReason::NotConfirmed
        )]
    );
    // One that has exited reports nothing more, so nothing is waited for.
    let begun = Instant::now();
    assert_eq!(
        second.outcome(begun + Duration::from_secs(60), || true),
        outcome
    );
    assert!(begun.elapsed() < Duration::from_secs(30));
}

/// A catalogue OpenCode could not read ends the wait, and says of no agent that its family is missing.
#[test]
fn a_catalogue_that_cannot_be_read_is_no_missing_family() {
    let fixture = fixture(Generation::V1, &[("r.md", REVIEWER)], &[]);
    let given = given(&fixture);
    assert_eq!(given.learned(), None);
    std::fs::write(&given.report, r#"{"taken":[],"done":true}"#).unwrap();
    let begun = Instant::now();
    let outcome = given.outcome(begun + Duration::from_secs(60), || false);
    assert!(begun.elapsed() < Duration::from_secs(30));
    assert_eq!(outcome, GivenExtensions::default());
    assert_eq!(given.learned(), Some(outcome));
}

/// A host whose server is a thread of the test's own, which keeps the requests in the order they
/// came and has the plugin's report written once OpenCode is asked for its agents.
struct StandIn {
    report: PathBuf,
    asked: Arc<Mutex<Vec<String>>>,
    /// The id of the session it makes.
    session: &'static str,
}

struct Running;

impl RunningServer for Running {
    fn exited(&self) -> bool {
        false
    }

    fn end(&self) {}

    fn ends_with_its_terminal(&self) -> bool {
        false
    }
}

impl ServerHost for StandIn {
    fn open_endpoint(&self, _listen: ServerListen) -> Result<ServerEndpoint> {
        Ok(ServerEndpoint::Loopback {
            token: "token".to_string(),
            port: None,
        })
    }

    fn start(
        &self,
        _command: Command,
        _ready: ServerReady<'_>,
        _within: Duration,
    ) -> Result<(Box<dyn RunningServer>, Option<u16>)> {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let port = listener.local_addr()?.port();
        let (report, asked) = (self.report.clone(), self.asked.clone());
        let session = self.session;
        std::thread::spawn(move || loop {
            let stream = crate::test_support::port_probe::accept_past_probes(&listener);
            let mut reader = BufReader::new(stream);
            let mut head = Vec::new();
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line.trim().is_empty() {
                    break;
                }
                head.push(line.to_lowercase());
            }
            let length = head
                .iter()
                .find_map(|line| line.strip_prefix("content-length:"))
                .map_or(0, |length| length.trim().parse().unwrap());
            reader.read_exact(&mut vec![0; length]).unwrap();
            let request = head[0].rsplit_once(' ').unwrap().0.to_string();
            if request.contains("agent") {
                std::fs::write(
                    &report,
                    r#"{"taken":["reviewer"],"unmatched":[],"done":true}"#,
                )
                .unwrap();
            }
            asked.lock().unwrap().push(request);
            let id = json!({ "id": session, "data": { "id": session } }).to_string();
            let length = id.len();
            let answer = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n{id}"
            );
            reader.get_mut().write_all(answer.as_bytes()).unwrap();
        });
        Ok((Box::new(Running), Some(port)))
    }

    fn end(&self) {}

    fn companion(&self) -> bool {
        false
    }
}

const SESSION: &str = "ses_0123456789abcdefghijABCDEF";

/// The conversation is made only once OpenCode was asked for its agents and the plugin said what came
/// of them, which the started session is told. Without agents OpenCode is asked nothing of them.
#[test]
fn a_session_starts_once_opencode_has_the_agents() {
    for (generation, agents, session) in [
        (Generation::V1, "get /agent", "post /session"),
        (
            Generation::V2,
            "get /api/agent?location",
            "post /api/session",
        ),
    ] {
        for given in [true, false] {
            let files = [("r.md", REVIEWER)];
            let fixture = fixture(generation, if given { &files } else { &[] }, &[]);
            let plan = super::super::OpenCodeProvider
                .plan(&fixture.spec())
                .unwrap();
            let host = StandIn {
                report: fixture.scratch.join("opencode").join(REPORT_FILE),
                asked: Arc::default(),
                session: SESSION,
            };
            let started = plan
                .private_server
                .unwrap()
                .start(
                    &ResolvedBinary::new("/opt/opencode"),
                    &fixture.shell_env,
                    &fixture.cwd,
                    &host,
                    "launch-1",
                )
                .unwrap();
            let asked = host.asked.lock().unwrap().clone();
            let expected = if given {
                vec![agents, session]
            } else {
                vec![session]
            };
            assert_eq!(asked.len(), expected.len(), "{asked:?}");
            for (asked, expected) in asked.iter().zip(expected) {
                assert!(asked.starts_with(expected), "{asked}");
            }
            let skipped = started.given.map(|given| given.skipped);
            let taken = skipped_agent("reviewer".to_string(), SkipReason::NameTaken);
            assert_eq!(skipped, given.then(|| vec![taken]));
        }
    }
}

/// A server that fails once OpenCode has reported on the agents leaves the ordinary launch what it said.
#[test]
fn what_opencode_reported_outlives_a_failed_start() {
    let fixture = fixture(Generation::V1, &[("r.md", REVIEWER)], &[]);
    let plan = super::super::OpenCodeProvider
        .plan(&fixture.spec())
        .unwrap();
    let server = plan.private_server.unwrap();
    assert_eq!(server.learned(), None);
    let host = StandIn {
        report: fixture.scratch.join("opencode").join(REPORT_FILE),
        asked: Arc::default(),
        session: "none",
    };
    let binary = ResolvedBinary::new("/opt/opencode");
    let started = server.start(&binary, &fixture.shell_env, &fixture.cwd, &host, "launch-1");
    assert!(started.is_err());
    let taken = skipped_agent("reviewer".to_string(), SkipReason::NameTaken);
    assert_eq!(
        server.learned().map(|given| given.skipped),
        Some(vec![taken])
    );
}
