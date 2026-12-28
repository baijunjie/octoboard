//! The HTTP and WebSocket surface described in `apps/daemon/PROTOCOL.md`, bound to localhost only.
//!
//! The same routes are served on two listeners, each behind a guard of its own: the loopback TCP
//! port ([`router`]), which takes the launch key alone, and, where the daemon serves the browser,
//! its way in ([`browser_router`], [`crate::browser`]: the owner-only socket, or on Windows the
//! desktop daemon's browser port and owner pipe), which takes the owner key too and serves the
//! embedded UI. The TCP port serves no UI on a host that has such sockets, nor in a daemon that
//! follows the desktop application.
//!
//! This file holds the route table and the guard around it, which sits between the two layers that
//! see to each request's body ([`crate::request_body`]); each route's handler lives beside the
//! protocol it speaks:
//!
//! - [`control`]: the control socket, `/ws/control`.
//! - [`terminal`]: the terminal socket, `/ws/term/:session`.
//! - [`callbacks`]: the HTTP routes the agents' hooks and the daemon's own helpers post to, and
//!   the requests to stop: to shut down, to make a planned restart, and to make a planned stop.
//! - [`keys`]: the routes about the keys a request carries: the key check and the owner-key
//!   rotation.
//! - [`system_changes`]: the routes the clean-up before uninstalling asks, which list and clear what the
//!   daemon's features have in effect outside Octoboard's own directories, for the launch key
//!   alone.
//! - [`relay`]: the same helper routes, for the requests a holder relays from its helpers.
//! - [`ui`]: the browser UI embedded in the build, the fallback for every other path.

pub(crate) mod access;
mod callbacks;
mod control;
pub(crate) mod direct;
mod keys;
pub(crate) mod relay;
mod system_changes;
mod terminal;
#[cfg(test)]
pub(crate) mod test_support;
pub(crate) mod ui;

use std::sync::Arc;

use axum::routing::{get, post};
use axum::Router;

use crate::state::AppState;

/// The router of the loopback TCP port: the launch key alone, and the embedded UI only for a
/// daemon that follows no application on a host with no browser socket.
pub fn router(state: Arc<AppState>) -> Router {
    let files = port_files(state.follows_application());
    router_serving(state, files, false)
}

/// The router of the browser's way in: the launch key or the owner key, and the embedded UI.
pub fn browser_router(state: Arc<AppState>) -> Router {
    router_serving(state, ui::EMBEDDED, true)
}

/// The UI files the TCP port serves: none where the browser has a socket of its own, so that no
/// page that would carry a key is ever opened at the port, and none for a daemon that follows the
/// application, on any system: its browser has the way in remote access opens, and a page opened at
/// its port, which the application's window never loads, would only be one a browser could take
/// for its way in.
fn port_files(follows_application: bool) -> ui::Files {
    if crate::browser::socket::AVAILABLE || follows_application {
        ui::Files::NONE
    } else {
        ui::EMBEDDED
    }
}

/// The router, serving `files` as the browser UI and taking the owner key where `takes_owner_key`.
fn router_serving(state: Arc<AppState>, files: ui::Files, takes_owner_key: bool) -> Router {
    // The guard wraps the finished router, fallback included, so a route added to `routes` later
    // cannot end up outside it. A refused request never reaches a handler or a WebSocket upgrade.
    let access = access::Access {
        key: state.key.as_str().into(),
        owner_key: takes_owner_key.then(|| state.owner_key.clone()),
        ui: files,
        owner_key_elsewhere: (!takes_owner_key).then(|| state.owner_key.clone()),
    };
    routes(state)
        .fallback(move |request| ui::serve(files, request))
        // Inside the guard, so that only a request it lets in has its body held.
        .layer(axum::middleware::from_fn(crate::request_body::buffer))
        .layer(axum::middleware::from_fn_with_state(
            access,
            crate::server::access::guard,
        ))
        // Outside the guard, so that a refusal too is answered only once the body is read, and
        // without holding it.
        .layer(axum::middleware::from_fn(crate::request_body::drain_unread))
}

fn routes(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/ws/control", get(control::control_ws))
        .route("/ws/term/:session", get(terminal::term_ws))
        .route("/hook/:session", post(callbacks::hook_callback))
        .route(
            "/hook/:session/:launch",
            post(callbacks::launch_hook_callback),
        )
        .route(
            "/prompt-context/:session/:launch",
            post(callbacks::prompt_context_callback),
        )
        .route("/git-ref/:session", post(callbacks::git_ref_callback))
        .route(
            "/revert-gate/:session",
            post(callbacks::revert_gate_callback),
        )
        .route(
            "/context-window/:session",
            post(callbacks::context_window_callback),
        )
        .route("/mcp/:token", post(callbacks::mcp_call))
        .route("/connector/:token/:id", post(callbacks::connector_call))
        .route(
            "/connector/:token/:id/:server",
            post(callbacks::plugin_server_call),
        )
        .route("/channel/:session", post(callbacks::channel_poll))
        .route("/shutdown", post(callbacks::shutdown))
        .route("/restart", post(callbacks::restart))
        .route("/restart-check", post(callbacks::restart_check))
        .route("/stop-check", post(callbacks::stop_check))
        .route("/planned-stop", post(callbacks::planned_stop))
        .route("/key-check", get(keys::key_check))
        .route("/owner-key/rotate", post(keys::rotate_owner_key))
        .route("/system-changes", post(system_changes::list))
        .route("/system-changes/clear", post(system_changes::clear))
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use super::test_support::{full_response_of, keyed, response_of, serve, serve_ui, status_of};
    use super::*;
    use crate::test_support::{app_state, PATIENCE, TEST_KEY};

    /// A refused request must not reach a handler, and an accepted one must: `/mcp/:token`
    /// answers 200 to a token it does not know, which no other layer would, while the upgrade
    /// routes answer 400 to a handshake that is not one — still not the 403 or 401 of the guard.
    #[tokio::test]
    async fn every_route_is_behind_the_origin_and_key_guard() {
        let port = serve("guard").await;
        let host = format!("Host: 127.0.0.1:{port}");
        let tests = tokio::task::spawn_blocking(move || {
            let routes = [
                "GET /ws/control",
                "GET /ws/term/s",
                "POST /hook/s",
                "POST /prompt-context/s/launch",
                "POST /git-ref/s",
                "POST /revert-gate/s",
                "POST /context-window/s",
                "POST /mcp/x",
                "POST /shutdown",
                "POST /restart",
                "POST /restart-check",
                "POST /stop-check",
                "POST /planned-stop",
                "GET /key-check",
                "POST /owner-key/rotate",
                "POST /system-changes",
                "POST /system-changes/clear",
            ];
            for route in routes {
                let keyed = keyed(route);
                let forbidden = |headers: &[&str]| status_of(port, &keyed, headers) == 403;
                assert!(
                    forbidden(&[&host, "Origin: https://evil.example"]),
                    "{route}"
                );
                assert!(forbidden(&[&host, "Origin: null"]), "{route}");
                assert!(
                    forbidden(&["Host: evil.example", "Origin: http://evil.example"]),
                    "{route}"
                );
                assert!(forbidden(&["Host: evil.example"]), "{route}");
                assert!(forbidden(&[]), "{route}");
                assert!(!forbidden(&[&host]), "{route}");
                assert!(
                    !forbidden(&[&host, "Origin: http://localhost:5174"]),
                    "{route}"
                );
                assert!(!forbidden(&[&host, "Origin: tauri://localhost"]), "{route}");

                // Without the key a request is refused whatever else it states, and an origin
                // that is refused anyway is still told 403 rather than which key to try.
                let unauthorized = |request_line: &str, headers: &[&str]| {
                    status_of(port, request_line, headers) == 401
                };
                let wrong = format!("{route}?key={}", "0".repeat(64));
                let near = &TEST_KEY[..TEST_KEY.len() - 1];
                for refused in [
                    route.to_string(),
                    format!("{route}?"),
                    format!("{route}?key="),
                    format!("{route}?other={TEST_KEY}"),
                    format!("{route}?key={near}"),
                    format!("{route}?key={TEST_KEY}0"),
                    wrong,
                ] {
                    assert!(unauthorized(&refused, &[&host]), "{refused}");
                    assert!(
                        unauthorized(&refused, &[&host, "Origin: tauri://localhost"]),
                        "{refused}"
                    );
                    assert!(
                        unauthorized(&refused, &[&host, "Origin: http://localhost:5174"]),
                        "{refused}"
                    );
                    assert_eq!(
                        status_of(port, &refused, &[&host, "Origin: https://evil.example"]),
                        403,
                        "{refused}"
                    );
                }
                // The key may follow other parameters.
                let later = format!("{route}?x=1&key={TEST_KEY}");
                assert!(!unauthorized(&later, &[&host]), "{later}");
            }
            assert_eq!(status_of(port, &keyed("POST /mcp/x"), &[&host]), 200);
            assert_eq!(
                status_of(port, &keyed("POST /prompt-context/s/launch"), &[&host]),
                204
            );
        });
        tests.await.expect("the checks ran");
    }

    /// A request to shut down is refused without the key, and with it reaches the path a
    /// termination signal takes: whoever waits on the daemon's shutdown is woken.
    #[tokio::test]
    async fn the_shutdown_request_needs_the_key_and_asks_for_the_shutdown() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (state, _dir) = app_state("server-shutdown");
        let served = state.clone();
        tokio::spawn(async move { axum::serve(listener, router(served)).await });
        let host = format!("Host: 127.0.0.1:{port}");

        let waiter = state.clone();
        let shutdown = tokio::spawn(async move { waiter.await_shutdown().await });
        // Lets the waiter reach its wait: a shutdown asked for before then is not remembered.
        crate::test_support::runtime_settled().await;

        let refused = {
            let host = host.clone();
            tokio::task::spawn_blocking(move || {
                let wrong = format!("POST /shutdown?key={}", "0".repeat(64));
                (
                    status_of(port, "POST /shutdown", &[&host]),
                    status_of(port, &wrong, &[&host]),
                )
            })
            .await
            .expect("the requests ran")
        };
        assert_eq!(refused, (401, 401));
        // The replies are in, so whatever the requests set off has been handed to the runtime.
        crate::test_support::runtime_settled().await;
        assert!(
            !shutdown.is_finished(),
            "a refused request shut the daemon down"
        );

        let accepted = tokio::task::spawn_blocking(move || {
            status_of(port, &keyed("POST /shutdown"), &[&host])
        })
        .await
        .expect("the request ran");
        assert_eq!(accepted, 202);
        tokio::time::timeout(PATIENCE, shutdown)
            .await
            .expect("the shutdown was asked for")
            .expect("the waiter ran");
    }

    /// A planned stop asked for over HTTP needs the key, answers `202` and reaches what `main`
    /// waits on as a planned stop with no successor.
    #[tokio::test]
    async fn the_planned_stop_request_asks_for_a_planned_stop() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (state, _dir) = app_state("server-planned-stop");
        let served = state.clone();
        tokio::spawn(async move { axum::serve(listener, router(served)).await });
        let host = format!("Host: 127.0.0.1:{port}");

        let statuses = tokio::task::spawn_blocking(move || {
            (
                status_of(port, "POST /planned-stop", &[&host]),
                status_of(port, &keyed("POST /planned-stop"), &[&host]),
            )
        })
        .await
        .expect("the requests ran");
        assert_eq!(statuses, (401, 202));
        let kind = tokio::time::timeout(PATIENCE, state.await_stop())
            .await
            .expect("the stop was asked for");
        assert_eq!(kind, crate::state::StopKind::Planned { successor: false });
    }

    /// A planned restart a daemon that follows an application is asked for over HTTP is refused
    /// with `409` and a body naming why, and asks for no stop.
    #[tokio::test]
    async fn a_refused_restart_request_says_why_and_stops_nothing() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (state, _dir) = app_state("server-restart-refused");
        state.set_follows_application();
        let served = state.clone();
        tokio::spawn(async move { axum::serve(listener, router(served)).await });
        let host = format!("Host: 127.0.0.1:{port}");

        let (status, body) = tokio::task::spawn_blocking(move || {
            response_of(port, &keyed("POST /restart"), &[&host])
        })
        .await
        .expect("the request ran");
        assert_eq!(status, 409);
        let body: serde_json::Value = serde_json::from_str(&body).expect("a JSON body");
        assert_eq!(body["reason"], "follows_application");
        assert!(body["message"].is_string(), "{body}");
        // The refusal is synchronous, so it has decided by the time the answer is read.
        assert!(!state.stop_asked(), "a refused restart asked for a stop");
    }

    /// The request answers `202` and asks for a planned restart.
    #[tokio::test]
    async fn the_restart_request_asks_for_a_planned_restart() {
        let (state, _dir) = app_state("server-restart");
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let served = state.clone();
        tokio::spawn(async move { axum::serve(listener, router(served)).await });
        let host = format!("Host: 127.0.0.1:{port}");

        let status =
            tokio::task::spawn_blocking(move || status_of(port, &keyed("POST /restart"), &[&host]))
                .await
                .expect("the request ran");
        assert_eq!(status, 202);
        let kind = tokio::time::timeout(PATIENCE, state.await_stop())
            .await
            .expect("the stop was asked for");
        assert_eq!(kind, crate::state::StopKind::Planned { successor: true });
    }

    /// The restart check answers what a restart would interrupt, here nothing, and the refusal it
    /// would meet, and asks for no stop.
    #[tokio::test]
    async fn the_restart_check_answers_the_impact_and_stops_nothing() {
        let (state, _dir) = app_state("server-restart-check");
        state.set_follows_application();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let served = state.clone();
        tokio::spawn(async move { axum::serve(listener, router(served)).await });
        let host = format!("Host: 127.0.0.1:{port}");

        let (status, body) = tokio::task::spawn_blocking(move || {
            response_of(port, &keyed("POST /restart-check"), &[&host])
        })
        .await
        .expect("the request ran");
        assert_eq!(status, 200, "{body}");
        let impact: crate::coordinator::handover_check::RestartImpact =
            serde_json::from_str(&body).expect("the impact as JSON");
        assert_eq!(
            impact.verdict,
            crate::coordinator::handover_check::RestartVerdict::Safe
        );
        assert!(!impact.known, "no range was given");
        assert_eq!(
            impact.refusal.map(|refusal| refusal.reason).as_deref(),
            Some("follows_application")
        );
        assert!(!state.stop_asked());
    }

    /// Posts `body` to `/restart-check` of the router over `state` as the command line does, and
    /// gives the answer, or the HTTP status the daemon refused it with.
    async fn ask_restart_check(
        state: &std::sync::Arc<crate::state::AppState>,
        body: &'static str,
    ) -> Result<crate::coordinator::handover_check::RestartImpact, u16> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let served = state.clone();
        tokio::spawn(async move { axum::serve(listener, router(served)).await });
        let answer = tokio::task::spawn_blocking(move || {
            crate::loopback::post(port, TEST_KEY, "/restart-check", body.as_bytes(), PATIENCE)
        })
        .await
        .expect("the request ran");
        match answer {
            Ok(body) => Ok(serde_json::from_slice(&body).expect("the impact as JSON")),
            Err(err) => Err(crate::loopback::error_status(&err).expect("an error status")),
        }
    }

    /// Given the holder floor and version of the next daemon, the restart check lists what it
    /// would interrupt, a session whatever it is doing included, and asks for no stop.
    #[tokio::test]
    async fn the_restart_check_lists_what_a_known_range_would_interrupt() {
        use crate::coordinator::handover_check::RestartVerdict;
        use crate::protocol::{AgentId, SessionStatus};

        let (state, dir) = app_state("server-restart-check-known");
        crate::state::test_support::insert_record(&state, &dir, "s", SessionStatus::Idle);
        let live = crate::test_support::fake_live_session("s", AgentId::CLAUDE, 80, 24, "sleep 30");
        state.register_live(live.clone());

        let impact = ask_restart_check(
            &state,
            r#"{"holder_floor": "0.0.0", "target_version": "9.9.9"}"#,
        )
        .await
        .expect("answered");
        assert_eq!(impact.verdict, RestartVerdict::Interrupts);
        assert!(impact.known);
        assert_eq!(impact.sessions.len(), 1);
        assert_eq!(impact.sessions[0].id, "s");
        assert_eq!(impact.sessions[0].status, "idle");
        assert_eq!(impact.refusal, None);
        assert!(!state.stop_asked(), "the check asked for a stop");
    }

    /// A body that leaves the range out, gives it as `null` or is empty asks with none: what runs
    /// may be interrupted.
    #[tokio::test]
    async fn the_restart_check_without_a_range_says_what_may_be_interrupted() {
        use crate::coordinator::handover_check::RestartVerdict;
        use crate::protocol::{AgentId, SessionStatus};

        let (state, dir) = app_state("server-restart-check-unknown");
        crate::state::test_support::insert_record(&state, &dir, "s", SessionStatus::Working);
        let live = crate::test_support::fake_live_session("s", AgentId::CLAUDE, 80, 24, "sleep 30");
        state.register_live(live.clone());

        for body in [
            "",
            "{}",
            r#"{"holder_floor": null, "target_version": null}"#,
            r#"{"holder_floor": "0.0.0"}"#,
        ] {
            let impact = ask_restart_check(&state, body).await.expect("answered");
            assert_eq!(impact.verdict, RestartVerdict::MayInterrupt, "{body:?}");
            assert!(!impact.known, "{body:?}");
            assert_eq!(impact.sessions.len(), 1, "{body:?}");
        }
    }

    /// A body that does not read is told `400`, and nothing is asked of the daemon.
    #[tokio::test]
    async fn the_restart_check_refuses_a_body_that_does_not_read() {
        let (state, _dir) = app_state("server-restart-check-bad-body");
        for body in [
            "not json",
            r#"{"holder_floor": 7}"#,
            r#"{"target_version": ["1"]}"#,
        ] {
            assert_eq!(
                ask_restart_check(&state, body).await.err(),
                Some(400),
                "{body}"
            );
        }
        assert!(!state.stop_asked());
    }

    /// What `POST /stop-check` lists is what the application's quit confirmation counts: sessions
    /// starting, working, waiting for the user and dormant, and none of the ones at rest, ended or
    /// archived; it answers `200`, asks for no stop, and lists no shell terminal where none runs.
    #[tokio::test]
    async fn the_stop_check_lists_the_sessions_a_quit_would_ask_about_and_stops_nothing() {
        use crate::protocol::SessionStatus;

        let (state, dir) = app_state("server-stop-check");
        for (id, status) in [
            ("starting", SessionStatus::Starting),
            ("working", SessionStatus::Working),
            ("waiting", SessionStatus::WaitingUser),
            ("dormant", SessionStatus::Dormant),
            ("idle", SessionStatus::Idle),
            ("interrupted", SessionStatus::Interrupted),
            ("archived", SessionStatus::Archived),
        ] {
            crate::state::test_support::insert_record(&state, &dir, id, status);
        }
        let port = super::test_support::serve_state(state.clone()).await;
        let answer = tokio::task::spawn_blocking(move || {
            crate::loopback::post(port, TEST_KEY, "/stop-check", b"{}", PATIENCE)
        })
        .await
        .expect("the request ran")
        .expect("answered");
        let impact: crate::coordinator::stop_check::StopImpact =
            serde_json::from_slice(&answer).expect("the impact as JSON");
        let mut listed: Vec<(String, String)> = impact
            .sessions
            .into_iter()
            .map(|session| (session.id, session.status))
            .collect();
        listed.sort();
        let pair = |id: &str, status: &str| (id.to_owned(), status.to_owned());
        assert_eq!(
            listed,
            [
                pair("dormant", "dormant"),
                pair("starting", "starting"),
                pair("waiting", "waiting_user"),
                pair("working", "working"),
            ]
        );
        assert!(impact.shell_terminals.is_empty());
        assert!(!state.stop_asked(), "the check asked for a stop");
    }

    /// Nothing at work: the stop check lists nothing, and is empty.
    #[tokio::test]
    async fn the_stop_check_of_a_daemon_with_nothing_running_is_empty() {
        let (state, _dir) = app_state("server-stop-check-empty");
        let port = super::test_support::serve_state(state).await;
        let answer = tokio::task::spawn_blocking(move || {
            crate::loopback::post(port, TEST_KEY, "/stop-check", b"{}", PATIENCE)
        })
        .await
        .expect("the request ran")
        .expect("answered");
        let impact: crate::coordinator::stop_check::StopImpact =
            serde_json::from_slice(&answer).expect("the impact as JSON");
        assert!(impact.is_empty(), "{impact:?}");
    }

    /// A daemon that cannot read its sessions does not answer the stop check with none listed:
    /// `stop` would take that as nothing running and interrupt them.
    #[tokio::test]
    async fn the_stop_check_answers_500_where_the_sessions_cannot_be_read() {
        let (state, _dir) = app_state("server-stop-check-unreadable");
        state.store.drop_sessions().expect("the table dropped");
        let port = super::test_support::serve_state(state).await;
        let host = format!("Host: 127.0.0.1:{port}");
        let status = tokio::task::spawn_blocking(move || {
            status_of(port, &keyed("POST /stop-check"), &[&host])
        })
        .await
        .expect("the request ran");
        assert_eq!(status, 500);
    }

    /// The handshake a browser sends: a refusal must come before the upgrade, and an allowed
    /// origin, or none, must get through it.
    #[tokio::test]
    async fn a_websocket_handshake_is_refused_or_upgraded_by_origin() {
        let port = serve("handshake").await;
        let host = format!("Host: 127.0.0.1:{port}");
        tokio::task::spawn_blocking(move || {
            let handshake = |origin: Option<&str>| {
                let mut headers = vec![
                    host.as_str(),
                    "Connection: Upgrade",
                    "Upgrade: websocket",
                    "Sec-WebSocket-Version: 13",
                    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
                ];
                headers.extend(origin);
                status_of(port, &keyed("GET /ws/control"), &headers)
            };
            assert_eq!(handshake(Some("Origin: https://evil.example")), 403);
            assert_eq!(handshake(Some("Origin: tauri://localhost")), 101);
            assert_eq!(handshake(None), 101);
        })
        .await
        .expect("the checks ran");
    }

    /// A path no route serves is still behind the guard: callers without the key learn nothing from
    /// it.
    #[tokio::test]
    async fn the_fallback_is_behind_the_guard() {
        let port = serve("fallback").await;
        let host = format!("Host: 127.0.0.1:{port}");
        tokio::task::spawn_blocking(move || {
            let nope = keyed("GET /nope");
            let hostile = status_of(port, &nope, &[&host, "Origin: https://evil.example"]);
            assert_eq!(hostile, 403);
            assert_eq!(status_of(port, "GET /nope", &[&host]), 401);
            assert_eq!(status_of(port, &nope, &[&host]), 404);
        })
        .await
        .expect("the checks ran");
    }

    const UI_FILES: ui::Files =
        ui::Files::plain(&[("index.html", b"<html>"), ("assets/app-1a.js", b"script")]);

    /// The embedded UI's files are served without the key, which a page's asset requests do not
    /// carry, and are found by their path alone; every other path still needs the key.
    #[tokio::test]
    async fn an_embedded_file_needs_no_key_and_is_found_by_its_path_alone() {
        let port = serve_ui("ui-path", UI_FILES).await;
        let host = format!("Host: localhost:{port}");
        tokio::task::spawn_blocking(move || {
            assert_eq!(
                response_of(port, "GET /", &[&host]),
                (200, "<html>".to_string())
            );
            let same_origin = format!("Origin: http://localhost:{port}");
            assert_eq!(
                response_of(port, "GET /assets/app-1a.js", &[&host, &same_origin]),
                (200, "script".to_string())
            );
            // The query string is not part of the name.
            assert_eq!(status_of(port, "GET /index.html?x=1", &[&host]), 200);
            // Not a file of the build, nothing normalised into one, and the daemon's own routes:
            // the key is asked for as before.
            for request in ["GET /assets/../index.html", "GET /nope", "GET /ws/control"] {
                assert_eq!(status_of(port, request, &[&host]), 401, "{request}");
            }
            assert_eq!(status_of(port, &keyed("GET /nope"), &[&host]), 404);
        })
        .await
        .expect("the checks ran");
    }

    /// Only a read of a file goes without the key: a write to the same path is asked for it, and
    /// finds nothing there once it has it.
    #[tokio::test]
    async fn a_write_to_an_embedded_path_needs_the_key() {
        let port = serve_ui("ui-write", UI_FILES).await;
        let host = format!("Host: localhost:{port}");
        tokio::task::spawn_blocking(move || {
            assert_eq!(status_of(port, "POST /", &[&host]), 401);
            assert_eq!(status_of(port, &keyed("POST /"), &[&host]), 404);
        })
        .await
        .expect("the checks ran");
    }

    /// A `HEAD` is answered with the headers of the `GET`, the length of the body included, and no
    /// body.
    #[tokio::test]
    async fn head_of_an_embedded_file_has_the_headers_of_get_and_no_body() {
        let port = serve_ui("ui-head", UI_FILES).await;
        let host = format!("Host: localhost:{port}");
        tokio::task::spawn_blocking(move || {
            let path = "/assets/app-1a.js";
            let get = full_response_of(port, &format!("GET {path}"), &[&host]);
            let head = full_response_of(port, &format!("HEAD {path}"), &[&host]);
            assert_eq!(get.header("content-length"), Some("6"));
            assert_eq!(get.body, "script");
            assert_eq!(head.status, get.status);
            assert_eq!(head.body, "");
            for name in ["content-length", "content-type"] {
                assert!(get.header(name).is_some(), "{name}");
                assert_eq!(head.header(name), get.header(name), "{name}");
            }
        })
        .await
        .expect("the checks ran");
    }

    /// A refused `Host` or `Origin` is answered 403 for a file as for anything else.
    #[tokio::test]
    async fn an_embedded_file_is_refused_to_a_hostile_host_or_origin() {
        let port = serve_ui("ui-refused", UI_FILES).await;
        let host = format!("Host: localhost:{port}");
        tokio::task::spawn_blocking(move || {
            assert_eq!(status_of(port, "GET /", &["Host: evil.example"]), 403);
            assert_eq!(
                status_of(port, "GET /", &[&host, "Origin: https://evil.example"]),
                403
            );
        })
        .await
        .expect("the checks ran");
    }

    /// Where the browser has a socket of its own, the TCP port serves no UI file, so no page that
    /// would carry a key is ever opened at the port.
    #[test]
    fn the_port_serves_no_ui_where_the_browser_has_a_socket() {
        if crate::browser::socket::AVAILABLE {
            assert!(port_files(false).is_empty());
        } else {
            assert_eq!(port_files(false).len(), ui::EMBEDDED.len());
        }
    }

    /// Every answer of the real router, refusals and the fallback included, waits for the request's
    /// body, including the routes that never take one. The router is driven in memory with a body
    /// the test holds back, so that a route that answers from the head alone is found out by a
    /// poll, not a wait; a refusal has the body read and thrown away, and a route is reached only
    /// once the body is in.
    #[tokio::test]
    async fn no_answer_goes_out_before_the_request_body_is_read() {
        let (state, _dir) = app_state("server-body-first");
        let host = "Host: 127.0.0.1:4000";
        let forbidden = [host, "Origin: https://evil.example"];
        for (request_line, headers, status) in [
            ("POST /shutdown", &forbidden[..], 403),
            ("POST /shutdown", &[host][..], 401),
            (&keyed("POST /nowhere")[..], &[host][..], 404),
            (&keyed("POST /key-check")[..], &[host][..], 405),
            (&keyed("POST /owner-key/rotate")[..], &[host][..], 409),
            // Last: it asks for the stop, which the cases before must not have.
            (&keyed("POST /shutdown")[..], &[host][..], 202),
        ] {
            let asks_for_stop = request_line.starts_with("POST /shutdown?key=");
            let answered = crate::test_support::body_first::status_once_the_body_is_in(
                router(state.clone()),
                request_line,
                headers,
                || {
                    assert!(
                        !state.stop_asked(),
                        "{request_line} reached its route before its body was in"
                    )
                },
            )
            .await;
            assert_eq!(answered, status, "{request_line}");
            assert_eq!(state.stop_asked(), asks_for_stop, "{request_line}");
        }
    }

    /// The TCP port of a daemon that follows the application serves no UI on any system, Windows
    /// included, whatever its build embeds.
    #[test]
    fn the_port_of_a_daemon_that_follows_the_application_serves_no_ui() {
        assert!(port_files(true).is_empty());
    }

    /// End to end: the port router of a daemon that follows the application answers a page's
    /// address as any keyless path, and a keyed one with nothing behind it.
    #[tokio::test]
    async fn the_port_of_a_daemon_that_follows_the_application_answers_no_page() {
        let (state, _dir) = app_state("server-follows-no-ui");
        state.set_follows_application();
        let port = super::test_support::serve_state(state).await;
        let host = format!("Host: localhost:{port}");
        tokio::task::spawn_blocking(move || {
            for path in ["/", "/index.html"] {
                assert_eq!(status_of(port, &format!("GET {path}"), &[&host]), 401);
                assert_eq!(
                    status_of(port, &keyed(&format!("GET {path}")), &[&host]),
                    404
                );
            }
        })
        .await
        .expect("the checks ran");
    }

    /// A build without the `embedded-ui` feature embeds nothing, and then answers exactly as a
    /// daemon without a UI does: every path needs the key, and none has a file behind it.
    #[tokio::test]
    async fn a_build_with_no_embedded_ui_needs_the_key_for_every_path() {
        let port = serve("ui-none").await;
        let host = format!("Host: localhost:{port}");
        tokio::task::spawn_blocking(move || {
            assert_eq!(status_of(port, "GET /", &[&host]), 401);
            assert_eq!(status_of(port, &keyed("GET /"), &[&host]), 404);
        })
        .await
        .expect("the checks ran");
    }

    /// A client drives a shell terminal end to end over the real sockets: it creates one over the
    /// control socket, types into it and resizes it over the terminal socket, finds its scrollback
    /// on attaching again, has one copy of the answers two attached clients give written, and
    /// closes it, which lets the terminal socket go.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_shell_terminal_is_driven_over_the_control_and_terminal_sockets() {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message as Frame;

        let (state, dir) = app_state("server-shell-terminal");
        // A POSIX shell behind the terminal on every host: what is under test is the sockets and
        // the routing of answers, which its `read` shows.
        state.host_tools.replace(crate::host_tools::Tools {
            shell: crate::test_support::posix_shell,
            ..state.host_tools.get()
        });
        state
            .store
            .insert_workspace(&crate::test_support::workspace(&dir))
            .unwrap();
        let project = crate::test_support::ScratchDir::new("server-shell-terminal-project");
        crate::test_support::insert_project(&state, &project);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let served = state.clone();
        let server = tokio::spawn(async move { axum::serve(listener, router(served)).await });

        let (control, _) = tokio_tungstenite::connect_async(format!(
            "ws://127.0.0.1:{port}/ws/control?key={TEST_KEY}"
        ))
        .await
        .unwrap();
        let (mut requests, mut events) = control.split();
        type Socket = tokio_tungstenite::WebSocketStream<
            tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
        >;
        async fn next_event(
            events: &mut futures_util::stream::SplitStream<Socket>,
        ) -> serde_json::Value {
            let frame = tokio::time::timeout(PATIENCE, events.next())
                .await
                .expect("an event in time")
                .unwrap()
                .unwrap();
            let Frame::Text(text) = frame else {
                panic!("a control frame that is not text: {frame:?}");
            };
            serde_json::from_str(&text).unwrap()
        }
        let hello = next_event(&mut events).await;
        assert_eq!(hello["type"], "hello");
        assert_eq!(hello["generation"], crate::protocol::GENERATION);
        assert_eq!(hello["daemon_version"], crate::protocol::DAEMON_VERSION);
        let snapshot = next_event(&mut events).await;
        assert_eq!(snapshot["type"], "snapshot");
        assert_eq!(snapshot["shell_terminals"], serde_json::json!([]));

        let create = r#"{"type":"create_shell_terminal","id":"create","project":"p1"}"#;
        requests.send(Frame::Text(create.into())).await.unwrap();
        let terminal = loop {
            let event = next_event(&mut events).await;
            if event["type"] == "shell_terminal_created" && event["id"] == "create" {
                break event["shell_terminal"]["id"].as_str().unwrap().to_string();
            }
        };

        let term_url = format!("ws://127.0.0.1:{port}/ws/term/{terminal}?key={TEST_KEY}");
        let (mut term, _) = tokio_tungstenite::connect_async(&term_url).await.unwrap();
        // The cursor position queries the shell's line editor asks are the daemon's to answer,
        // and never reach a client, unless the host answers them before the daemon sees them.
        async fn read_until(term: &mut Socket, needle: &str) -> String {
            let mut seen = String::new();
            while !seen.contains(needle) {
                let frame = tokio::time::timeout(PATIENCE, term.next())
                    .await
                    .unwrap_or_else(|_| panic!("{needle:?} never arrived in {seen:?}"));
                match frame {
                    Some(Ok(Frame::Binary(bytes))) => {
                        assert!(
                            crate::platform::term::facts().host_answers_queries
                                || !bytes.windows(4).any(|query| query == b"\x1b[6n"),
                            "a query the daemon answers reached the client"
                        );
                        seen.push_str(&String::from_utf8_lossy(&bytes))
                    }
                    // The replay's mark, which `replay_mark` reads.
                    Some(Ok(Frame::Text(_))) => {}
                    other => panic!(
                        "the terminal socket ended before {needle:?}: {other:?} after {seen:?}"
                    ),
                }
            }
            seen
        }
        async fn replay_mark(term: &mut Socket) -> serde_json::Value {
            let frame = tokio::time::timeout(PATIENCE, term.next())
                .await
                .expect("the replay's mark in time")
                .unwrap()
                .unwrap();
            let Frame::Text(text) = frame else {
                panic!("an attach that does not open with the replay's mark: {frame:?}");
            };
            let mark: serde_json::Value = serde_json::from_str(&text).unwrap();
            assert_eq!(mark["type"], "replay", "{mark}");
            mark
        }
        term.send(Frame::Binary(b"echo $((6*7))\r".to_vec()))
            .await
            .unwrap();
        read_until(&mut term, "42").await;
        term.send(Frame::Text(
            r#"{"type":"resize","cols":100,"rows":40}"#.into(),
        ))
        .await
        .unwrap();
        term.send(Frame::Binary(b"stty size\r".to_vec()))
            .await
            .unwrap();
        read_until(&mut term, "40 100").await;
        drop(term);

        let history_url = format!("{term_url}&history=100");
        let (mut again, _) = tokio_tungstenite::connect_async(&history_url)
            .await
            .unwrap();
        let replay = read_until(&mut again, "40 100").await;
        assert!(replay.contains("42"), "{replay}");

        // Two clients answering the same output send the same answers: the first one's are
        // written, the other's copy is dropped, and so is a late answer to earlier output.
        let (mut other, _) = tokio_tungstenite::connect_async(&term_url).await.unwrap();
        let answered_at = replay_mark(&mut other).await["offset"].as_u64().unwrap();
        read_until(&mut other, "40 100").await;
        let reply = |data: &str, offset: u64| {
            Frame::Text(
                serde_json::json!({ "type": "reply", "data": data, "offset": offset }).to_string(),
            )
        };
        again
            .send(Frame::Binary(
                b"read -r answer; echo \"got[$answer]\"\r".to_vec(),
            ))
            .await
            .unwrap();
        read_until(&mut again, "got[$answer]").await;
        other.send(reply("first", answered_at)).await.unwrap();
        read_until(&mut again, "first").await;
        again.send(reply("copy", answered_at)).await.unwrap();
        again.send(reply("late", answered_at - 1)).await.unwrap();
        other.send(reply("\r", answered_at)).await.unwrap();
        let answered = read_until(&mut again, "]\r\n").await;
        assert!(answered.contains("got[first]"), "{answered}");
        drop(other);

        // A client attaching later starts from a first paint, which asks nothing, so all of it is
        // marked answered.
        let (mut third, _) = tokio_tungstenite::connect_async(&term_url).await.unwrap();
        let mark = replay_mark(&mut third).await;
        assert!(mark["offset"].as_u64().unwrap() > answered_at, "{mark}");
        assert_eq!(mark["answered"], mark["length"], "{mark}");
        drop(third);

        let close = format!(
            r#"{{"type":"close_shell_terminal","id":"close","shell_terminal":"{terminal}"}}"#
        );
        requests.send(Frame::Text(close)).await.unwrap();
        let mut deleted = false;
        loop {
            let event = next_event(&mut events).await;
            deleted |=
                event["type"] == "shell_terminal_deleted" && event["shell_terminal"] == terminal;
            if event["id"] == "close" {
                assert_eq!(event["type"], "ack", "{event}");
                break;
            }
        }
        assert!(deleted, "the deletion was not broadcast before the reply");
        let ended = tokio::time::timeout(PATIENCE, async {
            while let Some(Ok(frame)) = again.next().await {
                if matches!(frame, Frame::Close(_)) {
                    break;
                }
            }
        })
        .await;
        assert!(ended.is_ok(), "the terminal socket outlived its terminal");
        server.abort();
        drop(dir);
    }

    /// A rotation of the owner key ends a terminal socket the old key opened, without the client
    /// doing anything, and leaves one the launch key opened on the same terminal attached.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_rotation_ends_the_terminal_sockets_the_old_owner_key_opened() {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message as Frame;

        let (state, dir) = app_state("server-term-revoke");
        state.host_tools.replace(crate::host_tools::Tools {
            shell: crate::test_support::posix_shell,
            ..state.host_tools.get()
        });
        state
            .store
            .insert_workspace(&crate::test_support::workspace(&dir))
            .unwrap();
        let project = crate::test_support::ScratchDir::new("server-term-revoke-project");
        crate::test_support::insert_project(&state, &project);
        state
            .owner_key
            .enable(&crate::owner_key::path_in(&dir))
            .expect("the owner key");
        let owner = crate::owner_key::read_in(&dir).expect("the owner key");
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let served = state.clone();
        let server =
            tokio::spawn(async move { axum::serve(listener, browser_router(served)).await });

        let (control, _) = tokio_tungstenite::connect_async(format!(
            "ws://127.0.0.1:{port}/ws/control?key={TEST_KEY}"
        ))
        .await
        .unwrap();
        let (mut requests, mut events) = control.split();
        async fn next_event<S>(events: &mut S) -> serde_json::Value
        where
            S: futures_util::Stream<Item = Result<Frame, tokio_tungstenite::tungstenite::Error>>
                + Unpin,
        {
            let frame = tokio::time::timeout(PATIENCE, events.next())
                .await
                .expect("an event in time")
                .unwrap()
                .unwrap();
            let Frame::Text(text) = frame else {
                panic!("a control frame that is not text: {frame:?}");
            };
            serde_json::from_str(&text).unwrap()
        }
        let create = r#"{"type":"create_shell_terminal","id":"create","project":"p1"}"#;
        requests.send(Frame::Text(create.into())).await.unwrap();
        let terminal = loop {
            let event = next_event(&mut events).await;
            if event["type"] == "shell_terminal_created" && event["id"] == "create" {
                break event["shell_terminal"]["id"].as_str().unwrap().to_string();
            }
        };

        let url = |key: &str| format!("ws://127.0.0.1:{port}/ws/term/{terminal}?key={key}");
        let (mut owners, _) = tokio_tungstenite::connect_async(url(&owner)).await.unwrap();
        let (mut launch, _) = tokio_tungstenite::connect_async(url(TEST_KEY))
            .await
            .unwrap();
        // Each is attached once the replay's mark, a text frame, has come.
        for term in [&mut owners, &mut launch] {
            loop {
                let frame = tokio::time::timeout(PATIENCE, term.next())
                    .await
                    .expect("the replay's mark in time")
                    .unwrap()
                    .unwrap();
                if matches!(frame, Frame::Text(_)) {
                    break;
                }
            }
        }

        let local = super::test_support::serve_state(state.clone()).await;
        tokio::task::spawn_blocking(move || {
            let host = format!("Host: 127.0.0.1:{local}");
            assert_eq!(
                status_of(local, &keyed("POST /owner-key/rotate"), &[&host]),
                204
            );
        })
        .await
        .expect("the rotation ran");

        // Output the terminal had already sent may come first; then the socket ends.
        tokio::time::timeout(PATIENCE, async {
            loop {
                match owners.next().await {
                    None | Some(Err(_)) | Some(Ok(Frame::Close(_))) => break,
                    Some(Ok(_)) => {}
                }
            }
        })
        .await
        .expect("the owner key's terminal socket was ended");

        // The launch key's socket still drives the terminal.
        launch
            .send(Frame::Binary(b"echo $((6*7))\r".to_vec()))
            .await
            .unwrap();
        let mut seen = String::new();
        while !seen.contains("42") {
            let frame = tokio::time::timeout(PATIENCE, launch.next())
                .await
                .unwrap_or_else(|_| panic!("\"42\" never arrived in {seen:?}"));
            match frame {
                Some(Ok(Frame::Binary(bytes))) => seen.push_str(&String::from_utf8_lossy(&bytes)),
                Some(Ok(Frame::Text(_))) => {}
                other => panic!("the launch key's socket ended: {other:?} after {seen:?}"),
            }
        }

        let close = format!(
            r#"{{"type":"close_shell_terminal","id":"close","shell_terminal":"{terminal}"}}"#
        );
        requests.send(Frame::Text(close)).await.unwrap();
        loop {
            if next_event(&mut events).await["id"] == "close" {
                break;
            }
        }
        server.abort();
        drop(dir);
    }
}
