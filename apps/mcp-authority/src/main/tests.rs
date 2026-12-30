use std::{cell::RefCell, collections::BTreeMap, io::Cursor, rc::Rc};

use octoboard_mcp_device::{Binding, DeviceKey, Nonce, Purpose};
use serde_json::json;

use super::*;

const ZONE: &str = "secure.mcp.example.test";

#[test]
fn signing_exchange_concurrency_remains_bounded_when_the_rate_window_expires() {
    let start = Instant::now();
    let mut exchanges = Exchanges::default();

    for _ in 0..32 {
        assert!(exchanges.admit(start));
    }
    assert!(!exchanges.admit(start));
    let later = start + EXCHANGE_RATE_WINDOW;
    assert!(!exchanges.admit(later));

    exchanges.finish(EXCHANGE_RATE_WINDOW, false);
    assert!(exchanges.admit(later));
    assert!(!exchanges.admit(later));
}

#[test]
fn completed_and_failed_signing_exchanges_still_count_in_the_rolling_window() {
    let start = Instant::now();
    let half_window = EXCHANGE_RATE_WINDOW / 2;
    let mut exchanges = Exchanges::default();

    assert!(exchanges.admit(start));
    exchanges.finish(half_window, false);
    for _ in 1..64 {
        assert!(exchanges.admit(start + half_window));
        exchanges.finish(Duration::ZERO, true);
    }
    assert!(!exchanges.admit(start + half_window));
    let later = start + EXCHANGE_RATE_WINDOW;
    assert!(exchanges.admit(later));
    exchanges.finish(Duration::ZERO, true);
    assert!(!exchanges.admit(later));
}

fn report_fields(report: &str) -> BTreeMap<&str, &str> {
    report
        .strip_prefix("MCP signer ")
        .unwrap()
        .split_whitespace()
        .map(|field| field.split_once('=').expect("one aggregate field"))
        .collect()
}

#[test]
fn an_exchange_dropped_before_its_worker_finishes_releases_a_slot_and_counts_as_failed() {
    let meter = Arc::new(Mutex::new(Exchanges::default()));
    let _workers: Vec<_> = (0..31).map(|_| Exchange::begin(&meter).unwrap()).collect();
    let abandoned = Exchange::begin(&meter).unwrap();
    assert!(Exchange::begin(&meter).is_none());

    drop(abandoned);
    let _replacement = Exchange::begin(&meter).expect("the abandoned slot is available");
    let report = meter.lock().report(0);
    let fields = report_fields(&report);
    assert_eq!(fields["active"], "32");
    assert_eq!(fields["completed"], "1");
    assert_eq!(fields["failed"], "1");
    assert_eq!(fields["refused"], "1");
}

#[test]
fn signer_reports_only_aggregate_work_and_reload_checks() {
    let start = Instant::now();
    let mut exchanges = Exchanges::default();
    assert!(exchanges.admit(start));
    assert!(exchanges.admit(start));
    exchanges.finish(Duration::from_millis(10), true);
    exchanges.finish(Duration::from_millis(20), false);
    assert!(exchanges.admit(start + Duration::from_millis(20)));

    let report = exchanges.report(3);
    assert_eq!(
        report_fields(&report),
        BTreeMap::from([
            ("active", "1"),
            ("peak", "2"),
            ("completed", "2"),
            ("failed", "1"),
            ("refused", "0"),
            ("mean_us", "15000"),
            ("reload_checks", "3"),
        ])
    );
}

#[derive(Default)]
struct Terminal {
    output: Vec<u8>,
    flushed: bool,
}

#[derive(Clone, Default)]
struct Stdout(Rc<RefCell<Terminal>>);

impl Write for Stdout {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0.borrow_mut().output.extend(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.0.borrow_mut().flushed = true;
        Ok(())
    }
}

struct Prover<F> {
    output: Stdout,
    response: Option<F>,
    stdin: Cursor<Vec<u8>>,
}

impl<F: FnOnce(Nonce) -> Vec<u8>> Read for Prover<F> {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        if let Some(prove) = self.response.take() {
            let terminal = self.output.0.borrow();
            assert!(terminal.flushed, "flush the nonce before reading the proof");
            let nonce = serde_json::from_slice(&terminal.output)
                .expect("only the nonce precedes the proof");
            self.stdin = Cursor::new(prove(nonce));
        }
        self.stdin.read(bytes)
    }
}

fn enroll_once<F: FnOnce(Nonce) -> Vec<u8>>(
    root: &Path,
    key: &DeviceKey,
    proof: F,
) -> (Result<()>, Vec<String>) {
    let output = Stdout::default();
    let input = Prover {
        output: output.clone(),
        response: Some(proof),
        stdin: Cursor::default(),
    };
    let public = serde_json::to_string(&key.public_key()).unwrap();
    let result = enroll(
        root,
        ZONE,
        &public,
        io::BufReader::new(input),
        output.clone(),
    );
    let lines = String::from_utf8(output.0.borrow().output.clone())
        .unwrap()
        .lines()
        .map(str::to_owned)
        .collect();
    (result, lines)
}

#[test]
fn enrollment_cli_reads_one_proof_and_persists_only_the_approved_binding() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("registry.sqlite");
    Operator::create(&path, ZONE).unwrap();
    let device = DeviceKey::create(&temp.path().join("device.key")).unwrap();
    let other = DeviceKey::create(&temp.path().join("other.key")).unwrap();

    for attempt in 0..3 {
        let (result, lines) = enroll_once(temp.path(), &device, |nonce| {
            let proof = match attempt {
                0 => other.prove(nonce, Purpose::Enroll { zone: ZONE }),
                1 => device.prove(
                    nonce,
                    Purpose::Enroll {
                        zone: "different.example.test",
                    },
                ),
                _ => {
                    let valid = device.prove(nonce, Purpose::Enroll { zone: ZONE });
                    return format!("[1,2]\n{}\n", json!(valid.as_slice())).into_bytes();
                }
            };
            format!("{}\n", json!(proof.as_slice())).into_bytes()
        });
        assert!(matches!(result, Err(Error::Refused)));
        assert_eq!(
            lines.len(),
            1,
            "failed enrollment never publishes a binding"
        );
        let counts: (u32, u32) = rusqlite::Connection::open(&path)
            .unwrap()
            .query_row(
                "SELECT (SELECT COUNT(*) FROM routes), (SELECT COUNT(*) FROM keys)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(counts, (0, 0));
    }

    let (result, lines) = enroll_once(temp.path(), &device, |nonce| {
        let proof = device.prove(nonce, Purpose::Enroll { zone: ZONE });
        format!("{}\nsecond proof is ignored\n", json!(proof.as_slice())).into_bytes()
    });
    result.unwrap();
    assert_eq!(lines.len(), 2);
    let route: Binding = serde_json::from_str(&lines[1]).unwrap();
    assert_eq!(route.public_key, device.public_key());
    assert_eq!(route.generation, 1);
    let (label, zone) = route.hostname.split_once('.').unwrap();
    assert_eq!(label.len(), 32);
    assert_eq!(zone, ZONE);

    let verifier = Verifier::open(&path, ZONE).unwrap();
    assert!(verifier
        .begin(
            &route,
            octoboard_mcp_authority::Request::Tunnel {
                connection: [9; 32]
            }
        )
        .is_ok());
}
