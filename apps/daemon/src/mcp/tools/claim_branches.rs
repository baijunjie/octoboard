//! The tool with which a project session asks the user to make it the responsible session of
//! branches that have none, `claim_branches`: a branch made in the user's own terminal, say, which
//! no session's git reported creating and which `transfer_branches` therefore cannot move.
//!
//! What is here is the caller's side: reading the arguments and refusing before the user is asked
//! whatever the approval could never carry out. The asking, the waiting and what an approval does
//! are `crate::session_request`'s, shared with `request_resume_session`; the records are
//! `crate::branch_origin::claim`'s.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;

use anyhow::{anyhow, bail, Result};
use serde_json::{Map, Value};

use crate::branch_origin::claim::{self, BranchClaim, Unclaimable};
use crate::branch_origin::transfer::{branch_name, named_branches};
use crate::git::repo_files::repository_of;
use crate::messaging::naming::named_session;
use crate::protocol::Session;
use crate::session_request::{self, Action};
use crate::session_tools::catalogue::qualified_tool_name;
use crate::state::AppState;
use crate::wire_path;

use super::transfer::branch_names;
use crate::mcp::lookup::own_project;

/// Asks the user to make the caller the responsible session of `branches`, and waits for the
/// answer; see `crate::session_request`.
pub(in crate::mcp) async fn claim_branches(
    state: &Arc<AppState>,
    caller: &Session,
    arguments: &Map<String, Value>,
) -> Result<Value> {
    let claim = plan(state, caller, arguments).await?;
    // Read once, as `request_resume_session` reads its own setting: the call acts on it.
    let automatic = state.store.auto_approve_branch_claims()?;
    session_request::ask_to_approve(
        state,
        caller,
        Action::ClaimBranches {
            claim: Box::new(claim),
        },
        automatic,
        session_request::ANSWER_TIME_LIMIT,
    )
    .await
}

/// What approving the call would claim, settled from its arguments, or the reason it can never be
/// carried out: every branch has to be claimable now, and a target branch has to be a local branch
/// other than the one it is the target of.
async fn plan(
    state: &Arc<AppState>,
    caller: &Session,
    arguments: &Map<String, Value>,
) -> Result<BranchClaim> {
    let branches = branch_names(arguments, "branches")?
        .ok_or_else(|| anyhow!("`branches` is required and must name at least one branch"))?;
    let targets = target_branches(arguments, &branches)?;
    let project = own_project(state, caller, None, "claim branches of")?;

    let (repository, refusals) = {
        let state = state.clone();
        let path = project.path.clone();
        let (branches, wanted) = (branches.clone(), targets.clone());
        tokio::task::spawn_blocking(move || {
            let Some(repository) = repository_of(Path::new(&path)) else {
                return Ok(None);
            };
            let wanted: Vec<String> = wanted.into_values().collect();
            let refusals = claim::first_refusals(&state, &repository, &branches, &wanted)?;
            Ok::<_, anyhow::Error>(Some((repository, refusals)))
        })
        .await??
        .ok_or_else(|| {
            anyhow!(
                "the project `{}` (\"{}\") is not in a git repository, so there is no branch to \
                 claim there",
                project.id,
                project.name
            )
        })?
    };
    let place = format!(
        "in the repository of the project `{}` (\"{}\")",
        project.id, project.name
    );
    if let Some((branch, why)) = refusals.unclaimable {
        let named = named_branches(&[branch]);
        bail!(
            "{}",
            match why {
                Unclaimable::NoBranch => format!("{named} is not a local branch {place}"),
                Unclaimable::NoReflog => format!(
                    "{named} cannot be claimed: its reflog does not begin with its creation, so \
                     there is no record of when and at what commit it was made to keep"
                ),
                Unclaimable::Held(holder) => held_refusal(state, caller, &named, &holder),
            }
        );
    }
    if let Some(target) = refusals.missing_target {
        bail!(
            "the target branch {} is not a local branch {place}",
            named_branches(&[target])
        );
    }
    Ok(BranchClaim {
        repository,
        branches,
        targets,
    })
}

/// Why `branch` (already named) cannot be claimed because `holder`, a session that exists, is
/// responsible for it, worded by how the caller stands to the holder, as `transfer_branches` words
/// its own refusal: the caller's own branch needs no claim, a session of the caller's can give it
/// up, the caller's own owner or a session that shares its owner can be asked to have its owner
/// move it, and any other holder's can be moved only by that session's owner, between its own
/// sessions, so it is the user's to decide.
fn held_refusal(state: &Arc<AppState>, caller: &Session, branch: &str, holder: &Session) -> String {
    if holder.id == caller.id {
        return format!(
            "{branch} is already a branch you are responsible for: there is nothing to claim"
        );
    }
    let transfer = qualified_tool_name(caller.agent, "transfer_branches");
    let owner = holder
        .bound_to
        .as_deref()
        .and_then(|id| state.store.get_session(id).ok().flatten());
    if holder.bound_to.as_deref() == Some(&caller.id) {
        return format!(
            "{branch} cannot be claimed: {} is responsible for it, and it is a session of yours. \
             Move it to yourself with `{transfer}` (`from` that session) instead",
            named_session(holder),
        );
    }
    if caller.bound_to.as_deref() == Some(&holder.id) {
        return format!(
            "{branch} cannot be claimed: {} is responsible for it, and it is your owner. Ask it to \
             move the branch to you with `{transfer}`",
            named_session(holder),
        );
    }
    if holder.bound_to.is_some() && holder.bound_to == caller.bound_to {
        let shared = owner
            .as_ref()
            .map_or_else(|| "your owner".to_string(), named_session);
        return format!(
            "{branch} cannot be claimed: {} is responsible for it, and it shares your owner. Ask \
             {shared} to move the branch to you with `{transfer}`",
            named_session(holder),
        );
    }
    let who = match &owner {
        Some(owner) => format!(
            "{} is responsible for it and reports to {}, which can move it only between its own \
             sessions",
            named_session(holder),
            named_session(owner)
        ),
        None => format!(
            "{} is responsible for it and can move it only to one of its own sessions",
            named_session(holder)
        ),
    };
    format!(
        "{branch} cannot be claimed: {who}. You cannot move a branch a session of someone else \
         holds: ask the user to decide what is to become of it",
    )
}

/// The `target_branches` argument, a claimed branch to the local branch it will be merged into,
/// both as wire paths. A name that is not among `branches`, a blank target and a branch that is its
/// own target are refused.
fn target_branches(
    arguments: &Map<String, Value>,
    branches: &[String],
) -> Result<HashMap<String, String>> {
    let mut targets = HashMap::new();
    let Some(given) = arguments
        .get("target_branches")
        .filter(|value| !value.is_null())
    else {
        return Ok(targets);
    };
    let Some(given) = given.as_object() else {
        bail!("`target_branches` must be an object mapping a claimed branch to its target branch");
    };
    for (name, target) in given {
        let branch = wire_path::encode(name.trim().as_bytes());
        if !branches.contains(&branch) {
            bail!(
                "`target_branches` names `{}`, which is not one of the `branches` being claimed",
                name.trim()
            );
        }
        let target = target
            .as_str()
            .map(str::trim)
            .filter(|target| !target.is_empty())
            .ok_or_else(|| {
                anyhow!(
                    "the target branch of `{}` must be a branch name, not blank",
                    name.trim()
                )
            })?;
        let target = wire_path::encode(target.as_bytes());
        if target == branch {
            bail!("`{}` cannot be its own target branch", branch_name(&branch));
        }
        targets.insert(branch, target);
    }
    Ok(targets)
}

#[cfg(test)]
mod tests {
    use crate::branch_origin::repo_key;
    use crate::git::repo_files::repository_of;
    use crate::mcp::dispatch::call;
    use crate::mcp::test_support::{arguments, wait_for_request, RepoState};
    use crate::protocol::{Event, SessionStatus};
    use crate::session_request::{self, Edits};
    use crate::test_support::{git, running, PATIENCE};
    use serde_json::{json, Value};

    /// The repository of the fixture with the unowned local branches `branches` in it, `main` too.
    fn repo_state(name: &str, branches: &[&str]) -> RepoState {
        let fixture = RepoState::new(name);
        for branch in branches {
            git(&fixture.repo, &["branch", branch]);
        }
        fixture
    }

    async fn claim(fixture: &RepoState, caller: &str, input: Value) -> anyhow::Result<Value> {
        tokio::time::timeout(
            PATIENCE,
            call(&fixture.state, caller, "claim_branches", &arguments(input)),
        )
        .await
        .expect("the call returns without waiting for the user")
    }

    fn rows(fixture: &RepoState) -> Vec<(String, String, Option<String>)> {
        let mut rows: Vec<_> = fixture
            .state
            .store
            .branch_origins(&repo_key(&repository_of(&fixture.repo).unwrap()))
            .unwrap()
            .into_iter()
            .map(|row| (row.branch, row.responsible_session, row.target_branch))
            .collect();
        rows.sort();
        rows
    }

    /// A call that can never be carried out is refused with the reason before anything is asked,
    /// and records nothing.
    #[tokio::test]
    async fn a_call_that_cannot_be_carried_out_is_refused_before_the_user_is_asked() {
        let fixture = repo_state("claim-refused", &["topic", "bare"]);
        fixture.branch("held", "coordinator-kid");
        git(&fixture.repo, &["branch", "no-reflog"]);
        std::fs::remove_file(
            repository_of(&fixture.repo)
                .unwrap()
                .join("logs/refs/heads/no-reflog"),
        )
        .unwrap();
        let before = rows(&fixture);

        for (caller, input, expected) in [
            ("kid", json!({}), "at least one"),
            ("kid", json!({ "branches": [] }), "at least one"),
            ("kid", json!({ "branches": ["topic", "  "] }), "blank"),
            ("kid", json!({ "branches": "topic" }), "branches"),
            (
                "kid",
                json!({ "branches": ["topic"], "target_branches": { "bare": "main" } }),
                "not one of the `branches`",
            ),
            (
                "kid",
                json!({ "branches": ["topic"], "target_branches": { "topic": "nowhere" } }),
                "`nowhere`",
            ),
            (
                "kid",
                json!({ "branches": ["topic"], "target_branches": { "topic": " " } }),
                "blank",
            ),
            (
                "kid",
                json!({ "branches": ["topic"], "target_branches": { "topic": "topic" } }),
                "its own target",
            ),
            (
                "kid",
                json!({ "branches": ["topic", "absent"] }),
                "`absent`",
            ),
            ("kid", json!({ "branches": ["no-reflog"] }), "reflog"),
            (
                "a",
                json!({ "branches": ["topic"] }),
                "not a tool this session can call",
            ),
        ] {
            let err = claim(&fixture, caller, input.clone())
                .await
                .expect_err("refused")
                .to_string();
            assert!(err.contains(expected), "{input}: {err}");
        }
        assert!(session_request::pending_events(&fixture.state).is_empty());
        assert_eq!(rows(&fixture), before);
    }

    /// A branch held by a session that exists is refused naming the holder, archived or not, and
    /// the refusal is worded by how the caller stands to the holder: its own branch needs no
    /// claim, a session of its own gives it up with `transfer_branches`, its own owner ("your
    /// owner") or a session that shares its owner ("shares your owner") is asked to move it, and
    /// anyone else's is the user's to decide, naming the holder's owner.
    #[tokio::test]
    async fn a_branch_a_session_holds_is_refused_by_how_the_caller_stands_to_the_holder() {
        let fixture = repo_state("claim-held", &["free"]);
        fixture.branch("held", "coordinator-kid");
        fixture.branch("archived-held", "coordinator-kid");
        let mut archived = fixture
            .state
            .store
            .get_session("coordinator-kid")
            .unwrap()
            .unwrap();
        archived.status = SessionStatus::Archived;
        fixture.state.store.update_session(&archived).unwrap();
        let before = rows(&fixture);
        let refused = |caller: &'static str, branch: &'static str| {
            let fixture = &fixture;
            async move {
                claim(fixture, caller, json!({ "branches": ["free", branch] }))
                    .await
                    .expect_err("refused")
                    .to_string()
            }
        };

        for branch in ["held", "archived-held"] {
            // The caller owns the holder: it moves the branch to itself.
            let err = refused("coordinator", branch).await;
            assert!(err.contains(&format!("`{branch}`")), "{err}");
            assert!(err.contains("coordinator-kid"), "{err}");
            assert!(
                err.contains("transfer_branches") && err.contains("of yours"),
                "{err}"
            );
            assert!(!err.contains("`free`"), "{err}");

            // Someone else's session: the user decides, and the holder's owner is named.
            let err = refused("kid", branch).await;
            assert!(err.contains(&format!("`{branch}`")), "{err}");
            assert!(err.contains("coordinator-kid"), "{err}");
            assert!(
                err.contains("reports to") && err.contains("`coordinator`"),
                "{err}"
            );
            assert!(err.contains("ask the user"), "{err}");
            assert!(!err.contains("transfer_branches"), "{err}");
        }

        // A holder with no owner is not said to have one: it moves the branch itself, and the
        // user decides.
        fixture.branch("loose", "coordinator");
        let err = claim(&fixture, "kid", json!({ "branches": ["loose"] }))
            .await
            .expect_err("refused")
            .to_string();
        assert!(err.contains("`coordinator`"), "{err}");
        assert!(
            err.contains("one of its own sessions") && err.contains("ask the user"),
            "{err}"
        );
        assert!(!err.contains("reports to"), "{err}");

        // The holder is the caller's own owner, or shares its owner: the owner moves it.
        fixture
            .state
            .store
            .insert_session(&crate::protocol::Session {
                project_id: Some("repo".to_string()),
                ..crate::mcp::test_support::project_session(
                    "sibling",
                    "workspace-1",
                    Some("coordinator"),
                )
            })
            .unwrap();
        fixture.branch("owners", "coordinator");
        // `sibling` is not archived, as `coordinator-kid` is: it shares that session's owner.
        let err = claim(&fixture, "sibling", json!({ "branches": ["owners"] }))
            .await
            .expect_err("refused")
            .to_string();
        assert!(
            err.contains("it is your owner") && err.contains("transfer_branches"),
            "{err}"
        );
        assert!(!err.contains("shares your owner"), "{err}");
        let err = claim(&fixture, "sibling", json!({ "branches": ["held"] }))
            .await
            .expect_err("refused")
            .to_string();
        assert!(
            err.contains("shares your owner") && err.contains("`coordinator`"),
            "{err}"
        );
        assert!(err.contains("transfer_branches"), "{err}");
        assert!(!err.contains("it is your owner"), "{err}");

        // The caller already holds it.
        fixture.branch("mine", "kid");
        let err = claim(&fixture, "kid", json!({ "branches": ["mine"] }))
            .await
            .expect_err("refused")
            .to_string();
        assert!(
            err.contains("`mine`") && err.contains("nothing to claim"),
            "{err}"
        );
        assert_eq!(rows(&fixture).len(), before.len() + 3);
    }

    #[tokio::test]
    async fn a_project_outside_a_git_repository_has_no_branch_to_claim() {
        let fixture = repo_state("claim-no-repo", &[]);
        // `of-a` is a session of `project-1`, whose directory is no repository.
        let err = claim(&fixture, "of-a", json!({ "branches": ["topic"] }))
            .await
            .expect_err("refused")
            .to_string();
        assert!(err.contains("not in a git repository"), "{err}");
    }

    /// With the setting on the call is carried out at once, for a worker and for a coordinator
    /// alike: names are trimmed and taken once, the records are the caller's with the targets, and
    /// the result says what was claimed.
    #[tokio::test]
    async fn an_automatic_claim_records_the_branches_for_the_caller() {
        let fixture = repo_state("claim-auto", &["topic", "feature/nested", "other"]);
        fixture
            .state
            .store
            .set_auto_approve_branch_claims(true)
            .unwrap();
        let _coordinator = running(&fixture.state, "coordinator");
        let _kid = running(&fixture.state, "kid");

        let result = claim(
            &fixture,
            "coordinator",
            json!({
                "branches": ["topic", " topic ", "feature/nested"],
                "target_branches": { " topic ": " main ", "feature/nested": "other" },
            }),
        )
        .await
        .unwrap();
        let claimed: Vec<&str> = result["claimed"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| entry["branch"].as_str().unwrap())
            .collect();
        assert_eq!(claimed, ["topic", "feature/nested"]);
        assert_eq!(result["not_claimed"], json!([]));
        assert!(result["note"]
            .as_str()
            .unwrap()
            .contains("archiving you cleans them up"));

        let worker = claim(&fixture, "kid", json!({ "branches": ["other"] }))
            .await
            .unwrap();
        assert_eq!(worker["claimed"].as_array().unwrap().len(), 1);

        assert_eq!(
            rows(&fixture),
            [
                (
                    "feature/nested".to_string(),
                    "coordinator".to_string(),
                    Some("other".to_string())
                ),
                ("other".to_string(), "kid".to_string(), None),
                (
                    "topic".to_string(),
                    "coordinator".to_string(),
                    Some("main".to_string())
                ),
            ]
        );
    }

    /// With the setting off the call waits for the user, whose approval records the claim and
    /// whose refusal records nothing.
    #[tokio::test]
    async fn without_the_setting_the_call_waits_for_the_users_answer() {
        let fixture = repo_state("claim-ask", &["topic"]);
        let _coordinator = running(&fixture.state, "coordinator");
        for approve in [false, true] {
            let call = {
                let state = fixture.state.clone();
                tokio::spawn(async move {
                    call(
                        &state,
                        "coordinator",
                        "claim_branches",
                        &arguments(json!({ "branches": ["topic"] })),
                    )
                    .await
                })
            };
            let Event::SessionRequest {
                request_id,
                branches,
                ..
            } = wait_for_request(&fixture.state, "coordinator").await
            else {
                panic!("a session request");
            };
            assert_eq!(branches, ["topic"]);
            assert!(
                rows(&fixture).is_empty(),
                "nothing is recorded before the answer"
            );

            session_request::answer(&fixture.state, &request_id, approve, Edits::default())
                .await
                .unwrap();

            let outcome = tokio::time::timeout(PATIENCE, call).await.unwrap().unwrap();
            if approve {
                assert_eq!(outcome.unwrap()["claimed"].as_array().unwrap().len(), 1);
                assert_eq!(
                    rows(&fixture),
                    [("topic".to_string(), "coordinator".to_string(), None)]
                );
            } else {
                outcome.expect_err("declined");
                assert!(rows(&fixture).is_empty());
            }
        }
    }
}
