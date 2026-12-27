use std::{
    future::poll_fn,
    pin::Pin,
    sync::{Arc, Mutex},
};
use tokio::io::ReadBuf;
use zeroize::Zeroizing;

use crate::{CancellationToken, ClientStream, Error, Result};

use super::Output;

pub(super) struct Stream {
    io: Mutex<Option<Box<dyn ClientStream>>>,
    state: Mutex<State>,
    cancel: CancellationToken,
}

#[derive(Default)]
struct State {
    reading: bool,
    writing: bool,
    finished: bool,
}

pub(super) enum Action {
    Read(usize),
    Write(Zeroizing<Vec<u8>>),
    Finish,
}

pub(super) struct Reservation {
    stream: Arc<Stream>,
    action: Action,
}

impl Stream {
    pub fn new(io: Box<dyn ClientStream>) -> Self {
        Self {
            io: Mutex::new(Some(io)),
            state: Mutex::default(),
            cancel: CancellationToken::new(),
        }
    }

    pub fn reserve(self: &Arc<Self>, action: Action) -> Option<Reservation> {
        let mut state = self.state.lock().ok()?;
        if self.cancel.is_cancelled() {
            return None;
        }
        match action {
            Action::Read(_) if !state.reading => state.reading = true,
            Action::Write(_) | Action::Finish if !state.writing && !state.finished => {
                state.writing = true;
                state.finished = matches!(action, Action::Finish);
            }
            _ => return None,
        }
        Some(Reservation {
            stream: self.clone(),
            action,
        })
    }

    pub fn close(&self) {
        self.cancel.cancel();
        if let Some(mut io) = self.io.lock().unwrap_or_else(|e| e.into_inner()).take() {
            io.reset();
        }
    }

    // Serialize only the individual poll, never a pending read against a write.
    async fn transfer(&self, action: &Action) -> Result<Output> {
        let mut bytes = Zeroizing::new(match action {
            Action::Read(n) => vec![0; *n],
            _ => Vec::new(),
        });
        let mut offset = 0;
        let operation = async {
            match action {
                Action::Read(_) => {
                    poll_fn(|cx| {
                        let mut guard = self.io.lock().unwrap();
                        let mut io = Pin::new(guard.as_deref_mut().ok_or(Error::Closed)?);
                        let mut buf = ReadBuf::new(&mut bytes);
                        std::task::ready!(io.as_mut().poll_read(cx, &mut buf)).map_err(failed)?;
                        offset = buf.filled().len();
                        std::task::Poll::Ready(Ok::<(), Error>(()))
                    })
                    .await
                }
                Action::Write(data) => crate::forward::progress(data, |cx, part| {
                    let mut guard = self.io.lock().unwrap();
                    let io = Pin::new(
                        guard
                            .as_deref_mut()
                            .ok_or_else(|| std::io::Error::other(Error::Closed))?,
                    );
                    io.poll_write(cx, part)
                })
                .await
                .map_err(failed),
                Action::Finish => {
                    poll_fn(|cx| {
                        let mut guard = self.io.lock().unwrap();
                        let io = Pin::new(guard.as_deref_mut().ok_or(Error::Closed)?);
                        io.poll_shutdown(cx).map_err(failed)
                    })
                    .await
                }
            }
        };
        tokio::select! {
            biased;
            _=self.cancel.cancelled()=>return Err(Error::Closed),
            result=operation=>result?,
        }
        if matches!(action, Action::Read(_)) {
            bytes.truncate(offset);
        }
        Ok(Output::data(bytes))
    }
}

impl Reservation {
    pub fn is_read(&self) -> bool {
        matches!(self.action, Action::Read(_))
    }
    pub fn close(&self) {
        self.stream.close();
    }
    pub async fn run(&self) -> Result<Output> {
        self.stream.transfer(&self.action).await
    }
}

impl Drop for Reservation {
    fn drop(&mut self) {
        let mut state = self.stream.state.lock().unwrap_or_else(|e| e.into_inner());
        match self.action {
            Action::Read(_) => state.reading = false,
            _ => state.writing = false,
        }
    }
}

fn failed(e: std::io::Error) -> Error {
    e.get_ref()
        .and_then(|s| s.downcast_ref::<Error>())
        .copied()
        .unwrap_or_else(|| {
            if e.kind() == std::io::ErrorKind::TimedOut {
                Error::TimedOut
            } else {
                Error::Closed
            }
        })
}
