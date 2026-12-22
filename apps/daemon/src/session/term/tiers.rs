//! The tier decision of a launch (`docs/architecture.md`, "Terminal-first design decisions"): which
//! of the enhanced, reduced and bare launches a request is planned as, and what the user is told
//! of it, apart from the spawn ([`plan_launch`]); and the conversation id a launch records for its
//! session ([`recorded_conversation`]).

use std::ffi::{OsStr, OsString};

use anyhow::{Context, Result};

use crate::adapter::{self, AgentProvider, EarlyExit, LaunchPlan, LaunchSpec, LaunchTier};
use crate::platform::shell::ResolvedBinary;
use crate::protocol::{nested_params, notice_code, AgentId, Notice};

/// What a launch is planned as ([`plan_launch`]).
pub(crate) struct PlannedLaunch {
    pub tier: LaunchTier,
    pub plan: LaunchPlan,
    /// What the user is told of a launch that fell to the bare tier: that the enhanced launch
    /// could not be prepared, and why.
    pub notice: Option<Notice>,
    /// What the provider's check of every launch found to tell, whatever the tier
    /// ([`AgentProvider::check_launch`]).
    pub checked: Vec<Notice>,
}

/// Plans a launch of `agent` through `provider` for `spec` at the highest tier it may use
/// (`highest`), apart from the spawn: what stops every launch is asked first, each a refusal (the
/// pinned directory gone on a resume, the provider's [`AgentProvider::check_launch`], a pinned
/// directory the agent's variable cannot name), the provider's check also giving what it found to
/// tell, which every tier tells; then the provider's plan, where the enhanced tier may be used and
/// what the launch prepared for its helpers (`prepared`, the scratch directory,
/// the key file, the hook script and the program that carries the enhanced arguments) is in
/// place, and where the terminal can start the agent's `program` with the plan's arguments
/// ([`carried`]); and on any failure there, the provider's bare plan with the account's directory
/// exported through the layout, and a standing `launch_enhancements_unavailable` nesting the
/// failure. A plan's error never refuses.
///
/// A launch held at the reduced tier after an early exit (`early_exit`) asks the provider's
/// [`AgentProvider::reduced_plan`] instead, and is bare where it gives none or one the terminal
/// cannot start. A bare launch that follows an early exit tells the user so with a standing
/// `launch_retried_plain`, unless its reduced plan could not be started, which it tells with
/// `launch_enhancements_unavailable` instead.
pub(crate) fn plan_launch(
    agent: AgentId,
    provider: &dyn AgentProvider,
    spec: &LaunchSpec<'_>,
    program: &ResolvedBinary,
    highest: LaunchTier,
    early_exit: Option<&EarlyExit>,
    prepared: Result<()>,
) -> Result<PlannedLaunch> {
    adapter::pinned_config_dir(spec, agent)?;
    let checked = provider.check_launch(spec)?;
    let pinned = adapter::pinned_config_dir_export(spec, agent)?;
    let failure = match highest {
        LaunchTier::Enhanced => match prepared
            .and_then(|()| provider.plan(spec))
            .and_then(|plan| carried(program, plan))
        {
            Ok(plan) => {
                return Ok(PlannedLaunch {
                    tier: LaunchTier::Enhanced,
                    plan,
                    notice: None,
                    checked,
                })
            }
            Err(err) => Some(err),
        },
        // What the reduced plan leaves out is the provider's to say, and the plan carries its own
        // notice of it.
        LaunchTier::Reduced => match prepared {
            Ok(()) => match early_exit
                .and_then(|exit| provider.reduced_plan(spec, exit))
                .map(|plan| carried(program, plan))
            {
                Some(Ok(plan)) => {
                    return Ok(PlannedLaunch {
                        tier: LaunchTier::Reduced,
                        plan,
                        notice: None,
                        checked,
                    })
                }
                Some(Err(err)) => Some(err),
                None => None,
            },
            Err(err) => Some(err),
        },
        LaunchTier::Bare => None,
    };
    if let Some(err) = &failure {
        tracing::warn!(
            session = %spec.session_id,
            error = %format!("{err:#}"),
            "the enhanced launch could not be prepared; starting the agent bare"
        );
    }
    let bare = provider.bare_plan(spec);
    let mut plan = bare.into_launch_plan();
    plan.env.extend(pinned);
    let notice = match (failure, early_exit) {
        (Some(err), _) => Some(enhancements_unavailable(agent, &err)),
        (None, Some(exit)) => Some(retried_plain(agent, exit)),
        (None, None) => None,
    };
    Ok(PlannedLaunch {
        tier: LaunchTier::Bare,
        plan,
        notice,
        checked,
    })
}

/// `plan`, where the terminal can start `program` with its arguments after the program's own
/// leading ones (`crate::platform::term::carries`); else why not, which drops the launch to the
/// bare plan. A script shim's interpreter cannot take every argument Octoboard's additions pass (a
/// role text holds line breaks, and can outgrow `cmd`'s command) on Windows, where the agent's own
/// program ahead of the shim on the `PATH` would take them.
fn carried(program: &ResolvedBinary, plan: LaunchPlan) -> Result<LaunchPlan> {
    let args: Vec<&OsStr> = program
        .leading_args
        .iter()
        .map(OsString::as_os_str)
        .chain(plan.args.iter().map(OsStr::new))
        .collect();
    crate::platform::term::carries(&program.program, &args).with_context(|| {
        format!(
            "the terminal cannot start `{}` with the arguments of the app's additions; with the \
             agent's own program ahead of it on the PATH, it could",
            program.program.display()
        )
    })?;
    Ok(plan)
}

/// The standing notice that `agent`'s CLI exited as it started (`exit`), so it was started again
/// bare.
pub(crate) fn retried_plain(agent: AgentId, exit: &EarlyExit) -> Notice {
    Notice::new(
        notice_code::LAUNCH_RETRIED_PLAIN,
        format!(
            "{} exited right as it started, so it was started again without the app's \
             additions, as it runs in a plain terminal. It wrote:\n{}",
            agent.label(),
            exit.output
        ),
        &[("agent", agent.label()), ("detail", &exit.output)],
    )
    .standing()
}

/// The conversation id a launch records for its session: the one it resumes, or the one it gave a
/// provider that preallocates the id of a new conversation (`preallocates`, `new`). A bare launch
/// of a new conversation gave the CLI no id, so none is recorded: a later resume must not ask for
/// a conversation that never existed.
pub(super) fn recorded_conversation(
    resume: Option<String>,
    preallocates: bool,
    tier: LaunchTier,
    new: String,
) -> Option<String> {
    match resume {
        Some(id) => Some(id),
        None if preallocates && tier.integrated() => Some(new),
        None => None,
    }
}

/// The standing notice that `agent`'s enhanced launch could not be prepared, so it started bare,
/// nesting the failure `err` as `launch_failed` does.
fn enhancements_unavailable(agent: AgentId, err: &anyhow::Error) -> Notice {
    let (params, reason) = nested_params(err, &[("agent", agent.label())]);
    Notice {
        code: notice_code::LAUNCH_ENHANCEMENTS_UNAVAILABLE,
        message: format!(
            "The app's additions to {} could not be prepared, so it started as it does in a \
             plain terminal: {reason}",
            agent.label()
        ),
        params,
        standing: true,
        skipped: Vec::new(),
    }
}

#[cfg(test)]
mod tests;
