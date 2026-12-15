//! A Qwen subscription (Qwen Plus or Pro) sign-in through the sign-in routes of Qwen Code's own
//! Web Shell server, the ones its Web Shell and its terminal screen use. Qwen Code runs the whole
//! device authorization (`/auth/subscription/flows`), saves the tokens in
//! `subscription_credentials.json`, and on the activation request chooses the method in the
//! account's settings. Octoboard asks for each step, shows the user the authorization page and
//! reads the resulting sign-in. See docs/agent-cli-reference.md, "Qwen Code", "Sign-in".

use std::future::Future;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::Notify;

use super::accounts::QwenAccounts;
use crate::accounts::background_cli::Process;
use crate::accounts::login::flows::{looks_like_device_code, Flow, Outcome, Progress};
use crate::accounts::quotas::sign_in::SignInReading;
use crate::accounts::AccountOps;

const POLL: Duration = Duration::from_secs(1);
const CALL_TIMEOUT: Duration = Duration::from_secs(15);
/// Activation asks the account service for the plan and the models before it saves anything.
const ACTIVATE_TIMEOUT: Duration = Duration::from_secs(60);
const REPLY_LIMIT: u64 = 256 * 1024;
const AUTHORIZE_PAGE: &str = "https://chat.qwen.ai/authorize?";

/// The loopback address of the Web Shell server and the secret it was given.
pub(super) struct Server {
    http: ureq::Agent,
    base: String,
    auth: String,
}

#[derive(Clone, Copy)]
enum Method {
    Get,
    Post,
}

impl Server {
    pub(super) fn new(port: u16, access: &str) -> Self {
        Self {
            http: ureq::Agent::config_builder()
                .proxy(None)
                .max_redirects(0)
                .http_status_as_error(false)
                .build()
                .into(),
            base: format!("http://127.0.0.1:{port}"),
            auth: format!("Bearer {access}"),
        }
    }

    /// The status and JSON body (`null` where there is none) the server answers `path` with, `None`
    /// where it does not answer in time or not in JSON.
    async fn call(
        &self,
        method: Method,
        path: String,
        body: Option<Value>,
        timeout: Duration,
    ) -> Option<(u16, Value)> {
        let (http, url, auth) = (
            self.http.clone(),
            format!("{}{path}", self.base),
            self.auth.clone(),
        );
        tokio::task::spawn_blocking(move || {
            let mut response = match (method, body) {
                (Method::Get, _) => http
                    .get(&url)
                    .config()
                    .timeout_global(Some(timeout))
                    .build()
                    .header("Authorization", &auth)
                    .call(),
                (Method::Post, body) => http
                    .post(&url)
                    .config()
                    .timeout_global(Some(timeout))
                    .build()
                    .header("Authorization", &auth)
                    .header("Content-Type", "application/json")
                    .send(body.unwrap_or_else(|| json!({})).to_string()),
            }
            .ok()?;
            let status = response.status().as_u16();
            let text = response
                .body_mut()
                .with_config()
                .limit(REPLY_LIMIT)
                .read_to_string()
                .ok()?;
            if text.trim().is_empty() {
                return Some((status, Value::Null));
            }
            Some((status, serde_json::from_str(&text).ok()?))
        })
        .await
        .ok()
        .flatten()
    }
}

/// Where a sign-in flow of the server stands.
#[derive(Debug, PartialEq, Eq)]
enum Standing<'a> {
    /// Waiting for the user to authorize on `url`, once the server has one.
    Waiting {
        url: Option<&'a str>,
    },
    Ready,
    Failed(&'a str),
}

/// `None` for a view that is not one of the shapes the server sends.
fn standing(view: &Value) -> Option<Standing<'_>> {
    match view["status"].as_str()? {
        "waiting" => Some(Standing::Waiting {
            url: view["authorizationUrl"].as_str(),
        }),
        "ready" => Some(Standing::Ready),
        "error" => Some(Standing::Failed(
            view["errorCode"]
                .as_str()
                .unwrap_or("authentication_failed"),
        )),
        _ => None,
    }
}

/// The authorization page and the device code its link carries, `None` for a link that is not
/// the page of Qwen's own site.
fn page_and_code(url: &str) -> Option<(&str, Option<&str>)> {
    let query = url.strip_prefix(AUTHORIZE_PAGE)?;
    if url.chars().any(char::is_whitespace) {
        return None;
    }
    let code = query
        .split('&')
        .find_map(|pair| pair.strip_prefix("user_code="))
        .filter(|code| looks_like_device_code(code));
    Some((url, code))
}

/// Runs `work` until it is done, the login is cancelled or the Web Shell has exited.
async fn guarded<T>(
    flow: &Flow,
    process: &mut Process,
    cancel: &Notify,
    work: impl Future<Output = T>,
) -> Result<T, Outcome> {
    tokio::select! {
        done = work => Ok(done),
        () = cancel.notified() => Err(Outcome::Cancelled),
        _ = process.child.wait() => Err(flow.failed("the Qwen Code Web Shell exited")),
    }
}

/// Signs the account in with a subscription through the server `process` runs.
pub(super) async fn sign_in(
    flow: &Flow,
    progress: &Progress,
    cancel: &Notify,
    process: &mut Process,
    server: &Server,
) -> Outcome {
    let id = match guarded(
        flow,
        process,
        cancel,
        server.call(
            Method::Post,
            "/auth/subscription/flows".into(),
            None,
            CALL_TIMEOUT,
        ),
    )
    .await
    {
        Ok(Some((201, view))) => match view["id"].as_str() {
            Some(id) if id.chars().all(|c| c.is_ascii_hexdigit() || c == '-') => id.to_owned(),
            _ => return flow.failed("Qwen Code started a sign-in it did not name"),
        },
        Ok(_) => return flow.failed("Qwen Code did not start the subscription sign-in"),
        Err(outcome) => return outcome,
    };

    let mut announced = false;
    let mut polls = tokio::time::interval(POLL);
    loop {
        polls.tick().await;
        let view = match guarded(
            flow,
            process,
            cancel,
            server.call(
                Method::Get,
                format!("/auth/subscription/flows/{id}"),
                None,
                CALL_TIMEOUT,
            ),
        )
        .await
        {
            Ok(Some((200, view))) => view,
            Ok(_) => return flow.failed("Qwen Code lost the subscription sign-in"),
            Err(outcome) => return outcome,
        };
        match standing(&view) {
            Some(Standing::Waiting { url: Some(url) }) if !announced => {
                let Some((page, code)) = page_and_code(url) else {
                    return flow
                        .failed("Qwen Code gave an authorization page that was not recognised");
                };
                progress.waiting(Some(page.to_owned()), code.map(str::to_owned), false, None);
                announced = true;
            }
            Some(Standing::Waiting { .. }) => {}
            Some(Standing::Ready) => break,
            Some(Standing::Failed("expired_token")) => return Outcome::TimedOut,
            Some(Standing::Failed("access_denied")) => {
                return flow.failed("the sign-in was declined on the authorization page")
            }
            Some(Standing::Failed(code)) => {
                return flow.failed(&format!("the subscription sign-in ended with {code}"))
            }
            None => {
                return flow.failed("Qwen Code reported a sign-in state that was not recognised")
            }
        }
    }

    // The tokens are saved by now; this request has the server choose the subscription for the
    // account (user scope, the way the terminal screen does).
    // TODO(a Qwen Plus or Pro subscription): this step and the device code's lifetime are read from
    // the server's code, not measured.
    let activated = guarded(
        flow,
        process,
        cancel,
        server.call(
            Method::Post,
            "/auth/subscription/model".into(),
            Some(json!({ "settingsScope": "provider" })),
            ACTIVATE_TIMEOUT,
        ),
    )
    .await;
    match activated {
        Ok(Some((200, _))) => {
            let signed_in = matches!(
                QwenAccounts.sign_in_state(flow.config_dir.as_deref(), &flow.shell_env),
                SignInReading::SignedIn { .. }
            );
            if signed_in {
                Outcome::Succeeded
            } else {
                flow.not_confirmed()
            }
        }
        Ok(Some((403, body))) => refused(flow, &body),
        Ok(_) => flow.failed("Qwen Code could not activate the subscription"),
        Err(outcome) => outcome,
    }
}

/// How a 403 on the activation ends the login.
fn refused(flow: &Flow, body: &Value) -> Outcome {
    match body["code"].as_str() {
        Some("subscription_required") => {
            flow.failed("this Qwen account has no Qwen Plus or Pro subscription")
        }
        Some("auth_type_enforced") => {
            flow.failed("a policy of the machine restricts how Qwen Code may sign in")
        }
        _ => flow.failed("Qwen Code refused to activate the subscription"),
    }
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::TcpListener;

    use super::*;
    use crate::protocol::AgentId;
    use crate::test_support::ScratchDir;

    /// Serves `replies` to as many requests, one connection each, returning each request's head.
    fn stand_in(replies: Vec<String>) -> (u16, std::thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let served = std::thread::spawn(move || {
            let mut heads = Vec::new();
            for reply in replies {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buffer = [0u8; 4096];
                let read = stream.read(&mut buffer).unwrap();
                heads.push(String::from_utf8_lossy(&buffer[..read]).into_owned());
                stream.write_all(reply.as_bytes()).unwrap();
            }
            heads
        });
        (port, served)
    }

    fn reply(status: &str, body: &str) -> String {
        format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    #[tokio::test]
    async fn a_call_carries_the_secret_and_reads_the_status_and_the_json_body() {
        let (port, served) = stand_in(vec![
            reply("201 Created", r#"{"id":"a-1","status":"waiting"}"#),
            reply("204 No Content", ""),
            reply("502 Bad Gateway", "not json"),
        ]);
        let server = Server::new(port, "secret");
        let flows = "/auth/subscription/flows".to_owned();
        let started = server
            .call(Method::Post, flows.clone(), None, CALL_TIMEOUT)
            .await;
        assert_eq!(
            started,
            Some((201, json!({"id": "a-1", "status": "waiting"})))
        );
        let empty = server
            .call(Method::Get, format!("{flows}/a-1"), None, CALL_TIMEOUT)
            .await;
        assert_eq!(empty, Some((204, Value::Null)));
        let garbled = server
            .call(Method::Get, format!("{flows}/a-1"), None, CALL_TIMEOUT)
            .await;
        assert_eq!(garbled, None);

        let heads = served.join().unwrap();
        assert!(heads[0].starts_with("POST /auth/subscription/flows HTTP/1.1"));
        assert!(heads[0].contains("Bearer secret"));
        assert!(heads[1].starts_with("GET /auth/subscription/flows/a-1 "));
        assert!(heads[2].starts_with("GET /auth/subscription/flows/a-1 "));
    }

    #[tokio::test]
    async fn a_server_that_is_not_there_is_no_answer() {
        let unused = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = unused.local_addr().unwrap().port();
        drop(unused);
        let server = Server::new(port, "secret");
        assert_eq!(
            server
                .call(Method::Get, "/auth/subscription".into(), None, CALL_TIMEOUT)
                .await,
            None
        );
    }

    #[test]
    fn a_refused_activation_says_why() {
        let scratch = ScratchDir::new("qwen-subscription-refused");
        let flow = Flow::unresolved(AgentId::QWEN, scratch.to_path_buf());
        for (code, detail) in [
            (
                "subscription_required",
                "this Qwen account has no Qwen Plus or Pro subscription",
            ),
            (
                "auth_type_enforced",
                "a policy of the machine restricts how Qwen Code may sign in",
            ),
            ("other", "Qwen Code refused to activate the subscription"),
        ] {
            let Outcome::Failed(failure) = refused(&flow, &json!({ "code": code })) else {
                panic!("the login did not fail for {code}");
            };
            assert_eq!(
                failure.params.get("detail").map(String::as_str),
                Some(detail)
            );
        }
    }

    #[test]
    fn a_flow_view_is_read_by_its_status() {
        let waiting = json!({"id": "a", "status": "waiting"});
        assert_eq!(standing(&waiting), Some(Standing::Waiting { url: None }));
        let announced = json!({"id": "a", "status": "waiting", "authorizationUrl": "https://x"});
        assert_eq!(
            standing(&announced),
            Some(Standing::Waiting {
                url: Some("https://x")
            })
        );
        let ready = json!({"id": "a", "status": "ready", "userInfo": {"member_type": "plus"}});
        assert_eq!(standing(&ready), Some(Standing::Ready));
        let failed = json!({"id": "a", "status": "error", "errorCode": "expired_token"});
        assert_eq!(standing(&failed), Some(Standing::Failed("expired_token")));
        let unnamed = json!({"id": "a", "status": "error"});
        assert_eq!(
            standing(&unnamed),
            Some(Standing::Failed("authentication_failed"))
        );
        assert_eq!(standing(&json!({"status": "paused"})), None);
        assert_eq!(standing(&json!({})), None);
    }

    #[test]
    fn the_authorization_page_and_its_code_are_taken_from_qwens_own_link() {
        let url =
            "https://chat.qwen.ai/authorize?user_code=GRNJ-DZZS&client=desktop&entry=qwen_code";
        assert_eq!(page_and_code(url), Some((url, Some("GRNJ-DZZS"))));
        let no_code = "https://chat.qwen.ai/authorize?client=cli";
        assert_eq!(page_and_code(no_code), Some((no_code, None)));
        let odd_code = "https://chat.qwen.ai/authorize?user_code=not+a+code";
        assert_eq!(page_and_code(odd_code), Some((odd_code, None)));
        for other in [
            "http://chat.qwen.ai/authorize?user_code=GRNJ-DZZS",
            "https://chat.qwen.ai.example/authorize?user_code=GRNJ-DZZS",
            "https://example.invalid/authorize?user_code=GRNJ-DZZS",
            "https://chat.qwen.ai/authorize?user_code=GRNJ-DZZS and more",
        ] {
            assert_eq!(page_and_code(other), None, "{other}");
        }
    }

    /// The whole subscription sign-in, as `qwen serve` is driven by the login: a stand-in `qwen`
    /// that listens on nothing and says it listens on the stand-in server's port, and that server.
    #[cfg(unix)]
    mod signing_in {
        use std::path::Path;
        use std::sync::{Arc, Mutex};

        use super::*;
        use crate::accounts::login::{AccountLogins, Start};
        use crate::protocol::{
            login_failure_code, AccountLogin, Event, LoginAnswer, LoginAnswerKind, LoginStatus,
        };
        use crate::providers::qwen::{QWEN_SETTINGS_FILE, QWEN_SUBSCRIPTION_FILE};
        use crate::test_support::{app_state, fake_agent, PATIENCE};

        const LINK: &str =
            "https://chat.qwen.ai/authorize?user_code=GRNJ-DZZS&client=desktop&entry=qwen_code";

        /// One request the stand-in server answers: what it sends back, and what it does first.
        struct Step {
            reply: String,
            before: Option<Box<dyn FnOnce() + Send>>,
        }

        fn step(status: &str, body: &str) -> Step {
            Step {
                reply: reply(status, body),
                before: None,
            }
        }

        /// What the stand-in server saw of one request.
        #[derive(Debug)]
        struct Seen {
            line: String,
            authorization: String,
            body: String,
        }

        /// Serves `steps` to as many requests, in turn, and records each as it arrives. Past a
        /// request the daemon's port probe sends, which is no request of the login's.
        fn serve(steps: Vec<Step>) -> (u16, Arc<Mutex<Vec<Seen>>>) {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let seen = Arc::new(Mutex::new(Vec::new()));
            let record = seen.clone();
            std::thread::spawn(move || {
                for step in steps {
                    let mut stream = crate::test_support::port_probe::accept_past_probes(&listener);
                    let mut request = Vec::new();
                    let mut chunk = [0u8; 4096];
                    let (head_end, length) = loop {
                        let read = stream.read(&mut chunk).unwrap();
                        request.extend_from_slice(&chunk[..read]);
                        let text = String::from_utf8_lossy(&request).into_owned();
                        if let Some(end) = text.find("\r\n\r\n") {
                            let length = text[..end]
                                .lines()
                                .find_map(|line| {
                                    line.to_ascii_lowercase()
                                        .strip_prefix("content-length:")
                                        .and_then(|value| value.trim().parse::<usize>().ok())
                                })
                                .unwrap_or(0);
                            break (end + 4, length);
                        }
                        assert!(read > 0, "the request ended before its head did");
                    };
                    while request.len() < head_end + length {
                        let read = stream.read(&mut chunk).unwrap();
                        assert!(read > 0, "the request ended before its body did");
                        request.extend_from_slice(&chunk[..read]);
                    }
                    let text = String::from_utf8_lossy(&request).into_owned();
                    let head = &text[..head_end];
                    record.lock().unwrap().push(Seen {
                        line: head.lines().next().unwrap_or_default().to_owned(),
                        authorization: head
                            .lines()
                            .find_map(|line| {
                                line.to_ascii_lowercase()
                                    .starts_with("authorization:")
                                    .then(|| line["authorization:".len()..].trim().to_owned())
                            })
                            .unwrap_or_default(),
                        body: text[head_end..].to_owned(),
                    });
                    if let Some(before) = step.before {
                        before();
                    }
                    stream.write_all(step.reply.as_bytes()).unwrap();
                }
            });
            (port, seen)
        }

        /// What one login came to.
        struct Ended {
            updates: Vec<AccountLogin>,
            /// The secret the login gave the CLI, which the server was asked with.
            token: String,
        }

        /// Runs a login of Qwen Code that answers its route question with `choice`, against a
        /// stand-in `qwen` that says it listens on `port`. `with_account` is given the account's
        /// directory before the login starts. `at_page`, where set, is run once the page is
        /// shown, and the login is then left to end by itself.
        async fn login(
            port: u16,
            choice: &str,
            with_account: impl FnOnce(&Path),
            mut on_update: impl FnMut(&AccountLogin, &Path),
        ) -> Ended {
            let (state, dir) = app_state("qwen-subscription-login");
            let agent = AgentId::QWEN;
            let account = dir.join("account");
            std::fs::create_dir_all(&account).unwrap();
            with_account(&account);
            let hold = dir.join("hold");
            assert!(std::process::Command::new("mkfifo")
                .arg(&hold)
                .status()
                .unwrap()
                .success());
            let script = format!(
                "printf '%s' \"$QWEN_SERVER_TOKEN\" > '{token}'\n\
                 echo 'qwen serve listening on http://127.0.0.1:{port} (mode=http-bridge, workspace=/scratch)'\n\
                 IFS= read -r held < '{hold}'",
                token = dir.join("token").display(),
                hold = hold.display(),
            );
            let env = fake_agent(&dir, agent.descriptor().binary, &script);
            let mut events = state.subscribe();
            let account_text = account.to_string_lossy().into_owned();
            AccountLogins::start_for_test(
                &state,
                Start {
                    agent,
                    account: Some("qwen-a".to_owned()),
                    config_dir: Some(account_text.clone()),
                    resolved_dir: Some(account_text),
                    browser_confirmation_started_at: None,
                },
                env,
                dir.join("run"),
            )
            .unwrap();
            let mut updates = Vec::new();
            tokio::time::timeout(PATIENCE, async {
                loop {
                    let Ok(Event::AccountLoginUpdated { login }) = events.recv().await else {
                        continue;
                    };
                    if let Some(question) = &login.question {
                        assert_eq!(question.id, "sign_in_route");
                        assert_eq!(question.answer_kind, Some(LoginAnswerKind::Choice));
                        assert_eq!(question.options, ["subscription", "provider-key"]);
                        state
                            .account_logins
                            .answer(
                                &state,
                                agent,
                                Some("qwen-a".to_owned()),
                                &question.id,
                                LoginAnswer::Choice {
                                    choice: choice.to_owned(),
                                },
                            )
                            .unwrap();
                        continue;
                    }
                    on_update(&login, &account);
                    let ended =
                        !matches!(login.status, LoginStatus::Starting | LoginStatus::Waiting);
                    updates.push(login);
                    if ended {
                        break;
                    }
                }
            })
            .await
            .expect("the login ended");
            Ended {
                updates,
                token: std::fs::read_to_string(dir.join("token")).unwrap_or_default(),
            }
        }

        /// What the server saves once a subscription is activated: the method chosen, and the
        /// tokens.
        fn saved_by_activation(account: &Path) -> impl FnOnce() + Send + 'static {
            let account = account.to_path_buf();
            move || {
                std::fs::write(
                    account.join(QWEN_SETTINGS_FILE),
                    r#"{"security":{"auth":{"selectedType":"qwen-subscription"}}}"#,
                )
                .unwrap();
                std::fs::write(
                    account.join(QWEN_SUBSCRIPTION_FILE),
                    r#"{"tokens":{"access_token":"t"}}"#,
                )
                .unwrap();
            }
        }

        fn waiting(url: Option<&str>) -> Step {
            let view = match url {
                Some(url) => json!({"id": "abc-1", "status": "waiting", "authorizationUrl": url}),
                None => json!({"id": "abc-1", "status": "waiting"}),
            };
            step("200 OK", &view.to_string())
        }

        fn started() -> Step {
            step("201 Created", r#"{"id":"abc-1","status":"waiting"}"#)
        }

        fn ready() -> Step {
            step("200 OK", r#"{"id":"abc-1","status":"ready"}"#)
        }

        fn errored(code: &str) -> Step {
            step(
                "200 OK",
                &json!({"id": "abc-1", "status": "error", "errorCode": code}).to_string(),
            )
        }

        /// The last update of a login, which has ended.
        fn last(ended: &Ended) -> &AccountLogin {
            ended.updates.last().unwrap()
        }

        /// The detail the failed login gives.
        fn detail(ended: &Ended) -> String {
            last(ended)
                .failure
                .as_ref()
                .expect("a failed login")
                .params
                .get("detail")
                .cloned()
                .unwrap_or_default()
        }

        /// The whole way: the flow is started, polled until it names the page, the link and its
        /// code are shown, and on ready the subscription is chosen for the provider scope; the
        /// login succeeds once the account reads as signed in.
        #[tokio::test]
        async fn a_subscription_signs_in_through_the_servers_flow() {
            // The server saves the account's files when it is asked to activate, where the login
            // made the account's directory.
            let account = Arc::new(Mutex::new(None::<std::path::PathBuf>));
            let held = account.clone();
            let (port, seen) = serve(vec![
                started(),
                waiting(Some(LINK)),
                ready(),
                Step {
                    reply: reply("200 OK", "{}"),
                    before: Some(Box::new(move || {
                        let account = held.lock().unwrap().clone().expect("the account");
                        saved_by_activation(&account)();
                    })),
                },
            ]);
            let ended = login(
                port,
                "subscription",
                |dir| *account.lock().unwrap() = Some(dir.to_path_buf()),
                |_, _| {},
            )
            .await;
            assert_eq!(last(&ended).status, LoginStatus::Succeeded);
            let shown = ended
                .updates
                .iter()
                .find(|login| login.authorization_url.is_some())
                .expect("the link was shown");
            assert_eq!(shown.authorization_url.as_deref(), Some(LINK));
            assert_eq!(shown.device_code.as_deref(), Some("GRNJ-DZZS"));
            assert_eq!(shown.callback, None, "a device code ends in no redirect");
            assert!(!shown.opened_by_agent);
            assert!(!ended.token.is_empty());
            let requests = seen.lock().unwrap();
            assert_eq!(
                requests
                    .iter()
                    .map(|request| request.line.as_str())
                    .collect::<Vec<_>>(),
                [
                    "POST /auth/subscription/flows HTTP/1.1",
                    "GET /auth/subscription/flows/abc-1 HTTP/1.1",
                    "GET /auth/subscription/flows/abc-1 HTTP/1.1",
                    "POST /auth/subscription/model HTTP/1.1",
                ]
            );
            let bearer = format!("Bearer {}", ended.token);
            assert!(requests
                .iter()
                .all(|request| request.authorization == bearer));
            let body: Value = serde_json::from_str(&requests[3].body).unwrap();
            assert_eq!(body, json!({"settingsScope": "provider"}));
        }

        /// An activation that was answered but left the account not signed in is not a success.
        #[tokio::test]
        async fn an_activation_that_leaves_the_account_signed_out_is_not_confirmed() {
            let (port, _) = serve(vec![
                started(),
                waiting(Some(LINK)),
                ready(),
                step("200 OK", "{}"),
            ]);
            let ended = login(port, "subscription", |_| {}, |_, _| {}).await;
            assert_eq!(last(&ended).status, LoginStatus::Failed);
            assert_eq!(
                last(&ended).failure.as_ref().unwrap().code,
                login_failure_code::NOT_CONFIRMED
            );
        }

        #[tokio::test]
        async fn an_expired_code_times_the_login_out() {
            let (port, seen) = serve(vec![started(), errored("expired_token")]);
            let ended = login(port, "subscription", |_| {}, |_, _| {}).await;
            assert_eq!(last(&ended).status, LoginStatus::TimedOut);
            assert_eq!(seen.lock().unwrap().len(), 2);
        }

        #[tokio::test]
        async fn a_refusal_on_the_authorization_page_is_declined() {
            let (port, _) = serve(vec![started(), errored("access_denied")]);
            let ended = login(port, "subscription", |_| {}, |_, _| {}).await;
            assert_eq!(last(&ended).status, LoginStatus::Failed);
            assert!(detail(&ended).contains("declined"), "{}", detail(&ended));
        }

        #[tokio::test]
        async fn any_other_error_ends_the_login_naming_its_code() {
            let (port, _) = serve(vec![started(), errored("server_busy")]);
            let ended = login(port, "subscription", |_| {}, |_, _| {}).await;
            assert_eq!(last(&ended).status, LoginStatus::Failed);
            assert!(detail(&ended).contains("server_busy"), "{}", detail(&ended));
        }

        #[tokio::test]
        async fn an_account_with_no_subscription_is_told_so_and_a_policy_is_told_too() {
            for (code, words) in [
                ("subscription_required", "Plus or Pro"),
                ("auth_type_enforced", "policy"),
            ] {
                let body = json!({"code": code}).to_string();
                let (port, seen) = serve(vec![started(), ready(), step("403 Forbidden", &body)]);
                let ended = login(port, "subscription", |_| {}, |_, _| {}).await;
                assert_eq!(last(&ended).status, LoginStatus::Failed, "{code}");
                assert!(detail(&ended).contains(words), "{code}: {}", detail(&ended));
                assert_eq!(seen.lock().unwrap().len(), 3, "{code}");
            }
        }

        /// A link that is not Qwen's own authorization page is never shown to the user.
        #[tokio::test]
        async fn a_link_that_is_not_qwens_authorization_page_is_not_shown() {
            let (port, seen) = serve(vec![
                started(),
                waiting(Some(
                    "https://chat.qwen.ai.evil.example/authorize?user_code=GRNJ-DZZS",
                )),
            ]);
            let ended = login(port, "subscription", |_| {}, |_, _| {}).await;
            assert_eq!(last(&ended).status, LoginStatus::Failed);
            assert!(ended
                .updates
                .iter()
                .all(|login| login.authorization_url.is_none() && login.device_code.is_none()));
            assert_eq!(seen.lock().unwrap().len(), 2);
        }

        /// A flow the server does not start is a failed login, with nothing polled or activated.
        #[tokio::test]
        async fn a_flow_the_server_does_not_start_fails_the_login() {
            for first in [
                step("500 Internal Server Error", "{}"),
                step("200 OK", r#"{"id":"abc-1"}"#),
                step("201 Created", r#"{"status":"waiting"}"#),
            ] {
                let (port, seen) = serve(vec![first]);
                let ended = login(port, "subscription", |_| {}, |_, _| {}).await;
                assert_eq!(last(&ended).status, LoginStatus::Failed);
                assert_eq!(seen.lock().unwrap().len(), 1);
            }
        }

        /// The provider key route is the one it was: the Web Shell's own page is shown, and the
        /// subscription routes are never asked.
        #[tokio::test]
        async fn the_provider_key_route_shows_the_web_shell_and_asks_no_subscription_route() {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let port = listener.local_addr().unwrap().port();
            let ended = login(
                port,
                "provider-key",
                |_| {},
                |login, account| {
                    // Signed in at the Web Shell: the account's files change.
                    if login.authorization_url.is_some() {
                        saved_by_activation(account)();
                    }
                },
            )
            .await;
            assert_eq!(last(&ended).status, LoginStatus::Succeeded);
            let shown = ended
                .updates
                .iter()
                .find(|login| login.authorization_url.is_some())
                .expect("the Web Shell was shown");
            assert_eq!(
                shown.authorization_url.as_deref(),
                Some(format!("http://127.0.0.1:{port}/#token={}", ended.token).as_str())
            );
            assert_eq!(shown.device_code, None);
            // The page is itself on the loopback address; it is no redirect back to one.
            assert_eq!(shown.callback, None);
            crate::test_support::assert_only_probes_connected(&listener);
        }
    }
}
