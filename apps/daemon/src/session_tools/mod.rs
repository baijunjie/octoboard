//! The static description of the Octoboard MCP tools and what sessions are told about them: the
//! tool catalogue ([`catalogue`]), the role description a session is launched with ([`role`]), the
//! text of the console session's instruction file ([`console_instructions`]), the guide to the
//! pages a session pushes ([`page_guide`]), whom a project session reports to as that text depends
//! on it ([`Owner`]), and the limit on a forwarded call ([`CALL_TIMEOUT`]).
//! Pure data and text, with no behavior of its own: whoever announces or runs the tools, or tells a
//! session about them, reads it from here.

/// Which account a session started by a tool runs on, for every text that says it: what
/// [`crate::accounts::choice::choice_for_started_session`] does. A macro so that a `&'static str`
/// can take it with `concat!`.
macro_rules! started_session_account_rule {
    () => {
        "The session never moves to another agent. A left-out account is selected by the server, \
         according to the configured policy, among the accounts of the session's agent. A named \
         account is kept, so a turned-off or logged-out one refuses the call. A used-up account \
         opens all the same, once no usable one is left. Unspecified model and effort follow the \
         agent."
    };
}

pub mod catalogue;
pub mod console_instructions;
pub(crate) mod extensions_guide;
mod memory_index;
pub mod page_guide;
pub mod role;
pub(crate) mod skill_index;
pub(crate) mod tool_guides;

use std::time::Duration;

/// The limit that ends a call forwarded to the daemon. Generous on purpose: `add_project` with a
/// `git` source runs a `git clone`, which is minutes on a large repository. A launch may raise an
/// agent's own shorter limit above this one, so that this one decides; how the limits are ordered
/// is in apps/daemon/PROTOCOL.md's "`POST /mcp/:token` — Octoboard's MCP tools" section.
pub(crate) const CALL_TIMEOUT: Duration = Duration::from_secs(600);

/// Who a project session reports to at launch, as far as what the session is told depends on it.
/// A binding can change while the session runs, and the session is told of that change in a message
/// or, when it binds itself, in the call's result; its role text, recorded once by some agents, is
/// written so that it still holds afterwards.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Owner {
    /// The console session a worker reports to.
    Console,
    /// The console session a coordinator reports to, which a coordinator has only under a console
    /// session: the one that opened it, one it bound itself to, or the one it was transferred to.
    ConsoleOfCoordinator,
    /// A project coordinator, named by Octoboard's id for it: a title can be renamed after the text
    /// naming it has been recorded for good.
    Project { session_id: String },
}

impl Owner {
    /// Whether the session that has this owner is a worker, which decides the tools its MCP server
    /// announces.
    pub fn of_worker(&self) -> bool {
        !matches!(self, Owner::ConsoleOfCoordinator)
    }
}
