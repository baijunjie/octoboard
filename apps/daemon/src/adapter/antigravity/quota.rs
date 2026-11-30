//! `agy -p /usage --output-format json` reports usage in one line without sending a turn.
//! Its limits are per model group: a weekly one on every plan, and a five-hour one beside it on
//! Google AI Pro and Ultra. Only the default account can be probed. The AI credits balance is
//! another command's (`/credits`), a count with no total or period, and is not read.

use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::accounts::quotas::probe::{
    ProbeLaunch, ProbeRun, QuotaProbe, Reading, ReplyProblem, SESSION_MINUTES, WEEK_MINUTES,
};
use crate::protocol::{QuotaWindow, QuotaWindowKind};

const ARGS: &[&str] = &["-p", "/usage", "--output-format", "json"];
const DEFAULT_PROBE: &str = "antigravity/default";
const PROBE_HOME: &str = ".gemini";

pub(super) struct AntigravityQuota;

pub(super) fn own_home(run_homes: &Path) -> PathBuf {
    run_homes.join(DEFAULT_PROBE).join(PROBE_HOME)
}

impl QuotaProbe for AntigravityQuota {
    fn args(&self) -> &'static [&'static str] {
        ARGS
    }

    fn input(&self) -> Vec<String> {
        Vec::new()
    }

    fn launch(&self, run: &ProbeRun<'_>) -> Result<ProbeLaunch, String> {
        if run.account_dir.is_some() {
            return Err("Antigravity CLI has only its default account".to_owned());
        }
        let home = run
            .own_dir
            .ok_or("Antigravity CLI's quota home was not prepared")?;
        let flag = super::home::directory_argument(home);
        Ok(ProbeLaunch {
            args: std::iter::once(flag)
                .chain(self.args().iter().map(|arg| (*arg).to_owned()))
                .collect(),
            env: Vec::new(),
        })
    }

    fn is_reply(&self, value: &Value) -> bool {
        match value["status"].as_str() {
            Some("SUCCESS") => value["command"]["name"] == "usage",
            Some("ERROR") => value["error"].is_string(),
            _ => false,
        }
    }

    fn read(&self, reply: &Value, _: Option<&Value>) -> Result<Reading, ReplyProblem> {
        if reply["status"] == "ERROR" {
            // The CLI's error is free-form and can contain details of the authentication route.
            return Err(ReplyProblem::Error(
                "Antigravity CLI refused /usage".to_owned(),
            ));
        }
        let groups = reply["command"]["data"]["groups"]
            .as_array()
            .ok_or(ReplyProblem::Unreadable)?;
        let mut windows = Vec::new();
        for group in groups {
            let label = group["name"]
                .as_str()
                .filter(|name| !name.is_empty())
                .ok_or(ReplyProblem::Unreadable)?;
            let buckets = group["buckets"]
                .as_array()
                .ok_or(ReplyProblem::Unreadable)?;
            let mut read = Vec::new();
            for bucket in buckets {
                // A bucket of another length is not read; nor is a disabled one, which the CLI's
                // panel shows dimmed with no figure.
                let Some(kind) = bucket_kind(&bucket["window"]) else {
                    continue;
                };
                if bucket["disabled"] == true {
                    continue;
                }
                // A bucket may carry `remaining_amount` in place of the fraction (the backend's
                // `remaining` is one of the two); a count with no total gives no percentage, so
                // it is unreadable.
                // TODO(docs/plans/20261130-real-account-verification/04-antigravity-paid-quota.md):
                // no reading has shown such a bucket.
                let remaining = bucket["remaining_fraction"]
                    .as_f64()
                    .filter(|n| (0.0..=1.0).contains(n))
                    .ok_or(ReplyProblem::Unreadable)?;
                let resets_at = bucket["reset_time"]
                    .as_str()
                    .and_then(crate::time::parse_rfc3339_millis);
                read.push(QuotaWindow {
                    kind,
                    label: Some(label.to_owned()),
                    used_percent: 100.0 * (1.0 - remaining),
                    resets_at,
                    window_minutes: Some(match kind {
                        QuotaWindowKind::SessionModel => SESSION_MINUTES,
                        _ => WEEK_MINUTES,
                    }),
                });
            }
            // A group's five-hour window before its weekly one, the order of the other providers'
            // windows.
            read.sort_by_key(|window| window.kind != QuotaWindowKind::SessionModel);
            windows.extend(read);
        }
        if windows.is_empty() {
            return Err(ReplyProblem::NoWindows);
        }
        Ok(Reading {
            plan: None,
            windows,
            reset_credits: None,
        })
    }

    fn signed_out_reason(&self, _: Option<&Value>, _: Option<&Value>) -> String {
        "Antigravity CLI has no Google sign-in".to_owned()
    }

    #[cfg(test)]
    fn test_fixture(&self) -> crate::accounts::quotas::probe::ProbeFixture {
        crate::accounts::quotas::probe::ProbeFixture {
            request_marker: None,
            reply: include_str!("../../../testdata/antigravity_quota.jsonl"),
            unreadable_reply: r#"{"status":"SUCCESS","command":{"name":"usage","data":{}}}"#,
            error_line: None,
        }
    }
}

/// The window a bucket's `window` names: `weekly` (measured on the free plan), or the five-hour
/// window of Pro and Ultra. The CLI passes the backend's name through without reading it, and
/// gives a five-hour bucket no constant of its own; `5h` is the name a third-party reader
/// (CodexBar) expects, with the spellings it also takes.
// TODO(docs/plans/20261130-real-account-verification/04-antigravity-paid-quota.md):
// the five-hour name is from no reading of a Pro or Ultra account.
fn bucket_kind(window: &Value) -> Option<QuotaWindowKind> {
    let name = window
        .as_str()?
        .trim()
        .to_ascii_lowercase()
        .replace(['_', ' '], "-");
    match name.as_str() {
        "weekly" => Some(QuotaWindowKind::WeeklyModel),
        "5h" | "5-hour" | "five-hour" => Some(QuotaWindowKind::SessionModel),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::accounts::quotas::probe::test_support::probe_of;
    use crate::protocol::AgentId;
    use crate::test_support::{fake_agent, ScratchDir};

    #[test]
    fn antigravity_quota_preserves_home_and_reads_the_two_named_weekly_groups() {
        let scratch = ScratchDir::new("antigravity-quota");
        let real_home = scratch.join("keychain-home");
        std::fs::create_dir(&real_home).unwrap();
        let fixture = AntigravityQuota.test_fixture();
        let capture = scratch.join("quota.jsonl");
        std::fs::write(&capture, fixture.reply).unwrap();
        let mut env = fake_agent(
            &scratch,
            AgentId::ANTIGRAVITY.descriptor().binary,
            &format!(
                r#"test "$HOME" -ef '{}' && test "$AGY_CLI_DISABLE_AUTO_UPDATE" = true || exit 2
                   flag=$(printf '%s' "$1" | tr '\\' /)
                   case "$flag" in
                       --gemini_dir=*/antigravity/default/.gemini) test -d "${{flag#*=}}" || exit 3 ;;
                       *) exit 4 ;;
                   esac
                   test "$2 $3 $4 $5" = "-p /usage --output-format json" || exit 5
                   cat '{}'"#,
                crate::platform::shell::posix_path(&real_home),
                crate::platform::shell::posix_path(&capture),
            ),
        );
        env.insert("HOME".to_owned(), real_home.to_string_lossy().into_owned());
        let reading = probe_of(AgentId::ANTIGRAVITY, &env).unwrap();
        let [gemini, other] = reading.windows.as_slice() else {
            panic!("expected two weekly windows");
        };
        assert_eq!(gemini.label.as_deref(), Some("Gemini Models"));
        assert_eq!(gemini.kind, QuotaWindowKind::WeeklyModel);
        assert!((gemini.remaining_percent() - 95.655_280_351_638_8).abs() < 0.00001);
        assert_eq!(
            gemini.resets_at,
            crate::time::parse_rfc3339_millis("2026-11-28T16:35:55Z")
        );
        assert_eq!(other.label.as_deref(), Some("Claude and GPT models"));
        assert_eq!(other.used_percent, 0.0);
        assert_eq!(other.window_minutes, Some(WEEK_MINUTES));
    }

    /// The `/usage` reply of a Pro or Ultra account, built from the CLI's own output types (1.5.14:
    /// `printmode.groupJSON` and `printmode.bucketJSON`, whose `id`, `description`, `window`,
    /// `disabled`, `remaining_fraction`, `remaining_amount` and `reset_time` are each left out
    /// when empty) with the five-hour bucket a third-party reader expects. Not a capture.
    fn paid_reply(gemini_buckets: &str) -> Value {
        serde_json::from_str(&format!(
            r#"{{"conversation_id":"","status":"SUCCESS","num_turns":0,"command":{{"name":"usage","data":{{
                "description":"Within each group, models share a weekly limit and a 5-hour limit.",
                "groups":[
                  {{"name":"Gemini Models","buckets":[{gemini_buckets}]}},
                  {{"name":"Claude and GPT models","buckets":[
                    {{"id":"3p-weekly","name":"Weekly Limit Remaining","window":"weekly",
                      "remaining_fraction":0.89,"reset_time":"2026-12-04T02:38:46Z"}},
                    {{"id":"3p-5h","name":"Five Hour Limit Remaining","window":"5h",
                      "remaining_fraction":0,"reset_time":"2026-11-30T05:29:19Z"}}]}}]}}}}}}"#
        ))
        .unwrap()
    }

    const GEMINI_WEEKLY: &str = r#"{"id":"gemini-weekly","name":"Weekly Limit Remaining",
        "window":"weekly","remaining_fraction":0.86,"reset_time":"2026-12-04T18:40:27Z"}"#;
    const GEMINI_FIVE_HOUR: &str = r#"{"id":"gemini-5h","name":"Five Hour Limit Remaining",
        "window":"5h","remaining_fraction":0.95,"reset_time":"2026-11-30T03:48:04Z"}"#;

    fn kinds_and_labels(reading: &Reading) -> Vec<(QuotaWindowKind, &str, Option<u32>)> {
        reading
            .windows
            .iter()
            .map(|window| {
                (
                    window.kind,
                    window.label.as_deref().unwrap(),
                    window.window_minutes,
                )
            })
            .collect()
    }

    /// Each group's five-hour bucket is its own five-hour window, named by the group and put
    /// before the group's weekly one, and a used-up bucket reads as used up rather than missing.
    #[test]
    fn a_paid_account_reads_a_five_hour_and_a_weekly_window_per_group() {
        let reply = paid_reply(&format!("{GEMINI_WEEKLY},{GEMINI_FIVE_HOUR}"));
        let reading = AntigravityQuota.read(&reply, None).unwrap();
        let five_hour = |label| (QuotaWindowKind::SessionModel, label, Some(SESSION_MINUTES));
        let weekly = |label| (QuotaWindowKind::WeeklyModel, label, Some(WEEK_MINUTES));
        assert_eq!(
            kinds_and_labels(&reading),
            [
                five_hour("Gemini Models"),
                weekly("Gemini Models"),
                five_hour("Claude and GPT models"),
                weekly("Claude and GPT models"),
            ]
        );
        let gemini_five_hour = &reading.windows[0];
        assert!((gemini_five_hour.used_percent - 5.0).abs() < 0.000_01);
        assert_eq!(
            gemini_five_hour.resets_at,
            crate::time::parse_rfc3339_millis("2026-11-30T03:48:04Z")
        );
        assert_eq!(reading.windows[2].used_percent, 100.0);
        assert_eq!(reading.plan, None);
        assert_eq!(reading.reset_credits, None);
    }

    /// A disabled bucket and one of a length this code does not know are left out, and the
    /// others are read; with none left the account reads as having no windows.
    #[test]
    fn disabled_and_unknown_buckets_are_left_out() {
        let disabled = r#"{"id":"gemini-5h","name":"Five Hour Limit Remaining","window":"5h",
            "disabled":true}"#;
        let daily = r#"{"id":"gemini-daily","name":"Daily","window":"daily",
            "remaining_fraction":0.5}"#;
        let reply = paid_reply(&format!("{GEMINI_WEEKLY},{disabled},{daily}"));
        let reading = AntigravityQuota.read(&reply, None).unwrap();
        assert_eq!(
            kinds_and_labels(&reading),
            [
                (
                    QuotaWindowKind::WeeklyModel,
                    "Gemini Models",
                    Some(WEEK_MINUTES)
                ),
                (
                    QuotaWindowKind::SessionModel,
                    "Claude and GPT models",
                    Some(SESSION_MINUTES)
                ),
                (
                    QuotaWindowKind::WeeklyModel,
                    "Claude and GPT models",
                    Some(WEEK_MINUTES)
                ),
            ]
        );
        let none: Value = serde_json::from_str(&format!(
            r#"{{"status":"SUCCESS","command":{{"name":"usage","data":{{"groups":[
                {{"name":"Gemini Models","buckets":[{disabled},{daily}]}}]}}}}}}"#
        ))
        .unwrap();
        assert_eq!(
            AntigravityQuota.read(&none, None),
            Err(ReplyProblem::NoWindows)
        );
    }

    /// A bucket that gives a count in place of the fraction, or a fraction out of range, makes
    /// the reading unreadable rather than a guessed percentage.
    #[test]
    fn a_bucket_with_no_readable_fraction_makes_the_reply_unreadable() {
        for bucket in [
            r#"{"id":"gemini-5h","name":"Five Hour Limit Remaining","window":"5h",
                "remaining_amount":120}"#,
            r#"{"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly",
                "remaining_fraction":1.5}"#,
        ] {
            let reply = paid_reply(bucket);
            assert_eq!(
                AntigravityQuota.read(&reply, None),
                Err(ReplyProblem::Unreadable),
                "{bucket}"
            );
        }
    }

    /// The five-hour bucket is told by the spellings of its name a reader of the CLI takes, and
    /// the weekly one whatever its case.
    #[test]
    fn a_bucket_is_told_by_its_window_name() {
        for name in ["5h", "5-hour", "five_hour", "Five Hour"] {
            assert_eq!(
                bucket_kind(&Value::from(name)),
                Some(QuotaWindowKind::SessionModel),
                "{name}"
            );
        }
        assert_eq!(
            bucket_kind(&Value::from("Weekly")),
            Some(QuotaWindowKind::WeeklyModel)
        );
        for other in [
            Value::from("daily"),
            Value::from("session"),
            Value::from(""),
            Value::Null,
        ] {
            assert_eq!(bucket_kind(&other), None, "{other}");
        }
    }

    /// One unreadable bucket makes the whole reply unreadable, whichever group it is in, and a
    /// bucket of a length that is not read needs no figure.
    #[test]
    fn an_unreadable_bucket_in_any_group_makes_the_whole_reading_unreadable() {
        let reply: Value = serde_json::from_str(&format!(
            r#"{{"status":"SUCCESS","command":{{"name":"usage","data":{{"groups":[
                {{"name":"Gemini Models","buckets":[{GEMINI_WEEKLY}]}},
                {{"name":"Claude and GPT models","buckets":[
                  {{"window":"weekly","remaining_fraction":0.5}},
                  {{"window":"5h","remaining_fraction":-0.1}}]}}]}}}}}}"#
        ))
        .unwrap();
        assert_eq!(
            AntigravityQuota.read(&reply, None),
            Err(ReplyProblem::Unreadable)
        );
        let no_figure_for_a_bucket_not_read: Value = serde_json::from_str(&format!(
            r#"{{"status":"SUCCESS","command":{{"name":"usage","data":{{"groups":[
                {{"name":"Gemini Models","buckets":[{GEMINI_WEEKLY},{{"window":"monthly"}}]}}]}}}}}}"#
        ))
        .unwrap();
        assert!(AntigravityQuota
            .read(&no_figure_for_a_bucket_not_read, None)
            .is_ok());
    }

    /// A bucket with all of its quota left or none left is read, and one with no reset time is a
    /// window with no reset.
    #[test]
    fn the_ends_of_the_fraction_are_read_and_a_missing_reset_is_none() {
        let reply = paid_reply(
            r#"{"window":"5h","remaining_fraction":1},
               {"window":"weekly","remaining_fraction":0,"reset_time":"not a time"}"#,
        );
        let reading = AntigravityQuota.read(&reply, None).unwrap();
        assert_eq!(reading.windows[0].kind, QuotaWindowKind::SessionModel);
        assert_eq!(reading.windows[0].used_percent, 0.0);
        assert_eq!(reading.windows[0].resets_at, None);
        assert_eq!(reading.windows[1].kind, QuotaWindowKind::WeeklyModel);
        assert_eq!(reading.windows[1].used_percent, 100.0);
    }

    /// A free account's reply, with a weekly bucket per group and no five-hour one, reads as
    /// before: weekly windows only, in the order given.
    #[test]
    fn a_reply_with_weekly_buckets_only_reads_as_weekly_windows() {
        let reply: Value = serde_json::from_str(
            r#"{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[
                {"name":"A","buckets":[{"window":"weekly","remaining_fraction":0.9}]},
                {"name":"B","buckets":[{"window":"weekly","remaining_fraction":0.8}]}]}}}"#,
        )
        .unwrap();
        let reading = AntigravityQuota.read(&reply, None).unwrap();
        assert_eq!(
            kinds_and_labels(&reading),
            [
                (QuotaWindowKind::WeeklyModel, "A", Some(WEEK_MINUTES)),
                (QuotaWindowKind::WeeklyModel, "B", Some(WEEK_MINUTES)),
            ]
        );
    }

    /// The five-hour window is told whatever the case, and with `_` or a space for the hyphen.
    #[test]
    fn the_five_hour_window_name_is_told_whatever_its_case_and_separator() {
        for name in ["5H", "5-Hour", "FIVE-HOUR", "Five_Hour", " five hour "] {
            assert_eq!(
                bucket_kind(&Value::from(name)),
                Some(QuotaWindowKind::SessionModel),
                "{name:?}"
            );
        }
        for name in ["WEEKLY", " weekly "] {
            assert_eq!(
                bucket_kind(&Value::from(name)),
                Some(QuotaWindowKind::WeeklyModel),
                "{name:?}"
            );
        }
        for other in ["5hours", "fivehour", "5 h", "hourly", "weekly-model"] {
            assert_eq!(bucket_kind(&Value::from(other)), None, "{other:?}");
        }
    }

    /// An error from the CLI is a failed reading that carries none of its text.
    #[test]
    fn an_error_reply_is_a_failed_reading_that_repeats_nothing_of_it() {
        let reply: Value =
            serde_json::from_str(r#"{"status":"ERROR","error":"token abc123 refused"}"#).unwrap();
        let Err(ReplyProblem::Error(detail)) = AntigravityQuota.read(&reply, None) else {
            panic!("a failed reading");
        };
        assert!(!detail.contains("abc123"));
    }
}
