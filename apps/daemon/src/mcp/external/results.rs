//! What the tools answer with. No control event, request id or wire name reaches the caller: a read
//! answers what it read, a change `status: done` with what it made or changed, described as the
//! matching read describes it.

use std::sync::Arc;

use anyhow::{anyhow, Result};
use serde_json::{json, Map, Value};

use super::{pending, tools};
use crate::coordinator::{self, memory};
use crate::mcp::views::without_credentials_in;
use crate::protocol::{Event, MemoryScope, RequestBody};
use crate::state::AppState;

/// What a request acts on, read before it is carried out, so that its answer can tell what became
/// of it.
pub(super) enum Effect {
    /// Nothing changes: the answer is what was read.
    Read,
    Session(String),
    /// The workspace of the id, or the one the request makes.
    Workspace(Option<String>),
    /// The project of the id, or the ones the request adds.
    Project(Option<String>),
    Task(String),
    Memory(MemoryScope),
    Extension(String),
    Settings,
    /// Gone once done: the name it goes by and its id.
    Removed(&'static str, String),
    /// Only the reply can tell.
    Reply,
}

impl Effect {
    pub(super) fn of(state: &Arc<AppState>, body: &RequestBody) -> Result<Self> {
        use RequestBody as Body;
        Ok(match body {
            Body::GetExtensionRules { .. }
            | Body::ListExtensions
            | Body::ListExtensionFiles { .. }
            | Body::ReadExtensionFile { .. }
            | Body::ListExtensionMarketplaces
            | Body::ListMarketplacePlugins { .. }
            | Body::ListMemories { .. }
            | Body::ReadMemory { .. }
            | Body::ListScheduledTasks
            | Body::ListScheduledTaskRuns { .. }
            | Body::ListPages { .. }
            | Body::ListAgentModels { .. }
            | Body::InspectSessionBranches { .. }
            | Body::InspectProjectRemoval { .. } => Self::Read,
            Body::ResumeSession { session, .. }
            | Body::InterruptSession { session }
            | Body::ArchiveSession { session, .. }
            | Body::RenameSession { session, .. }
            | Body::SetSessionPinned { session, .. }
            | Body::SetSessionLocked { session, .. }
            | Body::SetSessionModel { session, .. }
            | Body::SwitchSessionAccount { session, .. }
            | Body::ReleaseSession { session }
            | Body::BindSession { session, .. }
            | Body::SendMessage { session, .. }
            | Body::AnswerInteraction { session, .. } => Self::Session(session.clone()),
            Body::SubmitQuestionSet { question_set, .. } => state
                .store
                .question_set(question_set)?
                .map_or(Self::Reply, |set| Self::Session(set.session_id)),
            Body::DeleteSession { session, .. } => Self::Removed("session", session.clone()),
            Body::CreateWorkspace { .. } => Self::Workspace(None),
            Body::UpdateWorkspace { workspace, .. } => Self::Workspace(Some(workspace.clone())),
            Body::DeleteWorkspace { workspace } => Self::Removed("workspace", workspace.clone()),
            Body::AddProject { .. } => Self::Project(None),
            Body::UpdateProject { project, .. } | Body::RefreshProjectGitStatus { project } => {
                Self::Project(Some(project.clone()))
            }
            Body::DeleteProject { project, .. } => Self::Removed("project", project.clone()),
            Body::UpdateSettings { .. } => Self::Settings,
            Body::RunScheduledTask { task } => Self::Task(task.clone()),
            Body::DeleteScheduledTask { task } => Self::Removed("task", task.clone()),
            Body::SaveMemory {
                workspace, project, ..
            } => Self::Memory(memory::requests::scope(
                state,
                workspace.clone(),
                project.clone(),
            )?),
            Body::DeleteMemory { memory, .. } => Self::Removed("memory", memory.clone()),
            Body::UpdateConnector { extension, .. }
            | Body::SetExtensionAutoUpdate { extension, .. }
            | Body::SetExtensionEnabled { extension, .. }
            | Body::UpdatePluginServer { extension, .. }
            | Body::ConfirmConnectorSignInOpen { extension, .. } => {
                Self::Extension(extension.clone())
            }
            Body::DeleteExtension { extension } => Self::Removed("extension", extension.clone()),
            Body::RemoveExtensionMarketplace { marketplace } => {
                Self::Removed("marketplace", marketplace.clone())
            }
            _ => Self::Reply,
        })
    }
}

/// The answer to a request: its `reply`, the ids `made` by one the reply does not tell of, and
/// what it acted on.
pub(super) async fn answer(
    state: &Arc<AppState>,
    effect: Effect,
    reply: Option<Event>,
    made: Vec<String>,
) -> Result<Value> {
    if let Effect::Read = effect {
        let reply = reply.ok_or_else(|| anyhow!("the read gave no answer"))?;
        return Ok(Value::Object(named(reply)?));
    }
    let mut done = match reply {
        Some(Event::SessionOpened { session, .. }) => {
            object("session", session_entry(state, &session.id).await)
        }
        Some(Event::SessionModelSet {
            session,
            outcome,
            continued,
            ..
        }) => {
            let mut done = object("session", session_entry(state, &session).await);
            done.insert("outcome".to_owned(), json!(outcome));
            if let Some(continued) = continued {
                done.insert("continued".to_owned(), json!(continued));
            }
            done
        }
        // The project's own description holds its git status.
        Some(Event::ProjectGitRechecked { .. }) | Some(Event::Ack { .. }) | None => {
            changed(state, effect, made).await
        }
        Some(reply) => named(reply)?,
    };
    done.insert("status".to_owned(), json!("done"));
    Ok(Value::Object(done))
}

/// The answer to a change of the session `id` made without a control request.
pub(super) async fn session_done(state: &Arc<AppState>, id: &str) -> Value {
    let mut done = object("session", session_entry(state, id).await);
    done.insert("status".to_owned(), json!("done"));
    Value::Object(done)
}

fn object(name: &str, value: Value) -> Map<String, Value> {
    Map::from_iter([(name.to_owned(), value)])
}

/// The change stands whether or not its object can be described, so a failure to describe it
/// leaves the id alone rather than failing the call.
fn or_id(name: &str, id: &str, described: Result<Value>) -> Value {
    described.unwrap_or_else(|err| {
        tracing::warn!(%err, "describing what an external call changed failed");
        Value::Object(object(name, json!(id)))
    })
}

async fn session_entry(state: &Arc<AppState>, id: &str) -> Value {
    or_id("session", id, pending::listed_session(state, id).await)
}

/// What a change with nothing to say in its reply made or changed.
async fn changed(state: &Arc<AppState>, effect: Effect, made: Vec<String>) -> Map<String, Value> {
    match effect {
        Effect::Session(id) => object("session", session_entry(state, &id).await),
        Effect::Workspace(id) => {
            let id = id.or_else(|| made.into_iter().next()).unwrap_or_default();
            let view = tools::workspace_view(state, &id);
            object("workspace", or_id("workspace", &id, view))
        }
        Effect::Project(Some(id)) => {
            let view = tools::project_view(state, &id);
            object("project", or_id("project", &id, view))
        }
        Effect::Project(None) => {
            let added = made
                .iter()
                .map(|id| or_id("project", id, tools::project_view(state, id)))
                .collect::<Vec<_>>();
            object("projects", json!(added))
        }
        Effect::Task(id) => {
            let request = RequestBody::ListScheduledTasks;
            let task = listed(state, request, "tasks", "task", &id).await;
            object("task", or_id("task", &id, task))
        }
        Effect::Extension(id) => {
            let request = RequestBody::ListExtensions;
            let extension = listed(state, request, "extensions", "extension", &id).await;
            object("extension", or_id("extension", &id, extension))
        }
        Effect::Memory(scope) => {
            let id = made.into_iter().next().unwrap_or_default();
            let entry = state
                .store
                .get_memory(&scope, &id)
                .map_err(anyhow::Error::from)
                .and_then(|entry| entry.ok_or_else(|| anyhow!("the entry is gone")))
                .and_then(|entry| named(Event::MemoryContent { id: None, entry }));
            let entry = entry.map(|mut entry| entry.remove("memory").unwrap_or_default());
            object("memory", or_id("memory", &id, entry))
        }
        Effect::Settings => match tools::settings_view(state) {
            Ok(Value::Object(view)) => view,
            _ => Map::new(),
        },
        Effect::Removed(name, id) => object(name, json!(id)),
        Effect::Read | Effect::Reply => Map::new(),
    }
}

/// The entry of `collection` that the read `request` names `id` under `name`.
async fn listed(
    state: &Arc<AppState>,
    request: RequestBody,
    collection: &str,
    name: &str,
    id: &str,
) -> Result<Value> {
    let reply = Box::pin(coordinator::handle_for_connector(state, request))
        .await?
        .ok_or_else(|| anyhow!("the read gave no answer"))?;
    let mut reply = named(reply)?;
    let Some(Value::Array(entries)) = reply.remove(collection) else {
        return Err(anyhow!("the read gave no {collection}"));
    };
    entries
        .into_iter()
        .find(|entry| entry[name] == id)
        .ok_or_else(|| anyhow!("{name} {id} is not listed"))
}

const TASK: &[(&str, &str)] = &[
    ("id", "task"),
    ("workspace_id", "workspace"),
    ("project_id", "project"),
];
const MEMORY: &[(&str, &str)] = &[("id", "memory"), ("creator_session_id", "creator_session")];
const EXTENSION: &[(&str, &str)] = &[("id", "extension")];
const MARKETPLACE: &[(&str, &str)] = &[("id", "marketplace")];

/// The public names of the fields of the records a reply holds, by the key holding them.
const RECORDS: &[(&str, &[(&str, &str)])] = &[
    ("task", TASK),
    ("tasks", TASK),
    ("runs", &[("id", "run"), ("task_id", "task")]),
    ("outcome", &[("session_id", "session")]),
    ("pages", &[("id", "page"), ("session_id", "session")]),
    ("memories", MEMORY),
    ("entry", MEMORY),
    (
        "scope",
        &[("workspace_id", "workspace"), ("host_id", "host")],
    ),
    ("extension", EXTENSION),
    ("extensions", EXTENSION),
    ("marketplace", MARKETPLACE),
    ("marketplaces", MARKETPLACE),
    ("models", &[("id", "model")]),
    ("processes", &[("id", "process"), ("session_id", "session")]),
];

/// Gives the record, or each record of the list, the public names `names`.
fn rename(value: &mut Value, names: &[(&str, &str)]) {
    match value {
        Value::Array(entries) => {
            for entry in entries {
                rename(entry, names);
            }
        }
        Value::Object(fields) => {
            for &(wire, public) in names {
                if let Some(value) = fields.remove(wire) {
                    fields.insert(public.to_owned(), value);
                }
            }
            // A run's outcome and a memory entry's scope are records of their own.
            for (key, value) in fields {
                if matches!(key.as_str(), "outcome" | "scope") {
                    rename_record(key, value);
                }
            }
        }
        _ => {}
    }
}

fn rename_record(key: &str, value: &mut Value) {
    if let Some((_, names)) = RECORDS.iter().find(|(record, _)| *record == key) {
        rename(value, names);
    }
}

/// A control event's content as the caller reads it.
pub(super) fn named(event: Event) -> Result<Map<String, Value>> {
    let Value::Object(mut fields) = serde_json::to_value(event)? else {
        return Err(anyhow!("an event is an object"));
    };
    fields.remove("type");
    fields.remove("id");
    // The confirmation a removal asks for supplies it.
    fields.remove("inspection");
    if let Some(session) = fields.remove("session_id") {
        fields.insert("session".to_owned(), session);
    }
    for (key, value) in &mut fields {
        rename_record(key, value);
    }
    if let Some(entry) = fields.remove("entry") {
        fields.insert("memory".to_owned(), entry);
    }
    Ok(fields)
}

/// `result` without the credential of any URL it names as a `source`, which is stored, and sent to
/// the application's clients, as it was given.
pub(super) fn masked(mut result: Value) -> Value {
    mask_sources(&mut result);
    result
}

fn mask_sources(value: &mut Value) {
    match value {
        Value::Array(entries) => entries.iter_mut().for_each(mask_sources),
        Value::Object(fields) => {
            for (key, value) in fields {
                match value {
                    Value::String(_) if key == "source" => mask_text(value),
                    _ => mask_sources(value),
                }
            }
        }
        _ => {}
    }
}

/// Removes the credential of any URL in any string `value` holds.
pub(super) fn mask_text(value: &mut Value) {
    match value {
        Value::String(text) => *text = without_credentials_in(text),
        Value::Array(entries) => entries.iter_mut().for_each(mask_text),
        Value::Object(fields) => fields.values_mut().for_each(mask_text),
        _ => {}
    }
}
