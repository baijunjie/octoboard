use std::path::PathBuf;
use std::sync::Arc;

use crate::branch_origin::move_branch_records;
use crate::git::repo_files::repository_of;
use crate::project_git::ref_moves;
use crate::protocol::{Project, Session, SessionKind, SessionStatus};
use crate::session_git_hooks::fixture::rev;
use crate::state::AppState;
use crate::test_support::{
    app_state, bare_session, branch_made_from, checked_project, git, heard_after_marker,
    output_containing, repo_with, running, ScratchDir, StandIn, PATIENCE,
};

use super::observe_project;

const NOTICE: &str = "local target branches changed";

struct Fixture {
    state: Arc<AppState>,
    _dir: ScratchDir,
    repo: ScratchDir,
    common_dir: PathBuf,
    project: Project,
}

impl Fixture {
    fn new(label: &str) -> Self {
        let (state, dir) = app_state(label);
        let repo = repo_with(label, &[(b"file", b"base")]);
        git(&repo, &["branch", "-M", "main"]);
        let common_dir = repository_of(&repo).unwrap();
        let project = checked_project(&state, &dir, &repo);
        Self {
            state,
            _dir: dir,
            repo,
            common_dir,
            project,
        }
    }

    fn session(&self, id: &str, status: SessionStatus) -> StandIn {
        self.state
            .store
            .insert_session(&Session {
                project_id: Some(self.project.id.clone()),
                status,
                ..bare_session(id, SessionKind::Project)
            })
            .unwrap();
        let live = running(&self.state, id);
        if status == SessionStatus::Working {
            self.state
                .turn_started(id, Some("Verify the branch before merging"));
        }
        live
    }

    fn branch(&self, name: &str, session: &str) {
        branch_made_from(&self.state, &self.repo, name, session, Some("main"));
    }

    fn advance_main(&self) -> String {
        git(
            &self.repo,
            &["commit", "-q", "--allow-empty", "-m", "advance main"],
        );
        rev(&self.repo, "refs/heads/main")
    }

    async fn observe(&self) {
        observe_project(&self.state, &self.project);
        self.observation_finished().await;
    }

    async fn observation_finished(&self) {
        let state = self.state.clone();
        let done = tokio::task::spawn_blocking(move || {
            crate::session::wait::wait_for(PATIENCE, || {
                state.branch_origins.targets.reads.is_idle()
            })
        })
        .await
        .unwrap();
        assert!(done, "the target branch observation finished");
    }

    fn assert_no_notice(&self, live: &StandIn) {
        let heard = heard_after_marker(&self.state, live);
        assert!(!heard.contains(NOTICE), "{heard}");
    }
}

async fn hear_notice(live: &StandIn) -> String {
    let live = (**live).clone();
    tokio::task::spawn_blocking(move || output_containing(&live, NOTICE))
        .await
        .unwrap()
}

#[tokio::test]
async fn a_target_update_reaches_its_working_session_once() {
    let fixture = Fixture::new("target-update-once");
    let worker = fixture.session("worker", SessionStatus::Working);
    fixture.branch("topic", "worker");
    fixture.branch("follow-up", "worker");
    fixture.observe().await;
    fixture.assert_no_notice(&worker);

    git(&fixture.repo, &["switch", "-q", "-c", "unrelated"]);
    git(
        &fixture.repo,
        &["commit", "-q", "--allow-empty", "-m", "unrelated work"],
    );
    git(&fixture.repo, &["switch", "-q", "main"]);
    fixture.observe().await;
    fixture.assert_no_notice(&worker);

    let old = rev(&fixture.repo, "refs/heads/main");
    let new = fixture.advance_main();
    ref_moves::moved(&fixture.state, fixture.common_dir.clone());
    let heard = hear_notice(&worker).await;
    fixture.observation_finished().await;
    for expected in [NOTICE, "topic", "follow-up", "main", &old[..7], &new[..7]] {
        assert!(heard.contains(expected), "missing {expected:?} in {heard}");
    }

    fixture.observe().await;
    let heard = heard_after_marker(&fixture.state, &worker);
    assert_eq!(heard.matches(NOTICE).count(), 1, "{heard}");
}

#[tokio::test]
async fn an_idle_owner_and_a_branch_with_the_new_target_get_no_notice() {
    let fixture = Fixture::new("target-update-unneeded");
    let idle = fixture.session("idle", SessionStatus::Idle);
    let aligned = fixture.session("aligned", SessionStatus::Working);
    fixture.branch("idle-topic", "idle");
    fixture.branch("aligned-topic", "aligned");
    fixture.observe().await;

    fixture.advance_main();
    git(&fixture.repo, &["branch", "-f", "aligned-topic", "main"]);
    fixture.observe().await;

    fixture.assert_no_notice(&idle);
    fixture.assert_no_notice(&aligned);
}

#[tokio::test]
async fn a_transferred_branch_notifies_only_its_current_owner() {
    let fixture = Fixture::new("target-update-transferred");
    let former = fixture.session("former", SessionStatus::Working);
    let current = fixture.session("current", SessionStatus::Working);
    fixture.branch("topic", "former");
    fixture.observe().await;

    move_branch_records(
        &fixture.state,
        &fixture.common_dir,
        &["topic".to_owned()],
        "former",
        "current",
        "Current owner",
    )
    .unwrap();
    fixture.advance_main();
    fixture.observe().await;

    let heard = hear_notice(&current).await;
    assert!(heard.contains(NOTICE), "{heard}");
    fixture.assert_no_notice(&former);
}

#[tokio::test]
async fn a_deleted_and_recreated_branch_does_not_inherit_the_notice() {
    let fixture = Fixture::new("target-update-recreated");
    let former = fixture.session("former", SessionStatus::Working);
    fixture.branch("topic", "former");
    let unrelated = fixture.advance_main();
    fixture.observe().await;

    git(&fixture.repo, &["branch", "-D", "topic"]);
    git(&fixture.repo, &["branch", "topic", &unrelated]);
    fixture.advance_main();
    fixture.observe().await;

    fixture.assert_no_notice(&former);
}

#[tokio::test]
async fn a_target_update_does_not_write_through_or_queue_behind_a_trust_screen() {
    let fixture = Fixture::new("target-update-trust");
    let worker = fixture.session("worker", SessionStatus::Working);
    fixture.branch("topic", "worker");
    fixture.observe().await;

    worker.trust.stand_at_screen();
    assert!(worker.trust.holds_writes());
    let input_writes = worker.input_writes();
    fixture.advance_main();
    fixture.observe().await;
    assert_eq!(worker.input_writes(), input_writes);

    worker.trust.end_watch();
    fixture.assert_no_notice(&worker);
}

#[tokio::test]
async fn a_target_update_does_not_leave_a_message_queued_during_a_usage_limit_hold() {
    let fixture = Fixture::new("target-update-usage-limit");
    let worker = fixture.session("worker", SessionStatus::Working);
    fixture.branch("topic", "worker");
    fixture.observe().await;

    let since = crate::time::now_millis();
    let judgement = worker.usage_limit.begin_judging(since);
    worker.usage_limit.judged(judgement, true);
    assert!(worker.usage_limit.confirmed());
    fixture.advance_main();
    fixture.observe().await;
    assert_eq!(fixture.state.queued_count("worker"), 0);

    assert!(worker.usage_limit.release_armed_at(since));
    fixture.assert_no_notice(&worker);
}
