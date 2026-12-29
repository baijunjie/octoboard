use super::{local_first, LOCAL_TIMEOUT};
use crate::Error;
use std::{
    future::{pending, ready},
    time::Duration,
};
use tokio::time::{sleep, timeout, Instant};

#[tokio::test(start_paused = true)]
async fn a_delayed_local_success_never_starts_public_discovery() {
    let local = async {
        sleep(LOCAL_TIMEOUT / 2).await;
        Ok("local")
    };
    let public = async { panic!("local success must not contact the introduction service") };

    assert_eq!(local_first(local, public).await, Ok("local"));
}

#[tokio::test(start_paused = true)]
async fn a_local_discovery_error_starts_public_discovery_immediately() {
    let start = Instant::now();
    let public = async { Ok(start.elapsed()) };

    assert_eq!(
        local_first(ready(Err(Error::Discovery)), public).await,
        Ok(Duration::ZERO)
    );
}

#[tokio::test(start_paused = true)]
async fn a_stalled_local_attempt_starts_public_discovery_at_the_timeout() {
    let start = Instant::now();
    let public = async { Ok(start.elapsed()) };

    let elapsed = timeout(LOCAL_TIMEOUT * 2, local_first(pending(), public))
        .await
        .expect("public discovery must start after local discovery times out")
        .unwrap();
    assert!(elapsed >= LOCAL_TIMEOUT, "public discovery started early");
}

#[tokio::test(start_paused = true)]
async fn authenticated_local_errors_outweigh_public_reachability_errors() {
    for local in [
        Error::PinMismatch,
        Error::TlsMismatch,
        Error::Identity,
        Error::InvalidProof,
        Error::Incompatible,
    ] {
        for public in [Error::Discovery, Error::Unreachable] {
            assert_eq!(
                local_first::<()>(ready(Err(local)), ready(Err(public))).await,
                Err(local)
            );
        }
    }
}
