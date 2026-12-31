//! A user's writes follow the window's coordinator requests. There is no fictitious parent
//! session, and fields such as the sender or origin never come from tool arguments.

use anyhow::{anyhow, bail, ensure, Result};
use serde_json::{json, Map, Value};
use std::sync::Arc;

use super::{catalogue, confirmations, pending, results};
use crate::authority::Authority;
use crate::coordinator;
use crate::mcp::lookup::required_str;
use crate::mcp::tools::{
    agents, history, project_branches, project_changes, reads, session_branches,
};
use crate::mcp::views;
use crate::protocol::{error_code, Event, MessageSegment, RequestBody, Workspace};
use crate::state::{AppState, Stamp};

/// Carries out a tool call. A refusal is `{"error": {"code", "message", "params"}}`, `code` left
/// out where there is none.
pub(super) async fn call(
    state: &Arc<AppState>,
    name: &str,
    args: Map<String, Value>,
) -> Result<Value> {
    dispatch(state, name, args)
        .await
        .map(results::masked)
        .map_err(told)
}

async fn dispatch(state: &Arc<AppState>, name: &str, args: Map<String, Value>) -> Result<Value> {
    catalogue::check_arguments(name, &args)?;
    let session = || state.session_record(required_str(&args, "session")?);
    let project = || -> Result<_> {
        Ok(state
            .store
            .require_project(required_str(&args, "project")?)?)
    };
    let body = match name {
        "list_workspaces" => {
            let entries = state
                .store
                .list_workspaces()?
                .into_iter()
                .map(|w| json!({"workspace":w.id,"name":w.name}))
                .collect::<Vec<_>>();
            return Ok(json!({"workspaces":entries}));
        }
        "get_workspace" => return workspace_view(state, required_str(&args, "workspace")?),
        "list_projects" => {
            let workspace = args
                .get("workspace")
                .map(|_| required_str(&args, "workspace"))
                .transpose()?;
            let entries = state.store.list_projects()?.into_iter()
                .filter(|p| workspace.is_none_or(|id| p.workspace_id == id))
                .map(|p| json!({"project":p.id,"workspace":p.workspace_id,"name":p.name,"description":p.description,"path":p.path}))
                .collect::<Vec<_>>();
            return Ok(json!({"projects":entries}));
        }
        "get_project" => return project_view(state, required_str(&args, "project")?),
        "get_settings" => return settings_view(state),
        "list_pending_actions" => return pending::read(state, &args).await,
        "answer_pending_action" => {
            // Taking a decision and carrying it out belong together, whatever becomes of the call.
            let state = state.clone();
            return tokio::spawn(async move { Box::pin(pending::answer(&state, &args)).await })
                .await?;
        }
        "list_agents" => return agents::list_agents(state, &args).await,
        "list_sessions" => return pending::list_sessions(state, &args).await,
        "list_archived_sessions" => return reads::list_archived_sessions(state, None, &args).await,
        "get_session" => {
            let mut watch = pending::Watch::new(state);
            return reads::session_details(state, session()?, None, &args, Some(&mut watch)).await;
        }
        "read_session_history" => return history::for_session(state, session()?, &args).await,
        "list_session_branches" => return session_branches::for_session(state, session()?).await,
        "list_project_branches" => {
            return project_branches::list_project_branches_in(state, project()?, &args).await
        }
        "list_project_changes" => {
            return project_changes::list_project_changes_in(state, project()?, &args).await
        }
        "read_project_diff" => {
            return project_changes::read_project_diff_in(
                state,
                project()?,
                &args,
                "list_project_changes",
            )
            .await
        }
        "send_message" => RequestBody::SendMessage {
            session: required_str(&args, "session")?.to_owned(),
            segments: vec![MessageSegment::Text {
                text: args
                    .get("text")
                    .and_then(Value::as_str)
                    .ok_or_else(|| anyhow::anyhow!("text is required"))?
                    .to_owned(),
            }],
        },
        name if catalogue::control(name) => {
            if let Some(asked) = Box::pin(confirmations::ask_first(state, name, &args)).await? {
                return Ok(asked);
            }
            body(name, &args)?
        }
        _ => bail!("Unknown tool `{name}`"),
    };
    perform(state, body).await
}

/// The control request a tool's arguments make.
pub(super) fn body(name: &str, arguments: &Map<String, Value>) -> Result<RequestBody> {
    let mut wire = catalogue::wire_arguments(name, arguments);
    wire.insert("type".into(), json!(name));
    serde_json::from_value(Value::Object(wire)).map_err(|err| {
        // The reader names the wire's fields, which the caller does not know.
        let mut message = err.to_string();
        for &(field, public) in catalogue::renames(name) {
            message = message.replace(&format!("`{field}`"), &format!("`{public}`"));
        }
        anyhow!(message)
    })
}

/// A refusal as the caller reads it.
fn told(err: anyhow::Error) -> anyhow::Error {
    let mut error = match serde_json::to_value(Event::from_error(None, &err)) {
        Ok(Value::Object(event)) => event,
        Ok(_) => return err,
        Err(err) => return err.into(),
    };
    // A failure nobody gave a code carries the general one, with its message again in `params`.
    let uncoded = error.get("code") == Some(&json!(error_code::INTERNAL_ERROR));
    error.retain(|key, value| match key.as_str() {
        "message" => true,
        "code" | "params" => !uncoded && !value.is_null(),
        _ => false,
    });
    error.values_mut().for_each(results::mask_text);
    anyhow!(json!({ "error": error }))
}

/// Carries out a request as the user, past any confirmation.
pub(super) async fn perform(state: &Arc<AppState>, body: RequestBody) -> Result<Value> {
    ensure!(
        body.authority() == Authority::Application,
        "This action requires local management access"
    );
    let effect = results::Effect::of(state, &body)?;
    // Once accepted a write must finish even if the HTTP client disconnects midway through it.
    let state = state.clone();
    tokio::spawn(async move {
        let (reply, made) =
            Box::pin(coordinator::handle_naming_for_connector(&state, body)).await?;
        results::answer(&state, effect, reply, made).await
    })
    .await?
}

pub(super) fn workspace_view(state: &AppState, id: &str) -> Result<Value> {
    let publication = state
        .session_publication
        .lock()
        .expect("session publication lock poisoned");
    let mut workspace: Workspace = state.store.require_workspace(id)?;
    state
        .field_versions
        .stamp_workspace(&mut workspace, Stamp::Snapshot);
    drop(publication);
    let mut value = views::describe_workspace(&workspace);
    value["hub_session_prompt"] = json!(workspace.hub_session_prompt);
    value["accounts"] = json!(workspace.accounts);
    value["versions"] = json!(workspace.versions);
    Ok(value)
}

pub(super) fn project_view(state: &Arc<AppState>, id: &str) -> Result<Value> {
    let publication = state
        .session_publication
        .lock()
        .expect("session publication lock poisoned");
    let mut project = state.store.require_project(id)?;
    state
        .field_versions
        .stamp_project(&mut project, Stamp::Snapshot);
    drop(publication);
    let mut value = views::describe_project(state, &project)?;
    value["accounts"] = json!(project.accounts);
    value["versions"] = json!(project.versions);
    Ok(value)
}

pub(super) fn settings_view(state: &AppState) -> Result<Value> {
    let publication = state
        .session_publication
        .lock()
        .expect("session publication lock poisoned");
    let mut settings = state.store.get_settings()?;
    state
        .field_versions
        .stamp_settings(&mut settings, Stamp::Snapshot);
    drop(publication);
    Ok(json!({"settings":settings}))
}
