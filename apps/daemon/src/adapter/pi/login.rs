//! Pi's account sign-ins, `pi auth login <provider>` for each hosted model provider that signs in
//! with an account (Pi 1.5.2). The CLI owns the entire authorization exchange and stores the
//! credential in the account's `auth.json` after the user authorizes it; it exits with status 0
//! once it has. Which provider to sign in to is asked of the user first ([`PROVIDER_QUESTION`]),
//! and the CLI is run on a private terminal ([`TerminalProcess`]) that way:
//!
//! - a device code (xAI, OpenAI Codex, GitHub Copilot, Kimi Code, Meta) is printed as `Open <page>
//!   and enter code: <code>` followed by `Waiting for authentication...`;
//! - a browser redirect (Anthropic, OpenAI, OpenRouter) is printed as `Open this URL to sign in:`
//!   and the page on the next line; the CLI listens on a local port for the redirect, which the
//!   page names (`redirect_uri`, or `callback_url` for OpenRouter) and the login gives as its
//!   callback, and also asks for the redirect URL or code to be pasted, which the dialog never
//!   offers: the redirect alone completes a login whose browser runs where the daemon does.
//!
//! GitHub Copilot first asks for a GitHub Enterprise domain, which is answered blank for
//! github.com. Anthropic's "copy code" sign-in, which has no redirect and needs the code pasted
//! back, is not offered.
//! See docs/agent-cli-reference.md, "Pi", "Sign-in".

use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use tokio::sync::Notify;

use crate::accounts::background_cli::{Line, TerminalProcess};
use crate::accounts::login::flows::{Flow, LoginFlow, Outcome, Progress};
use crate::platform::term::Size;
use crate::protocol::{LoginAnswer, LoginQuestion};
use crate::sign_in_callback::loopback_callback_in;

pub(super) struct PiLogin;

/// The id of the question which provider to sign in to, worded by the UI as
/// `provider.pi.loginQuestion.sign_in_provider`, with each route's id as an option.
const PROVIDER_QUESTION: &str = "sign_in_provider";

/// The phrase Pi's GitHub Copilot prompt is told by: `GitHub Enterprise URL/domain (blank for
/// github.com) (company.ghe.com): `, written without a line ending.
const ENTERPRISE_PROMPT: &str = "GitHub Enterprise URL/domain";

// A redirect URL is long, and has to stay on one row.
const LOGIN_SIZE: Size = Size {
    rows: 50,
    cols: 1024,
};

/// How a route's page and code are printed.
#[derive(Clone, Copy)]
enum Page {
    /// `Open <page> and enter code: <code>`.
    DeviceCode,
    /// The page, alone on a line after `Open this URL to sign in:`.
    Url,
}

/// One provider Pi signs an account in to.
struct Route {
    /// Pi's id of the provider, which `pi auth login` takes, and the question's option.
    id: &'static str,
    /// What follows `pi auth login <provider>`: `--no-browser` keeps Pi from opening the page
    /// itself (Octoboard opens it in the window), and for OpenAI Codex it also picks the device
    /// code over the browser redirect.
    flags: &'static [&'static str],
    page: Page,
    /// The hosts the page is on; a page anywhere else is not shown.
    hosts: &'static [&'static str],
    /// Pi opens the page itself, which `flags` without `--no-browser` leaves it to do.
    opened_by_agent: bool,
    /// For a route that ends in a redirect to the loopback port Pi listens on, the query parameter
    /// of the page that names that address (from Pi's source); `None` for a device-code route.
    callback_param: Option<&'static str>,
}

/// The routes, in the order they are offered.
// TODO(an account with each route's provider): that the exit status 0 after a page was shown is
// a completed sign-in, and that the credential reads back as signed in (also once Pi refreshes it),
// are from Pi's source only.
const ROUTES: &[Route] = &[
    Route {
        id: "anthropic",
        // Without `--no-browser` Pi takes the browser sign-in; with it, the copy-code one.
        flags: &[],
        page: Page::Url,
        hosts: &["claude.ai"],
        opened_by_agent: true,
        callback_param: Some("redirect_uri"),
    },
    Route {
        id: "openai-codex",
        flags: &["--no-browser"],
        page: Page::DeviceCode,
        hosts: &["auth.openai.com"],
        opened_by_agent: false,
        callback_param: None,
    },
    Route {
        id: "openai",
        flags: &["--no-browser"],
        page: Page::Url,
        hosts: &["auth.openai.com"],
        opened_by_agent: false,
        callback_param: Some("redirect_uri"),
    },
    Route {
        id: "github-copilot",
        flags: &["--no-browser"],
        page: Page::DeviceCode,
        hosts: &["github.com"],
        opened_by_agent: false,
        callback_param: None,
    },
    Route {
        id: "xai",
        flags: &["--no-browser"],
        page: Page::DeviceCode,
        hosts: &["accounts.x.ai"],
        opened_by_agent: false,
        callback_param: None,
    },
    Route {
        id: "kimi-coding",
        flags: &["--no-browser"],
        page: Page::DeviceCode,
        hosts: &["www.kimi.com"],
        opened_by_agent: false,
        callback_param: None,
    },
    Route {
        id: "meta",
        flags: &["--no-browser"],
        page: Page::DeviceCode,
        hosts: &["auth.meta.com"],
        opened_by_agent: false,
        callback_param: None,
    },
    Route {
        id: "openrouter",
        flags: &["--no-browser"],
        page: Page::Url,
        hosts: &["openrouter.ai"],
        opened_by_agent: false,
        callback_param: Some("callback_url"),
    },
];

impl LoginFlow for PiLogin {
    fn run<'a>(
        &'a self,
        flow: &'a Flow,
        progress: &'a Progress,
        cancel: &'a Notify,
    ) -> Pin<Box<dyn Future<Output = Outcome> + Send + 'a>> {
        Box::pin(sign_in(flow, progress, cancel))
    }

    /// The longest a route's own wait lasts: GitHub's device code (GitHub Copilot) lives 15
    /// minutes, so the daemon waits a little longer and the CLI's own expiry ends a login nobody
    /// completes. Every route gets it, as the wait is declared for the provider, not per route.
    fn timeout(&self) -> Option<Duration> {
        Some(DEVICE_CODE_LIFE + EXPIRY_MARGIN)
    }
}

/// How long a device code lasts at GitHub, the longest of Pi's routes (OpenCode's login records
/// the same for its Copilot route).
const DEVICE_CODE_LIFE: Duration = Duration::from_secs(15 * 60);

/// How much longer than the code's life the daemon waits.
const EXPIRY_MARGIN: Duration = Duration::from_secs(60);

async fn sign_in(flow: &Flow, progress: &Progress, cancel: &Notify) -> Outcome {
    let ids: Vec<&str> = ROUTES.iter().map(|route| route.id).collect();
    let question = LoginQuestion::choice(
        PROVIDER_QUESTION,
        "Choose the model provider to sign in to.",
        &ids,
    );
    let answer = tokio::select! {
        () = cancel.notified() => return Outcome::Cancelled,
        answer = progress.ask(question) => answer,
    };
    let Ok(LoginAnswer::Choice { choice }) = answer else {
        return flow.failed("the login question did not receive a choice");
    };
    let Some(route) = ROUTES.iter().find(|route| route.id == choice) else {
        return flow.failed("the chosen provider is not one Pi signs in to here");
    };
    let mut args = vec!["auth", "login", route.id];
    args.extend_from_slice(route.flags);
    let command = match flow.command(&args) {
        Ok(command) => command,
        Err(outcome) => return outcome,
    };
    let mut process = match TerminalProcess::spawn_sized(&command, flow.agent.label(), LOGIN_SIZE) {
        Ok(process) => process,
        Err(err) => return flow.failed(&format!("it could not be started: {err}")),
    };
    let mut heard = Heard::default();
    let mut answered_prompt = false;
    loop {
        tokio::select! {
            () = cancel.notified() => {
                process.stop().await;
                return Outcome::Cancelled;
            }
            Some(line) = process.lines.recv() => {
                if line.text.contains(ENTERPRISE_PROMPT) && !answered_prompt {
                    // Asked once: a terminal may hand the prompt over again. Blank is github.com.
                    answered_prompt = true;
                    if process.answer("").await.is_err() {
                        process.stop().await;
                        return flow.failed("the GitHub Enterprise prompt could not be answered");
                    }
                    heard.line(route, progress, line);
                    continue;
                }
                heard.line(route, progress, line);
            }
            success = process.child.exited() => {
                // What it printed last may still be on its way, and is read as the rest is.
                process.drain(|line| heard.line(route, progress, line)).await;
                return if success == Some(true) && heard.announced {
                    Outcome::Succeeded
                } else if success == Some(true) {
                    flow.not_confirmed()
                } else if heard.expired {
                    Outcome::TimedOut
                } else if heard.last.is_empty() {
                    flow.failed("Pi ended the sign-in")
                } else {
                    flow.failed(&heard.last)
                };
            }
        }
    }
}

/// What the CLI's lines have told so far.
#[derive(Default)]
struct Heard {
    announced: bool,
    expired: bool,
    /// The last line that says something.
    last: String,
}

impl Heard {
    /// Takes in one line: the page, and the code, that announce the sign-in to the user, whether
    /// the device code ran out, and what it said last.
    fn line(&mut self, route: &Route, progress: &Progress, line: Line) {
        if !self.announced {
            if let Some((page, code)) = page_and_code(route, &line.text) {
                let callback = route
                    .callback_param
                    .and_then(|param| loopback_callback_in(page, param));
                progress.waiting(
                    Some(page.to_owned()),
                    code.map(str::to_owned),
                    route.opened_by_agent,
                    callback,
                );
                self.announced = true;
            }
        }
        self.expired |= says_expired(&line.text);
        if let Some(words) = line.into_words() {
            self.last = words;
        }
    }
}

/// Whether Pi's line says the device code ran out: `xAI device code expired`, `Meta device
/// authorization expired. Please restart login.`, `Device flow timed out`.
fn says_expired(line: &str) -> bool {
    let line = line.to_ascii_lowercase();
    (line.contains("device") && line.contains("expired")) || line.contains("device flow timed out")
}

/// The page, and for a device-code route the code, that `line` of Pi's output gives for `route`.
fn page_and_code<'a>(route: &Route, line: &'a str) -> Option<(&'a str, Option<&'a str>)> {
    let line = line.trim();
    match route.page {
        Page::DeviceCode => {
            let (page, code) = line
                .strip_prefix("Open ")?
                .split_once(" and enter code: ")?;
            let well_formed = (4..=32).contains(&code.len())
                && code
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-');
            (well_formed && is_page_of(route, page)).then_some((page, Some(code)))
        }
        Page::Url => is_page_of(route, line).then_some((line, None)),
    }
}

/// Whether `page` is one https address, on one of the route's hosts, with nothing else in it.
fn is_page_of(route: &Route, page: &str) -> bool {
    let Some(rest) = page.strip_prefix("https://") else {
        return false;
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    route.hosts.contains(&host) && !page.chars().any(|c| c.is_whitespace() || c.is_control())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use crate::protocol::{LoginStatus, LoopbackCallback};

    fn route(id: &str) -> &'static Route {
        ROUTES.iter().find(|route| route.id == id).unwrap()
    }

    #[test]
    fn reads_the_xai_device_authorization_line() {
        assert_eq!(
            page_and_code(
                route("xai"),
                "Open https://accounts.x.ai/device and enter code: XXXX-XXXX"
            ),
            Some(("https://accounts.x.ai/device", Some("XXXX-XXXX")))
        );
    }

    /// The device-code lines as Pi 1.5.2 printed them for each route, probed up to the code.
    #[test]
    fn reads_each_device_code_routes_line() {
        for (id, line, page, code) in [
            (
                "openai-codex",
                "Open https://auth.openai.com/codex/device and enter code: B291-0NSCL",
                "https://auth.openai.com/codex/device",
                "B291-0NSCL",
            ),
            (
                "github-copilot",
                "Open https://github.com/login/device and enter code: F46F-E2AD",
                "https://github.com/login/device",
                "F46F-E2AD",
            ),
            (
                "kimi-coding",
                "Open https://www.kimi.com/code/authorize_device?user_code=B1SO-YP8V and enter code: B1SO-YP8V",
                "https://www.kimi.com/code/authorize_device?user_code=B1SO-YP8V",
                "B1SO-YP8V",
            ),
            (
                "meta",
                "Open https://auth.meta.com/oauth/device/?code=DTBS-GNFJ and enter code: DTBS-GNFJ",
                "https://auth.meta.com/oauth/device/?code=DTBS-GNFJ",
                "DTBS-GNFJ",
            ),
        ] {
            assert_eq!(page_and_code(route(id), line), Some((page, Some(code))), "{id}");
        }
    }

    #[test]
    fn reads_the_page_a_redirect_route_prints_alone() {
        let page = "https://claude.ai/oauth/authorize?code=true&client_id=x&redirect_uri=http%3A%2F%2Flocalhost%3A53692%2Fcallback";
        assert_eq!(
            page_and_code(route("anthropic"), &format!("  {page}")),
            Some((page, None))
        );
        assert_eq!(
            page_and_code(route("anthropic"), "Open this URL to sign in:"),
            None
        );
        // The prompt for the pasted redirect is no page, and neither is a listener's address.
        assert_eq!(
            page_and_code(
                route("openrouter"),
                "Listening for OpenRouter OAuth callback on http://127.0.0.1:49818/oauth/callback/x"
            ),
            None
        );
    }

    #[test]
    fn a_page_off_the_routes_hosts_or_a_malformed_line_is_not_shown() {
        for line in [
            "Open https://accounts.x.ai.evil.example/device and enter code: XXXX-XXXX",
            "Open http://accounts.x.ai/device and enter code: XXXX-XXXX",
            "Open https://accounts.x.ai/device and enter code: XX",
            "Open https://accounts.x.ai/device and enter code: XXXX XXXX",
            "Open https://accounts.x.ai/dev ice and enter code: XXXX-XXXX",
        ] {
            assert_eq!(page_and_code(route("xai"), line), None, "{line}");
        }
        assert_eq!(
            page_and_code(route("openai"), "https://claude.ai/oauth/authorize"),
            None
        );
    }

    #[test]
    fn every_route_names_a_distinct_provider_and_a_host() {
        let mut ids: Vec<&str> = ROUTES.iter().map(|route| route.id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), ROUTES.len());
        assert!(ROUTES.iter().all(|route| !route.hosts.is_empty()));
    }

    #[test]
    fn tells_an_expired_device_code_from_other_failures() {
        for line in [
            "Failed to log in to xAI: xAI device code expired",
            "Failed to log in to Meta: Meta device authorization expired. Please restart login.",
            "Failed to log in to GitHub Copilot: Device flow timed out",
            "Failed to log in to Kimi For Coding: Kimi Code device authorization expired. Please restart login.",
        ] {
            assert!(says_expired(line), "{line}");
        }
        for line in [
            "Failed to log in to Meta: Meta login was denied.",
            "Login cancelled.",
            "Meta session expired (status 401).",
        ] {
            assert!(!says_expired(line), "{line}");
        }
    }

    /// A CLI that prints its page and code and exits at once is read as one that signed in: what
    /// it printed last is taken in after its exit, as before it.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_cli_that_prints_its_page_and_exits_at_once_signs_in() {
        for (choice, output) in [
            (
                "openai-codex",
                "echo 'Open https://auth.openai.com/codex/device and enter code: B291-0NSCL'",
            ),
            (
                "anthropic",
                "echo 'Open this URL to sign in:'\necho '  https://claude.ai/oauth/authorize?code=true'",
            ),
        ] {
            let run = run_login(choice, output, Some(0), AtPage::Nothing).await;
            assert_eq!(
                run.updates.last().unwrap().status,
                LoginStatus::Succeeded,
                "{choice}"
            );
        }
    }

    /// A CLI that waits for the user to authorize, and ends once the page has been shown, signs in.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_cli_that_ends_after_its_page_was_shown_signs_in() {
        let run = run_login(
            "openai-codex",
            "echo 'Open https://auth.openai.com/codex/device and enter code: B291-0NSCL'\n\
             echo 'Waiting for authentication...'",
            Some(0),
            AtPage::Release,
        )
        .await;
        assert_eq!(run.updates.last().unwrap().status, LoginStatus::Succeeded);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn github_copilots_enterprise_prompt_is_answered_blank() {
        let run = run_login(
            "github-copilot",
            "printf 'GitHub Enterprise URL/domain (blank for github.com) (company.ghe.com): '\n\
             IFS= read -r domain\n\
             test -z \"$domain\" || exit 3\n\
             echo 'Open https://github.com/login/device and enter code: F46F-E2AD'",
            Some(0),
            AtPage::Release,
        )
        .await;
        assert_eq!(run.updates.last().unwrap().status, LoginStatus::Succeeded);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_expired_device_code_times_the_login_out() {
        let run = run_login(
            "kimi-coding",
            "echo 'Open https://www.kimi.com/code/authorize_device?user_code=B1SO-YP8V and enter code: B1SO-YP8V'\n\
             echo 'Failed to log in to Kimi For Coding: Kimi Code device authorization expired. Please restart login.' >&2",
            Some(1),
            AtPage::Nothing,
        )
        .await;
        assert_eq!(run.updates.last().unwrap().status, LoginStatus::TimedOut);
    }

    /// The declared wait outlasts GitHub's 15-minute device code, so the CLI's own expiry ends a
    /// login nobody completes, and no longer than that is needed.
    #[test]
    fn the_declared_wait_outlasts_the_device_code() {
        let wait = PiLogin.timeout().expect("a declared wait");
        assert!(wait > DEVICE_CODE_LIFE && wait <= Duration::from_secs(20 * 60));
    }

    /// What one run of a stand-in `pi` login came to.
    #[cfg(unix)]
    struct Run {
        /// The options of the provider question.
        options: Vec<String>,
        /// The login's updates after it was answered, in order, the last the end of the login.
        updates: Vec<crate::protocol::AccountLogin>,
        /// The arguments the stand-in was run with.
        arguments: String,
    }

    /// What a run of the stand-in does once the page is shown to the user.
    #[cfg(unix)]
    #[derive(Clone, Copy, PartialEq)]
    enum AtPage {
        Nothing,
        /// Cancels the login.
        Cancel,
        /// Lets the stand-in end, which waited for it, as the CLI waits for the user to authorize.
        Release,
    }

    /// Runs a stand-in `pi` that prints `output` and then ends with `status` (`None`: it keeps
    /// waiting on its input), answers the provider question with `choice`, and does `at_page`
    /// once the page is shown.
    #[cfg(unix)]
    async fn run_login(choice: &str, output: &str, status: Option<u8>, at_page: AtPage) -> Run {
        use crate::accounts::login::{AccountLogins, Start};
        use crate::protocol::{AgentId, Event};
        use crate::test_support::{app_state, fake_agent, PATIENCE};

        let (state, dir) = app_state("pi-login-run");
        let agent = AgentId::PI;
        let arguments = dir.join("arguments");
        let release = dir.join("release");
        let wait = if at_page == AtPage::Release {
            assert!(std::process::Command::new("mkfifo")
                .arg(&release)
                .status()
                .unwrap()
                .success());
            format!("IFS= read -r released < '{}'\n", release.display())
        } else {
            String::new()
        };
        let end = match status {
            Some(status) => format!("{wait}exit {status}"),
            None => "IFS= read -r never".to_owned(),
        };
        let script = format!(
            "printf '%s' \"$*\" > '{}'\n{output}\n{end}",
            arguments.display()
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
                browser_confirmation_started_at: None,
            },
            env,
            dir.join("run"),
        )
        .unwrap();
        let mut options = Vec::new();
        let mut updates = Vec::new();
        let mut released = false;
        tokio::time::timeout(PATIENCE, async {
            loop {
                let Ok(Event::AccountLoginUpdated { login }) = events.recv().await else {
                    continue;
                };
                if let Some(question) = &login.question {
                    options = question.options.clone();
                    let answer = LoginAnswer::Choice {
                        choice: choice.to_owned(),
                    };
                    state
                        .account_logins
                        .answer(&state, agent, None, &question.id, answer)
                        .unwrap();
                    continue;
                }
                let shown = login.authorization_url.is_some();
                let ended = !matches!(login.status, LoginStatus::Starting | LoginStatus::Waiting);
                updates.push(login);
                if ended {
                    break;
                }
                if shown && at_page == AtPage::Cancel {
                    state.account_logins.cancel(agent, None).unwrap();
                } else if shown && at_page == AtPage::Release && !released {
                    // Once: a second write would wait for a reader the stand-in no longer is.
                    released = true;
                    let release = release.clone();
                    tokio::task::spawn_blocking(move || std::fs::write(release, "go\n"))
                        .await
                        .unwrap()
                        .unwrap();
                }
            }
        })
        .await
        .expect("the login ended");
        Run {
            options,
            updates,
            arguments: std::fs::read_to_string(arguments).unwrap_or_default(),
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn offers_the_eight_providers_in_order() {
        let run = run_login("xai", "exit 1", Some(1), AtPage::Nothing).await;
        assert_eq!(
            run.options,
            [
                "anthropic",
                "openai-codex",
                "openai",
                "github-copilot",
                "xai",
                "kimi-coding",
                "meta",
                "openrouter",
            ]
        );
    }

    /// Each provider is signed in to by its own id, and only Anthropic's runs with Pi opening the
    /// page itself, the rest keeping it from opening a browser.
    #[cfg(unix)]
    #[tokio::test]
    async fn each_provider_is_run_with_its_own_arguments() {
        for (id, arguments) in [
            ("anthropic", "auth login anthropic"),
            ("openai-codex", "auth login openai-codex --no-browser"),
            ("openai", "auth login openai --no-browser"),
            ("github-copilot", "auth login github-copilot --no-browser"),
            ("xai", "auth login xai --no-browser"),
            ("kimi-coding", "auth login kimi-coding --no-browser"),
            ("meta", "auth login meta --no-browser"),
            ("openrouter", "auth login openrouter --no-browser"),
        ] {
            let run = run_login(id, "exit 1", Some(1), AtPage::Nothing).await;
            assert_eq!(run.arguments, arguments, "{id}");
        }
    }

    /// A device-code route shows the page with the code and no callback, a redirect route the page
    /// alone with the loopback callback the page names; only Anthropic's page is one Pi opens
    /// itself.
    #[cfg(unix)]
    #[tokio::test]
    async fn the_page_is_shown_with_the_code_where_the_route_has_one() {
        let run = run_login(
            "xai",
            "echo 'Open https://accounts.x.ai/device and enter code: XXXX-XXXX'\n\
             echo 'Waiting for authentication...'",
            None,
            AtPage::Cancel,
        )
        .await;
        let shown = run
            .updates
            .iter()
            .find(|login| login.authorization_url.is_some())
            .expect("the page was shown");
        assert_eq!(
            shown.authorization_url.as_deref(),
            Some("https://accounts.x.ai/device")
        );
        assert_eq!(shown.device_code.as_deref(), Some("XXXX-XXXX"));
        assert!(!shown.opened_by_agent);
        assert_eq!(shown.callback, None);
        assert_eq!(run.updates.last().unwrap().status, LoginStatus::Cancelled);

        // No other device-code route ends in a redirect either, even where its page names an
        // address in its query.
        for (id, line) in [
            (
                "openai-codex",
                "Open https://auth.openai.com/codex/device?redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback and enter code: B291-0NSCL",
            ),
            (
                "github-copilot",
                "Open https://github.com/login/device and enter code: F46F-E2AD",
            ),
            (
                "kimi-coding",
                "Open https://www.kimi.com/code/authorize_device?user_code=B1SO-YP8V and enter code: B1SO-YP8V",
            ),
            (
                "meta",
                "Open https://auth.meta.com/oauth/device/?code=DTBS-GNFJ and enter code: DTBS-GNFJ",
            ),
        ] {
            let run = run_login(
                id,
                &format!("echo '{line}'\necho 'Waiting for authentication...'"),
                None,
                AtPage::Cancel,
            )
            .await;
            let shown = run
                .updates
                .iter()
                .find(|login| login.authorization_url.is_some())
                .expect("the page was shown");
            assert!(shown.device_code.is_some(), "{id}");
            assert_eq!(shown.callback, None, "{id}");
        }

        // The pages as Pi 1.5.2's source writes them, trimmed of the parameters that do not matter.
        for (id, page, opened, callback) in [
            (
                "openrouter",
                "https://openrouter.ai/auth?callback_url=http%3A%2F%2F127.0.0.1%3A49818%2Foauth%2Fcallback&code_challenge=c",
                false,
                Some(LoopbackCallback::http("127.0.0.1", 49818, "/oauth/callback")),
            ),
            (
                "anthropic",
                "https://claude.ai/oauth/authorize?code=true&redirect_uri=http%3A%2F%2Flocalhost%3A53692%2Fcallback",
                true,
                Some(LoopbackCallback::http("localhost", 53692, "/callback")),
            ),
            (
                "openai",
                "https://auth.openai.com/api/accounts/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback",
                false,
                Some(LoopbackCallback::http("127.0.0.1", 1455, "/auth/callback")),
            ),
            // A page that names no loopback address gives no callback.
            (
                "anthropic",
                "https://claude.ai/oauth/authorize?code=true",
                true,
                None,
            ),
        ] {
            let run = run_login(
                id,
                &format!("echo 'Open this URL to sign in:'\necho '  {page}'"),
                None,
                AtPage::Cancel,
            )
            .await;
            let shown = run
                .updates
                .iter()
                .find(|login| login.authorization_url.is_some())
                .expect("the page was shown");
            assert_eq!(shown.authorization_url.as_deref(), Some(page), "{id}");
            assert_eq!(shown.device_code, None, "{id}");
            assert_eq!(shown.opened_by_agent, opened, "{id}");
            assert_eq!(shown.callback, callback, "{id}");
        }
    }

    /// A page off the route's own hosts is not shown, and a sign-in that ends with status 0 with
    /// no page ever shown is not confirmed.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_page_off_the_routes_host_is_not_shown_and_a_clean_end_is_not_confirmed() {
        let run = run_login(
            "xai",
            "echo 'Open https://evil.example/device and enter code: XXXX-XXXX'",
            Some(0),
            AtPage::Nothing,
        )
        .await;
        assert!(run
            .updates
            .iter()
            .all(|login| login.authorization_url.is_none() && login.device_code.is_none()));
        let last = run.updates.last().unwrap();
        assert_eq!(last.status, LoginStatus::Failed);
        assert_eq!(
            last.failure.as_ref().unwrap().code,
            crate::protocol::login_failure_code::NOT_CONFIRMED
        );

        let run = run_login("meta", "exit 0", Some(0), AtPage::Nothing).await;
        assert_eq!(
            run.updates.last().unwrap().failure.as_ref().unwrap().code,
            crate::protocol::login_failure_code::NOT_CONFIRMED
        );
    }

    /// A route does not take another route's host: Anthropic shows nothing for a GitHub page.
    #[cfg(unix)]
    #[tokio::test]
    async fn another_providers_host_is_not_shown() {
        let run = run_login(
            "anthropic",
            "echo 'Open this URL to sign in:'\necho '  https://github.com/login/device'",
            Some(1),
            AtPage::Nothing,
        )
        .await;
        assert!(run
            .updates
            .iter()
            .all(|login| login.authorization_url.is_none()));
    }

    /// A failure that is no expired code shows Pi's last line of output.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_failure_shows_the_last_line_pi_printed() {
        let run = run_login(
            "meta",
            "echo 'Open https://auth.meta.com/oauth/device/?code=DTBS-GNFJ and enter code: DTBS-GNFJ'\n\
             echo 'Failed to log in to Meta: Meta login was denied.' >&2",
            Some(1),
            AtPage::Nothing,
        )
        .await;
        let failure = run.updates.last().unwrap().failure.as_ref().unwrap();
        assert_eq!(failure.code, crate::protocol::login_failure_code::FAILED);
        assert!(
            failure.message.contains("Meta login was denied."),
            "{}",
            failure.message
        );
    }
}
