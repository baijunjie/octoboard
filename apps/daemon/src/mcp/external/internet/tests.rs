use std::net::{Ipv4Addr, TcpListener};

use serde_json::json;

use super::super::{
    enrollment::{provision, Device, ProfileKind},
    manage, restore,
};
use super::*;
use crate::{
    protocol::{Event, RequestBody},
    test_support::app_state,
};

const HOST: &str = "0123456789abcdef0123456789abcdef.secure.example.test";
const CA: &str = include_str!("../../../../testdata/mcp_profile_test_ca.pem");

fn offline_relay() -> TcpListener {
    TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap()
}

fn stage(state: &AppState, key: [u8; 32], relay: &TcpListener) -> String {
    let relay = format!("wss://localhost:{}", relay.local_addr().unwrap().port());
    let bytes = serde_json::to_vec(&json!({
        "binding": Binding { device_id: [11; 16], public_key:key, hostname:HOST.into(), generation:1 },
        "relay":relay,
        "relay_ca":CA,
        "signer":"127.0.0.1:8443",
        "signer_name":"signer.example.test",
        "signer_ca":CA,
    })).unwrap();
    provision(
        &state.external_mcp.directory,
        &Device::Install {
            mode: ProfileKind::Secure,
        },
        bytes.as_slice(),
        io::sink(),
    )
    .unwrap();
    relay
}

fn internet(reply: Event) -> McpInternetStatus {
    let Event::ExternalMcpStatus {
        internet: Some(status),
        ..
    } = reply
    else {
        panic!("expected the private internet status");
    };
    status
}

async fn current(state: &Arc<AppState>) -> McpInternetStatus {
    internet(
        manage(state, None, RequestBody::GetExternalMcp)
            .await
            .unwrap(),
    )
}

async fn refresh(state: &Arc<AppState>) -> McpInternetStatus {
    internet(
        manage(state, None, RequestBody::RefreshExternalMcpProfiles)
            .await
            .unwrap(),
    )
}

fn enable(audience: &str) -> RequestBody {
    RequestBody::EnableExternalMcpInternet {
        audience: audience.into(),
    }
}

fn grant(audience: &str, name: &str) -> RequestBody {
    RequestBody::IssueExternalMcpInternetToken {
        audience: audience.into(),
        name: name.into(),
    }
}

async fn require_changed(state: &Arc<AppState>, request: RequestBody) {
    let error = manage(state, None, request).await.unwrap_err();
    let reply = serde_json::to_value(Event::from_error(None, &error)).unwrap();
    assert_eq!(reply["code"], "external_mcp_profile_changed", "{reply}");
}

async fn issue(state: &Arc<AppState>, audience: &str, name: &str) -> String {
    let reply = manage(state, None, grant(audience, name)).await.unwrap();
    let Event::ExternalMcpStatus {
        secret: Some(secret),
        issued_token_id: Some(id),
        internet: Some(status),
        ..
    } = reply
    else {
        panic!("expected a one-time grant reply");
    };
    let token = status.tokens.iter().find(|token| token.id == id).unwrap();
    assert_eq!(token.name, name);
    assert_eq!(token.audience.as_deref(), Some(audience));
    secret
}

fn accepted(state: &AppState, audience: &str, token: &str) -> bool {
    state
        .store
        .accept_external_mcp_token(&Sha256::digest(token.as_bytes()), Some(audience), 1000)
        .unwrap()
}

async fn online_fixture(state: &Arc<AppState>, audience: &str) -> CancellationToken {
    tunnel_fixture(state, audience, Status::Online).await.0
}

async fn tunnel_fixture(
    state: &Arc<AppState>,
    audience: &str,
    tunnel_status: Status,
) -> (CancellationToken, watch::Receiver<()>) {
    // Stand in for a device tunnel so the test can control its lifetime
    // while exercising the real management, profile loading and store paths.
    let mut services = state.external_mcp.serving.lock().await;
    let profile = services.profile.approved(audience).unwrap().clone();
    let (status, current) = watch::channel(tunnel_status);
    let (wake, network) = watch::channel(());
    let retry = network.clone();
    let stop = CancellationToken::new();
    let ending = stop.clone();
    let task = tokio::spawn(async move {
        let _channels = (status, network);
        ending.cancelled().await;
    });
    state.store.set_internet_audience(Some(audience)).unwrap();
    services.remote = Some(Running {
        profile,
        audience: audience.into(),
        current,
        wake,
        listener: Listener {
            stop: stop.clone(),
            task,
        },
    });
    (stop, retry)
}

fn assert_live(
    status: &McpInternetStatus,
    audience: &str,
    relay: &str,
    stopped: &CancellationToken,
) {
    assert!(status.enabled);
    assert_eq!(status.state, McpInternetState::Online);
    assert_eq!(
        status.address.as_deref(),
        Some(format!("https://{HOST}/mcp").as_str())
    );
    assert_eq!(status.signing_failed, Some(false));
    assert_eq!(status.audience.as_deref(), Some(audience));
    assert_eq!(status.relay.as_deref(), Some(relay));
    assert!(!stopped.is_cancelled());
}

#[tokio::test]
async fn refreshing_a_running_profile_stages_a_replacement_until_its_exact_confirmation() {
    let (state, dir) = app_state("mcp-refresh-active-profile");
    fs::keep_private_below(&dir).unwrap();
    let mut output = Vec::new();
    provision(
        &state.external_mcp.directory,
        &Device::Prepare,
        &b""[..],
        &mut output,
    )
    .unwrap();
    let key = serde_json::from_slice(&output).unwrap();
    let first = offline_relay();
    let candidate = offline_relay();
    let latest = offline_relay();
    let original = stage(&state, key, &first);
    restore(&state).await;
    manage(&state, None, RequestBody::SetExternalMcp { enabled: true })
        .await
        .unwrap();

    let old = current(&state).await.audience.unwrap();
    let stopped = online_fixture(&state, &old).await;
    let candidate_relay = stage(&state, key, &candidate);
    let refreshed = refresh(&state).await;
    assert_live(&refreshed, &old, &original, &stopped);
    let candidate = refreshed.replacement.unwrap();
    assert_eq!(candidate.relay, candidate_relay);
    assert_ne!(candidate.audience, old);
    assert!(refreshed.profile_unavailable.is_none());

    let old_token = issue(&state, &old, "Still active").await;
    assert!(accepted(&state, &old, &old_token));
    require_changed(&state, grant(&candidate.audience, "Unconfirmed candidate")).await;
    let fresh_relay = stage(&state, key, &latest);
    require_changed(&state, enable(&candidate.audience)).await;
    assert_live(&current(&state).await, &old, &original, &stopped);
    assert!(accepted(&state, &old, &old_token));

    std::fs::remove_file(state.external_mcp.directory.join("secure.json")).unwrap();
    let missing = refresh(&state).await;
    assert_live(&missing, &old, &original, &stopped);
    assert_eq!(missing.profile_unavailable, Some(true));
    assert!(missing.replacement.is_none());

    stage(&state, key, &latest);
    let ready = refresh(&state).await;
    assert_live(&ready, &old, &original, &stopped);
    let destination = ready.replacement.unwrap();
    assert_eq!(destination.relay, fresh_relay);
    let next = destination.audience;
    assert_ne!(next, candidate.audience);
    let switched = internet(manage(&state, None, enable(&next)).await.unwrap());
    assert!(stopped.is_cancelled());
    assert!(switched.enabled);
    assert_eq!(switched.audience.as_deref(), Some(next.as_str()));
    assert!(switched.replacement.is_none());
    assert!(!accepted(&state, &old, &old_token));
    assert!(!accepted(&state, &next, &old_token));
    let new_token = issue(&state, &next, "New destination").await;
    assert!(accepted(&state, &next, &new_token));

    manage(&state, None, RequestBody::DisableExternalMcpInternet)
        .await
        .unwrap();
    assert_eq!(state.store.internet_audience().unwrap(), None);
    restore(&state).await;
    assert!(!current(&state).await.enabled);
    assert!(!accepted(&state, &next, &new_token));
    let local = manage(&state, None, RequestBody::GetExternalMcp)
        .await
        .unwrap();
    assert!(matches!(
        local,
        Event::ExternalMcpStatus {
            enabled: true,
            address: Some(_),
            secret: None,
            issued_token_id: None,
            ..
        }
    ));
    manage(&state, None, RequestBody::SetExternalMcp { enabled: false })
        .await
        .unwrap();
}

#[tokio::test]
async fn restart_restores_the_approved_audience_until_the_master_switch_clears_it() {
    use crate::test_support::app_state_again;

    let (state, mut dir) = app_state("mcp-refresh-restart");
    fs::keep_private_below(&dir).unwrap();
    let mut output = Vec::new();
    provision(
        &state.external_mcp.directory,
        &Device::Prepare,
        &b""[..],
        &mut output,
    )
    .unwrap();
    let key = serde_json::from_slice(&output).unwrap();
    let relay = offline_relay();
    stage(&state, key, &relay);
    let profile = refresh(&state).await;
    assert!(!profile.enabled);
    let audience = profile.audience.unwrap();

    let token = issue(&state, &audience, "Remembered connector").await;
    state.store.set_external_mcp(true, None).unwrap();
    state.store.set_internet_audience(Some(&audience)).unwrap();
    drop(state);

    let restarted = app_state_again(&mut dir);
    restore(&restarted).await;
    let restored = current(&restarted).await;
    assert!(restored.enabled);
    assert_eq!(restored.audience.as_deref(), Some(audience.as_str()));
    assert!(accepted(&restarted, &audience, &token));
    manage(
        &restarted,
        None,
        RequestBody::SetExternalMcp { enabled: false },
    )
    .await
    .unwrap();
    assert_eq!(restarted.store.internet_audience().unwrap(), None);
    drop(restarted);

    let disabled = app_state_again(&mut dir);
    restore(&disabled).await;
    assert!(!current(&disabled).await.enabled);
    assert!(!accepted(&disabled, &audience, &token));
}

fn retry(audience: &str) -> RequestBody {
    RequestBody::RetryExternalMcpInternet {
        audience: audience.into(),
    }
}

fn prepare_fixture(state: &AppState) -> [u8; 32] {
    let mut output = Vec::new();
    provision(
        &state.external_mcp.directory,
        &Device::Prepare,
        &b""[..],
        &mut output,
    )
    .unwrap();
    serde_json::from_slice(&output).unwrap()
}

async fn enable_local(state: &Arc<AppState>) {
    manage(state, None, RequestBody::SetExternalMcp { enabled: true })
        .await
        .unwrap();
}

async fn disable_local(state: &Arc<AppState>) {
    manage(state, None, RequestBody::SetExternalMcp { enabled: false })
        .await
        .unwrap();
}

#[tokio::test]
async fn retry_only_wakes_the_running_approved_destination() {
    let (state, dir) = app_state("mcp-retry-current-profile");
    fs::keep_private_below(&dir).unwrap();
    let key = prepare_fixture(&state);
    let relay = offline_relay();
    let pending = offline_relay();
    stage(&state, key, &relay);

    restore(&state).await;
    enable_local(&state).await;
    let secure = current(&state).await.audience.unwrap();
    let (stopped, wake) = tunnel_fixture(&state, &secure, Status::Backoff).await;
    let token = issue(&state, &secure, "Existing connector").await;
    stage(&state, key, &pending);
    let replacement = refresh(&state).await.replacement.unwrap();
    require_changed(&state, retry(&replacement.audience)).await;
    assert!(!wake.has_changed().unwrap());
    assert!(!stopped.is_cancelled());

    let retried = internet(manage(&state, None, retry(&secure)).await.unwrap());
    assert!(wake.has_changed().unwrap());
    assert!(retried.enabled);
    assert_eq!(retried.audience.as_deref(), Some(secure.as_str()));
    assert_eq!(retried.replacement.unwrap().audience, replacement.audience);
    assert!(!stopped.is_cancelled());
    assert!(accepted(&state, &secure, &token));

    manage(&state, None, enable(&replacement.audience))
        .await
        .unwrap();
    assert!(stopped.is_cancelled());
    let new_wake = state
        .external_mcp
        .serving
        .lock()
        .await
        .remote
        .as_ref()
        .unwrap()
        .wake
        .subscribe();
    require_changed(&state, retry(&secure)).await;
    assert!(!new_wake.has_changed().unwrap());
    assert_eq!(
        state.store.internet_audience().unwrap().as_deref(),
        Some(replacement.audience.as_str())
    );
    assert!(!accepted(&state, &secure, &token));

    manage(&state, None, RequestBody::DisableExternalMcpInternet)
        .await
        .unwrap();
    require_changed(&state, retry(&replacement.audience)).await;
    assert!(state.external_mcp.serving.lock().await.remote.is_none());
    assert_eq!(state.store.internet_audience().unwrap(), None);
    disable_local(&state).await;
}

#[tokio::test]
async fn a_pending_profile_read_does_not_prevent_revocation_or_stopping_the_tunnel() {
    let (state, dir) = app_state("mcp-profile-read-contention");
    fs::keep_private_below(&dir).unwrap();
    let key = prepare_fixture(&state);
    let relay = offline_relay();
    stage(&state, key, &relay);
    restore(&state).await;
    enable_local(&state).await;
    let audience = current(&state).await.audience.unwrap();
    let stopped = online_fixture(&state, &audience).await;
    let token = issue(&state, &audience, "Active client").await;
    let id = current(&state).await.tokens[0].id.clone();
    let (entered, loading) = tokio::sync::oneshot::channel();
    let (release, gated) = tokio::sync::oneshot::channel();
    *state.external_mcp.profile_read_gate.lock().unwrap() = Some((entered, gated));
    let mut enabling = std::pin::pin!(manage(&state, None, enable(&audience)));

    tokio::time::timeout(crate::test_support::PATIENCE, async {
        tokio::select! {
            result = loading => result.expect("enable must reach the profile read gate"),
            result = &mut enabling => panic!("enable returned before loading its profile: {result:?}"),
        }
        require_changed(&state, RequestBody::RefreshExternalMcpProfiles).await;
        require_changed(&state, enable(&audience)).await;
        assert!(!stopped.is_cancelled());
        assert!(accepted(&state, &audience, &token));

        manage(&state, None, RequestBody::RevokeExternalMcpToken { token_id: id }).await.unwrap();
        assert!(!accepted(&state, &audience, &token));
        manage(&state, None, RequestBody::DisableExternalMcpInternet).await.unwrap();
        assert!(stopped.is_cancelled());
        assert!(state.store.internet_audience().unwrap().is_none());

        release.send(()).unwrap();
        let error = enabling.await.unwrap_err();
        let reply = serde_json::to_value(Event::from_error(None, &error)).unwrap();
        assert_eq!(reply["code"], "external_mcp_profile_changed", "{reply}");
    }).await.expect("profile reads must not hold up access revocation");

    assert!(state.external_mcp.serving.lock().await.remote.is_none());
    assert!(!refresh(&state).await.enabled);
    assert!(!accepted(&state, &audience, &token));
    disable_local(&state).await;
}

fn managed_enable(audience: &str) -> RequestBody {
    RequestBody::EnableManagedExternalMcp {
        audience: audience.into(),
    }
}

async fn assert_mcp_unapproved(state: &Arc<AppState>) {
    assert!(state.external_mcp.serving.lock().await.remote.is_none());
    assert_eq!(state.store.internet_audience().unwrap(), None);
}

#[tokio::test]
async fn managed_secure_approval_requires_the_installed_audience_and_does_not_retry_an_active_route(
) {
    let (state, dir) = app_state("mcp-managed-secure-approval");
    fs::keep_private_below(&dir).unwrap();
    let key = prepare_fixture(&state);
    let secure_relay = offline_relay();
    stage(&state, key, &secure_relay);
    enable_local(&state).await;

    let secure = refresh(&state).await.audience.unwrap();
    require_changed(&state, managed_enable("retired-audience")).await;
    assert_mcp_unapproved(&state).await;

    let reply = manage(&state, None, managed_enable(&secure)).await.unwrap();
    assert!(internet(reply).enabled);
    assert_eq!(
        state.store.internet_audience().unwrap().as_deref(),
        Some(secure.as_str())
    );
    let (closed, wake) = {
        let services = state.external_mcp.serving.lock().await;
        let active = services.remote.as_ref().unwrap();
        (active.listener.stop.clone(), active.wake.subscribe())
    };

    require_changed(&state, managed_enable(&secure)).await;
    assert!(!wake.has_changed().unwrap());
    assert!(!closed.is_cancelled());
    assert_eq!(
        current(&state).await.audience.as_deref(),
        Some(secure.as_str())
    );
    assert_eq!(
        state.store.internet_audience().unwrap().as_deref(),
        Some(secure.as_str())
    );
    disable_local(&state).await;
}
