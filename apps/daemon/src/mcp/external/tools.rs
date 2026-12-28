//! A user's writes follow the window's coordinator requests. There is no fictitious parent
//! session, and fields such as the sender or origin never come from tool arguments.

use anyhow::{bail, ensure, Result};
use serde_json::{json, Map, Value};
use std::sync::Arc;

use super::catalogue;
use crate::authority::Authority;
use crate::coordinator;
use crate::mcp::lookup::required_str;
use crate::mcp::tools::{
    agents, history, project_branches, project_changes, reads, session_branches,
};
use crate::mcp::views;
use crate::protocol::{Event, MessageSegment, RequestBody};
use crate::state::{AppState, Stamp};

pub(super) async fn call(
    state: &Arc<AppState>,
    name: &str,
    mut args: Map<String, Value>,
) -> Result<Value> {
    ensure!(
        catalogue::known_arguments(name, &args),
        "Unknown tool or argument. Check tools/list."
    );
    // Session and agent reads label the default account "default". An explicit null
    // selects it on the control wire, while omission can inherit a project choice.
    if matches!(
        name,
        "open_session" | "switch_session_account" | "list_agent_models"
    ) && args.get("account").and_then(Value::as_str) == Some("default")
    {
        args.insert("account".into(), Value::Null);
    }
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
        "get_workspace" => {
            let publication = state
                .session_publication
                .lock()
                .expect("session publication lock poisoned");
            let mut workspace = state
                .store
                .require_workspace(required_str(&args, "workspace")?)?;
            state
                .field_versions
                .stamp_workspace(&mut workspace, Stamp::Snapshot);
            drop(publication);
            let mut value = views::describe_workspace(&workspace);
            value["hub_session_prompt"] = json!(workspace.hub_session_prompt);
            value["accounts"] = json!(workspace.accounts);
            value["versions"] = json!(workspace.versions);
            return Ok(value);
        }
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
        "get_project" => {
            let publication = state
                .session_publication
                .lock()
                .expect("session publication lock poisoned");
            let mut project = project()?;
            state
                .field_versions
                .stamp_project(&mut project, Stamp::Snapshot);
            drop(publication);
            let mut value = views::describe_project(state, &project)?;
            value["accounts"] = json!(project.accounts);
            value["versions"] = json!(project.versions);
            return Ok(value);
        }
        "get_settings" => {
            let publication = state
                .session_publication
                .lock()
                .expect("session publication lock poisoned");
            let mut settings = state.store.get_settings()?;
            state
                .field_versions
                .stamp_settings(&mut settings, Stamp::Snapshot);
            drop(publication);
            return Ok(json!({"settings":settings}));
        }
        "list_session_requests" => {
            return Ok(json!({"requests": crate::session_request::pending_events(state)}))
        }
        "list_agents" => return agents::list_agents(state, &args).await,
        "list_sessions" => return reads::list_sessions(state, None, &args).await,
        "list_archived_sessions" => return reads::list_archived_sessions(state, None, &args).await,
        "get_session" => return reads::session_details(state, session()?, None, &args).await,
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
            args.insert("type".into(), json!(name));
            serde_json::from_value(Value::Object(args))?
        }
        _ => bail!("Unknown tool"),
    };
    ensure!(
        body.authority() == Authority::Application,
        "This action requires local management access"
    );
    // Once accepted a write must finish even if the HTTP client disconnects midway through it.
    let state = state.clone();
    tokio::spawn(async move {
        match Box::pin(coordinator::handle_for_connector(&state, body)).await {
            Ok(reply) => reply_value(reply.unwrap_or(Event::Ack { id: None })),
            Err(err) => bail!("{}", serde_json::to_string(&Event::from_error(None, &err))?),
        }
    })
    .await?
}

pub(super) fn reply_value(mut reply: Event) -> Result<Value> {
    if let Event::ProjectGitRechecked {
        status: Some(status),
        ..
    } = &mut reply
    {
        status.error = status.error.as_deref().map(views::without_credentials_in);
    }
    Ok(serde_json::to_value(reply)?)
}
