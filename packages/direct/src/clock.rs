//! Monotonic elapsed time including suspend. Tokio timers alone may stop while
//! the host sleeps. Recheck on every wake, including readiness from the socket.
#[cfg(not(test))]
pub use boot_time::Instant;
#[cfg(test)]
pub use tokio::time::Instant;

use std::{
    future::{poll_fn, Future},
    task::Poll,
    time::Duration,
};

pub async fn sleep_until(deadline: Instant) {
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return;
        }
        let interval = if remaining > Duration::from_secs(5) {
            Duration::from_secs(5)
        } else {
            Duration::from_millis(500)
        };
        let mut tick = std::pin::pin!(tokio::time::sleep(remaining.min(interval)));
        poll_fn(|cx| {
            if Instant::now() >= deadline {
                Poll::Ready(())
            } else {
                tick.as_mut().poll(cx)
            }
        })
        .await;
    }
}
