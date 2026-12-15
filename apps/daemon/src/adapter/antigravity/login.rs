//! Antigravity CLI's Google OAuth flow uses a hosted redirect that gives the user a code.
//! See docs/agent-cli-reference.md, "Antigravity CLI", "Sign-in".

use std::future::Future;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::pin::Pin;
use std::time::Duration;

use tokio::sync::Notify;
use tokio::time::{self, Instant};

use crate::accounts::background_cli::{Line, TerminalProcess};
use crate::accounts::login::flows::{
    AlreadyAsking, BrowserConfirmation, Flow, LoginFlow, Outcome, Progress,
};
use crate::platform::term::Size;
use crate::protocol::{LoginAnswer, LoginAnswerKind, LoginQuestion};
use crate::providers::antigravity::APP_DATA_DIR;

pub(super) struct AntigravityLogin;

const PREPARATION_TIMEOUT: Duration = Duration::from_secs(30);
const AUTHORIZATION_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const CODE_QUESTION: &str = "google_authorization_code";
const LOGIN_MENU: &str = "Select login method:";
const GOOGLE_OAUTH: &str = "Google OAuth";
const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/";
const OAUTH_LOG_SUCCESS: &str = "OAuth: authenticated successfully as ";
const OAUTH_LOG_TAIL: u64 = 64 * 1024;
// The OAuth URL occupies one terminal row.
const LOGIN_SIZE: Size = Size {
    rows: 50,
    cols: 1024,
};

impl LoginFlow for AntigravityLogin {
    fn timeout(&self) -> Option<Duration> {
        Some(PREPARATION_TIMEOUT)
    }

    fn browser_confirmation(&self) -> Option<BrowserConfirmation> {
        Some(BrowserConfirmation {
            preparation: PREPARATION_TIMEOUT,
            authorization: AUTHORIZATION_TIMEOUT,
        })
    }

    fn run<'a>(
        &'a self,
        flow: &'a Flow,
        progress: &'a Progress,
        cancel: &'a Notify,
    ) -> Pin<Box<dyn Future<Output = Outcome> + Send + 'a>> {
        Box::pin(sign_in(flow, progress, cancel))
    }
}

async fn sign_in(flow: &Flow, progress: &Progress, cancel: &Notify) -> Outcome {
    if flow
        .browser_confirmation_deadline
        .is_some_and(|deadline| Instant::now() >= deadline)
    {
        return Outcome::TimedOut;
    }
    let account =
        crate::adapter::account_dir(flow.agent, flow.config_dir.as_deref(), &flow.shell_env);
    let home = match super::home::prepare_login_home(flow.scratch_dir(), &account) {
        Ok(home) => home,
        Err(err) => {
            return flow.failed(&format!(
                "the sign-in directory could not be prepared: {err}"
            ))
        }
    };
    let flag = super::home::directory_argument(&home);
    let mut command = match flow.command(&[&flag]) {
        Ok(command) => command,
        Err(outcome) => return outcome,
    };
    command
        .current_dir(flow.scratch_dir())
        .env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
    let mut process = match TerminalProcess::spawn_sized(&command, flow.agent.label(), LOGIN_SIZE) {
        Ok(process) => process,
        Err(err) => return flow.failed(&format!("it could not be started: {err}")),
    };

    let outcome = SignInTerminal {
        flow,
        progress,
        cancel,
        process: &mut process,
    }
    .exchange(&home)
    .await;
    if flow.browser_confirmation_deadline.is_some()
        && matches!(&outcome, Outcome::TimedOut | Outcome::Failed(_))
    {
        // Drop signals the CLI and finishes reaping and closing its terminal in the background.
        // Closing a Windows console can otherwise hold up the result.
        return outcome;
    }
    process.stop().await;
    outcome
}

struct SignInTerminal<'a> {
    flow: &'a Flow,
    progress: &'a Progress,
    cancel: &'a Notify,
    process: &'a mut TerminalProcess,
}

impl SignInTerminal<'_> {
    async fn exchange(&mut self, home: &Path) -> Outcome {
        let confirmation_deadline = self.flow.browser_confirmation_deadline;
        let preparation = async {
            let (url, mut code_requested) = self.prepare().await?;
            if confirmation_deadline.is_some() {
                let progress = self.progress;
                let answer = progress.confirm_browser_open(url);
                if self.ask(answer, &mut code_requested).await? != LoginAnswer::Yes {
                    return Err(self
                        .flow
                        .failed("the authorization page could not be opened"));
                }
            } else {
                self.progress.waiting(Some(url), None, true, None);
            }
            Ok(code_requested)
        };

        let code_requested = match confirmation_deadline {
            Some(deadline) => time::timeout_at(deadline, preparation)
                .await
                .unwrap_or(Err(Outcome::TimedOut)),
            None => preparation.await,
        };
        let code_requested = match code_requested {
            Ok(code_requested) => code_requested,
            Err(outcome) => return outcome,
        };
        let authorization = self.authorize(home, code_requested);
        if confirmation_deadline.is_some() {
            time::timeout(AUTHORIZATION_TIMEOUT, authorization)
                .await
                .unwrap_or(Outcome::TimedOut)
        } else {
            authorization.await
        }
    }

    async fn prepare(&mut self) -> Result<(String, bool), Outcome> {
        let mut menu = false;
        let mut method_selected = false;
        let mut code_requested = false;
        loop {
            let output = self.next_output().await?;
            let line = &output.text;
            if !method_selected && line.contains("Choose your color scheme:") {
                return Err(self.flow.failed(
                    "complete Antigravity CLI's first-run setup in its terminal, then try again",
                ));
            }
            if !method_selected {
                menu |= line.contains(LOGIN_MENU);
                if menu && line.contains(GOOGLE_OAUTH) {
                    // Google OAuth is the first option in the CLI's sign-in menu.
                    if self.process.answer("").await.is_err() {
                        return Err(self.flow.failed("the sign-in option could not be selected"));
                    }
                    method_selected = true;
                }
            }
            code_requested |= asks_for_code(line);
            if let Some(url) = output
                .hyperlinks
                .iter()
                .map(String::as_str)
                .chain(line.split_whitespace())
                .find(|url| {
                    !url.chars().any(|ch| ch.is_whitespace() || ch.is_control())
                        && url.strip_prefix(GOOGLE_AUTH_URL).is_some_and(|path| {
                            path.starts_with("v2/auth?") || path.starts_with("auth?")
                        })
                })
            {
                return Ok((url.to_owned(), code_requested));
            }
        }
    }

    async fn authorize(&mut self, home: &Path, mut code_requested: bool) -> Outcome {
        while !code_requested {
            match self.next_output().await {
                Ok(output) => code_requested = asks_for_code(&output.text),
                Err(outcome) => return outcome,
            }
        }
        let mut question = LoginQuestion::new(
            CODE_QUESTION,
            "Paste the authorization code from the browser.",
            &[],
        );
        question.answer_kind = Some(LoginAnswerKind::SecretText);
        let progress = self.progress;
        let answer = progress.ask(question);
        let secret_text = match self.ask(answer, &mut code_requested).await {
            Ok(LoginAnswer::SecretText { secret_text }) => secret_text,
            Ok(_) => return self.flow.failed("the login question did not receive text"),
            Err(outcome) => return outcome,
        };
        if secret_text.as_str().chars().any(char::is_whitespace) {
            return self.flow.failed("the authorization code must be one word");
        }
        if self.process.paste_secret(&secret_text).await.is_err() {
            return self.flow.failed("the authorization code could not be sent");
        }
        let log_success = wait_for_oauth_log(home);
        tokio::pin!(log_success);
        loop {
            tokio::select! {
                () = &mut log_success => return Outcome::Succeeded,
                output = self.next_output() => if let Err(outcome) = output {
                    return outcome;
                },
            }
        }
    }

    async fn ask(
        &mut self,
        answer: impl Future<Output = Result<LoginAnswer, AlreadyAsking>>,
        code_requested: &mut bool,
    ) -> Result<LoginAnswer, Outcome> {
        tokio::pin!(answer);
        loop {
            tokio::select! {
                answer = &mut answer => return answer.map_err(|_| {
                    self.flow.failed("the login could not ask its next question")
                }),
                output = self.next_output() => *code_requested |= asks_for_code(&output?.text),
            }
        }
    }

    async fn next_output(&mut self) -> Result<Line, Outcome> {
        let output = tokio::select! {
            () = self.cancel.notified() => return Err(Outcome::Cancelled),
            _ = self.process.child.exited() => return Err(self.flow.not_confirmed()),
            Some(output) = self.process.lines.recv() => output,
        };
        let line = &output.text;
        if line.contains("Authentication successful!") || line.starts_with("Logged in as ") {
            return Err(Outcome::Succeeded);
        }
        if line.contains("Authentication failed") || line.contains("authorization failed") {
            return Err(self.flow.not_confirmed());
        }
        Ok(output)
    }
}

fn asks_for_code(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    lower.contains("paste the authorization code") || lower.contains("enter the authorization code")
}

/// Antigravity can complete OAuth without delivering a success banner to the
/// private terminal. Its private login home holds the confirmation in a dated log file.
async fn wait_for_oauth_log(home: &Path) {
    let logs = home.join(APP_DATA_DIR).join("log");
    loop {
        let logs = logs.clone();
        if tokio::task::spawn_blocking(move || oauth_confirmed_in(&logs))
            .await
            .unwrap_or(false)
        {
            return;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

fn oauth_confirmed_in(logs: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(logs) else {
        return false;
    };
    let newest = entries
        .filter_map(Result::ok)
        .filter(|entry| {
            entry.file_type().is_ok_and(|kind| kind.is_file())
                && entry
                    .file_name()
                    .to_str()
                    .is_some_and(|name| name.starts_with("cli-") && name.ends_with(".log"))
        })
        .max_by_key(std::fs::DirEntry::file_name);
    let Some(newest) = newest else {
        return false;
    };
    let Ok(mut file) = crate::hostfs::open_regular(&newest.path()) else {
        return false;
    };
    let Ok(metadata) = file.metadata() else {
        return false;
    };
    let offset = metadata.len().saturating_sub(OAUTH_LOG_TAIL);
    if file.seek(SeekFrom::Start(offset)).is_err() {
        return false;
    }
    let mut tail = Vec::new();
    if file.take(OAUTH_LOG_TAIL).read_to_end(&mut tail).is_err() {
        return false;
    }
    // The remainder of this line names the user. Only the completion marker is used.
    String::from_utf8_lossy(&tail).lines().any(|line| {
        line.split_once("] ")
            .is_some_and(|(_, message)| message.starts_with(OAUTH_LOG_SUCCESS))
    })
}

#[cfg(test)]
mod oauth_log_tests {
    use super::*;

    #[test]
    fn the_login_declares_a_thirty_second_timeout() {
        assert_eq!(AntigravityLogin.timeout(), Some(Duration::from_secs(30)));
    }

    #[test]
    fn oauth_completion_is_read_from_the_dated_log() {
        let scratch = crate::test_support::ScratchDir::new("antigravity-oauth-log");
        let log = scratch.join("cli-20000101_000000.log");
        std::fs::write(&log, "[I browser.go] OAuth authorization is waiting\r\n").unwrap();
        assert!(!oauth_confirmed_in(&scratch));
        std::fs::write(
            &log,
            "[I oauth.go] OAuth: authenticated successfully as example@example.invalid\r\n",
        )
        .unwrap();
        assert!(oauth_confirmed_in(&scratch));
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::accounts::login::{AccountLogins, Start};
    use crate::protocol::{AgentId, Event, LoginStatus, Request, RequestBody};
    use crate::test_support::{app_state, fake_agent, PATIENCE};

    const TEXT_LINK: &str = "echo 'https://accounts.google.com/o/oauth2/v2/auth?state=example'";
    const AUTHORIZATION_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth?state=example";
    const COMPLETION_BANNER: &str = "echo 'Authentication successful!'";

    #[tokio::test]
    async fn the_browser_code_reaches_the_login_pty_as_a_paste() {
        sign_in_with_completion(TEXT_LINK, COMPLETION_BANNER, None).await;
    }

    #[tokio::test]
    async fn a_google_oauth_terminal_hyperlink_opens_the_code_question() {
        sign_in_with_completion(
            r#"printf '\033]8;;https://example.invalid/o/oauth2/v2/auth?state=ignored\007Help\033]8;;\007\n'
               printf '\033]8;id=google;%s\007Click here to authenticate\033]8;;\007\n' 'https://accounts.google.com/o/oauth2/v2/auth?state=example'"#,
            COMPLETION_BANNER,
            None,
        )
        .await;
    }

    #[tokio::test]
    async fn a_log_only_oauth_completion_finishes_the_login() {
        sign_in_with_completion(
            TEXT_LINK,
            r#"logs="${1#--gemini_dir=}/antigravity-cli/log"
               mkdir -p "$logs"
               echo '[I oauth.go] OAuth: authenticated successfully as example@example.invalid' > "$logs/cli-20000101_000000.log""#,
            None,
        )
        .await;
    }

    #[tokio::test]
    async fn confirming_the_browser_open_advances_to_the_code_question() {
        sign_in_with_completion(TEXT_LINK, COMPLETION_BANNER, Some(LoginAnswer::Yes)).await;
    }

    #[tokio::test]
    async fn reporting_that_the_browser_cannot_open_ends_the_login() {
        sign_in_with_completion(TEXT_LINK, COMPLETION_BANNER, Some(LoginAnswer::No)).await;
    }

    #[tokio::test]
    async fn a_browser_page_that_is_never_confirmed_times_out() {
        sign_in_that_times_out(false).await;
    }

    #[tokio::test]
    async fn a_code_never_entered_after_confirming_the_browser_times_out() {
        sign_in_that_times_out(true).await;
    }

    async fn sign_in_that_times_out(confirm_browser: bool) {
        use crate::protocol::AccountLogin;
        use crate::test_support::runtime_advanced;

        async fn update(
            events: &mut tokio::sync::broadcast::Receiver<Event>,
            matches: impl Fn(&AccountLogin) -> bool,
        ) -> AccountLogin {
            tokio::time::timeout(PATIENCE, async {
                loop {
                    if let Event::AccountLoginUpdated { login } = events.recv().await.unwrap() {
                        if matches(&login) {
                            return login;
                        }
                    }
                }
            })
            .await
            .expect("the login sent the expected update")
        }

        let (state, dir) = app_state("antigravity-login-timeout");
        let agent = AgentId::ANTIGRAVITY;
        let script = format!(
            r#"echo 'Select login method:'
               echo '1. Google OAuth'
               IFS= read -r choice
               test -z "$choice" || exit 1
               {TEXT_LINK}
               echo 'Paste the authorization code below:'
               IFS= read -r unused"#
        );
        let mut events = state.subscribe();
        AccountLogins::start_for_test(
            &state,
            Start {
                agent,
                account: None,
                config_dir: None,
                resolved_dir: None,
                browser_confirmation_started_at: Some(Instant::now()),
            },
            fake_agent(&dir, agent.descriptor().binary, &script),
            dir.join("run"),
        )
        .unwrap();

        let asking = update(&mut events, |login| login.question.is_some()).await;
        let question = asking.question.expect("the browser confirmation question");
        assert_eq!(question.id, "confirm_authorization_page_open");

        // Drive time only once the stand-in is waiting for input, with no further terminal output expected.
        if confirm_browser {
            runtime_advanced(PREPARATION_TIMEOUT / 2).await;
            state
                .account_logins
                .answer(&state, agent, None, &question.id, LoginAnswer::Yes)
                .unwrap();
            let asking = update(&mut events, |login| {
                login
                    .question
                    .as_ref()
                    .is_some_and(|question| question.id == CODE_QUESTION)
            })
            .await;
            assert_eq!(
                asking.question.unwrap().answer_kind,
                Some(LoginAnswerKind::SecretText)
            );

            let margin = PREPARATION_TIMEOUT / 4;
            runtime_advanced(AUTHORIZATION_TIMEOUT - margin).await;
            assert_eq!(state.account_logins.running().len(), 1);
            runtime_advanced(margin).await;
        } else {
            runtime_advanced(PREPARATION_TIMEOUT).await;
        }
        let ended = update(&mut events, |login| {
            !matches!(login.status, LoginStatus::Starting | LoginStatus::Waiting)
        })
        .await;
        assert_eq!(ended.status, LoginStatus::TimedOut);
        assert!(ended.question.is_none());
        assert!(state.account_logins.running().is_empty());
    }

    async fn sign_in_with_completion(
        browser_link: &str,
        completion: &str,
        browser_answer: Option<LoginAnswer>,
    ) {
        let (state, dir) = app_state("antigravity-login");
        let agent = AgentId::ANTIGRAVITY;
        let script = format!(
            r#"echo 'Select login method:'
               echo '1. Google OAuth'
               IFS= read -r choice
               test -z "$choice" || exit 1
               {browser_link}
               echo 'Paste the authorization code below:'
               IFS= read -r answer
               test "$answer" = "$(printf '\033[200~example-code\033[201~')" || exit 2
               {completion}
               IFS= read -r ignored"#,
        );
        let env = fake_agent(&dir, agent.descriptor().binary, &script);
        let mut events = state.subscribe();
        AccountLogins::start_for_test(
            &state,
            Start {
                agent,
                account: None,
                config_dir: None,
                resolved_dir: None,
                browser_confirmation_started_at: browser_answer.as_ref().map(|_| Instant::now()),
            },
            env,
            dir.join("run"),
        )
        .unwrap();

        tokio::time::timeout(PATIENCE, async {
            let mut browser_confirmed = browser_answer.is_none();
            loop {
                let Ok(Event::AccountLoginUpdated { login }) = events.recv().await else {
                    continue;
                };
                if let Some(question) = login.question {
                    assert_eq!(login.authorization_url.as_deref(), Some(AUTHORIZATION_URL));
                    assert_eq!(login.callback, None, "Google's code is pasted, not redirected");
                    assert!(login.opened_by_agent);
                    if question.id == "confirm_authorization_page_open" {
                        assert!(!browser_confirmed);
                        assert_eq!(question.answer_kind, None);
                        let answer = browser_answer.clone().expect("the client opted in");
                        browser_confirmed = answer == LoginAnswer::Yes;
                        state.account_logins.answer(&state, agent, None, &question.id, answer).unwrap();
                        continue;
                    }
                    assert!(browser_confirmed);
                    assert_eq!(question.id, CODE_QUESTION);
                    assert_eq!(question.answer_kind, Some(LoginAnswerKind::SecretText));
                    let request: Request = serde_json::from_str(
                        r#"{"type":"answer_account_login_question","agent":"antigravity","question":"google_authorization_code","answer":{"secret_text":"example-code"}}"#,
                    )
                    .unwrap();
                    let RequestBody::AnswerAccountLoginQuestion { answer, .. } = request.body else {
                        panic!("expected a login answer");
                    };
                    assert!(!format!("{answer:?}").contains("example-code"));
                    state.account_logins.answer(&state, agent, None, &question.id, answer).unwrap();
                } else if !matches!(login.status, LoginStatus::Starting | LoginStatus::Waiting) {
                    if browser_answer == Some(LoginAnswer::No) {
                        assert_eq!(login.status, LoginStatus::Failed);
                        assert!(
                            login.failure.expect("a login failure").message.contains("the authorization page could not be opened")
                        );
                    } else {
                        assert_eq!(login.status, LoginStatus::Succeeded);
                        assert!(!format!("{login:?}").contains("example-code"));
                    }
                    break;
                }
            }
        })
        .await
        .expect("the login ended");
    }
}
