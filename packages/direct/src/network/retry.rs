//! All rooms on one host and all callers in this process share the same policy.
use crate::{clock::Instant, wire::fresh, Error, Result};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime},
};

#[derive(Clone)]
pub struct Rendezvous {
    backoff: Arc<Mutex<HashMap<Scope, Pause>>>,
}
impl Default for Rendezvous {
    fn default() -> Self {
        static POLICY: std::sync::OnceLock<Arc<Mutex<HashMap<Scope, Pause>>>> =
            std::sync::OnceLock::new();
        Self {
            backoff: POLICY.get_or_init(Arc::default).clone(),
        }
    }
}
#[derive(Clone, Hash, PartialEq, Eq)]
pub(super) struct Scope {
    pub(super) origin: String,
    computer: Option<[u8; 32]>,
}
impl Scope {
    pub(super) fn target(origin: &str, computer: [u8; 32]) -> Self {
        Self {
            origin: origin.into(),
            computer: Some(computer),
        }
    }
}
struct Pause {
    daily: bool,
    local_until: Instant,
    since: Instant,
    delay: Duration,
    attempt: u8,
    reason: Error,
}
impl Pause {
    fn remaining(&self, now: Instant) -> Duration {
        self.delay
            .saturating_sub(now.saturating_duration_since(self.since))
    }
}

impl Rendezvous {
    pub(super) fn allowed(&self, scope: &Scope) -> Result<()> {
        let mut state = self.backoff.lock().map_err(|_| Error::Internal)?;
        let now = Instant::now();
        state.retain(|_, p| {
            now.saturating_duration_since(p.since)
                < p.delay.saturating_add(Duration::from_secs(3600))
        });
        for key in [
            &Scope {
                origin: scope.origin.clone(),
                computer: None,
            },
            scope,
        ] {
            if let Some(p) = state.get(key) {
                if !p.remaining(now).is_zero() {
                    return Err(p.reason);
                }
            }
        }
        if state.len() >= 256 && !state.contains_key(scope) {
            return Err(Error::Limit);
        }
        Ok(())
    }
    pub(super) fn defer(&self, scope: &Scope, reason: Error, minimum: Duration) {
        self.record(scope, reason, minimum, false);
    }

    pub(super) fn limited(&self, scope: &Scope, minimum: Duration) {
        let until_reset = 86400
            - SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs()
                % 86400;
        self.record(
            scope,
            Error::Limit,
            minimum,
            !minimum.is_zero() && minimum.as_secs().abs_diff(until_reset) <= 30,
        );
    }

    fn record(&self, scope: &Scope, reason: Error, minimum: Duration, daily: bool) {
        // Expired admission proofs can indicate persistent clock skew.
        // Preserve the refusal for this dial, then pause like a lost service.
        let reason = if reason == Error::Expired {
            Error::Discovery
        } else {
            reason
        };
        if !matches!(
            reason,
            Error::Limit
                | Error::Disabled
                | Error::TimedOut
                | Error::Discovery
                | Error::Unreachable
        ) && minimum.is_zero()
        {
            return;
        }
        let Ok(mut state) = self.backoff.lock() else {
            return;
        };
        let now = Instant::now();
        let mut key = scope.clone();
        // The service uses the same response for source and deployment budgets.
        // Require corroboration by a different target before pausing this origin.
        if reason == Error::Disabled
            || (daily
                && state.iter().any(|(other, p)| {
                    other.origin == key.origin
                        && other.computer != key.computer
                        && p.daily
                        && !p.remaining(now).is_zero()
                }))
        {
            key.computer = None;
        }
        let p = state.entry(key).or_insert(Pause {
            local_until: now,
            since: now,
            delay: Duration::ZERO,
            attempt: 0,
            reason,
            daily,
        });
        // Several rooms can lose the same network at once. A response can
        // also refine a header-only pause once its body arrives. Count that
        // burst as one failed round, preserving the longest remote deadline.
        if p.remaining(now).is_zero() {
            let cap = (1000u64 << p.attempt).min(60_000);
            let random = fresh()
                .map(|b| u16::from_be_bytes([b[0], b[1]]) as u64)
                .unwrap_or(cap);
            let jitter = Duration::from_millis(cap / 2 + random % (cap / 2 + 1));
            p.local_until = now + jitter;
            p.attempt = (p.attempt + 1).min(6);
        }
        let mut delay = p.local_until.saturating_duration_since(now).max(minimum);
        if reason == Error::Disabled {
            delay = delay.max(Duration::from_secs(3600));
        }
        if delay >= p.remaining(now) {
            p.reason = reason;
            p.since = now;
            p.delay = delay;
            p.daily = daily;
        }
    }

    /// An explicit owner action can release a remote hold. Preserve both the
    /// local retry counter and the remaining jitter, even across a toggle.
    pub(super) fn resume(&self, origin: &str, computer: [u8; 32]) {
        let Ok(mut state) = self.backoff.lock() else {
            return;
        };
        for (key, pause) in state.iter_mut() {
            if key.origin == origin && (key.computer.is_none() || key.computer == Some(computer)) {
                pause.delay = pause.local_until.saturating_duration_since(pause.since);
                pause.daily = false;
            }
        }
    }

    pub(super) fn success(&self, scope: &Scope) {
        if let Ok(mut state) = self.backoff.lock() {
            if state
                .get(scope)
                .is_some_and(|p| p.remaining(Instant::now()).is_zero())
            {
                state.remove(scope);
            }
        }
    }

    pub(super) fn remaining(&self, origin: &str, computer: [u8; 32]) -> Duration {
        let now = Instant::now();
        let Ok(state) = self.backoff.lock() else {
            return Duration::from_secs(60);
        };
        [Some(computer), None]
            .into_iter()
            .filter_map(|computer| {
                state
                    .get(&Scope {
                        origin: origin.into(),
                        computer,
                    })
                    .map(|p| p.remaining(now))
            })
            .max()
            .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::super::{retry_after, Network};
    use super::*;
    fn scope(host: &str, id: u8) -> Scope {
        Scope {
            origin: format!("wss://{host}.example"),
            computer: Some([id; 32]),
        }
    }

    #[test]
    fn retry_after_is_monotonic_and_shared_even_by_fresh_adapters() {
        let first = Rendezvous::default();
        let second = Rendezvous::default();
        let target = scope("target", 1);
        let other = scope("target", 2);
        first.defer(&target, Error::Discovery, retry_after("900").unwrap());
        second.defer(&target, Error::Discovery, Duration::from_secs(10));
        assert_eq!(first.backoff.lock().unwrap()[&target].attempt, 1);
        second.success(&target);
        assert_eq!(second.allowed(&target), Err(Error::Discovery));
        assert!(first.backoff.lock().unwrap()[&target].delay >= Duration::from_secs(900));
        assert!(second.allowed(&other).is_ok());
        first.defer(&target, Error::Disabled, Duration::ZERO);
        let origin = Scope {
            origin: target.origin.clone(),
            computer: None,
        };
        assert!(second.backoff.lock().unwrap()[&origin].delay >= Duration::from_secs(3600));
        assert_eq!(second.allowed(&other), Err(Error::Disabled));
        assert!(second.allowed(&scope("another", 1)).is_ok());
        let a = scope("budget", 1);
        let b = scope("budget", 2);
        let reset = Duration::from_secs(86400);
        first.record(&a, Error::Limit, reset, true);
        second.record(&a, Error::Limit, reset, true);
        assert!(second.allowed(&b).is_ok());
        second.record(&b, Error::Limit, reset, true);
        assert_eq!(first.allowed(&scope("budget", 3)), Err(Error::Limit));
    }

    #[tokio::test(start_paused = true)]
    async fn registration_clears_accumulated_timeouts_and_short_limits_stay_local() {
        let policy = Rendezvous {
            backoff: Default::default(),
        };
        let key = scope("rooms", 1);
        for n in 0..9 {
            policy.registration_timeout(&key.origin, [1; 32]);
            let pause = policy.retry_in(&key.origin, [1; 32]);
            let cap = (1000u64 << n).min(60_000);
            assert!((cap / 2..=cap).contains(&(pause.as_millis() as u64)));
            tokio::time::advance(pause).await;
        }
        policy.success(&key);
        assert!(policy.backoff.lock().unwrap().is_empty());
        policy.defer(&key, Error::Limit, Duration::from_secs(15));
        assert!(policy.retry_in(&key.origin, [2; 32]).is_zero());
        policy.reopened(&key.origin, [1; 32]);
        let local = policy.retry_in(&key.origin, [1; 32]);
        assert!(!local.is_zero() && local <= Duration::from_secs(1));
    }
}
