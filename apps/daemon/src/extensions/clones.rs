//! The clones of git sources kept for a while in the staging area, so that the requests that
//! follow on one source (look at what it holds, then import some of it) clone it once. A clone is
//! kept under its repository's URL and the reference asked for, for [`KEEP`], and removed once
//! that has passed and no request still holds it: a request holds the [`Scratch`] it was handed,
//! and the directory goes when the last holder lets go. One thread, started with the first clone
//! kept and ending when none is, lets go of each clone as its time runs out.

use std::path::Path;
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use anyhow::Result;

use super::Scratch;

/// How long a clone is kept for reuse.
pub(super) const KEEP: Duration = Duration::from_secs(10 * 60);

#[derive(Debug)]
struct Kept {
    url: String,
    reference: Option<String>,
    cloned_at: Instant,
    clone: Arc<Scratch>,
}

#[derive(Debug, Default)]
struct Inner {
    kept: Vec<Kept>,
    /// Whether the thread that lets go of expired clones is running.
    purger: bool,
}

/// The kept clones.
#[derive(Debug)]
pub(super) struct Clones {
    keep: Duration,
    inner: Mutex<Inner>,
}

/// `url` as a key: without a trailing `/` or `.git`, so that a repository named both ways is one,
/// which holds for a host's URL (`https://`, `ssh://`, scp-like) but not for a path on this machine
/// (`file://`), where the two are different folders.
fn key(url: &str) -> &str {
    if url.starts_with("file://") {
        return url;
    }
    let url = url.trim_end_matches('/');
    url.strip_suffix(".git").unwrap_or(url)
}

impl Clones {
    pub(super) fn new(keep: Duration) -> Arc<Self> {
        Arc::new(Self {
            keep,
            inner: Mutex::new(Inner::default()),
        })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Takes the clones kept for longer than the time out of `inner`. The caller drops them once it
    /// has released the lock: letting go of the last holder removes a directory.
    fn take_expired(&self, inner: &mut Inner) -> Vec<Kept> {
        let (expired, kept) = std::mem::take(&mut inner.kept)
            .into_iter()
            .partition(|kept| kept.cloned_at.elapsed() >= self.keep);
        inner.kept = kept;
        expired
    }

    /// The clone kept for `url` at `reference`, or the one `clone` makes into the fresh `scratch`
    /// path it is given (and then keeps). Two requests that find none at once each clone, and the
    /// later one to finish uses the earlier one's.
    pub(super) fn get(
        this: &Arc<Self>,
        url: &str,
        reference: Option<&str>,
        scratch: impl FnOnce() -> Result<Scratch>,
        clone: impl FnOnce(&Path) -> Result<()>,
    ) -> Result<Arc<Scratch>> {
        let find = |kept: &[Kept]| {
            kept.iter()
                .find(|kept| key(&kept.url) == key(url) && kept.reference.as_deref() == reference)
                .map(|kept| kept.clone.clone())
        };
        let (found, expired) = {
            let mut inner = this.lock();
            let expired = this.take_expired(&mut inner);
            (find(&inner.kept), expired)
        };
        drop(expired);
        if let Some(found) = found {
            return Ok(found);
        }
        let fresh = scratch()?;
        clone(fresh.path())?;
        let fresh = Arc::new(fresh);
        let mut inner = this.lock();
        if let Some(found) = find(&inner.kept) {
            return Ok(found);
        }
        inner.kept.push(Kept {
            url: url.to_string(),
            reference: reference.map(str::to_string),
            cloned_at: Instant::now(),
            clone: fresh.clone(),
        });
        if !inner.purger {
            inner.purger = Self::start_purger(Arc::downgrade(this));
        }
        Ok(fresh)
    }

    /// Starts the thread that lets go of each clone as its time runs out, and ends once none is
    /// kept; false where it could not be started (the clones then go at the next request).
    fn start_purger(clones: Weak<Self>) -> bool {
        let started = std::thread::Builder::new()
            .name("extension-clone-purge".to_string())
            .spawn(move || loop {
                let Some(this) = clones.upgrade() else {
                    return;
                };
                let (wait, expired) = {
                    let mut inner = this.lock();
                    let expired = this.take_expired(&mut inner);
                    let next = inner
                        .kept
                        .iter()
                        .map(|kept| this.keep.saturating_sub(kept.cloned_at.elapsed()))
                        .min();
                    match next {
                        Some(next) => (next, expired),
                        None => {
                            inner.purger = false;
                            drop(inner);
                            drop(expired);
                            return;
                        }
                    }
                };
                drop(expired);
                drop(this);
                std::thread::sleep(wait + Duration::from_millis(50));
            });
        match started {
            Ok(_) => true,
            Err(err) => {
                tracing::warn!("could not start the purge of kept clones: {err}");
                false
            }
        }
    }
}

#[cfg(test)]
mod tests;
