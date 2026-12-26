//! Remote notifications: the push service the daemon was configured with, and the bindings that let
//! it send alerts to a phone through it. See "Push bindings" in `apps/daemon/PROTOCOL.md`.

use serde::Serialize;

/// The push service this daemon sends alerts through, as its own configuration names it
/// (`snapshot.push_service`). A daemon with none, an older one included, sends no `push_service`,
/// and a client then offers no remote notifications and sends none of their requests.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PushService {
    /// The service's `https` origin: scheme, host and any port that is not the default, in
    /// lowercase with no trailing slash.
    pub origin: String,
    /// The bundle ID of the app the service sends to. An app with another one cannot be enrolled.
    pub topic: String,
    /// The APNs environment the service sends to, which has to be the app's own.
    pub environment: PushEnvironment,
}

/// The APNs environment a push service sends to.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PushEnvironment {
    Sandbox,
    Production,
}

/// Where a binding stands with the daemon. A client takes a state it does not know as a binding
/// that may not deliver, and revokes nothing because of it.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PushBindingState {
    /// Created, and not reported as enrolled yet (`update_push_binding`): nothing is sent to it.
    Pending,
    /// Alerts are sent to it.
    Active,
    /// The service refused the phone's token: nothing is sent until a higher generation is
    /// reported.
    NeedsToken,
    /// Its revocation was asked for and the service has not confirmed it. Nothing is sent to it.
    Revoking,
    /// The service confirmed its revocation, which is final.
    Revoked,
    /// The end the daemon was last told of has passed. A report of a later refresh makes it active
    /// again.
    Expired,
    /// The daemon holds no such binding: never created here, or forgotten since.
    Unknown,
}

/// Whether the daemon can send alerts at the moment, whichever the binding.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PushSending {
    Ready,
    /// The service has failed repeatedly, so alerts may be late or missing for now.
    Degraded,
    /// Nothing is sent until the daemon is configured again: none is configured, or the service
    /// refuses this daemon.
    Halted,
}

/// What an alert's occurrence is about now.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PushOccurrenceState {
    /// Its session or task exists, and a wait is still the same wait.
    Current,
    /// Its session exists, and the wait it announced has ended.
    Over,
    /// Its session was archived or deleted, or its task deleted.
    Gone,
    /// The daemon sent no such occurrence to that binding, or no longer keeps it.
    Unknown,
}

/// An occurrence observed over SSH and the opaque tags of bindings assigned to remote delivery.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize)]
pub struct PushObservation {
    pub occurrence: String,
    pub tags: Vec<String>,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::protocol::Event;

    #[test]
    fn a_push_service_travels_as_the_protocol_document_names_it() {
        let service = |environment| PushService {
            origin: "https://push.example.test".to_owned(),
            topic: "dev.example.app".to_owned(),
            environment,
        };
        for (environment, name) in [
            (PushEnvironment::Sandbox, "sandbox"),
            (PushEnvironment::Production, "production"),
        ] {
            assert_eq!(
                serde_json::to_value(service(environment)).unwrap(),
                json!({
                    "origin": "https://push.example.test",
                    "topic": "dev.example.app",
                    "environment": name,
                })
            );
        }
    }

    #[test]
    fn every_state_of_a_binding_has_the_name_the_document_gives_it() {
        use PushBindingState::*;
        for (state, name) in [
            (Pending, "pending"),
            (Active, "active"),
            (NeedsToken, "needs_token"),
            (Revoking, "revoking"),
            (Revoked, "revoked"),
            (Expired, "expired"),
            (Unknown, "unknown"),
        ] {
            assert_eq!(serde_json::to_value(state).unwrap(), name);
        }
        for (sending, name) in [
            (PushSending::Ready, "ready"),
            (PushSending::Degraded, "degraded"),
            (PushSending::Halted, "halted"),
        ] {
            assert_eq!(serde_json::to_value(sending).unwrap(), name);
        }
    }

    #[test]
    fn the_replies_carry_the_request_id_and_every_field() {
        assert_eq!(
            serde_json::to_value(Event::PushBindingCreated {
                id: Some("r".to_owned()),
                binding: "b".to_owned(),
                grant_expires_at: 1_800_000_600_000,
            })
            .unwrap(),
            json!({"type": "push_binding_created", "id": "r", "binding": "b",
                   "grant_expires_at": 1_800_000_600_000_i64})
        );
        assert_eq!(
            serde_json::to_value(Event::PushBinding {
                id: Some("r".to_owned()),
                binding: "b".to_owned(),
                state: PushBindingState::Active,
                sending: PushSending::Ready,
                limited_until: None,
            })
            .unwrap(),
            json!({"type": "push_binding", "id": "r", "binding": "b", "state": "active",
                   "sending": "ready"})
        );
        for (state, name) in [
            (PushOccurrenceState::Current, "current"),
            (PushOccurrenceState::Over, "over"),
        ] {
            assert_eq!(
                serde_json::to_value(Event::PushOccurrence {
                    id: Some("r".to_owned()),
                    binding: "b".to_owned(),
                    occurrence: "o".to_owned(),
                    state,
                    session: Some("s".to_owned()),
                    task: None,
                })
                .unwrap(),
                json!({"type": "push_occurrence", "id": "r", "binding": "b", "occurrence": "o",
                       "state": name, "session": "s", "task": null})
            );
        }
        for (state, name) in [
            (PushOccurrenceState::Gone, "gone"),
            (PushOccurrenceState::Unknown, "unknown"),
        ] {
            assert_eq!(serde_json::to_value(state).unwrap(), name);
        }
    }
}
