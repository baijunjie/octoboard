use std::collections::BTreeMap;

use crate::coordinator::handle;
use crate::extensions::oauth::test_server;
use crate::protocol::{
    ConnectorOAuth, ConnectorServer, ConnectorSignInState, ConnectorTransport, ConnectorValue,
    Event, ExtensionPackage, RequestBody,
};
use crate::test_support::{app_state, PATIENCE};

fn remote(url: &str) -> ConnectorServer {
    ConnectorServer::Remote {
        url: url.to_string(),
        transport: ConnectorTransport::StreamableHttp,
        headers: BTreeMap::new(),
        oauth: None,
    }
}

#[test]
fn detection_excludes_ineligible_addresses_transports_and_credentials() {
    let url = "https://example.test/mcp";
    assert_eq!(super::candidate(&remote(url)), Some(url));
    for address in [
        "http://example.test/mcp",
        "https://${HOST}/mcp",
        "https://example.test/mcp?api_key=key",
        "https://user:pass@example.test/mcp",
    ] {
        assert!(super::candidate(&remote(address)).is_none(), "{address}");
    }
    for name in ["aUtHoRiZaTiOn", "X-API-Key", "X-Custom"] {
        let mut server = remote(url);
        let ConnectorServer::Remote { headers, .. } = &mut server else {
            unreachable!()
        };
        headers.insert(name.into(), ConnectorValue::Plain { text: "key".into() });
        assert!(super::candidate(&server).is_none(), "{name}");
    }
    let mut server = remote(url);
    let ConnectorServer::Remote { transport, .. } = &mut server else {
        unreachable!()
    };
    *transport = ConnectorTransport::Sse;
    assert!(super::candidate(&server).is_none());
    let mut server = remote(url);
    let ConnectorServer::Remote { oauth, .. } = &mut server else {
        unreachable!()
    };
    *oauth = Some(ConnectorOAuth::default());
    assert!(super::candidate(&server).is_none());
}

/// Wait for the listing that tells clients detection has completed, including the case where
/// the broadcast reached them before the reply to the original request.
async fn detected(
    mut events: tokio::sync::broadcast::Receiver<Event>,
    id: &str,
) -> ExtensionPackage {
    tokio::time::timeout(PATIENCE, async {
        loop {
            if let Event::ExtensionList { extensions, .. } = events.recv().await.unwrap() {
                if let Some(package) = extensions.into_iter().find(|package| {
                    package.id == id
                        && (package.connector_sign_in.is_some()
                            || package
                                .plugin_servers
                                .iter()
                                .any(|server| server.sign_in.is_some()))
                }) {
                    return package;
                }
            }
        }
    })
    .await
    .expect("the new server was offered OAuth")
}

#[tokio::test]
async fn a_new_connector_can_request_detection_without_signing_in() {
    let (state, _dir) = app_state("auto-oauth-connector");
    let stand_in = test_server::serve().await;
    let events = state.subscribe();
    let reply = handle(
        &state,
        None,
        RequestBody::CreateConnector {
            name: "docs".into(),
            description: None,
            server: remote(&stand_in.mcp_url()).into_input(),
            detect_oauth: true,
        },
    )
    .await
    .unwrap();
    let Some(Event::ConnectorCreated { extension, .. }) = reply else {
        panic!("expected connector_created")
    };
    let package = detected(events, &extension.id).await;
    assert_eq!(package.connector_revision, Some(1));
    let sign_in = package.connector_sign_in.unwrap();
    assert_eq!(sign_in.state, ConnectorSignInState::SignedOut);
    assert!(sign_in.waiting_run.is_none());
    let seen = stand_in.seen.lock().unwrap();
    assert_eq!(seen.mcp_authorizations, [""]);
    assert_eq!(seen.registrations, 0);
    assert!(seen.authorization.is_empty());
    assert!(seen.token_requests.is_empty());
}

#[tokio::test]
async fn a_new_plugin_gets_oauth_for_its_protected_server_on_import_or_install() {
    for from_market in [false, true] {
        let (state, dir) = app_state("auto-oauth-plugin");
        let stand_in = test_server::serve().await;
        let market = dir.join("market");
        let plugin = market.join("plugins/kit");
        std::fs::create_dir_all(plugin.join(".claude-plugin")).unwrap();
        std::fs::write(
            plugin.join(".claude-plugin/plugin.json"),
            r#"{"name":"kit","version":"1.0.0"}"#,
        )
        .unwrap();
        std::fs::write(
            plugin.join(".mcp.json"),
            serde_json::json!({"mcpServers": {
                "docs": {"type": "http", "url": stand_in.mcp_url()},
                "other": {"command": "tool"}
            }})
            .to_string(),
        )
        .unwrap();
        let request = if from_market {
            std::fs::create_dir_all(market.join(".claude-plugin")).unwrap();
            std::fs::write(market.join(".claude-plugin/marketplace.json"),
                r#"{"name":"team-tools","owner":{"name":"t"},"plugins":[{"name":"kit","source":"./plugins/kit"}]}"#).unwrap();
            let reply = handle(
                &state,
                None,
                RequestBody::AddExtensionMarketplace {
                    source: market.to_string_lossy().into_owned(),
                    format: None,
                },
            )
            .await
            .unwrap();
            let Some(Event::ExtensionMarketplaceAdded { marketplace, .. }) = reply else {
                panic!("expected marketplace")
            };
            RequestBody::InstallMarketplacePlugin {
                marketplace: marketplace.id,
                plugin: "kit".into(),
            }
        } else {
            RequestBody::ImportExtension {
                path: plugin.to_string_lossy().into_owned(),
            }
        };
        let events = state.subscribe();
        let extension = match handle(&state, None, request).await.unwrap() {
            Some(
                Event::ExtensionInstalled { extension, .. }
                | Event::ExtensionImported { extension, .. },
            ) => extension,
            other => panic!("expected plugin, got {other:?}"),
        };
        let package = detected(events, &extension.id).await;
        let docs = &package.plugin_servers[0];
        assert_eq!(docs.name, "docs");
        assert_eq!(docs.oauth, Some(ConnectorOAuth::default()));
        assert_eq!(
            docs.sign_in.as_ref().unwrap().state,
            ConnectorSignInState::SignedOut
        );
        assert!(package.plugin_servers[1].oauth.is_none());
    }
}

#[tokio::test]
async fn detection_cannot_change_a_disabled_or_edited_connector() {
    let (state, _dir) = app_state("auto-oauth-stale-connector");
    let url = "https://example.test/mcp";
    let reply = handle(
        &state,
        None,
        RequestBody::CreateConnector {
            name: "docs".into(),
            description: None,
            server: remote(url).into_input(),
            detect_oauth: false,
        },
    )
    .await
    .unwrap();
    let Some(Event::ConnectorCreated { extension, .. }) = reply else {
        panic!("expected connector_created")
    };
    let id = extension.id;
    let set_enabled = |enabled| RequestBody::SetExtensionEnabled {
        extension: id.clone(),
        skill: None,
        server: None,
        enabled,
    };
    handle(&state, None, set_enabled(false)).await.unwrap();
    super::connectors::enable_detected(&state, &id, url.into()).unwrap();
    let disabled = state.store.require_extension(&id).unwrap();
    assert!(!disabled.enabled);
    assert_eq!(disabled.connector_revision, Some(0));
    assert_eq!(disabled.connector, Some(remote(url)));

    handle(&state, None, set_enabled(true)).await.unwrap();
    let replacement = remote("https://other.test/mcp");
    handle(
        &state,
        None,
        RequestBody::UpdateConnector {
            extension: id.clone(),
            name: None,
            description: None,
            server: Some(replacement.clone().into_input()),
            base_revision: Some(0),
        },
    )
    .await
    .unwrap();
    let error = super::connectors::enable_detected(&state, &id, url.into()).unwrap_err();
    assert_eq!(
        crate::test_support::code_of(&error),
        crate::protocol::error_code::CONNECTOR_CHANGED
    );
    let edited = state.store.require_extension(&id).unwrap();
    assert_eq!(edited.connector_revision, Some(1));
    assert_eq!(edited.connector, Some(replacement));
}
