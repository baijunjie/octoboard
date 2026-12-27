use super::*;
use crate::cli::{Cli, Command};
use crate::test_support::{accept_past_probes, probe_port, PATIENCE, TEST_KEY};
use clap::Parser;
use serde_json::Value;
use std::net::{Ipv4Addr, TcpListener};
use std::thread::JoinHandle;
use tokio_tungstenite::tungstenite::{self, Message};

fn examples() -> Value {
    let mut data: Value = serde_json::from_str(include_str!(
        "../../../../../contracts/direct/v1/management.json"
    ))
    .unwrap();
    let expires = crate::time::now_millis() + pairing::LIFETIME.as_millis() as i64;
    for key in ["invitation", "pending"] {
        data[key]["result"]["expires_at"] = json!(expires);
    }
    data
}

fn serve(data: Value) -> (u16, JoinHandle<Vec<Value>>) {
    serve_with(data, |_, _| {})
}

fn serve_with(
    mut data: Value,
    mut before: impl FnMut(&[Value], &mut Value) + Send + 'static,
) -> (u16, JoinHandle<Vec<Value>>) {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let worker = std::thread::spawn(move || {
        let stream = accept_past_probes(&listener);
        stream.set_read_timeout(Some(PATIENCE)).unwrap();
        stream.set_write_timeout(Some(PATIENCE)).unwrap();
        let mut socket = tungstenite::accept(stream).unwrap();
        let generation = data["generation"]
            .as_u64()
            .unwrap_or(crate::protocol::GENERATION as u64);
        let hello = json!({"type":"hello", "generation":generation});
        let snapshot = json!({"type":"snapshot","host":{"direct_access":data["supported"].as_bool().unwrap_or(true)}});
        let mut asked = Vec::new();
        for frame in [hello, snapshot] {
            if socket.send(Message::text(frame.to_string())).is_err() {
                return asked;
            }
        }
        while let Ok(Message::Text(text)) = socket.read() {
            let request: Value = serde_json::from_str(&text).unwrap();
            assert_eq!(request["type"], "direct");
            let op = &request["operation"];
            serde_json::from_value::<crate::protocol::DirectOperation>(op.clone())
                .expect("a valid daemon operation");
            asked.push(op.clone());
            let key = match op["kind"].as_str().unwrap() {
                "status" => "status",
                "list" => "devices",
                "issue" => "invitation",
                "pending" => "pending",
                _ => "applied",
            };
            if asked.len() == 1 && data["notify"] == true {
                socket
                    .send(Message::text(data["changed"].to_string()))
                    .unwrap();
            }
            before(&asked, &mut data);
            if data["notify_write"] == true && matches!(key, "applied" | "invitation") {
                socket
                    .send(Message::text(data["changed"].to_string()))
                    .unwrap();
            }
            let mut reply = data[key].clone();
            reply["id"] = request["id"].clone();
            if socket.send(Message::text(reply.to_string())).is_err() {
                break;
            }
        }
        asked
    });
    assert_eq!(probe_port(port), "HTTP/1.1 404 Not Found");
    (port, worker)
}

struct Run {
    out: String,
    err: String,
    asked: Vec<Value>,
    result: Result<()>,
}

impl Run {
    fn refused(&self, reason: &str) {
        let error = self.result.as_ref().unwrap_err().to_string();
        assert!(error.contains(reason), "{error}");
    }
    fn output(&self) -> Value {
        self.result.as_ref().unwrap();
        assert_eq!(self.out.lines().count(), 1);
        serde_json::from_str(&self.out).unwrap()
    }
}

fn invoke(data: Value, args: &str, terminal: bool, answers: &[&str]) -> Run {
    let cli = Cli::try_parse_from(
        ["octoboardd", "direct"]
            .into_iter()
            .chain(args.split_whitespace()),
    )
    .unwrap();
    let Some(Command::Direct(options)) = cli.command else {
        panic!()
    };
    let mut worker = None;
    let (mut out, mut err) = (Vec::new(), Vec::new());
    let mut answers = answers.iter();
    let result = act(
        || {
            let (port, thread) = serve(data);
            worker = Some(thread);
            Client::open(port, TEST_KEY)
        },
        options,
        &mut Console {
            input_terminal: terminal,
            output_terminal: terminal,
            error_terminal: terminal,
            out: &mut out,
            err: &mut err,
            clear: || Ok(()),
            heartbeat: HEARTBEAT,
            read: &mut || {
                let (tx, rx) = std::sync::mpsc::channel();
                tx.send(Ok(answers.next().expect("unexpected prompt").to_string()))
                    .unwrap();
                rx
            },
        },
        "Fixture",
    );
    Run {
        out: String::from_utf8(out).unwrap(),
        err: String::from_utf8(err).unwrap(),
        asked: worker.map(|w| w.join().unwrap()).unwrap_or_default(),
        result,
    }
}

#[test]
fn status_and_list_refresh_after_notifications_and_expose_only_public_fields() {
    let mut data = examples();
    data["notify"] = json!(true);
    let status = invoke(data.clone(), "status --json", false, &[]);
    assert_eq!(status.output(), data["status"]["result"]);
    assert_eq!(
        status.asked,
        vec![
            json!({"kind":"status"}),
            json!({"kind":"list"}),
            json!({"kind":"status"}),
            json!({"kind":"list"})
        ]
    );
    data["devices"]["result"]["devices"][0]["private"] = json!("never print");
    let list = invoke(data.clone(), "list --json", false, &[]);
    assert_eq!(list.output(), examples()["devices"]["result"]);
    let text = invoke(data.clone(), "list", true, &[]);
    text.result.unwrap();
    for field in [
        "Blue client",
        "remote window or browser",
        "UTC",
        "never",
        data["paired"]["device"]["device"].as_str().unwrap(),
    ] {
        assert!(text.out.contains(field));
    }
    data["status"] = data["service_limited"].clone();
    assert!(invoke(data, "status", true, &[])
        .out
        .contains("Try again later"));
}

#[test]
fn confirmation_covers_the_service_and_the_exact_roster_revision() {
    let data = examples();
    let run = invoke(
        data.clone(),
        "on --service wss://other.example.org",
        true,
        &["y"],
    );
    run.result.unwrap();
    assert!(
        run.err.contains("other.example.org")
            && run.err.contains("STUN")
            && run.err.contains("Fixture")
    );
    assert_eq!(
        run.asked[2],
        json!({"kind":"enable","origin":"wss://other.example.org","revision":"revision-2"})
    );
    let id = data["paired"]["device"]["device"].as_str().unwrap();
    for args in ["off", "on", &format!("revoke {id}")] {
        let run = invoke(data.clone(), args, false, &[]);
        run.refused("--yes");
        assert_eq!(run.asked.len(), 2);
        assert!(run.err.contains("Blue client"));
        let run = invoke(data.clone(), &format!("{args} --yes --json"), false, &[]);
        assert_eq!(run.output(), data["applied"]["result"]);
        assert_eq!(run.asked[2]["revision"], "revision-2");
        if args.starts_with("revoke") {
            assert_eq!(run.asked[2]["device"], id);
        }
    }
    invoke(data.clone(), "off", true, &["n"]).refused("cancelled");
    invoke(data, "revoke short --yes", false, &[]).refused("invalid device ID");
}

#[test]
fn invitation_and_comparison_are_private_and_never_imply_approval() {
    let data = examples();
    for args in [
        "pair",
        "pair --text",
        "pair --yes --json",
        "pair pending --json",
    ] {
        let run = invoke(data.clone(), args, false, &[]);
        run.refused("--show-secret");
        assert!(run.out.is_empty());
        assert_eq!(
            run.asked.len(),
            if args.contains("pending") { 0 } else { 2 }
        );
    }
    invoke(data.clone(), "pair --json --show-secret", false, &[]).refused("--yes");
    let run = invoke(data.clone(), "pair --yes --json --show-secret", false, &[]);
    let output = run.output();
    for field in ["pairing", "uri", "expires_at"] {
        assert_eq!(output[field], data["invitation"]["result"][field]);
        if let Some(secret) = output[field].as_str() {
            assert!(!run.err.contains(secret));
        }
    }
    assert!(output.get("qr").is_none());
    assert!(run.err.contains("scrollback"));
    assert_eq!(run.asked.len(), 3);
    assert_eq!(
        run.asked[2],
        json!({"kind":"issue","revision":"revision-2","detached":true})
    );
}

#[test]
fn interactive_comparison_is_separate_even_with_yes_and_echoes_leading_zeroes() {
    let mut data = examples();
    data["pending"]["result"]["client"]["code"] = json!("002001");
    let run = invoke(data.clone(), "pair --yes", true, &["n"]);
    run.refused("rejected");
    assert!(run.out.contains("█") && !run.out.contains("octoboard+direct"));
    assert!(run.err.contains("002001") && run.err.contains("Blue client"));
    assert_eq!(run.asked[2]["detached"], false);
    assert_eq!(run.asked[4]["kind"], "reject");
    let run = invoke(data.clone(), "pair --text", true, &["yes", "y"]);
    run.result.unwrap();
    assert_eq!(
        run.out.trim(),
        data["invitation"]["result"]["uri"].as_str().unwrap()
    );
    assert_eq!(run.asked[4]["kind"], "approve");
    for field in ["device", "exchange", "code"] {
        assert_eq!(
            run.asked[4][field],
            data["pending"]["result"]["client"][field]
        );
    }
    let run = invoke(data, "pair --yes", true, &[""]);
    run.refused("cancelled");
    assert_eq!(run.asked[4]["kind"], "cancel");
}

#[test]
fn script_must_supply_the_exact_observation_and_an_independent_decision() {
    let data = examples();
    let handle = data["invitation"]["result"]["pairing"].clone();
    let private = json!({"pairing":handle}).to_string();
    let observed = invoke(
        data.clone(),
        "pair pending --json --show-secret",
        false,
        &[&private],
    )
    .output();
    assert_eq!(observed, data["pending"]["result"]);
    let input = json!({"pairing":handle,"client":observed["client"]}).to_string();
    invoke(data.clone(), "pair approve", false, &[]).refused("--yes");
    invoke(data.clone(), "pair approve --yes", false, &[&private]).refused("observed");
    for step in ["approve", "reject", "cancel"] {
        let run = invoke(
            data.clone(),
            &format!("pair {step} --yes --json"),
            false,
            &[&input],
        );
        assert_eq!(run.output(), data["applied"]["result"]);
        assert_eq!(run.asked.len(), 1);
        let op = &run.asked[0];
        assert_eq!(op["kind"], step);
        assert_eq!(op["pairing"], handle);
        if step != "cancel" {
            for field in ["device", "exchange", "code"] {
                assert_eq!(op[field], observed["client"][field]);
            }
        }
        assert!(run.err.is_empty());
    }
}

#[test]
fn failures_never_retry_a_decision_or_print_remote_diagnostics() {
    let mut data = examples();
    let input = json!({
        "pairing": data["invitation"]["result"]["pairing"],
        "client": data["pending"]["result"]["client"],
    })
    .to_string();
    for code in [
        "direct_mismatch",
        "direct_stale",
        "direct_replay",
        "direct_forbidden",
        "direct_expired",
        "direct_cancelled",
    ] {
        data["applied"] = json!({"type":"error","code":code,"params":{},"message":"sensitive"});
        let run = invoke(data.clone(), "pair approve --yes --json", false, &[&input]);
        run.refused(code);
        assert!(run.out.is_empty() && !run.result.unwrap_err().to_string().contains("sensitive"));
        assert_eq!(run.asked.len(), 1);
    }
    data["invitation"]["result"]["expires_at"] = json!(1);
    let expired = invoke(data.clone(), "pair --json --yes --show-secret", false, &[]);
    expired.refused("direct_expired");
    assert!(expired.out.is_empty());
    assert_eq!(expired.asked[3]["kind"], "cancel");
    data["status"]["result"]["failure"] = json!("new_failure");
    invoke(data, "status --json", false, &[]).refused("unknown Connection service");
}

#[test]
fn a_stopped_daemon_handover_wrong_user_incompatible_and_unsupported_are_distinct() {
    assert!(owner(Ok(Found::NotRunning { waited: false }))
        .unwrap()
        .is_none());
    assert!(owner(Ok(Found::NotRunning { waited: true }))
        .unwrap()
        .is_none());
    assert!(owner(Ok(Found::Unrecorded))
        .unwrap_err()
        .to_string()
        .contains("handover"));
    assert!(
        owner(Err(io::Error::from(io::ErrorKind::PermissionDenied).into()))
            .unwrap_err()
            .to_string()
            .contains("daemon user")
    );
    for (field, value, reason) in [
        ("generation", json!(0), "incompatible"),
        ("supported", json!(false), "direct_unavailable"),
    ] {
        let mut data = examples();
        data[field] = value;
        let run = invoke(data, "status", false, &[]);
        run.refused(reason);
        assert!(run.asked.is_empty());
    }
}

#[cfg(unix)]
#[test]
fn the_command_uses_the_running_daemon_and_leaves_its_lifetime_alone() {
    use crate::cli::background_tests::{command, finished, StandIn};
    use crate::test_support::ScratchDir;
    let home = ScratchDir::new("direct-host");
    let (status, _, err) = finished(command(&home, "direct status --json"));
    assert_eq!(status, NOT_RUNNING);
    assert!(err.contains("not running"));
    for application in [Some(true), Some(false), None] {
        let (port, worker) = serve(examples());
        let mut daemon = match application {
            Some(app) => StandIn::start_listening_on(&home, port, app),
            None => {
                let mut service = StandIn::start_service_managed_on(&home, port);
                service.await_line("recorded");
                service
            }
        };
        let (status, out, err) = finished(command(&home, "direct status --json"));
        assert_eq!(status, 0, "{err}");
        assert!(out.contains("direct.example.org"));
        assert_eq!(worker.join().unwrap().len(), 2);
        assert!(daemon.running());
        daemon.end();
    }
}

#[test]
fn malformed_private_input_and_terminal_controls_never_reach_a_decision() {
    let mut data = examples();
    let input = json!({"pairing":data["invitation"]["result"]["pairing"],
                       "client":data["pending"]["result"]["client"]});
    for (field, value) in [
        ("code", json!("12345")),
        ("exchange", json!("short")),
        ("device", json!("short")),
    ] {
        let mut invalid = input.clone();
        invalid["client"][field] = value;
        let run = invoke(
            data.clone(),
            "pair approve --yes",
            false,
            &[&invalid.to_string()],
        );
        run.refused("invalid");
        assert!(run.asked.is_empty());
    }
    data["pending"]["result"]["client"]["name"] = json!("scan\u{1b}[2J");
    let run = invoke(data.clone(), "pair --yes --text", true, &[]);
    run.refused("invalid device profile");
    assert!(!run.err.contains("\u{1b}"));
    assert_eq!(run.asked.len(), 4);
    data["devices"]["result"]["devices"][0]["kind"] = json!("watch");
    data["devices"]["result"]["devices"][0]["source"]["channel"] = json!("new");
    let output = invoke(data, "list --json", false, &[]).output();
    assert_eq!(output["devices"][0]["kind"], "unknown");
    assert_eq!(output["devices"][0]["source"]["channel"], "unknown");
}

#[test]
fn successful_writes_are_final_and_a_malformed_detached_invitation_is_withdrawn() {
    let mut data = examples();
    data["notify_write"] = json!(true);
    let run = invoke(data.clone(), "off --yes --json", false, &[]);
    assert_eq!(run.output(), data["applied"]["result"]);
    assert_eq!(run.asked.len(), 3);
    data["invitation"]["result"]["uri"] = json!(false);
    let run = invoke(data.clone(), "pair --json --show-secret --yes", false, &[]);
    run.refused("invalid Direct connection result");
    assert_eq!(
        run.asked[3],
        json!({"kind":"cancel","pairing":data["invitation"]["result"]["pairing"]})
    );
    assert!(run.out.is_empty());
}

#[test]
fn unknown_states_and_unsafe_names_cannot_prevent_revocation_or_rejection() {
    let mut data = examples();
    data["status"]["result"]["service"] = json!("updated");
    data["status"]["result"]["failure"] = json!("unrecognized");
    data["devices"]["result"]["devices"][0]["name"] = json!("bad\nname");
    let id = data["paired"]["device"]["device"].as_str().unwrap();
    for args in ["off --yes", &format!("revoke {id} --yes")] {
        let run = invoke(data.clone(), args, false, &[]);
        run.result.unwrap();
        assert!(run.err.contains("Unknown device") && !run.err.contains("bad"));
    }
    let run = invoke(data.clone(), "status", true, &[]);
    run.refused("unknown Connection service");
    assert!(run.out.contains("unknown"));
    data["pending"]["result"]["client"]["name"] = json!("bad\nname");
    let input=json!({"pairing":data["invitation"]["result"]["pairing"],"client":data["pending"]["result"]["client"]}).to_string();
    let run = invoke(data.clone(), "pair reject --yes", false, &[&input]);
    run.result.unwrap();
    assert_eq!(run.asked[0]["kind"], "reject");
    let run = invoke(data, "pair approve --yes", false, &[&input]);
    run.refused("invalid device profile");
    assert!(run.asked.is_empty());
}

#[test]
fn a_pending_comparison_keeps_reading_until_the_daemon_withdraws_it() {
    let (port, worker) = serve_with(examples(), |asked, data| {
        if asked.len() == 5 {
            data["pending"] = data["failed"].clone();
            data["pending"]["code"] = json!("direct_cancelled");
        }
    });
    let cli = Cli::try_parse_from(["octoboardd", "direct", "pair", "--text", "--yes"]).unwrap();
    let Some(Command::Direct(options)) = cli.command else {
        panic!()
    };
    let (_held, rx) = std::sync::mpsc::channel();
    let mut input = Some(rx);
    let mut console = Console {
        input_terminal: true,
        output_terminal: true,
        error_terminal: true,
        out: &mut io::sink(),
        err: &mut io::sink(),
        clear: || Ok(()),
        heartbeat: HEARTBEAT,
        read: &mut || input.take().unwrap(),
    };
    let error = act(
        || Client::open(port, TEST_KEY),
        options,
        &mut console,
        "Fixture",
    )
    .unwrap_err();
    assert!(error.to_string().contains("direct_cancelled"), "{error}");
    let asked = worker.join().unwrap();
    assert_eq!(asked[3], asked[4]);
    assert_eq!(asked[4]["kind"], "pending");
}

#[cfg(unix)]
#[test]
fn only_an_answer_after_the_comparison_can_decide_a_pairing() {
    use crate::cli::background_tests::{finished, terminal_command, StandIn};
    use crate::test_support::ScratchDir;
    use std::fs::File;
    use std::os::fd::{AsRawFd, FromRawFd};

    for (first, during_scan, decision, expected) in [
        ("y\ny\n", "", "n\n", "reject"),
        ("y\n", "\n", "y\n", "approve"),
    ] {
        let home = ScratchDir::new("direct-terminal");
        let (mut master, mut slave) = (-1, -1);
        // SAFETY: openpty writes the two descriptors, which are each owned once on success.
        let (mut master, slave) = unsafe {
            assert_eq!(
                libc::openpty(
                    &mut master,
                    &mut slave,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut()
                ),
                0
            );
            for fd in [master, slave] {
                assert_eq!(libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC), 0);
            }
            (File::from_raw_fd(master), File::from_raw_fd(slave))
        };
        let input = slave.try_clone().unwrap();
        let mut early = master.try_clone().unwrap();
        let (port, worker) = serve_with(examples(), move |asked, _| {
            if asked.len() == 4 && !during_scan.is_empty() {
                early.write_all(during_scan.as_bytes()).unwrap();
                // Linux delivers PTY input asynchronously. Hold the comparison until the
                // complete line is readable on the slave side.
                let mut ready = libc::pollfd {
                    fd: input.as_raw_fd(),
                    events: libc::POLLIN,
                    revents: 0,
                };
                // SAFETY: one valid pollfd borrowing the open slave descriptor.
                let count = unsafe { libc::poll(&mut ready, 1, PATIENCE.as_millis() as i32) };
                assert_eq!(count, 1);
                assert_ne!(ready.revents & libc::POLLIN, 0);
            }
        });
        let mut daemon = StandIn::start_listening_on(&home, port, false);
        let mut child = terminal_command(&home, "direct pair --text --show-secret", slave);
        let mut reader = master.try_clone().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut buf = [0; 1024];
            while let Ok(n @ 1..) = reader.read(&mut buf) {
                if tx.send(buf[..n].to_vec()).is_err() {
                    break;
                }
            }
        });
        let mut transcript = String::new();
        for (prompt, answer) in [("Continue?", first), ("approve this device?", decision)] {
            let deadline = Instant::now() + PATIENCE;
            while !transcript.contains(prompt) {
                let bytes = rx
                    .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                    .expect("a terminal prompt");
                transcript.push_str(&String::from_utf8_lossy(&bytes));
            }
            master.write_all(answer.as_bytes()).unwrap();
        }
        assert!(child.ends());
        let (code, out, _) = finished(child);
        assert_eq!(code, if expected == "approve" { 0 } else { 1 });
        assert!(out.contains("octoboard+direct://v1/"));
        assert!(!transcript.contains("octoboard+direct://"));
        assert_eq!(worker.join().unwrap().last().unwrap()["kind"], expected);
        daemon.end();
    }
}

#[test]
fn a_slow_confirmation_refreshes_the_connection_and_refuses_a_changed_revision() {
    let (port, worker) = serve_with(examples(), |asked, data| {
        if asked.len() == 3 {
            for key in ["status", "devices"] {
                data[key]["result"]["revision"] = json!("new");
            }
        }
    });
    let mut client = Client::open(port, TEST_KEY).unwrap();
    let (status, _) = client.state().unwrap();
    let (_held, rx) = std::sync::mpsc::channel();
    let mut input = Some(rx);
    let mut console = Console {
        input_terminal: true,
        output_terminal: true,
        error_terminal: true,
        out: &mut io::sink(),
        err: &mut io::sink(),
        clear: || Ok(()),
        heartbeat: Duration::from_millis(1),
        read: &mut || input.take().unwrap(),
    };
    let err = console
        .confirm(false, false, &mut client, &status.revision)
        .unwrap_err();
    assert!(err.to_string().contains("direct_stale"), "{err}");
    drop(client);
    let asked = worker.join().unwrap();
    assert_eq!(&asked[..2], &asked[2..]);
}

#[test]
fn only_safe_error_codes_are_printed() {
    for code in ["new.code_1", "bad code", "secret\nvalue"] {
        let mut data = examples();
        data["status"] = json!({"type":"error","code":code,"message":"private text"});
        let run = invoke(data, "status", false, &[]);
        let message = run.result.unwrap_err().to_string();
        assert_eq!(message.contains(code), code == "new.code_1");
        assert!(!message.contains("private text"));
    }
}

#[test]
fn a_failed_input_flush_prevents_issuing_an_interactive_invitation() {
    let (port, worker) = serve(examples());
    let cli = Cli::try_parse_from(["octoboardd", "direct", "pair", "--text", "--yes"]).unwrap();
    let Some(Command::Direct(options)) = cli.command else {
        panic!()
    };
    let mut err = Vec::new();
    let mut console = Console {
        input_terminal: true,
        output_terminal: true,
        error_terminal: true,
        out: &mut io::sink(),
        err: &mut err,
        clear: || Err(io::ErrorKind::PermissionDenied.into()),
        heartbeat: HEARTBEAT,
        read: &mut || panic!("read after failed flush"),
    };
    let error = act(
        || Client::open(port, TEST_KEY),
        options,
        &mut console,
        "Fixture",
    )
    .unwrap_err();
    assert!(error.to_string().contains("discard earlier terminal input"));
    assert!(!String::from_utf8(err).unwrap().contains("Compare"));
    assert_eq!(worker.join().unwrap().len(), 2);
}
