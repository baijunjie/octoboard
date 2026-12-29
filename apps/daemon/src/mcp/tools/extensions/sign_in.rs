//! A browser approval belongs to the answering client. The tool only learns the run and outcome.

use std::sync::Arc;

use anyhow::{bail, Result};
use serde_json::{json, Map, Value};
use tokio::time::timeout;

use super::{
    asked_of, extensions, optional_text, required_str, session_request, AppState, Event,
    ExtensionChange, ExtensionPerform, Session, SessionRequestAction, ANSWER_TIME_LIMIT,
};
use crate::protocol::ConnectorSignInOutcome;

pub(in crate::mcp) async fn sign_in_connector(
    state: &Arc<AppState>,
    caller: &Session,
    arguments: &Map<String, Value>,
) -> Result<Value> {
    let extension = required_str(arguments, "extension")?.to_owned();
    let server = optional_text(arguments, "server")?;
    let package = extensions::sign_in_package(state, &extension, server.as_deref())?;
    let mut asked = asked_of(&package);
    asked.server = server.clone();
    let daemon = state.clone();
    let requester = caller.id.clone();
    let agent = caller.agent;
    let perform = ExtensionPerform::new(move |()| async move {
        let check_target = || -> Result<()> {
            let current = extensions::sign_in_package(&daemon, &extension, server.as_deref())?;
            let revision = |package: &crate::protocol::ExtensionPackage| match &server {
                Some(name) => package
                    .plugin_servers
                    .iter()
                    .find(|entry| entry.name == *name)
                    .map(|entry| entry.revision),
                None => package.connector_revision,
            };
            if current.name != package.name
                || current.current_version != package.current_version
                || revision(&current) != revision(&package)
            {
                let base = revision(&package).unwrap_or_default();
                let latest = revision(&current).unwrap_or_default();
                return Err(match &server {
                    Some(name) => {
                        crate::store::plugin_server_changed(&extension, name, base, latest)
                    }
                    None => crate::store::connector_changed(&extension, base, latest),
                });
            }
            Ok(())
        };
        check_target()?;
        let mut events = daemon.subscribe();
        let Some(page @ Event::ConnectorSignInStarted { run, .. }) =
            extensions::sign_in_connector(&daemon, None, extension.clone(), server.clone(), true)
                .await?
        else {
            bail!("the sign-in did not start")
        };
        // Discovery and client registration can outlast a server edit. Once the listener is
        // registered, later edits cancel that exact run through the ordinary sign-out path.
        if let Err(error) = check_target() {
            let _ = extensions::cancel_connector_sign_in(
                &daemon,
                &extension,
                server.clone(),
                Some(run),
            )
            .await;
            return Err(error);
        }
        let result = json!({"extension": extension, "server": server, "run": run,
            "note": "Waiting for the user in the browser. Wait for the outcome message."});
        let weak = Arc::downgrade(&daemon);
        tokio::spawn(async move {
            let ended = async {
                loop {
                    match events.recv().await {
                        Ok(Event::ConnectorSignInEnded {
                            extension: id,
                            server: name,
                            run: number,
                            outcome,
                            ..
                        }) if id == extension && name == server && number == run => {
                            return Some(outcome)
                        }
                        Ok(Event::ExtensionList {
                            extensions,
                            id: None,
                        }) if !extensions.iter().any(|p| p.id == extension) => {
                            return Some(ConnectorSignInOutcome::Cancelled)
                        }
                        Ok(_) => (),
                        Err(_) => return None,
                    }
                }
            };
            let outcome = timeout(
                extensions::OPEN_BROWSER_WAIT + extensions::SIGN_IN_WAIT,
                ended,
            )
            .await
            .ok()
            .flatten();
            if let Some(state) = weak.upgrade() {
                let note = crate::messaging::texts::connector_sign_in_outcome(
                    run,
                    &extension,
                    server.as_deref(),
                    outcome,
                );
                let message = session_request::outcome_message(agent, "sign_in_connector", &note);
                session_request::tell_the_caller(&state, &requester, message).await;
            }
        });
        Ok((result, Some(Box::new(page))))
    });
    let change = ExtensionChange {
        tool: "sign_in_connector",
        action: SessionRequestAction::SignInConnector,
        asked,
        perform,
    };
    session_request::ask_to_change_extension(state, caller, change, ANSWER_TIME_LIMIT).await
}
