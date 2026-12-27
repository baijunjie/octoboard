//! One-time OAuth defaults for newly installed servers. Later edits, sign-outs and connection
//! checks never schedule discovery again.

use std::sync::Arc;
use std::time::Duration;

use crate::extensions::oauth;
use crate::protocol::{ConnectorServer, ConnectorTransport, ExtensionPackage};
use crate::state::AppState;

use super::{connection_test, connectors, connectors::sign_in::Subject, plugin_servers};

pub(super) fn installed(state: &Arc<AppState>, package: &ExtensionPackage) {
    let schedule = |server: Option<&str>| {
        let version = package.current_version.clone();
        let Some(url) = unchanged(package, server, &version) else {
            return;
        };
        if cfg!(test) && !url.starts_with("http://127.0.0.1:") {
            return;
        }
        let state = state.daemon_state();
        let subject = Subject::new(&package.id, server.map(str::to_owned));
        tokio::spawn(async move {
            if let Err(err) = connection_test::test_with_default(
                &state,
                &subject.id,
                subject.server.as_deref(),
                Some(&version),
            )
            .await
            {
                tracing::debug!("could not check the new server: {err:#}");
            }
        });
    };
    if package.connector.is_some() {
        schedule(None);
    }
    for entry in &package.plugin_servers {
        schedule(Some(&entry.name));
    }
}

pub(super) fn unchanged<'a>(
    package: &'a ExtensionPackage,
    server: Option<&str>,
    version: &str,
) -> Option<&'a str> {
    if !package.enabled || package.current_version != version {
        return None;
    }
    match server {
        None if package.connector_revision == Some(0) => candidate(package.connector.as_ref()?),
        Some(name) => {
            let entry = package
                .plugin_servers
                .iter()
                .find(|entry| entry.name == name)?;
            if package.disabled_servers.contains(&entry.name)
                || entry.revision != 0
                || entry.oauth.is_some()
                || !entry.headers.is_empty()
            {
                return None;
            }
            candidate(entry.definition.as_ref()?)
        }
        None => None,
    }
}

pub(super) fn candidate(server: &ConnectorServer) -> Option<&str> {
    let ConnectorServer::Remote {
        url,
        transport: ConnectorTransport::StreamableHttp,
        oauth: None,
        headers,
    } = server
    else {
        return None;
    };
    // Unresolved templates and URLs carrying credentials must not be sent as anonymous probes.
    if url.contains("${")
        || url.contains('?')
        || url.contains('@')
        || oauth::check_endpoint(url).is_err()
    {
        return None;
    }
    // Even a custom header can be the credential that makes anonymous discovery misleading.
    headers.is_empty().then_some(url)
}

/// Reuse the first connection test’s challenge, so a public server gets only one session.
pub(super) async fn confirm(
    state: &Arc<AppState>,
    subject: Subject,
    url: String,
    version: String,
    challenge: String,
) {
    let state = state.clone();
    let result = tokio::task::spawn_blocking(move || {
        let env = oauth::forwarding_env();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(8);
        let net = oauth::Net {
            env: &env,
            deadline: Some(deadline),
        };
        if state.stop_asked()
            || !oauth::requires_oauth(&net, &url, Some(&challenge))
            || state.stop_asked()
        {
            return Ok(());
        }
        // Revision zero is the creation snapshot. Any edit while discovery ran wins.
        match subject.server {
            Some(name) => plugin_servers::enable_detected(&state, &subject.id, &name, &version),
            None => connectors::enable_detected(&state, &subject.id, url),
        }
    })
    .await;
    if let Err(err) = result.unwrap_or_else(|err| Err(err.into())) {
        tracing::debug!("could not apply the detected OAuth default: {err:#}");
    }
}

#[cfg(test)]
mod tests;
