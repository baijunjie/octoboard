use super::*;
pub(super) struct Done {
    pub id: u64,
    pub error: u32,
    pub data: Vec<u8>,
}
pub(super) fn span(bytes: &[u8]) -> Span {
    Span {
        ptr: bytes.as_ptr(),
        len: bytes.len(),
    }
}

pub(super) extern "C" fn complete(ctx: *mut c_void, event: u32, error: u32, id: u64, bytes: Span) {
    // SAFETY: submission passes a unique boxed sender, and terminal byte
    // spans are borrowed only for the synchronous lifetime of this callback.
    let tx = unsafe { Box::from_raw(ctx.cast::<oneshot::Sender<Done>>()) };
    let data = if bytes.len == 0 {
        vec![]
    } else {
        unsafe { std::slice::from_raw_parts(bytes.ptr, bytes.len) }.to_vec()
    };
    if event == 2 && (error == 0 || (id == 0 && data.is_empty())) {
        let _ = tx.send(Done { id, error, data });
    }
}

pub(super) fn submit(start: impl FnOnce(*mut c_void) -> u64) -> (u64, oneshot::Receiver<Done>) {
    let (tx, rx) = oneshot::channel::<Done>();
    let ptr = Box::into_raw(Box::new(tx));
    let op = start(ptr.cast());
    if op == 0 {
        // SAFETY: a synchronous refusal never transfers the caller reference.
        drop(unsafe { Box::from_raw(ptr) });
    }
    (op, rx)
}
pub(super) async fn outcome((op, rx): (u64, oneshot::Receiver<Done>), expected: u32) -> Done {
    assert_ne!(op, 0);
    let result = within(rx).await.unwrap();
    od_v1_release(op);
    assert_eq!(result.error, expected);
    result
}

pub(super) fn redial(grant: &[u8], keys: &[u8]) -> (u64, oneshot::Receiver<Done>) {
    submit(|c| unsafe { od_v1_reconnect(span(grant), span(keys), c, Some(complete)) })
}

use std::{
    io,
    pin::Pin,
    task::{Context, Poll},
};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};

struct Controlled {
    next: u8,
    cancel: Option<oneshot::Receiver<u64>>,
    prefix: Option<oneshot::Sender<()>>,
}
impl ClientStream for Controlled {
    fn reset(&mut self) {
        if self.cancel.is_none() {
            panic!("injected reset failure")
        }
    }
}
impl AsyncRead for Controlled {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        out: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        if self.next == 1 {
            let id = std::task::ready!(Pin::new(self.cancel.as_mut().unwrap()).poll(cx)).unwrap();
            out.put_slice(&[self.next]);
            od_v1_cancel(id);
        } else {
            out.put_slice(&[self.next]);
        }
        self.next += 1;
        Poll::Ready(Ok(()))
    }
}
impl AsyncWrite for Controlled {
    fn poll_write(
        mut self: Pin<&mut Self>,
        _: &mut Context<'_>,
        _: &[u8],
    ) -> Poll<io::Result<usize>> {
        if let Some(prefix) = self.prefix.take() {
            prefix.send(()).unwrap();
            Poll::Ready(Ok(1))
        } else {
            Poll::Pending
        }
    }
    fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }
    fn poll_shutdown(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }
}

#[tokio::test]
async fn cancellation_inside_a_completed_read_cannot_lose_a_byte() {
    let (tx, rx) = oneshot::channel();
    let id = crate::abi::test_stream(Box::new(Controlled {
        next: 0,
        cancel: Some(rx),
        prefix: None,
    }));
    let read = || submit(|c| od_v1_read(id, 1, c, Some(complete)));
    assert_eq!(outcome(read(), 0).await.data, [0]);
    let second = read();
    tx.send(second.0).unwrap();
    assert_eq!(outcome(second, 0).await.data, [1]);
    assert_eq!(outcome(read(), 0).await.data, [2]);
    od_v1_release(id);
}

#[tokio::test]
async fn partial_write_seals_before_release_and_a_reset_panic_still_completes() {
    for panic in [false, true] {
        let (tx, rx) = oneshot::channel();
        let id = crate::abi::test_stream(Box::new(Controlled {
            next: 0,
            cancel: (!panic).then(|| oneshot::channel().1),
            prefix: Some(tx),
        }));
        // SAFETY: the static span is valid for the synchronous input copy.
        let write = || submit(|c| unsafe { od_v1_write(id, span(b"ab"), c, Some(complete)) });
        let op = write();
        within(rx).await.unwrap();
        od_v1_cancel(op.0);
        assert_eq!(write().0, 0);
        outcome(op, if panic { 15 } else { 11 }).await;
        assert_eq!(write().0, 0);
        od_v1_release(id);
    }
}
