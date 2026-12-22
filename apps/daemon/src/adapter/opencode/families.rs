//! The families of models OpenCode's account offers, for the settings that say what an agent of
//! another program runs on (`SettingKind::ModelFamily`). A family is the catalogue's own word for
//! models that differ by version (`claude-haiku`), so a setting that names one follows OpenCode to
//! newer versions.
//!
//! OpenCode 1 prints it with `opencode models --verbose`. OpenCode 2 has no command that does: its
//! server answers it, so a private one is started for the reading and ended after it, whatever came
//! of it. The user's MCP servers do not start in it ([`WITHOUT_MCP`]); the user's own plugins do,
//! since one may bring a model provider or its sign-in. Neither reading asks a model anything.
//! Measured on 1.19.6, 2.3.2, 2.4.1 and 2.6.6 (`docs/agent-cli-reference.md`, "OpenCode").

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use serde::Deserialize;
use serde_json::{json, Value};

use super::server::{self, OpenCodeTransport};
use super::version::Generation;
use crate::adapter::account_cli::{self, NotRun};
use crate::agents::models::{
    failed, not_run, run_catalogue_command, timed_out, unreadable, Families, OUTPUT_LIMIT,
};
use crate::platform::ipc::{Address, PrivateListen};
use crate::platform::proc::server::{Readiness, ServerChild};
use crate::protocol::{AgentId, ModelsUnavailable};
use crate::terminal::plain_text::strip_escapes;
use crate::terminal::server_host::LocalServer;

/// How long one reading may take. A warm one takes one to three seconds; the first after an
/// installation up to nine, while OpenCode sets its directory up.
const TIMEOUT: Duration = Duration::from_secs(30);

/// Which part of the time for a reading is kept for its last request, should the server take long to
/// say that it has loaded its plugins.
const LAST_REQUEST: u32 = 6;

/// The most of the server's event stream that is read.
const EVENTS_LIMIT: u64 = 1024 * 1024;

/// The policy that keeps every MCP server of the user's from being started or connected to.
const WITHOUT_MCP: [(&str, &str); 3] =
    [("action", "mcp.use"), ("resource", "*"), ("effect", "deny")];

pub(super) fn read(shell_env: &HashMap<String, String>) -> Families {
    let models = match super::version::background_v2(shell_env) {
        Some(true) => served(shell_env, TIMEOUT),
        Some(false) => run_catalogue_command(
            AgentId::OPENCODE,
            shell_env,
            None,
            &["models", "--verbose"],
            TIMEOUT,
        )
        .and_then(|printed| {
            let models = printed_models(&printed);
            // Something printed that holds no model is no catalogue, unlike nothing at all.
            if models.is_empty() && !printed.trim().is_empty() {
                return Err(unreadable(AgentId::OPENCODE));
            }
            Ok(models)
        }),
        None => Err(unreadable(AgentId::OPENCODE)),
    };
    match models {
        Ok(models) => Families::of(models.into_iter().filter_map(Model::family)),
        Err(reason) => Families::unavailable(reason),
    }
}

/// What both generations' catalogues say of a model that decides whether an agent can run on it.
#[derive(Debug, Deserialize)]
struct Model {
    #[serde(rename = "providerID")]
    provider: String,
    #[serde(default)]
    family: Option<String>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    enabled: Option<bool>,
    #[serde(default)]
    capabilities: Capabilities,
}

#[derive(Debug, Default, Deserialize)]
struct Capabilities {
    /// Whether it can call tools, as OpenCode 1 names it and as OpenCode 2 does.
    #[serde(default, alias = "toolcall")]
    tools: Option<bool>,
}

impl Model {
    /// Its provider and family; `None` for a model no agent can run on, and for one of no family,
    /// as the user's own are.
    fn family(self) -> Option<(String, String)> {
        let runs = self.status.as_deref() != Some("deprecated")
            && self.enabled != Some(false)
            && self.capabilities.tools != Some(false);
        let family = self.family.filter(|_| runs)?;
        crate::providers::model_family_of(&format!("{}/{family}", self.provider))?;
        Some((self.provider, family))
    }
}

/// The models `opencode models --verbose` printed: each its id on a line, then an object whose
/// braces stand alone at the start of a line. One that does not read is passed over.
fn printed_models(printed: &str) -> Vec<Model> {
    let printed = strip_escapes(printed);
    let mut models = Vec::new();
    let mut object: Option<String> = None;
    for line in printed.lines() {
        match (&mut object, line.trim_end()) {
            (object @ None, "{") => *object = Some("{".to_string()),
            (None, _) => {}
            (Some(text), line) => {
                text.push('\n');
                text.push_str(line);
                if line == "}" {
                    models.extend(serde_json::from_str::<Model>(text).ok());
                    object = None;
                }
            }
        }
    }
    models
}

/// The models of an answer of OpenCode 2's `/api/model`.
fn answered_models(answer: &str) -> Option<Vec<Model>> {
    let answer: Value = serde_json::from_str(answer).ok()?;
    let models = answer["data"].as_array()?;
    Some(
        models
            .iter()
            .filter_map(|model| Model::deserialize(model).ok())
            .collect(),
    )
}

/// The models a private server of OpenCode 2 answers with, within `timeout`.
fn served(
    shell_env: &HashMap<String, String>,
    timeout: Duration,
) -> Result<Vec<Model>, ModelsUnavailable> {
    let deadline = Instant::now() + timeout;
    let binary = account_cli::resolve_account_binary(AgentId::OPENCODE, shell_env)
        .map_err(|err| not_run(AgentId::OPENCODE, NotRun::from(err)))?;
    let loaded_by = deadline - timeout / LAST_REQUEST;
    ask_server(&binary, shell_env, loaded_by, deadline).map_err(|err| {
        if Instant::now() >= loaded_by {
            timed_out(AgentId::OPENCODE)
        } else {
            failed(AgentId::OPENCODE, &format!("{err:#}"))
        }
    })
}

/// The models the server answers with once it has loaded its plugins, which it has to say by
/// `loaded_by`: before that its list may lack some, and is none.
fn ask_server(
    binary: &crate::platform::shell::ResolvedBinary,
    shell_env: &HashMap<String, String>,
    loaded_by: Instant,
    deadline: Instant,
) -> Result<Vec<Model>> {
    let until = |end: Instant| end.saturating_duration_since(Instant::now());
    let listen = PrivateListen::loopback().context("opening the server's endpoint")?;
    let Address::Loopback { token } = listen.address() else {
        anyhow::bail!("the endpoint is no loopback port");
    };
    let token = token.to_string();
    let home = crate::paths::home_dir();
    let mut command = server::serve_command(binary, shell_env, &home, &token, Generation::V2);
    command.env(
        super::CONFIG_CONTENT_VAR,
        config_without_mcp(shell_env, &home).to_string(),
    );
    let mut child = ServerChild::start(command, true, None, "OpenCode's model catalogue")
        .context("starting OpenCode's server")?;
    let port = child
        .wait_ready(Readiness::PortAfter(server::V2_READY), until(loaded_by))
        .context("OpenCode's server did not become ready")?
        .context("OpenCode reported no port")?;
    // Ended when this drops, on every way out of here.
    let server = LocalServer::new(child, Some(listen));
    let transport = OpenCodeTransport::new(Generation::V2, port, &token, None, Box::new(server));
    let location = [("location[directory]", super::path_text(&home))];
    // The list is empty, or short, until the plugins that bring the model providers are loaded, which
    // the server begins at the first request that names a directory and tells of once done. The
    // events are listened to before that request, so that none is missed.
    let events = transport.get("/api/event", &location, until(loaded_by))?;
    let first = transport.get("/api/model", &location, until(loaded_by))?;
    drop(first);
    let loaded = BufReader::new(events.into_body().into_reader().take(EVENTS_LIMIT))
        .lines()
        .map_while(|line| line.ok())
        .any(|line| says_plugins_loaded(&line));
    anyhow::ensure!(
        loaded,
        "OpenCode's server did not say that it loaded its plugins"
    );
    let answer = transport
        .get("/api/model", &location, until(deadline))?
        .body_mut()
        .with_config()
        .limit(OUTPUT_LIMIT as u64)
        .read_to_string()
        .context("reading OpenCode's models")?;
    answered_models(&answer).context("OpenCode answered no list of models")
}

/// Whether a line of the event stream is the event that the directory's plugins are loaded.
fn says_plugins_loaded(line: &str) -> bool {
    line.strip_prefix("data:")
        .and_then(|data| serde_json::from_str::<Value>(data).ok())
        .is_some_and(|event| event["type"] == "plugin.updated")
}

/// The user's own inline configuration with [`WITHOUT_MCP`] as its last policy, the one that holds
/// where several match.
fn config_without_mcp(shell_env: &HashMap<String, String>, cwd: &Path) -> Value {
    let mut config = shell_env
        .get(super::CONFIG_CONTENT_VAR)
        .and_then(|content| super::user_config(content, shell_env, cwd))
        .unwrap_or_else(|| json!({}));
    let policy = Value::Object(
        WITHOUT_MCP
            .iter()
            .map(|(key, value)| (key.to_string(), json!(value)))
            .collect(),
    );
    match config["policies"].as_array_mut() {
        Some(policies) => policies.push(policy),
        None => config["policies"] = json!([policy]),
    }
    config
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::models_unavailable_code as code;
    use crate::test_support::{fake_agent, ScratchDir};

    /// What `opencode models --verbose` printed on 1.19.6 and what `/api/model` answered on 2.4.1,
    /// both cut to some of their models (`testdata/opencode-captures.md`).
    const PRINTED: &str = include_str!("../../../testdata/opencode_models_verbose_1.19.6.txt");
    const ANSWERED: &str = include_str!("../../../testdata/opencode_api_model_2.4.1.json");

    fn listed(models: Vec<Model>) -> Vec<String> {
        Families::of(models.into_iter().filter_map(Model::family))
            .providers
            .into_iter()
            .map(|p| format!("{}: {}", p.provider, p.families.join(" ")))
            .collect()
    }

    const CLAUDE: &str = "claude-fable claude-haiku claude-opus claude-sonnet";

    /// A family is listed once whatever its versions; a model of no family, and a family none of
    /// whose models can call a tool, is not.
    #[test]
    fn the_first_generations_families_are_read_from_its_verbose_list() {
        assert_eq!(
            listed(printed_models(PRINTED)),
            [
                format!("anthropic: {CLAUDE}"),
                "openai: gpt-luna gpt-mini gpt-sol".to_string(),
                "opencode: big-pickle".to_string(),
                "openrouter: claude-haiku claude-opus claude-sonnet".to_string(),
            ]
        );
        assert!(printed_models("No models\n{\nbroken\n}\n").is_empty());
    }

    #[test]
    fn the_second_generations_families_are_read_from_its_servers_answer() {
        assert_eq!(
            listed(answered_models(ANSWERED).unwrap()),
            [
                format!("anthropic: {CLAUDE}"),
                "openai: gpt-audio gpt-luna gpt-mini gpt-sol".to_string(),
                "openrouter: claude-haiku claude-opus claude-sonnet".to_string(),
            ]
        );
        assert!(answered_models("{}").is_none());
    }

    #[test]
    fn a_model_no_agent_can_run_on_brings_no_family() {
        let family = |more: Value| {
            let mut model = json!({ "providerID": "a", "family": "tall" });
            super::super::merge_nested(&mut model, more);
            Model::deserialize(model).unwrap().family()
        };
        assert!(family(json!({})).is_some());
        assert!(family(json!({ "status": "beta" })).is_some());
        for more in [
            json!({ "status": "deprecated" }),
            json!({ "enabled": false }),
            json!({ "capabilities": { "tools": false } }),
            json!({ "capabilities": { "toolcall": false } }),
            json!({ "family": "" }),
            json!({ "family": "a b" }),
        ] {
            assert_eq!(family(more.clone()), None, "{more}");
        }
    }

    /// The user's inline configuration stays as it is, with the MCP policy after their own.
    #[test]
    fn the_users_mcp_servers_are_kept_from_starting() {
        let ours = json!({ "action": "mcp.use", "resource": "*", "effect": "deny" });
        let config = |content: Option<&str>| {
            let env = content.map(|content| {
                (
                    super::super::CONFIG_CONTENT_VAR.to_string(),
                    content.to_string(),
                )
            });
            config_without_mcp(&env.into_iter().collect(), Path::new("/"))
        };
        assert_eq!(config(None), json!({ "policies": [ours] }));
        let theirs = json!({ "action": "mcp.use", "resource": "kit", "effect": "allow" });
        assert_eq!(
            config(Some(
                &json!({ "model": "a/b", "policies": [theirs] }).to_string()
            )),
            json!({ "model": "a/b", "policies": [theirs, ours] })
        );
    }

    #[test]
    fn only_the_plugins_event_says_they_are_loaded() {
        assert!(says_plugins_loaded(
            r#"data: {"id":"evt_1","type":"plugin.updated","data":{}}"#
        ));
        for line in [
            "",
            ": heartbeat",
            r#"data: {"type":"agent.updated"}"#,
            "data: x",
        ] {
            assert!(!says_plugins_loaded(line), "{line}");
        }
    }

    fn reason(families: &Families) -> crate::protocol::Code {
        families.unavailable.as_ref().expect("a reason").code
    }

    /// A stand-in of the first generation is asked with `models --verbose`.
    #[test]
    fn the_first_generation_is_asked_through_its_command() {
        let dir = ScratchDir::new("opencode-families-v1");
        let printed = dir.join("models.txt");
        std::fs::write(&printed, PRINTED).unwrap();
        let env = fake_agent(
            &dir,
            "opencode",
            &format!(
                "case \"$*\" in --version) echo 1.19.6;; 'models --verbose') cat '{}';; *) exit 1;; esac",
                printed.display()
            ),
        );
        let families = read(&env);
        assert_eq!(families.unavailable, None);
        assert_eq!(families.providers.len(), 4);

        let env = fake_agent(
            &dir,
            "opencode",
            "case \"$*\" in --version) echo 1.19.6;; *) echo nothing;; esac",
        );
        assert_eq!(reason(&read(&env)), code::UNREADABLE_OUTPUT);
    }

    /// A server that never listens, and one that exits, are a reason, and nothing is left running.
    #[cfg(unix)]
    #[test]
    fn a_server_that_does_not_serve_is_a_reason_and_is_ended() {
        let dir = ScratchDir::new("opencode-families-v2");
        let pid = dir.join("pid");
        let script = format!("echo $$ > '{}'; exec sleep 60", pid.display());
        let env = fake_agent(&dir, "opencode", &script);
        let silent = served(&env, Duration::from_millis(1500)).expect_err("no server");
        assert_eq!(silent.code, code::TIMED_OUT);
        let pid: u32 = std::fs::read_to_string(&pid)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        assert_eq!(crate::platform::proc_table::start_of(pid as i32), None);

        let env = fake_agent(&dir, "opencode", "exit 3");
        let gone = served(&env, Duration::from_secs(10)).expect_err("no server");
        assert_eq!(gone.code, code::COMMAND_FAILED);
    }

    /// A server of OpenCode 2 whose requests a thread of the test's answers: `events` as its stream of
    /// events, which stays open, and what 2.4.1 answered as its models. How its families read.
    #[cfg(unix)]
    fn read_from(events: &'static str, timeout: Duration) -> Result<Vec<Model>, ModelsUnavailable> {
        use std::io::Write;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let mut open = Vec::new();
            loop {
                let mut stream = crate::test_support::port_probe::accept_past_probes(&listener);
                let lines = BufReader::new(stream.try_clone().unwrap()).lines();
                let head: Vec<String> = lines
                    .map_while(|line| line.ok().filter(|line| !line.is_empty()))
                    .collect();
                let answer = if head[0].contains("/api/event") {
                    format!("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{events}")
                } else {
                    let length = ANSWERED.len();
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n{ANSWERED}"
                    )
                };
                stream.write_all(answer.as_bytes()).unwrap();
                if head[0].contains("/api/event") {
                    open.push(stream);
                }
            }
        });
        let dir = ScratchDir::new("opencode-families-served");
        let ready = server::V2_READY;
        let script = format!("echo '{ready}{port}'; exec sleep 60");
        served(&fake_agent(&dir, "opencode", &script), timeout)
    }

    #[cfg(unix)]
    #[test]
    fn a_server_is_read_once_it_has_loaded_its_plugins() {
        let events =
            "data: {\"type\":\"server.connected\"}\n\ndata: {\"type\":\"plugin.updated\"}\n\n";
        let models = read_from(events, Duration::from_secs(20)).expect("models");
        assert_eq!(listed(models), listed(answered_models(ANSWERED).unwrap()));
    }

    /// Its list may lack the models of a provider a plugin brings, so none is taken.
    #[cfg(unix)]
    #[test]
    fn a_server_that_never_says_it_loaded_its_plugins_is_a_reason() {
        let events = "data: {\"type\":\"server.connected\"}\n\n";
        let reason = read_from(events, Duration::from_secs(3)).expect_err("no list");
        assert_eq!(reason.code, code::TIMED_OUT);
    }
}
