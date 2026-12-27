//! Process-wide asynchronous v1 bridge. The registry owns one caller reference
//! per handle. Lookups clone references, never retain a registry lock across
//! network I/O, stream polling or a callback into Swift.
#[allow(unsafe_code)]
pub(crate) mod exports;
pub(crate) mod store;
mod stream;

use futures_util::FutureExt;
use std::{
    collections::HashMap,
    future::Future,
    panic::AssertUnwindSafe,
    sync::{Arc, LazyLock, Mutex, MutexGuard},
};
use tokio::{
    runtime::{Builder, Runtime},
    sync::Semaphore,
};
use zeroize::Zeroizing;

use crate::{
    wire::{json, record},
    CancellationToken, Client, Error, Profile, Provisional, Result, SecretLink, Session,
};
use exports::Completion;
use store::Transfer;
use stream::{Action, Reservation, Stream};

type Handle = u64;
const CAPACITY: usize = 512;
static REGISTRY: LazyLock<Mutex<Registry>> = LazyLock::new(Mutex::default);
static CALLBACKS: Semaphore = Semaphore::const_new(128);
// Foreign callbacks may block. Give them a pool separate from the Tokio DNS
// workers and keep the permit until the callback returns.
static COMPLETIONS: LazyLock<Option<Runtime>> = LazyLock::new(|| {
    Builder::new_current_thread()
        .max_blocking_threads(4)
        .build()
        .ok()
});
static RUNTIME: LazyLock<Option<Runtime>> = LazyLock::new(|| {
    Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(16)
        .enable_all()
        .build()
        .ok()
});

struct Pending {
    value: Mutex<Option<Box<dyn Provisional>>>,
    store: Arc<Transfer>,
    closed: CancellationToken,
}
struct Live {
    session: Box<dyn Session>,
    opening: Arc<Semaphore>,
    closed: CancellationToken,
}

#[derive(Clone)]
enum Entry {
    Operation(Option<CancellationToken>),
    Pending(Arc<Pending>),
    Session(Arc<Live>),
    Stream(Arc<Stream>),
}

impl Entry {
    fn close(&self) {
        match self {
            Self::Operation(_) => {}
            Self::Pending(p) => {
                p.closed.cancel();
                drop(p.value.lock().unwrap_or_else(|e| e.into_inner()).take());
            }
            Self::Session(s) => {
                s.closed.cancel();
                s.session.close();
            }
            Self::Stream(s) => s.close(),
        }
    }
}

#[derive(Default)]
struct Registry {
    generation: u64,
    entries: HashMap<Handle, Entry>,
}
fn registry() -> MutexGuard<'static, Registry> {
    REGISTRY.lock().unwrap_or_else(|e| e.into_inner())
}

impl Registry {
    fn insert(&mut self, entry: Entry) -> Option<Handle> {
        if self.entries.len() >= CAPACITY || self.generation == u64::MAX >> 3 {
            return None;
        }
        let kind = match entry {
            Entry::Operation(_) => 1,
            Entry::Pending(_) => 2,
            Entry::Session(_) => 3,
            Entry::Stream(_) => 4,
        };
        self.generation += 1;
        let id = self.generation << 3 | kind;
        self.entries.insert(id, entry);
        Some(id)
    }
}

struct Output {
    entry: Option<Entry>,
    bytes: Zeroizing<Vec<u8>>,
}
impl Output {
    fn data(bytes: Zeroizing<Vec<u8>>) -> Self {
        Self { entry: None, bytes }
    }
    fn session(session: Box<dyn Session>, store: &Transfer) -> Result<Self> {
        Ok(Self {
            entry: Some(Entry::Session(Arc::new(Live {
                session,
                opening: Arc::new(Semaphore::new(16)),
                closed: CancellationToken::new(),
            }))),
            bytes: store.take()?,
        })
    }
}

fn terminal(
    id: Handle,
    result: Result<Output>,
    read: bool,
) -> Result<(Handle, Zeroizing<Vec<u8>>)> {
    let mut table = registry();
    let cancelled = match table.entries.get_mut(&id) {
        Some(Entry::Operation(operation)) => {
            operation.take().ok_or(Error::Internal)?.is_cancelled()
        }
        _ => true,
    };
    // Quinn has already advanced the receive offset. A concurrent cancellation
    // cannot turn these bytes into a hole in a stream that is still usable.
    if cancelled && !(read && result.is_ok()) {
        return Err(Error::Cancelled);
    }
    let output = result?;
    let handle = match output.entry {
        Some(entry) => table.insert(entry).ok_or(Error::Limit)?,
        None => 0,
    };
    Ok((handle, output.bytes))
}

fn submit<F: Future<Output = Result<Output>> + Send + 'static>(
    cb: Completion,
    prepare: impl FnOnce(CancellationToken) -> Option<(F, Option<Arc<Reservation>>)>,
) -> Option<Handle> {
    let runtime = RUNTIME.as_ref()?;
    let callbacks = COMPLETIONS.as_ref()?;
    let slot = CALLBACKS.try_acquire().ok()?;
    let token = CancellationToken::new();
    let mut table = registry();
    if table.entries.len() >= CAPACITY - 1 || table.generation >= (u64::MAX >> 3) - 1 {
        return None;
    }
    let (work, reservation) = prepare(token.clone())?;
    let id = table.insert(Entry::Operation(Some(token.clone())))?;
    drop(table);
    runtime.spawn(async move {
        let result = AssertUnwindSafe(async {
            tokio::select! {
                biased;
                _ = token.cancelled() => Err(Error::Cancelled),
                value = work => value,
            }
        })
        .catch_unwind()
        .await
        .unwrap_or(Err(Error::Internal));
        let read = reservation.as_ref().is_some_and(|r| r.is_read());
        let mut result = terminal(id, result, read);
        if let Some(slot) = reservation {
            // Hold the direction until the terminal decision has sealed the stream.
            // A faulty stream reset cannot swallow the callback.
            if std::panic::catch_unwind(AssertUnwindSafe(|| {
                if result.is_err() && (!read || matches!(result, Err(Error::Internal))) {
                    slot.close();
                }
                drop(slot);
            }))
            .is_err()
            {
                result = Err(Error::Internal);
            }
        }
        callbacks.spawn_blocking(move || {
            let _slot = slot;
            cb.finish(result);
        });
    });
    Some(id)
}

fn inspect(uri: SecretLink, cb: Completion) -> Option<Handle> {
    submit(cb, |_| {
        Some((
            async move {
                let target = Transfer::new(None).client().inspect(uri.expose())?;
                let bytes = json(&target)?;
                if bytes.len() > 3072 {
                    return Err(Error::Internal);
                }
                Ok(Output::data(bytes))
            },
            None,
        ))
    })
}

fn pair(uri: SecretLink, profile: Zeroizing<Vec<u8>>, cb: Completion) -> Option<Handle> {
    let store = Transfer::new(None);
    submit(cb, |token| {
        Some((
            async move {
                let profile: Profile = record(&profile, 1024)?;
                let pending = store.client().pair(uri, profile, token).await?;
                let bytes = Zeroizing::new(pending.code().to_vec());
                let entry = Entry::Pending(Arc::new(Pending {
                    value: Mutex::new(Some(pending)),
                    store,
                    closed: CancellationToken::new(),
                }));
                Ok(Output {
                    entry: Some(entry),
                    bytes,
                })
            },
            None,
        ))
    })
}

fn wait(handle: Handle, cb: Completion) -> Option<Handle> {
    let Entry::Pending(p) = registry().entries.get(&handle)?.clone() else {
        return None;
    };
    submit(cb, |token| {
        let pending = p.value.lock().ok()?.take()?;
        Some((
            async move {
                let (_, session) = tokio::select! {
                    biased;
                    _ = p.closed.cancelled() => return Err(Error::Cancelled),
                    result = pending.wait_for_approval(token) => result?,
                };
                Output::session(session, &p.store)
            },
            None,
        ))
    })
}

fn reopen(grant: Zeroizing<Vec<u8>>, cb: Completion) -> Option<Handle> {
    let client = Transfer::new(None).client();
    submit(cb, |token| {
        Some((
            async move {
                let grant: crate::Grant = record(&grant, 1024)?;
                grant.validate()?;
                if token.is_cancelled() {
                    return Err(Error::Cancelled);
                }
                client.network.reopened(&grant.origin, grant.computer);
                Ok(Output::data(Zeroizing::default()))
            },
            None,
        ))
    })
}

fn reconnect(
    grant: Zeroizing<Vec<u8>>,
    keys: Zeroizing<Vec<u8>>,
    cb: Completion,
) -> Option<Handle> {
    let store = Transfer::new(Some(keys));
    submit(cb, |token| {
        Some((
            async move {
                let session = store
                    .client()
                    .reconnect(record(&grant, 1024)?, token)
                    .await?;
                Output::session(session, &store)
            },
            None,
        ))
    })
}

fn open(handle: Handle, cb: Completion) -> Option<Handle> {
    let Entry::Session(live) = registry().entries.get(&handle)?.clone() else {
        return None;
    };
    submit(cb, |_| {
        if live.closed.is_cancelled() {
            return None;
        }
        let permit = live.opening.clone().try_acquire_owned().ok()?;
        Some((
            async move {
                let _permit = permit;
                let stream = tokio::select! {
                    biased;
                    _ = live.closed.cancelled() => return Err(Error::Closed),
                    result = live.session.open() => result?,
                };
                Ok(Output {
                    entry: Some(Entry::Stream(Arc::new(Stream::new(stream)))),
                    bytes: Zeroizing::default(),
                })
            },
            None,
        ))
    })
}

fn transfer(handle: Handle, action: Action, cb: Completion) -> Option<Handle> {
    let Entry::Stream(stream) = registry().entries.get(&handle)?.clone() else {
        return None;
    };
    submit(cb, |_| {
        let reservation = Arc::new(stream.reserve(action)?);
        let held = reservation.clone();
        Some((async move { reservation.run().await }, Some(held)))
    })
}

fn cancel(id: Handle) {
    if let Some(Entry::Operation(Some(token))) = registry().entries.get(&id) {
        token.cancel();
    }
}
fn close(id: Handle) {
    let entry = registry().entries.get(&id).cloned();
    if let Some(entry) = entry {
        entry.close();
    }
}
fn release(id: Handle) {
    let entry = registry().entries.remove(&id);
    match entry {
        Some(Entry::Operation(Some(token))) => token.cancel(),
        Some(entry) => entry.close(),
        None => {}
    }
}

fn error_code(error: Error) -> u32 {
    match error {
        Error::Invalid | Error::InvalidProof | Error::Role | Error::Candidate => 1,
        Error::Incompatible => 2,
        Error::Discovery => 3,
        Error::Unreachable | Error::TimedOut => 4,
        Error::Permission => 5,
        Error::Identity => 6,
        Error::PinMismatch | Error::TlsMismatch => 7,
        Error::Expired => 8,
        Error::Rejected => 9,
        Error::Revoked => 10,
        Error::Cancelled => 11,
        Error::Closed => 12,
        Error::Limit => 13,
        Error::Disabled => 14,
        Error::Internal => 15,
    }
}

#[cfg(test)]
pub(crate) fn test_stream(io: Box<dyn crate::ClientStream>) -> Handle {
    registry()
        .insert(Entry::Stream(Arc::new(Stream::new(io))))
        .unwrap()
}
