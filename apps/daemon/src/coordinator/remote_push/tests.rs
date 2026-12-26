//! Remote alerts against the daemon's real event stream, on tokio's paused clock, which the wall
//! clock given to them follows, with a stand-in for the service that only keeps what it was sent.

use std::collections::VecDeque;
use std::future::Future;
use std::pin::Pin;

use ring::signature::{UnparsedPublicKey, ED25519};
use serde_json::{json, Value};
use tokio::time::Instant;

use super::ledger::{
    ALERT_LIFE, ATTEMPTS, BINDINGS, FAILED_ROUNDS_BEFORE_PAUSE, FIRST_RETRY, LAPSED_BINDING_KEPT,
    OCCURRENCE_KEPT, PAUSE, QUEUED_PER_BINDING, RESTART_GRACE, ROUND,
};
use super::service::SignedRequest;
use super::*;
use crate::coordinator::handle;
use crate::coordinator::settings::{update_settings, SettingsChanges};
use crate::coordinator::test_support::state_for_opening;
use crate::http_client::Reply;
use crate::protocol::{
    RequestBody, Schedule, ScheduledRunTrigger, ScheduledTask, ScheduledTaskRun, ScriptEnd,
    ScriptOutcome, SessionKind,
};
use crate::test_support::clock::tasks_idle;
use crate::test_support::{bare_session, test_question_set, ScratchDir};

/// The moment the tests start at, that of the shared vectors.
const START: i64 = 1_800_000_000_000;
const DAY: i64 = 24 * 60 * 60 * 1000;

const VECTORS: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../contracts/push/v1-vectors.json"
));

fn vectors() -> Value {
    serde_json::from_str(VECTORS).unwrap()
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap()
}

fn bytes(value: &Value) -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(text(value))
        .unwrap()
}

fn service() -> Service {
    Service::new(
        "https://push.example.test",
        "dev.example.octoboard",
        Environment::Sandbox,
    )
    .unwrap()
}

fn identity() -> Identity {
    Identity::from_seed(&bytes(&vectors()["keys"]["daemon"]["seed"])).unwrap()
}

/// The public key of the app installation numbered `n`.
fn installation(n: u8) -> String {
    Identity::from_seed(&[n; 32]).unwrap().public_key()
}

#[derive(Debug, Clone)]
struct Sent {
    at: i64,
    path: String,
    nonce: String,
    body: Value,
}

/// How the stand-in answers a request for one binding.
#[derive(Debug, Clone)]
enum Say {
    Answer(u16, Value),
    /// No answer comes, though the request arrived.
    Lost,
    /// Nothing comes for as long as the daemon waits.
    Hang,
}

#[derive(Default)]
struct FakeService {
    sent: Mutex<Vec<Sent>>,
    paired: Mutex<u32>,
    /// What the next requests about a binding are answered; an accepting answer once used up.
    script: Mutex<Vec<(String, VecDeque<Say>)>>,
}

impl FakeService {
    fn answers(&self, binding: &str, answers: impl IntoIterator<Item = Say>) {
        self.script
            .lock()
            .unwrap()
            .push((binding.to_string(), answers.into_iter().collect()));
    }

    fn all(&self, path: &str) -> Vec<Sent> {
        let sent = self.sent.lock().unwrap();
        sent.iter().filter(|r| r.path == path).cloned().collect()
    }

    fn alerts(&self) -> Vec<Sent> {
        self.all("/v1/send")
    }

    /// The kinds of the alerts sent, in order.
    fn kinds(&self) -> Vec<String> {
        self.alerts()
            .iter()
            .map(|sent| text(&sent.body["kind"]).to_string())
            .collect()
    }
}

/// The stand-in with the clock it notes requests by.
struct Link {
    service: Arc<FakeService>,
    clock: Arc<dyn Fn() -> i64 + Send + Sync>,
}

impl Transport for Link {
    fn exchange(
        &self,
        request: SignedRequest,
        allowed: Box<dyn FnOnce() -> bool + Send>,
    ) -> Pin<Box<dyn Future<Output = Option<Reply>> + Send + '_>> {
        Box::pin(async move {
            if !allowed() {
                return None;
            }
            let path = request.url["https://push.example.test".len()..].to_string();
            let body: Value = serde_json::from_str(&request.body).unwrap();
            self.service.sent.lock().unwrap().push(Sent {
                at: (self.clock)(),
                path: path.clone(),
                nonce: request.headers[2].1.clone(),
                body: body.clone(),
            });
            let scripted = {
                let mut script = self.service.script.lock().unwrap();
                script
                    .iter_mut()
                    .filter(|(binding, _)| body["binding"] == **binding || path == **binding)
                    .find_map(|(_, answers)| answers.pop_front())
            };
            let say = scripted.unwrap_or_else(|| {
                let answer = match path.as_str() {
                    "/v1/pair" => {
                        let mut paired = self.service.paired.lock().unwrap();
                        *paired += 1;
                        json!({
                            "binding": format!("binding-{paired}"),
                            "grant_expires_at": (self.clock)() / 1000 + 600,
                        })
                    }
                    "/v1/status" => json!({"state":"active","generation":1,"needs_token":false,
                        "expires_at": (START + 30 * DAY) / 1000}),
                    "/v1/revoke" => json!({ "state": "revoked", "at": (self.clock)() / 1000 }),
                    _ => json!({ "result": "accepted" }),
                };
                Say::Answer(200, answer)
            });
            match say {
                Say::Answer(status, body) => Some(Reply {
                    status,
                    body: body.to_string(),
                }),
                Say::Lost => None,
                Say::Hang => std::future::pending().await,
            }
        })
    }
}

/// A daemon with sessions and remote alerts running.
struct Daemon {
    state: Arc<AppState>,
    dir: ScratchDir,
    push: Arc<RemotePush>,
    service: Arc<FakeService>,
    clock: Arc<dyn Fn() -> i64 + Send + Sync>,
}

fn clock() -> Arc<dyn Fn() -> i64 + Send + Sync> {
    let started = Instant::now();
    Arc::new(move || START + started.elapsed().as_millis() as i64)
}

fn start(
    state: &Arc<AppState>,
    service: &Arc<FakeService>,
    clock: &Arc<dyn Fn() -> i64 + Send + Sync>,
    file: PathBuf,
) -> Arc<RemotePush> {
    try_start(state, service, clock, file).unwrap()
}

fn try_start(
    state: &Arc<AppState>,
    service: &Arc<FakeService>,
    clock: &Arc<dyn Fn() -> i64 + Send + Sync>,
    file: PathBuf,
) -> Result<Arc<RemotePush>> {
    let setup = Setup {
        service: self::service(),
        identity: identity(),
        transport: Arc::new(Link {
            service: service.clone(),
            clock: clock.clone(),
        }),
        file,
        clock: clock.clone(),
        jitter: Arc::new(|| 0.0),
    };
    spawn(state, setup)
}

/// [`Daemon`] with the sessions given, whose remote alerts start with them at those statuses.
fn daemon(label: &str, sessions: &[(&str, SessionStatus)]) -> Daemon {
    let (state, dir) = state_for_opening(label);
    for (id, status) in sessions {
        let mut session = bare_session(id, SessionKind::Hub);
        session.status = *status;
        state.store.insert_session(&session).unwrap();
    }
    let (service, clock) = (Arc::new(FakeService::default()), clock());
    let push = start(&state, &service, &clock, dir.join("push.json"));
    Daemon {
        state,
        dir,
        push,
        service,
        clock,
    }
}

impl Daemon {
    /// Pairs the installation numbered `n` and reports it enrolled.
    async fn enroll(&self, n: u8) -> String {
        let Pairing {
            service, binding, ..
        } = self.push.pair(&installation(n)).await.unwrap();
        assert_eq!(&service, self.push.service());
        assert_eq!(
            self.push.report(&binding, 1, START + 30 * DAY).await,
            Some(BindingState::Active)
        );
        binding
    }

    /// Has the agent of `session` report `status`, and lets what follows happen.
    async fn status(&self, session: &str, status: SessionStatus) {
        self.state.apply_hook_status(session, status).unwrap();
        tasks_idle().await;
    }

    async fn waits(&self, session: &str) {
        self.status(session, SessionStatus::WaitingUser).await;
    }

    async fn settings(&self, changes: SettingsChanges) {
        update_settings(&self.state, changes).unwrap();
        tasks_idle().await;
    }

    /// Records a run of the task `task` with `outcome`, as the scheduler publishes one.
    async fn run(&self, task: &str, id: &str, outcome: ScheduledRunOutcome) {
        let run = ScheduledTaskRun {
            push_observation: None,
            id: id.to_string(),
            task_id: task.to_string(),
            ran_at: (self.clock)(),
            due_at: None,
            trigger: ScheduledRunTrigger::Scheduled,
            outcome,
        };
        self.state.store.record_scheduled_task_run(&run).unwrap();
        self.state.broadcast(Event::ScheduledTaskRunAdded { run });
        tasks_idle().await;
    }
}

async fn pass(millis: i64) {
    tokio::time::sleep(Duration::from_millis(millis as u64)).await;
    tasks_idle().await;
}

fn occurrence(sent: &Sent) -> String {
    text(&sent.body["occurrence"]).to_string()
}

fn task(id: &str, prompt: &str) -> ScheduledTask {
    ScheduledTask {
        id: id.to_string(),
        workspace_id: "workspace-1".to_string(),
        project_id: None,
        launch: Default::default(),
        prompt: prompt.to_string(),
        schedule: Schedule::Manual,
        enabled: true,
        created_at: 0,
        updated_at: 0,
        next_run_at: None,
        last_run_at: None,
        auto_archive: false,
        catch_up_hours: 0,
        script: None,
        script_running: false,
        run_sessions: vec![],
    }
}

fn condition_not_met() -> ScheduledRunOutcome {
    ScheduledRunOutcome::ConditionNotMet {
        script: ScriptOutcome {
            end: ScriptEnd::Exited { code: Some(1) },
            stdout_tail: String::new(),
            stderr_tail: String::new(),
            stdout_cut: false,
            stderr_cut: false,
            condition_held: false,
        },
    }
}

fn started() -> ScheduledRunOutcome {
    ScheduledRunOutcome::Started {
        session: "s".to_string(),
        started_independent: false,
        script: None,
    }
}

/// A wait is announced once however often the session is published, with no client connected, and
/// the next wait is another occurrence. The alert holds the four fields of the contract alone.
#[tokio::test(start_paused = true)]
async fn each_wait_is_announced_once_and_says_nothing_of_the_session() {
    let daemon = daemon("push-wait", &[("s", SessionStatus::Working)]);
    let binding = daemon.enroll(1).await;

    daemon.waits("s").await;
    daemon.state.publish_session_by_id("s");
    tasks_idle().await;
    daemon.status("s", SessionStatus::Working).await;
    daemon.waits("s").await;

    let alerts = daemon.service.alerts();
    assert_eq!(alerts.len(), 2);
    assert_ne!(occurrence(&alerts[0]), occurrence(&alerts[1]));
    let expires_at = alerts[0].body["expires_at"].as_i64().unwrap();
    assert!((1..=ALERT_LIFE / 1000).contains(&(expires_at - START / 1000)));
    assert_eq!(
        alerts[0].body,
        json!({
            "binding": binding,
            "occurrence": occurrence(&alerts[0]),
            "kind": "waiting",
            "expires_at": expires_at,
        })
    );
}

/// An unanswered question set raises the hand only in what clients are shown, which is what counts.
#[tokio::test(start_paused = true)]
async fn an_unanswered_question_set_is_a_wait() {
    let daemon = daemon("push-questions", &[("s", SessionStatus::Idle)]);
    daemon.enroll(1).await;

    daemon
        .state
        .store
        .replace_question_set(&test_question_set("set", "s", 1))
        .unwrap();
    daemon.state.publish_session_by_id("s");
    tasks_idle().await;

    assert_eq!(daemon.service.kinds(), ["waiting"]);
}

/// Neither the start of the daemon nor an enrollment announces what waits already, and a binding
/// not reported back yet is sent nothing.
#[tokio::test(start_paused = true)]
async fn what_waits_already_is_announced_to_nobody() {
    let daemon = daemon(
        "push-baseline",
        &[
            ("before", SessionStatus::WaitingUser),
            ("s", SessionStatus::Working),
        ],
    );
    let binding = daemon.push.pair(&installation(1)).await.unwrap().binding;
    daemon.waits("s").await;
    daemon.push.report(&binding, 1, START + 30 * DAY).await;
    for session in ["before", "s"] {
        daemon.state.publish_session_by_id(session);
    }
    tasks_idle().await;

    assert!(daemon.service.alerts().is_empty());
}

/// Each kind goes by its own setting as of the event: turning one on later announces nothing that
/// happened before, and turning it off takes nothing back.
#[tokio::test(start_paused = true)]
async fn the_settings_count_as_the_event_happens() {
    let daemon = daemon("push-settings", &[("s", SessionStatus::Working)]);
    daemon.enroll(1).await;
    for id in ["t", "blank"] {
        let prompt = if id == "blank" { " " } else { "Check" };
        daemon
            .state
            .store
            .insert_scheduled_task(&task(id, prompt))
            .unwrap();
    }
    daemon
        .settings(SettingsChanges {
            notify_session_waiting: Some(false),
            ..Default::default()
        })
        .await;
    daemon.waits("s").await;
    daemon
        .settings(SettingsChanges {
            notify_session_waiting: Some(true),
            ..Default::default()
        })
        .await;
    daemon.state.publish_session_by_id("s");
    daemon.run("t", "r1", condition_not_met()).await;
    daemon.run("t", "r2", started()).await;
    assert_eq!(daemon.service.kinds(), Vec::<String>::new());

    // A run of the daemon's own that fails before it starts an agent.
    let run = RequestBody::RunScheduledTask {
        task: "blank".to_string(),
    };
    handle(&daemon.state, None, run).await.unwrap();
    tasks_idle().await;
    assert_eq!(daemon.service.kinds(), ["run_failed"]);

    daemon
        .settings(SettingsChanges {
            notify_scheduled_task_condition_not_met: Some(true),
            notify_scheduled_task_started: Some(true),
            ..Default::default()
        })
        .await;
    daemon.run("t", "r3", condition_not_met()).await;
    daemon.run("t", "r4", started()).await;
    assert_eq!(
        daemon.service.kinds(),
        ["run_failed", "run_condition_not_met", "run_started"]
    );
}

/// An attempt whose answer was lost is made again for the same occurrence, under a nonce of its
/// own, and not before the wait the service asks for; once the wait is over it is not made.
#[tokio::test(start_paused = true)]
async fn a_retry_keeps_the_occurrence_and_ends_with_the_wait() {
    let daemon = daemon("push-retry", &[("s", SessionStatus::Working)]);
    let binding = daemon.enroll(1).await;
    let later = json!({ "result": "retry", "retry_after": 900 });
    daemon
        .service
        .answers(&binding, [Say::Lost, Say::Answer(200, later), Say::Lost]);

    daemon.waits("s").await;
    pass(FIRST_RETRY).await;
    let alerts = daemon.service.alerts();
    assert_eq!(alerts.len(), 2);
    assert_eq!(occurrence(&alerts[0]), occurrence(&alerts[1]));
    assert_ne!(alerts[0].nonce, alerts[1].nonce);

    pass(899_000).await;
    assert_eq!(daemon.service.alerts().len(), 2);
    pass(2_000).await;
    assert_eq!(daemon.service.alerts().len(), 3);

    daemon.status("s", SessionStatus::Working).await;
    pass(ALERT_LIFE).await;
    assert_eq!(daemon.service.alerts().len(), 3);
}

/// What the service may have submitted is never sent again.
#[tokio::test(start_paused = true)]
async fn an_unknown_outcome_is_final() {
    let daemon = daemon("push-unknown", &[("s", SessionStatus::Working)]);
    let binding = daemon.enroll(1).await;
    daemon
        .service
        .answers(&binding, [Say::Answer(200, json!({ "result": "unknown" }))]);

    daemon.waits("s").await;
    pass(ALERT_LIFE).await;
    assert_eq!(daemon.service.alerts().len(), 1);
}

/// A recipient whose attempt hangs holds back neither another one nor the events.
#[tokio::test(start_paused = true)]
async fn one_recipient_does_not_hold_back_another() {
    let daemon = daemon(
        "push-isolated",
        &[("a", SessionStatus::Working), ("b", SessionStatus::Working)],
    );
    let slow = daemon.enroll(1).await;
    let other = daemon.enroll(2).await;
    daemon.service.answers(&slow, [Say::Hang]);

    daemon.waits("a").await;
    daemon.waits("b").await;

    let sent_to = |binding: &str| {
        let alerts = daemon.service.alerts();
        alerts
            .iter()
            .filter(|sent| sent.body["binding"] == *binding)
            .count()
    };
    assert_eq!((sent_to(&slow), sent_to(&other)), (1, 2));
}

/// Unbinding stops the alerts of that binding at once, those queued included, and the service is
/// asked until it confirms; the other phone's go on.
#[tokio::test(start_paused = true)]
async fn unbinding_stops_at_once_and_is_retried_until_confirmed() {
    let daemon = daemon("push-unbind", &[("s", SessionStatus::Working)]);
    let gone = daemon.enroll(1).await;
    let kept = daemon.enroll(2).await;
    daemon.service.answers(&gone, [Say::Lost, Say::Lost]);
    daemon.waits("s").await;

    assert_eq!(
        daemon.push.unbind(&gone).await,
        Some(BindingState::Revoking)
    );
    tasks_idle().await;
    assert_eq!(daemon.push.status(&gone).0, Some(BindingState::Revoking));
    assert_eq!(
        daemon.push.report(&gone, 9, START + 30 * DAY).await,
        Some(BindingState::Revoking),
        "a late report does not bring it back"
    );
    pass(FIRST_RETRY).await;
    assert_eq!(daemon.push.status(&gone).0, Some(BindingState::Revoked));
    assert_eq!(daemon.service.all("/v1/revoke").len(), 2);

    daemon.status("s", SessionStatus::Working).await;
    daemon.waits("s").await;
    let last = daemon.service.alerts();
    assert_eq!(last.len(), 3);
    assert_eq!(last[2].body["binding"], kept);
    assert_eq!(daemon.push.unbind("other").await, None);
}

/// A refused token pauses the binding until a higher generation is reported; a refusal of an older
/// generation than the one known is about a token replaced since, and the alert is sent again.
#[tokio::test(start_paused = true)]
async fn a_refused_token_counts_for_its_generation_only() {
    let daemon = daemon("push-token", &[("s", SessionStatus::Working)]);
    let binding = daemon.enroll(1).await;
    let refused = |generation: u64| {
        Say::Answer(
            200,
            json!({ "result": "inactive", "reason": "token_invalid", "generation": generation }),
        )
    };
    daemon.push.report(&binding, 2, START + 30 * DAY).await;
    daemon.service.answers(&binding, [refused(1)]);
    daemon.waits("s").await;
    pass(FIRST_RETRY).await;
    assert_eq!(daemon.service.alerts().len(), 2);
    assert_eq!(daemon.push.status(&binding).0, Some(BindingState::Active));

    daemon.service.answers(&binding, [refused(2)]);
    daemon.status("s", SessionStatus::Working).await;
    daemon.waits("s").await;
    let needs_token = Some(BindingState::NeedsToken);
    assert_eq!(daemon.push.status(&binding).0, needs_token);
    assert_eq!(
        daemon.push.report(&binding, 1, START + 30 * DAY).await,
        needs_token
    );
    daemon.status("s", SessionStatus::Working).await;
    daemon.waits("s").await;
    assert_eq!(
        daemon.service.alerts().len(),
        3,
        "nothing is sent meanwhile"
    );

    daemon.push.report(&binding, 3, START + 30 * DAY).await;
    daemon.status("s", SessionStatus::Working).await;
    daemon.waits("s").await;
    assert_eq!(daemon.service.alerts().len(), 4);
}

/// One outage that every phone's attempt runs into does not pause sending, and each phone still
/// gets the alert once the service is back.
#[tokio::test(start_paused = true)]
async fn one_outage_for_many_phones_costs_no_alert() {
    let daemon = daemon("push-outage", &[("s", SessionStatus::Working)]);
    let phones = FAILED_ROUNDS_BEFORE_PAUSE as u8 + 1;
    let mut bindings = Vec::new();
    for n in 1..=phones {
        let binding = daemon.enroll(n).await;
        daemon.service.answers(&binding, [Say::Lost]);
        bindings.push(binding);
    }
    daemon.waits("s").await;
    assert_eq!(daemon.push.status(&bindings[0]).1, Sending::Ready);

    pass(FIRST_RETRY).await;
    for binding in bindings {
        let alerts = daemon.service.alerts();
        let sent = alerts.iter().filter(|sent| sent.body["binding"] == binding);
        assert_eq!(sent.count(), 2, "{binding}");
    }
}

/// A daemon whose clock the service finds off tries again under a new signature, and goes on once
/// the clocks agree.
#[tokio::test(start_paused = true)]
async fn a_clock_that_was_off_does_not_stop_sending() {
    let daemon = daemon("push-clock", &[("s", SessionStatus::Working)]);
    let binding = daemon.enroll(1).await;
    let stale = Say::Answer(401, json!({ "error": "stale_timestamp" }));
    daemon.service.answers(&binding, [stale.clone(), stale]);

    daemon.waits("s").await;
    pass(ALERT_LIFE).await;
    let alerts = daemon.service.alerts();
    assert_eq!(alerts.len(), 3);
    assert_ne!(alerts[0].nonce, alerts[1].nonce);
    assert!(alerts[0].at < alerts[1].at);
    assert_eq!(daemon.push.status(&binding).1, Sending::Ready);
}

/// A service that refuses the daemon is sent no more alerts, while a revocation still goes out.
#[tokio::test(start_paused = true)]
async fn a_refused_daemon_sends_revocations_only() {
    let daemon = daemon("push-halt", &[("s", SessionStatus::Working)]);
    let binding = daemon.enroll(1).await;
    let refusal = json!({ "error": "daemon_not_authorized" });
    daemon
        .service
        .answers(&binding, [Say::Answer(403, refusal)]);
    daemon.waits("s").await;
    assert_eq!(daemon.push.status(&binding).1, Sending::Halted);

    daemon.status("s", SessionStatus::Working).await;
    daemon.waits("s").await;
    pass(DAY).await;
    assert_eq!(daemon.service.alerts().len(), 1);
    daemon.push.unbind(&binding).await;
    tasks_idle().await;
    assert_eq!(daemon.push.status(&binding).0, Some(BindingState::Revoked));
}

/// An occurrence is resolved for the bindings it was announced to alone, to what its target is now.
#[tokio::test(start_paused = true)]
async fn an_occurrence_resolves_to_its_target_as_it_is_now() {
    let daemon = daemon("push-resolve", &[("s", SessionStatus::Working)]);
    let binding = daemon.enroll(1).await;
    daemon.waits("s").await;
    let first = occurrence(&daemon.service.alerts()[0]);
    let later = daemon.enroll(2).await;
    let resolve = |binding: &str, id: &str| daemon.push.resolve(binding, id).unwrap();
    let session = Target::Session {
        session: "s".to_string(),
    };
    assert_eq!(
        resolve(&binding, &first),
        Resolved::Current(session.clone())
    );
    assert_eq!(resolve(&later, &first), Resolved::Unknown);
    assert_eq!(resolve(&binding, "no-such-occurrence"), Resolved::Unknown);

    daemon.status("s", SessionStatus::Working).await;
    assert_eq!(resolve(&binding, &first), Resolved::Over(session.clone()));
    daemon.waits("s").await;
    assert_eq!(resolve(&binding, &first), Resolved::Over(session));

    daemon.state.archive_session_record("s").unwrap();
    tasks_idle().await;
    assert_eq!(resolve(&binding, &first), Resolved::Gone);
    pass(OCCURRENCE_KEPT).await;
    assert_eq!(resolve(&binding, &first), Resolved::Unknown);
}

/// What clients are told and answered once remote alerts run (`coordinator::push`).
#[tokio::test(start_paused = true)]
async fn clients_reach_the_running_alerts_by_the_protocol() {
    let daemon = daemon("push-protocol", &[("s", SessionStatus::Working)]);
    let ask = |body: Value| {
        let state = daemon.state.clone();
        async move {
            let body: RequestBody = serde_json::from_value(body).unwrap();
            let reply = handle(&state, Some("r".to_string()), body).await;
            reply.map(|reply| serde_json::to_value(reply.unwrap()).unwrap())
        }
    };

    assert_eq!(
        serde_json::to_value(crate::coordinator::push::service(&daemon.state)).unwrap(),
        json!({
            "origin": "https://push.example.test",
            "topic": "dev.example.octoboard",
            "environment": "sandbox",
        })
    );

    let refused = ask(json!({ "type": "create_push_binding", "installation": "no key" })).await;
    assert!(refused.is_err());
    assert!(daemon.service.all("/v1/pair").is_empty());
    let paired = ask(json!({ "type": "create_push_binding", "installation": installation(1) }))
        .await
        .unwrap();
    assert_eq!(paired["type"], "push_binding_created");
    assert_eq!(paired["grant_expires_at"], START + 600 * 1000);
    let binding = text(&paired["binding"]).to_string();

    let status = json!({ "type": "get_push_binding", "binding": binding });
    assert_eq!(ask(status.clone()).await.unwrap()["state"], "pending");
    for (generation, expires_at) in [(0, START + DAY), (1, i64::MAX)] {
        let invalid = ask(json!({"type":"update_push_binding","binding":binding,"generation":generation,"expires_at":expires_at})).await.unwrap();
        assert_eq!(invalid["state"], "unknown");
        assert_eq!(ask(status.clone()).await.unwrap()["state"], "pending");
    }
    let update = json!({
        "type": "update_push_binding",
        "binding": binding,
        "generation": 1,
        "expires_at": START + 30 * DAY,
    });
    daemon.service.answers(
        &binding,
        [Say::Answer(200, json!({"state":"pending","generation":0}))],
    );
    assert_eq!(ask(update.clone()).await.unwrap()["state"], "pending");
    // Reported on every connection, so the same report again changes nothing.
    for _ in 0..2 {
        let updated = ask(update.clone()).await.unwrap();
        assert_eq!(updated["type"], "push_binding");
        assert_eq!(updated["state"], "active");
        assert_eq!(updated["sending"], "ready");
    }

    daemon.waits("s").await;
    assert_eq!(ask(status).await.unwrap()["state"], "active");
    let alerted = occurrence(&daemon.service.alerts()[0]);
    let resolve = |occurrence: &str| {
        ask(json!({
            "type": "get_push_occurrence",
            "binding": binding,
            "occurrence": occurrence,
        }))
    };
    let current = resolve(&alerted).await.unwrap();
    assert_eq!(current["type"], "push_occurrence");
    assert_eq!(current["state"], "current");
    assert_eq!(current["session"], "s");
    assert_eq!(current["task"], Value::Null);
    assert_eq!(resolve("other").await.unwrap()["state"], "unknown");

    let revoke = json!({ "type": "revoke_push_binding", "binding": binding });
    assert_eq!(ask(revoke.clone()).await.unwrap()["state"], "revoking");
    tasks_idle().await;
    assert_eq!(ask(revoke).await.unwrap()["state"], "revoked");
    assert_eq!(ask(update).await.unwrap()["state"], "revoked");
}

/// The daemon after `before`, on the same file, whose store holds `sessions`.
fn restarted(before: &Daemon, label: &str, sessions: &[(&str, SessionStatus)]) -> Daemon {
    let (state, dir) = state_for_opening(label);
    for (id, status) in sessions {
        let mut session = bare_session(id, SessionKind::Hub);
        session.status = *status;
        state.store.insert_session(&session).unwrap();
    }
    let service = Arc::new(FakeService::default());
    let file = before.dir.join("push.json");
    let push = start(&state, &service, &before.clock, file);
    Daemon {
        state,
        dir,
        push,
        service,
        clock: before.clock.clone(),
    }
}

/// The next daemon goes on from the file: a wait it is shown from the start is not announced again
/// and its alert still resolves, the binding is there, and a revocation not confirmed is asked for
/// again.
#[tokio::test(start_paused = true)]
async fn a_restart_goes_on_from_the_file() {
    let before = daemon("push-restart", &[("s", SessionStatus::Working)]);
    let binding = before.enroll(1).await;
    let ending = before.enroll(2).await;
    before.waits("s").await;
    let first = occurrence(&before.service.alerts()[0]);
    before
        .service
        .answers(&ending, vec![Say::Lost; ATTEMPTS as usize]);
    before.push.unbind(&ending).await;
    tasks_idle().await;

    let after = restarted(
        &before,
        "push-restarted",
        &[("s", SessionStatus::WaitingUser)],
    );
    after.state.publish_session_by_id("s");
    pass(FIRST_RETRY).await;
    assert!(after.service.alerts().is_empty());
    assert_eq!(after.push.status(&binding).0, Some(BindingState::Active));
    assert_eq!(after.push.status(&ending).0, Some(BindingState::Revoked));
    assert!(matches!(
        after.push.resolve(&binding, &first).unwrap(),
        Resolved::Current(_)
    ));

    after.status("s", SessionStatus::Working).await;
    after.waits("s").await;
    assert_eq!(after.service.alerts().len(), 1);
}

/// A wait an agent reports, or a question set asks for, right after a restart is a new one, though
/// the session waited before it too.
#[tokio::test(start_paused = true)]
async fn a_new_wait_right_after_a_restart_is_announced() {
    let sessions = [("a", SessionStatus::Working), ("b", SessionStatus::Working)];
    let before = daemon("push-new-wait", &sessions);
    before.enroll(1).await;
    before.waits("a").await;
    before.waits("b").await;

    let after = restarted(&before, "push-new-wait-after", &sessions);
    after.waits("a").await;
    after
        .state
        .store
        .replace_question_set(&test_question_set("set", "b", 1))
        .unwrap();
    after.state.publish_session_by_id("b");
    tasks_idle().await;

    assert_eq!(after.service.kinds(), ["waiting", "waiting"]);
}

/// Only a wait read off the screen can be the one from before the restart, and only while nothing
/// shows that the session moved on: not after another status, nor once the grace is over.
#[test]
fn a_wait_on_the_screen_is_found_again_only_while_nothing_else_happened() {
    let on_screen = Shown::Waiting { on_screen: true };
    let reported = Shown::Waiting { on_screen: false };
    let working = Shown::At(SessionStatus::Working);
    let idle = Shown::At(SessionStatus::Idle);
    let cases = [
        ("drawn again", on_screen, vec![working, on_screen], 0, false),
        ("reported anew", on_screen, vec![reported], 0, true),
        (
            "moved on",
            on_screen,
            vec![idle, working, on_screen],
            0,
            true,
        ),
        ("too late", on_screen, vec![on_screen], RESTART_GRACE, true),
        ("was reported", reported, vec![on_screen], 0, true),
    ];
    for (name, waited, shown, later, new) in cases {
        let mut ledger = ledger_with_binding();
        ledger.session_shown("s", waited, START);
        let kept = serde_json::to_string(&ledger).unwrap();
        let mut ledger: Ledger = serde_json::from_str(&kept).unwrap();
        ledger.start(&BTreeMap::from([("s".to_string(), working)]), START);
        let last = shown
            .into_iter()
            .map(|shown| ledger.session_shown("s", shown, START + later))
            .last();
        let expected = if new {
            WaitChange::Began
        } else {
            WaitChange::FoundAgain
        };
        assert_eq!(last, Some(expected), "{name}");

        // However it came to wait, the next wait after it ends is a new one.
        ledger.session_shown("s", working, START + later);
        assert_eq!(
            ledger.session_shown("s", on_screen, START + later),
            WaitChange::Began,
            "{name}"
        );
    }
}

/// The file is there only while a phone is enrolled, is its user's alone, and holds no session's
/// title.
#[tokio::test(start_paused = true)]
async fn the_file_is_private_and_exists_only_with_a_binding() {
    let daemon = daemon("push-file", &[("s", SessionStatus::Working)]);
    let file = daemon.dir.join("push.json");
    daemon.waits("s").await;
    assert!(!file.exists());

    let binding = daemon.enroll(1).await;
    daemon.status("s", SessionStatus::Working).await;
    daemon.waits("s").await;
    let held = std::fs::read_to_string(&file).unwrap();
    let session = daemon.state.session_record("s").unwrap();
    assert!(held.contains(&binding));
    assert!(!held.contains(&session.title));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&file).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    daemon.push.unbind(&binding).await;
    pass(2 * DAY).await;
    daemon.status("s", SessionStatus::Working).await;
    assert!(!file.exists());
}

/// A file that is damaged, of another version or cannot be read keeps remote alerts off, and is left
/// to the byte as it was.
#[tokio::test(start_paused = true)]
async fn a_file_that_does_not_read_is_kept_and_nothing_starts() {
    let (state, dir) = state_for_opening("push-bad-file");
    let path = dir.join("push.json");
    let open = || try_start(&state, &Arc::default(), &clock(), path.clone());
    let kept = [
        "",
        "{",
        r#"{"version":1}"#,
        r#"{"version":1,"ledger":{"bindings":3}}"#,
        r#"{"version":2,"ledger":{"bindings":{}}}"#,
        r#"{"ledger":{}}"#,
    ];
    for text in kept {
        std::fs::write(&path, text).unwrap();
        assert!(open().is_err(), "{text}");
        tasks_idle().await;
        assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
    }
    std::fs::remove_file(&path).unwrap();
    std::fs::create_dir(&path).unwrap();
    assert!(open().is_err());
    assert!(path.is_dir());
}

/// A busy event stream cannot displace a wait already recorded at publication.
#[tokio::test(start_paused = true)]
async fn a_wait_survives_broadcast_overflow() {
    let daemon = daemon(
        "push-lag",
        &[("s", SessionStatus::Working), ("t", SessionStatus::Idle)],
    );
    daemon.enroll(1).await;

    // Overflow the stream before the sender gets to run.
    daemon
        .state
        .apply_hook_status("s", SessionStatus::WaitingUser)
        .unwrap();
    for _ in 0..2000 {
        daemon.state.publish_session_by_id("t");
    }
    tasks_idle().await;
    daemon.state.publish_session_by_id("s");
    tasks_idle().await;

    assert_eq!(daemon.service.alerts().len(), 1);
}

/// A workspace deleted while events are still unread has the sessions looked at only once those are
/// read: a wait they tell of is announced once.
#[tokio::test(start_paused = true)]
async fn a_deletion_does_not_announce_an_unread_wait_twice() {
    let daemon = daemon(
        "push-deletion",
        &[
            ("s", SessionStatus::WaitingUser),
            ("gone", SessionStatus::Idle),
        ],
    );
    let binding = daemon.enroll(1).await;
    daemon.waits("gone").await;
    let of_gone = occurrence(&daemon.service.alerts()[0]);

    // Without yielding, so that all of it is unread when the deletion is.
    daemon.state.store.delete_session("gone").unwrap();
    daemon.state.broadcast(Event::WorkspaceDeleted {
        workspace: "workspace-2".to_string(),
    });
    for status in [SessionStatus::Working, SessionStatus::WaitingUser] {
        daemon.state.apply_hook_status("s", status).unwrap();
    }
    tasks_idle().await;

    assert_eq!(daemon.service.alerts().len(), 2);
    assert_eq!(
        daemon.push.resolve(&binding, &of_gone).unwrap(),
        Resolved::Gone
    );
    let held = serde_json::to_value(&*daemon.push.ledger()).unwrap();
    assert!(held["waits"].get("s").is_some());
    assert!(held["waits"].get("gone").is_none());
}

fn run_target(n: usize) -> Target {
    Target::Run {
        task: "t".to_string(),
        run: format!("r{n}"),
    }
}

/// A ledger with the binding `b` active.
fn ledger_with_binding() -> Ledger {
    let mut ledger = Ledger::default();
    ledger.paired("b", "phone", START + 600_000, START);
    ledger.reported("b", 1, START + 30 * DAY, START);
    ledger
}

#[test]
fn an_attempt_waiting_for_io_loses_permission_on_revocation_or_expiry() {
    let mut ledger = ledger_with_binding();
    assert!(ledger.occurred(Kind::RunStarted, run_target(1), START));
    let Attempt::Alert { alert, .. } = ledger.take_due(START).remove(0) else {
        panic!("expected alert")
    };
    assert!(ledger.may_send(&alert, START));
    assert!(!ledger.may_send(&alert, START + ALERT_LIFE));
    ledger.unbind(&alert.binding, START);
    assert!(!ledger.may_send(&alert, START));
}

#[test]
fn the_queue_the_attempts_and_the_life_of_an_alert_are_bounded() {
    let mut ledger = ledger_with_binding();
    for n in 0..QUEUED_PER_BINDING {
        assert!(ledger.occurred(Kind::RunFailed, run_target(n), START));
    }
    assert!(!ledger.occurred(Kind::RunFailed, run_target(QUEUED_PER_BINDING), START));
    assert!(ledger.take_due(START + ALERT_LIFE).is_empty());

    // Another recipient that succeeds keeps the failures from pausing everything.
    let mut ledger = ledger_with_binding();
    ledger.occurred(Kind::RunFailed, run_target(0), START);
    let mut attempts = 0;
    while let Some(due) = ledger.next_due() {
        for attempt in ledger.take_due(due) {
            let Attempt::Alert { alert, .. } = attempt else {
                panic!("only an alert is due");
            };
            attempts += 1;
            ledger.alert_settled(&alert, SendOutcome::Retry { after: None }, due, 1.0);
            let other = Alert {
                binding: "other".to_string(),
                ..alert
            };
            ledger.alert_settled(&other, SendOutcome::Done, due, 1.0);
        }
    }
    assert_eq!(attempts, ATTEMPTS);
}

/// The alerts due at `now`, each settled as `outcome`.
fn settle_due(ledger: &mut Ledger, outcome: SendOutcome, now: i64) -> usize {
    let due = ledger.take_due(now);
    for attempt in &due {
        let Attempt::Alert { alert, .. } = attempt else {
            panic!("only alerts are due");
        };
        ledger.alert_settled(alert, outcome, now, 0.0);
    }
    due.len()
}

#[test]
fn a_pause_during_another_recipients_attempt_preserves_both_alerts() {
    let mut ledger = ledger_with_binding();
    ledger.paired("second", "second-phone", START + ledger::GRANT_LIFE, START);
    ledger.reported("second", 1, START + ledger::BINDING_LIFE, START);
    let mut now = START;
    ledger.occurred(Kind::RunFailed, run_target(0), now);
    let mut original = Vec::new();
    for round in 0..FAILED_ROUNDS_BEFORE_PAUSE {
        now = START + i64::from(round) * 2 * ROUND;
        let attempts = ledger.take_due(now);
        assert_eq!(attempts.len(), 2);
        for attempt in attempts {
            let Attempt::Alert { alert, .. } = attempt else {
                panic!("expected alert")
            };
            assert!(ledger.is_live(&alert, now));
            if round == 0 {
                original.push(alert.clone());
            }
            ledger.alert_settled(&alert, SendOutcome::Retry { after: None }, now, 0.0);
        }
    }
    for attempt in ledger.take_due(now + PAUSE) {
        let Attempt::Alert { alert, .. } = attempt else {
            panic!("expected alert")
        };
        let index = original
            .iter()
            .position(|a| a == &alert)
            .expect("original alert");
        original.remove(index);
    }
    assert!(original.is_empty());
}

/// Rounds that keep failing pause sending. What is queued stays, what happens meanwhile is queued
/// too, and after the pause both go out, but for a wait that is over and what has expired.
#[test]
fn a_pause_keeps_what_is_still_worth_sending() {
    let lost = SendOutcome::Retry { after: None };
    let mut ledger = ledger_with_binding();
    let mut now = START;
    for n in 0..FAILED_ROUNDS_BEFORE_PAUSE as usize {
        assert_eq!(ledger.sending(), Sending::Ready);
        now = START + n as i64 * ROUND;
        ledger.occurred(Kind::RunFailed, run_target(n), now);
        assert_eq!(settle_due(&mut ledger, lost, now), 1);
    }
    let until = now + PAUSE;
    assert_eq!(ledger.sending(), Sending::Degraded { until });

    let waiting = Shown::Waiting { on_screen: false };
    let session = |id: &str| Target::Session {
        session: id.to_string(),
    };
    for id in ["over", "waits"] {
        ledger.session_shown(id, waiting, now);
        assert!(ledger.occurred(Kind::Waiting, session(id), now));
    }
    ledger.session_shown("over", Shown::At(SessionStatus::Working), now);
    assert_eq!(settle_due(&mut ledger, lost, until - 1), 0);
    assert_eq!(ledger.next_due(), Some(until));

    // The first round after the pause that fails too pauses again, still losing nothing.
    assert_eq!(settle_due(&mut ledger, lost, until), 1);
    let until = until + PAUSE;
    assert_eq!(ledger.sending(), Sending::Degraded { until });
    let mut sent = 0;
    while settle_due(&mut ledger, SendOutcome::Done, until) > 0 {
        sent += 1;
    }
    assert_eq!(sent, FAILED_ROUNDS_BEFORE_PAUSE as usize + 1);
    assert_eq!(ledger.sending(), Sending::Ready);

    ledger.occurred(Kind::RunFailed, run_target(99), until);
    assert_eq!(settle_due(&mut ledger, lost, until + ALERT_LIFE), 0);
    assert_eq!(ledger.next_due(), None);
}

/// Enrolling a phone again ends its earlier binding, a pairing never reported back is forgotten,
/// and the number of bindings is bounded.
#[test]
fn bindings_are_replaced_forgotten_and_bounded() {
    let grant_ends = START + 600_000;
    let mut ledger = ledger_with_binding();
    ledger.paired("again", "phone", grant_ends, START);
    assert_eq!(ledger.binding_state("b", START), Some(BindingState::Active));
    ledger.reported("again", 1, START + 30 * DAY, START);
    assert_eq!(
        ledger.binding_state("b", START),
        Some(BindingState::Revoked)
    );

    for n in 1..BINDINGS {
        assert!(ledger.has_room(START));
        ledger.paired(&format!("p{n}"), &format!("phone {n}"), grant_ends, START);
    }
    assert!(!ledger.has_room(START));
    assert!(ledger.has_room(grant_ends));
    assert!(ledger.has_room(START + 2 * DAY));
    assert_eq!(ledger.binding_state("p1", START + 2 * DAY), None);
    assert_eq!(
        ledger.binding_state("again", START),
        Some(BindingState::Active)
    );
}

/// From the moment of the expiry the daemon knows, a binding is sent nothing, what was queued
/// included. A late report that renews it has it sent what happens from then on, and nothing from
/// before; one that does not renew it changes nothing.
#[test]
fn a_lapsed_binding_is_sent_nothing_until_it_is_renewed() {
    let ends = START + 30 * DAY;
    let done = SendOutcome::Done;
    let mut ledger = ledger_with_binding();
    ledger.occurred(Kind::RunFailed, run_target(0), ends - 2);
    assert_eq!(settle_due(&mut ledger, done, ends - 1), 1);
    ledger.occurred(Kind::RunFailed, run_target(1), ends - 1);
    assert_eq!(
        ledger.binding_state("b", ends - 1),
        Some(BindingState::Active)
    );

    let expired = Some(BindingState::Expired);
    assert_eq!(ledger.binding_state("b", ends), expired);
    assert!(!ledger.occurred(Kind::RunFailed, run_target(2), ends));
    assert_eq!(settle_due(&mut ledger, done, ends), 0);
    assert_eq!(ledger.reported("b", 1, ends, ends), expired);

    let renewed = ends + 30 * DAY;
    let active = Some(BindingState::Active);
    assert_eq!(ledger.reported("b", 1, renewed, ends + 1), active);
    assert_eq!(settle_due(&mut ledger, done, ends + 1), 0);
    assert!(ledger.occurred(Kind::RunFailed, run_target(3), ends + 1));
    assert_eq!(settle_due(&mut ledger, done, ends + 1), 1);

    // Renewed before anything looked at the queue again: what waited in it is not sent either.
    ledger.occurred(Kind::RunFailed, run_target(4), renewed - 1);
    assert_eq!(
        ledger.reported("b", 2, renewed + DAY, renewed),
        active,
        "another token renews it too"
    );
    assert_eq!(settle_due(&mut ledger, done, renewed), 0);
}

/// A binding past the expiry known here may live on at the service, so it is revoked there like any
/// other, and that is not given up as the time passes or a new phone needs a place.
#[test]
fn a_lapsed_binding_is_still_revoked() {
    let ends = START + 30 * DAY;
    let mut ledger = ledger_with_binding();
    let revoking = Some(BindingState::Revoking);
    assert_eq!(ledger.unbind("b", ends + DAY), revoking);
    assert_eq!(
        ledger.reported("b", 2, ends + 60 * DAY, ends + DAY),
        revoking
    );
    for n in 0..BINDINGS {
        assert!(ledger.has_room(ends + DAY));
        let grant_ends = ends + DAY + 600_000;
        ledger.paired(&format!("p{n}"), "another phone", grant_ends, ends + DAY);
    }

    let revoke = [Attempt::Revoke {
        binding: "b".to_string(),
    }];
    let mut now = ends + DAY;
    for _ in 0..3 {
        assert_eq!(ledger.take_due(now), revoke);
        let unconfirmed = RevokeOutcome::NotConfirmed { after: None };
        ledger.revocation_settled("b", unconfirmed, now, 0.0);
        now = ledger.next_due().unwrap();
    }
    ledger.take_due(now);
    ledger.revocation_settled("b", RevokeOutcome::Ended(BindingState::Revoked), now, 0.0);
    assert_eq!(ledger.binding_state("b", now), Some(BindingState::Revoked));
}

/// A binding past its expiry holds no place a new phone needs, whatever state it is in: the one
/// longest past it gives way, one renewed since stays, and all are forgotten in the end.
#[test]
fn a_lapsed_binding_holds_no_place() {
    let ends = START + 30 * DAY;
    let full = || {
        let mut ledger = Ledger::default();
        for n in 0..BINDINGS {
            let id = format!("b{n}");
            ledger.paired(&id, &format!("phone {n}"), START + 600_000, START);
            ledger.reported(&id, 1, ends + n as i64, START);
        }
        ledger
    };
    let later = ends + DAY;

    let mut ledger = full();
    assert!(!ledger.has_room(START));
    ledger.occurred(Kind::RunFailed, run_target(0), START);
    let refused = SendOutcome::TokenRefused {
        generation: Some(1),
    };
    assert_eq!(settle_due(&mut ledger, refused, START), BINDINGS);
    let needs_token = Some(BindingState::NeedsToken);
    assert_eq!(ledger.binding_state("b0", START), needs_token);

    let renewed = later + 30 * DAY;
    let active = Some(BindingState::Active);
    assert_eq!(ledger.reported("b0", 2, renewed, later), active);
    assert!(ledger.has_room(later));
    ledger.paired("new", "new phone", later + 600_000, later);
    assert_eq!(ledger.binding_state("b0", later), active);
    assert_eq!(ledger.reported("b1", 2, renewed, later), None);
    assert_eq!(ledger.reported("b2", 2, renewed, later), active);

    let mut ledger = full();
    ledger.has_room(ends + LAPSED_BINDING_KEPT + DAY);
    assert!(ledger.is_empty());
}

/// The requests the daemon signs are, to the byte, those of the shared vectors, and the vectors'
/// other signatures verify, over the lines the contract names.
#[test]
fn requests_match_the_shared_vectors() {
    let vectors = vectors();
    let (service, identity) = (service(), identity());
    assert_eq!(service.origin(), vectors["origin"]);
    assert_eq!(
        identity.public_key(),
        vectors["keys"]["daemon"]["public_key"]
    );
    let mut signed_here = 0;
    for vector in vectors["requests"].as_array().unwrap() {
        let name = text(&vector["name"]);
        let signer = &vectors["keys"][text(&vector["signed_by"])];
        UnparsedPublicKey::new(&ED25519, bytes(&signer["public_key"]))
            .verify(
                text(&vector["signed"]).as_bytes(),
                &bytes(&vector["signature"]),
            )
            .unwrap_or_else(|_| panic!("{name}: the signature does not verify"));

        let body: Value = serde_json::from_str(text(&vector["body"])).unwrap();
        let alert;
        let operation = match (name, text(&vector["path"])) {
            ("pair", _) => Operation::Pair {
                installation: text(&body["installation"]),
                topic: &service.topic,
                environment: service.environment,
            },
            (_, "/v1/send") => {
                alert = Alert {
                    binding: text(&body["binding"]).to_string(),
                    occurrence: text(&body["occurrence"]).to_string(),
                    kind: serde_json::from_value(body["kind"].clone()).unwrap(),
                    expires_at: body["expires_at"].as_i64().unwrap(),
                };
                Operation::Send(&alert)
            }
            ("revoke_by_daemon", _) => Operation::Revoke {
                binding: text(&body["binding"]),
            },
            _ => continue,
        };
        let timestamp = vector["timestamp"].as_i64().unwrap();
        let nonce = bytes(&vector["nonce"]).try_into().unwrap();
        let request = service::sign(&service, &identity, &operation, timestamp, nonce).unwrap();
        assert_eq!(
            request,
            SignedRequest {
                url: format!("{}{}", service.origin(), text(&vector["path"])),
                headers: [
                    ("Octoboard-Key", identity.public_key()),
                    ("Octoboard-Timestamp", timestamp.to_string()),
                    ("Octoboard-Nonce", text(&vector["nonce"]).to_string()),
                    (
                        "Octoboard-Signature",
                        text(&vector["signature"]).to_string()
                    ),
                ],
                body: text(&vector["body"]).to_string(),
            },
            "{name}"
        );
        signed_here += 1;
    }
    assert_eq!(signed_here, 6, "pair, one alert of each kind, and revoke");
}

/// A revocation the service puts off is asked for again no sooner than it says, and still is.
#[test]
fn a_revocation_put_off_waits_as_long_as_asked() {
    let mut ledger = ledger_with_binding();
    ledger.unbind("b", START);
    assert_eq!(ledger.take_due(START).len(), 1);
    let after = Some(3_600_000);
    ledger.revocation_settled("b", RevokeOutcome::NotConfirmed { after }, START, 0.0);

    assert!(ledger.take_due(START + 3_599_999).is_empty());
    assert_eq!(ledger.take_due(START + 3_600_000).len(), 1);
}

/// Every answer the contract lists, and those that are not the service's own.
#[test]
fn answers_are_read_as_the_contract_says() {
    let retry = SendOutcome::Retry { after: None };
    let ended = SendOutcome::Ended;
    let cases = [
        (200, json!({ "result": "accepted" }), SendOutcome::Done),
        (200, json!({ "result": "unknown" }), SendOutcome::Done),
        (
            200,
            json!({ "result": "retry", "retry_after": 900 }),
            SendOutcome::Retry {
                after: Some(900_000),
            },
        ),
        (
            200,
            json!({ "result": "dropped", "reason": "expired" }),
            SendOutcome::Dropped,
        ),
        (
            200,
            json!({ "result": "inactive", "reason": "pending" }),
            SendOutcome::Dropped,
        ),
        (
            200,
            json!({ "result": "inactive", "reason": "token_invalid", "generation": 4 }),
            SendOutcome::TokenRefused {
                generation: Some(4),
            },
        ),
        (
            200,
            json!({ "result": "inactive", "reason": "revoked" }),
            ended(BindingState::Revoked),
        ),
        (
            200,
            json!({ "result": "inactive", "reason": "expired" }),
            ended(BindingState::Expired),
        ),
        (200, json!("<html>"), retry),
        (302, json!({}), SendOutcome::Halted),
        (400, json!({ "error": "malformed" }), SendOutcome::Dropped),
        (401, json!({ "error": "stale_timestamp" }), retry),
        (401, json!({ "error": "unauthorized" }), SendOutcome::Halted),
        (
            403,
            json!({ "error": "daemon_not_authorized" }),
            SendOutcome::Halted,
        ),
        (403, json!("<html>"), retry),
        (
            404,
            json!({ "error": "unknown_binding" }),
            ended(BindingState::Revoked),
        ),
        (404, json!("<html>"), retry),
        (409, json!({ "error": "replayed" }), retry),
        (
            410,
            json!({ "error": "expired" }),
            ended(BindingState::Expired),
        ),
        (
            429,
            json!({ "error": "rate_limited", "retry_after": 60 }),
            SendOutcome::Retry {
                after: Some(60_000),
            },
        ),
        (503, json!({ "error": "unavailable" }), retry),
        (503, json!({ "error": "disabled" }), SendOutcome::Halted),
    ];
    for (status, body, expected) in cases {
        let reply = Reply {
            status,
            body: body.to_string(),
        };
        assert_eq!(
            service::send_outcome(Some(&reply)),
            expected,
            "{status} {body}"
        );
    }
    assert_eq!(service::send_outcome(None), retry);

    let revoked = |status, body: Value| {
        service::revoke_outcome(Some(&Reply {
            status,
            body: body.to_string(),
        }))
    };
    let confirmed = RevokeOutcome::Ended(BindingState::Revoked);
    assert_eq!(revoked(200, json!({ "state": "revoked" })), confirmed);
    assert_eq!(
        revoked(404, json!({ "error": "unknown_binding" })),
        confirmed
    );
    let unanswered = RevokeOutcome::NotConfirmed { after: None };
    assert_eq!(revoked(404, json!("<html>")), unanswered);
    assert_eq!(service::revoke_outcome(None), unanswered);
    assert_eq!(
        revoked(429, json!({ "error": "rate_limited", "retry_after": 3600 })),
        RevokeOutcome::NotConfirmed {
            after: Some(3_600_000),
        }
    );
}

#[test]
fn only_a_plain_https_origin_is_taken() {
    for origin in [
        "http://push.example.test",
        "https://push.example.test/",
        "https://push.example.test:443",
        "https://Push.example.test",
        "https://user@push.example.test",
        "https://",
    ] {
        assert!(
            Service::new(origin, "topic", Environment::Sandbox).is_err(),
            "{origin}"
        );
    }
    assert!(Service::new("https://localhost:8443", "topic", Environment::Production).is_ok());
}

#[tokio::test]
async fn startup_requires_private_operator_configuration_before_any_request() {
    use crate::hostfs::replace::{replace_beside, Permissions};

    let (state, dir) = state_for_opening("push-config");
    let service = Arc::new(FakeService::default());
    let transport = Arc::new(Link {
        service: service.clone(),
        clock: Arc::new(crate::time::now_millis),
    });
    let config = dir.join("push-config.json");
    let key = dir.join("operator.key");
    let load = || config::configure(&state, &dir, transport.clone());
    let pair = || {
        handle(
            &state,
            None,
            RequestBody::CreatePushBinding {
                installation: installation(1),
            },
        )
    };
    assert_eq!(load(), Err("configuration absent"));
    assert!(pair().await.is_err());
    assert!(crate::coordinator::push::service(&state).is_none());
    assert!(!config.exists());
    let write = |bytes: &[u8]| replace_beside(&config, bytes, Permissions::Private).unwrap();
    write(b"broken");
    assert_eq!(load(), Err("invalid configuration"));
    write(json!({"origin": "https://push.example.test", "topic": "dev.example.octoboard", "environment": "sandbox", "key_file": key}).to_string().as_bytes());
    assert_eq!(load(), Err("key missing or not private"));
    assert!(pair().await.is_err());
    assert!(service.sent.lock().unwrap().is_empty());
    assert!(!std::fs::read_dir(&*dir).unwrap().flatten().any(|e| {
        let name = e.file_name();
        let name = name.to_string_lossy();
        name.starts_with("push-") && name != "push-config.json"
    }));
    replace_beside(
        &key,
        text(&vectors()["keys"]["daemon"]["seed"]).as_bytes(),
        Permissions::Private,
    )
    .unwrap();
    load().unwrap();
    assert!(crate::coordinator::push::service(&state).is_some());
    assert!(pair().await.is_ok());
    assert_eq!(service.all("/v1/pair").len(), 1);
}

#[tokio::test(start_paused = true)]
async fn ownership_is_frozen_before_the_activation_reply_and_survives_restart() {
    use sha2::{Digest, Sha256};
    let daemon = daemon("push-handoff", &[("s", SessionStatus::Working)]);
    let first = daemon.enroll(1).await;
    let pending = daemon.push.pair(&installation(2)).await.unwrap().binding;
    let mut events = daemon.state.subscribe();
    daemon
        .state
        .apply_hook_status("s", SessionStatus::WaitingUser)
        .unwrap();
    let Event::SessionUpserted { session } = events.try_recv().unwrap() else {
        panic!("expected a wait")
    };
    let observed = session.push_observation.unwrap();
    let id = &observed.occurrence;
    assert_eq!(
        observed.tags,
        [format!("{:x}", Sha256::digest(format!("{id}\n{first}")))]
    );
    assert_eq!(
        daemon.push.report(&pending, 1, START + 30 * DAY).await,
        Some(BindingState::Active)
    );
    tasks_idle().await;
    let alerts = daemon.service.alerts();
    assert_eq!(alerts.len(), 1);
    assert_eq!(occurrence(&alerts[0]), *id);
    assert_eq!(
        daemon.push.resolve(&pending, id).unwrap(),
        Resolved::Unknown
    );
    let after = restarted(
        &daemon,
        "push-handoff-after",
        &[("s", SessionStatus::WaitingUser)],
    );
    let snapshot = after
        .state
        .wire_session(after.state.session_record("s").unwrap());
    assert_eq!(snapshot.push_observation, Some(observed));
    after.status("s", SessionStatus::Working).await;
    after.waits("s").await;
    assert_eq!(after.service.alerts().len(), 2);
}

#[tokio::test(start_paused = true)]
async fn two_runs_of_one_task_have_separate_occurrences_shared_with_the_control_link() {
    let daemon = daemon("push-run-ids", &[]);
    let binding = daemon.enroll(1).await;
    daemon
        .state
        .store
        .insert_scheduled_task(&task("t", "Check"))
        .unwrap();
    daemon
        .settings(SettingsChanges {
            notify_scheduled_task_condition_not_met: Some(true),
            ..Default::default()
        })
        .await;
    let mut events = daemon.state.subscribe();
    for run in ["first", "second"] {
        daemon.run("t", run, condition_not_met()).await;
    }
    let alerts = daemon.service.alerts();
    assert_eq!(alerts.len(), 2);
    assert_ne!(occurrence(&alerts[0]), occurrence(&alerts[1]));
    for alert in alerts {
        let Event::ScheduledTaskRunAdded { run } = events.try_recv().unwrap() else {
            panic!("expected a run")
        };
        let id = run.push_observation.unwrap().occurrence;
        assert_eq!(occurrence(&alert), id);
        assert_eq!(
            daemon.push.resolve(&binding, &id).unwrap(),
            Resolved::Current(Target::Run {
                task: "t".into(),
                run: run.id
            })
        );
    }
}

#[test]
fn the_phone_recognizes_the_binding_assigned_at_publication() {
    let vector: serde_json::Value =
        serde_json::from_str(include_str!("../../../../../contracts/push/ownership.json")).unwrap();
    assert_eq!(
        super::ledger::ownership_tag(
            vector["occurrence"].as_str().unwrap(),
            vector["binding"].as_str().unwrap()
        ),
        vector["tag"]
    );
}

#[tokio::test(start_paused = true)]
async fn release_defaults_yield_to_an_explicit_switch_or_private_identity() {
    use crate::config_document::export::{build, Selection};
    use crate::hostfs::replace::{replace_beside, Permissions};
    let (state, dir) = state_for_opening("push-release");
    let service = Arc::new(FakeService::default());
    let transport = Arc::new(Link {
        service: service.clone(),
        clock: clock(),
    });
    let defaults = json!({"origin":"https://push.example.test", "topic":"dev.example.octoboard","environment":"production"}).to_string();
    let configure = || config::configure_with(&state, &dir, transport.clone(), &defaults);
    let path = dir.join("push-config.json");
    replace_beside(&path, br#"{"enabled":false}"#, Permissions::Private).unwrap();
    assert_eq!(configure(), Err("disabled by configuration"));
    replace_beside(&path, b"{", Permissions::Private).unwrap();
    assert_eq!(configure(), Err("invalid configuration"));
    assert!(!dir.join("push-identity.key").exists());
    std::fs::remove_file(&path).unwrap();
    configure().unwrap();
    tasks_idle().await;
    let push = state.remote_push.get().unwrap();
    assert_eq!(push.service().environment, Environment::Production);
    assert_eq!(push.setup.identity.public_key(), public_key(&dir).unwrap());
    assert!(service.sent.lock().unwrap().is_empty());
    let key = std::fs::read_to_string(dir.join("push-identity.key")).unwrap();
    let document =
        serde_json::to_string(&build(&state.store, &Selection::full(true)).unwrap()).unwrap();
    assert!(!document.contains(&key[..42]));
    assert!(!document.contains("push-identity"));
    let operator = dir.join("operator.key");
    replace_beside(
        &operator,
        text(&vectors()["keys"]["daemon"]["seed"]).as_bytes(),
        Permissions::Private,
    )
    .unwrap();
    replace_beside(&path,json!({"origin":"https://push.example.test","environment":"sandbox","topic":"private","key_file":operator}).to_string().as_bytes(),Permissions::Private).unwrap();
    assert_eq!(public_key(&dir).unwrap(), identity().public_key());
}

#[test]
fn concurrent_creators_share_a_private_identity_and_never_repair_a_copy_or_corruption() {
    use crate::hostfs::replace::{replace_beside, Permissions};
    let home = ScratchDir::new("push-concurrent");
    let other = ScratchDir::new("push-copy");
    let path = home.join("push-identity.key");
    let staged = home.join(".push-interrupted.tmp");
    replace_beside(&staged, b"partial", Permissions::Private).unwrap();
    let keys = std::thread::scope(|scope| {
        let threads: Vec<_> = (0..8)
            .map(|_| scope.spawn(|| public_key(&home).unwrap()))
            .collect();
        threads
            .into_iter()
            .map(|t| t.join().unwrap())
            .collect::<Vec<_>>()
    });
    assert!(keys
        .iter()
        .all(|key| key == &keys[0] && service::is_public_key(key)));
    let record = crate::platform::fs::read_secret(&path, 128)
        .unwrap()
        .unwrap();
    let copy = other.join("push-identity.key");
    replace_beside(&copy, &record, Permissions::Private).unwrap();
    assert_eq!(public_key(&other), Err("damaged or copied push identity"));
    assert_eq!(std::fs::read(copy).unwrap(), record);
    replace_beside(&path, b"broken", Permissions::Private).unwrap();
    assert!(public_key(&home).is_err());
    assert_eq!(std::fs::read(path).unwrap(), b"broken");
}

#[tokio::test(start_paused = true)]
async fn pairing_throttle_survives_repeated_requests_and_a_restart() {
    let daemon = daemon("push-pair-limit", &[]);
    daemon.service.answers(
        "/v1/pair",
        [Say::Answer(
            429,
            json!({"error":"rate_limited","retry_after":3600}),
        )],
    );
    for _ in 0..3 {
        assert!(daemon.push.pair(&installation(1)).await.is_err());
    }
    assert_eq!(daemon.service.all("/v1/pair").len(), 1);
    let (state, _dir) = state_for_opening("restored-pair-limit");
    let restored = start(
        &state,
        &daemon.service,
        &daemon.clock,
        daemon.push.setup.file.clone(),
    );
    assert!(restored.pair(&installation(2)).await.is_err());
    assert_eq!(daemon.service.all("/v1/pair").len(), 1);
    pass(3_600_000).await;
    assert!(restored.pair(&installation(2)).await.is_ok());
}

#[tokio::test(start_paused = true)]
async fn daily_limits_drop_backlog_and_resume_with_new_events_only() {
    let daemon = daemon("push-daily", &[("s", SessionStatus::Working)]);
    let binding = daemon.enroll(1).await;
    let other = daemon.enroll(2).await;
    let reset = START + DAY;
    daemon.service.answers(
        &binding,
        [Say::Answer(
            429,
            json!({"error":"daily_limit","scope":"daemon","reset_at":reset/1000}),
        )],
    );
    daemon.waits("s").await;
    for id in [&binding, &other] {
        let status = crate::coordinator::push::get_push_binding(&daemon.state, None, id.clone());
        assert_eq!(
            serde_json::to_value(status).unwrap()["limited_until"],
            reset
        );
    }
    let sent = daemon.service.alerts().len();
    daemon.status("s", SessionStatus::Working).await;
    daemon.waits("s").await;
    pass(DAY).await;
    assert_eq!(daemon.service.alerts().len(), sent);
    daemon.status("s", SessionStatus::Working).await;
    daemon.waits("s").await;
    assert_eq!(daemon.service.alerts().len(), sent + 2);
}

#[tokio::test(start_paused = true)]
async fn the_last_accepted_phone_alert_switches_only_that_binding_to_local() {
    let daemon = daemon("push-phone-limit", &[("s", SessionStatus::Working)]);
    let binding = daemon.enroll(1).await;
    let other = daemon.enroll(2).await;
    let reset = START + DAY;
    let mut events = daemon.state.subscribe();
    daemon.service.answers(
        &binding,
        [Say::Answer(
            200,
            json!({"result":"accepted","scope":"phone","reset_at":reset/1000}),
        )],
    );
    daemon.waits("s").await;
    let mut notified = false;
    while let Ok(event) = events.try_recv() {
        if let Event::PushBinding {
            id: None,
            binding: id,
            limited_until: Some(until),
            ..
        } = event
        {
            assert_eq!((id, until), (binding.clone(), reset));
            notified = true;
        }
    }
    assert!(notified);
    assert_eq!(daemon.push.limited_until(&other), None);
    daemon.status("s", SessionStatus::Working).await;
    daemon.waits("s").await;
    let observed = daemon.push.ledger().observation("s").unwrap();
    assert_eq!(
        observed.tags,
        [super::ledger::ownership_tag(&observed.occurrence, &other)]
    );
    assert_eq!(daemon.service.alerts().len(), 3);
    let late = Reply {
        status: 429,
        body: json!({"error":"daily_limit","scope":"phone","reset_at":reset/1000}).to_string(),
    };
    assert_eq!(service::send_limit(Some(&late), reset), None);
    assert_eq!(service::send_outcome(Some(&late)), SendOutcome::Dropped);
}

#[tokio::test(start_paused = true)]
async fn a_short_throttle_suppresses_bursts_without_replaying_alerts() {
    let daemon = daemon("push-short", &[("s", SessionStatus::Working)]);
    let binding = daemon.enroll(1).await;
    daemon.service.answers(
        &binding,
        [Say::Answer(
            429,
            json!({"error":"rate_limited","retry_after":60}),
        )],
    );
    daemon.waits("s").await;
    daemon.status("s", SessionStatus::Working).await;
    daemon.waits("s").await;
    pass(60_000).await;
    assert_eq!(daemon.service.alerts().len(), 1);
    daemon.status("s", SessionStatus::Working).await;
    daemon.waits("s").await;
    assert_eq!(daemon.service.alerts().len(), 2);
}
