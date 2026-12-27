//! Check the generation on a disposable control stream before opening the webview.
//! Only the frozen greeting is needed. Never send an application request or a key.

use futures_util::StreamExt;
use octoboard_direct::{Error, Session};
use serde::Deserialize;
use tokio_tungstenite::{
    client_async_with_config,
    tungstenite::{protocol::WebSocketConfig, Message},
};

use super::super::octoboardd::{self, GenerationMismatch};
use super::Failure;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Greeting {
    Hello {
        generation: u32,
        daemon_version: String,
    },
}

fn parse(text: &str, ssh: bool) -> Result<Option<GenerationMismatch>, Failure> {
    let Greeting::Hello {
        generation,
        daemon_version,
    } = serde_json::from_str(text).map_err(|_| Failure::Invalid)?;
    let answer = octoboardd::Answer {
        generation,
        daemon_version,
        owner_key: String::new(),
        // The SSH path checks whether this host can update itself before updating.
        updates_itself: ssh,
    };
    Ok(octoboardd::check_generation(&answer, octoboardd::LOCAL_GENERATION).err())
}

fn socket_failure(error: tokio_tungstenite::tungstenite::Error) -> Failure {
    if let tokio_tungstenite::tungstenite::Error::Io(io) = error {
        if let Some(reason) = io.get_ref().and_then(|e| e.downcast_ref::<Error>()) {
            return (*reason).into();
        }
    }
    Failure::Network
}

pub(super) async fn check(
    session: &dyn Session,
    ssh: bool,
) -> Result<Option<GenerationMismatch>, Failure> {
    tokio::time::timeout(std::time::Duration::from_secs(12), async {
        let stream = octoboard_direct::forward(session.open().await?);
        let config = WebSocketConfig {
            max_frame_size: Some(16384),
            max_message_size: Some(16384),
            ..Default::default()
        };
        let (mut ws, _) =
            client_async_with_config("ws://localhost/ws/control", stream, Some(config))
                .await
                .map_err(socket_failure)?;
        match ws
            .next()
            .await
            .ok_or(Failure::Network)?
            .map_err(socket_failure)?
        {
            Message::Text(text) => parse(&text, ssh),
            _ => Err(Failure::Invalid),
        }
    })
    .await
    .map_err(|_| Failure::Timeout)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_saved_ssh_route_can_offer_an_update_for_an_older_generation() {
        let greeting = |generation| {
            serde_json::json!({"type":"hello","generation":generation,"daemon_version":"0.1.0","extra":1}).to_string()
        };
        let local = octoboardd::LOCAL_GENERATION;
        assert!(parse(&greeting(local), true).unwrap().is_none());
        for ssh in [false, true] {
            let behind = parse(&greeting(local - 1), ssh).unwrap().unwrap();
            assert_eq!(behind.update_offered, ssh);
            assert!(
                !parse(&greeting(local + 1), ssh)
                    .unwrap()
                    .unwrap()
                    .update_offered
            );
        }
        assert!(matches!(parse("{}", true), Err(Failure::Invalid)));
    }
}
