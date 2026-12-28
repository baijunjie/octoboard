//! The client against a holder that is only a script: what it does while a spawn is unconfirmed.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;

use super::*;
use crate::holder::protocol::{FromHolder, LastParting, SpawnSpec, ToHolder};
use crate::holder::registry::RegistryEntry;
#[cfg(target_os = "linux")]
use crate::platform::proc::Containment;
use crate::platform::term::Command;
#[cfg(target_os = "linux")]
use crate::test_support::cgroups::ChildCgroup;
#[cfg(unix)]
use crate::test_support::code_of;
use crate::test_support::{ScratchDir, PATIENCE};

/// What the scripted holder does once it has been asked to start a program.
#[derive(Clone, Copy)]
enum Answer {
    /// Fails the start, once released.
    Fail,
    /// Confirms the start, once released.
    Confirm,
    /// Goes away, once released.
    Vanish,
}

/// The welcome of a holder that runs no terminal.
fn welcome_text() -> String {
    welcome_text_of("test")
}

/// [`welcome_text`] from a holder of `version`.
fn welcome_text_of(version: &str) -> String {
    let welcome = FromHolder::Welcome {
        holder_id: "scripted".to_string(),
        instance_id: "instance".to_string(),
        version: version.to_string(),
        build_id: "test".to_string(),
        last_parting: LastParting::None,
        terminals: Vec::new(),
        facts: crate::platform::term::facts(),
        answers_offline: Vec::new(),
        handover: false,
        companions: false,
        draining: false,
    };
    serde_json::to_string(&welcome).unwrap()
}

/// A holder that welcomes the daemon with no terminals, and answers the first spawn as `answer`
/// says once `release` fires. Returns the port it listens on, and what fires once the spawn has
/// reached it.
async fn scripted_holder(
    answer: Answer,
    release: tokio::sync::oneshot::Receiver<()>,
) -> (u16, tokio::sync::oneshot::Receiver<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("a port");
    let port = listener.local_addr().unwrap().port();
    let (reached, spawn_reached) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
        let stream = crate::test_support::accepted_past_probes(&listener).await;
        let mut socket = tokio_tungstenite::accept_async(stream)
            .await
            .expect("a websocket");
        // The hello.
        socket.next().await;
        socket
            .send(Message::Text(welcome_text()))
            .await
            .expect("the welcome");
        let id = loop {
            match socket.next().await {
                Some(Ok(Message::Text(text))) => {
                    if let Ok(ToHolder::Spawn(spec)) = serde_json::from_str(&text) {
                        break spec.id;
                    }
                }
                _ => return,
            }
        };
        reached.send(()).ok();
        release.await.ok();
        let reply = match answer {
            Answer::Fail => FromHolder::SpawnFailed {
                id,
                error: "late failure".to_string(),
            },
            Answer::Confirm => FromHolder::Spawned {
                id,
                pid: 4242,
                identity: None,
            },
            Answer::Vanish => return,
        };
        socket
            .send(Message::Text(serde_json::to_string(&reply).unwrap()))
            .await
            .ok();
        // Held open until the daemon parts, so that its side ends only by what the test does.
        tokio::time::timeout(PATIENCE, async {
            while let Some(Ok(_)) = socket.next().await {}
        })
        .await
        .ok();
    });
    (port, spawn_reached)
}

fn holders_over(dir: &ScratchDir, port: u16) -> Holders {
    holders_over_process(dir, port, String::new())
}

/// [`holders_over`], with the holder's registry file naming `started` as its process.
fn holders_over_process(dir: &ScratchDir, port: u16, started: String) -> Holders {
    holders_placed(dir, port, started, Placement::Detached)
}

/// [`holders_over_process`], with each holder started in `placement`.
fn holders_placed(dir: &ScratchDir, port: u16, started: String, placement: Placement) -> Holders {
    Holders::new(ClientConfig {
        registry_dir: dir.join("holders"),
        exe: PathBuf::from("/x"),
        builds: None,
        range: Range::current(),
        login_session: None,
        relay: Arc::new(Unavailable),
        launch: Box::new(move |_, holder_id, registry_dir| {
            registry::write(
                registry_dir,
                &RegistryEntry {
                    holder_id: holder_id.to_string(),
                    pid: std::process::id(),
                    started: started.clone(),
                    port,
                    secret: "secret".to_string(),
                    version: "test".to_string(),
                    build_id: "test".to_string(),
                    exe: "/x".to_string(),
                    login_session: None,
                },
            )
            .map(|()| placement.into())
        }),
    })
    .expect("holders")
}

fn spec() -> SpawnSpec {
    SpawnSpec {
        id: "t1".to_string(),
        command: Command::new("/bin/true"),
        size: Size { rows: 24, cols: 80 },
        containment: None,
        kill_session_leftovers: false,
        meta: serde_json::Value::Null,
        companion: false,
    }
}

/// In-process holders of this client's build, so an adopted holder is eligible for new terminals
/// unless its welcome says it is draining.
fn holders_of_current_build(registry_dir: PathBuf) -> Holders {
    holders_of_current_build_in(registry_dir, None)
}

/// [`holders_of_current_build`], run in the graphical login session `session`.
fn holders_of_current_build_in(registry_dir: PathBuf, session: Option<u32>) -> Holders {
    Holders::new(ClientConfig {
        registry_dir,
        exe: std::env::current_exe().expect("the test executable"),
        builds: None,
        range: Range::current(),
        login_session: session,
        relay: Arc::new(Unavailable),
        launch: Box::new(|_, holder_id, registry_dir| {
            let config = crate::holder::server::HolderConfig {
                registry_dir: registry_dir.to_path_buf(),
                holder_id: holder_id.to_string(),
                version: env!("CARGO_PKG_VERSION").to_string(),
                build_id: crate::holder::build_id().to_string(),
                exe: std::env::current_exe()?,
                first_link_deadline: PATIENCE,
                relay_deadline: PATIENCE,
            };
            std::thread::spawn(move || {
                tokio::runtime::Builder::new_multi_thread()
                    .worker_threads(2)
                    .enable_all()
                    .build()
                    .expect("the holder's runtime")
                    .block_on(crate::holder::server::run(config))
                    .expect("the holder runs");
            });
            Ok(Placement::Detached.into())
        }),
    })
    .expect("holders")
}

/// Drain is permanent for a holder, even across daemon runs. Taking its terminals over must not
/// select it for new launches just because it is from the same build.
#[test]
fn an_adopted_draining_holder_of_this_build_keeps_old_terminals_but_gets_no_new_ones() {
    let dir = ScratchDir::new("client-adopt-draining-build");
    let registry_dir = dir.join("holders");
    let previous = holders_of_current_build(registry_dir.clone());
    let mut old_spec = spec();
    old_spec.command = crate::test_support::programs::sleep(60).term_command();
    let old = previous.spawn(old_spec).expect("the old terminal starts");
    let old_pid = old.pid().0 as i32;
    let _old_guard = crate::test_support::KillOnDrop(vec![old_pid]);
    let old_holder = old.held_at().holder_id;
    let link = locked(&previous.current).clone().expect("the current link");
    link.retire();
    // An answer after Drain establishes that the holder has processed it before the takeover.
    old.size()
        .expect("the draining holder still serves its terminal");
    std::mem::forget(old);
    // Parted from as a planned restart does: on Windows a holder keeps running only after a crash
    // or a planned restart, since an ordinary parting ends it
    // (`proc::holder_ends_at_ordinary_parting`).
    previous.part_planned();
    drop(previous);

    let next = holders_of_current_build(registry_dir.clone());
    let mut adoption = next.adopt_existing(unresolved());
    assert_eq!(adoption.found.len(), 1);
    let mut adopted = adoption.found.remove(0);
    assert_eq!(adopted.holder_id, old_holder);
    assert_eq!(adopted.build_id, crate::holder::build_id());
    assert_eq!(adopted.terminals.len(), 1);
    assert!(!adopted.terminals[0].held.is_from_other_build());
    assert!(crate::test_support::is_running(old_pid));

    let mut new_spec = spec();
    new_spec.id = "new".to_string();
    new_spec.command = crate::test_support::programs::sleep(60).term_command();
    let fresh = next
        .spawn(new_spec)
        .expect("a new holder takes the new terminal");
    let _fresh_guard = crate::test_support::KillOnDrop(vec![fresh.pid().0 as i32]);
    assert_ne!(fresh.held_at().holder_id, old_holder);
    assert_eq!(registry::list(&registry_dir).len(), 2);

    adopted.terminals.remove(0).held.end();
    wait_for(
        "the drained holder did not exit after its last terminal ended",
        || registry::read(&registry_dir, &old_holder).is_none(),
    );
    assert!(
        fresh.size().is_ok(),
        "the new holder still serves its terminal"
    );
    fresh.end();
    drop(next);
}

/// A holder of this very build, which new terminals would go to, gets none once its login session
/// is over, not even while it is still being ended.
#[test]
fn new_terminals_go_to_a_new_holder_once_the_login_session_of_the_old_one_is_over() {
    for (daemons, reused) in [(1, true), (2, false)] {
        let dir = ScratchDir::new("client-login-session");
        let registry_dir = dir.join("holders");
        let previous = holders_of_current_build(registry_dir.clone());
        let mut old_spec = spec();
        old_spec.command = crate::test_support::programs::sleep(60).term_command();
        let old = previous.spawn(old_spec).expect("the old terminal starts");
        let old_pid = old.pid().0 as i32;
        let _old_guard = crate::test_support::KillOnDrop(vec![old_pid]);
        let old_holder = old.held_at().holder_id;
        std::mem::forget(old);
        previous.part_planned();
        drop(previous);
        let mut entry = registry::read(&registry_dir, &old_holder).expect("the registry file");
        entry.login_session = Some(1);
        registry::write(&registry_dir, &entry).expect("the registry file");

        let next = holders_of_current_build_in(registry_dir.clone(), Some(daemons));
        let adoption = next.adopt_existing(unresolved());
        assert_eq!(adoption.found.len(), usize::from(reused), "{daemons}");
        let mut new_spec = spec();
        new_spec.id = "new".to_string();
        new_spec.command = crate::test_support::programs::sleep(60).term_command();
        let fresh = next.spawn(new_spec).expect("the new terminal starts");
        let _fresh_guard = crate::test_support::KillOnDrop(vec![fresh.pid().0 as i32]);
        assert_eq!(fresh.held_at().holder_id == old_holder, reused, "{daemons}");

        assert!(next.wait_endings(PATIENCE), "{daemons}");
        if !reused {
            wait_for("the old holder did not exit", || {
                registry::read(&registry_dir, &old_holder).is_none()
            });
            assert!(fresh.size().is_ok(), "the new holder serves its terminal");
        }
        for found in adoption.found {
            for terminal in found.terminals {
                terminal.held.end();
            }
        }
        fresh.end();
        drop(next);
    }
}

/// A holder that runs but cannot be linked to is ended by its process when its login session is
/// over, since it is not to be adopted once it can be; in the daemon's own session it is pending.
#[cfg(unix)]
#[test]
fn an_unreachable_holder_of_an_earlier_login_session_is_ended_by_its_process() {
    for (daemons, over) in [(1, false), (2, true)] {
        let dir = ScratchDir::new("client-login-unreachable");
        let registry_dir = dir.join("holders");
        let closed = crate::test_support::ClosedPort::new();
        let stand_in = StandIn::start();
        let pid = stand_in.pid as i32;
        let _guard = crate::test_support::KillOnDrop(vec![pid]);
        let mut entry = stand_in.entry("unreachable", closed.port());
        entry.login_session = Some(1);
        registry::write(&registry_dir, &entry).expect("the registry file");

        let next = holders_of_current_build_in(registry_dir.clone(), Some(daemons));
        let adoption = next.adopt_existing(unresolved());
        assert!(adoption.found.is_empty(), "{daemons}");
        if over {
            assert!(adoption.pending.is_empty(), "it is not tried again");
            assert_eq!(adoption.ending, vec!["unreachable".to_string()]);
            assert!(next.wait_endings(PATIENCE), "the ending was not confirmed");
            assert!(!crate::test_support::is_running(pid));
            assert!(registry::read(&registry_dir, "unreachable").is_none());
        } else {
            assert_eq!(adoption.pending, vec!["unreachable".to_string()]);
            assert!(adoption.ending.is_empty());
            assert!(crate::test_support::is_running(pid));
        }
        // Parted from as a planned restart does, which leaves a pending holder running.
        next.part_planned();
        drop(next);
        if over {
            stand_in.reaper.join().ok();
        } else {
            stand_in.end();
        }
    }
}

/// Runs the spawn on a thread, as the daemon's launch does, and says whether it has returned.
fn spawning(
    holders: Holders,
) -> (
    Arc<AtomicBool>,
    std::thread::JoinHandle<(Holders, Result<HeldTerminal>)>,
) {
    let returned = Arc::new(AtomicBool::new(false));
    let flag = returned.clone();
    let thread = std::thread::spawn(move || {
        let spawned = holders.spawn(spec());
        flag.store(true, Ordering::Release);
        (holders, spawned)
    });
    (returned, thread)
}

/// A start the holder has not confirmed is waited for, not given up on and started again: the
/// caller keeps what it claimed for the launch until the holder says, and a failure that comes
/// late is the answer.
#[tokio::test(flavor = "multi_thread")]
async fn an_unconfirmed_spawn_keeps_waiting_and_a_late_failure_ends_it() {
    let dir = ScratchDir::new("client-late-failure");
    let (release, released) = tokio::sync::oneshot::channel();
    let (port, reached) = scripted_holder(Answer::Fail, released).await;
    let (returned, thread) = spawning(holders_over(&dir, port));
    tokio::time::timeout(PATIENCE, reached)
        .await
        .expect("the spawn reached the holder")
        .unwrap();
    assert!(
        !returned.load(Ordering::Acquire),
        "the spawn was given up on before the holder answered"
    );
    release.send(()).unwrap();

    let (_holders, spawned) = tokio::task::spawn_blocking(move || thread.join().unwrap())
        .await
        .unwrap();
    let err = spawned.err().expect("the late failure is the answer");
    assert!(format!("{err:#}").contains("late failure"), "{err:#}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_late_confirmation_is_the_terminal() {
    let dir = ScratchDir::new("client-late-confirmation");
    let (release, released) = tokio::sync::oneshot::channel();
    let (port, reached) = scripted_holder(Answer::Confirm, released).await;
    let (returned, thread) = spawning(holders_over(&dir, port));
    tokio::time::timeout(PATIENCE, reached)
        .await
        .expect("the spawn reached the holder")
        .unwrap();
    assert!(!returned.load(Ordering::Acquire));
    release.send(()).unwrap();
    let (_holders, spawned) = tokio::task::spawn_blocking(move || thread.join().unwrap())
        .await
        .unwrap();
    assert_eq!(spawned.expect("confirmed").pid().0, 4242);
}

/// A holder that is gone with the start pending runs nothing, so the claim is let go.
#[tokio::test(flavor = "multi_thread")]
async fn a_holder_lost_with_a_spawn_pending_ends_the_wait() {
    let dir = ScratchDir::new("client-lost-holder");
    // Gone as soon as the spawn reached it, so with the start pending.
    let (release, released) = tokio::sync::oneshot::channel();
    release.send(()).unwrap();
    let (port, _reached) = scripted_holder(Answer::Vanish, released).await;
    let (_returned, thread) = spawning(holders_over(&dir, port));
    let started = Instant::now();
    let (_holders, spawned) = tokio::task::spawn_blocking(move || thread.join().unwrap())
        .await
        .unwrap();
    let err = spawned.err().expect("the link was lost");
    assert!(format!("{err:#}").contains("lost"), "{err:#}");
    assert!(started.elapsed() < PATIENCE);
}

/// A holder that welcomes the daemon once and hangs up, and takes no second connection. Its port
/// is a `ClosedPort`'s, which the caller keeps for as long as it expects connections refused: a
/// port the listener took from the system could be handed to a parallel test binding port 0 once
/// the listener is dropped.
#[cfg(unix)]
async fn one_shot_holder() -> (u16, crate::test_support::ClosedPort) {
    let closed = crate::test_support::ClosedPort::new();
    let port = closed.port();
    let listener = TcpListener::bind(("127.0.0.1", port))
        .await
        .expect("the port");
    tokio::spawn(async move {
        let stream = crate::test_support::accepted_past_probes(&listener).await;
        drop(listener);
        let mut socket = tokio_tungstenite::accept_async(stream)
            .await
            .expect("a websocket");
        socket.next().await;
        socket
            .send(Message::Text(welcome_text()))
            .await
            .expect("the welcome");
        socket.close(None).await.ok();
    });
    (port, closed)
}

/// A stand-in for a holder's process, which a registry file names by its identity, reaped as soon
/// as it ends, as the daemon reaps a holder it started.
#[cfg(unix)]
struct StandIn {
    pid: u32,
    started: String,
    reaper: std::thread::JoinHandle<std::io::Result<std::process::ExitStatus>>,
}

#[cfg(unix)]
impl StandIn {
    fn start() -> Self {
        let mut process = std::process::Command::new("sleep")
            .arg("60")
            .spawn()
            .expect("a process");
        let pid = process.id();
        let start = crate::platform::proc_table::start_of(pid as i32).expect("it runs");
        Self {
            pid,
            started: format!("{pid}:{start}"),
            reaper: std::thread::spawn(move || process.wait()),
        }
    }

    fn entry(&self, holder_id: &str, port: u16) -> RegistryEntry {
        RegistryEntry {
            holder_id: holder_id.to_string(),
            pid: self.pid,
            started: self.started.clone(),
            port,
            secret: "secret".to_string(),
            version: "test".to_string(),
            build_id: "test".to_string(),
            exe: "/x".to_string(),
            login_session: None,
        }
    }

    /// Ends the stand-in, as a holder that goes away does.
    fn end(self) {
        crate::test_support::kill(self.pid as i32);
        self.reaper.join().ok();
    }
}

/// A link that drops while the holder's process still runs, and cannot be opened again for now,
/// is pending: the holder is not ended, and the link is tried again in the background until the
/// holder is gone, when it is lost.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_link_that_cannot_be_opened_again_for_now_is_pending_and_never_ends_the_holder() {
    let dir = ScratchDir::new("client-link-dropped");
    let (port, _closed) = one_shot_holder().await;
    let stand_in = StandIn::start();
    let entry = stand_in.entry("dropped", port);
    // Its file is there: the holder did not end on its own.
    registry::write(&dir.join("holders"), &entry).unwrap();
    // The directory comes back out, so that the registry stays until the test ends.
    let (holders, link, dir) = tokio::task::spawn_blocking(move || {
        let holders = holders_over(&dir, port);
        let link = holders.connect(&entry).expect("linked");
        (holders, link, dir)
    })
    .await
    .unwrap();

    let pending = link.clone();
    assert!(crate::test_support::within(PATIENCE, move || pending.pending()).await);
    assert!(!link.alive());
    let retried = link.clone();
    assert!(
        crate::test_support::within(PATIENCE, move || {
            retried.reconnect_attempts.load(Ordering::Acquire) >= 3
        })
        .await,
        "the link was not tried again"
    );
    assert!(crate::test_support::is_running(stand_in.pid as i32));
    assert!(link.pending(), "a refused connection lost the link");

    stand_in.end();
    let lost = link.clone();
    assert!(crate::test_support::within(PATIENCE, move || lost.lost()).await);
    assert!(!link.alive());
    assert_eq!(link.connections(), 1);
    tokio::task::spawn_blocking(move || drop(holders))
        .await
        .unwrap();
    drop(dir);
}

/// A holder of this build's version that welcomes the first connection, turns the next `refused`
/// away, then welcomes again: one alive but too busy to take a link for a while. A running
/// daemon's probe of the port is not counted ([`crate::test_support::accepted_past_probes`]).
#[cfg(unix)]
async fn refusing_holder(refused: usize) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("a port");
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let mut accepted = 0;
        loop {
            // A port probe is not a link, and is not counted as one.
            let stream = crate::test_support::accepted_past_probes(&listener).await;
            accepted += 1;
            let welcomes = accepted == 1 || accepted > refused + 1;
            if !welcomes {
                drop(stream);
                continue;
            }
            let Ok(mut socket) = tokio_tungstenite::accept_async(stream).await else {
                continue;
            };
            socket.next().await;
            let welcome = welcome_text_of(env!("CARGO_PKG_VERSION"));
            socket.send(Message::Text(welcome)).await.ok();
            if accepted == 1 {
                // The first link drops at once.
                socket.close(None).await.ok();
                continue;
            }
            tokio::spawn(async move {
                tokio::time::timeout(PATIENCE, async {
                    while let Some(Ok(_)) = socket.next().await {}
                })
                .await
                .ok();
            });
        }
    });
    port
}

/// A holder that runs but turns connections away for a while is linked to again once it takes
/// one: the link was pending meanwhile, and nothing ended the holder.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_holder_that_refuses_connections_for_a_while_is_linked_to_again() {
    let dir = ScratchDir::new("client-refusing");
    let port = refusing_holder(3).await;
    let stand_in = StandIn::start();
    let entry = stand_in.entry("refusing", port);
    registry::write(&dir.join("holders"), &entry).unwrap();
    // The directory comes back out, so that the registry stays until the test ends.
    let (holders, link, dir) = tokio::task::spawn_blocking(move || {
        let holders = holders_over(&dir, port);
        let link = holders.connect(&entry).expect("linked");
        (holders, link, dir)
    })
    .await
    .unwrap();

    let deadline = Instant::now() + PATIENCE;
    while !(link.alive() && link.connections() == 2) {
        assert!(Instant::now() < deadline, "the link was not opened again");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(!link.pending());
    assert!(crate::test_support::is_running(stand_in.pid as i32));
    tokio::task::spawn_blocking(move || drop(holders))
        .await
        .unwrap();
    stand_in.end();
    drop(dir);
}

/// A holder that left no registry file ended on its own: its link is lost without being opened
/// again, and nothing is signalled, whatever process has the pid by now.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_link_that_drops_to_a_holder_without_a_registry_file_is_lost_and_nothing_is_signalled() {
    let dir = ScratchDir::new("client-no-file");
    let (port, _closed) = one_shot_holder().await;
    let mut stand_in = std::process::Command::new("sleep")
        .arg("60")
        .spawn()
        .expect("a process");
    let pid = stand_in.id();
    let start = crate::platform::proc_table::start_of(pid as i32).expect("it runs");
    let entry = RegistryEntry {
        holder_id: "ended-itself".to_string(),
        pid,
        started: format!("{pid}:{start}"),
        port,
        secret: "secret".to_string(),
        version: "test".to_string(),
        build_id: "test".to_string(),
        exe: "/x".to_string(),
        login_session: None,
    };
    // The directory comes back out, so that the registry stays until the test ends.
    let (holders, link, dir) = tokio::task::spawn_blocking(move || {
        let holders = holders_over(&dir, port);
        let link = holders.connect(&entry).expect("linked");
        (holders, link, dir)
    })
    .await
    .unwrap();

    let finished = link.clone();
    assert!(crate::test_support::within(PATIENCE, move || finished.lost()).await);
    assert_eq!(link.holder_signal_attempts.load(Ordering::Acquire), 0);
    assert_eq!(
        holders
            .shared
            .holder_signal_attempts
            .load(Ordering::Acquire),
        0
    );
    assert!(crate::test_support::is_running(pid as i32));
    assert_eq!(link.connections(), 1, "the link was opened again");
    stand_in.kill().ok();
    stand_in.wait().ok();
    tokio::task::spawn_blocking(move || drop(holders))
        .await
        .unwrap();
    drop(dir);
}

/// A holder in the registry whose process runs but that nobody answers for is not ended: it is
/// pending, tried again in the background, its registry file kept, and resolved as gone once its
/// process is.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_holder_that_runs_but_cannot_be_linked_to_is_pending_until_it_is_gone() {
    let dir = ScratchDir::new("client-unlinkable");
    // A port nothing listens on.
    let port = {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("a port");
        listener.local_addr().unwrap().port()
    };
    let stand_in = StandIn::start();
    let entry = stand_in.entry("unlinkable", port);
    let registry_dir = dir.join("holders");
    registry::write(&registry_dir, &entry).unwrap();
    let (resolved, resolutions) = std::sync::mpsc::channel();
    let on_resolved: OnResolved = Arc::new(move |resolution| {
        let gone = match resolution {
            Resolved::Gone { holder_id, .. } => holder_id,
            Resolved::Linked { found, .. } => panic!("linked to {}", found.holder_id),
        };
        resolved.send(gone).ok();
    });
    // The directory comes back out, so that the registry stays until the test ends.
    let (holders, adoption, dir) = tokio::task::spawn_blocking(move || {
        let holders = holders_over(&dir, port);
        let adoption = holders.adopt_existing(on_resolved);
        (holders, adoption, dir)
    })
    .await
    .unwrap();
    assert!(adoption.found.is_empty());
    assert_eq!(adoption.pending, vec!["unlinkable".to_string()]);
    let retried = holders.shared.clone();
    assert!(
        crate::test_support::within(PATIENCE, move || {
            retried.pending_attempts.load(Ordering::Acquire) >= 2
        })
        .await,
        "the holder was not tried again"
    );
    assert!(crate::test_support::is_running(stand_in.pid as i32));
    assert!(registry::read(&registry_dir, "unlinkable").is_some());

    stand_in.end();
    let gone = tokio::task::spawn_blocking(move || resolutions.recv_timeout(PATIENCE))
        .await
        .unwrap()
        .expect("resolved");
    assert_eq!(gone, "unlinkable");
    assert!(registry::read(&registry_dir, "unlinkable").is_none());
    tokio::task::spawn_blocking(move || drop(holders))
        .await
        .unwrap();
    drop(dir);
}

/// A holder that runs but turns the start's connections away is linked to once it takes one, and
/// taken over then, with the terminals it lists.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_holder_that_could_not_be_linked_to_at_start_is_taken_over_once_it_answers() {
    let dir = ScratchDir::new("client-late-link");
    // The start's one try and the first try after it are refused; the first connection, which
    // it welcomes, is the test's.
    let port = refusing_holder(2).await;
    {
        let (mut socket, _) =
            tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{port}/daemon"))
                .await
                .expect("the first connection");
        socket.send(Message::Text("{}".to_string())).await.ok();
        socket.next().await;
    }
    let stand_in = StandIn::start();
    // Named as the scripted holder's welcome names it.
    let entry = stand_in.entry("scripted", port);
    let registry_dir = dir.join("holders");
    registry::write(&registry_dir, &entry).unwrap();
    let (resolved, resolutions) = std::sync::mpsc::channel();
    let on_resolved: OnResolved = Arc::new(move |resolution| {
        let linked = match resolution {
            Resolved::Linked {
                holder_id,
                found,
                relays,
            } => {
                drop(relays);
                assert_eq!(found.holder_id, holder_id);
                Some(holder_id)
            }
            Resolved::Gone { .. } => None,
        };
        resolved.send(linked).ok();
    });
    // The directory comes back out, so that the registry stays until the test ends.
    let (holders, adoption, dir) = tokio::task::spawn_blocking(move || {
        let holders = holders_over(&dir, port);
        let adoption = holders.adopt_existing(on_resolved);
        (holders, adoption, dir)
    })
    .await
    .unwrap();
    assert!(adoption.found.is_empty());
    assert_eq!(adoption.pending, vec!["scripted".to_string()]);
    let linked = tokio::task::spawn_blocking(move || resolutions.recv_timeout(PATIENCE))
        .await
        .unwrap()
        .expect("resolved");
    assert_eq!(linked.as_deref(), Some("scripted"));
    assert!(crate::test_support::is_running(stand_in.pid as i32));
    tokio::task::spawn_blocking(move || drop(holders))
        .await
        .unwrap();
    stand_in.end();
    drop(dir);
}

/// Holders over a holder that turns the start's connections away and is then linked to in the
/// background, with the relays that link resolves with and the stand-in process the holder's
/// registry file names: ending the holder by its identity ends the stand-in.
#[cfg(unix)]
async fn linked_late(label: &str) -> (Holders, HeldRelays, StandIn, ScratchDir) {
    let dir = ScratchDir::new(label);
    // The start's one try and the first try after it are refused; the first connection, which
    // it welcomes, is this one's.
    let port = refusing_holder(2).await;
    {
        let (mut socket, _) =
            tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{port}/daemon"))
                .await
                .expect("the first connection");
        socket.send(Message::Text("{}".to_string())).await.ok();
        socket.next().await;
    }
    let stand_in = StandIn::start();
    // Named as the scripted holder's welcome names it.
    registry::write(&dir.join("holders"), &stand_in.entry("scripted", port)).unwrap();
    let (resolved, resolutions) = std::sync::mpsc::channel();
    let on_resolved: OnResolved = Arc::new(move |resolution| match resolution {
        Resolved::Linked {
            holder_id, relays, ..
        } => {
            assert_eq!(holder_id, "scripted");
            resolved.send(relays).ok();
        }
        Resolved::Gone { holder_id, .. } => panic!("{holder_id} is gone"),
    });
    let (holders, dir) = tokio::task::spawn_blocking(move || {
        let holders = holders_over(&dir, port);
        let adoption = holders.adopt_existing(on_resolved);
        assert_eq!(adoption.pending, vec!["scripted".to_string()]);
        (holders, dir)
    })
    .await
    .unwrap();
    let relays = tokio::task::spawn_blocking(move || resolutions.recv_timeout(PATIENCE))
        .await
        .unwrap()
        .expect("linked to");
    (holders, relays, stand_in, dir)
}

/// A holder linked to before a planned stop began and left to the next daemon once it has is
/// among the holders left to it, and an ordinary stop that escalates the planned stop takes its
/// link and ends it with the rest.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_holder_left_to_the_next_daemon_is_ended_by_the_escalation() {
    let (holders, relays, stand_in, dir) = linked_late("client-left-for-successor").await;
    let pid = stand_in.pid as i32;
    let (holders, relays) = tokio::task::spawn_blocking(move || {
        assert!(holders.versions().contains_key("scripted"));
        holders.begin_planned_stop();
        relays.leave_for_successor();
        assert!(holders.left_to_successor().contains("scripted"));
        // Still linked to: nothing parts from it until the stop does.
        assert!(holders.versions().contains_key("scripted"));
        assert!(crate::test_support::is_running(pid));

        holders.end_handed_over();
        assert!(!holders.versions().contains_key("scripted"));
        assert!(holders.left_to_successor().is_empty());
        (holders, relays)
    })
    .await
    .unwrap();
    assert!(
        !crate::test_support::is_running(pid),
        "the holder left to the next daemon was left running"
    );
    stand_in.reaper.join().ok();
    tokio::task::spawn_blocking(move || {
        drop(relays);
        drop(holders);
    })
    .await
    .unwrap();
    drop(dir);
}

/// A holder left to the next daemon once an ordinary stop has begun to end those left to it is
/// ended at once, by its verified process.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_holder_left_to_the_next_daemon_after_the_escalation_began_is_ended_at_once() {
    let (holders, relays, stand_in, dir) = linked_late("client-left-after-escalation").await;
    let pid = stand_in.pid as i32;
    let (holders, relays) = tokio::task::spawn_blocking(move || {
        holders.begin_planned_stop();
        // Nothing handed over or parted from yet: nothing to end.
        holders.end_handed_over();
        assert!(crate::test_support::is_running(pid));
        relays.leave_for_successor();
        assert!(holders.left_to_successor().is_empty());
        (holders, relays)
    })
    .await
    .unwrap();
    assert!(
        !crate::test_support::is_running(pid),
        "the holder left to the next daemon was left running"
    );
    stand_in.reaper.join().ok();
    tokio::task::spawn_blocking(move || {
        drop(relays);
        drop(holders);
    })
    .await
    .unwrap();
    drop(dir);
}

/// A holder whose process cannot be verified is gone once nothing listens on its port: its
/// registry file is removed.
#[tokio::test(flavor = "multi_thread")]
async fn a_holder_that_cannot_be_verified_and_is_not_listening_loses_its_registry_file() {
    let dir = ScratchDir::new("client-unverifiable-gone");
    // A port nothing listens on.
    let port = {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("a port");
        listener.local_addr().unwrap().port()
    };
    let registry_dir = dir.join("holders");
    write_unverifiable(&registry_dir, port);
    // The directory comes back out, so that the registry stays until the test ends.
    let (found, dir) = tokio::task::spawn_blocking(move || {
        let holders = holders_over(&dir, port);
        let found = holders.adopt_existing(unresolved()).found;
        drop(holders);
        (found, dir)
    })
    .await
    .unwrap();
    assert!(found.is_empty());
    assert!(registry::read(&registry_dir, "unverifiable").is_none());
    drop(dir);
}

/// A holder whose process cannot be verified and that cannot be linked to, though something
/// answers on its port, is left with its registry file, for a later start to try again: nothing
/// says it is gone.
#[tokio::test(flavor = "multi_thread")]
async fn a_holder_that_cannot_be_verified_or_linked_to_keeps_its_registry_file() {
    let dir = ScratchDir::new("client-unverifiable");
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("a port");
    let port = listener.local_addr().unwrap().port();
    // Takes every connection and drops it: it answers, and never welcomes.
    let answering = tokio::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            drop(socket);
        }
    });
    let registry_dir = dir.join("holders");
    write_unverifiable(&registry_dir, port);
    // The directory comes back out, so that the registry stays until the test ends.
    let (found, dir) = tokio::task::spawn_blocking(move || {
        let holders = holders_over(&dir, port);
        let found = holders.adopt_existing(unresolved()).found;
        drop(holders);
        (found, dir)
    })
    .await
    .unwrap();
    answering.abort();
    assert!(found.is_empty());
    assert!(registry::read(&registry_dir, "unverifiable").is_some());
    drop(dir);
}

fn write_unverifiable(registry_dir: &Path, port: u16) {
    registry::write(
        registry_dir,
        &RegistryEntry {
            holder_id: "unverifiable".to_string(),
            pid: 1,
            started: "no identity".to_string(),
            port,
            secret: "secret".to_string(),
            version: "test".to_string(),
            build_id: "test".to_string(),
            exe: "/x".to_string(),
            login_session: None,
        },
    )
    .unwrap();
}

/// A link that drops while the holder runs is opened again, and the terminal the holder runs stays
/// the session's: it answers over the new connection and has not exited, and its owner is told the
/// link was down.
#[tokio::test(flavor = "multi_thread")]
async fn a_link_that_drops_to_a_holder_that_runs_is_opened_again_with_its_terminals() {
    let dir = ScratchDir::new("client-relink");
    // Only the path goes in, so that the registry stays until the test ends.
    let into = dir.join("holders");
    let (holders, held, link) = tokio::task::spawn_blocking(move || {
        let holders = in_process(into).expect("holders");
        let mut spec = spec();
        spec.command = crate::test_support::programs::sleep(60).term_command();
        let held = holders.spawn(spec).expect("the program starts");
        let link = holders
            .current
            .lock()
            .unwrap()
            .clone()
            .expect("the current link");
        (holders, held, link)
    })
    .await
    .unwrap();

    let resumed = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counted = resumed.clone();
    held.on_resumed(move || {
        counted.fetch_add(1, Ordering::AcqRel);
    });
    link.drop_connection();
    let deadline = Instant::now() + PATIENCE;
    while !(link.connections() == 2 && link.alive()) {
        assert!(Instant::now() < deadline, "the link was not opened again");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    // The terminal's owner is told what it printed meanwhile went nowhere, once.
    while resumed.load(Ordering::Acquire) == 0 {
        assert!(Instant::now() < deadline, "the owner was never told");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(resumed.load(Ordering::Acquire), 1);
    tokio::task::spawn_blocking(move || {
        assert!(
            held.size().is_ok(),
            "the terminal answers over the new link"
        );
        assert_eq!(held.exited_unreaped(), Some(false));
        held.end();
        drop(holders);
    })
    .await
    .unwrap();
}

/// A link that drops again right after it was opened again is opened again once more, after a
/// pause: a short drop says nothing of whether the holder can go on, so it is not ended and the
/// terminal stays the session's, still running.
#[tokio::test(flavor = "multi_thread")]
async fn a_link_that_drops_again_right_after_it_was_opened_again_is_opened_again_after_a_pause() {
    let dir = ScratchDir::new("client-flapping");
    // Only the path goes in, so that the registry stays until the test ends.
    let into = dir.join("holders");
    let (holders, held, link) = tokio::task::spawn_blocking(move || {
        let holders = in_process(into).expect("holders");
        let mut spec = spec();
        spec.command = crate::test_support::programs::sleep(60).term_command();
        let held = holders.spawn(spec).expect("the program starts");
        let link = locked(&holders.current).clone().expect("the current link");
        (holders, held, link)
    })
    .await
    .unwrap();
    let _guard = crate::test_support::KillOnDrop(vec![held.pid().0 as i32]);

    link.drop_connection();
    let deadline = Instant::now() + PATIENCE;
    while !(link.connections() == 2 && link.alive()) {
        assert!(Instant::now() < deadline, "the link was not opened again");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    link.drop_connection();
    while !(link.connections() == 3 && link.alive()) {
        assert!(
            Instant::now() < deadline,
            "the link was not opened a third time"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(!link.pending());
    tokio::task::spawn_blocking(move || {
        assert_eq!(held.exited_unreaped(), Some(false));
        assert!(
            held.size().is_ok(),
            "the terminal answers over the new link"
        );
        held.end();
        drop(holders);
    })
    .await
    .unwrap();
}

/// A write too large for one frame goes in as several, and a failure partway counts the chunks
/// that went in whole with what the failing one got.
#[tokio::test(flavor = "multi_thread")]
async fn a_large_write_goes_in_chunks_and_a_failure_counts_what_went_in() {
    let dir = ScratchDir::new("client-chunked-write");
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("a port");
    let port = listener.local_addr().unwrap().port();
    let writes = Arc::new(std::sync::Mutex::new(Vec::<usize>::new()));
    let seen = writes.clone();
    tokio::spawn(async move {
        let stream = crate::test_support::accepted_past_probes(&listener).await;
        let mut socket = tokio_tungstenite::accept_async(stream)
            .await
            .expect("a websocket");
        socket.next().await;
        socket
            .send(Message::Text(welcome_text()))
            .await
            .expect("the welcome");
        while let Some(Ok(Message::Text(text))) = socket.next().await {
            let reply = match serde_json::from_str::<ToHolder>(&text) {
                Ok(ToHolder::Spawn(spec)) => FromHolder::Spawned {
                    id: spec.id,
                    pid: 4242,
                    identity: None,
                },
                Ok(ToHolder::Write { req, bytes, .. }) => {
                    let mut seen = seen.lock().unwrap();
                    seen.push(bytes.len());
                    // The second chunk fails after seven bytes.
                    let failed = seen.len() == 2;
                    FromHolder::Written {
                        req,
                        written: if failed { 7 } else { bytes.len() },
                        error: failed.then(|| crate::holder::protocol::WireError {
                            kind: "BrokenPipe".to_string(),
                            message: "stuck".to_string(),
                        }),
                    }
                }
                _ => continue,
            };
            socket
                .send(Message::Text(serde_json::to_string(&reply).unwrap()))
                .await
                .ok();
        }
    });
    let failed = tokio::task::spawn_blocking(move || {
        let holders = holders_over(&dir, port);
        let held = holders.spawn(spec()).expect("the terminal");
        let failed = held
            .write_raw(&vec![b'x'; 3 * 1024 * 1024])
            .expect_err("the second chunk fails");
        drop((held, holders));
        failed
    })
    .await
    .unwrap();
    assert_eq!(failed.written, 1024 * 1024 + 7);
    assert_eq!(*writes.lock().unwrap(), [1024 * 1024, 1024 * 1024]);
}

/// A holder whose welcome names another holder than its registry file cannot be read as the one
/// the file names: it is ended by its process, not taken over and not left pending.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_holder_whose_welcome_names_another_holder_is_ended() {
    let dir = ScratchDir::new("client-other-id");
    let port = refusing_holder(0).await;
    let stand_in = StandIn::start();
    let entry = stand_in.entry("not-the-scripted-one", port);
    let registry_dir = dir.join("holders");
    registry::write(&registry_dir, &entry).unwrap();
    let pid = stand_in.pid;
    let adoption = tokio::task::spawn_blocking(move || {
        let holders = holders_over(&dir, port);
        let adoption = holders.adopt_existing(unresolved());
        drop(holders);
        adoption
    })
    .await
    .unwrap();
    assert!(adoption.found.is_empty());
    // Being ended off the start, so that what it ran stays claimed until it is gone.
    assert!(adoption.pending.is_empty());
    assert_eq!(adoption.ending, vec!["not-the-scripted-one".to_string()]);
    let status = tokio::task::spawn_blocking(move || stand_in.reaper.join().unwrap())
        .await
        .unwrap()
        .expect("the process ended");
    assert!(!status.success(), "the holder {pid} was asked to end");
    // Ended off the start, which removes the file once the process is gone.
    let deadline = Instant::now() + PATIENCE;
    while registry::read(&registry_dir, "not-the-scripted-one").is_some() {
        assert!(
            Instant::now() < deadline,
            "the registry file was not removed"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// A run of dealing with a dropped connection that a newer one has overtaken (the connection it
/// opened again dropped at once) changes neither whether the link is pending nor whether it is
/// recovering: those are the newer run's.
#[tokio::test(flavor = "multi_thread")]
async fn an_overtaken_recovery_run_leaves_the_link_state_to_the_newer_one() {
    let dir = ScratchDir::new("client-overtaken-run");
    // Only the path goes in, so that the registry stays until the test ends.
    let into = dir.join("holders");
    let (holders, held, link) = tokio::task::spawn_blocking(move || {
        let holders = in_process(into).expect("holders");
        let mut spec = spec();
        spec.command = crate::test_support::programs::sleep(60).term_command();
        let held = holders.spawn(spec).expect("the program starts");
        let link = locked(&holders.current).clone().expect("the current link");
        (holders, held, link)
    })
    .await
    .unwrap();
    let _guard = crate::test_support::KillOnDrop(vec![held.pid().0 as i32]);

    let stale = link.next_recovery_run();
    let newer = link.next_recovery_run();
    link.wait_in_background(stale);
    assert!(!link.pending(), "an overtaken run made the link pending");
    link.wait_in_background(newer);
    assert!(link.pending());
    assert!(held.unlinked());
    tokio::task::spawn_blocking(move || drop((held, holders)))
        .await
        .unwrap();
}

/// A link taken over by a connection of this very daemon's run (one it gave up, whose handshake
/// got through late) is not lost to another daemon: it is opened again, its terminal still
/// running, and takes the holder back.
#[tokio::test(flavor = "multi_thread")]
async fn a_link_taken_over_by_its_own_run_is_opened_again() {
    let dir = ScratchDir::new("client-own-run");
    let registry_dir = dir.join("holders");
    // Only the path goes in, so that the registry stays until the test ends.
    let into = dir.join("holders");
    let (holders, held, link) = tokio::task::spawn_blocking(move || {
        let holders = in_process(into).expect("holders");
        let mut spec = spec();
        spec.command = crate::test_support::programs::sleep(60).term_command();
        let held = holders.spawn(spec).expect("the program starts");
        let link = locked(&holders.current).clone().expect("the current link");
        (holders, held, link)
    })
    .await
    .unwrap();
    let _guard = crate::test_support::KillOnDrop(vec![held.pid().0 as i32]);
    let entry = registry::list(&registry_dir)
        .into_iter()
        .next()
        .expect("the holder is registered");

    // A late connection of the same run takes the holder over, then goes away.
    {
        let url = format!(
            "ws://127.0.0.1:{}/daemon?secret={}",
            entry.port, entry.secret
        );
        let (mut socket, _) = tokio_tungstenite::connect_async(url)
            .await
            .expect("connected");
        let hello = ToHolder::Hello {
            version: env!("CARGO_PKG_VERSION").to_string(),
            build_id: crate::holder::build_id().to_string(),
            run_id: Some(link.run_id().to_string()),
            handed_over: Vec::new(),
        };
        socket
            .send(Message::Text(serde_json::to_string(&hello).unwrap()))
            .await
            .unwrap();
        socket.next().await;
    }
    let deadline = Instant::now() + PATIENCE;
    while !(link.connections() == 2 && link.alive()) {
        assert!(Instant::now() < deadline, "the link was not opened again");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    tokio::task::spawn_blocking(move || {
        assert_eq!(held.exited_unreaped(), Some(false));
        assert!(
            held.size().is_ok(),
            "the terminal answers over the new link"
        );
        held.end();
        drop(holders);
    })
    .await
    .unwrap();
}

/// A terminal handed over is the next daemon's: its output ends at the mark, after what was to be
/// replayed first, nothing this daemon does with it reaches the holder, it is never read as
/// exited, and a planned parting leaves it running for the next daemon, which finds its tail
/// marked by the handover. A handover that does not name its holder leaves it untouched.
#[test]
fn a_terminal_handed_over_is_left_alone_and_running_for_the_next_daemon() {
    let dir = ScratchDir::new("client-handover");
    let previous = in_process(dir.join("holders")).expect("holders");
    let mut spec = spec();
    spec.command = crate::test_support::programs::sleep(60).term_command();
    let held = previous.spawn(spec).expect("the program starts");
    let pid = held.pid().0 as i32;
    let _guard = crate::test_support::KillOnDrop(vec![pid]);
    let link = locked(&previous.current).clone().expect("the current link");
    held.replay_first(b"replayed".to_vec());
    let reader = held.reader();

    assert!(previous.hand_over("other", &[]).is_empty());
    assert!(!link.is_handed_over(&held.held_at().terminal_id));
    assert_eq!(
        previous.hand_over("tok", &[held.held_at().holder_id]),
        vec![held.held_at()]
    );
    let mut buf = [0u8; 64];
    assert_eq!(reader.read_chunk(&mut buf).unwrap(), Some(8));
    assert_eq!(&buf[..8], b"replayed");
    // Then what the program printed before the mark, and the end of the stream.
    while reader
        .read_chunk(&mut buf)
        .unwrap()
        .expect("the reader was stopped")
        > 0
    {}

    // Requests that would be sent and answered over a link that is there, made before the
    // terminal is hung up, so that only the handover keeps them from the holder.
    assert!(matches!(held.kill(), Sent::Gone));
    assert!(held.size().is_err(), "a request was answered");
    assert!(!held.kill_leftovers(&[]).complete, "a request was answered");
    // Input is refused, while the answers to the queries in the output before the mark still go
    // in: nobody else answers those.
    assert_eq!(held.write_raw(b"x").expect_err("input went in").written, 0);
    held.write_answers(b"\x1b[?6c")
        .expect("the answers to the output before the mark were refused");
    held.hang_up();
    previous.part_planned();
    link.settled();
    assert_eq!(held.exited_unreaped(), Some(false));
    drop(held);
    drop(previous);
    assert!(crate::test_support::is_running(pid));

    let next = in_process(dir.join("holders")).expect("holders");
    let mut found = next.adopt_existing(unresolved()).found;
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].last_parting, LastParting::Handover);
    let terminal = found[0].terminals.remove(0);
    assert_eq!(terminal.holder_id, found[0].holder_id);
    assert!(!terminal.exited);
    let told = terminal.handover.clone().expect("its tail was marked");
    assert_eq!((told.token.as_str(), told.truncated), ("tok", false));
    terminal.held.end();
    drop(next);
}

/// The next daemon is handed the history before the mark with the tail, and where the output
/// since the mark begins in it; a terminal no handover marked gives its whole tail.
#[cfg(unix)]
#[test]
fn a_handover_leaves_the_history_before_the_mark_in_the_tail_of_the_next_daemon() {
    let dir = ScratchDir::new("client-handover-history");
    let previous = in_process(dir.join("holders")).expect("holders");
    let mut spec = spec();
    let mut command = Command::new("/bin/sh");
    command.args(["-c", "printf history; exec sleep 60"]);
    spec.command = command;
    let held = previous.spawn(spec).expect("the program starts");
    let _guard = crate::test_support::KillOnDrop(vec![held.pid().0 as i32]);
    let reader = held.reader();
    let mut printed = Vec::new();
    let mut buf = [0u8; 64];
    while !String::from_utf8_lossy(&printed).contains("history") {
        let read = reader
            .read_chunk(&mut buf)
            .unwrap()
            .expect("the reader was stopped");
        printed.extend_from_slice(&buf[..read]);
    }
    assert_eq!(
        previous.hand_over("tok", &[held.held_at().holder_id]),
        vec![held.held_at()]
    );
    previous.part_planned();
    drop(held);
    drop(previous);

    let next = in_process(dir.join("holders")).expect("holders");
    let mut found = next.adopt_existing(unresolved()).found;
    let mut terminal = found[0].terminals.remove(0);
    assert!(String::from_utf8_lossy(&terminal.tail).contains("history"));
    let told = terminal.handover.clone().expect("its tail was marked");
    assert_eq!(told.since as usize, terminal.tail.len());
    assert!(terminal.since_handover().is_empty());
    // Taken as the tail of a terminal no handover marked.
    terminal.handover = None;
    assert_eq!(terminal.since_handover(), terminal.tail.as_slice());
    terminal.held.end();
    drop(next);
}

/// How many times `needle` occurs in `haystack`.
#[cfg(unix)]
fn occurrences(haystack: &[u8], needle: &[u8]) -> usize {
    haystack
        .windows(needle.len())
        .filter(|window| *window == needle)
        .count()
}

/// A link that drops after a handover and is opened again by the same daemon, only to part over
/// it, leaves the terminal it handed over unlinked: the holder goes on answering the queries it
/// answers while no daemon is linked, once each, the queries it does not answer are answered by
/// nobody before the next daemon, and the next daemon finds the output since the mark starting
/// exactly where it did.
#[cfg(unix)]
#[test]
fn a_link_opened_again_after_a_handover_leaves_the_terminal_it_handed_over_unlinked() {
    let dir = ScratchDir::new("client-handover-relink");
    let previous = in_process(dir.join("holders")).expect("holders");
    let (go, heard) = (dir.join("go"), dir.join("heard"));
    let mut spec = spec();
    let mut command = Command::new("/bin/sh");
    command.args([
        std::ffi::OsStr::new("-c"),
        std::ffi::OsStr::new(
            "stty raw -echo; printf ready; while [ ! -e \"$1\" ]; do sleep 0.02; done; \
             printf '\\033[c\\033[6n'; exec cat > \"$2\"",
        ),
        std::ffi::OsStr::new("sh"),
        go.as_os_str(),
        heard.as_os_str(),
    ]);
    spec.command = command;
    let held = previous.spawn(spec).expect("the program starts");
    let _guard = crate::test_support::KillOnDrop(vec![held.pid().0 as i32]);
    let link = locked(&previous.current).clone().expect("the current link");
    let reader = held.reader();
    let mut printed = Vec::new();
    let mut buf = [0u8; 64];
    while !String::from_utf8_lossy(&printed).contains("ready") {
        let read = reader
            .read_chunk(&mut buf)
            .unwrap()
            .expect("the reader was stopped");
        printed.extend_from_slice(&buf[..read]);
    }
    assert_eq!(
        previous.hand_over("tok", &[held.held_at().holder_id]),
        vec![held.held_at()]
    );
    while reader
        .read_chunk(&mut buf)
        .unwrap()
        .expect("the reader was stopped")
        > 0
    {}

    link.drop_connection();
    let deadline = Instant::now() + PATIENCE;
    while !(link.connections() == 2 && link.alive()) {
        assert!(Instant::now() < deadline, "the link was not opened again");
        std::thread::sleep(Duration::from_millis(20));
    }
    // Answered over the new connection: the holder has dealt with its handshake by then.
    let answered = link.request(Some(PATIENCE), |req| ToHolder::Query {
        id: "nobody".into(),
        req,
        what: crate::holder::protocol::QueryKind::Size,
    });
    assert!(
        matches!(
            answered,
            Some(FromHolder::Answer {
                answer: crate::holder::protocol::Answer::UnknownTerminal,
                ..
            })
        ),
        "{answered:?}"
    );

    // The program asks while the old run is linked again.
    std::fs::write(&go, "").expect("the go file");
    let answer: &[u8] = b"\x1b[?6c";
    let deadline = Instant::now() + PATIENCE;
    while occurrences(&std::fs::read(&heard).unwrap_or_default(), answer) == 0 {
        assert!(
            Instant::now() < deadline,
            "the holder did not answer the device attributes"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    // The child records input asynchronously and emits no end-of-input marker.
    const DUPLICATE_ANSWER_WINDOW: Duration = Duration::from_millis(300);
    std::thread::sleep(DUPLICATE_ANSWER_WINDOW);
    let input = std::fs::read(&heard).expect("what the program heard");
    assert_eq!(occurrences(&input, answer), 1, "{input:?}");
    // The cursor position is left to the next daemon, which replays it from the tail.
    assert!(!input.contains(&b'R'), "{input:?}");

    held.hang_up();
    previous.part_planned();
    drop(held);
    drop(previous);

    let next = in_process(dir.join("holders")).expect("holders");
    let mut found = next.adopt_existing(unresolved()).found;
    let terminal = found[0].terminals.remove(0);
    // What the holder answered, the next daemon's replay of the tail leaves alone.
    assert!(terminal
        .answers_offline
        .contains(&crate::holder::protocol::OfflineAnswer::PrimaryDeviceAttributes));
    let told = terminal.handover.clone().expect("its tail was marked");
    assert_eq!((told.token.as_str(), told.truncated), ("tok", false));
    let (history, since_mark) = terminal.tail.split_at(told.since as usize);
    assert!(String::from_utf8_lossy(history).contains("ready"));
    assert!(
        terminal.since_handover().starts_with(b"\x1b[c\x1b[6n"),
        "{since_mark:?}"
    );
    terminal.held.end();
    drop(next);
}

/// A holder whose welcome does not say it carries out a handover, from a build before it, is
/// never sent one, and hands nothing over.
#[tokio::test(flavor = "multi_thread")]
async fn a_holder_that_does_not_carry_out_a_handover_is_not_sent_one() {
    let dir = ScratchDir::new("client-no-handover");
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("a port");
    let port = listener.local_addr().unwrap().port();
    let received = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let seen = received.clone();
    tokio::spawn(async move {
        let stream = crate::test_support::accepted_past_probes(&listener).await;
        let mut socket = tokio_tungstenite::accept_async(stream)
            .await
            .expect("a websocket");
        socket.next().await;
        socket
            .send(Message::Text(welcome_text()))
            .await
            .expect("the welcome");
        while let Some(Ok(Message::Text(text))) = socket.next().await {
            seen.lock().unwrap().push(text);
        }
    });
    let handed = tokio::task::spawn_blocking(move || {
        let holders = holders_over(&dir, port);
        let link = holders.link().expect("linked");
        let handed = holders.hand_over("tok", &[link.welcome().holder_id.clone()]);
        assert!(link.alive());
        drop(holders);
        handed
    })
    .await
    .unwrap();
    assert!(handed.is_empty());
    assert!(
        !received
            .lock()
            .unwrap()
            .iter()
            .any(|text| text.contains(r#""type":"handover""#)),
        "{received:?}"
    );
}

/// An ordinary stop that follows a planned parting ends the holders parted from, by their
/// verified process, a holder that could not be linked to among them, and forgets them, so that a
/// second call ends none.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn an_ordinary_stop_after_a_planned_parting_ends_the_holders_parted_from() {
    let dir = ScratchDir::new("client-planned-then-ordinary");
    // A port nothing listens on.
    let port = {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("a port");
        listener.local_addr().unwrap().port()
    };
    let stand_in = StandIn::start();
    let pid = stand_in.pid as i32;
    let entry = stand_in.entry("unlinkable", port);
    registry::write(&dir.join("holders"), &entry).unwrap();
    let holders = tokio::task::spawn_blocking(move || {
        let holders = holders_over(&dir, port);
        let adoption = holders.adopt_existing(unresolved());
        assert_eq!(adoption.pending, vec!["unlinkable".to_string()]);
        holders.part_planned();
        assert!(holders.left_to_successor().contains("unlinkable"));
        holders.end_handed_over();
        assert!(holders.left_to_successor().is_empty());
        // Nothing is left to end.
        holders.end_handed_over();
        (holders, dir)
    })
    .await
    .unwrap();
    assert!(
        !crate::test_support::is_running(pid),
        "the holder parted from was left running"
    );
    stand_in.reaper.join().ok();
    tokio::task::spawn_blocking(move || drop(holders))
        .await
        .unwrap();
}

/// A planned parting ends no holder: one that runs but cannot be linked to stops being tried and
/// is left running, with its registry file, and the ordinary stop that follows finds nothing to
/// end.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_planned_parting_leaves_a_holder_that_cannot_be_linked_to_running() {
    let dir = ScratchDir::new("client-planned-pending");
    // A port nothing listens on.
    let port = {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("a port");
        listener.local_addr().unwrap().port()
    };
    let stand_in = StandIn::start();
    let entry = stand_in.entry("unlinkable", port);
    let registry_dir = dir.join("holders");
    registry::write(&registry_dir, &entry).unwrap();
    let dir = tokio::task::spawn_blocking(move || {
        let holders = holders_over(&dir, port);
        let adoption = holders.adopt_existing(unresolved());
        assert_eq!(adoption.pending, vec!["unlinkable".to_string()]);
        holders.part_planned();
        // What the daemon's ordinary stop does next.
        drop(holders);
        dir
    })
    .await
    .unwrap();
    // The holder process does not acknowledge the decision to leave it running.
    const HOLDER_SURVIVAL_WINDOW: Duration = Duration::from_millis(500);
    tokio::time::sleep(HOLDER_SURVIVAL_WINDOW).await;
    assert!(
        crate::test_support::is_running(stand_in.pid as i32),
        "the holder was ended"
    );
    assert!(registry::read(&registry_dir, "unlinkable").is_some());
    stand_in.end();
    drop(dir);
}

/// The welcome of a holder that runs companions.
fn welcome_text_running_companions() -> String {
    let mut welcome: serde_json::Value = serde_json::from_str(&welcome_text()).unwrap();
    welcome["companions"] = serde_json::Value::Bool(true);
    welcome.to_string()
}

/// A holder that welcomes the daemon with `welcome` and answers a launch's key, a companion's
/// start and a spawn. With `hangs_up_on_spawn`, once it has answered the spawn it removes its
/// registry files from `registry_dir`, when given, and hangs up, as a holder that ends on its own
/// does (one that leaves its files is a holder that cannot be reached for now). With
/// `ends_companion_on_spawn`, it also tells, over the link it keeps, that the terminal the spawn
/// started has exited and so has the companion bound to it. Returns the port it listens on and
/// every frame it received.
async fn launch_holder(
    welcome: String,
    registry_dir: Option<PathBuf>,
    hangs_up_on_spawn: bool,
    ends_companion_on_spawn: bool,
) -> (u16, Arc<std::sync::Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("a port");
    let port = listener.local_addr().unwrap().port();
    let received = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let seen = received.clone();
    tokio::spawn(async move {
        let stream = crate::test_support::accepted_past_probes(&listener).await;
        let mut socket = tokio_tungstenite::accept_async(stream)
            .await
            .expect("a websocket");
        socket.next().await;
        socket
            .send(Message::Text(welcome))
            .await
            .expect("the welcome");
        while let Some(Ok(Message::Text(text))) = socket.next().await {
            seen.lock().unwrap().push(text.clone());
            let mut ended = Vec::new();
            let (reply, vanishes) = match serde_json::from_str::<ToHolder>(&text) {
                Ok(ToHolder::IssueLaunch { req, .. }) => (
                    Some(FromHolder::LaunchIssued {
                        req,
                        key: Some("key".to_string()),
                    }),
                    false,
                ),
                Ok(ToHolder::StartCompanion { req, .. }) => (
                    Some(FromHolder::CompanionStarted {
                        req,
                        pid: Some(4242),
                        identity: None,
                        port: None,
                        error: None,
                    }),
                    false,
                ),
                Ok(ToHolder::Spawn(spec)) => {
                    if ends_companion_on_spawn {
                        ended.push(FromHolder::Exited {
                            id: spec.id.clone(),
                            output_open: false,
                        });
                        ended.push(FromHolder::CompanionEnded {
                            id: spec.id.clone(),
                        });
                    }
                    (
                        Some(FromHolder::Spawned {
                            id: spec.id,
                            pid: 4343,
                            identity: None,
                        }),
                        hangs_up_on_spawn,
                    )
                }
                _ => (None, false),
            };
            for reply in reply.into_iter().chain(ended) {
                socket
                    .send(Message::Text(serde_json::to_string(&reply).unwrap()))
                    .await
                    .ok();
            }
            if vanishes {
                if let Some(dir) = &registry_dir {
                    for entry in registry::list(dir) {
                        registry::remove(dir, &entry.holder_id);
                    }
                }
                socket.close(None).await.ok();
                return;
            }
        }
    });
    (port, received)
}

/// A holder whose welcome does not advertise companions, as those of builds that predate them do,
/// is sent no frame of theirs: the launch has no companion to start, and its requests for one fail
/// on the daemon's side.
#[tokio::test(flavor = "multi_thread")]
async fn a_launch_in_a_holder_that_runs_no_companions_is_told_so_and_sends_none() {
    let dir = ScratchDir::new("client-no-companions");
    let (port, received) = launch_holder(welcome_text(), None, false, false).await;
    tokio::task::spawn_blocking(move || {
        let holders = holders_over(&dir, port);
        let issued = holders
            .issue_launch("s", None)
            .expect("the holder issues the launch's credentials");
        assert!(!issued.companions);
        let error = issued
            .open_endpoint(EndpointKind::Loopback)
            .expect_err("no endpoint is asked of a holder that runs no companions");
        assert!(format!("{error:#}").contains("no companions"), "{error:#}");
        issued
            .start_companion(
                Command::new("/bin/true"),
                Ready::SocketExists,
                Duration::from_secs(1),
                None,
            )
            .err()
            .expect("no companion is started in such a holder");
        issued
            .end_companion()
            .expect_err("no companion is ended in such a holder");
        // The revoke is the last frame the launch sends, so all it sent before has arrived once it
        // has.
        drop(issued);
        wait_for("the revoke never arrived", || {
            received
                .lock()
                .unwrap()
                .iter()
                .any(|text| text.contains(r#""type":"revoke_launch""#))
        });
        let texts = received.lock().unwrap().clone();
        for kind in ["open_endpoint", "start_companion", "end_companion"] {
            assert!(
                !texts
                    .iter()
                    .any(|text| text.contains(&format!(r#""type":"{kind}""#))),
                "a {kind} frame was sent: {texts:?}"
            );
        }
        drop(holders);
    })
    .await
    .unwrap();
}

/// A started companion in a holder `launch_holder` scripts, bound by a terminal spawned for it.
fn bound_companion(link: &Arc<Link>) -> (HeldCompanion, HeldTerminal) {
    let (companion, started_port) = link
        .start_companion(
            "t1",
            Command::new("/bin/true"),
            Ready::SocketExists,
            PATIENCE,
            None,
        )
        .expect("the holder starts the companion");
    assert_eq!(started_port, None);
    let terminal = link
        .spawn(SpawnSpec {
            companion: true,
            ..spec()
        })
        .expect("the holder starts the terminal");
    (companion, terminal)
}

/// Waits until `done`, which is told what the test is waiting for if it never comes.
fn wait_for(what: &str, done: impl FnMut() -> bool) {
    assert!(crate::session::wait::wait_for(PATIENCE, done), "{what}");
}

/// A holder gone for good takes the companion its terminal bound with it: here the holder ends on
/// its own, leaving no registry file, once the terminal is started.
#[tokio::test(flavor = "multi_thread")]
async fn a_bound_companion_reads_as_exited_once_the_link_to_its_holder_is_lost_for_good() {
    let dir = ScratchDir::new("client-companion-lost");
    let registry_dir = dir.join("holders");
    let (port, _) = launch_holder(
        welcome_text_running_companions(),
        Some(registry_dir),
        true,
        false,
    )
    .await;
    tokio::task::spawn_blocking(move || {
        let holders = holders_over(&dir, port);
        let link = holders.link().expect("linked");
        let (companion, terminal) = bound_companion(&link);
        wait_for(
            "the holder was lost and the companion still reads as running",
            || companion.exited(),
        );
        drop((terminal, companion, link, holders));
    })
    .await
    .unwrap();
}

/// A link that is only pending leaves the companion its terminal bound as it was, and it reads as
/// exited once the holder is gone: the holder's process runs meanwhile, with its registry file.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_bound_companion_stays_while_the_link_is_pending_and_exits_once_the_holder_is_gone() {
    let dir = ScratchDir::new("client-companion-pending");
    let (port, _) = launch_holder(welcome_text_running_companions(), None, true, false).await;
    let stand_in = StandIn::start();
    let entry = stand_in.entry("dropped", port);
    registry::write(&dir.join("holders"), &entry).unwrap();
    let (holders, link, companion, terminal, dir) = tokio::task::spawn_blocking(move || {
        let holders = holders_over(&dir, port);
        let link = holders.connect(&entry).expect("linked");
        let (companion, terminal) = bound_companion(&link);
        (holders, link, companion, terminal, dir)
    })
    .await
    .unwrap();
    let pending = link.clone();
    assert!(crate::test_support::within(PATIENCE, move || pending.pending()).await);
    assert!(!companion.exited(), "a pending link made it read as exited");

    stand_in.end();
    let lost = link.clone();
    assert!(crate::test_support::within(PATIENCE, move || lost.lost()).await);
    assert!(companion.exited());
    tokio::task::spawn_blocking(move || drop((terminal, companion, link, holders)))
        .await
        .unwrap();
    drop(dir);
}

/// A planned parting leaves the companions as they were: they are the next daemon's.
#[tokio::test(flavor = "multi_thread")]
async fn a_planned_parting_leaves_a_bound_companion_not_exited() {
    let dir = ScratchDir::new("client-companion-parting");
    let (port, _) = launch_holder(welcome_text_running_companions(), None, false, false).await;
    tokio::task::spawn_blocking(move || {
        let holders = holders_over(&dir, port);
        let link = holders.link().expect("linked");
        let (companion, terminal) = bound_companion(&link);
        link.part(true);
        wait_for("the link stayed alive after the parting", || !link.alive());
        // The link is recovering until what the end of the connection does is done.
        link.settled();
        assert!(
            !companion.exited(),
            "a planned parting made the companion read as exited"
        );
        drop((terminal, companion, link, holders));
    })
    .await
    .unwrap();
}

/// The credentials a holder issued name the holder that issued them by its registry file's
/// process, which is where the launch's group is placed.
#[test]
fn an_issued_launch_names_the_holder_that_issued_it() {
    let dir = ScratchDir::new("client-issued-holder");
    let registry_dir = dir.join("holders");
    let holders = in_process(registry_dir.clone()).expect("holders");
    let issued = holders.issue_launch("s1", None).expect("credentials");
    let entries = registry::list(&registry_dir);
    assert_eq!(entries.len(), 1);
    let listed = ProcessIdentity::parse(&entries[0].started).expect("the holder's process");
    assert_eq!(issued.holder(), Some(listed));
    // The holders of the tests run in this process.
    assert_eq!(listed.pid.0, std::process::id());
}

/// The launches' groups of a holder that runs in a cgroup of its own (a systemd user unit) are
/// found below it: a daemon that adopts the holder looks there from then on, though it cannot
/// link to the holder yet.
#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread")]
async fn adopting_a_holder_has_the_groups_below_its_cgroup_found_again() {
    let Some(cgroup) = ChildCgroup::new("adopt-note") else {
        return;
    };
    let dir = ScratchDir::new("client-adopt-note");
    // A port nothing listens on, so that the holder is only found pending.
    let port = {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("a port");
        listener.local_addr().unwrap().port()
    };
    let stand_in = StandIn::start();
    cgroup.adopt(stand_in.pid).expect("the holder is moved");
    let registry_dir = dir.join("holders");
    registry::write(&registry_dir, &stand_in.entry("noted-host", port)).unwrap();
    cgroup.make_launch_dir("adopt-note", "l1");
    assert_eq!(
        Containment::reopen("adopt-note", "l1").and_then(|c| c.members()),
        None,
        "found before the holder was adopted"
    );

    let (holders, adoption, dir) = tokio::task::spawn_blocking(move || {
        let holders = holders_over(&dir, port);
        let adoption = holders.adopt_existing(unresolved());
        (holders, adoption, dir)
    })
    .await
    .unwrap();
    assert_eq!(adoption.pending, vec!["noted-host".to_string()]);
    assert!(Containment::leftovers("adopt-note").contains(&"l1".to_string()));
    let reopened = Containment::reopen("adopt-note", "l1").expect("the launch");
    assert_eq!(reopened.members(), Some(Vec::new()));
    drop(reopened);

    stand_in.end();
    tokio::task::spawn_blocking(move || drop((holders, adoption)))
        .await
        .unwrap();
    drop((dir, cgroup));
}

/// Linking to a holder, here one the daemon started, has the groups below the cgroup it runs in
/// found again.
#[cfg(target_os = "linux")]
#[tokio::test(flavor = "multi_thread")]
async fn linking_to_a_holder_has_the_groups_below_its_cgroup_found_again() {
    let Some(cgroup) = ChildCgroup::new("connect-note") else {
        return;
    };
    let dir = ScratchDir::new("client-connect-note");
    let stand_in = StandIn::start();
    cgroup.adopt(stand_in.pid).expect("the holder is moved");
    cgroup.make_launch_dir("connect-note", "l2");
    assert_eq!(
        Containment::reopen("connect-note", "l2").and_then(|c| c.members()),
        None,
        "found before the holder was linked to"
    );

    let (release, released) = tokio::sync::oneshot::channel();
    let (port, reached) = scripted_holder(Answer::Confirm, released).await;
    let (_returned, thread) = spawning(holders_over_process(&dir, port, stand_in.started.clone()));
    tokio::time::timeout(PATIENCE, reached)
        .await
        .expect("the spawn reached the holder")
        .unwrap();
    assert_eq!(
        Containment::reopen("connect-note", "l2").and_then(|c| c.members()),
        Some(Vec::new())
    );

    release.send(()).unwrap();
    let (holders, spawned) = tokio::task::spawn_blocking(move || thread.join().unwrap())
        .await
        .unwrap();
    spawned.expect("confirmed");
    stand_in.end();
    tokio::task::spawn_blocking(move || drop(holders))
        .await
        .unwrap();
    drop((dir, cgroup));
}

/// A holder started inside the daemon's own systemd service counts from the moment its launch
/// returns, while its registry file is waited for, and no longer once its start has failed.
#[cfg(unix)]
#[test]
fn a_holder_started_in_the_daemons_service_counts_while_it_starts_and_not_once_its_start_failed() {
    let dir = ScratchDir::new("client-in-service-starting");
    let registry = dir.join("holders");
    // The launch registers nothing: the start waits for the registry file.
    let holders = Arc::new(
        Holders::new(ClientConfig {
            registry_dir: registry.clone(),
            exe: PathBuf::from("/x"),
            builds: None,
            range: Range::current(),
            login_session: None,
            relay: Arc::new(Unavailable),
            launch: Box::new(|_, _, _| Ok(Placement::InDaemonService.into())),
        })
        .expect("holders"),
    );
    assert!(
        !holders.runs_programs_in_service(),
        "nothing is started yet"
    );

    let starting = holders.clone();
    let start = std::thread::spawn(move || starting.link().map(|_| ()));
    let deadline = Instant::now() + PATIENCE;
    let holder_id = loop {
        if let Some(holder_id) = locked(&holders.shared.in_service)
            .holders
            .keys()
            .next()
            .cloned()
        {
            break holder_id;
        }
        assert!(Instant::now() < deadline, "the launch was not reached");
        std::thread::sleep(Duration::from_millis(10));
    };
    assert!(
        holders.runs_programs_in_service(),
        "a holder whose start is waiting for its registry file counts"
    );

    // Its file names a port nothing listens on, so that linking to it fails.
    let closed = crate::test_support::ClosedPort::new();
    registry::write(
        &registry,
        &RegistryEntry {
            holder_id,
            pid: std::process::id(),
            started: String::new(),
            port: closed.port(),
            secret: "secret".to_string(),
            version: "test".to_string(),
            build_id: "test".to_string(),
            exe: "/x".to_string(),
            login_session: None,
        },
    )
    .expect("the registry file");
    assert!(start.join().unwrap().is_err(), "the link was refused");
    assert!(
        !holders.runs_programs_in_service(),
        "a holder whose start failed counts"
    );
}

/// A holder started inside the daemon's own systemd service counts only while it runs a terminal
/// of this daemon: one with nothing to run, which the service's stop would end for nothing, does
/// not. One started in a unit of its own, or detached outside the service, never counts.
#[cfg(unix)]
#[test]
fn a_linked_holder_in_the_daemons_service_counts_while_it_runs_a_terminal() {
    for (placement, counts) in [
        (Placement::OwnUnit, false),
        (Placement::Detached, false),
        (Placement::InDaemonService, true),
    ] {
        let dir = ScratchDir::new("client-in-service-terminal");
        let holders = test_holders::in_process_placed(
            dir.join("holders"),
            Arc::new(Unavailable),
            env!("CARGO_PKG_VERSION"),
            Range::current(),
            placement,
        )
        .expect("holders");
        holders.link().expect("the holder starts");
        assert!(
            !holders.runs_programs_in_service(),
            "a holder started as {placement:?} with no terminal counts"
        );

        let terminal = holders.spawn(sleeping_spec()).expect("the terminal starts");
        assert_eq!(
            holders.runs_programs_in_service(),
            counts,
            "a holder started as {placement:?} that runs a terminal counts as in the daemon's service"
        );

        terminal.end();
        drop(terminal);
        let deadline = Instant::now() + PATIENCE;
        while holders.runs_programs_in_service() {
            assert!(
                Instant::now() < deadline,
                "a holder that runs no terminal any more still counts"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        drop(holders);
        drop(dir);
    }
}

/// A sleeping terminal's spec.
#[cfg(unix)]
fn sleeping_spec() -> SpawnSpec {
    let mut sleeping = spec();
    sleeping.command = crate::test_support::programs::sleep(60).term_command();
    sleeping
}

/// A sleeping terminal's spec under another id, for a second terminal while the first runs: a
/// holder refuses a terminal of an id it already spawned.
#[cfg(unix)]
fn second_sleeping_spec() -> SpawnSpec {
    SpawnSpec {
        id: "t2".to_string(),
        ..sleeping_spec()
    }
}

/// A restart is claimed only where no holder in the daemon's service runs a program, and a claim
/// refused changes nothing: a program is still admitted after it.
#[cfg(unix)]
#[test]
fn a_restart_claim_is_refused_while_a_holder_in_the_daemons_service_runs_a_program() {
    let dir = ScratchDir::new("client-claim-refused");
    let holders = test_holders::in_process_placed(
        dir.join("holders"),
        Arc::new(Unavailable),
        env!("CARGO_PKG_VERSION"),
        Range::current(),
        Placement::InDaemonService,
    )
    .expect("holders");
    let terminal = holders.spawn(sleeping_spec()).expect("the terminal starts");
    assert!(
        holders.claim_planned_stop().is_none(),
        "a running terminal was claimed over"
    );
    assert_eq!(
        locked(&holders.shared.in_service).stop_claims,
        0,
        "a refused claim was kept"
    );
    let second = holders
        .spawn(second_sleeping_spec())
        .expect("a program is admitted after a refused claim");

    for terminal in [terminal, second] {
        terminal.end();
        drop(terminal);
    }
    let deadline = Instant::now() + PATIENCE;
    while holders.runs_programs_in_service() {
        assert!(Instant::now() < deadline, "the terminals still count");
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(
        holders.claim_planned_stop().is_some(),
        "nothing runs, yet the claim is refused"
    );
}

/// Once a stop or restart is claimed, a holder in the daemon's service is not linked to or used
/// and takes no program: not a terminal, and not a companion. The refusal is coded as the daemon
/// shutting down.
#[cfg(unix)]
#[test]
fn nothing_is_linked_or_used_in_the_daemons_service_once_a_stop_is_claimed() {
    // No holder is linked to yet: a holder process may be launched, but the start is refused and
    // records nothing.
    let dir = ScratchDir::new("client-claim-start");
    let holders = Holders::new(ClientConfig {
        registry_dir: dir.join("holders"),
        exe: PathBuf::from("/x"),
        builds: None,
        range: Range::current(),
        login_session: None,
        relay: Arc::new(Unavailable),
        launch: Box::new(|_, _, _| Ok(Placement::InDaemonService.into())),
    })
    .expect("holders");
    let _claim = holders.claim_planned_stop().expect("claimed");
    let err = holders.link().err().expect("the start is refused");
    assert_eq!(code_of(&err), error_code::DAEMON_SHUTTING_DOWN, "{err:#}");
    assert!(locked(&holders.shared.in_service).holders.is_empty());
    drop((holders, dir));

    // A holder linked to before the claim takes no program after it.
    let dir = ScratchDir::new("client-claim-spawn");
    let holders = test_holders::in_process_placed(
        dir.join("holders"),
        Arc::new(Unavailable),
        env!("CARGO_PKG_VERSION"),
        Range::current(),
        Placement::InDaemonService,
    )
    .expect("holders");
    holders.link().expect("the holder starts");
    let _claim = holders
        .claim_planned_stop()
        .expect("a holder with nothing to run was claimed over");
    let err = holders
        .spawn(sleeping_spec())
        .err()
        .expect("the terminal is refused");
    assert_eq!(code_of(&err), error_code::DAEMON_SHUTTING_DOWN, "{err:#}");
    assert!(
        !holders.runs_programs_in_service(),
        "a refused terminal was recorded"
    );
}

/// A claim dropped without being committed is released: a program is admitted, and a holder
/// linked to, in the service again. A claim committed stays for good, and so does one of two
/// claims when only the other is dropped, as a release never reopens what another closed.
#[cfg(unix)]
#[test]
fn a_claim_dropped_uncommitted_reopens_the_daemons_service_only_when_no_other_holds_it() {
    // No holder is linked to yet: a start is refused while the claim stands, and goes on (to
    // fail for the placeholder executable, not as the daemon shutting down) once it is dropped.
    let fresh_dir = ScratchDir::new("client-claim-release-start");
    let fresh = Holders::new(ClientConfig {
        registry_dir: fresh_dir.join("holders"),
        exe: PathBuf::from("/x"),
        builds: None,
        range: Range::current(),
        login_session: None,
        relay: Arc::new(Unavailable),
        launch: Box::new(|_, _, _| Ok(Placement::InDaemonService.into())),
    })
    .expect("holders");
    let claim = fresh.claim_planned_stop().expect("claimed");
    let err = fresh.link().err().expect("the start is refused");
    assert_eq!(code_of(&err), error_code::DAEMON_SHUTTING_DOWN, "{err:#}");
    drop(claim);
    let err = fresh.link().err().expect("the placeholder never starts");
    assert_ne!(
        err.downcast_ref::<crate::protocol::CodedError>()
            .map(|coded| coded.code),
        Some(error_code::DAEMON_SHUTTING_DOWN),
        "a released claim still refused the start: {err:#}"
    );
    drop((fresh, fresh_dir));

    let dir = ScratchDir::new("client-claim-release");
    let holders = test_holders::in_process_placed(
        dir.join("holders"),
        Arc::new(Unavailable),
        env!("CARGO_PKG_VERSION"),
        Range::current(),
        Placement::InDaemonService,
    )
    .expect("holders");
    holders.link().expect("the holder starts");

    // Dropped: admission stays open for a program.
    let claim = holders.claim_planned_stop().expect("claimed");
    let err = holders
        .spawn(sleeping_spec())
        .err()
        .expect("refused while claimed");
    assert_eq!(code_of(&err), error_code::DAEMON_SHUTTING_DOWN, "{err:#}");
    drop(claim);
    let released = holders
        .spawn(sleeping_spec())
        .expect("a program is admitted after a claim was released");
    released.end();
    drop(released);
    let deadline = Instant::now() + PATIENCE;
    while holders.runs_programs_in_service() {
        assert!(Instant::now() < deadline, "the terminal still counts");
        std::thread::sleep(Duration::from_millis(20));
    }

    // One dropped, one committed: still closed.
    let dropped = holders.claim_planned_stop().expect("claimed");
    let committed = holders.claim_planned_stop().expect("claimed again");
    drop(dropped);
    let err = holders
        .spawn(sleeping_spec())
        .err()
        .expect("still refused while another claim stands");
    assert_eq!(code_of(&err), error_code::DAEMON_SHUTTING_DOWN, "{err:#}");
    committed.commit();
    let err = holders
        .spawn(sleeping_spec())
        .err()
        .expect("a committed claim stays");
    assert_eq!(code_of(&err), error_code::DAEMON_SHUTTING_DOWN, "{err:#}");
    assert_eq!(locked(&holders.shared.in_service).stop_claims, 1);
}

/// A holder in a unit of its own, or detached outside the service, is not the claim's concern: it
/// takes programs after a claim.
#[cfg(unix)]
#[test]
fn a_restart_claim_leaves_holders_outside_the_daemons_service_alone() {
    for placement in [Placement::OwnUnit, Placement::Detached] {
        let dir = ScratchDir::new("client-claim-outside");
        let holders = test_holders::in_process_placed(
            dir.join("holders"),
            Arc::new(Unavailable),
            env!("CARGO_PKG_VERSION"),
            Range::current(),
            placement,
        )
        .expect("holders");
        let first = holders.spawn(sleeping_spec()).expect("the terminal starts");
        let _claim = holders
            .claim_planned_stop()
            .unwrap_or_else(|| panic!("a holder started as {placement:?} was counted"));
        let second = holders
            .spawn(second_sleeping_spec())
            .expect("a holder started outside the service admits a program after the claim");
        for terminal in [first, second] {
            terminal.end();
            drop(terminal);
        }
        drop((holders, dir));
    }
}

/// A companion counts as a program of its holder only while it has not exited, as a terminal does.
#[tokio::test(flavor = "multi_thread")]
async fn a_companion_runs_a_program_only_until_it_exits() {
    let dir = ScratchDir::new("client-companion-program");
    let (port, _) = launch_holder(welcome_text_running_companions(), None, false, true).await;
    tokio::task::spawn_blocking(move || {
        let holders = holders_over(&dir, port);
        let link = holders.link().expect("linked");
        assert!(!link.runs_programs());
        let (companion, _) = link
            .start_companion(
                "t1",
                Command::new("/bin/true"),
                Ready::SocketExists,
                PATIENCE,
                None,
            )
            .expect("the holder starts the companion");
        assert!(link.runs_programs(), "a running companion was not counted");
        // The holder answers the spawn, then tells over the live link that the terminal and the
        // companion bound to it have ended.
        let terminal = link
            .spawn(SpawnSpec {
                companion: true,
                ..spec()
            })
            .expect("the holder starts the terminal");
        wait_for("the companion reads as exited", || companion.exited());
        wait_for("an exited companion counts", || !link.runs_programs());
        drop((terminal, companion, link, holders));
    })
    .await
    .unwrap();
}

/// A process started from `program` as a holder's would be, and its identity, read before it can
/// end; its stdin is piped, and dropping the returned handle closes it. Reaped on a thread of its
/// own, as a detached start does.
fn started_as_holder(
    program: crate::test_support::programs::Program,
) -> (ProcessIdentity, std::process::ChildStdin) {
    let mut command = program.command();
    command
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    let mut child = command.spawn().expect("the process starts");
    let pid = child.id();
    let start_micros =
        crate::platform::proc_table::start_of(pid as i32).expect("the process's start");
    let stdin = child.stdin.take().expect("its stdin");
    std::thread::spawn(move || {
        child.wait().ok();
    });
    (
        ProcessIdentity {
            pid: crate::platform::proc::ProcessId(pid),
            start_micros,
        },
        stdin,
    )
}

/// Holders whose every start is `process`, given as the start's own when `told`, and leaves the
/// registry file `entry` makes of the holder id, if it makes one.
fn holders_starting(
    dir: &ScratchDir,
    process: ProcessIdentity,
    told: bool,
    entry: impl Fn(&str) -> Option<RegistryEntry> + Send + Sync + 'static,
) -> Holders {
    holders_starting_from(dir, None, process, told, entry)
}

/// [`holders_starting`], started from copies of the build made in `builds` when given, from the
/// file `octoboardd` in `dir`.
fn holders_starting_from(
    dir: &ScratchDir,
    builds: Option<PathBuf>,
    process: ProcessIdentity,
    told: bool,
    entry: impl Fn(&str) -> Option<RegistryEntry> + Send + Sync + 'static,
) -> Holders {
    Holders::new(ClientConfig {
        registry_dir: dir.join("holders"),
        exe: dir.join("octoboardd"),
        builds: builds.map(|builds| Arc::new(Builds::new(builds))),
        range: Range::current(),
        login_session: None,
        relay: Arc::new(Unavailable),
        launch: Box::new(move |_, holder_id, registry_dir| {
            if let Some(entry) = entry(holder_id) {
                registry::write(registry_dir, &entry)?;
            }
            Ok(Started {
                placement: Placement::Detached,
                process: told.then_some(process),
            })
        }),
    })
    .expect("holders")
}

/// Holders whose every start is a new process of `program`, whose pids go to `started`, from
/// copies of the build made in `builds`, from the file `octoboardd` in `dir`; none registers.
fn holders_starting_anew(
    dir: &ScratchDir,
    builds: PathBuf,
    program: impl Fn() -> crate::test_support::programs::Program + Send + Sync + 'static,
    started: Arc<Mutex<Vec<i32>>>,
) -> Holders {
    Holders::new(ClientConfig {
        registry_dir: dir.join("holders"),
        exe: dir.join("octoboardd"),
        builds: Some(Arc::new(Builds::new(builds))),
        range: Range::current(),
        login_session: None,
        relay: Arc::new(Unavailable),
        launch: Box::new(move |_, _, _| {
            let (process, _stdin) = started_as_holder(program());
            started.lock().unwrap().push(process.pid.0 as i32);
            Ok(Started {
                placement: Placement::Detached,
                process: Some(process),
            })
        }),
    })
    .expect("holders")
}

/// Whether the copy of this build in `builds` is there.
fn copy_kept(builds: &Path) -> bool {
    match std::fs::symlink_metadata(builds.join(crate::holder::build_id())) {
        Ok(_) => true,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => false,
        Err(err) => panic!("the copy cannot be looked at: {err}"),
    }
}

/// Runs `holders.spawn(spec())` on a thread of its own, with the start's wait set to `deadline`
/// there, and returns its error, failing the test if it does not end within [`PATIENCE`].
fn spawn_failing(
    holders: impl std::ops::Deref<Target = Holders> + Send + 'static,
    deadline: Duration,
) -> String {
    let (done, outcome) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        START_DEADLINE_OVERRIDE.with(|cell| cell.set(Some(deadline)));
        let spawned = holders
            .spawn(spec())
            .map(|_| ())
            .map_err(|err| format!("{err:#}"));
        done.send(spawned).ok();
    });
    outcome
        .recv_timeout(PATIENCE)
        .expect("the start ended")
        .expect_err("the start failed")
}

/// A holder whose process exits before it registers is given up on at once, however long a
/// running one would be waited for, with its exit as the reason.
#[test]
fn a_started_holder_that_exits_before_it_registers_is_given_up_on_at_once() {
    let dir = ScratchDir::new("client-start-exits");
    let (process, stdin) = started_as_holder(crate::test_support::programs::hold_stdin());
    let holders = holders_starting(&dir, process, true, |_| None);
    // It ends once its input closes.
    drop(stdin);
    crate::test_support::assert_stops_running(process.pid.0 as i32);

    let err = spawn_failing(Box::new(holders), Duration::MAX);
    assert!(
        err.contains("the holder exited before it registered itself"),
        "{err}"
    );
}

/// The copy of the build a holder was started from and did not register from is discarded, so
/// that the next start makes it afresh rather than keeping one that does not run.
#[test]
fn the_copy_a_started_holder_did_not_register_from_is_discarded() {
    let dir = ScratchDir::new("client-start-discards");
    std::fs::write(dir.join("octoboardd"), b"exe").unwrap();
    let builds = dir.join("builds");
    let (process, stdin) = started_as_holder(crate::test_support::programs::hold_stdin());
    let holders = holders_starting_from(&dir, Some(builds.clone()), process, true, |_| None);
    drop(stdin);
    crate::test_support::assert_stops_running(process.pid.0 as i32);

    spawn_failing(Box::new(holders), Duration::MAX);
    assert!(builds.is_dir(), "no copy was made");
    assert!(!copy_kept(&builds), "the copy was kept");
}

/// A copy of the build from which a start ran out of time with its holder still running is kept,
/// as a first run can be that slow; a second start in a row from it that runs out of time has the
/// copy discarded, as one that does not start.
#[test]
fn a_copy_is_discarded_only_after_starts_from_it_run_out_of_time_twice_in_a_row() {
    let dir = ScratchDir::new("client-start-timeouts");
    std::fs::write(dir.join("octoboardd"), b"exe").unwrap();
    let builds = dir.join("builds");
    let started = Arc::new(Mutex::new(Vec::new()));
    let holders = Arc::new(holders_starting_anew(
        &dir,
        builds.clone(),
        || crate::test_support::programs::sleep(60),
        started.clone(),
    ));

    for round in 1..=TIMEOUTS_BEFORE_DISCARD {
        let discarded = round == TIMEOUTS_BEFORE_DISCARD;
        let err = spawn_failing(holders.clone(), Duration::ZERO);
        assert!(
            err.contains("the holder did not register itself within"),
            "{err}"
        );
        let pid = *started
            .lock()
            .unwrap()
            .last()
            .expect("a holder was started");
        crate::test_support::assert_stops_running(pid);
        assert_eq!(copy_kept(&builds), !discarded, "after time-out {round}");
    }
}

/// Parting from the holders in an ordinary stop makes a waiting start give up at once; a planned
/// stop marking the parting does not, as its handover barrier still waits for the operations
/// admitted before it, a launch among them, and the start runs on to its own end.
#[test]
fn a_waiting_start_gives_up_on_an_ordinary_parting_but_not_a_planned_one() {
    for planned in [true, false] {
        let dir = ScratchDir::new("client-start-parting");
        std::fs::write(dir.join("octoboardd"), b"exe").unwrap();
        let started = Arc::new(Mutex::new(Vec::new()));
        let holders = holders_starting_anew(
            &dir,
            dir.join("builds"),
            || crate::test_support::programs::sleep(60),
            started.clone(),
        );
        // Given a deadline that has run out, a start not given up as stopping runs out of time.
        let (deadline, expected) = if planned {
            holders.begin_planned_stop();
            (Duration::ZERO, "the holder did not register itself within")
        } else {
            holders.shutdown();
            (Duration::MAX, "the daemon is stopping")
        };
        let err = spawn_failing(Box::new(holders), deadline);
        assert!(err.contains(expected), "planned: {planned}: {err}");
        let pid = *started
            .lock()
            .unwrap()
            .last()
            .expect("a holder was started");
        let _guard = crate::test_support::KillOnDrop(vec![pid]);
        crate::test_support::assert_stops_running(pid);
    }
}

/// A start that is waiting for its holder gives up as soon as the daemon is stopping, however
/// long it would wait otherwise, and ends the holder; the copy it ran from is kept.
#[test]
fn a_start_gives_up_waiting_once_the_daemon_is_stopping() {
    let dir = ScratchDir::new("client-start-stopping");
    std::fs::write(dir.join("octoboardd"), b"exe").unwrap();
    let builds = dir.join("builds");
    let started = Arc::new(Mutex::new(Vec::new()));
    let holders = holders_starting_anew(
        &dir,
        builds.clone(),
        || crate::test_support::programs::sleep(60),
        started.clone(),
    );
    holders.give_up_starts_when(|| true);

    let err = spawn_failing(Box::new(holders), Duration::MAX);
    assert!(err.contains("the daemon is stopping"), "{err}");
    let pid = *started
        .lock()
        .unwrap()
        .last()
        .expect("a holder was started");
    let _guard = crate::test_support::KillOnDrop(vec![pid]);
    crate::test_support::assert_stops_running(pid);
    assert!(copy_kept(&builds), "the copy was discarded");
}

/// A holder whose process still runs when the wait for its registry file runs out, or that
/// registered but cannot be linked to, is ended rather than left to wait out its first link:
/// by the process its start reported, or else the one its registry file names.
#[test]
fn a_started_holder_that_cannot_be_linked_to_is_ended() {
    // Unregistered when the wait runs out, its process reported by the start.
    let dir = ScratchDir::new("client-start-unregistered");
    let (process, _stdin) = started_as_holder(crate::test_support::programs::sleep(60));
    let _guard = crate::test_support::KillOnDrop(vec![process.pid.0 as i32]);
    let err = spawn_failing(
        Box::new(holders_starting(&dir, process, true, |_| None)),
        Duration::ZERO,
    );
    assert!(
        err.contains("the holder did not register itself within"),
        "{err}"
    );
    crate::test_support::assert_stops_running(process.pid.0 as i32);

    // Registered on a port nothing listens on, its process named by its registry file alone.
    let dir = ScratchDir::new("client-start-unlinkable");
    let (process, _stdin) = started_as_holder(crate::test_support::programs::sleep(60));
    let _guard = crate::test_support::KillOnDrop(vec![process.pid.0 as i32]);
    let closed = crate::test_support::ClosedPort::new();
    let port = closed.port();
    let err = spawn_failing(
        Box::new(holders_starting(&dir, process, false, move |holder_id| {
            Some(RegistryEntry {
                holder_id: holder_id.to_string(),
                pid: process.pid.0,
                started: process.key(),
                port,
                secret: "secret".to_string(),
                version: "test".to_string(),
                build_id: "test".to_string(),
                exe: "/x".to_string(),
                login_session: None,
            })
        })),
        PATIENCE,
    );
    assert!(err.contains("connecting to the holder"), "{err}");
    crate::test_support::assert_stops_running(process.pid.0 as i32);
    drop(closed);
}
