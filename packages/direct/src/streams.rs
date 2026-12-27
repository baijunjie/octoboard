use std::{
    future::Future,
    io,
    pin::Pin,
    task::{Context, Poll},
};
use tokio::{
    io::{AsyncRead, AsyncWrite, ReadBuf},
    sync::OwnedSemaphorePermit,
};

use crate::{path::Channel, CancellationToken, Error, Result};
use futures_util::{
    future::{BoxFuture, Shared},
    FutureExt,
};

pub struct Connection {
    application: CancellationToken,
    channel: Channel,
    cancel: CancellationToken,
}

impl Connection {
    pub(crate) fn new(channel: Channel, cancel: CancellationToken) -> Self {
        let connection = channel.connection.clone();
        let lifetime = cancel.clone();
        // Revoking an idle device has to reach the wire even with no pending reads.
        tokio::spawn(async move {
            tokio::select! {
                _ = lifetime.cancelled() => connection.close(0u8.into(), &[]),
                _ = connection.closed() => {}
            }
        });
        Self {
            channel,
            application: cancel.child_token(),
            cancel,
        }
    }

    /// As in QUIC, a stream becomes visible to the peer on the first write or FIN.
    pub async fn open(&self) -> Result<(Writer, Reader)> {
        if self.channel.connection.side() != quinn::Side::Client {
            return Err(Error::Role);
        }
        crate::signal::bounded(
            crate::signal::dial_deadline(),
            &self.cancel,
            self.stream(self.channel.connection.open_bi(), &self.cancel),
        )
        .await
    }

    pub async fn accept(&self) -> Result<(Writer, Reader)> {
        if self.channel.connection.side() != quinn::Side::Server {
            return Err(Error::Role);
        }
        self.stream(self.channel.connection.accept_bi(), &self.application)
            .await
    }

    pub(crate) async fn accept_decision(&self) -> Result<(Writer, Reader)> {
        self.stream(self.channel.connection.accept_bi(), &self.cancel)
            .await
    }

    pub(crate) fn end_application(&self) {
        self.application.cancel();
    }

    async fn stream(
        &self,
        operation: impl Future<
            Output = std::result::Result<
                (quinn::SendStream, quinn::RecvStream),
                quinn::ConnectionError,
            >,
        >,
        cancel: &CancellationToken,
    ) -> Result<(Writer, Reader)> {
        let (send, recv) = until_cancelled(cancel, operation).await?;
        Ok((
            Writer {
                send,
                finished: false,
                cancel: cancel.clone(),
            },
            Reader {
                recv,
                cancel: cancel.clone(),
            },
        ))
    }

    /// The computer accepts application streams only after the control stream has
    /// committed a current grant. Quinn enforces the negotiated stream limit.
    pub async fn accept_stream(
        &self,
    ) -> Result<impl AsyncRead + AsyncWrite + Unpin + Send + 'static> {
        let (writer, reader) = self.accept().await?;
        Ok(crate::forward(Box::new(Duplex {
            id: None,
            admission: Some(std::array::from_fn(|_| {
                Box::pin(self.application.clone().cancelled_owned())
            })),
            writer: Some(writer),
            reader: Some(reader),
            ends: None,
            _permit: None,
        })))
    }

    pub(crate) fn allow_application(&self) {
        if self.channel.connection.side() == quinn::Side::Server {
            self.channel
                .connection
                .set_max_concurrent_bi_streams(crate::tls::STREAM_LIMIT.into());
        }
    }

    pub(crate) fn cancelled(&self) -> bool {
        self.cancel.is_cancelled()
    }

    pub(crate) fn stream_end(&self, reason: Ending) -> StreamEnd {
        StreamEnd {
            cancel: self.cancel.clone(),
            transport: self.channel.connection.clone(),
            reason,
            observed: None,
        }
    }

    pub fn close(&self) {
        self.cancel.cancel();
        self.channel.connection.close(0u8.into(), &[]);
    }

    #[cfg(test)]
    pub(crate) fn remote(&self) -> std::net::SocketAddr {
        self.channel.connection.remote_address()
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        self.close();
    }
}

async fn until_cancelled<T, E>(
    cancel: &CancellationToken,
    operation: impl Future<Output = std::result::Result<T, E>>,
) -> Result<T> {
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(Error::Cancelled),
        result = operation => result.map_err(|_| Error::Closed),
    }
}

pub struct Writer {
    send: quinn::SendStream,
    finished: bool,
    cancel: CancellationToken,
}

impl Writer {
    /// One cancel-safe write. Partial progress belongs to the caller, with no retry queue.
    pub async fn write(&mut self, bytes: &[u8]) -> Result<usize> {
        let result = crate::signal::bounded(crate::signal::dial_deadline(), &self.cancel, async {
            self.send.write(bytes).await.map_err(|_| Error::Closed)
        })
        .await;
        if result == Err(Error::TimedOut) {
            let _ = self.send.reset(0u8.into());
        }
        result
    }

    pub fn finish(mut self) -> Result<()> {
        if self.cancel.is_cancelled() {
            return Err(Error::Cancelled);
        }
        self.send.finish().map_err(|_| Error::Closed)?;
        self.finished = true;
        Ok(())
    }

    pub(crate) async fn finish_notified(mut self) {
        if self.send.finish().is_ok() {
            self.finished = true;
            let _ = self.send.stopped().await;
        }
    }

    pub fn reset(self) {
        drop(self);
    }
}

impl Drop for Writer {
    fn drop(&mut self) {
        // Quinn otherwise turns an abandoned partial write into a clean FIN.
        if !self.finished {
            let _ = self.send.reset(1u8.into());
        }
    }
}

pub struct Reader {
    recv: quinn::RecvStream,
    cancel: CancellationToken,
}

impl Reader {
    pub async fn read(&mut self, buffer: &mut [u8]) -> Result<Option<usize>> {
        until_cancelled(&self.cancel, self.recv.read(buffer)).await
    }

    pub fn stop(mut self) {
        let _ = self.recv.stop(1u8.into());
    }
}

/// Raw stream. Use [crate::forward] when handing it to an AsyncWrite consumer,
/// or [crate::write_bounded] for an individual write with a progress deadline.
pub trait ClientStream: AsyncRead + AsyncWrite + Send + Unpin {
    fn reset(&mut self);
}

pub(crate) type Ending = Shared<BoxFuture<'static, Error>>;

/// A lost connection wakes all streams at once. Only the decision reader knows
/// whether its buffered final record authenticated a revocation. Each direction
/// needs its own waiter because a read and a write may have different wakers.
#[derive(Clone)]
pub(crate) struct StreamEnd {
    cancel: CancellationToken,
    transport: quinn::Connection,
    reason: Ending,
    observed: Option<Error>,
}

impl StreamEnd {
    fn failure<T>(&mut self, cx: &mut Context<'_>, error: io::Error) -> Poll<io::Result<T>> {
        if !self.cancel.is_cancelled() && self.transport.close_reason().is_none() {
            // A reset on this stream does not end the session.
            return Poll::Ready(Err(error));
        }
        let reason = match self.observed {
            Some(reason) => reason,
            None => {
                let reason = std::task::ready!(self.reason.poll_unpin(cx));
                self.observed = Some(reason);
                reason
            }
        };
        Poll::Ready(Err(io::Error::other(reason)))
    }
}

pub(crate) struct Duplex {
    admission: Option<[Pin<Box<tokio_util::sync::WaitForCancellationFutureOwned>>; 2]>,
    id: Option<crate::client::GrantId>,
    writer: Option<Writer>,
    reader: Option<Reader>,
    ends: Option<[StreamEnd; 2]>,
    _permit: Option<OwnedSemaphorePermit>,
}

impl Duplex {
    pub fn new(
        (writer, reader): (Writer, Reader),
        permit: OwnedSemaphorePermit,
        id: crate::client::GrantId,
        end: StreamEnd,
    ) -> Self {
        Self {
            id: Some(id),
            admission: None,
            writer: Some(writer),
            reader: Some(reader),
            ends: Some([end.clone(), end]),
            _permit: Some(permit),
        }
    }
}

impl ClientStream for Duplex {
    fn reset(&mut self) {
        self.writer.take();
        if let Some(reader) = self.reader.take() {
            reader.stop();
        }
    }
}

fn broken() -> io::Error {
    io::ErrorKind::BrokenPipe.into()
}

impl AsyncRead for Duplex {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        if let Some(id) = self.id {
            id.check().map_err(io::Error::other)?;
        }
        let this = self.get_mut();
        if let Some(waits) = &mut this.admission {
            if waits[0].as_mut().poll(cx).is_ready() {
                return Poll::Ready(Err(broken()));
            }
        }
        let reader = this.reader.as_mut().ok_or_else(broken)?;
        let result = if reader.cancel.is_cancelled() {
            Poll::Ready(Err(broken()))
        } else {
            AsyncRead::poll_read(Pin::new(&mut reader.recv), cx, buf)
        };
        match (result, &mut this.ends) {
            (Poll::Ready(Err(e)), Some([read, _])) => read.failure(cx, e),
            (result, _) => result,
        }
    }
}

impl AsyncWrite for Duplex {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bytes: &[u8],
    ) -> Poll<io::Result<usize>> {
        if let Some(id) = self.id {
            id.check().map_err(io::Error::other)?;
        }
        let this = self.get_mut();
        if let Some(waits) = &mut this.admission {
            if waits[1].as_mut().poll(cx).is_ready() {
                return Poll::Ready(Err(broken()));
            }
        }
        let writer = this.writer.as_mut().ok_or_else(broken)?;
        let result = if writer.cancel.is_cancelled() {
            Poll::Ready(Err(broken()))
        } else {
            AsyncWrite::poll_write(Pin::new(&mut writer.send), cx, bytes)
        };
        match (result, &mut this.ends) {
            (Poll::Ready(Err(e)), Some([_, write])) => write.failure(cx, e),
            (result, _) => result,
        }
    }
    fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        if let Some(id) = self.id {
            id.check().map_err(io::Error::other)?;
        }
        let this = self.get_mut();
        if this.reader.is_none() {
            return Poll::Ready(Err(broken()));
        }
        if let Some([_, write]) = &mut this.ends {
            if write.transport.close_reason().is_some() {
                return write.failure(cx, broken());
            }
        }
        let result = this
            .writer
            .take()
            .map_or(Ok(()), |w| w.finish().map_err(|_| broken()));
        match (result, &mut this.ends) {
            (Err(e), Some([_, write])) => write.failure(cx, e),
            (result, _) => Poll::Ready(result),
        }
    }
}

impl Drop for Duplex {
    fn drop(&mut self) {
        self.reset();
    }
}
