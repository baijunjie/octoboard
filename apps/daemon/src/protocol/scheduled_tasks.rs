//! Scheduled tasks: a session Octoboard starts on a schedule, with a prompt as its opening task. The
//! record, its schedule and its launch settings, which the requests that create and change a task
//! carry too. See "Scheduled tasks" in `apps/daemon/PROTOCOL.md`.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::agents::AgentId;
use super::fields::present_option;

/// A scheduled task as the daemon stores it. A hub session of `workspace_id` is started when
/// `project_id` is null, else a project session of that project.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScheduledTask {
    pub id: String,
    pub workspace_id: String,
    pub project_id: Option<String>,
    /// What the session is started with, as the session dialog's New conversation offers it.
    pub launch: ScheduledTaskLaunch,
    /// The opening task the started session is handed; never blank, except for a task whose
    /// script's condition is [`ScriptCondition::Never`], which starts no session.
    pub prompt: String,
    pub schedule: Schedule,
    /// A disabled task does not run on its schedule.
    pub enabled: bool,
    /// Whether the session a run starts is archived once its first turn ends while it is not
    /// waiting on the user. Read at each run; a session that reports to a hub session is left
    /// to that session's own archiving on its `done` report, so this does nothing for it.
    pub auto_archive: bool,
    /// How old a missed occurrence may be, in hours, and still be made up by one catch-up run;
    /// one of [`CATCH_UP_HOURS`], 0 for a task that makes none up. Read at each pass of the
    /// scheduler.
    pub catch_up_hours: u32,
    /// What each run executes first, and by what of its result the run starts the session; null
    /// for a task whose runs start the session at once.
    pub script: Option<ScheduledTaskScript>,
    /// Whether a run's script is executing now. Not stored: the daemon's own knowledge, true from
    /// the moment a run starts its script until it ends, and told to every client by each
    /// `scheduled_task_upserted` at either moment. A run's session starting or working is not
    /// part of it: the client reads that from the sessions in `run_sessions`.
    pub script_running: bool,
    pub created_at: i64,
    pub updated_at: i64,
    /// When the task next runs on its schedule; null for a manual-only task, a one-off whose time
    /// has passed, or a disabled task.
    pub next_run_at: Option<i64>,
    /// When the task last ran; null until it first does.
    pub last_run_at: Option<i64>,
    /// The sessions its kept runs started (runs whose outcome is `started`), most recent run first,
    /// each once, leaving out a session the daemon no longer holds or that is archived. Not
    /// stored: read from the runs and the sessions each time the task is sent, so every
    /// `scheduled_task_upserted` that follows a recorded run carries the session that run started.
    /// A session archived or deleted after the task was sent may still be listed until the task is
    /// next sent.
    pub run_sessions: Vec<String>,
}

/// The script step of a scheduled task: what a run executes before it decides whether to start
/// the task's session. See "Scheduled tasks" in `apps/daemon/PROTOCOL.md`.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScheduledTaskScript {
    pub source: ScriptSource,
    /// What of the script's result starts the session.
    pub condition: ScriptCondition,
    /// How long the script may run before it is killed, in seconds, from
    /// [`SCRIPT_TIMEOUT_MIN_SECONDS`] to [`SCRIPT_TIMEOUT_MAX_SECONDS`]. A client names it; the
    /// agents' tools fill in [`DEFAULT_SCRIPT_TIMEOUT_SECONDS`] when a call leaves it out.
    pub timeout_seconds: u32,
}

/// The catch-up windows a task may be given, in hours: 0 (none), an hour, 6, 12 and 24 hours, 3
/// days and 7 days.
pub const CATCH_UP_HOURS: [u32; 7] = [0, 1, 6, 12, 24, 72, 168];

/// The shortest timeout a script may be given.
pub const SCRIPT_TIMEOUT_MIN_SECONDS: u32 = 1;
/// The longest timeout a script may be given: one day.
pub const SCRIPT_TIMEOUT_MAX_SECONDS: u32 = 24 * 60 * 60;
/// The timeout of a script whose tool call names none: ten minutes, which a client offers as the
/// default.
pub const DEFAULT_SCRIPT_TIMEOUT_SECONDS: u32 = 10 * 60;

/// What a script is.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ScriptSource {
    /// Script text, run by the user's login shell (PowerShell on Windows). Not blank.
    Inline { text: String },
    /// The executable file at `path`, run directly with `args` as its arguments. `path` is not
    /// blank.
    File {
        path: String,
        #[serde(default)]
        args: Vec<String>,
    },
}

/// What of a script's result makes a run start the task's session.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScriptCondition {
    /// Whatever the result.
    Always,
    /// The script exited with code 0.
    ExitCodeZero,
    /// The script exited with a code other than 0, or was ended by a signal.
    ExitCodeNonzero,
    /// The script ended and printed something other than whitespace to standard output.
    StdoutNotEmpty,
    /// Never: the run only executes the script.
    Never,
}

impl ScriptCondition {
    /// Whether the condition holds for a script that ended with `exit_code` (`None` when a signal
    /// ended it) and printed something other than whitespace to standard output, or not
    /// (`stdout_has_text`).
    pub fn holds(self, exit_code: Option<i32>, stdout_has_text: bool) -> bool {
        match self {
            Self::Always => true,
            Self::ExitCodeZero => exit_code == Some(0),
            Self::ExitCodeNonzero => exit_code != Some(0),
            Self::StdoutNotEmpty => stdout_has_text,
            Self::Never => false,
        }
    }
}

/// The launch settings of a scheduled task's session, with the rules `open_session` gives the same
/// fields: each is checked as `open_session` checks it when the task is saved, and read again at
/// every run.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ScheduledTaskLaunch {
    /// The started session's title; absent or blank names it as `open_session` does by default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub title: Option<String>,
    /// Absent, with no `account` either, leaves it to each run: the project's default agent, else
    /// the workspace's, or the next added agent when none of its accounts can be used. Absent beside
    /// an account, it is that account's agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub agent: Option<AgentId>,
    /// The account, by id. Absent leaves the choice to the project's reference, else the
    /// workspace's, at each run, or another account of the agent when that one cannot be used; an
    /// explicit `null` chooses the default account. A run keeps to the account named here.
    #[serde(
        default,
        deserialize_with = "present_option",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
    pub account: Option<Option<String>>,
    /// Absent inherits the project's (or workspace's) setting at each run; an explicit `null`
    /// leaves the choice to the agent; a value pins the model.
    #[serde(
        default,
        deserialize_with = "present_option",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
    pub model: Option<Option<String>>,
    /// The reasoning effort, with the rule of `model`.
    #[serde(
        default,
        deserialize_with = "present_option",
        skip_serializing_if = "Option::is_none"
    )]
    #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
    pub effort: Option<Option<String>>,
    /// The compatibility switches the session holds its own value for, by setting id; one left
    /// out follows the project's, else the workspace's, else the agent's value. Absent in a request
    /// holds none.
    #[serde(default)]
    pub compatibility: BTreeMap<String, bool>,
    /// The hub session a project task's session reports to; absent for none. Ignored for a
    /// workspace task.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub bound_to: Option<String>,
}

/// When a scheduled task runs, in the local time zone of the daemon's machine.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Schedule {
    /// Once, at the instant `run_at`.
    Once { run_at: i64 },
    /// Every hour, at `minute` past it (0 to 59).
    Hourly { minute: u8 },
    /// Every day, at `time`.
    Daily { time: TimeOfDay },
    /// Monday to Friday, at `time`.
    Weekdays { time: TimeOfDay },
    /// On each of `days`, at `time`; `days` is not empty.
    Weekly { time: TimeOfDay, days: Vec<Weekday> },
    /// On day `day` of every month (1 to 31), at `time`. A month without that day runs on its last
    /// day, so 31 is the last day of every month.
    Monthly { day: u8, time: TimeOfDay },
    /// On day `day` (1 to 31) of month `month` (1 to 12) every year, at `time`. A day the month
    /// never has is refused; 29 February runs on 28 February in a year that has no 29th.
    Yearly { month: u8, day: u8, time: TimeOfDay },
    /// Only when run by hand.
    Manual,
}

/// A wall-clock time of day: `hour` 0 to 23, `minute` 0 to 59.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TimeOfDay {
    pub hour: u8,
    pub minute: u8,
}

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Weekday {
    Monday,
    Tuesday,
    Wednesday,
    Thursday,
    Friday,
    Saturday,
    Sunday,
}

/// What a `session_request` for a scheduled task change asks for, in the event's `scheduled_task`
/// field. Every field is left out where the request does not carry it, so a client reads only
/// what is there; the text of the task's prompt is also the event's own `prompt`, since it is text
/// an agent wrote.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct ScheduledTaskAsked {
    /// The task an approval changes, enables, disables, deletes or runs; left out for a task to
    /// create.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub task: Option<String>,
    /// For a create, the launch settings the task would be saved with; for an update, present
    /// only when the call changes launch settings, and then the whole launch as it would be saved
    /// (the settings the call left out stay as the task holds them). Its `title` is the task's
    /// name.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub launch: Option<ScheduledTaskLaunch>,
    /// For a create, the prompt the task would be saved with, blank for a task whose script never
    /// starts a session; for an update, present only when the call changes the prompt, and then
    /// the prompt it would be saved with, blank where the call clears it. The text itself, where
    /// there is any, is also the event's `prompt`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub prompt: Option<String>,
    /// For a create, the schedule the task would be saved with; for an update, present only when
    /// the call changes the schedule.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub schedule: Option<Schedule>,
    /// For a create, whether the task would be saved on; for `set_scheduled_task_enabled`, what it
    /// is set to; left out otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub enabled: Option<bool>,
    /// For a create, whether the task would archive the sessions its runs start; for an update,
    /// present only when the call changes it; left out otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub auto_archive: Option<bool>,
    /// For a create, the catch-up window in hours the task would be saved with; for an update,
    /// present only when the call changes it; left out otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub catch_up_hours: Option<u32>,
    /// For a create of a task with a script, the script it would be saved with; for an update,
    /// present only when the call changes the script, and then the script it would be saved with,
    /// or null where the call clears it; left out otherwise. In full, with the text an agent
    /// wrote.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
    pub script: Option<Option<ScheduledTaskScript>>,
}

/// One run of a scheduled task: what started it and what came of it. The daemon keeps the last
/// [`SCHEDULED_TASK_RUNS_KEPT`] of each task, and drops them with the task.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ScheduledTaskRun {
    pub id: String,
    pub task_id: String,
    /// Delivery ownership at publication, absent on hosts without a push service.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub push_observation: Option<super::PushObservation>,
    /// When the run ended: its session was started, it failed, or its script's condition did not
    /// hold. After the script, for a task with one.
    pub ran_at: i64,
    /// The occurrence of the schedule the run stands for; null for `run_now`. A catch-up's is the
    /// missed occurrence it makes up for, earlier than `ran_at`.
    pub due_at: Option<i64>,
    pub trigger: ScheduledRunTrigger,
    pub outcome: ScheduledRunOutcome,
}

/// How many runs of each task the daemon keeps, the most recent ones.
pub const SCHEDULED_TASK_RUNS_KEPT: usize = 50;

/// What started a run.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ScheduledRunTrigger {
    /// The schedule came due while the daemon was running.
    Scheduled,
    /// An occurrence missed while the daemon was not running (or the machine was asleep), made up
    /// once.
    CatchUp,
    /// `run_scheduled_task`.
    RunNow,
}

/// What came of a run.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ScheduledRunOutcome {
    /// The session `session` was started and handed the prompt (and the script's result, for a
    /// task with a script). `started_independent` is true when the task names a hub session
    /// to report to that could not take sessions by then (archived, deleted or still starting),
    /// so the session was started reporting to none.
    Started {
        session: String,
        started_independent: bool,
        /// What the task's script came to; left out for a task without one.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        script: Option<ScriptOutcome>,
    },
    /// The task's script ended and its condition did not hold, so no session was started. Not a
    /// failure.
    ConditionNotMet { script: ScriptOutcome },
    /// No session was started: the refusal or launch failure, as an `error` reply would carry it
    /// (`code`, `params`, and `message`, its English account with the raw detail). A script that
    /// timed out or could not start fails the run with `script_timed_out` or
    /// `script_could_not_start`.
    Failed {
        code: String,
        params: super::Params,
        message: String,
        /// What the task's script came to, where it was executed; left out for a task without one
        /// and for a run that failed before the script was executed.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        script: Option<ScriptOutcome>,
    },
}

/// What a run's script came to. The tails are the last [`SCRIPT_OUTPUT_TAIL_BYTES`] bytes of each
/// stream (text, with any invalid UTF-8 replaced), cut at a character boundary.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScriptOutcome {
    pub end: ScriptEnd,
    pub stdout_tail: String,
    pub stderr_tail: String,
    /// Whether the script wrote more to standard output than `stdout_tail` holds.
    pub stdout_cut: bool,
    /// Whether the script wrote more to standard error than `stderr_tail` holds.
    pub stderr_cut: bool,
    /// Whether the task's condition held for the script's result; false for a script that timed
    /// out or could not start.
    pub condition_held: bool,
}

/// How many bytes of each of a script's output streams a run keeps.
pub const SCRIPT_OUTPUT_TAIL_BYTES: usize = 16 * 1024;

/// How a script ended.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ScriptEnd {
    /// It ended by itself; `code` is null when a signal ended it.
    Exited { code: Option<i32> },
    /// It was still running when its timeout passed and was killed.
    TimedOut,
    /// It could not be started: the English account of why, with the system's own wording.
    CouldNotStart { message: String },
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{Params, RequestBody};
    use serde_json::json;

    /// Every kind of schedule has the wire shape the clients write: its kind tag, and the fields that
    /// kind needs, with the days named in lower case.
    #[test]
    fn each_schedule_has_its_wire_shape() {
        let cases = [
            (
                Schedule::Once {
                    run_at: 1_800_000_000_000,
                },
                json!({"kind": "once", "run_at": 1_800_000_000_000_i64}),
            ),
            (
                Schedule::Hourly { minute: 15 },
                json!({"kind": "hourly", "minute": 15}),
            ),
            (
                Schedule::Daily {
                    time: TimeOfDay { hour: 9, minute: 5 },
                },
                json!({"kind": "daily", "time": {"hour": 9, "minute": 5}}),
            ),
            (
                Schedule::Weekdays {
                    time: TimeOfDay {
                        hour: 18,
                        minute: 0,
                    },
                },
                json!({"kind": "weekdays", "time": {"hour": 18, "minute": 0}}),
            ),
            (
                Schedule::Weekly {
                    time: TimeOfDay {
                        hour: 7,
                        minute: 30,
                    },
                    days: vec![Weekday::Monday, Weekday::Sunday],
                },
                json!({"kind": "weekly", "time": {"hour": 7, "minute": 30}, "days": ["monday", "sunday"]}),
            ),
            (
                Schedule::Monthly {
                    day: 31,
                    time: TimeOfDay { hour: 9, minute: 0 },
                },
                json!({"kind": "monthly", "day": 31, "time": {"hour": 9, "minute": 0}}),
            ),
            (
                Schedule::Yearly {
                    month: 3,
                    day: 15,
                    time: TimeOfDay { hour: 9, minute: 0 },
                },
                json!({"kind": "yearly", "month": 3, "day": 15, "time": {"hour": 9, "minute": 0}}),
            ),
            (Schedule::Manual, json!({"kind": "manual"})),
        ];
        for (schedule, wire) in cases {
            assert_eq!(
                serde_json::to_value(&schedule).unwrap(),
                wire,
                "{schedule:?}"
            );
            assert_eq!(serde_json::from_value::<Schedule>(wire).unwrap(), schedule);
        }
    }

    /// The days of the week sort in week order, Monday first, which the daemon stores a weekly
    /// schedule's days by.
    #[test]
    fn the_days_of_the_week_sort_monday_first() {
        let mut days = vec![
            Weekday::Sunday,
            Weekday::Wednesday,
            Weekday::Monday,
            Weekday::Saturday,
        ];
        days.sort();
        assert_eq!(
            days,
            [
                Weekday::Monday,
                Weekday::Wednesday,
                Weekday::Saturday,
                Weekday::Sunday
            ]
        );
    }

    /// A launch setting left out, set to `null` and set to a value are three different things on
    /// the wire, and each is written back as it was read.
    #[test]
    fn a_launch_tells_an_absent_setting_from_a_null_one() {
        let absent: ScheduledTaskLaunch = serde_json::from_value(json!({})).unwrap();
        assert_eq!(absent, ScheduledTaskLaunch::default());
        assert_eq!(
            serde_json::to_value(&absent).unwrap(),
            json!({"compatibility": {}})
        );

        let wire = json!({
            "title": "Nightly",
            "agent": "claude",
            "account": null,
            "model": "opus",
            "effort": null,
            "compatibility": {"skip_permissions": true},
            "bound_to": "hub",
        });
        let launch: ScheduledTaskLaunch = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(launch.title.as_deref(), Some("Nightly"));
        assert_eq!(launch.agent, Some(AgentId::CLAUDE));
        assert_eq!(launch.account, Some(None));
        assert_eq!(launch.model, Some(Some("opus".to_string())));
        assert_eq!(launch.effort, Some(None));
        assert_eq!(
            launch.compatibility,
            [("skip_permissions".to_string(), true)].into()
        );
        assert_eq!(launch.bound_to.as_deref(), Some("hub"));
        assert_eq!(serde_json::to_value(&launch).unwrap(), wire);

        let named: ScheduledTaskLaunch =
            serde_json::from_value(json!({"account": "work"})).unwrap();
        assert_eq!(named.account, Some(Some("work".to_string())));
    }

    /// The requests of the operations read what a client sends: a create without a project or
    /// launch settings, and an update that names only what it changes.
    #[test]
    fn the_requests_read_what_a_client_sends() {
        let create: RequestBody = serde_json::from_value(json!({
            "type": "create_scheduled_task",
            "workspace_id": "c-1",
            "prompt": "Check the build",
            "schedule": {"kind": "manual"},
        }))
        .unwrap();
        assert!(matches!(
            create,
            RequestBody::CreateScheduledTask { workspace_id, project_id: None, launch: None, prompt, schedule: Schedule::Manual, enabled: true, auto_archive: false, catch_up_hours: 0, script: None }
                if workspace_id == "c-1" && prompt == "Check the build"
        ));

        let update: RequestBody = serde_json::from_value(json!({
            "type": "update_scheduled_task",
            "task": "t-1",
            "prompt": "Another",
        }))
        .unwrap();
        assert!(matches!(
            update,
            RequestBody::UpdateScheduledTask { task, workspace_id: None, project_id: None, launch: None, prompt: Some(prompt), schedule: None, auto_archive: None, catch_up_hours: None, script: None }
                if task == "t-1" && prompt == "Another"
        ));

        let enabled: RequestBody = serde_json::from_value(
            json!({"type": "set_scheduled_task_enabled", "task": "t-1", "enabled": false}),
        )
        .unwrap();
        assert!(matches!(
            enabled,
            RequestBody::SetScheduledTaskEnabled { enabled: false, .. }
        ));
        for kind in [
            "delete_scheduled_task",
            "run_scheduled_task",
            "list_scheduled_task_runs",
        ] {
            serde_json::from_value::<RequestBody>(json!({"type": kind, "task": "t-1"})).unwrap();
        }
        serde_json::from_value::<RequestBody>(json!({"type": "list_scheduled_tasks"})).unwrap();
    }

    /// The requests carry the catch-up window as sent: a create without one reads 0, an update
    /// without one reads none, and a window sent is read as it is (whether it is allowed is the
    /// daemon's to refuse, not the wire's); a task's wire form and an approval's carry it.
    #[test]
    fn the_catch_up_window_is_read_from_the_requests_and_written_to_the_wire() {
        let created = |extra: serde_json::Value| {
            let mut request = json!({
                "type": "create_scheduled_task",
                "workspace_id": "c-1",
                "prompt": "Check the build",
                "schedule": {"kind": "manual"},
            });
            request
                .as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            match serde_json::from_value::<RequestBody>(request).unwrap() {
                RequestBody::CreateScheduledTask { catch_up_hours, .. } => catch_up_hours,
                other => panic!("not a create: {other:?}"),
            }
        };
        assert_eq!(created(json!({})), 0);
        assert_eq!(created(json!({"catch_up_hours": 72})), 72);
        assert_eq!(created(json!({"catch_up_hours": 5})), 5);

        let updated = |extra: serde_json::Value| {
            let mut request = json!({"type": "update_scheduled_task", "task": "t-1"});
            request
                .as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            match serde_json::from_value::<RequestBody>(request).unwrap() {
                RequestBody::UpdateScheduledTask { catch_up_hours, .. } => catch_up_hours,
                other => panic!("not an update: {other:?}"),
            }
        };
        assert_eq!(updated(json!({})), None);
        assert_eq!(updated(json!({"catch_up_hours": 0})), Some(0));
        assert_eq!(updated(json!({"catch_up_hours": 168})), Some(168));

        for wrong in [json!(-1), json!("6"), json!(1.5)] {
            assert!(serde_json::from_value::<RequestBody>(json!({
                "type": "create_scheduled_task",
                "workspace_id": "c-1",
                "prompt": "x",
                "schedule": {"kind": "manual"},
                "catch_up_hours": wrong,
            }))
            .is_err());
        }

        let asked = |catch_up_hours| {
            serde_json::to_value(ScheduledTaskAsked {
                catch_up_hours,
                ..Default::default()
            })
            .unwrap()
        };
        assert_eq!(asked(Some(24)), json!({"catch_up_hours": 24}));
        assert_eq!(asked(Some(0)), json!({"catch_up_hours": 0}));
        assert_eq!(asked(None), json!({}));
    }

    /// The catch-up windows a task may be given.
    #[test]
    fn the_catch_up_windows_are_off_and_an_hour_to_a_week() {
        assert_eq!(CATCH_UP_HOURS, [0, 1, 6, 12, 24, 72, 168]);
    }

    /// An update's `project_id` tells a missing key (leave the project) from `null` (make a workspace
    /// task) from a project id, and a create can be asked to start disabled.
    #[test]
    fn an_updates_project_id_is_tri_state_and_a_create_can_start_disabled() {
        let project_id = |wire: serde_json::Value| {
            let mut request = json!({"type": "update_scheduled_task", "task": "t-1"});
            request
                .as_object_mut()
                .unwrap()
                .extend(wire.as_object().unwrap().clone());
            match serde_json::from_value::<RequestBody>(request).unwrap() {
                RequestBody::UpdateScheduledTask { project_id, .. } => project_id,
                other => panic!("not an update: {other:?}"),
            }
        };
        assert_eq!(project_id(json!({})), None);
        assert_eq!(project_id(json!({"project_id": null})), Some(None));
        assert_eq!(
            project_id(json!({"project_id": "p-1"})),
            Some(Some("p-1".to_string()))
        );

        let create: RequestBody = serde_json::from_value(json!({
            "type": "create_scheduled_task",
            "workspace_id": "c-1",
            "prompt": "Check the build",
            "schedule": {"kind": "manual"},
            "enabled": false,
        }))
        .unwrap();
        assert!(matches!(
            create,
            RequestBody::CreateScheduledTask { enabled: false, .. }
        ));
    }

    /// A run is written with its trigger and outcome tagged as the clients read them.
    #[test]
    fn a_run_has_its_wire_shape() {
        let started = ScheduledTaskRun {
            push_observation: None,
            id: "r-1".to_string(),
            task_id: "t-1".to_string(),
            ran_at: 20,
            due_at: Some(10),
            trigger: ScheduledRunTrigger::CatchUp,
            outcome: ScheduledRunOutcome::Started {
                session: "s-1".to_string(),
                started_independent: true,
                script: None,
            },
        };
        assert_eq!(
            serde_json::to_value(&started).unwrap(),
            json!({
                "id": "r-1", "task_id": "t-1", "ran_at": 20, "due_at": 10, "trigger": "catch_up",
                "outcome": {"kind": "started", "session": "s-1", "started_independent": true},
            })
        );
        let failed = ScheduledTaskRun {
            due_at: None,
            trigger: ScheduledRunTrigger::RunNow,
            outcome: ScheduledRunOutcome::Failed {
                code: "account_disabled".to_string(),
                params: Params::from([("account".to_string(), "Work".to_string())]),
                message: "The account is disabled".to_string(),
                script: None,
            },
            ..started
        };
        assert_eq!(
            serde_json::to_value(&failed).unwrap(),
            json!({
                "id": "r-1", "task_id": "t-1", "ran_at": 20, "due_at": null, "trigger": "run_now",
                "outcome": {"kind": "failed", "code": "account_disabled", "params": {"account": "Work"}, "message": "The account is disabled"},
            })
        );
        assert_eq!(json!(ScheduledRunTrigger::Scheduled), json!("scheduled"));
    }

    /// A script step has the wire shape the clients write, each source form and condition by name.
    #[test]
    fn a_script_step_has_its_wire_shape() {
        let inline: ScheduledTaskScript = serde_json::from_value(json!({
            "source": {"kind": "inline", "text": "make check"},
            "condition": "stdout_not_empty",
            "timeout_seconds": 600,
        }))
        .unwrap();
        assert_eq!(
            inline,
            ScheduledTaskScript {
                source: ScriptSource::Inline {
                    text: "make check".to_string()
                },
                condition: ScriptCondition::StdoutNotEmpty,
                timeout_seconds: DEFAULT_SCRIPT_TIMEOUT_SECONDS,
            }
        );
        assert_eq!(DEFAULT_SCRIPT_TIMEOUT_SECONDS, 600);
        assert_eq!(
            serde_json::to_value(&inline).unwrap(),
            json!({
                "source": {"kind": "inline", "text": "make check"},
                "condition": "stdout_not_empty",
                "timeout_seconds": 600,
            })
        );
        let file = json!({
            "source": {"kind": "file", "path": "/usr/bin/check", "args": ["-a", "b c"]},
            "condition": "exit_code_nonzero",
            "timeout_seconds": 5,
        });
        assert_eq!(
            serde_json::to_value(
                serde_json::from_value::<ScheduledTaskScript>(file.clone()).unwrap()
            )
            .unwrap(),
            file
        );
        let no_args: ScheduledTaskScript = serde_json::from_value(json!({
            "source": {"kind": "file", "path": "/x"},
            "condition": "never",
            "timeout_seconds": 5,
        }))
        .unwrap();
        assert_eq!(
            no_args.source,
            ScriptSource::File {
                path: "/x".to_string(),
                args: vec![]
            }
        );
        for name in [
            "always",
            "exit_code_zero",
            "exit_code_nonzero",
            "stdout_not_empty",
            "never",
        ] {
            serde_json::from_value::<ScriptCondition>(json!(name)).unwrap();
        }
        assert!(serde_json::from_value::<ScriptCondition>(json!("sometimes")).is_err());
    }

    /// Each condition holds for the results it names: a signal-ended script has no exit code, so it
    /// is not zero.
    #[test]
    fn a_condition_holds_for_the_result_it_names() {
        use ScriptCondition::*;
        let cases = [
            (Always, Some(0), false, true),
            (Always, None, false, true),
            (ExitCodeZero, Some(0), false, true),
            (ExitCodeZero, Some(1), true, false),
            (ExitCodeZero, None, true, false),
            (ExitCodeNonzero, Some(0), true, false),
            (ExitCodeNonzero, Some(-1), false, true),
            (ExitCodeNonzero, None, false, true),
            (StdoutNotEmpty, Some(0), true, true),
            (StdoutNotEmpty, Some(1), false, false),
            (Never, Some(0), true, false),
            (Never, Some(1), true, false),
        ];
        for (condition, code, text, holds) in cases {
            assert_eq!(
                condition.holds(code, text),
                holds,
                "{condition:?} {code:?} {text}"
            );
        }
    }

    /// An update's `script` tells a missing key (leave it) from `null` (remove it) from a script,
    /// and a create's script is optional.
    #[test]
    fn an_updates_script_is_tri_state() {
        let script = |wire: serde_json::Value| {
            let mut request = json!({"type": "update_scheduled_task", "task": "t-1"});
            request
                .as_object_mut()
                .unwrap()
                .extend(wire.as_object().unwrap().clone());
            match serde_json::from_value::<RequestBody>(request).unwrap() {
                RequestBody::UpdateScheduledTask { script, .. } => script,
                other => panic!("not an update: {other:?}"),
            }
        };
        assert_eq!(script(json!({})), None);
        assert_eq!(script(json!({"script": null})), Some(None));
        let given = script(json!({"script": {
            "source": {"kind": "inline", "text": "true"}, "condition": "always",
            "timeout_seconds": 5,
        }}));
        assert!(matches!(given, Some(Some(_))));

        let create: RequestBody = serde_json::from_value(json!({
            "type": "create_scheduled_task",
            "workspace_id": "c-1",
            "prompt": "",
            "schedule": {"kind": "manual"},
            "script": {"source": {"kind": "inline", "text": "true"}, "condition": "never", "timeout_seconds": 5},
        }))
        .unwrap();
        assert!(matches!(
            create,
            RequestBody::CreateScheduledTask {
                script: Some(_),
                ..
            }
        ));
    }

    /// The outcomes that carry a script's result are written as the clients read them, and a
    /// started or failed run without a script leaves the key out.
    #[test]
    fn a_runs_script_outcome_has_its_wire_shape() {
        let script = |end: ScriptEnd| ScriptOutcome {
            end,
            stdout_tail: "out".to_string(),
            stderr_tail: String::new(),
            stdout_cut: false,
            stderr_cut: true,
            condition_held: false,
        };
        let run = |outcome| ScheduledTaskRun {
            push_observation: None,
            id: "r-1".to_string(),
            task_id: "t-1".to_string(),
            ran_at: 20,
            due_at: None,
            trigger: ScheduledRunTrigger::Scheduled,
            outcome,
        };
        let not_met = serde_json::to_value(run(ScheduledRunOutcome::ConditionNotMet {
            script: script(ScriptEnd::Exited { code: Some(0) }),
        }))
        .unwrap();
        assert_eq!(
            not_met["outcome"],
            json!({
                "kind": "condition_not_met",
                "script": {
                    "end": {"kind": "exited", "code": 0},
                    "stdout_tail": "out", "stderr_tail": "", "stdout_cut": false,
                    "stderr_cut": true, "condition_held": false,
                },
            })
        );
        let ends = [
            (
                ScriptEnd::Exited { code: None },
                json!({"kind": "exited", "code": null}),
            ),
            (ScriptEnd::TimedOut, json!({"kind": "timed_out"})),
            (
                ScriptEnd::CouldNotStart {
                    message: "no such file".to_string(),
                },
                json!({"kind": "could_not_start", "message": "no such file"}),
            ),
        ];
        for (end, wire) in ends {
            let failed = serde_json::to_value(run(ScheduledRunOutcome::Failed {
                code: "script_timed_out".to_string(),
                params: Params::new(),
                message: String::new(),
                script: Some(script(end)),
            }))
            .unwrap();
            assert_eq!(failed["outcome"]["script"]["end"], wire);
        }
        let started = serde_json::to_value(run(ScheduledRunOutcome::Started {
            session: "s-1".to_string(),
            started_independent: false,
            script: Some(script(ScriptEnd::TimedOut)),
        }))
        .unwrap();
        assert!(started["outcome"]["script"].is_object());
    }
}
