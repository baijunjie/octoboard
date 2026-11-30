//! The OpenCode Go plan's usage limits. OpenCode's CLI has no usage command, so this reading does
//! not ask the CLI: it is the one reading that contacts a service itself, by the vendor's own
//! documented request (https://opencode.ai/docs/go, "Usage"):
//! `GET https://opencode.ai/inference/go/v1/usage` with the Go key as a bearer token. The key is
//! the one OpenCode keeps for its `opencode-go` provider in `auth.json` under its data directory
//! (a plain API key, nothing to refresh). It is sent to that address alone over HTTPS, with no
//! redirect followed, and is never stored, logged, put in an error or served to a client.
//!
//! An account with no Go key behind it has no plan quota to report: it reads as
//! [`ReplyProblem::NoWindows`] where its sign-in says it holds some other credential, and as
//! nothing known (an empty reading that says nothing of the sign-in,
//! [`ReplyProblem::NothingKnown`]) where the sign-in cannot tell, as before this reading existed.
//! The vendor's refusal of a key for want of a Go subscription reads the same way. A refused key
//! is a failed reading, never a signed-out account: OpenCode works with no credential at all, so
//! its account is never read as signed out (`accounts.rs`).
//!
//! Measured with a real Go account on 2026-11-30 (OpenCode 1.19.0): the key is the `opencode-go`
//! entry of `auth.json`, of type `api`; the endpoint answers 200 with the documented meters
//! (`testdata/opencode_go_usage_1.19.0.json`) and a made-up key gets a 401. A reply of another
//! shape is an unreadable reading.
//!
//! TODO(docs/plans/20261130-real-account-verification/01-opencode-go-quota.md): the 403
//! `EntitlementError` for a key Go does not cover, the shape of a `rate-limited` meter and the real
//! length of the monthly period are still from the documentation alone.

use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

use serde_json::Value;

use crate::accounts::quotas::email::read_json;
use crate::accounts::quotas::probe::{
    DirectQuota, DirectRead, Reading, ReplyProblem, SESSION_MINUTES, WEEK_MINUTES,
};
use crate::accounts::quotas::sign_in::SignInReading;
use crate::accounts::AccountOps;
use crate::adapter::account_dir;
use crate::protocol::{AgentId, QuotaWindow, QuotaWindowKind};

/// The credential record's entry for OpenCode Go (a `provider/model` id of it starts with
/// `opencode-go/`).
const GO_PROVIDER: &str = "opencode-go";
/// What the windows are named after: they are the Go plan's own, not the account's. OpenCode works
/// on other keys and on free models whatever the plan has left, so a used-up Go meter never makes
/// the account unusable, which is what a model's own window (`QuotaWindowKind::is_model_own`) is.
const GO_LABEL: &str = "OpenCode Go";
const USAGE_URL: &str = "https://opencode.ai/inference/go/v1/usage";
/// The most one request may take, and the most of the answer that is read; the answer is a few
/// hundred bytes.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const ANSWER_LIMIT: u64 = 64 * 1024;
/// The length of the monthly window as the window shows it: the allowance resets at the new paid
/// period, whose length the answer does not give.
const MONTH_MINUTES: u32 = 30 * 24 * 60;

pub(super) static QUOTA: OpenCodeQuota = OpenCodeQuota {
    usage: &Network { https_only: true },
};

pub(super) struct OpenCodeQuota {
    usage: &'static dyn UsageSource,
}

/// What the usage endpoint answered, as far as this reading looks at it.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Answer {
    pub status: u16,
    pub body: String,
}

/// The one request this module makes. A seam so that a test sends no key anywhere.
pub(super) trait UsageSource: Sync {
    /// The endpoint's answer to `key`, asked as `shell_env` would reach the network and given at
    /// most `timeout`. `Err` says why there is none, in words that carry no key.
    fn usage(
        &self,
        key: &str,
        shell_env: &HashMap<String, String>,
        timeout: Duration,
    ) -> Result<Answer, String>;
}

struct Network {
    https_only: bool,
}

impl UsageSource for Network {
    fn usage(
        &self,
        key: &str,
        shell_env: &HashMap<String, String>,
        timeout: Duration,
    ) -> Result<Answer, String> {
        self.get(USAGE_URL, key, shell_env, timeout)
    }
}

impl Network {
    fn get(
        &self,
        url: &str,
        key: &str,
        shell_env: &HashMap<String, String>,
        timeout: Duration,
    ) -> Result<Answer, String> {
        let proxy = crate::env_shell::proxy_for_url(shell_env, url)?;
        let reply = crate::http_client::get_text(
            url,
            proxy,
            &crate::http_client::Get {
                timeout,
                body_limit: ANSWER_LIMIT,
                https_only: self.https_only,
                // The key goes to this address and nowhere a redirect would send it.
                follow_redirects: false,
                // A 401 and a 403 are answers to read, not errors.
                status_is_error: false,
                headers: &[
                    ("Accept", "application/json"),
                    ("Authorization", &format!("Bearer {key}")),
                ],
            },
        )?;
        Ok(Answer {
            status: reply.status,
            body: reply.body,
        })
    }
}

impl DirectQuota for OpenCodeQuota {
    fn read(&self, read: &DirectRead<'_>) -> Result<Reading, ReplyProblem> {
        read_with(self.usage, read)
    }
}

fn read_with(source: &dyn UsageSource, read: &DirectRead<'_>) -> Result<Reading, ReplyProblem> {
    if read.cancel.load(std::sync::atomic::Ordering::Relaxed) {
        return Err(ReplyProblem::Error(
            "was cancelled before it started".to_owned(),
        ));
    }
    let dir = account_dir(AgentId::OPENCODE, read.account_dir, read.shell_env);
    let Some(key) = go_key(&dir) else {
        return no_plan_behind_credentials(read);
    };
    let answer = source
        .usage(&key, read.shell_env, read.timeout.min(REQUEST_TIMEOUT))
        .map_err(|why| ReplyProblem::Error(format!("the usage request failed: {why}")))?;
    match answer.status {
        200 => windows_of(&answer.body),
        401 => Err(ReplyProblem::Error(
            "OpenCode Go refused the stored key".to_owned(),
        )),
        403 if is_entitlement_error(&answer.body) => Err(ReplyProblem::NoWindows),
        status => Err(ReplyProblem::Error(format!(
            "the usage request was answered with status {status}"
        ))),
    }
}

/// The reading of an account whose credentials hold no Go key: no plan quota behind them where
/// they hold another credential, and [`ReplyProblem::NothingKnown`] where the sign-in cannot tell.
fn no_plan_behind_credentials(read: &DirectRead<'_>) -> Result<Reading, ReplyProblem> {
    match super::accounts::OpenCodeAccounts.sign_in_state(read.account_dir, read.shell_env) {
        SignInReading::SignedIn { .. } => Err(ReplyProblem::NoWindows),
        SignInReading::SignedOut | SignInReading::CannotTell => Err(ReplyProblem::NothingKnown),
    }
}

/// The Go key in the credential record under `dir`: the `opencode-go` entry, when it is an API
/// key. Held only for the request.
fn go_key(dir: &Path) -> Option<String> {
    let record = read_json(&dir.join(super::accounts::SIGN_IN_FILE))?;
    let entry = record.get(GO_PROVIDER)?;
    if entry["type"] != "api" {
        return None;
    }
    let key = entry["key"].as_str()?.trim();
    (!key.is_empty() && !key.chars().any(char::is_control)).then(|| key.to_owned())
}

/// Whether a 403's body is the vendor's refusal of a key for want of a Go subscription.
fn is_entitlement_error(body: &str) -> bool {
    serde_json::from_str::<Value>(body).is_ok_and(|value| value["type"] == "EntitlementError")
}

/// The windows of the endpoint's answer: each meter present is one, and none present, an unknown
/// status or a percent outside 0 to 100 is an unreadable reading.
fn windows_of(body: &str) -> Result<Reading, ReplyProblem> {
    let value: Value = serde_json::from_str(body).map_err(|_| ReplyProblem::Unreadable)?;
    let usage = value["usage"].as_object().ok_or(ReplyProblem::Unreadable)?;
    let mut windows = Vec::new();
    for (meter, kind, minutes) in [
        ("rolling", QuotaWindowKind::SessionModel, SESSION_MINUTES),
        ("weekly", QuotaWindowKind::WeeklyModel, WEEK_MINUTES),
        ("monthly", QuotaWindowKind::MonthlyModel, MONTH_MINUTES),
    ] {
        let Some(meter) = usage.get(meter) else {
            continue;
        };
        let percent = meter["percent"]
            .as_f64()
            .filter(|percent| (0.0..=100.0).contains(percent))
            .ok_or(ReplyProblem::Unreadable)?;
        let used_percent = match meter["status"].as_str() {
            Some("ok") => percent,
            // A meter that is rate limited is used up, whatever percent it carries.
            Some("rate-limited") => 100.0,
            _ => return Err(ReplyProblem::Unreadable),
        };
        let resets_at = match meter.get("resetsAt") {
            None | Some(Value::Null) => None,
            Some(text) => Some(
                text.as_str()
                    .and_then(crate::time::parse_rfc3339_millis)
                    .ok_or(ReplyProblem::Unreadable)?,
            ),
        };
        windows.push(QuotaWindow {
            kind,
            label: Some(GO_LABEL.to_owned()),
            used_percent,
            resets_at,
            window_minutes: Some(minutes),
        });
    }
    if windows.is_empty() {
        return Err(ReplyProblem::Unreadable);
    }
    Ok(Reading {
        plan: None,
        windows,
        reset_credits: None,
    })
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicBool;
    use std::sync::Mutex;

    use super::*;
    use crate::test_support::ScratchDir;

    const DOCS_ANSWER: &str = include_str!("../../../testdata/opencode_go_usage_docs.json");
    const KEY: &str = "go-key-for-tests";

    /// Answers every request with `answer`, remembering the keys it was asked with.
    struct Stand {
        answer: Result<Answer, String>,
        asked: Mutex<Vec<String>>,
        timeouts: Mutex<Vec<Duration>>,
    }

    impl Stand {
        fn answering(status: u16, body: &str) -> Self {
            Self {
                answer: Ok(Answer {
                    status,
                    body: body.to_owned(),
                }),
                asked: Mutex::new(Vec::new()),
                timeouts: Mutex::new(Vec::new()),
            }
        }
    }

    impl UsageSource for Stand {
        fn usage(
            &self,
            key: &str,
            _: &HashMap<String, String>,
            timeout: Duration,
        ) -> Result<Answer, String> {
            self.asked.lock().unwrap().push(key.to_owned());
            self.timeouts.lock().unwrap().push(timeout);
            match &self.answer {
                Ok(answer) => Ok(Answer {
                    status: answer.status,
                    body: answer.body.clone(),
                }),
                Err(why) => Err(why.clone()),
            }
        }
    }

    /// A shell environment whose data directory holds `auth.json` with `record` (none: no file),
    /// and which has no `opencode` on its `PATH`.
    fn read_with_record(source: &Stand, record: Option<&str>) -> Result<Reading, ReplyProblem> {
        read_with_record_and_budget(source, record, Duration::from_secs(5))
    }

    fn read_with_budget(source: &Stand, budget: Duration) -> Result<Reading, ReplyProblem> {
        read_with_record_and_budget(source, Some(&go_record()), budget)
    }

    fn read_with_record_and_budget(
        source: &Stand,
        record: Option<&str>,
        budget: Duration,
    ) -> Result<Reading, ReplyProblem> {
        let root = ScratchDir::new("opencode-go-quota");
        if let Some(record) = record {
            let dir = root.join("data").join("opencode");
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("auth.json"), record).unwrap();
        }
        let env = HashMap::from([
            ("HOME".to_owned(), root.to_string_lossy().into_owned()),
            (
                "XDG_DATA_HOME".to_owned(),
                root.join("data").to_string_lossy().into_owned(),
            ),
            ("PATH".to_owned(), "/usr/bin:/bin".to_owned()),
        ]);
        let cancel = AtomicBool::new(false);
        read_with(
            source,
            &DirectRead {
                account_dir: None,
                shell_env: &env,
                timeout: budget,
                cancel: &cancel,
            },
        )
    }

    fn go_record() -> String {
        format!(r#"{{"opencode-go":{{"type":"api","key":"{KEY}"}}}}"#)
    }

    #[test]
    fn the_documented_answer_reads_as_three_windows() {
        let stand = Stand::answering(200, DOCS_ANSWER);
        let reading = read_with_record(&stand, Some(&go_record())).unwrap();
        let [session, weekly, monthly] = reading.windows.as_slice() else {
            panic!("expected three windows");
        };
        assert_eq!(session.kind, QuotaWindowKind::SessionModel);
        assert_eq!(session.label.as_deref(), Some("OpenCode Go"));
        assert!(session.kind.is_model_own() && monthly.kind.is_model_own());
        assert_eq!(session.used_percent, 12.0);
        assert_eq!(session.window_minutes, Some(SESSION_MINUTES));
        assert_eq!(
            session.resets_at,
            crate::time::parse_rfc3339_millis("2026-11-30T15:00:00Z")
        );
        assert_eq!(weekly.kind, QuotaWindowKind::WeeklyModel);
        assert_eq!(weekly.used_percent, 40.0);
        assert_eq!(monthly.kind, QuotaWindowKind::MonthlyModel);
        assert_eq!(monthly.window_minutes, Some(MONTH_MINUTES));
        assert_eq!(monthly.used_percent, 100.0, "rate-limited is used up");
        assert_eq!(*stand.asked.lock().unwrap(), [KEY]);
    }

    /// The answer a real Go account got on 2026-11-30 (OpenCode 1.19.0), milliseconds in
    /// `resetsAt` and all.
    #[test]
    fn the_measured_answer_reads_as_three_windows() {
        let stand = Stand::answering(
            200,
            include_str!("../../../testdata/opencode_go_usage_1.19.0.json"),
        );
        let reading = read_with_record(&stand, Some(&go_record())).unwrap();
        let [session, weekly, monthly] = reading.windows.as_slice() else {
            panic!("expected three windows");
        };
        assert_eq!(
            (session.kind, session.used_percent),
            (QuotaWindowKind::SessionModel, 3.0)
        );
        assert_eq!(
            session.resets_at,
            crate::time::parse_rfc3339_millis("2026-11-30T10:41:16.000Z")
        );
        assert_eq!(
            (weekly.kind, weekly.used_percent),
            (QuotaWindowKind::WeeklyModel, 1.0)
        );
        assert_eq!(
            weekly.resets_at,
            crate::time::parse_rfc3339_millis("2026-12-07T00:00:00Z")
        );
        assert_eq!(
            (monthly.kind, monthly.used_percent),
            (QuotaWindowKind::MonthlyModel, 21.0)
        );
        assert!(session.resets_at.is_some() && monthly.resets_at.is_some());
    }

    /// A made-up key was refused with this body (measured); the status alone is what is read.
    #[test]
    fn a_made_up_key_s_measured_refusal_is_a_failed_reading() {
        let stand = Stand::answering(
            401,
            r#"{"type":"error","error":{"type":"AuthError","message":"Unauthorized"}}"#,
        );
        assert!(matches!(
            read_with_record(&stand, Some(&go_record())),
            Err(ReplyProblem::Error(_))
        ));
    }

    /// The request is given no more than the budget of the reading, nor more than its own bound.
    #[test]
    fn the_request_is_given_the_readings_budget_up_to_its_own_bound() {
        for (budget, expected) in [
            (Duration::from_secs(5), Duration::from_secs(5)),
            (Duration::from_secs(600), REQUEST_TIMEOUT),
        ] {
            let stand = Stand::answering(200, DOCS_ANSWER);
            read_with_budget(&stand, budget).unwrap();
            assert_eq!(*stand.timeouts.lock().unwrap(), [expected]);
        }
    }

    #[test]
    fn a_reply_in_no_known_shape_is_unreadable() {
        for body in [
            "{}",
            "not json",
            r#"{"usage":{}}"#,
            r#"{"usage":{"rolling":{"status":"ok","percent":101,"resetsAt":"2026-11-30T15:00:00Z"}}}"#,
            r#"{"usage":{"rolling":{"status":"odd","percent":1}}}"#,
            r#"{"usage":{"rolling":{"status":"ok","percent":"1"}}}"#,
            r#"{"usage":{"rolling":{"status":"ok","percent":1,"resetsAt":"soon"}}}"#,
        ] {
            let stand = Stand::answering(200, body);
            assert_eq!(
                read_with_record(&stand, Some(&go_record())),
                Err(ReplyProblem::Unreadable),
                "{body}"
            );
        }
    }

    #[test]
    fn a_refused_key_is_a_failed_reading_and_never_names_it() {
        let stand = Stand::answering(401, "{}");
        let Err(ReplyProblem::Error(detail)) = read_with_record(&stand, Some(&go_record())) else {
            panic!("expected a failed reading");
        };
        assert!(!detail.contains(KEY));
        let stand = Stand::answering(500, KEY);
        let Err(ReplyProblem::Error(detail)) = read_with_record(&stand, Some(&go_record())) else {
            panic!("expected a failed reading");
        };
        assert!(!detail.contains(KEY));
    }

    #[test]
    fn a_key_without_a_subscription_has_no_plan_quota() {
        let stand = Stand::answering(
            403,
            r#"{"type":"EntitlementError","message":"OpenCode Go subscription required."}"#,
        );
        assert_eq!(
            read_with_record(&stand, Some(&go_record())),
            Err(ReplyProblem::NoWindows)
        );
        let other = Stand::answering(403, r#"{"type":"Other"}"#);
        assert!(matches!(
            read_with_record(&other, Some(&go_record())),
            Err(ReplyProblem::Error(_))
        ));
    }

    #[test]
    fn a_failed_request_is_a_failed_reading() {
        let stand = Stand {
            answer: Err("connection refused".to_owned()),
            asked: Mutex::new(Vec::new()),
            timeouts: Mutex::new(Vec::new()),
        };
        assert!(matches!(
            read_with_record(&stand, Some(&go_record())),
            Err(ReplyProblem::Error(_))
        ));
    }

    /// Other providers' keys are no Go key: nothing is sent, and the account has no plan quota
    /// behind its credentials. With no credential at all nothing can be told, as before.
    #[test]
    fn an_account_with_no_go_key_sends_nothing() {
        let stand = Stand::answering(200, DOCS_ANSWER);
        assert_eq!(
            read_with_record(
                &stand,
                Some(r#"{"anthropic":{"type":"api","key":"sk-test"}}"#)
            ),
            Err(ReplyProblem::NoWindows)
        );
        for record in [
            None,
            Some("{}"),
            Some(r#"{"opencode-go":{"type":"oauth","key":"x"}}"#),
            Some(r#"{"opencode-go":{"type":"api","key":" "}}"#),
        ] {
            let reading = read_with_record(&stand, record);
            if record.is_some_and(|record| record != "{}") {
                assert_eq!(reading, Err(ReplyProblem::NoWindows), "{record:?}");
            } else {
                assert_eq!(reading, Err(ReplyProblem::NothingKnown), "{record:?}");
            }
        }
        assert!(stand.asked.lock().unwrap().is_empty());
    }

    #[test]
    fn a_cancelled_reading_sends_nothing() {
        let stand = Stand::answering(200, DOCS_ANSWER);
        let root = ScratchDir::new("opencode-go-quota-cancel");
        let dir = root.join("opencode");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("auth.json"), go_record()).unwrap();
        let env = HashMap::from([(
            "XDG_DATA_HOME".to_owned(),
            root.to_string_lossy().into_owned(),
        )]);
        let cancel = AtomicBool::new(true);
        let reading = read_with(
            &stand,
            &DirectRead {
                account_dir: None,
                shell_env: &env,
                timeout: Duration::from_secs(5),
                cancel: &cancel,
            },
        );
        assert!(matches!(reading, Err(ReplyProblem::Error(_))));
        assert!(stand.asked.lock().unwrap().is_empty());
    }

    /// The request names the key as a bearer token and follows no redirect.
    #[test]
    fn the_request_carries_the_key_as_a_bearer_token_and_follows_no_redirect() {
        use std::io::{Read, Write};

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let mut stream = crate::test_support::port_probe::accept_past_probes(&listener);
            let mut request = [0u8; 4096];
            let read = stream.read(&mut request).unwrap();
            write!(
                stream,
                "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/elsewhere\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
            String::from_utf8_lossy(&request[..read]).into_owned()
        });
        let url = format!("http://127.0.0.1:{port}/inference/go/v1/usage");
        let answer = Network { https_only: false }
            .get(&url, KEY, &HashMap::new(), Duration::from_secs(5))
            .unwrap();
        assert_eq!(answer.status, 302);
        let request = server.join().unwrap().to_lowercase();
        assert!(
            request.starts_with("get /inference/go/v1/usage "),
            "{request}"
        );
        assert!(request.contains(&format!("authorization: bearer {KEY}")));
    }

    /// The key goes over HTTPS alone.
    #[test]
    fn the_key_is_never_sent_over_plain_http() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let url = format!("http://127.0.0.1:{port}/usage");
        let result =
            Network { https_only: true }.get(&url, KEY, &HashMap::new(), Duration::from_secs(5));
        assert!(result.is_err());
        crate::test_support::assert_only_probes_connected(&listener);
    }

    /// Each meter present is one window, in the order session, weekly, monthly; one absent is none.
    #[test]
    fn only_the_meters_the_answer_has_are_windows() {
        let stand = Stand::answering(
            200,
            r#"{"usage":{"monthly":{"status":"ok","percent":3,"resetsAt":"2026-12-20T09:30:00Z"},
                "rolling":{"status":"ok","percent":9,"resetsAt":"2026-11-30T15:00:00Z"}}}"#,
        );
        let reading = read_with_record(&stand, Some(&go_record())).unwrap();
        let kinds: Vec<_> = reading.windows.iter().map(|window| window.kind).collect();
        assert_eq!(
            kinds,
            [QuotaWindowKind::SessionModel, QuotaWindowKind::MonthlyModel]
        );
        assert_eq!(reading.plan, None);
    }

    #[test]
    fn a_percent_at_either_end_of_the_range_is_read_and_one_beyond_is_not() {
        let meter = |percent: &str| {
            format!(
                r#"{{"usage":{{"weekly":{{"status":"ok","percent":{percent},"resetsAt":"2026-12-07T00:00:00Z"}}}}}}"#
            )
        };
        for (percent, used) in [("0", 0.0), ("100", 100.0)] {
            let stand = Stand::answering(200, &meter(percent));
            let reading = read_with_record(&stand, Some(&go_record())).unwrap();
            assert_eq!(reading.windows[0].used_percent, used, "{percent}");
        }
        for percent in ["-1", "101", "null"] {
            let stand = Stand::answering(200, &meter(percent));
            assert_eq!(
                read_with_record(&stand, Some(&go_record())),
                Err(ReplyProblem::Unreadable),
                "{percent}"
            );
        }
    }

    /// A rate-limited meter is used up whatever percent it carries, and an ok one is as its
    /// percent.
    #[test]
    fn a_rate_limited_meter_is_used_up_and_an_ok_one_is_as_its_percent() {
        let stand = Stand::answering(
            200,
            r#"{"usage":{"rolling":{"status":"rate-limited","percent":0,"resetsAt":"2026-11-30T15:00:00Z"},
                "weekly":{"status":"ok","percent":99,"resetsAt":"2026-12-07T00:00:00Z"}}}"#,
        );
        let reading = read_with_record(&stand, Some(&go_record())).unwrap();
        assert_eq!(reading.windows[0].used_percent, 100.0);
        assert_eq!(reading.windows[1].used_percent, 99.0);
    }

    /// A refusal of a key is a failed reading, not a signed-out account, whatever the body.
    #[test]
    fn no_refusal_reads_as_a_signed_out_account() {
        for (status, body) in [
            (401, r#"{"type":"AuthError"}"#),
            (401, ""),
            (403, "not json"),
            (403, ""),
            (429, "{}"),
            (503, "{}"),
        ] {
            let stand = Stand::answering(status, body);
            assert!(
                matches!(
                    read_with_record(&stand, Some(&go_record())),
                    Err(ReplyProblem::Error(_))
                ),
                "{status} {body}"
            );
        }
    }

    /// The key is the one in the account's own data directory, when the reading is for an account
    /// with a directory of its own.
    #[test]
    fn an_accounts_own_directory_holds_the_key_that_is_sent() {
        let stand = Stand::answering(200, DOCS_ANSWER);
        let root = ScratchDir::new("opencode-go-quota-account");
        let account = root.join("account");
        std::fs::create_dir_all(&account).unwrap();
        std::fs::write(
            account.join("auth.json"),
            r#"{"opencode-go":{"type":"api","key":"the-accounts-key"}}"#,
        )
        .unwrap();
        // The default account's directory holds another key, which this reading must not use.
        let default = root.join("data").join("opencode");
        std::fs::create_dir_all(&default).unwrap();
        std::fs::write(default.join("auth.json"), go_record()).unwrap();
        let env = HashMap::from([
            ("HOME".to_owned(), root.to_string_lossy().into_owned()),
            (
                "XDG_DATA_HOME".to_owned(),
                root.join("data").to_string_lossy().into_owned(),
            ),
            ("PATH".to_owned(), "/usr/bin:/bin".to_owned()),
        ]);
        let cancel = AtomicBool::new(false);
        let reading = read_with(
            &stand,
            &DirectRead {
                account_dir: Some(account.as_path()),
                shell_env: &env,
                timeout: Duration::from_secs(5),
                cancel: &cancel,
            },
        );
        assert!(reading.is_ok());
        assert_eq!(*stand.asked.lock().unwrap(), ["the-accounts-key"]);
    }

    /// Whatever the answer or the failure says, the key is in no text this reading gives out.
    #[test]
    fn the_key_is_in_no_problem_the_reading_reports() {
        let leaking = [
            Stand::answering(401, KEY),
            Stand::answering(403, KEY),
            Stand::answering(500, KEY),
            Stand::answering(200, KEY),
            Stand::answering(200, &format!(r#"{{"usage":{{"rolling":"{KEY}"}}}}"#)),
        ];
        for stand in leaking {
            let problem = read_with_record(&stand, Some(&go_record())).unwrap_err();
            assert!(!format!("{problem:?}").contains(KEY), "{problem:?}");
        }
    }
}
