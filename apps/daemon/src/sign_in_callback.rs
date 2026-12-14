//! The loopback callbacks of sign-ins: reading the one an authorization page names
//! ([`loopback_callback_in`]), and completing a sign-in whose browser runs on another computer
//! ([`submit`]): the address that browser was sent back to, pasted by the user, is requested once
//! on the daemon's own loopback, at the callback the sign-in waits on, as a browser on the daemon's
//! host would have.
//!
//! Shared by every sign-in that waits on a loopback callback (an account's login, whose agent CLI
//! listens there, and a connector's OAuth sign-in, where the daemon does), and so never told which
//! one it serves. The pasted address only supplies the query: the request always goes to the
//! sign-in's own callback (its host, port and path), so it cannot be turned into a request to
//! anything else. Whether the callback signs in (its `state`, the code exchange) is for the
//! listener to decide, and the sign-in reports that as it always does.

use std::time::Duration;

use anyhow::Result;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::protocol::{error_code, CodedError, LoopbackCallback};

/// How long the listener has to take the connection and to answer the request. Long enough for a
/// listener that exchanges the code for a token before it answers.
const ANSWER_WITHIN: Duration = Duration::from_secs(30);

/// The most of the answer read: its status line is all that tells it was answered.
const ANSWER_READ_LIMIT: usize = 1024;

/// Requests `pasted` once at `callback`, once it is found to be an address of that callback;
/// `Ok` once the listener has answered, whatever it answered.
pub(crate) async fn submit(callback: &LoopbackCallback, pasted: &str) -> Result<()> {
    let target = request_target(callback, pasted)?;
    deliver(callback, &target).await
}

/// Refuses a sign-in that has no callback to submit to, as an address that cannot match it.
pub(crate) fn no_callback() -> anyhow::Error {
    CodedError::raised(
        error_code::SIGN_IN_CALLBACK_MISMATCH,
        "the sign-in does not wait on a loopback callback",
        &[],
    )
}

/// The request target `pasted` is requested at: `callback`'s path with the pasted query as it is
/// written, only the bytes a request line cannot hold percent-encoded. Refused unless `pasted` is
/// an `http` address on a loopback host whose port and path are `callback`'s.
fn request_target(callback: &LoopbackCallback, pasted: &str) -> Result<String> {
    let pasted = pasted.trim();
    let Some(given) = LoopbackCallback::from_redirect_uri(pasted) else {
        return Err(CodedError::raised(
            error_code::SIGN_IN_CALLBACK_NOT_LOOPBACK,
            "the pasted address is not an http address on a loopback host",
            &[],
        ));
    };
    if given.port != callback.port || given.path != callback.path {
        let expected = callback.redirect_uri();
        return Err(CodedError::raised(
            error_code::SIGN_IN_CALLBACK_MISMATCH,
            format!(
                "the pasted address `{}` is not one of the sign-in's callback `{expected}`",
                given.redirect_uri()
            ),
            &[("callback", &expected)],
        ));
    }
    let without_fragment = pasted.split('#').next().unwrap_or_default();
    let mut target = callback.path.clone();
    if let Some((_, query)) = without_fragment.split_once('?') {
        target.push('?');
        target.push_str(&crate::text::percent_encode_unprintable(query));
    }
    Ok(target)
}

/// Requests `target` with a `GET` at `callback`'s host and port, and waits for the status line of
/// the answer.
async fn deliver(callback: &LoopbackCallback, target: &str) -> Result<()> {
    let not_answered = |why: &str| {
        let expected = callback.redirect_uri();
        CodedError::raised(
            error_code::SIGN_IN_CALLBACK_NOT_ANSWERED,
            format!("nothing answered the sign-in's callback `{expected}`: {why}"),
            &[("callback", &expected)],
        )
    };
    let exchange = async {
        let mut stream = connect(callback).await?;
        let request = format!(
            "GET {target} HTTP/1.1\r\nHost: {}:{}\r\nConnection: close\r\n\r\n",
            callback.host, callback.port
        );
        stream.write_all(request.as_bytes()).await?;
        let mut answer = Vec::new();
        let mut buffer = [0u8; 256];
        while !answer.contains(&b'\n') && answer.len() < ANSWER_READ_LIMIT {
            let read = stream.read(&mut buffer).await?;
            if read == 0 {
                break;
            }
            answer.extend_from_slice(&buffer[..read]);
        }
        std::io::Result::Ok(answer)
    };
    let answer = match tokio::time::timeout(ANSWER_WITHIN, exchange).await {
        Err(_) => return Err(not_answered("no answer in time")),
        Ok(Err(err)) => return Err(not_answered(&err.to_string())),
        Ok(Ok(answer)) => answer,
    };
    if answer.starts_with(b"HTTP/") {
        Ok(())
    } else {
        Err(not_answered("the answer was not HTTP"))
    }
}

/// A connection to `callback`'s port on its loopback host, never through a resolver: `localhost`
/// is tried at `127.0.0.1`, then at `::1`.
async fn connect(callback: &LoopbackCallback) -> std::io::Result<TcpStream> {
    let addresses: &[&str] = match callback.host.as_str() {
        "[::1]" => &["::1"],
        "localhost" => &["127.0.0.1", "::1"],
        _ => &["127.0.0.1"],
    };
    let mut last = None;
    for address in addresses {
        match TcpStream::connect((*address, callback.port)).await {
            Ok(stream) => return Ok(stream),
            Err(err) => last = Some(err),
        }
    }
    Err(last.unwrap_or_else(|| std::io::ErrorKind::NotFound.into()))
}

/// The loopback callback an authorization page names in its query parameter `param` (the
/// `redirect_uri` of an OAuth authorization request, or whatever name the page's service gives it),
/// percent-decoded; `None` when the page has no such parameter or it names no loopback address.
pub(crate) fn loopback_callback_in(page: &str, param: &str) -> Option<LoopbackCallback> {
    let query = page.split_once('?')?.1;
    let query = query.split('#').next().unwrap_or_default();
    query
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .find(|(name, _)| *name == param)
        .and_then(|(_, value)| crate::text::percent_decode(&value.replace('+', " ")))
        .and_then(|uri| LoopbackCallback::from_redirect_uri(&uri))
}

#[cfg(test)]
mod tests;
