//! Signing OpenCode in by the two OAuth device sign-ins its own `opencode auth login` offers:
//! ChatGPT Plus or Pro through OpenAI, and GitHub Copilot on github.com. Both print a page and a
//! code and wait, then store the credential in `auth.json`, and both are driven here on a terminal
//! of their own ([`TerminalProcess`]) since the CLI draws its prompts only on one. A key typed by
//! the user is no route: the Log in dialog takes none.
//!
//! The login first asks which of the two the user means, as a choice question worded by the UI as
//! `provider.opencode.loginQuestion.sign_in_route`, with each route's id as an option. `--provider`
//! and `--method` skip the CLI's own menus for OpenAI; GitHub Copilot's one menu (the deployment
//! type) is answered with its first entry, github.com. GitHub Enterprise needs a typed address and
//! is left to the CLI's own prompt.
//!
//! Measured on 1.19.6 in a scratch home with nothing signed in, up to the printed code and no
//! further (`docs/agent-cli-reference.md`, section "OpenCode"): `Go to: <page>` and `Enter code:
//! <code>` on two lines, then a spinner. What it prints once the user authorizes (`Login
//! successful`, and exit status 0) is read from the CLI's source, not measured with an account.
//!
//! OpenCode 2 is driven the same way: its `auth login` menus were not measured, and an end that
//! does not say the sign-in succeeded reads as not confirmed.
//!
//! TODO(a ChatGPT Plus or Pro and a GitHub Copilot account): the end of both sign-ins (the line
//! the CLI prints and the credential it stores) and the ChatGPT device code's lifetime are
//! unverified.

use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use tokio::sync::Notify;

use crate::accounts::background_cli::TerminalProcess;
use crate::accounts::login::flows::{Flow, LoginFlow, Outcome, Progress};
use crate::protocol::{LoginAnswer, LoginQuestion};

/// The id of the question which sign-in is meant, worded by the UI as
/// `provider.opencode.loginQuestion.sign_in_route`, with each route's id as an option.
pub(super) const SIGN_IN_ROUTE: &str = "sign_in_route";

/// A device code lasts 15 minutes at GitHub (measured for Copilot); the daemon waits a little
/// longer so that the CLI's own expiry is what ends a login nobody completes.
const DEVICE_CODE_LIFE: Duration = Duration::from_secs(15 * 60);
const EXPIRY_MARGIN: Duration = Duration::from_secs(60);

const GITHUB_DEPLOYMENT_FIRST_OPTION: &str = "GitHub.com (Public)";
const LOGIN_SUCCEEDED: &str = "Login successful";

pub(super) struct OpenCodeLogin;

impl LoginFlow for OpenCodeLogin {
    fn run<'a>(
        &'a self,
        flow: &'a Flow,
        progress: &'a Progress,
        cancel: &'a Notify,
    ) -> Pin<Box<dyn Future<Output = Outcome> + Send + 'a>> {
        Box::pin(sign_in(flow, progress, cancel))
    }

    fn timeout(&self) -> Option<Duration> {
        Some(DEVICE_CODE_LIFE + EXPIRY_MARGIN)
    }
}

/// The two sign-ins, with the arguments of the CLI that start each and the pages each may name.
#[derive(Clone, Copy)]
enum Route {
    ChatGpt,
    GitHubCopilot,
}

impl Route {
    /// The routes, in the order they are offered.
    const ALL: [Route; 2] = [Route::ChatGpt, Route::GitHubCopilot];

    /// The id of the route, which the question offers as an option.
    fn id(self) -> &'static str {
        match self {
            Route::ChatGpt => "chatgpt",
            Route::GitHubCopilot => "github-copilot",
        }
    }

    fn args(self) -> &'static [&'static str] {
        match self {
            Route::ChatGpt => &[
                "auth",
                "login",
                "--provider",
                "openai",
                "--method",
                "ChatGPT Pro/Plus (headless)",
            ],
            Route::GitHubCopilot => &["auth", "login", "--provider", "github-copilot"],
        }
    }

    /// Whether `page` is one this route's sign-in is expected to name.
    fn names(self, page: &str) -> bool {
        let prefix = match self {
            Route::ChatGpt => "https://auth.openai.com/",
            Route::GitHubCopilot => "https://github.com/login/device",
        };
        page.starts_with(prefix) && !page.chars().any(char::is_whitespace)
    }
}

async fn sign_in(flow: &Flow, progress: &Progress, cancel: &Notify) -> Outcome {
    let ids = Route::ALL.map(Route::id);
    let question =
        LoginQuestion::choice(SIGN_IN_ROUTE, "Choose the account to sign in with.", &ids);
    let route = tokio::select! {
        () = cancel.notified() => return Outcome::Cancelled,
        answer = progress.ask(question) => match answer {
            Ok(LoginAnswer::Choice { choice }) => {
                match Route::ALL.into_iter().find(|route| route.id() == choice) {
                    Some(route) => route,
                    None => return flow.failed("the chosen sign-in is not one OpenCode offers here"),
                }
            }
            _ => return flow.failed("the sign-in question did not receive a choice"),
        },
    };
    let command = match flow.command(route.args()) {
        Ok(command) => command,
        Err(outcome) => return outcome,
    };
    let mut process = match TerminalProcess::spawn(&command, flow.agent.label()) {
        Ok(process) => process,
        Err(err) => return flow.failed(&format!("it could not be started: {err}")),
    };
    let outcome = exchange(flow, progress, cancel, route, &mut process).await;
    process.stop().await;
    outcome
}

/// What the CLI's lines have told so far.
#[derive(Default)]
struct Heard {
    page: Option<String>,
    announced: bool,
    succeeded: bool,
}

impl Heard {
    /// Takes in one line: the page, then the code that announces both to the user, and the
    /// success line.
    fn line(&mut self, route: Route, progress: &Progress, text: &str) {
        if let Some(found) = page_in(text).filter(|found| route.names(found)) {
            self.page = Some(found.to_owned());
        }
        if !self.announced {
            if let (Some(page), Some(code)) = (&self.page, code_in(text)) {
                progress.waiting(Some(page.clone()), Some(code.to_owned()), false, None);
                self.announced = true;
            }
        }
        self.succeeded |= text.contains(LOGIN_SUCCEEDED);
    }
}

async fn exchange(
    flow: &Flow,
    progress: &Progress,
    cancel: &Notify,
    route: Route,
    process: &mut TerminalProcess,
) -> Outcome {
    let mut heard = Heard::default();
    let mut menu_answered = false;
    loop {
        tokio::select! {
            () = cancel.notified() => return Outcome::Cancelled,
            Some(line) = process.lines.recv() => {
                if matches!(route, Route::GitHubCopilot)
                    && !menu_answered
                    && line.text.contains(GITHUB_DEPLOYMENT_FIRST_OPTION)
                {
                    // The first entry, github.com, is the menu's default.
                    if process.answer("").await.is_err() {
                        return flow.failed("the sign-in option could not be selected");
                    }
                    menu_answered = true;
                }
                heard.line(route, progress, &line.text);
            }
            success = process.child.exited() => {
                // What it printed last may still be on its way, and is read as the rest is.
                process
                    .drain(|line| heard.line(route, progress, &line.text))
                    .await;
                return if success == Some(true) && heard.announced && heard.succeeded {
                    Outcome::Succeeded
                } else if success == Some(true) {
                    flow.not_confirmed()
                } else {
                    flow.failed("OpenCode ended the sign-in")
                };
            }
        }
    }
}

/// The page on the CLI's `Go to: <page>` line.
fn page_in(line: &str) -> Option<&str> {
    let page = line.trim().rsplit_once("Go to: ")?.1.trim();
    (!page.is_empty()).then_some(page)
}

/// The code on the CLI's `Enter code: <code>` line: letters, digits and hyphens.
fn code_in(line: &str) -> Option<&str> {
    let code = line.trim().rsplit_once("Enter code: ")?.1.trim();
    ((4..=32).contains(&code.len())
        && code
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-'))
    .then_some(code)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The two lines `opencode auth login` printed for each route as measured on 1.19.6, behind
    /// the terminal's own bar and bullet.
    #[test]
    fn the_page_and_the_code_are_read_from_their_lines() {
        assert_eq!(
            page_in("●  Go to: https://auth.openai.com/codex/device"),
            Some("https://auth.openai.com/codex/device")
        );
        assert_eq!(code_in("●  Enter code: B2CG-SYID4"), Some("B2CG-SYID4"));
        assert_eq!(
            page_in("●  Go to: https://github.com/login/device"),
            Some("https://github.com/login/device")
        );
        assert_eq!(code_in("●  Enter code: 1399-1C12"), Some("1399-1C12"));
    }

    #[test]
    fn other_lines_are_neither() {
        for line in [
            "",
            "◒  Waiting for authorization",
            "Go to: ",
            "Enter code: ",
        ] {
            assert_eq!(page_in(line), None, "{line}");
            assert_eq!(code_in(line), None, "{line}");
        }
        assert_eq!(code_in("Enter code: AB CD"), None);
        assert_eq!(code_in("Enter code: AB;rm"), None);
    }

    #[test]
    fn a_route_takes_only_its_own_provider_s_page() {
        assert!(Route::ChatGpt.names("https://auth.openai.com/codex/device"));
        assert!(!Route::ChatGpt.names("https://github.com/login/device"));
        assert!(!Route::ChatGpt.names("http://auth.openai.com/codex/device"));
        assert!(Route::GitHubCopilot.names("https://github.com/login/device"));
        assert!(!Route::GitHubCopilot.names("https://github.com/login/device evil"));
        assert!(!Route::GitHubCopilot.names("https://evil.example/https://github.com/login/device"));
    }

    #[test]
    fn the_routes_pick_their_provider_and_no_other() {
        assert!(Route::ChatGpt.args().contains(&"openai"));
        assert!(Route::ChatGpt
            .args()
            .contains(&"ChatGPT Pro/Plus (headless)"));
        assert!(Route::GitHubCopilot.args().contains(&"github-copilot"));
        for route in [Route::ChatGpt, Route::GitHubCopilot] {
            assert!(!route.args().iter().any(|arg| arg.contains("API")));
        }
    }

    #[test]
    fn the_declared_wait_outlasts_the_device_code() {
        let wait = OpenCodeLogin.timeout().expect("a declared wait");
        assert!(wait > DEVICE_CODE_LIFE && wait <= Duration::from_secs(20 * 60));
    }

    #[cfg(unix)]
    mod on_a_terminal {
        use super::*;
        use crate::accounts::login::{AccountLogins, Start};
        use crate::protocol::{AccountLogin, AgentId, Event, LoginAnswerKind, LoginStatus};
        use crate::test_support::{app_state, fake_agent, PATIENCE};

        /// A stand-in for `opencode auth login` that checks the arguments of its route, prints the
        /// two lines the CLI printed on 1.19.6, then what `after` says.
        fn stand_in(route_check: &str, page: &str, after: &str) -> String {
            format!(
                r#"if [ "$1" = "--version" ]; then echo 1.19.6; exit 0; fi
{route_check}
echo 'Go to: {page}'
echo 'Enter code: ABCD-12345'
{after}"#
            )
        }

        const CHATGPT_CHECK: &str = r#"test "$1 $2 $3 $4 $5" = "auth login --provider openai --method" && test "$6" = "ChatGPT Pro/Plus (headless)" || exit 3"#;
        const COPILOT_CHECK: &str = r#"test "$1 $2 $3 $4" = "auth login --provider github-copilot" || exit 3
echo 'Select GitHub deployment type'
echo 'GitHub.com (Public)'
echo 'GitHub Enterprise'
IFS= read -r choice
test -z "$choice" || exit 4"#;

        /// Runs a login over `script`, answers its route question with `answer` and returns every
        /// update after the answer, up to the one that ends the login.
        async fn run(script: &str, answer: LoginAnswer) -> Vec<AccountLogin> {
            run_with(script, answer, false).await
        }

        /// What a stand-in does to hold its end until the test has seen the page shown, as the
        /// CLI holds it until the user has authorized: [`run_released`] opens it.
        const AWAIT_RELEASE: &str = r#"IFS= read -r released < "$OCTOBOARD_TEST_RELEASE""#;

        /// [`run`] for a stand-in that waits on [`AWAIT_RELEASE`], which the test opens once the
        /// page has been shown.
        async fn run_released(script: &str, answer: LoginAnswer) -> Vec<AccountLogin> {
            run_with(script, answer, true).await
        }

        /// [`run`], opening [`AWAIT_RELEASE`]'s pipe once the page has been shown where
        /// `release_at_page`.
        async fn run_with(
            script: &str,
            answer: LoginAnswer,
            release_at_page: bool,
        ) -> Vec<AccountLogin> {
            let (state, dir) = app_state("opencode-login");
            let agent = AgentId::OPENCODE;
            let mut env = fake_agent(&dir, agent.descriptor().binary, script);
            let release = dir.join("release");
            assert!(std::process::Command::new("mkfifo")
                .arg(&release)
                .status()
                .unwrap()
                .success());
            env.insert(
                "OCTOBOARD_TEST_RELEASE".to_owned(),
                release.to_string_lossy().into_owned(),
            );
            let mut events = state.subscribe();
            AccountLogins::start_for_test(
                &state,
                Start {
                    agent,
                    account: None,
                    config_dir: None,
                    resolved_dir: None,
                    browser_confirmation_started_at: None,
                },
                env,
                dir.join("run"),
            )
            .unwrap();
            let mut updates = Vec::new();
            let mut answered = Some(answer);
            let mut released = false;
            tokio::time::timeout(PATIENCE, async {
                loop {
                    let Ok(Event::AccountLoginUpdated { login }) = events.recv().await else {
                        continue;
                    };
                    if let Some(question) = &login.question {
                        assert_eq!(question.id, SIGN_IN_ROUTE);
                        assert_eq!(question.answer_kind, Some(LoginAnswerKind::Choice));
                        assert_eq!(question.options, ["chatgpt", "github-copilot"]);
                        if let Some(answer) = answered.take() {
                            state
                                .account_logins
                                .answer(&state, agent, None, &question.id, answer)
                                .unwrap();
                        }
                        continue;
                    }
                    let ended =
                        !matches!(login.status, LoginStatus::Starting | LoginStatus::Waiting);
                    if release_at_page && !released && login.authorization_url.is_some() {
                        released = true;
                        let release = release.clone();
                        tokio::task::spawn_blocking(move || std::fs::write(release, "go\n"))
                            .await
                            .unwrap()
                            .unwrap();
                    }
                    updates.push(login);
                    if ended {
                        break;
                    }
                }
            })
            .await
            .expect("the login ended");
            updates
        }

        fn announced(updates: &[AccountLogin], page: &str) {
            let waiting = updates
                .iter()
                .find(|login| login.authorization_url.is_some())
                .expect("the login named the page to the user");
            assert_eq!(waiting.authorization_url.as_deref(), Some(page));
            assert_eq!(waiting.device_code.as_deref(), Some("ABCD-12345"));
            assert_eq!(waiting.callback, None, "a device code ends in no redirect");
        }

        #[tokio::test]
        async fn choosing_chatgpt_signs_in_with_chatgpt_by_its_headless_method() {
            let page = "https://auth.openai.com/codex/device";
            let updates = run_released(
                &stand_in(
                    CHATGPT_CHECK,
                    page,
                    &format!("{AWAIT_RELEASE}\necho 'Login successful'; exit 0"),
                ),
                LoginAnswer::Choice {
                    choice: "chatgpt".into(),
                },
            )
            .await;
            announced(&updates, page);
            assert_eq!(updates.last().unwrap().status, LoginStatus::Succeeded);
        }

        #[tokio::test]
        async fn choosing_github_copilot_signs_in_choosing_github_com() {
            let page = "https://github.com/login/device";
            let updates = run_released(
                &stand_in(
                    COPILOT_CHECK,
                    page,
                    &format!("{AWAIT_RELEASE}\necho 'Login successful'; exit 0"),
                ),
                LoginAnswer::Choice {
                    choice: "github-copilot".into(),
                },
            )
            .await;
            announced(&updates, page);
            assert_eq!(updates.last().unwrap().status, LoginStatus::Succeeded);
        }

        /// A CLI that prints the page, the code and the success line and exits at once is read
        /// as one that ran its course: what it printed is taken in after its exit, as before it.
        #[tokio::test]
        async fn a_cli_that_prints_everything_and_exits_at_once_signs_in() {
            let page = "https://auth.openai.com/codex/device";
            let updates = run(
                &stand_in(CHATGPT_CHECK, page, "echo 'Login successful'; exit 0"),
                LoginAnswer::Choice {
                    choice: "chatgpt".into(),
                },
            )
            .await;
            announced(&updates, page);
            assert_eq!(updates.last().unwrap().status, LoginStatus::Succeeded);
        }

        #[tokio::test]
        async fn a_failed_authorization_fails_the_login() {
            let page = "https://auth.openai.com/codex/device";
            let updates = run(
                &stand_in(CHATGPT_CHECK, page, "echo 'Failed to authorize'; exit 1"),
                LoginAnswer::Choice {
                    choice: "chatgpt".into(),
                },
            )
            .await;
            assert_eq!(updates.last().unwrap().status, LoginStatus::Failed);
        }

        /// A page the route does not expect is never offered to the user.
        #[tokio::test]
        async fn an_unexpected_page_is_not_offered() {
            let updates = run(
                &stand_in(
                    CHATGPT_CHECK,
                    "https://evil.example/codex/device",
                    "echo 'Login successful'; exit 0",
                ),
                LoginAnswer::Choice {
                    choice: "chatgpt".into(),
                },
            )
            .await;
            assert!(updates
                .iter()
                .all(|login| login.authorization_url.is_none()));
            assert_eq!(updates.last().unwrap().status, LoginStatus::Failed);
        }

        fn failure_code(updates: &[AccountLogin]) -> crate::protocol::Code {
            updates
                .last()
                .and_then(|login| login.failure.as_ref())
                .expect("the login failed")
                .code
        }

        /// Success needs the CLI's own line and its exit status 0 both.
        #[tokio::test]
        async fn the_success_line_with_a_failing_exit_is_a_failed_login() {
            let page = "https://auth.openai.com/codex/device";
            let updates = run(
                &stand_in(CHATGPT_CHECK, page, "echo 'Login successful'; exit 1"),
                LoginAnswer::Choice {
                    choice: "chatgpt".into(),
                },
            )
            .await;
            assert_eq!(updates.last().unwrap().status, LoginStatus::Failed);
        }

        /// A clean end that never said it succeeded is not confirmed, rather than a plain failure.
        #[tokio::test]
        async fn a_clean_end_without_the_success_line_is_not_confirmed() {
            let page = "https://auth.openai.com/codex/device";
            let updates = run(
                &stand_in(CHATGPT_CHECK, page, "exit 0"),
                LoginAnswer::Choice {
                    choice: "chatgpt".into(),
                },
            )
            .await;
            assert_eq!(
                failure_code(&updates),
                crate::protocol::login_failure_code::NOT_CONFIRMED
            );
        }

        /// The line alone, with no page and code ever shown to the user, confirms nothing.
        #[tokio::test]
        async fn the_success_line_without_a_page_shown_is_not_a_success() {
            let updates = run(
                &format!(
                    "if [ \"$1\" = \"--version\" ]; then echo 1.19.6; exit 0; fi\n{CHATGPT_CHECK}\n\
                     echo 'Login successful'; exit 0"
                ),
                LoginAnswer::Choice {
                    choice: "chatgpt".into(),
                },
            )
            .await;
            assert_ne!(updates.last().unwrap().status, LoginStatus::Succeeded);
        }

        /// A page of the wrong provider for the chosen route is not shown, and the code with it.
        #[tokio::test]
        async fn the_other_routes_page_is_not_offered() {
            let updates = run(
                &stand_in(
                    CHATGPT_CHECK,
                    "https://github.com/login/device",
                    "echo 'Login successful'; exit 0",
                ),
                LoginAnswer::Choice {
                    choice: "chatgpt".into(),
                },
            )
            .await;
            assert!(updates
                .iter()
                .all(|login| { login.authorization_url.is_none() && login.device_code.is_none() }));
        }

        /// Only one of the two routes the question offers is an answer: the login keeps waiting
        /// on its question for anything else.
        #[tokio::test]
        async fn an_answer_that_is_not_one_of_the_routes_is_not_taken() {
            let (state, dir) = app_state("opencode-login-answer");
            let agent = AgentId::OPENCODE;
            let env = fake_agent(
                &dir,
                agent.descriptor().binary,
                &stand_in(
                    CHATGPT_CHECK,
                    "https://auth.openai.com/codex/device",
                    "echo 'Login successful'; exit 0",
                ),
            );
            let mut events = state.subscribe();
            AccountLogins::start_for_test(
                &state,
                Start {
                    agent,
                    account: None,
                    config_dir: None,
                    resolved_dir: None,
                    browser_confirmation_started_at: None,
                },
                env,
                dir.join("run"),
            )
            .unwrap();
            let mut refused = Vec::new();
            let mut ended = None;
            tokio::time::timeout(PATIENCE, async {
                loop {
                    let Ok(Event::AccountLoginUpdated { login }) = events.recv().await else {
                        continue;
                    };
                    if let Some(question) = &login.question {
                        if refused.is_empty() {
                            for answer in [
                                LoginAnswer::Choice {
                                    choice: "api".into(),
                                },
                                LoginAnswer::Choice { choice: "".into() },
                                LoginAnswer::Yes,
                                LoginAnswer::No,
                            ] {
                                refused.push(
                                    state
                                        .account_logins
                                        .answer(&state, agent, None, &question.id, answer)
                                        .is_err(),
                                );
                            }
                            // Still asking: the question was not taken by any of them.
                            assert!(state.account_logins.running()[0].question.is_some());
                            state
                                .account_logins
                                .answer(
                                    &state,
                                    agent,
                                    None,
                                    &question.id,
                                    LoginAnswer::Choice {
                                        choice: "chatgpt".into(),
                                    },
                                )
                                .unwrap();
                        }
                    } else if !matches!(login.status, LoginStatus::Starting | LoginStatus::Waiting)
                    {
                        ended = Some(login.status);
                        break;
                    }
                }
            })
            .await
            .expect("the login ended");
            assert_eq!(refused, [true, true, true, true]);
            // The valid answer was taken, and the login went on to its end.
            assert!(ended.is_some());
        }
    }
}
