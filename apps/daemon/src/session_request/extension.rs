//! The request a hub session makes with an extension library tool that writes (adding or
//! removing a marketplace, installing, importing, updating or deleting a package, turning its
//! automatic updates or the package itself on or off, setting its rules, creating or changing a
//! connector) while the user has not
//! chosen to have extension changes approved without asking: the same wait, hand and answer as a
//! request for a session (see `super`), with the tool's own operation to approve, handed over as a
//! [`ExtensionPerform`] and run once on an approval. The dialog is told what the call asks for ([`ExtensionAsked`]); it has
//! nothing for the user to edit. With the setting on, the operation runs at once through
//! `change::run_replacing`.

use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use serde_json::Value;

use crate::protocol::{ExtensionAsked, Session, SessionRequestAction};
use crate::state::AppState;

use super::{wait_for_answer, Ask, Change, Perform, Request};

/// The browser page is a private reply to the approving socket and never part of the tool result.
pub(crate) type ExtensionPerform = Perform<(), (Value, Option<Box<crate::protocol::Event>>)>;

/// A change to the extension library, as the call asked for it and the dialog tells it.
pub(crate) struct ExtensionChange {
    /// The tool the change was asked with, one of those that write.
    pub tool: &'static str,
    pub action: SessionRequestAction,
    pub asked: ExtensionAsked,
    pub perform: ExtensionPerform,
}

impl ExtensionChange {
    /// What names the change among the requester's: its tool and the package or marketplace it
    /// acts on. A change that adds something (a marketplace, an install, an import) names none,
    /// and replaces nothing.
    pub(crate) fn slot(&self) -> Option<String> {
        self.target()
            .map(|target| Change::slot_of(self.tool, &target))
    }

    /// The package or marketplace the change acts on, which a repeated call of the same tool on it
    /// replaces; none for a change that adds something. A change of one skill of a plugin names
    /// the skill too, so that it replaces only a change of that skill.
    fn target(&self) -> Option<String> {
        Self::target_of(self.action, &self.asked)
    }

    /// [`Self::target`] of a change of `action` that asks for `asked`.
    pub(crate) fn target_of(
        action: SessionRequestAction,
        asked: &ExtensionAsked,
    ) -> Option<String> {
        match action {
            SessionRequestAction::SignInConnector => {
                let package = asked.extension.as_deref()?;
                Some(format!(
                    "{package}\0{}",
                    asked.server.as_deref().unwrap_or_default()
                ))
            }
            SessionRequestAction::RemoveExtensionMarketplace => asked.marketplace.clone(),
            SessionRequestAction::SetExtensionEnabled => {
                let package = asked.extension.as_deref()?;
                Some(match &asked.skill {
                    Some(skill) => format!("{package}\0{skill}"),
                    None => package.to_string(),
                })
            }
            SessionRequestAction::InstallExtensionUpdate
            | SessionRequestAction::SetExtensionAutoUpdate
            | SessionRequestAction::DeleteExtension
            | SessionRequestAction::SetExtensionRules
            | SessionRequestAction::UpdateConnector => asked.extension.clone(),
            SessionRequestAction::UpdatePluginServer => {
                let package = asked.extension.as_deref()?;
                let server = asked.server.as_deref()?;
                Some(format!("{package}\0{server}"))
            }
            _ => None,
        }
    }

    /// What the change is called in what the call is told of how it ended.
    pub(super) fn what(&self) -> &'static str {
        match self.action {
            SessionRequestAction::AddExtensionMarketplace => "request to add a marketplace",
            SessionRequestAction::RemoveExtensionMarketplace => "request to remove a marketplace",
            SessionRequestAction::InstallMarketplacePlugin => "request to install a plugin",
            SessionRequestAction::ImportExtension => "request to import a package",
            SessionRequestAction::InstallExtensionUpdate => "request to update a package",
            SessionRequestAction::SetExtensionAutoUpdate => {
                "request to turn a package's automatic updates on or off"
            }
            SessionRequestAction::SetExtensionEnabled => "request to turn a package on or off",
            SessionRequestAction::DeleteExtension => "request to delete a package",
            SessionRequestAction::SignInConnector => "request to sign in to an MCP server",
            SessionRequestAction::CreateConnector => "request to create a connector",
            SessionRequestAction::UpdateConnector => "request to change a connector",
            SessionRequestAction::UpdatePluginServer => {
                "request to configure a plugin's MCP server"
            }
            _ => "request to change a package's rules",
        }
    }
}

/// The ask of the extension library tools that write: asks the user to approve `change` and waits
/// up to `limit` for the answer, as `ask_to_change` does. What it could never be carried out for is
/// refused by the caller before this. What the call returns is the result `change`'s
/// [`ExtensionPerform`] gives. The request is placed in the caller's own workspace, with the caller's
/// agent: the library is the application's, so it has no place of its own.
pub(crate) async fn ask_to_change_extension(
    state: &Arc<AppState>,
    caller: &Session,
    change: ExtensionChange,
    limit: Duration,
) -> Result<Value> {
    let request = Request::new(
        caller,
        caller.agent,
        caller.workspace_id.clone(),
        caller.project_id.clone(),
        Ask::Extension(Box::new(change)),
        false,
    );
    wait_for_answer(state, caller, request, limit).await
}

#[cfg(test)]
mod tests;
