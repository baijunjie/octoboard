//! One loopback listener per window. Authenticate before opening any peer stream,
//! remove the local credential and pass only a control or terminal upgrade.

use std::{sync::Arc, time::Duration};

use octoboard_direct::{Client, ClientStream, Error, Session};
use subtle::ConstantTimeEq;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite},
    net::{TcpListener, TcpStream},
    sync::{watch, Mutex, Notify, Semaphore},
    time::{timeout, Instant},
};

use super::super::octoboardd::GenerationMismatch;
use super::{Failure, Vault};

const MAX_HANDSHAKES: usize = 32;

#[derive(Debug, PartialEq, Eq)]
pub enum End {
    Failure(Failure),
    Version(GenerationMismatch),
}

struct Slot {
    session: Option<Box<dyn Session>>,
    failures: u8,
    next: Option<Instant>,
    stopped: Option<Failure>,
}

pub struct Link {
    device: [u8; 32],
    client: Arc<dyn Client>,
    vault: Arc<Vault>,
    slot: Mutex<Slot>,
    live: watch::Sender<bool>,
    retry: Notify,
}

impl Link {
    pub(super) fn new(
        client: Arc<dyn Client>,
        vault: Arc<Vault>,
        device: [u8; 32],
        session: Box<dyn Session>,
    ) -> Self {
        Self {
            client,
            device,
            vault,
            slot: Mutex::new(Slot {
                session: Some(session),
                failures: 0,
                next: None,
                stopped: None,
            }),
            live: watch::channel(true).0,
            retry: Notify::new(),
        }
    }
    pub fn live(&self) -> watch::Receiver<bool> {
        self.live.subscribe()
    }
    pub fn stop(&self) {
        self.vault.cancel.cancel();
    }

    pub(super) async fn greeting(
        &self,
        ssh: bool,
    ) -> Result<Option<super::super::octoboardd::GenerationMismatch>, Failure> {
        let slot = self.slot.lock().await;
        let session = slot.session.as_ref().ok_or(Failure::Internal)?;
        let result = super::hello::check(session.as_ref(), ssh).await;
        if !matches!(result, Ok(None)) {
            session.close();
        }
        if matches!(result, Err(Failure::Revoked)) && self.vault.revoke(self.device).is_err() {
            super::log_failure("persist revocation", Failure::Key);
        }
        result
    }

    pub fn retry_now(&self) {
        self.retry.notify_one();
    }

    // Only this window's supervisor dials. Sockets never compete with each other
    // for the core's limited dial slots, even when several windows wake at once.
    async fn open(&self) -> Result<Option<Box<dyn ClientStream>>, Failure> {
        let mut slot = self.slot.lock().await;
        if self.vault.cancel.is_cancelled() {
            return Ok(None);
        }
        if let Some(reason) = slot.stopped {
            return Err(reason);
        }
        let Some(session) = slot.session.as_ref() else {
            return Ok(None);
        };
        match session.open().await {
            Ok(stream) => Ok(Some(stream)),
            Err(Error::Limit) => Ok(None),
            Err(error) => {
                let reason = Failure::from(error);
                if reason.ends_window() {
                    slot.stopped = Some(reason);
                    return Err(reason);
                }
                if error == Error::Cancelled {
                    return Ok(None);
                }
                session.close();
                slot.session = None;
                self.live.send_replace(false);
                self.retry_now();
                Ok(None)
            }
        }
    }

    async fn restore(&self) -> Result<Option<GenerationMismatch>, Failure> {
        let mut slot = self.slot.lock().await;
        if let Some(session) = &slot.session {
            match super::hello::check(session.as_ref(), true).await {
                Ok(version) => return Ok(version),
                Err(e) if e.ends_window() => return Err(e),
                Err(Failure::Limited) => return Err(Failure::Limited),
                Err(_) => session.close(),
            }
            slot.session = None;
            self.live.send_replace(false);
        }
        let grant = self.vault.grant()?;
        let _permit = super::dial_slot().await?;
        let session = self
            .client
            .reconnect(grant, self.vault.cancel.child_token())
            .await?;
        match super::hello::check(session.as_ref(), true).await {
            Ok(None) => {}
            other => {
                session.close();
                return other;
            }
        }
        slot.session = Some(session);
        slot.failures = 0;
        slot.next = None;
        self.live.send_replace(true);
        Ok(None)
    }

    async fn supervise(&self, changed: impl Fn(Option<Failure>)) -> End {
        loop {
            let next = self.slot.lock().await.next;
            tokio::select! {
                _ = self.retry.notified()=>{},
                _ = async { if let Some(at)=next { tokio::time::sleep_until(at).await } else { std::future::pending::<()>().await } }=>{},
            }
            match self.restore().await {
                Ok(None) => changed(None),
                Ok(Some(version)) => return End::Version(version),
                Err(reason) if reason.ends_window() => return End::Failure(reason),
                Err(reason) => {
                    let mut slot = self.slot.lock().await;
                    if slot.session.is_some() {
                        continue;
                    }
                    slot.failures = slot.failures.saturating_add(1);
                    let delay = backoff(slot.failures);
                    slot.next = Some(Instant::now() + delay);
                    drop(slot);
                    super::log_failure("reconnect", reason);
                    changed(Some(reason));
                }
            }
        }
    }

    async fn forward(
        &self,
        socket: TcpStream,
        head: Vec<u8>,
        _held: tokio::sync::OwnedSemaphorePermit,
    ) -> Result<(), Failure> {
        let Some(stream) = self.open().await? else {
            return Ok(());
        };
        if let Err(error) = transfer(socket, stream, &head).await {
            if error.get_ref().and_then(|e| e.downcast_ref::<Error>()) == Some(&Error::Revoked) {
                return Err(Failure::Revoked);
            }
        }
        Ok(())
    }

    pub async fn serve(
        self: Arc<Self>,
        listener: TcpListener,
        key: String,
        mut stopped: watch::Receiver<bool>,
        changed: impl Fn(Option<Failure>),
        failed: impl FnOnce(End),
    ) {
        let mut pending = tokio::task::JoinSet::<Option<(TcpStream, Vec<u8>)>>::new();
        let mut oldest = std::collections::VecDeque::<tokio::task::AbortHandle>::new();
        let streams = Arc::new(Semaphore::new(64));
        let mut tasks = tokio::task::JoinSet::new();
        let failure = {
            let supervisor = self.supervise(changed);
            tokio::pin!(supervisor);
            loop {
                tokio::select! {
                    biased;
                    _ = stopped.changed() => break None,
                    _ = self.vault.cancel.cancelled() => break None,
                    reason = &mut supervisor => break Some(reason),
                    done = tasks.join_next(), if !tasks.is_empty() => {
                        if let Some(Ok(Err(reason))) = done {
                            break Some(End::Failure(reason));
                        }
                    }
                    ready = pending.join_next(), if !pending.is_empty() => {
                        let Some(Ok(Some((socket, head)))) = ready else { continue };
                        let Ok(held) = streams.clone().try_acquire_owned() else { continue };
                        let link = self.clone();
                        tasks.spawn(async move { link.forward(socket, head, held).await });
                    }
                    accepted = listener.accept() => {
                        let Ok((socket, _)) = accepted else {
                            super::log_failure("accept", Failure::Internal);
                            tokio::time::sleep(Duration::from_millis(250)).await;
                            continue;
                        };
                        // A stalled local sender must not exclude newer WebView sockets.
                        // Only unfinished handshakes are eligible for eviction.
                        oldest.retain(|task| !task.is_finished());
                        if oldest.len() >= MAX_HANDSHAKES {
                            oldest.pop_front().expect("full handshake queue").abort();
                        }
                        let key = key.clone();
                        oldest.push_back(pending.spawn(async move {
                            let mut socket = socket;
                            let head = timeout(Duration::from_secs(5), upgrade(&mut socket, &key)).await.ok()??;
                            Some((socket, head))
                        }));
                    }
                }
            }
        };
        if failure == Some(End::Failure(Failure::Revoked))
            && self.vault.revoke(self.device).is_err()
        {
            super::log_failure("persist revocation", Failure::Key);
        }
        self.stop();
        pending.shutdown().await;
        tasks.shutdown().await;
        if let Some(session) = self.slot.lock().await.session.take() {
            session.close();
        }
        if let Some(reason) = failure {
            failed(reason);
        }
    }
}

// Finish the sanitized upgrade before forwarding any application bytes. Only
// stalled writes expire. An idle terminal or a slow but progressing copy may live
// indefinitely, and a FIN in one direction still permits the final reply.
async fn transfer(
    mut socket: impl AsyncRead + AsyncWrite + Unpin,
    mut raw: Box<dyn ClientStream>,
    head: &[u8],
) -> std::io::Result<()> {
    octoboard_direct::write_bounded(&mut *raw, head).await?;
    let mut stream = octoboard_direct::forward(raw);
    if let Err(error) = tokio::io::copy_bidirectional(&mut socket, &mut stream).await {
        stream.reset();
        return Err(error);
    }
    Ok(())
}

fn backoff(failures: u8) -> Duration {
    Duration::from_secs((1u64 << failures.min(5)).min(30))
}

async fn upgrade(socket: &mut TcpStream, key: &str) -> Option<Vec<u8>> {
    let mut buf = [0u8; 16384];
    let mut used = 0;
    loop {
        let read = socket.read(&mut buf[used..]).await.ok()?;
        if read == 0 {
            return None;
        }
        used += read;
        if buf[..used].windows(4).any(|w| w == b"\r\n\r\n") {
            return strip(&buf[..used], key);
        }
    }
}

fn strip(raw: &[u8], key: &str) -> Option<Vec<u8>> {
    let mut headers = [httparse::EMPTY_HEADER; 64];
    let mut req = httparse::Request::new(&mut headers);
    let httparse::Status::Complete(end) = req.parse(raw).ok()? else {
        return None;
    };
    if req.method != Some("GET")
        || req.version != Some(1)
        || end != raw.len()
        || !req.headers.iter().any(|h| {
            h.name.eq_ignore_ascii_case("upgrade") && h.value.eq_ignore_ascii_case(b"websocket")
        })
    {
        return None;
    }
    let (path, query) = req.path?.split_once('?')?;
    let term = path.strip_prefix("/ws/term/").is_some_and(|s| {
        !s.is_empty()
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    });
    if !term && path != "/ws/control" {
        return None;
    }
    let mut credential = None;
    let mut history = None;
    for field in query.split('&') {
        let (name, value) = field.split_once('=')?;
        match name {
            "key" if credential.is_none() => credential = Some(value),
            "history"
                if term
                    && history.is_none()
                    && !value.is_empty()
                    && value.bytes().all(|c| c.is_ascii_digit()) =>
            {
                history = Some(value)
            }
            _ => return None,
        }
    }
    if !bool::from(credential?.as_bytes().ct_eq(key.as_bytes())) {
        return None;
    }
    let query = history.map(|h| format!("?history={h}")).unwrap_or_default();
    let mut out = format!("GET {path}{query} HTTP/1.1\r\n").into_bytes();
    out.extend_from_slice(&raw[raw.iter().position(|b| *b == b'\n')? + 1..]);
    if out.windows(key.len()).any(|w| w == key.as_bytes()) {
        return None;
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use octoboard_direct::{CancellationToken, Grant, Profile, Provisional, SecretLink, Target};
    use std::{
        future::Future,
        pin::Pin,
        sync::atomic::{AtomicUsize, Ordering},
    };
    use tokio::io::AsyncWriteExt;

    #[test]
    fn only_authenticated_daemon_upgrades_cross_the_bridge() {
        let request = |path: &str| {
            format!("GET {path} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\n\r\n")
                .into_bytes()
        };
        for (path, clean) in [
            ("/ws/control?key=secret", "/ws/control"),
            (
                "/ws/term/session-1?key=secret&history=30",
                "/ws/term/session-1?history=30",
            ),
        ] {
            assert_eq!(strip(&request(path), "secret"), Some(request(clean)));
        }
        for path in [
            "/ws/control",
            "/ws/control?key=wrong",
            "/ws/control?key=secret&key=x",
            "/ws/term/a%2Fb?key=secret",
            "/ws/term/?key=secret",
            "/restart?key=secret",
            "/ws/control?key=secret&callback=1",
        ] {
            assert!(strip(&request(path), "secret").is_none());
        }
    }

    type Answer<'a, T> = Pin<Box<dyn Future<Output = Result<T, Error>> + Send + 'a>>;
    struct Fake {
        calls: AtomicUsize,
        generation: u32,
        error: Option<Error>,
    }
    struct Connection(Option<Error>, u32);
    const LOCAL: u32 = crate::remote::octoboardd::LOCAL_GENERATION;
    struct Stream(tokio::io::DuplexStream, Arc<AtomicUsize>);
    impl tokio::io::AsyncRead for Stream {
        fn poll_read(
            mut self: Pin<&mut Self>,
            cx: &mut std::task::Context<'_>,
            buf: &mut tokio::io::ReadBuf<'_>,
        ) -> std::task::Poll<std::io::Result<()>> {
            Pin::new(&mut self.0).poll_read(cx, buf)
        }
    }
    impl tokio::io::AsyncWrite for Stream {
        fn poll_write(
            mut self: Pin<&mut Self>,
            cx: &mut std::task::Context<'_>,
            buf: &[u8],
        ) -> std::task::Poll<std::io::Result<usize>> {
            Pin::new(&mut self.0).poll_write(cx, buf)
        }
        fn poll_shutdown(
            mut self: Pin<&mut Self>,
            cx: &mut std::task::Context<'_>,
        ) -> std::task::Poll<std::io::Result<()>> {
            Pin::new(&mut self.0).poll_shutdown(cx)
        }
        fn poll_flush(
            mut self: Pin<&mut Self>,
            cx: &mut std::task::Context<'_>,
        ) -> std::task::Poll<std::io::Result<()>> {
            Pin::new(&mut self.0).poll_flush(cx)
        }
    }
    impl ClientStream for Stream {
        fn reset(&mut self) {
            self.1.fetch_add(1, Ordering::SeqCst);
        }
    }
    #[tokio::test]
    async fn cancelling_a_partly_written_upgrade_resets_the_stream() {
        use futures_util::FutureExt;

        let reset = Arc::<AtomicUsize>::default();
        let (local, _window) = tokio::io::duplex(1);
        let (raw, mut peer) = tokio::io::duplex(1);
        let stream = Box::new(Stream(raw, reset.clone()));
        // One byte fits. The peer leaves the rest of the upgrade backpressured.
        assert!(transfer(local, stream, b"GET /ws/control HTTP/1.1\r\n\r\n")
            .now_or_never()
            .is_none());
        assert_eq!(peer.read_u8().await.unwrap(), b'G');
        assert_eq!(reset.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn backpressure_preserves_the_upgrade_payload_and_response_after_fin() {
        let head = b"GET /ws/term/session-1 HTTP/1.1\r\nUpgrade: websocket\r\n\r\n";
        let payload: Vec<_> = (0..=255u8).cycle().take(70_000).collect();
        let reset = Arc::<AtomicUsize>::default();
        let (local, mut window) = tokio::io::duplex(1024);
        let (raw, mut peer) = tokio::io::duplex(31);
        let pump = transfer(local, Box::new(Stream(raw, reset.clone())), head);
        let send = async {
            window.write_all(&payload).await.unwrap();
            window.shutdown().await.unwrap();
            let mut reply = Vec::new();
            window.read_to_end(&mut reply).await.unwrap();
            assert_eq!(reply, b"last frame");
        };
        let respond = async {
            let mut request = Vec::new();
            peer.read_to_end(&mut request).await.unwrap();
            assert_eq!(
                request.strip_prefix(head.as_slice()),
                Some(payload.as_slice())
            );
            peer.write_all(b"last frame").await.unwrap();
            peer.shutdown().await.unwrap();
        };
        let (result, (), ()) = timeout(crate::test_support::PATIENCE, async {
            tokio::join!(pump, send, respond)
        })
        .await
        .expect("the bridge must propagate FIN before the peer replies");
        result.unwrap();
        assert_eq!(reset.load(Ordering::SeqCst), 0);
    }

    impl Session for Connection {
        fn close(&self) {}
        fn open(&self) -> Answer<'_, Box<dyn ClientStream>> {
            Box::pin(async move {
                if let Some(error) = self.0 {
                    return Err(error);
                }
                let generation = self.1;
                // Force partial writes in both the greeting and the loopback upgrade.
                let (stream, server) = tokio::io::duplex(31);
                tokio::spawn(async move {
                    use futures_util::SinkExt;
                    let mut ws = tokio_tungstenite::accept_async(server).await.unwrap();
                    let hello = serde_json::json!({"type":"hello","generation":generation,"daemon_version":"1.0.0"});
                    ws.send(tokio_tungstenite::tungstenite::Message::Text(
                        hello.to_string(),
                    ))
                    .await
                    .unwrap();
                });
                Ok(Box::new(Stream(stream, Arc::default())) as Box<dyn ClientStream>)
            })
        }
    }
    impl Client for Fake {
        fn inspect(&self, _: &str) -> Result<Target, Error> {
            unreachable!()
        }
        fn pair(
            &self,
            _: SecretLink,
            _: Profile,
            _: CancellationToken,
        ) -> Answer<'_, Box<dyn Provisional>> {
            unreachable!()
        }
        fn reconnect(&self, _: Grant, _: CancellationToken) -> Answer<'_, Box<dyn Session>> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            Box::pin(async move {
                if let Some(error) = self.error {
                    return Err(error);
                }
                Ok(Box::new(Connection(None, self.generation)) as Box<dyn Session>)
            })
        }
    }

    fn link(error: Option<Error>) -> (Arc<Fake>, Link) {
        link_for_generation(error, LOCAL)
    }

    fn link_for_generation(error: Option<Error>, generation: u32) -> (Arc<Fake>, Link) {
        let (vault, grant) = super::super::store::fixture();
        let fake = Arc::new(Fake {
            generation,
            calls: AtomicUsize::new(0),
            error,
        });
        let live = Box::new(Connection(Some(Error::Closed), LOCAL));
        vault.write(None, &grant, b"keys").unwrap();
        (
            fake.clone(),
            Link::new(fake, Arc::new(vault), grant.device, live),
        )
    }

    #[tokio::test]
    async fn a_changed_generation_survives_the_reconnect_supervisor() {
        let (_, link) = link(None);
        link.slot.lock().await.session = Some(Box::new(Connection(None, LOCAL - 1)));
        link.retry_now();
        let End::Version(mismatch) = link
            .supervise(|_| panic!("expected a version notice"))
            .await
        else {
            panic!("lost the version information");
        };
        assert_eq!(mismatch.remote_version, "1.0.0");
        assert_eq!(mismatch.remote_generation, LOCAL - 1);
        assert!(mismatch.update_offered);
    }

    #[tokio::test]
    async fn a_redial_to_a_newer_generation_reports_versions_without_an_ssh_update() {
        let (client, link) = link_for_generation(None, LOCAL + 1);
        assert!(link.open().await.unwrap().is_none());
        let End::Version(mismatch) = link
            .supervise(|_| panic!("unexpected reconnect state"))
            .await
        else {
            panic!("lost the version information on redial");
        };
        assert_eq!(client.calls.load(Ordering::SeqCst), 1);
        assert_eq!(mismatch.remote_generation, LOCAL + 1);
        assert_eq!(mismatch.local_generation, LOCAL);
        assert_eq!(mismatch.remote_version, "1.0.0");
        assert!(!mismatch.update_offered);
        assert!(!*link.live().borrow());
    }

    #[tokio::test]
    async fn the_latest_socket_can_upgrade_past_stalled_handshakes_and_revocation_is_durable() {
        use futures_util::StreamExt;
        timeout(Duration::from_secs(4), async {
            let (_, link) = link(None);
            let link = Arc::new(link);
            link.slot.lock().await.session = Some(Box::new(Connection(None, LOCAL)));
            let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
            let address = listener.local_addr().unwrap();
            let (_stop, stopped) = watch::channel(false);
            let (failed, reason) = tokio::sync::oneshot::channel();
            let task = tokio::spawn(link.clone().serve(
                listener,
                "sample".into(),
                stopped,
                |_| {},
                move |end| { let _ = failed.send(end); },
            ));
            let mut waiting = Vec::new();
            for _ in 0..32 {
                waiting.push(TcpStream::connect(address).await.unwrap());
            }
            let socket = TcpStream::connect(address).await.unwrap();
            let (mut ws, _) = tokio_tungstenite::client_async(
                "ws://localhost/ws/control?key=sample", socket,
            ).await.unwrap();
            let message = ws.next().await.unwrap().unwrap();
            assert!(message.to_text().unwrap().contains("hello"));
            assert_eq!(waiting[0].read(&mut [0; 1]).await.unwrap(), 0);
            assert_eq!(
                waiting[1].try_read(&mut [0; 1]).unwrap_err().kind(),
                std::io::ErrorKind::WouldBlock,
            );

            link.slot.lock().await.session = Some(Box::new(Connection(Some(Error::Revoked), LOCAL)));
            let mut socket = TcpStream::connect(address).await.unwrap();
            socket.write_all(b"GET /ws/control?key=sample HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\n\r\n").await.unwrap();
            assert_eq!(reason.await.unwrap(), End::Failure(Failure::Revoked));
            task.await.unwrap();
            assert_eq!(link.vault.grant().err().unwrap(), Error::Revoked);
        }).await.expect("the oldest handshake must be evicted before its five-second timeout");
    }

    #[tokio::test]
    async fn resume_checks_the_new_greeting_before_marking_the_window_live() {
        let (fake, link) = link(None);
        assert!(link.open().await.unwrap().is_none());
        assert!(!*link.live().borrow());
        assert_eq!(link.restore().await.unwrap(), None);
        assert!(*link.live().borrow());
        assert_eq!(link.restore().await.unwrap(), None);
        assert_eq!(fake.calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn sockets_after_wake_share_a_supervisor_and_manual_retry_wakes_it() {
        let (fake, link) = link(Some(Error::Discovery));
        let (control, term) = tokio::join!(link.open(), link.open());
        assert!(control.unwrap().is_none() && term.unwrap().is_none());
        assert!(!*link.live().borrow());
        let link = Arc::new(link);
        let (send, mut recv) = tokio::sync::mpsc::unbounded_channel();
        let task = tokio::spawn({
            let link = link.clone();
            async move { link.supervise(|failure| send.send(failure).unwrap()).await }
        });
        for n in 1..=6 {
            assert_eq!(recv.recv().await, Some(Some(Failure::Offline)));
            assert_eq!(fake.calls.load(Ordering::SeqCst), n);
            link.retry_now();
        }
        task.abort();
        link.stop();
        assert!(link.open().await.unwrap().is_none());
    }

    #[test]
    fn retry_delay_is_capped_and_only_terminal_failures_end_the_window() {
        assert_eq!(backoff(1), Duration::from_secs(2));
        assert_eq!(backoff(255), Duration::from_secs(30));
        for error in [
            Error::Discovery,
            Error::Closed,
            Error::Limit,
            Error::TimedOut,
            Error::Unreachable,
        ] {
            assert!(!Failure::from(error).ends_window());
        }
        for error in [
            Error::Revoked,
            Error::PinMismatch,
            Error::Incompatible,
            Error::Disabled,
        ] {
            assert!(Failure::from(error).ends_window());
        }
        assert_eq!(Failure::from(Error::Cancelled), Failure::Cancelled);
    }
}
