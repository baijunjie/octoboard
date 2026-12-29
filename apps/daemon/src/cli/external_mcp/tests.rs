use super::*;
use crate::cli::{Cli, Command};
use crate::server::test_support::serve_state;
use crate::test_support::{app_state, ClosedPort, TEST_KEY};
use clap::{error::ErrorKind, Parser};

fn parse(args: &[&str]) -> std::result::Result<Cli, clap::Error> {
    Cli::try_parse_from(
        ["octoboardd", "mcp"]
            .into_iter()
            .chain(args.iter().copied()),
    )
}

fn action(args: &[&str]) -> Action {
    let Some(Command::Mcp {
        action: Some(action),
        bridge: None,
    }) = parse(args).unwrap().command
    else {
        panic!("expected an MCP management command");
    };
    action
}

#[test]
fn help_lists_management_commands() {
    let help = match parse(&["--help"]) {
        Err(error) => error,
        _ => panic!("help must end the command"),
    };
    assert_eq!(help.kind(), ErrorKind::DisplayHelp);
    for name in ["on", "off", "status", "token"] {
        assert!(help.to_string().split_whitespace().any(|word| word == name));
    }

    let help = match parse(&["token", "--help"]) {
        Err(error) => error,
        _ => panic!("help must end the command"),
    };
    assert_eq!(help.kind(), ErrorKind::DisplayHelp);
    for name in ["create", "list", "revoke"] {
        assert!(help.to_string().split_whitespace().any(|word| word == name));
    }
}

#[test]
fn rejects_partial_bridge_arguments_and_mixed_modes() {
    for args in [
        &[][..],
        &["--session", "s"],
        &["--worker"],
        &[
            "--session",
            "s",
            "--kind",
            "hub",
            "--port",
            "1",
            "--key-file",
            "/k",
        ],
        &["--session", "s", "status"],
        &["status", "--key-file", "/k"],
        &["token", "create"],
        &["token", "revoke"],
    ] {
        assert!(parse(args).is_err(), "{args:?} must be refused");
    }
}

async fn invoke(port: u16, args: &[&str]) -> Result<String> {
    let action = action(args);
    tokio::task::spawn_blocking(move || {
        let response = request(port, TEST_KEY, &action)?;
        let mut stdout = Vec::new();
        report(&action, &response, &mut stdout)?;
        Ok(String::from_utf8(stdout)?)
    })
    .await
    .unwrap()
}

fn listener_url(output: &str) -> &str {
    output
        .split_whitespace()
        .find(|word| word.starts_with("http://127.0.0.1:") && word.ends_with("/mcp"))
        .expect("the assigned loopback MCP URL")
}

#[tokio::test]
async fn mcp_commands_manage_the_running_daemons_listener_and_tokens() {
    let (state, _dir) = app_state("cli-mcp");
    let reserved = ClosedPort::new();
    state
        .store
        .set_external_mcp(false, Some(reserved.port()))
        .unwrap();
    let port = serve_state(state).await;
    assert!(invoke(port, &["status"]).await.unwrap().contains("off"));

    for invalid_name in ["   ", &"名".repeat(101)] {
        let error = invoke(port, &["token", "create", invalid_name])
            .await
            .unwrap_err();
        assert!(error.to_string().contains("name"));
    }

    let issued = invoke(port, &["token", "create", "Build assistant"])
        .await
        .unwrap();
    let secret = issued.trim_end();
    let hex = secret.strip_prefix("obmcp_").expect("the token");
    assert_eq!(hex.len(), 64);
    assert!(hex
        .bytes()
        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)));
    assert_eq!(issued.lines().count(), 1);

    let listing = invoke(port, &["token", "list"]).await.unwrap();
    assert!(listing.contains("Build assistant"));
    assert!(!listing.contains(secret));
    let id = listing.split_whitespace().next().unwrap();

    let enabled = invoke(port, &["on"]).await.unwrap();
    let address = listener_url(&enabled);
    assert_eq!(address, format!("http://127.0.0.1:{}/mcp", reserved.port()));
    assert_eq!(
        listener_url(&invoke(port, &["status"]).await.unwrap()),
        address
    );
    assert!(!enabled.contains(secret));

    assert!(invoke(port, &["off"]).await.unwrap().contains("off"));
    assert!(crate::test_support::closed_port::let_go(reserved.port()));
    assert_eq!(invoke(port, &["token", "list"]).await.unwrap(), listing);
    let error = invoke(port, &["token", "revoke", "unknown-id"])
        .await
        .unwrap_err();
    assert!(error.to_string().contains("token list"));
    assert_eq!(invoke(port, &["token", "list"]).await.unwrap(), listing);

    let revoked = invoke(port, &["token", "revoke", id]).await.unwrap();
    assert!(!revoked.contains(secret));
    assert!(!invoke(port, &["token", "list"]).await.unwrap().contains(id));
    let reenabled = invoke(port, &["on"]).await.unwrap();
    assert_eq!(listener_url(&reenabled), address);
    invoke(port, &["off"]).await.unwrap();
}

#[tokio::test]
async fn an_occupied_mcp_port_is_reported_when_enabling_and_reading_status() {
    let (state, _dir) = app_state("cli-mcp-port-taken");
    let reserved = ClosedPort::new();
    let occupied = std::net::TcpListener::bind(("127.0.0.1", reserved.port())).unwrap();
    state
        .store
        .set_external_mcp(false, Some(reserved.port()))
        .unwrap();
    let port = serve_state(state).await;

    for command in ["on", "status"] {
        let error = invoke(port, &[command]).await.unwrap_err().to_string();
        assert!(error.contains(&reserved.port().to_string()));
        assert!(!error.contains("http://"));
    }

    drop(occupied);
    assert!(crate::test_support::closed_port::let_go(reserved.port()));
    let recovered = invoke(port, &["on"]).await.unwrap();
    assert_eq!(
        listener_url(&recovered),
        format!("http://127.0.0.1:{}/mcp", reserved.port())
    );
    invoke(port, &["off"]).await.unwrap();
}

#[tokio::test]
async fn the_control_key_is_required_and_is_not_exposed_when_refused() {
    let (state, _dir) = app_state("cli-mcp-bad-key");
    let port = serve_state(state).await;
    let error = tokio::task::spawn_blocking(move || {
        let key = "7".repeat(64);
        let error = request(port, &key, &action(&["on"]))
            .unwrap_err()
            .to_string();
        assert!(!error.contains(&key));
        error
    })
    .await
    .unwrap();
    assert!(error.contains("refused"));
    assert!(invoke(port, &["status"]).await.unwrap().contains("off"));
}
