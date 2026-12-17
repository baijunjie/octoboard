use std::collections::HashMap;

use super::*;

#[test]
fn a_bearer_challenges_parameters_are_read_quoted_or_not() {
    let header = r#"Bearer realm="mcp", resource_metadata="https://a.example/.well-known/oauth-protected-resource/mcp", scope=read"#;
    assert_eq!(
        auth_param(header, "resource_metadata").as_deref(),
        Some("https://a.example/.well-known/oauth-protected-resource/mcp")
    );
    assert_eq!(auth_param(header, "scope").as_deref(), Some("read"));
    assert_eq!(auth_param(header, "error"), None);
}

#[test]
fn only_https_or_a_loopback_address_is_an_endpoint() {
    assert!(check_endpoint("https://a.example/token").is_ok());
    assert!(check_endpoint("http://127.0.0.1:8080/token").is_ok());
    assert!(check_endpoint("http://localhost/token").is_ok());
    assert!(check_endpoint("http://[::1]:9/token").is_ok());
    assert!(check_endpoint("http://a.example/token").is_err());
    assert!(check_endpoint("http://127.0.0.1.evil.example/token").is_err());
    assert!(check_endpoint("ftp://a.example").is_err());
}

#[test]
fn a_servers_canonical_url_drops_its_query_and_trailing_slash() {
    assert_eq!(
        canonical_resource("HTTPS://MCP.Example.com/Path/?x=1#f"),
        "https://mcp.example.com/Path"
    );
    assert_eq!(
        canonical_resource("https://a.example/"),
        "https://a.example"
    );
    assert_eq!(
        origin_and_path("http://127.0.0.1:9/mcp"),
        Some(("http://127.0.0.1:9".to_string(), "/mcp".to_string()))
    );
}

#[test]
fn an_issuer_with_a_path_is_looked_for_where_the_specification_says() {
    assert_eq!(
        authorization_metadata_urls("https://auth.example/tenant"),
        vec![
            "https://auth.example/.well-known/oauth-authorization-server/tenant",
            "https://auth.example/.well-known/openid-configuration/tenant",
            "https://auth.example/tenant/.well-known/openid-configuration",
        ]
    );
    assert_eq!(
        authorization_metadata_urls("https://auth.example"),
        vec![
            "https://auth.example/.well-known/oauth-authorization-server",
            "https://auth.example/.well-known/openid-configuration",
        ]
    );
}

#[test]
fn the_pkce_challenge_is_the_rfc_7636_example() {
    assert_eq!(
        challenge_of("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    );
}

#[test]
fn a_grant_runs_out_a_minute_before_it_says() {
    let grant = Grant {
        access_token: "a".to_string(),
        refresh_token: None,
        expires_at: Some(100_000),
        token_endpoint: "https://a.example/token".to_string(),
        client: Client {
            id: "c".to_string(),
            secret: None,
            secret_in_form: false,
        },
        resource: "https://a.example/mcp".to_string(),
        address: None,
    };
    assert!(!grant.runs_out(100_000 - REFRESH_MARGIN_MILLIS - 1));
    assert!(grant.runs_out(100_000 - REFRESH_MARGIN_MILLIS));
    assert!(!Grant {
        expires_at: None,
        ..grant
    }
    .runs_out(i64::MAX));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn discovery_follows_the_401_to_the_resource_and_authorization_server_metadata() {
    let stand_in = test_server::serve().await;
    let url = stand_in.mcp_url();
    let base = stand_in.base.clone();
    let endpoints = tokio::task::spawn_blocking(move || {
        discover(
            &Net {
                env: &HashMap::new(),
                deadline: None,
            },
            &url,
        )
    })
    .await
    .unwrap()
    .unwrap();
    assert_eq!(
        endpoints.authorization_endpoint,
        format!("{base}/authorize")
    );
    assert_eq!(endpoints.token_endpoint, format!("{base}/token"));
    assert_eq!(
        endpoints.registration_endpoint,
        Some(format!("{base}/register"))
    );
    assert_eq!(endpoints.resource, format!("{base}/mcp"));
    assert_eq!(endpoints.scope.as_deref(), Some("read"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_server_with_no_metadata_is_its_own_authorization_server_at_the_default_paths() {
    // A loopback port that answers nothing it is asked.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    tokio::spawn(async move { axum::serve(listener, axum::Router::new()).await });
    let url = format!("{base}/mcp");
    let endpoints = tokio::task::spawn_blocking(move || {
        discover(
            &Net {
                env: &HashMap::new(),
                deadline: None,
            },
            &url,
        )
    })
    .await
    .unwrap()
    .unwrap();
    assert_eq!(
        endpoints.authorization_endpoint,
        format!("{base}/authorize")
    );
    assert_eq!(
        endpoints.registration_endpoint,
        Some(format!("{base}/register"))
    );
    assert_eq!(endpoints.scope, None);
}

#[tokio::test]
async fn detection_needs_both_a_challenge_and_real_metadata() {
    let public = test_server::serve().await;
    public.seen.lock().unwrap().anonymous = true;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let bare = format!("http://{}/mcp", listener.local_addr().unwrap());
    let app = axum::Router::new().route(
        "/mcp",
        axum::routing::post(|| async {
            (
                axum::http::StatusCode::UNAUTHORIZED,
                [(axum::http::header::WWW_AUTHENTICATE, "Bearer")],
            )
        }),
    );
    tokio::spawn(async move { axum::serve(listener, app).await });
    let url = public.mcp_url();
    tokio::task::spawn_blocking(move || {
        let net = Net {
            env: &HashMap::new(),
            deadline: None,
        };
        let challenge = probe(&net, &url);
        assert!(
            !requires_oauth(&net, &url, challenge.as_deref()),
            "public even though the origin offers OAuth"
        );
        let challenge = probe(&net, &bare);
        assert!(
            !requires_oauth(&net, &bare, challenge.as_deref()),
            "no authorization server metadata"
        );
        assert!(
            discover(&net, &bare).is_ok(),
            "manual sign-in still supports legacy discovery"
        );
    })
    .await
    .unwrap();
    assert_eq!(public.seen.lock().unwrap().mcp_authorizations, [""]);
}
