//! The tools of the Octoboard MCP server, one module per family: the ones that read, the ones that
//! start, message, archive and transfer sessions, the settings and project tools, and the
//! requests to the user; `relaunch` is no family but the result wording the relaunching tools
//! share. Each tool runs against the real state with the caller already resolved by
//! [`super::dispatch`].

pub(super) mod account_switch;
pub(super) mod agents;
pub(super) mod archive;
pub(super) mod bindings;
pub(super) mod claim_branches;
pub(super) mod extensions;
pub(super) mod handoff;
pub(super) mod history;
mod local_images;
pub(super) mod memory;
pub(super) mod messaging;
pub(super) mod models;
pub(super) mod pages;
pub(super) mod project_branches;
pub(super) mod project_browse;
pub(super) mod project_changes;
pub(super) mod questions;
pub(super) mod reads;
pub(super) mod relaunch;
pub(super) mod resume_request;
pub(super) mod scheduled_tasks;
pub(super) mod session_branches;
pub(super) mod session_model;
pub(super) mod sessions;
pub(super) mod settings;
pub(super) mod transfer;

/// What a tool whose future is large returns: its future boxed in a function of its own. The tools
/// that write scheduled tasks, `switch_session_account`, `set_session_model` and `handoff_session`
/// return it. `dispatch` holds a temporary for each tool it can call, so its future is as large as
/// its largest tool's: in a debug build, about 59 KB with those tools unboxed and about 11 KB with
/// them boxed. `call` boxes `dispatch` in turn, so the futures of its callers stay small whatever
/// the tools hold.
pub(super) type CallFuture<'a> = std::pin::Pin<
    Box<dyn std::future::Future<Output = anyhow::Result<serde_json::Value>> + Send + 'a>,
>;
