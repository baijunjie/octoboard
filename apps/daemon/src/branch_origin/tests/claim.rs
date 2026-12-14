//! Claiming branches nobody is responsible for: which branches can be claimed, what the record a
//! claim writes holds, and what a claim leaves alone.

use std::collections::HashMap;

use super::*;
use crate::branch_origin::claim::{claim_records, first_refusals, BranchClaim, Unclaimable};
use crate::branch_origin::session_branches::tips_of;
use crate::protocol::{Session, SessionStatus};
use crate::session_git_hooks::fixture::rev;
use crate::test_support::{branch_made_by, fixture_git, init_reftable, repo_with};

fn names(names: &[&str]) -> Vec<String> {
    names.iter().map(|n| n.to_string()).collect()
}

fn claim_of(fixture: &Fixture, branches: &[&str]) -> BranchClaim {
    BranchClaim {
        repository: fixture.common_dir.clone(),
        branches: names(branches),
        targets: HashMap::new(),
    }
}

/// The caller of a claim: a session of the fixture's project.
fn caller(fixture: &Fixture, id: &str) -> Session {
    fixture.state.session_record(id).unwrap()
}

/// `branch` as the first of `first_refusals`' answer says it cannot be claimed, with a tag for
/// why.
fn refusal(fixture: &Fixture, branches: &[&str]) -> Option<(String, &'static str, Option<String>)> {
    first_refusals(&fixture.state, &fixture.common_dir, &names(branches), &[])
        .unwrap()
        .unclaimable
        .map(|(branch, why)| match why {
            Unclaimable::NoBranch => (branch, "no branch", None),
            Unclaimable::NoReflog => (branch, "no reflog", None),
            Unclaimable::Held(holder) => (branch, "held", Some(holder.id)),
        })
}

fn row(fixture: &Fixture, branch: &str) -> BranchOrigin {
    fixture
        .rows()
        .into_iter()
        .find(|row| row.branch == branch)
        .unwrap_or_else(|| panic!("no row for {branch}"))
}

#[test]
fn a_local_branch_with_no_record_is_claimable() {
    let fixture = Fixture::new();
    git(&fixture.repo, &["branch", "topic"]);
    git(&fixture.repo, &["branch", "feature/nested"]);

    assert!(refusal(&fixture, &["topic", "feature/nested"]).is_none());
}

#[test]
fn a_branch_that_does_not_exist_is_refused_by_name() {
    let fixture = Fixture::new();
    git(&fixture.repo, &["branch", "topic"]);

    assert_eq!(
        refusal(&fixture, &["topic", "absent", "also-absent"]),
        Some(("absent".to_string(), "no branch", None))
    );
    // A tag of the name is no branch.
    git(&fixture.repo, &["tag", "v1"]);
    assert_eq!(
        refusal(&fixture, &["v1"]),
        Some(("v1".to_string(), "no branch", None))
    );
}

#[test]
fn a_branch_a_session_that_exists_is_responsible_for_is_refused_naming_the_holder() {
    let fixture = Fixture::new();
    branch_made_by(&fixture.state, &fixture.repo, "mine", "a");
    git(&fixture.repo, &["branch", "free"]);

    assert_eq!(
        refusal(&fixture, &["free", "mine"]),
        Some(("mine".to_string(), "held", Some("a".to_string())))
    );
    assert_eq!(fixture.responsible("mine").as_deref(), Some("a"));
}

#[test]
fn an_archived_session_still_holds_its_branch() {
    let fixture = Fixture::new();
    branch_made_by(&fixture.state, &fixture.repo, "mine", "a");
    let mut archived = caller(&fixture, "a");
    archived.status = SessionStatus::Archived;
    fixture.state.store.update_session(&archived).unwrap();

    assert_eq!(
        refusal(&fixture, &["mine"]),
        Some(("mine".to_string(), "held", Some("a".to_string())))
    );
}

#[test]
fn a_branch_whose_recorded_session_was_deleted_is_claimable() {
    let fixture = Fixture::new();
    branch_made_by(&fixture.state, &fixture.repo, "orphan", "a");
    fixture.state.store.delete_session("a").unwrap();

    assert!(refusal(&fixture, &["orphan"]).is_none());
}

/// A branch deleted and made again under its name is not the branch its row was made for, so the
/// row's session, which exists, does not hold it.
#[test]
fn a_branch_made_again_under_its_name_is_claimable_whoever_the_old_record_names() {
    let fixture = Fixture::new();
    branch_made_by(&fixture.state, &fixture.repo, "topic", "a");
    git(&fixture.repo, &["branch", "-q", "-D", "topic"]);
    // A different tip, so the new reflog's first entry differs even within the same second.
    git(
        &fixture.repo,
        &["commit", "-q", "--allow-empty", "-m", "next"],
    );
    git(&fixture.repo, &["branch", "topic"]);
    assert!(refusal(&fixture, &["topic"]).is_none());

    let written = claim_records(
        &fixture.state,
        &claim_of(&fixture, &["topic"]),
        &caller(&fixture, "b"),
    )
    .unwrap();

    assert_eq!(written.claimed, names(&["topic"]));
    let claimed = row(&fixture, "topic");
    assert_eq!(claimed.responsible_session, "b");
    assert_eq!(claimed.birth_commit, rev(&fixture.repo, "topic"));
}

/// A record cannot be made without the commit and time the branch was born at.
#[test]
fn a_branch_whose_reflog_does_not_begin_with_its_creation_is_refused() {
    let fixture = Fixture::new();
    git(&fixture.repo, &["branch", "no-reflog"]);
    std::fs::remove_file(fixture.common_dir.join("logs/refs/heads/no-reflog")).unwrap();
    git(&fixture.repo, &["branch", "expired"]);
    git(
        &fixture.repo,
        &["reflog", "expire", "--expire=all", "refs/heads/expired"],
    );
    git(
        &fixture.repo,
        &["commit", "-q", "--allow-empty", "-m", "next"],
    );
    git(&fixture.repo, &["branch", "-f", "expired", "HEAD"]);

    for branch in ["no-reflog", "expired"] {
        assert_eq!(
            refusal(&fixture, &[branch]),
            Some((branch.to_string(), "no reflog", None)),
            "{branch}"
        );
    }
}

#[test]
fn the_first_branch_that_cannot_be_claimed_is_the_one_named() {
    let fixture = Fixture::new();
    branch_made_by(&fixture.state, &fixture.repo, "held", "a");
    git(&fixture.repo, &["branch", "free"]);

    assert_eq!(
        refusal(&fixture, &["free", "held", "absent"]).map(|(branch, ..)| branch),
        Some("held".to_string())
    );
    assert_eq!(
        refusal(&fixture, &["absent", "held"]).map(|(branch, ..)| branch),
        Some("absent".to_string())
    );
}

#[test]
fn a_claim_makes_the_caller_responsible_with_a_record_shaped_like_attributions() {
    const TOPIC_BIRTH_TIME: i64 = 1_700_000_001;
    let fixture = Fixture::new();
    let created = fixture_git(&fixture.repo)
        .env("GIT_COMMITTER_DATE", format!("@{TOPIC_BIRTH_TIME} +0000"))
        .args(["branch", "topic"])
        .output()
        .expect("git runs");
    assert!(
        created.status.success(),
        "git branch topic: {}",
        String::from_utf8_lossy(&created.stderr)
    );
    git(&fixture.repo, &["branch", "plain"]);
    let tip = rev(&fixture.repo, "topic");
    let mut claim = claim_of(&fixture, &["topic", "plain"]);
    claim
        .targets
        .insert("topic".to_string(), "main".to_string());
    let before = now_millis();

    let written = claim_records(&fixture.state, &claim, &caller(&fixture, "b")).unwrap();

    assert_eq!(written.claimed, names(&["topic", "plain"]));
    assert!(written.unclaimed.is_empty());
    let topic = row(&fixture, "topic");
    assert_eq!(topic.responsible_session, "b");
    assert_eq!(topic.responsible_title, "Session b");
    assert_eq!(topic.birth_commit, tip);
    assert_eq!(topic.birth_time, TOPIC_BIRTH_TIME);
    assert!(topic.responsible_since >= before && topic.responsible_since <= now_millis());
    assert_eq!(topic.target_branch.as_deref(), Some("main"));
    assert_eq!(row(&fixture, "plain").target_branch, None);
    // The record is the branch's own, so the next listing keeps it.
    let rows = fixture.reconcile_full();
    assert!(rows
        .iter()
        .any(|row| row.branch == "topic" && row.responsible_session == "b"));
}

/// The branch is the one claimed, wherever its first commit came from: the birth is the first
/// reflog entry, not the tip the branch has moved to since.
#[test]
fn the_birth_of_a_claimed_branch_is_where_it_was_created_not_where_it_is() {
    let fixture = Fixture::new();
    let created_at = rev(&fixture.repo, "HEAD");
    git(&fixture.repo, &["branch", "topic"]);
    git(
        &fixture.repo,
        &["commit", "-q", "--allow-empty", "-m", "next"],
    );
    git(&fixture.repo, &["branch", "-f", "topic", "HEAD"]);

    claim_records(
        &fixture.state,
        &claim_of(&fixture, &["topic"]),
        &caller(&fixture, "b"),
    )
    .unwrap();

    assert_eq!(row(&fixture, "topic").birth_commit, created_at);
    assert_ne!(rev(&fixture.repo, "topic"), created_at);
}

#[test]
fn a_claim_keeps_the_first_eighty_characters_of_a_long_title() {
    let fixture = Fixture::new();
    git(&fixture.repo, &["branch", "topic"]);
    let title = format!("é{}", "x".repeat(100));
    let caller = Session {
        title: title.clone(),
        ..caller(&fixture, "b")
    };

    claim_records(&fixture.state, &claim_of(&fixture, &["topic"]), &caller).unwrap();

    let recorded = row(&fixture, "topic").responsible_title;
    assert_eq!(recorded, title.chars().take(80).collect::<String>());
    assert_eq!(recorded.chars().count(), 80);
}

/// A claim moves a record to the caller and changes nothing in git.
#[test]
fn a_claim_leaves_git_as_it_was() {
    let fixture = Fixture::new();
    branch_made_by(&fixture.state, &fixture.repo, "orphan", "a");
    fixture.state.store.delete_session("a").unwrap();
    git(&fixture.repo, &["branch", "free"]);
    let git_state = || {
        (
            git(
                &fixture.repo,
                &["for-each-ref", "--format=%(refname) %(objectname)"],
            ),
            std::fs::read(fixture.common_dir.join("logs/refs/heads/free")).unwrap(),
            std::fs::read(fixture.common_dir.join("logs/refs/heads/orphan")).unwrap(),
            git(&fixture.repo, &["status", "--porcelain"]),
        )
    };
    let before = git_state();

    let written = claim_records(
        &fixture.state,
        &claim_of(&fixture, &["free", "orphan"]),
        &caller(&fixture, "b"),
    )
    .unwrap();

    assert_eq!(written.claimed, names(&["free", "orphan"]));
    assert_eq!(git_state(), before);
    assert_eq!(fixture.responsible("orphan").as_deref(), Some("b"));
}

/// Between the check and the approval a branch may have been taken, or deleted: the claim is made
/// again against what is there, and says which branches it could not take.
#[test]
fn a_branch_held_or_gone_by_the_time_of_the_claim_is_not_claimed() {
    let fixture = Fixture::new();
    git(&fixture.repo, &["branch", "kept"]);
    git(&fixture.repo, &["branch", "taken"]);
    git(&fixture.repo, &["branch", "vanished"]);
    let claim = claim_of(&fixture, &["kept", "taken", "vanished"]);
    assert!(
        first_refusals(&fixture.state, &fixture.common_dir, &claim.branches, &[])
            .unwrap()
            .unclaimable
            .is_none()
    );
    git(&fixture.repo, &["branch", "-q", "-D", "taken"]);
    branch_made_by(&fixture.state, &fixture.repo, "taken", "a");
    git(&fixture.repo, &["branch", "-q", "-D", "vanished"]);

    let written = claim_records(&fixture.state, &claim, &caller(&fixture, "b")).unwrap();

    assert_eq!(written.claimed, names(&["kept"]));
    assert_eq!(written.unclaimed, names(&["taken", "vanished"]));
    assert_eq!(fixture.responsible("kept").as_deref(), Some("b"));
    assert_eq!(fixture.responsible("taken").as_deref(), Some("a"));
    assert_eq!(fixture.responsible("vanished"), None);
}

#[test]
fn nothing_to_claim_is_a_result_that_writes_nothing() {
    let fixture = Fixture::new();
    branch_made_by(&fixture.state, &fixture.repo, "taken", "a");
    let before = fixture.rows();

    let written = claim_records(
        &fixture.state,
        &claim_of(&fixture, &["taken"]),
        &caller(&fixture, "b"),
    )
    .unwrap();

    assert!(written.claimed.is_empty());
    assert_eq!(written.unclaimed, names(&["taken"]));
    assert_eq!(fixture.rows(), before);
}

/// A project that has been deleted since leaves nothing to clear what a claim would write, so the
/// claim fails saying why rather than listing the branches as taken.
#[test]
fn a_claim_for_a_project_that_was_deleted_fails_and_writes_nothing() {
    let fixture = Fixture::new();
    git(&fixture.repo, &["branch", "topic"]);
    let session = caller(&fixture, "b");
    fixture.state.store.delete_project("project").unwrap();

    let err = claim_records(&fixture.state, &claim_of(&fixture, &["topic"]), &session)
        .expect_err("fails");

    assert!(err.to_string().contains("no longer on record"), "{err}");
    let coded = err
        .downcast_ref::<crate::protocol::CodedError>()
        .expect("coded");
    assert_eq!(coded.code, crate::protocol::error_code::UNKNOWN_PROJECT);
    assert_eq!(
        coded.params.get("project").map(String::as_str),
        Some("project")
    );
    assert!(fixture.rows().is_empty());
}

#[test]
fn a_console_session_cannot_claim() {
    let fixture = Fixture::new();
    git(&fixture.repo, &["branch", "topic"]);
    let console = Session {
        project_id: None,
        ..caller(&fixture, "b")
    };

    claim_records(&fixture.state, &claim_of(&fixture, &["topic"]), &console).unwrap_err();

    assert!(fixture.rows().is_empty());
}

/// A reftable repository keeps no reflog files, so a branch there is claimable without one, born at
/// the tip it has when the claim is made, at the time of the claim.
#[test]
fn a_branch_of_a_reftable_repository_is_claimed_at_its_tip_and_the_time_of_the_claim() {
    let fixture = Fixture::new();
    let repo = ScratchDir::new("branch-origin-claim-reftable");
    if !init_reftable(&repo) {
        return;
    }
    git(&repo, &["commit", "-q", "--allow-empty", "-m", "first"]);
    git(&repo, &["branch", "topic"]);
    git(&repo, &["commit", "-q", "--allow-empty", "-m", "second"]);
    git(&repo, &["branch", "-f", "topic", "HEAD"]);
    let tip = rev(&repo, "topic");
    let claim = BranchClaim {
        repository: crate::git::repo_files::repository_of(&repo).unwrap(),
        branches: names(&["topic"]),
        targets: HashMap::new(),
    };
    assert!(
        first_refusals(&fixture.state, &claim.repository, &claim.branches, &[])
            .unwrap()
            .unclaimable
            .is_none()
    );
    let (before, session) = (now_millis() / 1000, caller(&fixture, "b"));

    let written = claim_records(&fixture.state, &claim, &session).unwrap();

    assert_eq!(written.claimed, names(&["topic"]));
    let rows = fixture
        .state
        .store
        .branch_origins(&repo_key(&claim.repository))
        .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].birth_commit, tip);
    assert!(rows[0].birth_time >= before && rows[0].birth_time <= now_millis() / 1000);
    assert_eq!(rows[0].responsible_session, "b");
}

#[test]
fn the_tip_of_each_existing_local_branch_is_read_and_a_missing_one_is_left_out() {
    let fixture = Fixture::new();
    git(&fixture.repo, &["branch", "topic"]);
    git(
        &fixture.repo,
        &["commit", "-q", "--allow-empty", "-m", "next"],
    );
    git(&fixture.repo, &["branch", "feature/nested"]);
    git(&fixture.repo, &["tag", "v1"]);

    let tips = tips_of(
        &fixture.state,
        &fixture.common_dir,
        &names(&["topic", "feature/nested", "absent", "v1"]),
    )
    .unwrap();

    assert_eq!(
        tips,
        HashMap::from([
            ("topic".to_string(), rev(&fixture.repo, "topic")),
            (
                "feature/nested".to_string(),
                rev(&fixture.repo, "feature/nested")
            ),
        ])
    );
    assert_ne!(tips["topic"], tips["feature/nested"]);
}

#[test]
fn the_first_branch_that_is_no_local_branch_is_the_one_missing() {
    let fixture = Fixture::new();
    git(&fixture.repo, &["branch", "topic"]);
    let missing = |branches: &[&str]| {
        first_refusals(&fixture.state, &fixture.common_dir, &[], &names(branches))
            .unwrap()
            .missing_target
    };

    assert_eq!(missing(&["topic"]), None);
    assert_eq!(missing(&[]), None);
    assert_eq!(missing(&["topic", "b", "c"]).as_deref(), Some("b"));
}

/// The repository a branch is looked for in is the one asked, not the one the daemon happens to
/// know: a branch of another repository is no branch here.
#[test]
fn a_branch_of_another_repository_is_no_branch_here() {
    let fixture = Fixture::new();
    let other = repo_with("branch-origin-claim-other", &[(b"a", b"a")]);
    git(&other, &["branch", "elsewhere"]);

    assert_eq!(
        refusal(&fixture, &["elsewhere"]),
        Some(("elsewhere".to_string(), "no branch", None))
    );
}

#[test]
fn a_revision_expression_is_no_branch() {
    let fixture = Fixture::new();
    git(
        &fixture.repo,
        &["commit", "-q", "--allow-empty", "-m", "next"],
    );
    git(&fixture.repo, &["branch", "topic"]);
    let wanted = names(&["topic", "topic~1", "topic^", "topic@{1}", "topic^{commit}"]);

    let tips = tips_of(&fixture.state, &fixture.common_dir, &wanted).unwrap();

    assert_eq!(
        tips,
        HashMap::from([("topic".to_string(), rev(&fixture.repo, "topic"))])
    );
    for expression in ["topic~1", "topic^", "topic@{1}"] {
        assert_eq!(
            refusal(&fixture, &[expression]),
            Some((expression.to_string(), "no branch", None)),
            "{expression}"
        );
    }
}
