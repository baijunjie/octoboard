use super::*;
use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt, DuplexStream};
use tokio_tungstenite::tungstenite::protocol::{frame::coding::CloseCode, CloseFrame};

async fn request(io: &mut DuplexStream) -> String {
    let mut header = vec![];
    while !header.ends_with(b"\r\n\r\n") {
        header.push(io.read_u8().await.unwrap());
        assert!(header.len() < 4096);
    }
    let header = String::from_utf8(header).unwrap();
    assert!(header.starts_with("GET /v1 HTTP/1.1\r\n"));
    header
        .lines()
        .find_map(|s| s.strip_prefix("sec-websocket-key: "))
        .unwrap()
        .to_owned()
}

async fn upgraded(
    name: &str,
) -> (
    Box<dyn Mailbox>,
    WebSocketStream<DuplexStream>,
    Rendezvous,
    Scope,
) {
    let (io, mut peer) = duplex(8192);
    let policy = Rendezvous::default();
    let scope = Scope::target(&format!("wss://{name}.example"), [1; 32]);
    let (result, peer) = tokio::join!(policy.handshake(&scope, "Direct test".into(), io), async {
        let key = request(&mut peer).await;
        let accept = derive_accept_key(key.as_bytes());
        peer.write_all(format!("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n").as_bytes()).await.unwrap();
        WebSocketStream::from_raw_socket(peer, Role::Server, None).await
    });
    (result.unwrap(), peer, policy, scope)
}

#[test]
fn retry_after_is_bounded_even_for_overflowing_numbers() {
    for value in [
        "9999999999999999999999999999999999999",
        "90001",
        "Fri, 01 Jan 2100 00:00:00 GMT",
    ] {
        assert_eq!(retry_after(value), Some(Duration::from_secs(90000)));
    }
    assert_eq!(retry_after("15"), Some(Duration::from_secs(15)));
    assert_eq!(retry_after("-1"), None);
}

#[tokio::test(start_paused = true)]
async fn refusals_and_incomplete_upgrades_set_the_shared_pause() {
    for (n, (status, body, expected)) in [
        (429, "", Error::TimedOut),
        (503, "", Error::TimedOut),
        (503, r#"{"v":1,"error":"disabled"}"#, Error::Disabled),
        (401, r#"{"v":1,"error":"expired"}"#, Error::Expired),
        (403, r#"{"v":1,"error":"invalid"}"#, Error::Invalid),
        (409, r#"{"v":1,"error":"busy"}"#, Error::Limit),
        (101, "", Error::Invalid),
    ]
    .into_iter()
    .enumerate()
    {
        let policy = Rendezvous::default();
        let scope = Scope::target(&format!("wss://refused-{n}.example"), [1; 32]);
        let (io, mut peer) = duplex(8192);
        let operation = policy.handshake(&scope, "Direct fake".into(), io);
        let (result, ()) = tokio::join!(policy.dial(&scope, operation), async {
            request(&mut peer).await;
            let len = body.len().max(1);
            peer.write_all(format!("HTTP/1.1 {status} Response\r\nRetry-After: 500\r\nContent-Length: {len}\r\n\r\n{body}").as_bytes()).await.unwrap();
        });
        assert_eq!(result.err(), Some(expected));
        let delay = policy.retry_in(&scope.origin, [1; 32]);
        if status == 101 {
            assert!(!delay.is_zero());
        } else {
            assert!(delay >= Duration::from_secs(489));
        }
        if expected == Error::Expired {
            assert_eq!(policy.allowed(&scope), Err(Error::Discovery));
        }
        if expected == Error::Disabled {
            assert_eq!(
                policy.check_retry(&scope.origin, [2; 32]),
                Err(Error::Disabled)
            );
            assert!(policy.retry_in(&scope.origin, [2; 32]) >= Duration::from_secs(3600));
        }
    }
}

#[tokio::test(start_paused = true)]
async fn ping_is_a_control_frame_and_the_first_missed_pong_ends_the_registration() {
    let (mut mail, mut peer, policy, scope) = upgraded("heartbeat").await;
    for _ in 0..4 {
        policy.registration_timeout(&scope.origin, [1; 32]);
        tokio::time::advance(policy.retry_in(&scope.origin, [1; 32])).await;
    }
    let (result, ()) = tokio::join!(mail.receive(), async {
        assert!(matches!(peer.next().await, Some(Ok(Message::Ping(_)))));
        peer.flush().await.unwrap();
        assert!(matches!(peer.next().await, Some(Ok(Message::Ping(_)))));
        // Leave the second automatic pong buffered on this endpoint.
    });
    assert_eq!(result, Err(Error::Discovery));
    assert!(!mail.registered());
    assert!(policy.retry_in(&scope.origin, [1; 32]) <= Duration::from_secs(1));
    assert!(!policy.retry_in(&scope.origin, [1; 32]).is_zero());
}

#[tokio::test(start_paused = true)]
async fn only_the_exact_replacement_close_stops_restoration() {
    for (reason, replaced) in [("Registration replaced", true), ("Other", false)] {
        let (mut mail, mut peer, policy, scope) =
            upgraded(if replaced { "replacement" } else { "ordinary" }).await;
        peer.send(Message::Text(r#"{"error":"busy","v":1}"#.into()))
            .await
            .unwrap();
        // The direct connection wins the race after busy but before close.
        // Re-enter receive on the same registration without losing the reason.
        assert!(mail.receive().now_or_never().is_none());
        peer.send(Message::Close(Some(CloseFrame {
            code: CloseCode::Policy,
            reason: reason.into(),
        })))
        .await
        .unwrap();
        assert_eq!(mail.receive().await, Err(Error::Limit));
        assert_eq!(mail.replaced(), replaced);
        assert_eq!(policy.retry_in(&scope.origin, [1; 32]).is_zero(), replaced);
    }
}

#[test]
fn platform_verifier_rejects_expired_and_wrong_name_even_with_a_trusted_issuer() {
    use rcgen::{
        BasicConstraints, CertificateParams, DnType, ExtendedKeyUsagePurpose, IsCa, Issuer,
        KeyPair, KeyUsagePurpose,
    };
    use rustls::{
        client::danger::ServerCertVerifier,
        pki_types::{ServerName, UnixTime},
    };
    let mut ca = CertificateParams::new(Vec::new()).unwrap();
    ca.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    ca.distinguished_name
        .push(DnType::CommonName, "Direct test root");
    ca.key_usages.push(KeyUsagePurpose::KeyCertSign);
    let key = KeyPair::generate().unwrap();
    let root = ca.self_signed(&key).unwrap();
    let issuer = Issuer::new(ca, key);
    let verifier = rustls_platform_verifier::Verifier::new_with_extra_roots(
        [root.der().clone()],
        Arc::new(rustls::crypto::ring::default_provider()),
    )
    .unwrap();
    let leaf = |expired: bool| {
        let mut params = CertificateParams::new(vec!["direct.test".into()]).unwrap();
        params
            .distinguished_name
            .push(DnType::CommonName, "direct.test");
        params
            .extended_key_usages
            .push(ExtendedKeyUsagePurpose::ServerAuth);
        if expired {
            params.not_after = rcgen::date_time_ymd(2010, 1, 1);
        }
        params
            .signed_by(&KeyPair::generate().unwrap(), &issuer)
            .unwrap()
    };
    let ok = leaf(false);
    let valid = |cert: &rcgen::Certificate, host: &'static str| {
        verifier
            .verify_server_cert(
                cert.der(),
                &[],
                &ServerName::try_from(host).unwrap(),
                &[],
                UnixTime::now(),
            )
            .is_ok()
    };
    assert!(valid(&ok, "direct.test"));
    assert!(!valid(&ok, "wrong.test"));
    assert!(!valid(&leaf(true), "direct.test"));
}

#[tokio::test(start_paused = true)]
async fn only_an_unanswered_client_deadline_counts_after_upgrade() {
    for (name, completed) in [("stalled", false), ("answered", true)] {
        let (mut mail, _peer, policy, scope) = upgraded(name).await;
        mail.expect_proof_by(crate::signal::dial_deadline());
        if completed {
            mail.complete().await.unwrap();
        }
        tokio::time::advance(Duration::from_secs(13)).await;
        drop(mail);
        assert_eq!(policy.retry_in(&scope.origin, [1; 32]).is_zero(), completed);
    }
    let (mut mail, _peer, policy, scope) = upgraded("cancelled").await;
    mail.expect_proof_by(crate::signal::dial_deadline());
    drop(mail);
    assert!(policy.retry_in(&scope.origin, [1; 32]).is_zero());
}

#[tokio::test]
async fn cancelled_receive_preserves_partial_frames_and_the_next_ping() {
    let (mut mail, mut peer, _, _) = upgraded("fragment").await;
    // Unmasked server text frame split inside its payload, then a Ping.
    peer.get_mut().write_all(b"\x81\x05ab").await.unwrap();
    assert!(mail.receive().now_or_never().is_none());
    peer.get_mut().write_all(b"cde\x89\x01!").await.unwrap();
    assert_eq!(mail.receive().await.unwrap(), "abcde");
    assert!(mail.receive().now_or_never().is_none());
    assert_eq!(
        peer.next().await.unwrap().unwrap(),
        Message::Pong(vec![b'!'])
    );
    peer.send(Message::Text("next".into())).await.unwrap();
    assert_eq!(mail.receive().await.unwrap(), "next");
}

#[tokio::test(start_paused = true)]
async fn expired_admission_backs_off_even_without_a_retry_header() {
    let policy = Rendezvous::default();
    let scope = Scope::target("wss://skew.example", [1; 32]);
    for round in 0..5 {
        let (io, mut peer) = duplex(8192);
        let handshake = policy.handshake(&scope, "Direct expired".into(), io);
        let (result, ()) = tokio::join!(policy.dial(&scope, handshake), async {
            request(&mut peer).await;
            let body = r#"{"v":1,"error":"expired"}"#;
            peer.write_all(
                format!(
                    "HTTP/1.1 401 Unauthorized\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        });
        assert_eq!(result.err(), Some(Error::Expired));
        let delay = policy.retry_in(&scope.origin, [1; 32]);
        assert!(delay >= Duration::from_millis(500 << round));
        assert_eq!(policy.allowed(&scope), Err(Error::Discovery));
        tokio::time::advance(delay).await;
    }
}

#[tokio::test(start_paused = true)]
async fn repeated_upgrades_then_immediate_disconnects_keep_backing_off() {
    for n in 0..8 {
        let (mut mail, peer, policy, scope) = upgraded("flapping").await;
        drop(peer);
        assert_eq!(mail.receive().await, Err(Error::Discovery));
        let pause = policy.retry_in(&scope.origin, [1; 32]);
        let cap = (1000u64 << n).min(60_000);
        assert!((cap / 2..=cap).contains(&(pause.as_millis() as u64)));
        tokio::time::advance(pause).await;
    }
    let (mut mail, peer, policy, scope) = upgraded("flapping").await;
    mail.valid_offer();
    drop(peer);
    assert_eq!(mail.receive().await, Err(Error::Discovery));
    assert!(policy.retry_in(&scope.origin, [1; 32]) <= Duration::from_secs(1));
}
