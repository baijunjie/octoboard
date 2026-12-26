//! The requests on push bindings (see "Push bindings" in `apps/daemon/PROTOCOL.md`): what
//! [`remote_push`](super::remote_push) answers, as the protocol words it.
//!
//! Where no push service is configured (`AppState::remote_push` is empty) the snapshot names none
//! and each request is answered without anything being created, stored or sent. The service comes
//! from the daemon's configuration alone: no request names one.

use std::sync::Arc;

use anyhow::Result;

use super::remote_push::{BindingState, Environment, RemotePush, Resolved, Sending, Target};
use crate::protocol::{
    error_code, CodedError, Event, PushBindingState, PushEnvironment, PushOccurrenceState,
    PushSending, PushService,
};
use crate::state::AppState;

/// The push service the daemon is configured with, which the snapshot tells every client.
pub(crate) fn service(state: &AppState) -> Option<PushService> {
    let service = state.remote_push.get()?.service();
    Some(PushService {
        origin: service.origin().to_string(),
        topic: service.topic.clone(),
        environment: match service.environment {
            Environment::Sandbox => PushEnvironment::Sandbox,
            Environment::Production => PushEnvironment::Production,
        },
    })
}

/// `create_push_binding`.
pub(super) async fn create_push_binding(
    state: &Arc<AppState>,
    id: Option<String>,
    installation: &str,
) -> Result<Option<Event>> {
    let Some(push) = state.remote_push.get() else {
        return Err(unavailable("no push service is configured"));
    };
    let pairing = push
        .pair(installation)
        .await
        .map_err(|err| match push.pair_delay() {
            Some(ms) => pairing_on_hold(ms).into(),
            None => unavailable(&err.to_string()),
        })?;
    Ok(Some(Event::PushBindingCreated {
        id,
        binding: pairing.binding,
        grant_expires_at: pairing.grant_expires_at,
    }))
}

fn pairing_on_hold(ms: i64) -> CodedError {
    CodedError {
        code: error_code::PUSH_BINDING_UNAVAILABLE,
        message: "pairing on hold".into(),
        params: [(
            "retry_after".into(),
            (ms.saturating_add(999) / 1000).to_string(),
        )]
        .into(),
    }
}

fn unavailable(message: &str) -> anyhow::Error {
    CodedError::raised(error_code::PUSH_BINDING_UNAVAILABLE, message, &[])
}

/// `update_push_binding`.
pub(super) async fn update_push_binding(
    state: &Arc<AppState>,
    id: Option<String>,
    binding: String,
    generation: u32,
    expires_at: i64,
) -> Event {
    let push = state.remote_push.get();
    let known = match push {
        Some(push) => push.report(&binding, generation.into(), expires_at).await,
        None => None,
    };
    if known == Some(BindingState::Pending) {
        if let Some(ms) = push.and_then(|push| push.pair_delay()) {
            return pairing_on_hold(ms).reply(id);
        }
    }
    push_binding(push, id, binding, known)
}

pub(super) fn get_push_binding(state: &AppState, id: Option<String>, binding: String) -> Event {
    let push = state.remote_push.get();
    let known = push.and_then(|push| push.status(&binding).0);
    push_binding(push, id, binding, known)
}

/// `revoke_push_binding`.
pub(super) async fn revoke_push_binding(
    state: &Arc<AppState>,
    id: Option<String>,
    binding: String,
) -> Event {
    let push = state.remote_push.get();
    let known = match push {
        Some(push) => push.unbind(&binding).await,
        None => None,
    };
    push_binding(push, id, binding, known)
}

/// The reply about `binding`, which is at `known`, `None` for one the daemon does not hold.
fn push_binding(
    push: Option<&Arc<RemotePush>>,
    id: Option<String>,
    binding: String,
    known: Option<BindingState>,
) -> Event {
    let sending = push.map_or(Sending::Halted, |push| push.status(&binding).1);
    Event::PushBinding {
        limited_until: push.and_then(|push| push.limited_until(&binding)),
        id,
        binding,
        state: match known {
            Some(BindingState::Pending) => PushBindingState::Pending,
            Some(BindingState::Active) => PushBindingState::Active,
            Some(BindingState::NeedsToken) => PushBindingState::NeedsToken,
            Some(BindingState::Revoking) => PushBindingState::Revoking,
            Some(BindingState::Revoked) => PushBindingState::Revoked,
            Some(BindingState::Expired) => PushBindingState::Expired,
            None => PushBindingState::Unknown,
        },
        sending: match sending {
            Sending::Ready => PushSending::Ready,
            Sending::Degraded { .. } => PushSending::Degraded,
            Sending::Halted => PushSending::Halted,
        },
    }
}

/// `get_push_occurrence`.
pub(super) fn get_push_occurrence(
    state: &Arc<AppState>,
    id: Option<String>,
    binding: String,
    occurrence: String,
) -> Result<Option<Event>> {
    let resolved = match state.remote_push.get() {
        Some(push) => push.resolve(&binding, &occurrence)?,
        None => Resolved::Unknown,
    };
    let (state, target) = match resolved {
        Resolved::Current(target) => (PushOccurrenceState::Current, Some(target)),
        Resolved::Over(target) => (PushOccurrenceState::Over, Some(target)),
        Resolved::Gone => (PushOccurrenceState::Gone, None),
        Resolved::Unknown => (PushOccurrenceState::Unknown, None),
    };
    let (session, task) = match target {
        Some(Target::Session { session }) => (Some(session), None),
        Some(Target::Run { task, .. }) => (None, Some(task)),
        None => (None, None),
    };
    Ok(Some(Event::PushOccurrence {
        id,
        binding,
        occurrence,
        state,
        session,
        task,
    }))
}
