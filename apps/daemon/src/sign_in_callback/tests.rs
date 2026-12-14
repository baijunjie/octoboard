use super::*;
use crate::protocol::Code;
use crate::test_support::{code_of, is_port_probe, probe_port, ClosedPort, PATIENCE};
use tokio::net::TcpListener;

/// A listener standing in for the one a sign-in waits on: hands each request line it is sent to
/// the test, answering every request with `200` (or, with `answers` false, closing it unanswered).
/// A running daemon's port probe is answered with `404` and left out of what it hands on.
struct Listener {
    callback: LoopbackCallback,
    requests: tokio::sync::mpsc::UnboundedReceiver<String>,
}

async fn listener(path: &str, answers: bool) -> Listener {
    let socket = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let callback = LoopbackCallback::http("127.0.0.1", socket.local_addr().unwrap().port(), path);
    let (sender, requests) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = socket.accept().await {
            let mut head = Vec::new();
            let mut buffer = [0u8; 256];
            while !head.windows(4).any(|end| end == b"\r\n\r\n") {
                match stream.read(&mut buffer).await {
                    Ok(0) | Err(_) => break,
                    Ok(read) => head.extend_from_slice(&buffer[..read]),
                }
            }
            let head = String::from_utf8_lossy(&head).into_owned();
            let line = head.lines().next().unwrap_or_default().to_string();
            if is_port_probe(&line) {
                let _ = stream
                    .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n")
                    .await;
                continue;
            }
            let _ = sender.send(line);
            if answers {
                let _ = stream
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
                    .await;
            }
        }
    });
    Listener { callback, requests }
}

impl Listener {
    /// The next request line the listener was sent.
    async fn next_request(&mut self) -> String {
        tokio::time::timeout(PATIENCE, self.requests.recv())
            .await
            .expect("the listener was sent nothing")
            .expect("the listener stopped")
    }

    /// Whether the listener has been sent nothing so far.
    fn sent_nothing(&mut self) -> bool {
        self.requests.try_recv().is_err()
    }
}

/// The address pasted for `callback`, as a browser's address bar holds it, at `host`.
fn pasted(callback: &LoopbackCallback, host: &str, rest: &str) -> String {
    format!("http://{host}:{}{rest}", callback.port)
}

/// An address of the callback, on any loopback host, is requested once at the callback with its
/// query as written, without the fragment a browser never sends.
#[tokio::test]
async fn an_address_of_the_callback_is_requested_there_with_its_query_unchanged() {
    let mut listener = listener("/auth/callback", true).await;
    let callback = listener.callback.clone();
    for host in ["127.0.0.1", "localhost", "LOCALHOST"] {
        let address = pasted(
            &callback,
            host,
            "/auth/callback?code=a%2Fb+c&state=s%3D&scope=x y#top",
        );
        // A space is not in an address the daemon accepts at all; the rest is kept as written.
        let address = address.replace("x y", "x");
        submit(&callback, &format!("  {address}\n")).await.unwrap();
        assert_eq!(
            listener.next_request().await,
            "GET /auth/callback?code=a%2Fb+c&state=s%3D&scope=x HTTP/1.1"
        );
    }
    submit(&callback, &pasted(&callback, "127.0.0.1", "/auth/callback"))
        .await
        .unwrap();
    assert_eq!(listener.next_request().await, "GET /auth/callback HTTP/1.1");
    submit(
        &callback,
        &pasted(&callback, "127.0.0.1", "/auth/callback?name=\u{e9}"),
    )
    .await
    .unwrap();
    assert_eq!(
        listener.next_request().await,
        "GET /auth/callback?name=%C3%A9 HTTP/1.1",
        "a byte a request line cannot hold is percent-encoded"
    );
    assert!(listener.sent_nothing());
}

/// Every refusal comes before any request: the listener is sent nothing for an address that is
/// not on a loopback host or not of the callback.
#[tokio::test]
async fn an_address_that_is_not_of_the_callback_is_refused_without_a_request() {
    let mut listener = listener("/callback", true).await;
    let callback = listener.callback.clone();
    let port = callback.port;
    let other_port = if port == u16::MAX { port - 1 } else { port + 1 };
    let refusals: Vec<(String, Code)> = vec![
        (
            format!("http://example.com:{port}/callback?code=c"),
            error_code::SIGN_IN_CALLBACK_NOT_LOOPBACK,
        ),
        (
            format!("http://127.0.0.2:{port}/callback?code=c"),
            error_code::SIGN_IN_CALLBACK_NOT_LOOPBACK,
        ),
        (
            format!("https://127.0.0.1:{port}/callback?code=c"),
            error_code::SIGN_IN_CALLBACK_NOT_LOOPBACK,
        ),
        (
            format!("http://user@127.0.0.1:{port}/callback?code=c"),
            error_code::SIGN_IN_CALLBACK_NOT_LOOPBACK,
        ),
        (
            format!("http://127.0.0.1:{port}/callback?code=c\r\nX: y"),
            error_code::SIGN_IN_CALLBACK_NOT_LOOPBACK,
        ),
        (
            "code=c&state=s".to_string(),
            error_code::SIGN_IN_CALLBACK_NOT_LOOPBACK,
        ),
        (String::new(), error_code::SIGN_IN_CALLBACK_NOT_LOOPBACK),
        (
            format!("http://127.0.0.1:{other_port}/callback?code=c"),
            error_code::SIGN_IN_CALLBACK_MISMATCH,
        ),
        (
            format!("http://127.0.0.1:{port}/callback/more?code=c"),
            error_code::SIGN_IN_CALLBACK_MISMATCH,
        ),
        (
            format!("http://127.0.0.1:{port}/?code=c"),
            error_code::SIGN_IN_CALLBACK_MISMATCH,
        ),
        (
            "http://127.0.0.1/callback?code=c".to_string(),
            error_code::SIGN_IN_CALLBACK_MISMATCH,
        ),
    ];
    for (address, code) in refusals {
        let refused = submit(&callback, &address).await.unwrap_err();
        assert_eq!(code_of(&refused), code, "{address:?}");
    }
    assert_eq!(
        code_of(&no_callback()),
        error_code::SIGN_IN_CALLBACK_MISMATCH
    );
    // A daemon's port probe is answered and not taken for a request.
    let port_of_listener = callback.port;
    let probed = tokio::task::spawn_blocking(move || probe_port(port_of_listener))
        .await
        .unwrap();
    assert_eq!(probed, "HTTP/1.1 404 Not Found");
    // Nothing reached the listener: the request after the refusals is the first it is sent.
    submit(
        &callback,
        &pasted(&callback, "localhost", "/callback?code=c"),
    )
    .await
    .unwrap();
    assert_eq!(
        listener.next_request().await,
        "GET /callback?code=c HTTP/1.1"
    );
    assert!(listener.sent_nothing());
}

/// A mismatch names the callback the address should have been of.
#[tokio::test]
async fn a_mismatch_names_the_sign_ins_callback() {
    let callback = LoopbackCallback::http("localhost", 1455, "/auth/callback");
    let refused = submit(&callback, "http://localhost:1455/other?code=c")
        .await
        .unwrap_err();
    let coded = refused.downcast_ref::<CodedError>().unwrap();
    assert_eq!(coded.code, error_code::SIGN_IN_CALLBACK_MISMATCH);
    assert_eq!(
        crate::test_support::param_of(&refused, "callback"),
        "http://localhost:1455/auth/callback"
    );
}

/// With nothing listening at the callback, or a listener that closes without answering, the
/// address was not delivered.
#[tokio::test]
async fn a_callback_nothing_answers_is_not_delivered() {
    let closed = ClosedPort::new();
    let nobody = LoopbackCallback::http("127.0.0.1", closed.port(), "/callback");
    let refused = submit(&nobody, &pasted(&nobody, "127.0.0.1", "/callback?code=c"))
        .await
        .unwrap_err();
    assert_eq!(code_of(&refused), error_code::SIGN_IN_CALLBACK_NOT_ANSWERED);
    assert_eq!(
        crate::test_support::param_of(&refused, "callback"),
        nobody.redirect_uri()
    );

    let mut silent = listener("/callback", false).await;
    let callback = silent.callback.clone();
    let refused = submit(
        &callback,
        &pasted(&callback, "127.0.0.1", "/callback?code=c"),
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&refused), error_code::SIGN_IN_CALLBACK_NOT_ANSWERED);
    assert_eq!(silent.next_request().await, "GET /callback?code=c HTTP/1.1");
}

/// A listener that answers every request with `reply` as it is written, then closes.
async fn replying(reply: &'static str) -> LoopbackCallback {
    let socket = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let callback = LoopbackCallback::http("127.0.0.1", socket.local_addr().unwrap().port(), "/cb");
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = socket.accept().await {
            let mut head = Vec::new();
            let mut buffer = [0u8; 256];
            while !head.windows(4).any(|end| end == b"\r\n\r\n") {
                match stream.read(&mut buffer).await {
                    Ok(0) | Err(_) => break,
                    Ok(read) => head.extend_from_slice(&buffer[..read]),
                }
            }
            let _ = stream.write_all(reply.as_bytes()).await;
        }
    });
    callback
}

/// Delivered means the listener answered, whatever status it answered with: a listener that
/// refuses the callback's `state` still has the sign-in's outcome to report on its own.
#[tokio::test]
async fn any_http_status_from_the_listener_counts_as_delivered() {
    for reply in [
        "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n",
        "HTTP/1.1 302 Found\r\nLocation: /done\r\nContent-Length: 0\r\n\r\n",
        "HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n",
        "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\n\r\n",
    ] {
        let callback = replying(reply).await;
        submit(&callback, &pasted(&callback, "127.0.0.1", "/cb?code=c"))
            .await
            .unwrap_or_else(|err| panic!("{reply:?}: {err}"));
    }
}

/// Something on the port that does not speak HTTP is not the sign-in's listener.
#[tokio::test]
async fn an_answer_that_is_not_http_is_not_delivered() {
    let callback = replying("not http at all\r\n\r\n").await;
    let refused = submit(&callback, &pasted(&callback, "127.0.0.1", "/cb?code=c"))
        .await
        .unwrap_err();
    assert_eq!(code_of(&refused), error_code::SIGN_IN_CALLBACK_NOT_ANSWERED);
}

/// The callback is read from the named parameter, decoded, and only where it is a loopback
/// address.
#[test]
fn a_pages_loopback_callback_is_read_from_the_named_parameter() {
    let page = "https://auth.example/authorize?client_id=x&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&state=s#top";
    assert_eq!(
        loopback_callback_in(page, "redirect_uri"),
        Some(LoopbackCallback::http("127.0.0.1", 1455, "/auth/callback"))
    );
    assert_eq!(loopback_callback_in(page, "callback_url"), None);
    assert_eq!(
        loopback_callback_in(
            "https://openrouter.ai/auth?callback_url=http%3A%2F%2F127.0.0.1%3A49818%2Foauth%2Fcallback&code_challenge=c",
            "callback_url"
        ),
        Some(LoopbackCallback::http("127.0.0.1", 49818, "/oauth/callback"))
    );
    for not_one in [
        "https://auth.example/authorize",
        "https://auth.example/authorize?redirect_uri=",
        "https://auth.example/authorize?redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback",
        "https://auth.example/authorize?redirect_uri=http%3A%2F%2Fevil.example%3A80%2Fcb",
        "https://auth.example/authorize?redirect_uri=%ZZ",
        "https://auth.example/authorize#redirect_uri=http%3A%2F%2Flocalhost%3A80%2Fcb",
        "https://auth.example/authorize?other_redirect_uri=http%3A%2F%2Flocalhost%3A80%2Fcb",
    ] {
        assert_eq!(loopback_callback_in(not_one, "redirect_uri"), None, "{not_one}");
    }
}
