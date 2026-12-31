//! A folder's trust screen as a connector is asked about it and answers it.

use super::support::{
    actions, answer, choice_ids, gone, id_of, not_offered, one_of, only, pending, takes_only, tool,
    waiting, woken,
};
use crate::mcp::test_support::{peer_state, project_session, workspace};
use crate::protocol::{AgentId, Event};
use crate::session::spawn_reader_thread;
use crate::session::trust::waiting_sighting;
use crate::session::wait::wait_for;
use crate::state::AppState;
use crate::test_support::{
    app_state, insert_project_with_id, watched_live_session, ScratchDir, StandIn, PATIENCE,
};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::Arc;

const SCREEN: &[u8] = include_bytes!("../../../../testdata/claude_trust_screen.bin");
/// Down, then Enter: what an answered screen is sent.
const ANSWER_KEYS: &[u8] = b"\x1b[B\r";

/// Session `mine` in `project-1`, which is at a real directory, `work/project`.
fn state(name: &str) -> (Arc<AppState>, ScratchDir, PathBuf) {
    let (state, dir) = app_state(name);
    let work = dir.join("work");
    std::fs::create_dir_all(work.join("project")).unwrap();
    state.store.insert_workspace(&workspace()).unwrap();
    insert_project_with_id(&state, "project-1", &work.join("project"));
    state
        .store
        .insert_session(&project_session("mine", "workspace-1", None))
        .unwrap();
    (state, dir, work)
}

/// A session at the screen, with nothing to read its keys.
fn at_screen(state: &Arc<AppState>, session: &str) -> StandIn {
    let live = watched_live_session(
        session,
        AgentId::CLAUDE,
        120,
        32,
        "stty raw -echo; sleep 30",
        None,
    );
    live.trust.feed(SCREEN, live.input_writes(), 0);
    state.register_live(live.clone());
    live
}

/// A stand-in that shows Claude Code's captured screen, records the keys it is sent in
/// `received`, redraws as the capture does after each, and records anything further.
fn answering(state: &Arc<AppState>, received: &Path) -> StandIn {
    let capture = |variable: &str, file: &str| {
        let mut read = format!(
            "IFS= read -r -d '' {variable} < '{}/testdata/{file}'",
            env!("CARGO_MANIFEST_DIR")
        );
        // The queries the daemon answers would reach a stand-in reading keys.
        let mut queries = vec!["\\e]10;?\\e\\\\", "\\e]11;?\\e\\\\"];
        if !crate::platform::term::facts().host_answers_queries {
            queries.extend(["\\e[c", "\\e[6n"]);
        }
        for query in queries {
            read.push_str(&format!("; {variable}=${{{variable}//$'{query}'/}}"));
        }
        read
    };
    let received = format!("'{}'", received.display());
    // `read -n` turns ICRNL on while it reads, so the Enter arrives as a newline.
    let take = |count: usize| {
        format!(
            "IFS= read -r -n {count} -d '' key; key=${{key//$'\\n'/$'\\r'}}; \
             printf '%s' \"$key\" >> {received}"
        )
    };
    let script = [
        "stty raw -echo".to_string(),
        capture("SCREEN", "claude_trust_screen.bin"),
        capture("AFTER_DOWN", "claude_trust_after_down.bin"),
        capture("DISMISSED", "claude_trust_dismissed.bin"),
        "printf '%s' \"$SCREEN\"".to_string(),
        take(3),
        "printf '%s' \"$AFTER_DOWN\"".to_string(),
        take(1),
        "printf '%s' \"$DISMISSED\"".to_string(),
        take(1),
        "sleep 30".to_string(),
    ]
    .join("; ");
    let live = watched_live_session("mine", AgentId::CLAUDE, 120, 32, &script, None);
    spawn_reader_thread(live.clone(), 8 * 1024);
    state.register_live(live.clone());
    assert!(
        wait_for(PATIENCE, || waiting_sighting(state, "mine").is_some()),
        "the stand-in never printed the trust screen"
    );
    live
}

fn sent(received: &Path) -> Vec<u8> {
    std::fs::read(received).unwrap_or_default()
}

fn trusted(state: &AppState) -> Vec<String> {
    state.store.trusted_directories().unwrap()
}

fn consented(state: &AppState) -> bool {
    state
        .store
        .require_project("project-1")
        .unwrap()
        .trust_consent
}

#[tokio::test]
async fn a_waiting_screen_is_listed_with_the_parent_folder_the_dialog_would_offer() {
    let (state, _dir, work) = state("external-trust-listed");
    let _live = at_screen(&state, "mine");

    let listed = only(&state, "folder_trust").await;
    assert_eq!(listed["session"], "mine");
    assert_eq!(
        choice_ids(&listed),
        ["trust_project", "trust_parent_directory"]
    );
    assert_eq!(
        listed["details"]["directory"],
        work.join("project").to_string_lossy().as_ref()
    );
    // The same folder the window is offered.
    let prompts = crate::session::trust::pending_prompts(&state).await;
    let [Event::TrustPrompt { trust_dir, .. }] = prompts.as_slice() else {
        panic!("one prompt: {prompts:?}");
    };
    assert_eq!(
        listed["details"]["parent_directory"],
        trust_dir.as_deref().unwrap()
    );

    takes_only(
        &state,
        &id_of(&listed),
        &["choice"],
        json!({ "choice": "trust_project" }),
    )
    .await;

    // A screen the window would not ask about is not listed.
    state
        .store
        .set_project_trust_consent("project-1", true)
        .unwrap();
    assert!(actions(&state).await.is_empty());
}

#[tokio::test]
async fn a_folder_with_no_parent_to_offer_takes_no_parent_answer() {
    // The fixture's project path does not exist, so the dialog offers no folder.
    let (state, _dir) = peer_state("external-trust-no-parent");
    let _live = at_screen(&state, "mine");
    let listed = only(&state, "folder_trust").await;
    assert_eq!(choice_ids(&listed), ["trust_project"]);
    not_offered(
        answer(&state, &id_of(&listed), "trust_parent_directory").await,
        "trust_parent_directory",
    );
    assert!(trusted(&state).is_empty());
    assert!(!consented(&state));
    assert_eq!(id_of(&only(&state, "folder_trust").await), id_of(&listed));
}

#[tokio::test(flavor = "multi_thread")]
async fn trusting_the_project_presses_once_and_records_the_consent() {
    let (state, dir, _work) = state("external-trust-project");
    let received = dir.join("received");
    let _live = answering(&state, &received);
    let id = id_of(&only(&state, "folder_trust").await);
    assert!(sent(&received).is_empty());
    assert!(!consented(&state));

    let (first, second) = tokio::join!(
        answer(&state, &id, "trust_project"),
        answer(&state, &id, "trust_project")
    );
    let done = one_of([first, second]);
    assert_eq!(done["status"], "done");
    assert_eq!(sent(&received), ANSWER_KEYS);
    assert!(consented(&state));
    assert!(trusted(&state).is_empty());
    assert!(actions(&state).await.is_empty());
    gone(answer(&state, &id, "trust_project").await);
}

#[tokio::test(flavor = "multi_thread")]
async fn trusting_the_parent_records_the_folder_and_not_the_project() {
    let (state, dir, work) = state("external-trust-parent");
    let received = dir.join("received");
    let _live = answering(&state, &received);
    let listed = only(&state, "folder_trust").await;

    let done = answer(&state, &id_of(&listed), "trust_parent_directory")
        .await
        .unwrap();
    assert_eq!(done["status"], "done");
    assert_eq!(sent(&received), ANSWER_KEYS);
    assert_eq!(trusted(&state), [work.to_string_lossy().into_owned()]);
    assert!(!consented(&state));
    assert!(actions(&state).await.is_empty());
}

/// Trusting a parent folder for one screen covers the screens waiting elsewhere under it, which
/// then ask nothing of anyone.
#[tokio::test]
async fn trusting_a_parent_folder_wakes_the_waits_on_the_screens_it_covers() {
    let (state, dir, work) = state("external-trust-covers");
    let other = work.join("other");
    std::fs::create_dir_all(&other).unwrap();
    insert_project_with_id(&state, "project-2", &other);
    let mut session = project_session("other", "workspace-1", None);
    session.project_id = Some("project-2".to_string());
    state.store.insert_session(&session).unwrap();
    let received = dir.join("received");
    let _mine = answering(&state, &received);
    let _other = at_screen(&state, "other");

    let listed = pending(&state).await;
    let mine = listed["actions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|action| action["session"] == "mine")
        .map(id_of)
        .expect("mine's screen is listed");
    assert_eq!(listed["actions"].as_array().unwrap().len(), 2, "{listed}");
    let list = waiting(&state, &listed["revision"]);
    let before = tool(&state, "get_session", json!({ "session": "other" }))
        .await
        .unwrap();
    assert_eq!(before["pending_actions"].as_array().unwrap().len(), 1);
    let session = {
        let (state, since) = (state.clone(), before["revision"].clone());
        tokio::spawn(async move {
            let arguments = json!({ "session": "other", "since": since, "timeout_seconds": 60 });
            tool(&state, "get_session", arguments).await.unwrap()
        })
    };
    // Both waits have read what there is and are parked.
    crate::test_support::clock::runtime_settled().await;

    answer(&state, &mine, "trust_parent_directory")
        .await
        .unwrap();

    // `woken` gives up before the waits' own deadline, so a return is a wake.
    let read = woken(session).await;
    assert_eq!(read["pending_actions"], json!([]), "{read}");
    assert_eq!(read["timed_out"], false);
    // The list may wake for the answered screen before the covered one has gone.
    let mut list = woken(list).await;
    while list["actions"] != json!([]) {
        assert_eq!(list["timed_out"], false, "{list}");
        list = woken(waiting(&state, &list["revision"])).await;
    }
}

/// An id names one launch's screen at one path.
#[tokio::test]
async fn an_answer_to_an_earlier_screen_is_refused() {
    for case in ["relaunched", "moved"] {
        let (state, dir, work) = state("external-trust-stale");
        let first_live = at_screen(&state, "mine");
        let earlier = id_of(&only(&state, "folder_trust").await);
        let received = dir.join("received");
        let later = match case {
            "relaunched" => {
                state.remove_live(&first_live);
                Some(answering(&state, &received))
            }
            _ => {
                state.store.delete_project("project-1").unwrap();
                insert_project_with_id(&state, "project-1", &work);
                state
                    .store
                    .insert_session(&project_session("mine", "workspace-1", None))
                    .unwrap();
                None
            }
        };
        let current = id_of(&only(&state, "folder_trust").await);
        assert_ne!(current, earlier, "{case}");

        gone(answer(&state, &earlier, "trust_project").await);
        assert!(sent(&received).is_empty(), "{case}");
        assert!(!consented(&state), "{case}");
        drop(later);
    }
}

#[tokio::test]
async fn an_answer_for_a_session_that_is_gone_is_refused() {
    let (state, _dir, _work) = state("external-trust-gone");
    let live = at_screen(&state, "mine");
    let id = id_of(&only(&state, "folder_trust").await);
    state.remove_live(&live);
    gone(answer(&state, &id, "trust_project").await);
    assert!(!consented(&state));
    assert!(actions(&state).await.is_empty());
}
