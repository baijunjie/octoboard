//! A Qwen Code sign-in through its own Web Shell server. The user first chooses the route. A
//! provider key is given directly to Qwen Code in its Web Shell, and Octoboard only starts the
//! loopback listener and reads the resulting sign-in state. A subscription is driven through the
//! server's subscription routes (`super::subscription`).

use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::time::{Duration, SystemTime};

use tokio::sync::Notify;
use uuid::Uuid;

use super::accounts::QwenAccounts;
use crate::accounts::background_cli::Process;
use crate::accounts::login::flows::{Flow, LoginFlow, Outcome, Progress};
use crate::accounts::quotas::sign_in::SignInReading;
use crate::accounts::AccountOps;
use crate::adapter::account_dir;
use crate::protocol::{LoginAnswer, LoginQuestion};
use crate::providers::qwen::QWEN_SETTINGS_FILE;

const SETTINGS_POLL: Duration = Duration::from_millis(500);
/// Which of the two sign-in routes the user wants, worded by the UI as
/// `provider.qwen.loginQuestion.sign_in_route`, with each route's id as an option.
const ROUTE_QUESTION: &str = "sign_in_route";
const SUBSCRIPTION: &str = "subscription";
const PROVIDER_KEY: &str = "provider-key";

pub(super) struct QwenLogin;

impl LoginFlow for QwenLogin {
    fn run<'a>(
        &'a self,
        flow: &'a Flow,
        progress: &'a Progress,
        cancel: &'a Notify,
    ) -> Pin<Box<dyn Future<Output = Outcome> + Send + 'a>> {
        Box::pin(sign_in(flow, progress, cancel))
    }
}

/// The question the login puts first: which route to sign in by.
fn route_question() -> LoginQuestion {
    LoginQuestion::choice(
        ROUTE_QUESTION,
        "Choose how to sign in: a Qwen Plus or Pro subscription, or a model provider key.",
        &[SUBSCRIPTION, PROVIDER_KEY],
    )
}

async fn sign_in(flow: &Flow, progress: &Progress, cancel: &Notify) -> Outcome {
    let subscription = tokio::select! {
        () = cancel.notified() => return Outcome::Cancelled,
        answer = progress.ask(route_question()) => match answer {
            Ok(LoginAnswer::Choice { choice }) => match choice.as_str() {
                SUBSCRIPTION => true,
                PROVIDER_KEY => false,
                _ => return flow.failed("the chosen sign-in route is not one Qwen Code offers here"),
            },
            _ => return flow.failed("the sign-in route question did not receive a choice"),
        },
    };
    let mut command = match flow.command(&[
        "serve",
        "--hostname",
        "127.0.0.1",
        "--port",
        "0",
        "--web",
        "--require-auth",
        "--no-open",
        "--no-open-with-auth",
        "--no-token-qr",
    ]) {
        Ok(command) => command,
        Err(outcome) => return outcome,
    };
    let Ok(workspace) = super::settings::login_workspace(flow.scratch_dir()) else {
        return flow.failed("the login workspace could not be created");
    };
    // The secret is passed to the CLI in its environment and to the Web Shell in its URL
    // fragment. Qwen Code leaves it off its startup output when it doesn't open the browser.
    let access = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    command
        .current_dir(workspace.path())
        .env("QWEN_SERVER_TOKEN", &access);
    let account = account_dir(flow.agent, flow.config_dir.as_deref(), &flow.shell_env);
    let settings = account.join(QWEN_SETTINGS_FILE);
    let mut process = match Process::spawn(command, flow.agent.label(), false) {
        Ok(process) => process,
        Err(_) => return flow.failed("the Qwen Code Web Shell could not be started"),
    };

    let port = loop {
        tokio::select! {
            Some(line) = process.lines.recv() => {
                if let Some(port) = listening_port(&line.text) {
                    break port;
                }
            }
            _ = process.child.wait() => return flow.failed("the Qwen Code Web Shell exited before listening"),
            () = cancel.notified() => {
                process.stop().await;
                return Outcome::Cancelled;
            }
        }
    };
    if subscription {
        let server = super::subscription::Server::new(port, &access);
        let outcome =
            super::subscription::sign_in(flow, progress, cancel, &mut process, &server).await;
        process.stop().await;
        return outcome;
    }
    // Startup can migrate old settings. Only a change after the listener came up can indicate
    // the user's browser action.
    let mut last_stamp = stamp(&settings);
    progress.waiting(
        Some(format!("http://127.0.0.1:{port}/#token={access}")),
        None,
        false,
        // The page itself is on the loopback address, not a redirect back to one.
        None,
    );

    let mut polls = tokio::time::interval(SETTINGS_POLL);
    loop {
        tokio::select! {
            _ = polls.tick() => {
                let now = stamp(&settings);
                if now == last_stamp {
                    continue;
                }
                last_stamp = now;
                if matches!(
                    QwenAccounts.sign_in_state(flow.config_dir.as_deref(), &flow.shell_env),
                    SignInReading::SignedIn { .. }
                ) {
                    process.stop().await;
                    return Outcome::Succeeded;
                }
            }
            _ = process.child.wait() => return flow.not_confirmed(),
            () = cancel.notified() => {
                process.stop().await;
                return Outcome::Cancelled;
            }
        }
    }
}

fn stamp(path: &Path) -> Option<(SystemTime, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

fn listening_port(line: &str) -> Option<u16> {
    let address = line.strip_prefix("qwen serve listening on http://127.0.0.1:")?;
    address
        .split_whitespace()
        .next()?
        .parse()
        .ok()
        .filter(|port| *port > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_route_question_offers_the_subscription_and_the_provider_key() {
        let question = route_question();
        assert_eq!(question.id, ROUTE_QUESTION);
        assert!(question.accepts(&LoginAnswer::Choice {
            choice: SUBSCRIPTION.into()
        }));
        assert!(question.accepts(&LoginAnswer::Choice {
            choice: PROVIDER_KEY.into()
        }));
        assert!(!question.accepts(&LoginAnswer::Yes));
        assert!(!question.accepts(&LoginAnswer::Choice {
            choice: "api".into()
        }));
    }

    #[test]
    fn the_web_shell_reports_the_loopback_port_it_was_given() {
        let line =
            "qwen serve listening on http://127.0.0.1:50245 (mode=http-bridge, workspace=/scratch)";
        assert_eq!(listening_port(line), Some(50245));
    }
}
