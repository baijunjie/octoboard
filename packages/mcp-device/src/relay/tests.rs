use futures_util::poll;
use tokio::time;

use super::{
    test_support::{relay_cases, within, RelayPeer},
    *,
};

const DEVICE: &str = "11111111111111111111111111111111";
const TEST_SECRET: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

fn invalid(result: io::Result<impl Sized>) {
    assert!(matches!(result, Err(error) if error.kind() == io::ErrorKind::InvalidInput));
}

#[tokio::test]
async fn wss_origin_and_credentials_are_fixed_per_role() {
    let peer = RelayPeer::at("localhost").await;
    for case in relay_cases()["origins"].as_array().unwrap() {
        let origin = case["value"].as_str().unwrap();
        let result = Relay::new(origin, peer.roots.clone());
        if case["valid"].as_bool().unwrap() {
            assert!(result.is_ok(), "expected to accept {origin}");
        } else {
            assert!(
                matches!(result, Err(error) if error.kind() == io::ErrorKind::InvalidInput),
                "expected to refuse {origin}",
            );
        }
    }
    invalid(Relay::new(&peer.origin, RootCertStore::empty()));
    let relay = peer.relay();
    invalid(relay.authority("some-token").await);
    invalid(relay.device("../authority").await);

    within(peer.send_port_probe()).await;
    let (authority, (_, control)) =
        within(async { tokio::join!(relay.authority(TEST_SECRET), peer.accept()) }).await;
    assert!(authority.is_ok());
    assert_eq!(
        control.uri().path_and_query().unwrap().as_str(),
        "/v1/authority"
    );
    assert_eq!(
        control.headers()["authorization"].to_str().unwrap(),
        format!("Bearer {TEST_SECRET}")
    );

    let (device, (_, registration)) =
        within(async { tokio::join!(relay.device(DEVICE), peer.accept()) }).await;
    assert!(device.is_ok());
    assert_eq!(
        registration.uri().path_and_query().unwrap().as_str(),
        format!("/v1/device/{DEVICE}")
    );
    assert!(registration.headers().get("authorization").is_none());
}

#[tokio::test]
async fn wss_requires_the_configured_server_name_and_trust_anchor() {
    let trusted_peer = RelayPeer::at("localhost").await;
    let wrong_peer = RelayPeer::at("relay.example.test").await;
    for (peer, roots) in [
        (&trusted_peer, wrong_peer.roots.clone()),
        (&wrong_peer, wrong_peer.roots.clone()),
    ] {
        let relay = Relay::new(&peer.origin, roots).unwrap();
        let (client, server) =
            within(async { tokio::join!(relay.authority(TEST_SECRET), peer.tls()) }).await;
        assert!(matches!(client, Err(error) if error.kind() == io::ErrorKind::InvalidData));
        assert!(
            server.is_err(),
            "the WebSocket upgrade must never receive the control credential"
        );
    }
}

#[tokio::test]
async fn missing_pong_fails_the_idle_link() {
    let peer = RelayPeer::at("localhost").await;
    let relay = peer.relay();
    let (link, (mut socket, _)) =
        within(async { tokio::join!(relay.authority(TEST_SECRET), peer.accept()) }).await;
    let mut link = link.unwrap();
    let mut receive = Box::pin(link.receive());

    // Advance the timer with no socket I/O in progress. Drive the handshake
    // and each expected message with the real clock.
    time::pause();
    assert!(poll!(&mut receive).is_pending());
    time::advance(KEEP_ALIVE).await;
    time::resume();
    let ping = within(async {
        tokio::select! {
            packet = &mut receive => panic!("idle link closed before sending its ping: {}", packet.err().unwrap()),
            message = socket.next() => message.unwrap().unwrap(),
        }
    }).await;
    assert!(matches!(ping, Message::Ping(token) if !token.is_empty()));

    // Do not flush the server's automatic Pong. Lose the idle link after
    // one complete interval even though the TCP socket is still open.
    time::pause();
    time::advance(KEEP_ALIVE).await;
    // Delay the assertion on the fake clock to ensure it does not depend
    // on polling the receive future as soon as the timer fires.
    time::advance(SETUP).await;
    time::resume();
    assert!(matches!(within(receive).await, Err(error) if error.kind() == io::ErrorKind::TimedOut));
}

#[test]
fn retry_delay_grows_and_stays_capped() {
    let mut backoff = Backoff::default();
    let mut previous = Duration::ZERO;
    for attempt in 0..20 {
        let delay = backoff.delay();
        if attempt < 6 {
            assert!(delay >= previous);
        }
        assert!((Duration::from_millis(500)..=Duration::from_secs(60)).contains(&delay));
        previous = delay;
    }
}
