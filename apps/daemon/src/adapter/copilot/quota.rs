//! Copilot's plan quota from the CLI's headless SDK server: the plan's monthly budget, and the
//! Session and Weekly usage limits where the account has them.

use serde_json::{json, Value};

use super::{accounts, models};
use crate::accounts::quotas::probe::{
    reading, ProbeLaunch, ProbeRun, QuotaProbe, Reading, ReplyProblem, SESSION_MINUTES,
    WEEK_MINUTES,
};
use crate::agents::json_rpc;
use crate::processes::subprocess::Framing;
use crate::protocol::{QuotaWindow, QuotaWindowKind};

const STATUS: i64 = 1;
const CREATE: i64 = 2;
const REFRESH: i64 = 3;

pub(super) static QUOTA: CopilotQuota = CopilotQuota { run: None };

pub(super) struct CopilotQuota {
    run: Option<Run>,
}

struct Run {
    home: std::path::PathBuf,
    login: Option<String>,
    session: uuid::Uuid,
}

impl QuotaProbe for CopilotQuota {
    fn args(&self) -> &'static [&'static str] {
        models::SERVER_ARGS
    }

    fn prepare(&self, context: &ProbeRun<'_>) -> Result<Option<Box<dyn QuotaProbe>>, String> {
        let home = context
            .own_dir
            .ok_or("Copilot's quota home was not prepared")?;
        let state = accounts::state_of(home).ok_or("Copilot's quota home could not be read")?;
        Ok(Some(Box::new(Self {
            run: Some(Run {
                home: home.to_owned(),
                login: accounts::named_login(&state),
                session: uuid::Uuid::new_v4(),
            }),
        })))
    }

    fn launch(&self, _: &ProbeRun<'_>) -> Result<ProbeLaunch, String> {
        let run = self
            .run
            .as_ref()
            .ok_or("Copilot's quota directory was not prepared")?;
        let mut launch = ProbeLaunch::as_account(self.args());
        launch.args.extend([
            "--log-dir".to_owned(),
            run.home.join("logs").to_string_lossy().into_owned(),
        ]);
        Ok(launch)
    }

    fn input(&self) -> Vec<String> {
        vec![request(STATUS, "auth.getStatus", json!({}))]
    }

    fn framing(&self) -> Framing {
        Framing::ContentLength
    }

    fn steps(&self) -> Vec<Vec<String>> {
        let mut steps = vec![self.input()];
        if let Some(run) = &self.run {
            steps.extend([
                vec![request(
                    CREATE,
                    "session.create",
                    json!({
                        "sessionId": run.session,
                        "workingDirectory": run.home,
                    }),
                )],
                vec![request(
                    REFRESH,
                    "session.quota.refresh",
                    json!({"sessionId": run.session}),
                )],
            ]);
        }
        steps
    }

    fn advances(&self, value: &Value) -> bool {
        (json_rpc::is_reply_to(value, STATUS) && self.authorization(value).is_ok())
            || (json_rpc::is_reply_to(value, CREATE) && created(value))
    }

    fn is_reply(&self, value: &Value) -> bool {
        // A wrong login is a terminal reply. Sending any later request could read another
        // account's quota through Copilot's silent GitHub CLI fallback.
        json_rpc::is_reply_to(value, REFRESH)
            || (json_rpc::is_reply_to(value, STATUS) && self.authorization(value).is_err())
            || (json_rpc::is_reply_to(value, CREATE) && !created(value))
    }

    fn read(&self, reply: &Value, _: Option<&Value>) -> Result<Reading, ReplyProblem> {
        if json_rpc::is_reply_to(reply, STATUS) {
            self.authorization(reply)?;
            return Err(ReplyProblem::Unreadable);
        }
        if json_rpc::is_reply_to(reply, CREATE) {
            return Err(ReplyProblem::Error(
                "Copilot could not open its quota session".into(),
            ));
        }
        if json_rpc::error_code(reply).is_some() {
            return Err(ReplyProblem::Error(
                "Copilot could not refresh its plan quota".into(),
            ));
        }
        plan_quota(reply.get("result").ok_or(ReplyProblem::Unreadable)?)
    }

    fn signed_out_reason(&self, _: Option<&Value>, _: Option<&Value>) -> String {
        "Copilot is not signed in as the account for this quota reading".to_owned()
    }

    #[cfg(test)]
    fn test_fixture(&self) -> crate::accounts::quotas::probe::ProbeFixture {
        crate::accounts::quotas::probe::ProbeFixture {
            request_marker: Some("session.quota.refresh"),
            reply: include_str!("../../../testdata/copilot_quota_free_1.0.114.json").trim_end(),
            unreadable_reply: r#"{"jsonrpc":"2.0","id":3,"result":{}}"#,
            error_line: None,
        }
    }

    #[cfg(test)]
    fn test_start_replies(&self) -> &'static [(&'static str, &'static str)] {
        &[
            (
                "auth.getStatus",
                r#"{"jsonrpc":"2.0","id":1,"result":{"isAuthenticated":true,"authType":"user","login":"octocat"}}"#,
            ),
            (
                "session.create",
                r#"{"jsonrpc":"2.0","id":2,"result":{"sessionId":"a conversation"}}"#,
            ),
        ]
    }
}

impl CopilotQuota {
    fn authorization(&self, value: &Value) -> Result<(), ReplyProblem> {
        match value
            .pointer("/result/isAuthenticated")
            .and_then(Value::as_bool)
        {
            Some(true) => {}
            Some(false) => return Err(ReplyProblem::NotSignedIn),
            None => return Err(ReplyProblem::Unreadable),
        }
        let login = value.pointer("/result/login").and_then(Value::as_str);
        if self
            .run
            .as_ref()
            .and_then(|run| run.login.as_ref())
            .is_some_and(|expected| {
                !login.is_some_and(|actual| actual.eq_ignore_ascii_case(expected))
            })
        {
            return Err(ReplyProblem::NotSignedIn);
        }
        Ok(())
    }
}

fn request(id: i64, method: &str, params: Value) -> String {
    json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}).to_string()
}

fn created(value: &Value) -> bool {
    value
        .pointer("/result/sessionId")
        .and_then(Value::as_str)
        .is_some()
}

/// The quota a `session.quota.refresh` reply holds: the plan's monthly budget, called **Plan**,
/// and the Session and Weekly usage limits where the account has them (shape in
/// `docs/agent-cli-reference.md`, "GitHub Copilot CLI", "Plan quota"). A budget or limit that
/// is unlimited is left out, as is a used-up budget the plan keeps serving past (additional paid
/// usage), so neither reads as an account that cannot open a session.
fn plan_quota(result: &Value) -> Result<Reading, ReplyProblem> {
    let free = result["isFreeUser"]
        .as_bool()
        .ok_or(ReplyProblem::Unreadable)?;
    let mut windows = usage_limits(result)?;
    let plan = result.get("planTier").filter(|tier| **tier != "unknown");
    // The free plan's budget is its AI credits under `chat`; a paid plan's is its premium
    // requests (or the AI credits that replace them) under `premium_interactions`, as the CLI's
    // own `/usage` picks them.
    let budget = if free {
        let quotas = result["providerQuotas"]
            .as_array()
            .ok_or(ReplyProblem::Unreadable)?;
        let Some(quota) = quotas
            .iter()
            .find(|quota| quota["quotaId"] == "chat" && quota["unit"] == "ai_credits")
        else {
            return reading(plan, windows, true);
        };
        monthly_budget(quota)?
    } else {
        // Built from the CLI's own projection of a paid account (1.0.114) and its usage display.
        // TODO(a paid Copilot account): not yet compared with a paid account's reply, a Business or
        // Enterprise seat's pooled budget, or a spent budget with additional paid usage on and off.
        let quotas = match result.get("providerQuotas") {
            None => &[][..],
            Some(quotas) => quotas.as_array().ok_or(ReplyProblem::Unreadable)?,
        };
        match quotas.iter().find(|quota| {
            quota["quotaId"] == "premium_interactions"
                && matches!(quota["unit"].as_str(), Some("ai_credits" | "requests"))
        }) {
            Some(quota) => monthly_budget(quota)?,
            None if no_plan(result) => Budget::Nothing,
            None => Budget::Unknown,
        }
    };
    let plain = match budget {
        Budget::Window(window) => {
            windows.push(window);
            true
        }
        Budget::Nothing => true,
        Budget::Unknown => false,
    };
    reading(plan, windows, plain)
}

/// What a plan budget comes to.
enum Budget {
    /// A budget with a limit, read as its window.
    Window(QuotaWindow),
    /// None to report: the budget is unlimited, used up while the plan serves on, or there is no
    /// plan at all.
    Nothing,
    /// None that this code can read.
    Unknown,
}

/// The monthly window of a `providerQuotas` entry, its period the calendar month its reset ends.
fn monthly_budget(quota: &Value) -> Result<Budget, ReplyProblem> {
    let budget = &quota["budgetMetadata"];
    let remaining = budget["remainingPercentage"]
        .as_f64()
        .ok_or(ReplyProblem::Unreadable)?;
    if budget["unlimited"] == true
        || quota["capacityState"] == "unlimited"
        || budget["entitlement"]
            .as_f64()
            .is_some_and(|entitlement| entitlement < 0.0)
    {
        return Ok(Budget::Nothing);
    }
    // A plan with additional paid usage keeps serving once its budget is spent, up to a spending
    // cap the reply does not give as a percentage.
    if remaining <= 0.0
        && (budget["usageAllowedWhenExhausted"] == true
            || budget["overageAllowedWhenExhausted"] == true)
    {
        return Ok(Budget::Nothing);
    }
    let reset = reset_of(&budget["resetAtEpochMs"]);
    let window_minutes = reset.and_then(|reset| {
        let preceding = jiff::Timestamp::from_millisecond(reset.checked_sub(1)?).ok()?;
        let days = u32::try_from(
            preceding
                .to_zoned(jiff::tz::TimeZone::UTC)
                .date()
                .days_in_month(),
        )
        .ok()?;
        Some(days * 24 * 60)
    });
    Ok(Budget::Window(QuotaWindow {
        kind: QuotaWindowKind::CreditPeriod,
        label: None,
        used_percent: 100.0 - remaining,
        resets_at: reset,
        window_minutes,
    }))
}

/// The Session and Weekly usage limits among the reply's `snapshots`, under the keys the CLI's
/// `/usage` shows as those rows; an unlimited one is left out. The CLI's own name for the
/// session limit's quota is `5hour-session-ratelimits`, so it is the five-hour window.
fn usage_limits(result: &Value) -> Result<Vec<QuotaWindow>, ReplyProblem> {
    // TODO(a paid Copilot account): which accounts the service gives these limits to, and whether
    // a reading with no model turn holds them, is not yet measured.
    let mut windows = Vec::new();
    for (key, kind, minutes) in [
        ("session", QuotaWindowKind::Session, SESSION_MINUTES),
        ("weekly", QuotaWindowKind::Weekly, WEEK_MINUTES),
    ] {
        let Some(snapshot) = result.pointer(&format!("/snapshots/{key}")) else {
            continue;
        };
        let remaining = snapshot["remainingPercentage"]
            .as_f64()
            .ok_or(ReplyProblem::Unreadable)?;
        if snapshot["isUnlimitedEntitlement"] == true
            || snapshot["entitlementRequests"]
                .as_f64()
                .is_some_and(|entitlement| entitlement < 0.0)
        {
            continue;
        }
        windows.push(QuotaWindow {
            kind,
            label: None,
            used_percent: 100.0 - remaining,
            resets_at: reset_of(&snapshot["resetDateEpochMs"]),
            window_minutes: Some(minutes),
        });
    }
    Ok(windows)
}

/// A reset time in milliseconds since the epoch. The SDK serializes even integer millisecond
/// epochs as JSON numbers with a decimal point.
fn reset_of(value: &Value) -> Option<i64> {
    let epoch = value.as_f64()? as i64;
    jiff::Timestamp::from_millisecond(epoch)
        .ok()
        .map(|reset| reset.as_millisecond())
}

/// Whether the reply is the one the CLI gives an account it knows no Copilot plan of: no plan
/// tier, no quota snapshot and no provider quota.
fn no_plan(result: &Value) -> bool {
    result["planTier"] == "unknown"
        && result["snapshots"]
            .as_object()
            .is_some_and(serde_json::Map::is_empty)
        && result["providerQuotas"]
            .as_array()
            .is_none_or(Vec::is_empty)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::accounts::quotas::diagnostics::ProbeTrace;
    use crate::accounts::quotas::probe::test_support::{answering_agent, run_probe};
    use crate::protocol::{quota_unavailable_code, AgentId};
    use crate::test_support::{ScratchDir, PATIENCE};

    /// A paid plan's `session.quota.refresh` result as the CLI (1.0.114) projects it: a Pro+
    /// account on AI credits, 900 of 1500 used, resetting on 2026-12-01.
    fn paid() -> Value {
        json!({
            "snapshots": {"premium_interactions": {
                "isUnlimitedEntitlement": false, "entitlementRequests": 1500.0,
                "usedRequests": 900.0, "usageAllowedWithExhaustedQuota": true, "overage": 0.0,
                "overageAllowedWithExhaustedQuota": true, "remainingPercentage": 40.0,
                "resetDateEpochMs": 1796083200000.0, "hasQuota": true, "tokenBasedBilling": true
            }},
            "isFreeUser": false, "isTbbUser": true, "planTier": "pro_plus",
            "providerQuotas": [{
                "provider": {"id": "copilot", "label": "GitHub Copilot", "kind": "copilot"},
                "quotaId": "premium_interactions", "unit": "ai_credits",
                "accessState": "allowed", "capacityState": "available",
                "quantityKind": "authoritative_budget",
                "budgetMetadata": {
                    "unlimited": false, "entitlement": 1500.0, "consumed": 900.0,
                    "remainingPercentage": 40.0, "usageAllowedWhenExhausted": true,
                    "overage": 0.0, "overageAllowedWhenExhausted": true,
                    "resetAtEpochMs": 1796083200000.0, "tokenBasedBilling": true
                },
                "compatibilityKey": "premium_interactions",
                "entitledQuantity": 1500, "availableQuantity": 600
            }]
        })
    }

    fn free() -> Value {
        let capture: Value = serde_json::from_str(include_str!(
            "../../../testdata/copilot_quota_free_1.0.114.json"
        ))
        .unwrap();
        capture["result"].clone()
    }

    fn set(result: &mut Value, pointer: &str, value: Value) {
        *result.pointer_mut(pointer).unwrap() = value;
    }

    #[test]
    fn the_free_plan_reads_its_monthly_ai_credits_as_plan() {
        let reading = plan_quota(&free()).unwrap();
        assert_eq!(reading.plan.as_deref(), Some("free"));
        assert_eq!(
            reading.windows,
            [QuotaWindow {
                kind: QuotaWindowKind::CreditPeriod,
                label: None,
                used_percent: 0.5,
                resets_at: Some(1796083200000),
                window_minutes: Some(30 * 24 * 60),
            }]
        );
    }

    #[test]
    fn a_paid_plan_reads_its_premium_request_budget_as_plan() {
        let reading = plan_quota(&paid()).unwrap();
        assert_eq!(reading.plan.as_deref(), Some("pro_plus"));
        assert_eq!(
            reading.windows,
            [QuotaWindow {
                kind: QuotaWindowKind::CreditPeriod,
                label: None,
                used_percent: 60.0,
                resets_at: Some(1796083200000),
                window_minutes: Some(30 * 24 * 60),
            }]
        );
    }

    /// The legacy billing counts premium requests rather than AI credits.
    #[test]
    fn a_plan_on_premium_requests_reads_them_as_plan() {
        let mut result = paid();
        set(&mut result, "/providerQuotas/0/unit", json!("requests"));
        set(&mut result, "/isTbbUser", json!(false));
        set(&mut result, "/planTier", json!("pro"));
        let reading = plan_quota(&result).unwrap();
        assert_eq!(reading.plan.as_deref(), Some("pro"));
        let [window] = reading.windows.as_slice() else {
            panic!("one window");
        };
        assert_eq!(window.kind, QuotaWindowKind::CreditPeriod);
        assert_eq!(window.used_percent, 60.0);
    }

    /// An unlimited budget is no limit to report, never a used-up or empty window.
    #[test]
    fn an_unlimited_budget_reads_as_no_quota_to_report() {
        let mut result = paid();
        set(&mut result, "/planTier", json!("enterprise"));
        set(
            &mut result,
            "/providerQuotas/0/capacityState",
            json!("unlimited"),
        );
        let budget = json!({
            "unlimited": true, "entitlement": -1.0, "consumed": 0.0,
            "remainingPercentage": 100.0, "usageAllowedWhenExhausted": false, "overage": 0.0,
            "overageAllowedWhenExhausted": false
        });
        set(
            &mut result,
            "/providerQuotas/0/budgetMetadata",
            budget.clone(),
        );
        assert_eq!(plan_quota(&result), Err(ReplyProblem::NoWindows));

        // Any one of the three marks is enough.
        let mut entitlement_only = budget;
        entitlement_only["unlimited"] = json!(false);
        set(
            &mut result,
            "/providerQuotas/0/capacityState",
            json!("available"),
        );
        set(
            &mut result,
            "/providerQuotas/0/budgetMetadata",
            entitlement_only,
        );
        assert_eq!(plan_quota(&result), Err(ReplyProblem::NoWindows));
    }

    /// A used-up budget stops the account only where the plan allows no additional usage.
    #[test]
    fn a_used_up_budget_counts_only_without_additional_usage() {
        let mut result = paid();
        set(
            &mut result,
            "/providerQuotas/0/budgetMetadata/remainingPercentage",
            json!(0.0),
        );
        set(
            &mut result,
            "/providerQuotas/0/capacityState",
            json!("exhausted"),
        );
        assert_eq!(plan_quota(&result), Err(ReplyProblem::NoWindows));

        set(
            &mut result,
            "/providerQuotas/0/budgetMetadata/usageAllowedWhenExhausted",
            json!(false),
        );
        set(
            &mut result,
            "/providerQuotas/0/budgetMetadata/overageAllowedWhenExhausted",
            json!(false),
        );
        let reading = plan_quota(&result).unwrap();
        let [window] = reading.windows.as_slice() else {
            panic!("one window");
        };
        assert_eq!(window.used_percent, 100.0);
    }

    /// The CLI's projection of an account it knows no Copilot plan of.
    #[test]
    fn an_account_with_no_plan_reads_as_no_quota_to_report() {
        let result = json!({
            "snapshots": {}, "isFreeUser": false, "isTbbUser": false, "planTier": "unknown",
            "premiumRequestsBillable": true, "modelCostColumnVisible": true,
            "delegateAvailable": true, "canSignupForCopilotFree": false,
            "dynamicWorkflowsEnabled": false, "dynamicWorkflowsUiVisible": false
        });
        assert_eq!(plan_quota(&result), Err(ReplyProblem::NoWindows));
    }

    #[test]
    fn the_session_and_weekly_usage_limits_read_as_their_windows() {
        let limit = |remaining: f64, reset: f64| {
            json!({
                "isUnlimitedEntitlement": false, "entitlementRequests": 100.0,
                "usedRequests": 100.0 - remaining, "usageAllowedWithExhaustedQuota": false,
                "overage": 0.0, "overageAllowedWithExhaustedQuota": false,
                "remainingPercentage": remaining, "resetDateEpochMs": reset, "hasQuota": true
            })
        };
        let mut result = paid();
        result["snapshots"]["session"] = limit(75.0, 1796040000000.0);
        result["snapshots"]["weekly"] = limit(10.0, 1796500000000.0);
        let reading = plan_quota(&result).unwrap();
        let windows: Vec<_> = reading
            .windows
            .iter()
            .map(|window| {
                (
                    window.kind,
                    window.used_percent,
                    window.resets_at,
                    window.window_minutes,
                )
            })
            .collect();
        assert_eq!(
            windows,
            [
                (
                    QuotaWindowKind::Session,
                    25.0,
                    Some(1796040000000),
                    Some(SESSION_MINUTES)
                ),
                (
                    QuotaWindowKind::Weekly,
                    90.0,
                    Some(1796500000000),
                    Some(WEEK_MINUTES)
                ),
                (
                    QuotaWindowKind::CreditPeriod,
                    60.0,
                    Some(1796083200000),
                    Some(30 * 24 * 60)
                ),
            ]
        );

        // An unlimited one is left out.
        result["snapshots"]["session"]["isUnlimitedEntitlement"] = json!(true);
        let kinds: Vec<_> = plan_quota(&result)
            .unwrap()
            .windows
            .iter()
            .map(|window| window.kind)
            .collect();
        assert_eq!(
            kinds,
            [QuotaWindowKind::Weekly, QuotaWindowKind::CreditPeriod]
        );
    }

    /// A free reply without its AI-credit budget still names its plan beside the usage limits.
    #[test]
    fn a_free_plan_without_its_budget_keeps_its_plan_beside_the_usage_limits() {
        let mut result = free();
        set(&mut result, "/providerQuotas", json!([]));
        result["snapshots"]["weekly"] = json!({
            "isUnlimitedEntitlement": false, "entitlementRequests": 100.0,
            "usedRequests": 30.0, "remainingPercentage": 70.0,
            "resetDateEpochMs": 1796500000000.0
        });
        let reading = plan_quota(&result).unwrap();
        assert_eq!(reading.plan.as_deref(), Some("free"));
        let kinds: Vec<_> = reading.windows.iter().map(|window| window.kind).collect();
        assert_eq!(kinds, [QuotaWindowKind::Weekly]);

        set(&mut result, "/planTier", json!("unknown"));
        assert_eq!(plan_quota(&result).unwrap().plan, None);
    }

    /// A shape this code does not know gives no reading rather than a wrong one.
    #[test]
    fn an_unknown_shape_is_unreadable() {
        let mut no_budget = paid();
        set(&mut no_budget, "/providerQuotas/0/quotaId", json!("chat"));
        let mut not_a_list = paid();
        set(&mut not_a_list, "/providerQuotas", json!({}));
        let mut no_percentage = paid();
        set(
            &mut no_percentage,
            "/providerQuotas/0/budgetMetadata/remainingPercentage",
            json!(null),
        );
        let mut odd_limit = paid();
        odd_limit["snapshots"]["weekly"] = json!({"remaining": 3});
        let mut no_flag = free();
        no_flag.as_object_mut().unwrap().remove("isFreeUser");
        for result in [no_budget, not_a_list, no_percentage, odd_limit, no_flag] {
            assert_eq!(
                plan_quota(&result),
                Err(ReplyProblem::Unreadable),
                "{result}"
            );
        }
    }

    #[test]
    fn a_quota_session_is_created_only_for_the_named_login() {
        let scratch = ScratchDir::new("copilot-quota");
        let account = scratch.join("account");
        std::fs::create_dir(&account).unwrap();
        let state = account.join("config.json");
        let config = |login| {
            json!({"lastLoggedInUser":{"host":"https://github.com","login":login}}).to_string()
        };
        let original = config("octocat");
        std::fs::write(&state, &original).unwrap();
        let fixture = QUOTA.test_fixture();
        let env = answering_agent(&scratch, AgentId::COPILOT, fixture.reply);
        let read = || {
            run_probe(
                AgentId::COPILOT,
                &env,
                Some(&account),
                PATIENCE,
                &mut ProbeTrace::default(),
            )
        };
        let reading = read().unwrap();
        let [window] = reading.windows.as_slice() else {
            panic!("one window");
        };
        assert_eq!(reading.plan.as_deref(), Some("free"));
        assert_eq!(window.kind, QuotaWindowKind::CreditPeriod);
        assert_eq!(window.resets_at, Some(1796083200000));
        assert_eq!(window.window_minutes, Some(43200));
        assert_eq!(std::fs::read_to_string(&state).unwrap(), original);
        let actual = std::fs::read_to_string(scratch.join("input")).unwrap();
        assert!(actual.contains("session.create"));
        assert!(actual.contains("session.quota.refresh"));

        std::fs::write(&state, config("another-login")).unwrap();
        std::fs::write(scratch.join("input"), "").unwrap();
        let unavailable = read().unwrap_err();
        assert_eq!(unavailable.code, quota_unavailable_code::NOT_SIGNED_IN);
        let actual = std::fs::read_to_string(scratch.join("input")).unwrap();
        assert!(actual.contains("auth.getStatus"));
        assert!(!actual.contains("session.create"));
    }

    fn usage_limit(remaining: f64, reset: f64) -> Value {
        json!({
            "isUnlimitedEntitlement": false, "entitlementRequests": 100.0,
            "usedRequests": 100.0 - remaining, "usageAllowedWithExhaustedQuota": false,
            "overage": 0.0, "overageAllowedWithExhaustedQuota": false,
            "remainingPercentage": remaining, "resetDateEpochMs": reset, "hasQuota": true
        })
    }

    fn kinds_of(result: &Value) -> Vec<QuotaWindowKind> {
        plan_quota(result)
            .unwrap()
            .windows
            .iter()
            .map(|window| window.kind)
            .collect()
    }

    /// The Session and Weekly limits are the account's whatever the plan, the free one included.
    #[test]
    fn the_free_plan_reads_the_usage_limits_it_has() {
        let mut result = free();
        result["snapshots"]["session"] = usage_limit(80.0, 1796040000000.0);
        result["snapshots"]["weekly"] = usage_limit(50.0, 1796500000000.0);
        let reading = plan_quota(&result).unwrap();
        assert_eq!(reading.plan.as_deref(), Some("free"));
        let windows: Vec<_> = reading
            .windows
            .iter()
            .map(|window| (window.kind, window.used_percent))
            .collect();
        assert_eq!(
            windows,
            [
                (QuotaWindowKind::Session, 20.0),
                (QuotaWindowKind::Weekly, 50.0),
                (QuotaWindowKind::CreditPeriod, 0.5),
            ]
        );
    }

    /// A limit is unlimited by its entitlement alone, too.
    #[test]
    fn a_negative_entitlement_leaves_a_usage_limit_out() {
        let mut result = paid();
        result["snapshots"]["weekly"] = usage_limit(30.0, 1796500000000.0);
        result["snapshots"]["weekly"]["entitlementRequests"] = json!(-1.0);
        assert_eq!(kinds_of(&result), [QuotaWindowKind::CreditPeriod]);
        result["snapshots"]["session"] = usage_limit(30.0, 1796040000000.0);
        result["snapshots"]["session"]["entitlementRequests"] = json!(-1.0);
        assert_eq!(kinds_of(&result), [QuotaWindowKind::CreditPeriod]);
    }

    /// With the budget unlimited the usage limits stay, and with every window unlimited no
    /// quota is left to report.
    #[test]
    fn an_unlimited_budget_leaves_the_usage_limits_and_nothing_leaves_no_quota() {
        let mut result = paid();
        set(
            &mut result,
            "/providerQuotas/0/budgetMetadata/unlimited",
            json!(true),
        );
        result["snapshots"]["weekly"] = usage_limit(30.0, 1796500000000.0);
        assert_eq!(kinds_of(&result), [QuotaWindowKind::Weekly]);
        result["snapshots"]["weekly"]["isUnlimitedEntitlement"] = json!(true);
        assert_eq!(plan_quota(&result), Err(ReplyProblem::NoWindows));
    }

    /// Either permission to go on past the budget is enough to leave the used-up window out, and
    /// a budget still short of used up is read whatever they say.
    #[test]
    fn a_used_up_budget_the_plan_serves_past_is_left_out_by_either_permission() {
        for (usage, overage) in [(true, false), (false, true), (true, true)] {
            for remaining in [0.0, -5.0] {
                let mut result = paid();
                set(
                    &mut result,
                    "/providerQuotas/0/budgetMetadata/remainingPercentage",
                    json!(remaining),
                );
                set(
                    &mut result,
                    "/providerQuotas/0/budgetMetadata/usageAllowedWhenExhausted",
                    json!(usage),
                );
                set(
                    &mut result,
                    "/providerQuotas/0/budgetMetadata/overageAllowedWhenExhausted",
                    json!(overage),
                );
                assert_eq!(
                    plan_quota(&result),
                    Err(ReplyProblem::NoWindows),
                    "usage {usage}, overage {overage}, remaining {remaining}"
                );
            }
        }
        let mut result = paid();
        set(
            &mut result,
            "/providerQuotas/0/budgetMetadata/remainingPercentage",
            json!(1.0),
        );
        let reading = plan_quota(&result).unwrap();
        assert_eq!(reading.windows[0].used_percent, 99.0);
    }

    /// The usage limits stay when the plan budget is left out for being served past.
    #[test]
    fn the_usage_limits_stay_when_the_used_up_budget_is_left_out() {
        let mut result = paid();
        set(
            &mut result,
            "/providerQuotas/0/budgetMetadata/remainingPercentage",
            json!(0.0),
        );
        result["snapshots"]["session"] = usage_limit(75.0, 1796040000000.0);
        assert_eq!(kinds_of(&result), [QuotaWindowKind::Session]);
    }

    fn used_up_without_additional_usage(remaining: f64) -> Value {
        let mut result = paid();
        for flag in ["usageAllowedWhenExhausted", "overageAllowedWhenExhausted"] {
            set(
                &mut result,
                &format!("/providerQuotas/0/budgetMetadata/{flag}"),
                json!(false),
            );
        }
        set(
            &mut result,
            "/providerQuotas/0/budgetMetadata/remainingPercentage",
            json!(remaining),
        );
        result
    }

    /// A budget used up with no additional usage allowed reads as a full window.
    #[test]
    fn a_used_up_budget_with_no_additional_usage_is_a_full_window() {
        let reading = plan_quota(&used_up_without_additional_usage(0.0)).unwrap();
        assert_eq!(reading.windows[0].used_percent, 100.0);
    }

    /// A budget used up past nothing, with no additional usage allowed, counts as used up and
    /// carries the figure as the plan gives it (100 minus its remaining percentage), which the
    /// protocol passes on above 100 rather than clamping.
    #[test]
    fn a_budget_past_used_up_with_no_additional_usage_counts_as_used_up_unclamped() {
        let reading = plan_quota(&used_up_without_additional_usage(-5.0)).unwrap();
        let [window] = reading.windows.as_slice() else {
            panic!("one window");
        };
        assert_eq!(window.kind, QuotaWindowKind::CreditPeriod);
        assert_eq!(window.used_percent, 105.0);
        assert!(window.used_percent >= 100.0);
    }

    /// The monthly window is the calendar month that ends at the reset.
    #[test]
    fn the_budgets_period_is_the_calendar_month_ending_at_its_reset() {
        // 2026-12-01 ends November, 2026-03-01 February, 2026-02-01 January, 2028-03-01 a leap one.
        for (reset, days) in [
            (1796083200000.0, 30),
            (1772323200000.0, 28),
            (1769904000000.0, 31),
            (1835481600000.0, 29),
        ] {
            let mut result = paid();
            set(
                &mut result,
                "/providerQuotas/0/budgetMetadata/resetAtEpochMs",
                json!(reset),
            );
            let reading = plan_quota(&result).unwrap();
            assert_eq!(
                reading.windows[0].window_minutes,
                Some(days * 24 * 60),
                "{reset}"
            );
            assert_eq!(reading.windows[0].resets_at, Some(reset as i64));
        }
    }

    /// The plan is named by its tier, and an unknown tier is no name.
    #[test]
    fn an_unknown_plan_tier_is_no_plan_name() {
        let mut result = paid();
        set(&mut result, "/planTier", json!("unknown"));
        let reading = plan_quota(&result).unwrap();
        assert_eq!(reading.plan, None);
        assert_eq!(reading.windows.len(), 1);
    }

    /// A paid plan whose budget the reply does not give in a way this code knows has no reading.
    #[test]
    fn a_paid_plan_without_a_budget_it_can_read_is_unreadable() {
        let mut other_unit = paid();
        set(&mut other_unit, "/providerQuotas/0/unit", json!("tokens"));
        let mut no_quotas = paid();
        no_quotas.as_object_mut().unwrap().remove("providerQuotas");
        no_quotas["snapshots"] = json!({});
        let mut empty_quotas = paid();
        set(&mut empty_quotas, "/providerQuotas", json!([]));
        empty_quotas["snapshots"] = json!({});
        let mut no_session_figure = paid();
        no_session_figure["snapshots"]["session"] = json!({"resetDateEpochMs": 1796040000000.0});
        for result in [other_unit, no_quotas, empty_quotas, no_session_figure] {
            assert_eq!(
                plan_quota(&result),
                Err(ReplyProblem::Unreadable),
                "{result}"
            );
        }
    }

    /// An account that has a plan tier but nothing else is not one with no plan.
    #[test]
    fn only_the_reply_for_no_plan_at_all_reads_as_having_no_quota() {
        let known_tier = json!({"snapshots": {}, "isFreeUser": false, "planTier": "pro"});
        assert_eq!(plan_quota(&known_tier), Err(ReplyProblem::Unreadable));
        let unknown_with_quotas = json!({
            "snapshots": {}, "isFreeUser": false, "planTier": "unknown",
            "providerQuotas": [{"quotaId": "other", "unit": "x"}]
        });
        assert_eq!(
            plan_quota(&unknown_with_quotas),
            Err(ReplyProblem::Unreadable)
        );
        let unknown_empty = json!({
            "snapshots": {}, "isFreeUser": false, "planTier": "unknown", "providerQuotas": []
        });
        assert_eq!(plan_quota(&unknown_empty), Err(ReplyProblem::NoWindows));
    }
}
