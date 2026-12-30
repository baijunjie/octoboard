use futures_util::{poll, SinkExt, StreamExt};
use serde_json::{json, Value};
use tempfile::TempDir;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::{
    protocol::{frame::coding::CloseCode, CloseFrame},
    Message,
};

use super::*;
use crate::{
    relay::test_support::{within, RelayPeer, Socket},
    Nonce, Proof,
};

const LABEL: &str = "11111111111111111111111111111111";

struct Computer {
    _directory: TempDir,
    route: Binding,
    streams: mpsc::Receiver<Stream>,
    status: watch::Receiver<Status>,
    wake: watch::Sender<()>,
    stop: CancellationToken,
    task: JoinHandle<()>,
}

impl Computer {
    fn connect(relay: Relay) -> Self {
        let directory = tempfile::tempdir().unwrap();
        let key = Arc::new(DeviceKey::create(&directory.path().join("device.key")).unwrap());
        let route = Binding {
            device_id: [5; 16],
            public_key: key.public_key(),
            hostname: format!("{LABEL}.secure.mcp.example.test"),
            generation: 1,
        };
        let tunnel = Tunnel::new(relay, route.clone(), key).unwrap();
        let (incoming, streams) = mpsc::channel(MAX_STREAMS);
        let (updates, status) = watch::channel(Status::Connecting);
        let (wake, woken) = watch::channel(());
        let stop = CancellationToken::new();
        let running = stop.clone();
        let task = tokio::spawn(async move { tunnel.run(incoming, updates, woken, running).await });
        Self {
            _directory: directory,
            route,
            streams,
            status,
            wake,
            stop,
            task,
        }
    }

    async fn state(&mut self, expected: Status) {
        within(self.status.wait_for(|status| *status == expected))
            .await
            .unwrap();
    }

    async fn open(&mut self, socket: &mut Socket, id: Id) -> Stream {
        send(socket, OPEN, id, &[]).await;
        receives(socket, OPEN, id, &[]).await;
        within(self.streams.recv()).await.unwrap()
    }

    async fn stop(&mut self) {
        self.stop.cancel();
        within(&mut self.task).await.unwrap();
        self.state(Status::Stopped).await;
    }
}

impl Drop for Computer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn message(socket: &mut Socket) -> Message {
    within(socket.next())
        .await
        .expect("WebSocket ended")
        .unwrap()
}

async fn register(peer: &RelayPeer, computer: &mut Computer, connection: Nonce) -> Socket {
    let (mut socket, request) = within(peer.accept()).await;
    assert_eq!(request.uri().path(), format!("/v1/device/{LABEL}"));
    assert!(request.headers().get("authorization").is_none());
    let Message::Text(binding) = message(&mut socket).await else {
        panic!("missing device binding")
    };
    assert_eq!(
        serde_json::from_str::<Value>(&binding).unwrap(),
        json!(computer.route)
    );
    let nonce = [3_u8; 32];
    within(socket.send(Message::Text(
        json!({"nonce":nonce, "connection":connection}).to_string(),
    )))
    .await
    .unwrap();
    let Message::Text(response) = message(&mut socket).await else {
        panic!("missing device proof")
    };
    let proof_value: Value = serde_json::from_str(&response).unwrap();
    let proof: Proof = serde_json::from_value::<Vec<u8>>(proof_value["proof"].clone())
        .unwrap()
        .try_into()
        .unwrap();
    assert_eq!(proof_value, json!({"proof":proof.as_slice()}));
    assert!(Purpose::Tunnel {
        route: &computer.route,
        connection
    }
    .verifies(computer.route.public_key, nonce, &proof));
    within(socket.send(Message::Text(r#"{"ready":true}"#.to_owned())))
        .await
        .unwrap();
    computer.state(Status::Online).await;
    socket
}

#[tokio::test]
async fn the_tls_tunnel_requires_a_connection_bound_challenge() {
    let peer = RelayPeer::at("localhost").await;
    let mut computer = Computer::connect(peer.relay());
    let (mut socket, request) = within(peer.accept()).await;
    assert_eq!(request.uri().path(), format!("/v1/device/{LABEL}"));
    let Message::Text(binding) = message(&mut socket).await else {
        panic!("expected the device binding");
    };
    assert_eq!(
        serde_json::from_str::<Value>(&binding).unwrap(),
        json!(computer.route)
    );

    let nonce = [7u8; 32];
    within(socket.send(Message::Text(json!({"nonce":nonce}).to_string())))
        .await
        .unwrap();
    match within(socket.next()).await {
        None | Some(Ok(Message::Close(_))) | Some(Err(_)) => {}
        Some(Ok(other)) => panic!("unexpected registration response: {other:?}"),
    }
    assert!(computer.streams.try_recv().is_err());
    computer.stop().await;
}

fn id(number: u8) -> Id {
    format!("{number:032x}").into_bytes().try_into().unwrap()
}

fn frame(kind: u8, stream: Id, bytes: &[u8]) -> Vec<u8> {
    [&[kind], stream.as_slice(), bytes].concat()
}

async fn send(socket: &mut Socket, kind: u8, stream: Id, bytes: &[u8]) {
    within(socket.send(Message::Binary(frame(kind, stream, bytes))))
        .await
        .unwrap();
}

async fn receives(socket: &mut Socket, kind: u8, stream: Id, bytes: &[u8]) {
    assert_eq!(
        message(socket).await,
        Message::Binary(frame(kind, stream, bytes))
    );
}

async fn read_some(stream: &mut Stream, expected: &[u8]) {
    let mut actual = vec![0; expected.len()];
    within(stream.read_exact(&mut actual)).await.unwrap();
    assert_eq!(actual, expected);
}

#[tokio::test]
async fn a_stream_without_credit_does_not_block_other_streams_or_consume_an_extra_slot() {
    let peer = RelayPeer::at("localhost").await;
    let mut computer = Computer::connect(peer.relay());
    let mut socket = register(&peer, &mut computer, [4; 32]).await;
    let mut a = computer.open(&mut socket, id(1)).await;
    let mut b = computer.open(&mut socket, id(2)).await;

    let chunk = vec![b'A'; 16 * 1024];
    for _ in 0..4 {
        within(a.write_all(&chunk)).await.unwrap();
        receives(&mut socket, DATA, id(1), &chunk).await;
    }
    within(a.write_all(&chunk)).await.unwrap();
    assert!(poll!(Box::pin(a.write_all(b"over capacity"))).is_pending());

    within(b.write_all(b"from second stream")).await.unwrap();
    receives(&mut socket, DATA, id(2), b"from second stream").await;
    send(&mut socket, DATA, id(2), b"to second stream").await;
    read_some(&mut b, b"to second stream").await;
    receives(&mut socket, CREDIT, id(2), &[]).await;
    send(&mut socket, CREDIT, id(1), &[]).await;
    receives(&mut socket, DATA, id(1), &chunk).await;

    let mut others = Vec::new();
    for number in 3..=8 {
        others.push(computer.open(&mut socket, id(number)).await);
    }
    send(&mut socket, OPEN, id(9), &[]).await;
    receives(&mut socket, CLOSE, id(9), &[]).await;

    send(&mut socket, CLOSE, id(1), &[]).await;
    within(a.closed().cancelled()).await;
    let mut next = computer.open(&mut socket, id(10)).await;
    send(&mut socket, DATA, id(10), b"new stream after closure").await;
    read_some(&mut next, b"new stream after closure").await;
    computer.stop().await;
}

#[tokio::test]
async fn dropping_a_local_stream_closes_it_even_when_its_upload_window_is_full() {
    let peer = RelayPeer::at("localhost").await;
    let mut computer = Computer::connect(peer.relay());
    let mut socket = register(&peer, &mut computer, [4; 32]).await;
    let mut stream = computer.open(&mut socket, id(1)).await;

    for _ in 0..4 {
        within(stream.write_all(b"unacknowledged")).await.unwrap();
        receives(&mut socket, DATA, id(1), b"unacknowledged").await;
    }
    drop(stream);
    receives(&mut socket, CLOSE, id(1), &[]).await;
    computer.stop().await;
}

#[tokio::test]
async fn orderly_shutdown_waits_until_outstanding_data_has_reached_the_peer() {
    let peer = RelayPeer::at("localhost").await;
    let mut computer = Computer::connect(peer.relay());
    let mut socket = register(&peer, &mut computer, [4; 32]).await;
    let mut stream = computer.open(&mut socket, id(1)).await;
    let mut other = computer.open(&mut socket, id(2)).await;

    within(stream.write_all(b"final bytes")).await.unwrap();
    receives(&mut socket, DATA, id(1), b"final bytes").await;
    let mut shutdown = Box::pin(stream.shutdown());
    assert!(poll!(&mut shutdown).is_pending());
    within(other.write_all(b"other stream is independent"))
        .await
        .unwrap();
    receives(&mut socket, DATA, id(2), b"other stream is independent").await;

    send(&mut socket, CREDIT, id(1), &[]).await;
    receives(&mut socket, CLOSE, id(1), &[]).await;
    within(shutdown).await.unwrap();
    computer.stop().await;
}

#[tokio::test]
async fn waking_starts_an_empty_exchange_and_local_streams_abort() {
    let peer = RelayPeer::at("localhost").await;
    let mut computer = Computer::connect(peer.relay());
    let mut old = register(&peer, &mut computer, [4; 32]).await;
    let mut stale = computer.open(&mut old, id(1)).await;
    send(&mut old, DATA, id(1), b"unread old payload").await;
    receives(&mut old, CREDIT, id(1), &[]).await;

    computer.wake.send_replace(());
    let mut next = register(&peer, &mut computer, [6; 32]).await;
    within(stale.closed().cancelled()).await;
    let mut bytes = [0; 32];
    assert_eq!(
        stale.read(&mut bytes).await.unwrap_err().kind(),
        io::ErrorKind::ConnectionAborted
    );
    assert_eq!(
        stale.write(b"after wake").await.unwrap_err().kind(),
        io::ErrorKind::ConnectionAborted
    );

    let mut stream = computer.open(&mut next, id(1)).await;
    send(&mut next, DATA, id(1), b"first new payload").await;
    read_some(&mut stream, b"first new payload").await;
    receives(&mut next, CREDIT, id(1), &[]).await;
    computer.stop().await;
    within(stream.closed().cancelled()).await;
}

#[tokio::test]
async fn refusal_and_replacement_cancel_streams_and_explicit_wake_can_retry() {
    let peer = RelayPeer::at("localhost").await;
    let mut computer = Computer::connect(peer.relay());
    let mut socket = register(&peer, &mut computer, [4; 32]).await;
    for (code, status) in [(4001, Status::Replaced), (4003, Status::Refused)] {
        let stream = computer.open(&mut socket, id(1)).await;
        within(socket.send(Message::Close(Some(CloseFrame {
            code: CloseCode::Library(code),
            reason: "".into(),
        }))))
        .await
        .unwrap();
        computer.state(status).await;
        within(stream.closed().cancelled()).await;

        computer.wake.send_replace(());
        socket = register(&peer, &mut computer, [8; 32]).await;
    }
    computer.stop().await;
}

#[test]
fn frame_encoding_and_limits_match_the_shared_contract() {
    let cases = crate::relay::test_support::relay_cases();
    assert_eq!(
        cases["limits"],
        json!({"chunk":CHUNK,"header":HEADER,"maxControl":crate::relay::MAX_CONTROL,"maxStreams":MAX_STREAMS,"window":WINDOW})
    );
    for case in cases["frames"].as_array().unwrap() {
        let kind = match case["type"].as_str().unwrap() {
            "OPEN" => OPEN,
            "DATA" => DATA,
            "CREDIT" => CREDIT,
            "CLOSE" => CLOSE,
            unknown => panic!("unknown frame type {unknown}"),
        };
        let id = case["id"].as_str().unwrap().as_bytes().try_into().unwrap();
        let data = serde_json::from_value(case["payload"].clone()).unwrap();
        let Packet::Binary(bytes) = (Event { kind, id, data }).packet() else {
            panic!("stream frames are binary");
        };
        assert_eq!(json!(bytes), case["wire"]);
    }
}

#[tokio::test]
async fn dropped_socket_reconnects_after_backoff_without_reusing_a_stream() {
    let peer = RelayPeer::at("localhost").await;
    let mut computer = Computer::connect(peer.relay());
    let mut socket = register(&peer, &mut computer, [4; 32]).await;
    let mut stale = computer.open(&mut socket, id(1)).await;
    drop(socket);
    computer.state(Status::Backoff).await;
    within(stale.closed().cancelled()).await;
    assert_eq!(
        stale.write(b"aborted").await.unwrap_err().kind(),
        io::ErrorKind::ConnectionAborted
    );

    // Backoff has armed its timer. Advance past the first delay before
    // resuming the real clock for the next socket handshake.
    tokio::time::pause();
    tokio::time::advance(SETUP).await;
    tokio::time::resume();
    let mut socket = register(&peer, &mut computer, [6; 32]).await;
    let mut stream = computer.open(&mut socket, id(1)).await;
    within(stream.write_all(b"after reconnect")).await.unwrap();
    receives(&mut socket, DATA, id(1), b"after reconnect").await;
    computer.stop().await;
}

#[tokio::test]
async fn queued_frames_from_a_retired_stream_cannot_reach_its_replacement() {
    let (events, mut output) = mpsc::channel(4);
    let id = id(1);
    let (previous, mut old_stream) = start(id, events.clone());

    within(old_stream.write_all(b"old queued data"))
        .await
        .unwrap();
    let data = within(output.recv()).await.unwrap();
    previous
        .incoming
        .send(b"read by the old stream".to_vec())
        .await
        .unwrap();
    read_some(&mut old_stream, b"read by the old stream").await;
    let credit = within(output.recv()).await.unwrap();
    drop(old_stream);
    let close = within(output.recv()).await.unwrap();

    // Let the old peer produce all three events, then remove it before
    // the tunnel can dispatch them. The next peer has the same wire ID.
    drop(previous);
    let (replacement, mut new_stream) = start(id, events);
    let mut peers = HashMap::from([(id, replacement)]);
    for queued in [data, credit, close] {
        assert!(dispatch(&mut peers, queued).is_none());
    }

    // The observer returned to a stream reader cannot cancel its parent.
    new_stream.closed().cancel();
    within(new_stream.write_all(b"new data")).await.unwrap();
    let current = within(output.recv()).await.unwrap();
    let Some(Packet::Binary(bytes)) = dispatch(&mut peers, current) else {
        panic!("the replacement stream must remain live");
    };
    assert_eq!(bytes, frame(DATA, id, b"new data"));
    drop(peers);
    within(new_stream.closed().cancelled()).await;
}
