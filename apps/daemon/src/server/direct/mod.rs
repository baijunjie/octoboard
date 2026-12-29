//! Bind the Direct host to the daemon's control credentials and application routes.
mod loopback;
pub(crate) mod streams;

use super::access::Admission;
use crate::coordinator::direct::host::{self, Caller};
use crate::state::AppState;
use octoboard_direct::CancellationToken;
use std::{path::PathBuf, sync::Arc};

pub(crate) use host::stop;

pub(crate) fn start(state: &Arc<AppState>, data: PathBuf) {
    host::start(state, data, streams::dispatch);
}

pub(crate) fn control_caller(admission: Admission, gone: CancellationToken) -> Caller {
    // Each commit checks a fresh receiver, even if another task is waiting on the same key.
    Caller::new(admission.principal, gone, move || {
        let mut admission = admission.clone();
        Box::pin(async move { admission.revoked().await })
    })
}
