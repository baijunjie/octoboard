//! Bounded forwarding for HTTP upgrades, WebSockets and desktop socket pumps.
//! An AsyncWrite poll has no cancellation hook. Only own a timer for bytes we
//! have actually accepted, never for a pending poll borrowed from the caller.
use crate::{
    clock::{sleep_until, Instant},
    ClientStream, Error, CONNECT_LIMIT,
};
use std::{
    future::{poll_fn, Future},
    io,
    pin::Pin,
    sync::{Arc, Mutex},
    task::{ready, Context, Poll, Waker},
};
use tokio::{
    io::{AsyncRead, AsyncWrite, ReadBuf},
    task::JoinHandle,
};
use zeroize::Zeroizing;

pub(crate) async fn progress(
    mut data: &[u8],
    mut write: impl FnMut(&mut Context<'_>, &[u8]) -> Poll<io::Result<usize>>,
) -> io::Result<()> {
    while !data.is_empty() {
        let end = Instant::now() + CONNECT_LIMIT;
        let n = tokio::select! {
            biased;
            _=sleep_until(end)=>return Err(failure(Error::TimedOut)),
            result=poll_fn(|cx|write(cx,data))=>result?,
        };
        if n == 0 || n > data.len() {
            return Err(failure(Error::Closed));
        }
        data = &data[n..];
    }
    Ok(())
}

fn failure(error: Error) -> io::Error {
    if error == Error::TimedOut {
        io::Error::new(io::ErrorKind::TimedOut, error)
    } else {
        io::Error::other(error)
    }
}

/// Write a whole span, with a fresh 12-second limit after each successful
/// prefix. A failed or abandoned partial write cannot be retried as a unit.
pub async fn write_bounded(stream: &mut dyn ClientStream, bytes: &[u8]) -> io::Result<()> {
    struct Partial<'a> {
        stream: &'a mut dyn ClientStream,
        started: bool,
    }
    impl Drop for Partial<'_> {
        fn drop(&mut self) {
            if self.started {
                self.stream.reset();
            }
        }
    }
    let mut guard = Partial {
        stream,
        started: false,
    };
    let result = progress(bytes, |cx, part| {
        let result = Pin::new(&mut *guard.stream).poll_write(cx, part);
        if matches!(result,Poll::Ready(Ok(n)) if n>0) {
            guard.started = true;
        }
        result
    })
    .await;
    guard.started = result.is_err();
    result
}

struct Shared {
    io: Box<dyn ClientStream>,
    error: Option<Error>,
    reader: Option<Waker>,
}

impl Shared {
    fn stream(&mut self) -> io::Result<Pin<&mut dyn ClientStream>> {
        if let Some(error) = self.error {
            return Err(failure(error));
        }
        Ok(Pin::new(&mut *self.io))
    }
}

struct Forward {
    shared: Arc<Mutex<Shared>>,
    pending: Option<JoinHandle<io::Result<()>>>,
    write_error: Option<Error>,
}

/// Adapt a raw stream once at the HTTP, WebSocket or forwarding boundary.
/// At most one 64 KiB prefix is owned while the transport is backpressured.
/// A flush, FIN or subsequent write waits for the owned prefix to drain.
pub fn forward(stream: Box<dyn ClientStream>) -> Box<dyn ClientStream> {
    Box::new(Forward {
        shared: Arc::new(Mutex::new(Shared {
            io: stream,
            error: None,
            reader: None,
        })),
        pending: None,
        write_error: None,
    })
}

impl Forward {
    fn drain(&mut self, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        if let Some(error) = self.write_error {
            return Poll::Ready(Err(failure(error)));
        }
        if let Some(work) = &mut self.pending {
            let result = ready!(Pin::new(work).poll(cx));
            self.pending = None;
            if let Err(error) = result.map_err(io::Error::other).and_then(|result| result) {
                self.write_error = Some(
                    error
                        .get_ref()
                        .and_then(|cause| cause.downcast_ref::<Error>())
                        .copied()
                        .unwrap_or(Error::Closed),
                );
                return Poll::Ready(Err(error));
            }
        }
        Poll::Ready(Ok(()))
    }
}

impl AsyncRead for Forward {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let mut state = self.shared.lock().unwrap();
        let result = state.stream()?.poll_read(cx, buf);
        state.reader = result.is_pending().then(|| cx.waker().clone());
        result
    }
}

impl AsyncWrite for Forward {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        data: &[u8],
    ) -> Poll<io::Result<usize>> {
        ready!(self.drain(cx))?;
        let first = self.shared.lock().unwrap().stream()?.poll_write(cx, data);
        if first.is_ready() || data.is_empty() {
            return first;
        }
        let n = data.len().min(65536);
        let data = Zeroizing::new(data[..n].to_vec());
        let shared = self.shared.clone();
        self.pending = Some(tokio::spawn(async move {
            let result = progress(&data, |cx, part| {
                shared.lock().unwrap().stream()?.poll_write(cx, part)
            })
            .await;
            // A peer can stop an upload after sending its final response.
            // Only the local progress deadline resets both directions.
            if result.as_ref().is_err_and(|e| {
                e.get_ref().and_then(|e| e.downcast_ref::<Error>()) == Some(&Error::TimedOut)
            }) {
                let reader = {
                    let mut state = shared.lock().unwrap();
                    state.error = Some(Error::TimedOut);
                    state.io.reset();
                    state.reader.take()
                };
                if let Some(reader) = reader {
                    reader.wake();
                }
            }
            result
        }));
        Poll::Ready(Ok(n))
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        ready!(self.drain(cx))?;
        self.shared.lock().unwrap().stream()?.poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        ready!(self.drain(cx))?;
        self.shared.lock().unwrap().stream()?.poll_shutdown(cx)
    }
}

impl ClientStream for Forward {
    fn reset(&mut self) {
        if let Some(work) = self.pending.take() {
            work.abort();
        }
        let mut state = self.shared.lock().unwrap();
        if state.error.is_none() {
            state.error = Some(Error::Closed);
            state.io.reset();
        }
    }
}

impl Drop for Forward {
    fn drop(&mut self) {
        if let Some(work) = self.pending.take() {
            work.abort();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::FutureExt;
    use std::{
        sync::atomic::{AtomicBool, Ordering},
        time::Duration,
    };
    use tokio::io::AsyncWriteExt;
    struct Stalled(Arc<AtomicBool>);
    impl AsyncRead for Stalled {
        fn poll_read(
            self: Pin<&mut Self>,
            _: &mut Context<'_>,
            _: &mut ReadBuf<'_>,
        ) -> Poll<io::Result<()>> {
            Poll::Pending
        }
    }
    impl AsyncWrite for Stalled {
        fn poll_write(
            self: Pin<&mut Self>,
            _: &mut Context<'_>,
            _: &[u8],
        ) -> Poll<io::Result<usize>> {
            Poll::Pending
        }
        fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
            Poll::Ready(Ok(()))
        }
        fn poll_shutdown(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
            Poll::Ready(Ok(()))
        }
    }
    impl ClientStream for Stalled {
        fn reset(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn dropping_a_blocked_operation_leaves_no_timer_for_its_successor() {
        let reset = Arc::<AtomicBool>::default();
        let mut raw = Stalled(reset.clone());
        assert!(write_bounded(&mut raw, b"old").now_or_never().is_none());
        tokio::time::advance(Duration::from_secs(13)).await;
        assert!(!reset.load(Ordering::SeqCst));
        let start = Instant::now();
        let error = write_bounded(&mut raw, b"new").await.unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::TimedOut);
        assert_eq!(start.elapsed(), CONNECT_LIMIT);
        assert!(reset.load(Ordering::SeqCst));
    }

    #[tokio::test(start_paused = true)]
    async fn each_successful_prefix_restarts_the_progress_deadline() {
        let mut delay = Box::pin(tokio::time::sleep(Duration::from_secs(9)));
        let start = Instant::now();
        progress(b"abc", |cx, _| {
            ready!(delay.as_mut().poll(cx));
            delay
                .as_mut()
                .reset(Instant::now() + Duration::from_secs(9));
            Poll::Ready(Ok(1))
        })
        .await
        .unwrap();
        assert_eq!(start.elapsed(), Duration::from_secs(27));
    }

    #[tokio::test(start_paused = true)]
    async fn forwarding_owns_only_one_bounded_prefix_and_resets_on_stall() {
        let reset = Arc::<AtomicBool>::default();
        let mut io = forward(Box::new(Stalled(reset.clone())));
        assert_eq!(io.write(&vec![0; 70000]).await.unwrap(), 65536);
        let error = io.flush().await.unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::TimedOut);
        assert!(reset.load(Ordering::SeqCst));
    }
}
