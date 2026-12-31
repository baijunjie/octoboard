//! What the daemon sends on `/ws/control`: every reply and broadcast, a session's notice, and what
//! approving or ending a session request does. See "Daemon to client" in
//! `apps/daemon/PROTOCOL.md`.

use std::collections::BTreeMap;

use serde::Serialize;

use super::accounts::{AccountLogin, AccountSharing, AccountTrashOutcome, LoopbackCallback};
use super::agent_cli::AgentCliStatus;
use super::agents::AgentId;
use super::attachments::AttachmentLimits;
use super::browse::{
    BranchInfo, BrowseEntry, ChangeEntry, ChangeGroup, CommitChanges, ComparisonEndpoint,
    ContentMatch, ContentSearchStop, ContentSource, FileContent, ProjectSourceInfo, SideRead,
    UpstreamInfo,
};
use super::codes::Code;
use super::configuration::{
    ConfigurationDocument, DocumentSettings, ImportFailure, ImportItem, ImportItemState,
    ImportedAccounts, ImportedConnector, ImportedWorkspace, InspectedAccounts, InspectedConnector,
    InspectedSettings, InspectedWorkspace, SettingsSection,
};
use super::conversation::{ConversationEntry, PendingEntry};
use super::daemon_update::DaemonUpdateStatus;
use super::errors::{params, Params};
use super::extension_rules::ExtensionRule;
use super::extensions::{
    ConnectionCheck, ConnectorServer, ConnectorSignInOutcome, ExtensionFile, ExtensionFileContent,
    ExtensionMarketplace, ExtensionPackage, ExtensionUpdate, InspectedPackage, InspectedSkill,
    MarketplacePlugin, ParsedMcpServer,
};
use super::fields::is_true;
use super::history::{ConversationLocation, HistoryMessage, SessionRecordPresence};
use super::host::HostInfo;
use super::mcp_inventory::{AccountMcpInventory, McpServerAuthOutcome};
use super::memory::{MemoryEntry, MemoryIndexEntry, MemoryScope, OrphanedMemory};
use super::models::{
    AgentModel, DefaultModelSource, ModelChangeOutcome, ModelProviderFamilies, ModelsUnavailable,
};
use super::page_content::Submission;
#[cfg(test)]
use super::page_content::SubmittedValue;
use super::path_links::PathLink;
use super::processes::{ProcessCount, ProcessTree, UnstoppedProcess};
use super::providers::ProviderInfo;
use super::push::{PushBindingState, PushOccurrenceState, PushSending, PushService};
use super::questions::QuestionSet;
use super::quotas::{AccountQuota, ResetCreditOutcome};
use super::records::StandingNotice;
use super::records::{
    AgentAvailability, DirEntry, GitStatus, Host, Page, Project, PullOutcome, Session, SessionKind,
    SessionStatus, ShellTerminal, Workspace,
};
use super::remote_access::{ConnectionDetails, RemoteAccess};
use super::scheduled_tasks::{ScheduledTask, ScheduledTaskAsked, ScheduledTaskRun};
use super::session_branches::SessionBranchItem;
use super::settings::Settings;
use super::skills::SessionSkill;

#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Event {
    /// Only the requesting local window receives this reply. Only issuance includes the secret.
    ExternalMcpStatus {
        id: Option<String>,
        enabled: bool,
        address: Option<String>,
        /// The selected MCP port, also while disabled. Absent until first assigned.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        configured_port: Option<u16>,
        /// The saved port when the listener cannot serve there. Never a URL to connect to.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        unavailable_port: Option<u16>,
        tokens: Vec<super::ExternalMcpToken>,
        /// Absent on daemons without internet access support.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        internet: Option<super::McpInternetStatus>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        secret: Option<String>,
        /// Only on issuance, to stop offering the configuration after revocation.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        issued_token_id: Option<String>,
    },
    /// Private reply to `direct`. Never broadcast or included in a snapshot.
    #[allow(dead_code)]
    DirectResult {
        id: Option<String>,
        result: super::DirectResult,
    },
    /// Broadcast to every application client after the grant commits.
    #[allow(dead_code)]
    DirectDevicePaired {
        device: super::DirectDevice,
    },
    /// Invalidate cached status and roster on connections allowed to read Direct status.
    #[allow(dead_code)]
    DirectAccessChanged {
        revision: String,
    },
    /// The first frame on every control connection, before the `snapshot`. Its shape is frozen
    /// across generations so that a client of any generation can read it: fields may be added,
    /// never removed or given another meaning.
    Hello {
        generation: u32,
        daemon_version: String,
    },
    /// The answer to `interrupt_session`: whether a running turn was stopped, the session's status
    /// once the interrupt had settled, and what the caller is to know, in prose.
    SessionInterrupted {
        id: Option<String>,
        session: String,
        interrupted: bool,
        status: SessionStatus,
        note: String,
    },
    /// The answer to `set_session_model`: what the change did to the session, and for a restart
    /// whether the relaunch was sent the prompt to carry on with its task.
    SessionModelSet {
        id: Option<String>,
        session: String,
        outcome: ModelChangeOutcome,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        continued: Option<bool>,
    },
    SessionHistory {
        id: Option<String>,
        session: String,
        messages: Vec<HistoryMessage>,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        #[cfg_attr(test, ts(optional = nullable))]
        unavailable: bool,
    },
    /// The answer to `subscribe_session_conversation`: the latest page of the conversation, and the
    /// entries the agent is still producing.
    SessionConversationSubscribed {
        id: Option<String>,
        session: String,
        epoch: u64,
        entries: Vec<ConversationEntry>,
        has_earlier: bool,
        pending: Vec<PendingEntry>,
    },
    /// The answer to `read_session_conversation`: the page before the one the client holds.
    SessionConversation {
        id: Option<String>,
        session: String,
        epoch: u64,
        entries: Vec<ConversationEntry>,
        has_earlier: bool,
    },
    /// What changed in a conversation the connection follows. Sent only to the connections that
    /// subscribed to the session, never broadcast.
    SessionConversationChanged {
        session: String,
        epoch: u64,
        /// Entries added after the last one the client holds, in order.
        #[serde(skip_serializing_if = "Vec::is_empty")]
        #[cfg_attr(test, ts(optional = nullable))]
        appended: Vec<ConversationEntry>,
        /// Entries the client holds that changed (a tool call's result arrived), each whole and
        /// named by its `seq`.
        #[serde(skip_serializing_if = "Vec::is_empty")]
        #[cfg_attr(test, ts(optional = nullable))]
        updated: Vec<ConversationEntry>,
        /// The entries the agent is still producing, whole; absent when they did not change, and
        /// empty when there are none now.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        pending: Option<Vec<PendingEntry>>,
    },
    /// The conversation as the connection follows it was rewritten (the agent went back to an
    /// earlier point, compacted, or the record was replaced): the client drops what it holds of
    /// the session and takes this as the latest page. Sent as `session_conversation_changed` is.
    SessionConversationReplaced {
        session: String,
        epoch: u64,
        entries: Vec<ConversationEntry>,
        has_earlier: bool,
        pending: Vec<PendingEntry>,
    },
    /// The daemon stopped following a conversation this connection follows: the session was
    /// deleted, or the daemon failed while reading it. A read error is no end: it is tried again
    /// at the next look, or, after a first read that failed part-way, once the file has changed.
    /// The subscription is gone, nothing more will be sent for the session, and the client may
    /// subscribe again. Sent as `session_conversation_changed` is, but never for the connection's
    /// own `unsubscribe_session_conversation`.
    SessionConversationEnded {
        session: String,
    },
    SessionRecordsInspected {
        id: Option<String>,
        presence: SessionRecordPresence,
    },
    SessionBranchesInspected {
        id: Option<String>,
        items: Vec<SessionBranchItem>,
        /// Only for an `inspect_session_branches` that asked for `processes`.
        #[serde(skip_serializing_if = "Vec::is_empty")]
        #[cfg_attr(test, ts(optional = nullable))]
        processes: Vec<ProcessTree>,
    },
    ProcessesListed {
        id: Option<String>,
        trees: Vec<ProcessTree>,
    },
    AllProcessesListed {
        id: Option<String>,
        counts: Vec<ProcessCount>,
    },
    ProcessesStopped {
        id: Option<String>,
        ids: Vec<String>,
        /// The processes the stop left running, each with the tree it was stopped with, which
        /// `ids` leaves out.
        #[serde(skip_serializing_if = "Vec::is_empty")]
        #[cfg_attr(test, ts(optional = nullable))]
        not_stopped: Vec<UnstoppedProcess>,
    },
    ProcessesKept {
        id: Option<String>,
        ids: Vec<String>,
    },
    AccountTrashInspected {
        id: Option<String>,
        outcome: AccountTrashOutcome,
    },
    ProjectRemovalInspected {
        id: Option<String>,
        items: Vec<SessionBranchItem>,
        /// The project's processes, the trees no session owns (left behind in it, or kept under
        /// it), which its removal stops, whether or not the folder goes.
        processes: Vec<ProcessTree>,
        /// The token the worktrees it held back are kept under, for `delete_project` to send back
        /// (`crate::branch_cleanup::project`); absent when it held none back.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        inspection: Option<String>,
    },
    Snapshot {
        hosts: Vec<Host>,
        workspaces: Vec<Workspace>,
        projects: Vec<Project>,
        sessions: Vec<Session>,
        trusted_directories: Vec<String>,
        settings: Settings,
        /// Every registered provider's descriptor data, in the registry's order.
        providers: Vec<ProviderInfo>,
        /// Every git status the daemon currently holds; empty on a fresh start. Carried here, like
        /// the trusted directories, so a reconnecting client never has to ask for it separately.
        git_statuses: Vec<GitStatus>,
        /// One entry per registered provider, each starting `not_determined` and
        /// replaced once the daemon's one-time login-shell snapshot lands; see
        /// `crate::agents::availability`.
        agent_availability: Vec<AgentAvailability>,
        /// The plan quota last read for each account of every available agent, the default
        /// account included; empty until the first readings land. Runtime state, not stored.
        account_quotas: Vec<AccountQuota>,
        /// The logins that have started and not ended, whose later updates a reconnecting client
        /// would otherwise have missed; empty when none is running. Runtime state, not stored.
        account_logins: Vec<AccountLogin>,
        /// The sharing state of every account the user owns, as `account_sharing` sends it.
        /// Runtime state, not stored.
        account_sharing: Vec<AccountSharing>,
        /// The installed CLI of every agent checked since the daemon started
        /// (`check_agent_clis`), the update of one that runs or ran included; empty until the
        /// first check ends. Runtime state, not stored.
        agent_cli_statuses: Vec<AgentCliStatus>,
        /// The daemon's own update as it stands (`check_daemon_update`, `update_daemon`); null
        /// where this daemon does not update itself. Runtime state, not stored.
        daemon_update: Option<Box<DaemonUpdateStatus>>,
        /// The daemon host's home directory, so a client can show a path under it as `~/...`; it
        /// is the daemon's home, not the browser's, since the two may be on different machines.
        /// Null when the daemon cannot determine one.
        home_dir: Option<String>,
        /// The daemon host's own facts: its operating system, how it writes a path, whether it
        /// can make file links, and how its interface names the Trash (`trash`) and its settings
        /// app (`settings`).
        host: HostInfo,
        /// Whether the daemon is holding its host awake right now (Prevent sleep, see
        /// `crate::keep_awake`): the setting is on, its `keep_awake_when` is met and the host
        /// granted the hold. Runtime state, not stored.
        keep_awake_held: bool,
        /// Every shell terminal the daemon holds, running or exited, oldest first. Runtime state,
        /// not stored.
        shell_terminals: Vec<ShellTerminal>,
        /// Remote access to this daemon (Allow remote access), where the daemon follows the
        /// desktop application on a host with a way in for the browser (the owner socket on Linux
        /// and macOS, a loopback port of its own on Windows); null elsewhere: a daemon that runs
        /// on its own (the server form) serves its browser as it always does.
        remote_access: Option<RemoteAccess>,
        /// The limits of a file a client attaches to a session (`create_attachment_upload`), sent
        /// by every daemon that takes attachments; absent from one that predates them, and a client
        /// then offers no way to attach a file.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        attachments: Option<AttachmentLimits>,
        /// The composer queue of every session that has queued messages, sent by every daemon
        /// that keeps one; absent from one that predates it, and a client then offers no queue.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        message_queues: Option<Vec<super::SessionMessageQueue>>,
        /// The messages on no composer queue that wait on their session's input box, of every
        /// session that has any, sent by every daemon that tells of them; absent from one that
        /// predates them, whose `message_waits_on_input` a client then shows instead.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        held_messages: Option<Vec<super::SessionHeldMessages>>,
        /// The push service the daemon sends alerts to phones through; absent from a daemon that
        /// has none configured or predates them, and a client then offers no remote notifications
        /// and sends none of their requests.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        push_service: Option<PushService>,
    },
    /// Availability or a default account's resolved directory changed for one or more agents —
    /// the whole three-entry list, like every other upsert. Broadcast when the daemon's one-time
    /// determination lands, and again when an update of an agent's CLI has ended and its entry is
    /// not what it was; nothing else re-determines it during a run.
    AgentAvailabilityUpdated {
        agent_availability: Vec<AgentAvailability>,
    },
    /// A plan quota reading finished, or an account's was dropped: the whole list, like every other
    /// upsert.
    AccountQuotasUpdated {
        account_quotas: Vec<AccountQuota>,
    },
    /// An account's login started, moved on or ended: its whole state, like every other upsert. The
    /// ones that have not ended are also replayed in a `snapshot`; an ended one is only announced
    /// here.
    AccountLoginUpdated {
        login: AccountLogin,
    },
    /// A check of an agent's installed CLI ended, or an update of it started, moved on or ended:
    /// the agent's whole status, like every other upsert. Every agent's last one is also in a
    /// `snapshot`.
    AgentCliStatusUpdated {
        status: AgentCliStatus,
    },
    /// Remote access changed: the setting was turned on or off, the browser port was changed, the
    /// owner key was rotated, or the way in failed to open. The whole state, like every other
    /// upsert; it is also in a `snapshot`. Never sent by a daemon whose snapshot carries no
    /// `remote_access`.
    RemoteAccessUpdated {
        remote_access: RemoteAccess,
    },
    /// The daemon's own update moved on: a check started or ended, a download made progress,
    /// ended or failed, or the executable was replaced. The whole status, like every other upsert;
    /// it is also in a `snapshot`. Never sent by a daemon that does not update itself.
    DaemonUpdateStatusUpdated {
        status: DaemonUpdateStatus,
    },
    /// What stands in the way of a change of an account's sharing, the change running and the last
    /// one that failed: the account's whole sharing state, sent whenever any of it changes. Every
    /// owned account's is also in a `snapshot`.
    AccountSharing(AccountSharing),
    /// The directories whose projects Octoboard presses every agent's trust confirmation for
    /// changed: the whole list, like every other upsert.
    TrustedDirectoriesUpdated {
        trusted_directories: Vec<String>,
    },
    /// The user settings changed, whole: the single setting today, and whatever is added to
    /// `Settings` later.
    SettingsUpdated {
        settings: Settings,
    },
    /// Whether the daemon is holding its host awake changed (`keep_awake_held` of the `snapshot`).
    /// It follows the setting, the sessions' work and what the host allows, so it is sent on its
    /// own rather than with the settings.
    KeepAwakeHeldUpdated {
        keep_awake_held: bool,
    },
    WorkspaceUpserted {
        workspace: Box<Workspace>,
    },
    WorkspaceDeleted {
        workspace: String,
    },
    ProjectUpserted {
        // Boxed: the record holds a value per registered provider.
        project: Box<Project>,
    },
    ProjectDeleted {
        project: String,
    },
    SessionUpserted {
        session: Session,
    },
    SessionDeleted {
        session: String,
    },
    /// A shell terminal was created or changed: its title, its state, whether it is busy. The whole
    /// record, like every other upsert.
    ShellTerminalUpserted {
        shell_terminal: ShellTerminal,
    },
    /// A shell terminal was closed, or ended with the removal of its project or workspace, or with the
    /// daemon.
    ShellTerminalDeleted {
        shell_terminal: String,
    },
    /// The reply to `create_shell_terminal`, naming the terminal it started. The same record is
    /// broadcast as `shell_terminal_upserted`, which carries no request id.
    ShellTerminalCreated {
        id: Option<String>,
        shell_terminal: ShellTerminal,
    },
    /// The reply to `refresh_project_git_status`: the status the check that answers it ended with,
    /// as also broadcast in `project_git_status`, or `None` when that check was abandoned before
    /// it ended (its project removed before it ran or reran, a panic) or had not ended when the
    /// daemon stopped waiting.
    ProjectGitRechecked {
        id: Option<String>,
        status: Option<GitStatus>,
    },
    /// The reply to `pull_project_branch`: what the pull did. The statuses it went through are
    /// broadcast as `project_git_status`; a pull that could not be done is an `error` reply
    /// instead.
    ProjectBranchPulled {
        id: Option<String>,
        outcome: PullOutcome,
    },
    /// A project's `GitStatus` changed, including every transition of `activity` — the animated
    /// icon has something to follow. Nothing is sent when a project is removed; the client drops
    /// its status along with it.
    ProjectGitStatus {
        status: GitStatus,
    },
    /// Something about a session the user has to be told, which no status field carries: an
    /// injected capability that will not apply, a setting of theirs Octoboard had to work around.
    /// Broadcast once, when it is found. `code` and `params` name the notice for a client to word
    /// in its own language; `message` is the English text for a client that does not know the
    /// code. A plain notice is stored nowhere. A `standing` one (absent when false) describes a
    /// condition of the session's launch that lasts: the daemon keeps it on the session's record
    /// (`Session::standing_notices`) until it is withdrawn with `session_notice_withdrawn` or the
    /// process ends, and a client that knows the flag shows it from the record rather than from
    /// this event.
    SessionNotice {
        session: String,
        code: Code,
        params: Params,
        message: String,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        #[cfg_attr(test, ts(optional = nullable))]
        standing: bool,
    },
    /// The `session_notice` with `code` about `session` that was broadcast last no longer holds: a
    /// `message_not_sent` whose message the agent has since reported sending. A client still
    /// showing that notice drops it; one that is not ignores this. With `detail`, only the notices
    /// of that code whose `detail` param is this no longer hold: a `message_not_taken` or
    /// `message_not_delivered` about one message among several, which the agent has since reported
    /// sending after all.
    SessionNoticeWithdrawn {
        session: String,
        code: Code,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        detail: Option<String>,
    },
    /// A session of a project the user has not yet agreed Octoboard may press trust confirmations
    /// for — not by its own consent and not through a trusted directory — is sitting at its
    /// agent's folder-trust confirmation; `agent` is the one asking. Broadcast once per
    /// confirmation, and sent again to a client after each `snapshot` while it waits. `trust_dir`
    /// is the directory `confirm_trust` with `trust_parent_dir` would trust, and null when there
    /// is none to offer: it would be the filesystem root, the home directory or one containing it,
    /// the home directory cannot be determined, or the project's path is not absolute.
    TrustPrompt {
        session: String,
        agent: AgentId,
        project: String,
        path: String,
        trust_dir: Option<String>,
    },
    /// A session asked with `request_session` for a session that has no owner, or with
    /// `request_resume_session` to resume a conversation, or an owner called `switch_session_account`
    /// or `handoff_session`, or a session called one of the scheduled task tools that change
    /// something, while the user's approval is required, and its call is waiting for the user's
    /// answer. Broadcast once, when the call is made, and sent again to a client after each
    /// `snapshot`, oldest first, for every request still waiting.
    SessionRequest {
        request_id: String,
        /// The requesting session.
        session: String,
        /// What an approval does.
        action: SessionRequestAction,
        /// Whether the session asked for would be a hub session or a project session; for
        /// `switch` and `handoff`, which the target is; for the scheduled task actions, which
        /// session the task starts (a task's target after the change).
        kind: SessionKind,
        /// The workspace the new session would be in, or the workspace of the session to bring back,
        /// switch or hand off; for the scheduled task actions, the task's workspace after the change.
        workspace: String,
        /// The project the new session would be in, or the project of the session to bring back,
        /// switch or hand off; null for a hub session; for the scheduled task actions, the
        /// task's project after the change, null for a workspace task.
        project: Option<String>,
        /// The agent the new session would run, or the agent of the session to bring back or
        /// switch; for `handoff`, the receiving agent; for the scheduled task actions, the agent
        /// the task names, else the requesting session's own, which carries no more meaning than
        /// that for them.
        agent: AgentId,
        /// For `reopen`, `resume`, `switch` and `handoff`: the session an approval brings back,
        /// switches or hands off. Null otherwise.
        target: Option<String>,
        /// For `reopen` and `resume`: the session the target reports to, which is where an approval
        /// leaves it; null when it has no owner. Null otherwise.
        owner: Option<String>,
        /// For `reopen` and `resume`: the archived owners an approval brings back together with
        /// the target, topmost first, as they stood when the request was made. Empty otherwise.
        reopened_owners: Vec<String>,
        /// For `resume_record`: the account that holds the conversation's record; for `switch`,
        /// the account the call asked to move the session to; for `handoff`, the account the
        /// receiving session would run on, settled when the call was made. Null for the agent's
        /// default account, and for every other request.
        account: Option<String>,
        /// For `resume_record`: the conversation's id as the agent writes it. Null otherwise.
        conversation: Option<String>,
        /// The branches an approval would hand to the new session, as wire paths below
        /// `refs/heads/`: ones the requesting session is responsible for, checked when it asked.
        /// Empty when the request transfers none. For `claim_branches`, the branches an approval
        /// makes the requesting session responsible for, which no session was.
        branches: Vec<String>,
        /// For `handoff`: the model and effort the call asked for, as `Session::model` states an
        /// override: absent when the call left it out, null for the agent's own default.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        model: Option<Option<String>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional), schemars(transform = super::schema::nullable))]
        effort: Option<Option<String>>,
        /// For `handoff`: the compatibility switches the call asked the receiving session to hold,
        /// by setting id; empty for every other request and where it asked for none.
        #[serde(default)]
        compatibility: BTreeMap<String, bool>,
        /// For the scheduled task actions: what the call asks for (see `ScheduledTaskAsked`).
        /// Left out for every other action.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        scheduled_task: Option<ScheduledTaskAsked>,
        /// For the extension library actions: what the call asks for (see `ExtensionAsked`).
        /// Left out for every other action.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        extension: Option<Box<super::extensions::ExtensionAsked>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        migration: Option<Box<ProjectMigration>>,
        /// The text the requesting agent wrote for the request, verbatim: for `start`, its brief
        /// as handed to the new session; for `handoff`, its note to the receiving session; for
        /// `create_scheduled_task`, the task's prompt; for `update_scheduled_task`, the new
        /// prompt when the call changes it. Left out where there is none (the other actions, and
        /// a tool call that carries no such text).
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        prompt: Option<String>,
        /// Milliseconds since the epoch, which is what orders several requests oldest first.
        requested_at: i64,
    },
    /// A `session_request` is no longer waiting: every client closes its dialog.
    SessionRequestClosed {
        request_id: String,
        reason: SessionRequestEnding,
    },
    /// The reply to `open_session`, and to an approving `answer_session_request`: the session that
    /// was opened. For `open_session` it is `starting`, the launch still going on; for an approving
    /// answer the launch has settled and it is running. The same record is broadcast as
    /// `session_upserted` as well, but a broadcast carries no request id, so this is the only way
    /// the client that asked can tell which of the sessions appearing in the tree is the one it
    /// just opened — and therefore the only way it can select it.
    SessionOpened {
        id: Option<String>,
        session: Session,
    },
    /// An external application answered the dialog one client published under `dialog`, for the
    /// user. Broadcast; only the client that shows that dialog acts on it, by pressing the button
    /// `choice` names if the dialog still stands as it was published.
    ClientDialogAnswered {
        dialog: String,
        choice: String,
    },
    DirListing {
        id: Option<String>,
        path: String,
        entries: Vec<DirEntry>,
    },
    /// The reply to `detect_directory_agent` and `probe_git_remote`: the one agent the directory
    /// or remote is set up for, or `null` for none, several, or one known not to be installed.
    AgentDetected {
        id: Option<String>,
        agent: Option<AgentId>,
        /// Whether the local directory exists; absent for a remote repository probe.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        directory_exists: Option<bool>,
        /// The destination classification, only for a project migration inspection.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        migration: Option<String>,
    },
    /// The reply to `list_agent_models`: `agent` and `account` echo the request. `models` is
    /// empty exactly when `unavailable` says why; a client then offers a free-text field or the
    /// agent's own default rather than an error. `default_model` is what a session of the account
    /// gets when no setting names a model (for Claude Code the model its own configuration names,
    /// else the best one the account may use), absent where the agent's own default applies.
    AgentModels {
        id: Option<String>,
        agent: AgentId,
        account: Option<String>,
        models: Vec<AgentModel>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        default_model: Option<String>,
        /// Where `default_model` came from; absent with it.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        default_model_source: Option<DefaultModelSource>,
        unavailable: Option<ModelsUnavailable>,
    },
    /// The reply to `list_model_families`: `agent` echoes the request, and `providers` holds the
    /// model providers in alphabetical order, empty where the account offers none or `unavailable`
    /// says why they could not be read.
    ModelFamilies {
        id: Option<String>,
        agent: AgentId,
        providers: Vec<ModelProviderFamilies>,
        unavailable: Option<ModelsUnavailable>,
    },
    /// The reply to `locate_conversation_to_resume`: where the conversation is held.
    ConversationLocated {
        id: Option<String>,
        location: ConversationLocation,
    },
    /// The reply to `use_reset_credit`: what the provider did with the request.
    ResetCreditUsed {
        id: Option<String>,
        outcome: ResetCreditOutcome,
    },
    /// The reply to `list_session_skills`: the skills the session's agent offers, sorted by name,
    /// each name once.
    SessionSkillsListed {
        id: Option<String>,
        session: String,
        skills: Vec<SessionSkill>,
    },
    /// The reply to `read_account_mcp_inventory`: what the account's agent reports.
    AccountMcpInventoryRead {
        id: Option<String>,
        inventory: AccountMcpInventory,
    },
    /// The reply to `read_account_mcp_server`: the server's definition as the account's
    /// configuration writes it, its values plain or `${VAR}`.
    AccountMcpServerRead {
        id: Option<String>,
        definition: ConnectorServer,
    },
    /// The reply to `sign_in_account_mcp_server` and `sign_out_account_mcp_server`, sent once the
    /// agent's CLI has ended.
    AccountMcpServerAuthEnded {
        id: Option<String>,
        outcome: McpServerAuthOutcome,
    },
    /// The reply to `export_configuration`: the configuration document, which a client saves as
    /// the file the user keeps (see "Configuration export" in `apps/daemon/PROTOCOL.md`).
    ConfigurationExported {
        id: Option<String>,
        document: ConfigurationDocument,
    },
    /// The reply to `inspect_configuration` (see "Configuration import" in
    /// `apps/daemon/PROTOCOL.md`): the settings and accounts the document carries,
    /// and one entry per workspace of the document, in its order.
    ConfigurationInspected {
        id: Option<String>,
        settings: Option<InspectedSettings>,
        /// The sections of Settings the document's settings carry, in Settings order; empty when
        /// it carries no settings.
        settings_sections: Vec<SettingsSection>,
        accounts: Option<InspectedAccounts>,
        /// One entry per connector of the document, in its order; absent when it carries none.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        connectors: Option<Vec<InspectedConnector>>,
        workspaces: Vec<InspectedWorkspace>,
        /// The version of every settings field as it was read before the current values the
        /// reply shows, for `import_configuration`'s `settings_versions`.
        #[cfg_attr(test, ts(type = "Record<string, number>"))]
        settings_versions: BTreeMap<String, u64>,
    },
    /// The reply to `import_configuration`: what came of the settings and accounts asked for, and
    /// one entry per workspace of the document, in its order, each naming the workspace created for
    /// it; no entry at all with `apply_workspaces` false.
    ConfigurationImported {
        id: Option<String>,
        settings_applied: Option<DocumentSettings>,
        settings_error: Option<ImportFailure>,
        /// The default clone directory written, which stays written when the settings as a whole
        /// could not be applied (`settings_error`).
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        clone_dir_applied: Option<String>,
        accounts: Option<ImportedAccounts>,
        /// What came of each connector of the document, in its order; absent unless
        /// `apply_connectors` asked for them.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        connectors: Option<Vec<ImportedConnector>>,
        workspaces: Vec<ImportedWorkspace>,
    },
    /// Where one item of a running `import_configuration` stands, broadcast to every client; a
    /// client keeps the events whose `import_id` is the one it sent. Every item the import will
    /// handle is announced `waiting` first, in the order they are handled, then each moves on to
    /// `creating` (or `cloning`) and ends `done`, `failed` or `not_attempted`; an item left out is
    /// never announced. They are all broadcast before the `configuration_imported` reply is sent
    /// but may reach a client after it, so a client that has the reply ignores later progress for
    /// that `import_id`.
    ConfigurationImportProgress {
        import_id: String,
        item: ImportItem,
        #[serde(flatten)]
        #[cfg_attr(test, schemars(with = "super::schema::Flattened<ImportItemState>"))]
        state: ImportItemState,
    },
    /// The reply to `list_scheduled_tasks`: every scheduled task, oldest first. Scheduled tasks are
    /// not in `snapshot`; a client that shows them asks again after every `snapshot`.
    ScheduledTasksListed {
        id: Option<String>,
        tasks: Vec<ScheduledTask>,
        /// The IANA name of the time zone schedules are read in, the daemon machine's own local
        /// zone (`Europe/Berlin`), as it is when the list is sent; null when that zone has no IANA
        /// name (one given as a POSIX rule). A daily, weekdays, weekly, monthly or yearly schedule's time of
        /// day is a wall-clock time in this zone.
        time_zone: Option<String>,
    },
    /// The reply to `create_scheduled_task`, `update_scheduled_task` and
    /// `set_scheduled_task_enabled`: the task as stored. Every client is also sent
    /// `scheduled_task_upserted`.
    ScheduledTaskSaved {
        id: Option<String>,
        task: ScheduledTask,
    },
    /// A scheduled task was created or changed: the whole record.
    ScheduledTaskUpserted {
        task: ScheduledTask,
    },
    /// A scheduled task was deleted, by id. The tasks of a deleted workspace or project go with it
    /// and are not announced one by one: a client drops them on `workspace_deleted` and
    /// `project_deleted`.
    ScheduledTaskDeleted {
        task: String,
    },
    /// The reply to `list_scheduled_task_runs`: the task's kept runs, most recent first.
    ScheduledTaskRunsListed {
        id: Option<String>,
        task: String,
        runs: Vec<ScheduledTaskRun>,
    },
    /// A run of a scheduled task was recorded: started, failed, or its script's condition not met.
    /// The task's own `scheduled_task_upserted`, with its new `last_run_at`, is sent with it. A
    /// client raises the system notification of the run's outcome from this, where the outcome's
    /// notification setting is on.
    ScheduledTaskRunAdded {
        run: ScheduledTaskRun,
    },
    /// The reply to `list_pages`, oldest first. Pages are not in `snapshot`: a page carries its whole
    /// component tree, and only the session the user is looking at needs its pages, so the
    /// panel asks for them instead — and asks again after every `snapshot`, which is what keeps it
    /// correct across a `page_created` the client was too far behind to receive. A
    /// lagging client is sent a fresh snapshot in place of the events it missed, on the socket it
    /// already has, so nothing else tells it that its list is now short.
    PageList {
        id: Option<String>,
        session_id: String,
        pages: Vec<Page>,
    },
    /// The reply to `get_question_set`: the session's unanswered set, or `null` when it has none.
    /// There is no broadcast of its own: every change of a session's pending set is told by
    /// `session_upserted`, whose record carries the set's id.
    QuestionSet {
        id: Option<String>,
        session: String,
        question_set: Option<QuestionSet>,
    },
    /// A page a session just pushed. The panel showing that session refreshes to it.
    PageCreated {
        page: Page,
    },
    /// A replacement for an existing page, in the same position. Keep the highest
    /// `content_revision` and `submission_revision` independently when events arrive out of order.
    // Retained for compatibility with older daemons that revise pages in place.
    #[allow(dead_code)]
    PageUpdated {
        page: Page,
    },
    /// A page's form was submitted, or the submission was taken back. `submission` is what it was
    /// submitted with, sent when the daemon accepts it for delivery to the session, before the
    /// message is written; `null` when the delivery certainly failed and the page can be submitted
    /// again. `submission_revision` is the page's revision of it (`Page::submission_revision`):
    /// announcements of one page can arrive out of order, and a client keeps whichever of this and
    /// what it holds has the higher revision, including for a page whose `page_list` it is still
    /// waiting for. No longer sent: no page takes a submission now (`submit_page`). Kept, as the
    /// protocol only grows, for what an older daemon sends.
    #[allow(dead_code)]
    PageSubmission {
        session_id: String,
        page: String,
        #[cfg_attr(
            test,
            ts(as = "Option<BTreeMap<String, SubmittedValue>>"),
            schemars(with = "Option<BTreeMap<String, SubmittedValue>>")
        )]
        submission: Option<Submission>,
        submission_revision: i64,
    },
    /// Pages a session withdrew with `delete_pages`, by id. `session_id` names the session that
    /// pushed them. The panel showing that session drops them.
    PagesDeleted {
        session_id: String,
        pages: Vec<String>,
    },
    /// The reply to `list_memories`: the index of a memory, the most recently updated first. A
    /// client that keeps it asks again after every `snapshot`, which is what keeps it correct
    /// across a `memory_saved` or `memories_deleted` it was too far behind to receive.
    MemoryList {
        id: Option<String>,
        scope: MemoryScope,
        memories: Vec<MemoryIndexEntry>,
    },
    /// The reply to `read_memory`: one entry, content included.
    MemoryContent {
        id: Option<String>,
        entry: MemoryEntry,
    },
    /// An entry of a memory was created or updated, by a session's `save_memory` tool or by a
    /// client's `save_memory`. Broadcast in the order the writes were made. Its `scope` names the
    /// memory: a place's reaches the windows showing any project at that place.
    MemorySaved {
        entry: MemoryEntry,
    },
    /// Entries of a memory were deleted, by id: by a session's `delete_memory` tool, or by a
    /// client's `delete_memory`, `delete_memories`, `delete_orphaned_memory`,
    /// `delete_orphaned_memories` or a `delete_project` that deleted its place's memory. Never
    /// empty.
    MemoriesDeleted {
        scope: MemoryScope,
        /// The ids of the entries deleted.
        memories: Vec<String>,
    },
    /// The places whose memory no project is at any more, the most recently updated first: the
    /// reply to `list_orphaned_memories`, and broadcast (with no `id`) whenever that may have changed: a project added or removed, a
    /// place's memory deleted.
    OrphanedMemoryList {
        id: Option<String>,
        places: Vec<OrphanedMemory>,
    },
    /// The extension library: the reply to `list_extensions`, and broadcast (with no `id`) whenever
    /// a package is imported or deleted. Packages are sorted by origin, then by name.
    ExtensionList {
        id: Option<String>,
        extensions: Vec<ExtensionPackage>,
    },
    /// The reply to `import_extension`: the package as it was recorded.
    ExtensionImported {
        id: Option<String>,
        extension: ExtensionPackage,
    },
    /// The reply to `inspect_extension_source`: what the source holds. `package` is set where the
    /// source is itself a package (`skills` is then empty); otherwise `skills` lists the skills
    /// below it, sorted by `path`; both are empty where the source is only a marketplace.
    /// `marketplace` is true where the source's top holds a plugin marketplace's catalogue, in the
    /// format of any registered provider, and the source as given is one `add_extension_marketplace`
    /// takes: a folder, or a git repository at its top (no folder inside it, no reference), never
    /// an unpacked archive.
    ExtensionSourceInspected {
        id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        package: Option<InspectedPackage>,
        skills: Vec<InspectedSkill>,
        /// True only where the list is not complete: the search for skills stopped on its budget
        /// (at most 20,000 entries looked at, or 10 seconds), or the list was cut at 500; `skills`
        /// is then what was kept, possibly none; absent otherwise. A search that stops on its
        /// budget is never refused.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        #[cfg_attr(test, ts(optional = nullable))]
        truncated: bool,
        marketplace: bool,
    },
    /// The reply to `import_extension_skills`: the packages as recorded, in the order requested.
    ExtensionSkillsImported {
        id: Option<String>,
        extensions: Vec<ExtensionPackage>,
    },
    /// The reply to `create_connector`: the connector as it was recorded.
    ConnectorCreated {
        id: Option<String>,
        extension: ExtensionPackage,
    },
    /// The reply to `parse_mcp_json`: every server of the JSON, in its order.
    McpJsonParsed {
        id: Option<String>,
        servers: Vec<ParsedMcpServer>,
    },
    /// The reply to `sign_in_connector`: the sign-in of the connector `extension` waits for the
    /// browser. `authorization_url` is the address of the server's sign-in page, which the client
    /// opens in the user's browser on the daemon's host: the page sends the browser back to a
    /// loopback address there.
    ConnectorSignInStarted {
        id: Option<String>,
        extension: String,
        /// The plugin's MCP server signed in to, where `sign_in_connector` named one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        server: Option<String>,
        authorization_url: String,
        /// The run of this sign-in, which `connector_sign_in_ended` and the listing's
        /// `waiting_run` name again: what tells it from an earlier or a later run of the connector.
        run: u64,
        /// The loopback address the sign-in page sends the browser back to, the `redirect_uri`
        /// this sign-in registered and waits on.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        callback: Option<LoopbackCallback>,
        /// Present and true when this run waits for the client to confirm the page opened.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        confirm_browser_open: Option<bool>,
    },
    /// Broadcast (with no `id`) when the sign-in of the connector `extension` that waited for the
    /// browser ends: `succeeded` (the connector's `connector_sign_in` in the `extension_list` sent
    /// before it is signed in), `failed` with what went wrong in `error`, `cancelled` by
    /// `cancel_connector_sign_in`, a later sign-in replacing it (the replaced run), a change of the
    /// connector that signs it out, or the clean-up before uninstalling, or `timed_out` after the
    /// current phase expires. Not sent for a sign-in whose connector was deleted.
    ConnectorSignInEnded {
        extension: String,
        /// As `connector_sign_in_started` has it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        server: Option<String>,
        /// The run that ended, as `connector_sign_in_started` gave it.
        run: u64,
        outcome: ConnectorSignInOutcome,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        error: Option<String>,
    },
    /// The reply to `list_extension_files`: every file and directory of the current version of
    /// the package `extension`, sorted by path, a directory before what it holds.
    ExtensionFiles {
        id: Option<String>,
        extension: String,
        files: Vec<ExtensionFile>,
    },
    /// The reply to `read_extension_file`: one file of the current version of the package
    /// `extension`.
    ExtensionFileRead {
        id: Option<String>,
        extension: String,
        file: ExtensionFileContent,
    },
    /// The plugin marketplaces recorded, by name: the reply to `list_extension_marketplaces`, and
    /// broadcast (with no `id`) whenever one is added, refreshed or removed.
    ExtensionMarketplaceList {
        id: Option<String>,
        marketplaces: Vec<ExtensionMarketplace>,
    },
    /// The reply to `add_extension_marketplace`: the marketplace as recorded.
    ExtensionMarketplaceAdded {
        id: Option<String>,
        marketplace: ExtensionMarketplace,
    },
    /// The reply to `refresh_extension_marketplace`: the marketplace as now recorded.
    ExtensionMarketplaceRefreshed {
        id: Option<String>,
        marketplace: ExtensionMarketplace,
    },
    /// The reply to `list_marketplace_plugins`: the plugins of the marketplace `marketplace`, in
    /// its catalogue's order.
    MarketplacePluginsListed {
        id: Option<String>,
        marketplace: String,
        plugins: Vec<MarketplacePlugin>,
    },
    /// The reply to `install_marketplace_plugin` and `install_extension_update`: the package as
    /// now recorded.
    ExtensionInstalled {
        id: Option<String>,
        extension: ExtensionPackage,
    },
    /// The reply to `test_connector`: the outcome of the connection test of the connector
    /// `extension`, or with `server` of that MCP server of the plugin. The listing carries the same
    /// result, broadcast as `extension_list` too.
    ConnectorTested {
        id: Option<String>,
        extension: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        server: Option<String>,
        connection: ConnectionCheck,
    },
    /// The reply to `check_extension_updates`: each marketplace package whose marketplace offers
    /// another version.
    ExtensionUpdatesChecked {
        id: Option<String>,
        updates: Vec<ExtensionUpdate>,
    },
    /// The assignment rules of the package `extension`, in order: the reply to
    /// `get_extension_rules` and `set_extension_rules`, and broadcast (with no `id`) whenever a
    /// package's rules change: a replacement, or a workspace deletion taking that workspace out of the
    /// rules naming it (a rule left with no workspace is deleted; a package's own deletion is not announced here). `revision` moves on at every such
    /// change: a `set_extension_rules` naming it as its `base_revision` replaces these rules and
    /// no later ones, and of two announcements a client keeps the one with the higher revision.
    /// `max_rules` is the most rules a package has; `set_extension_rules` refuses more.
    ExtensionRules {
        id: Option<String>,
        extension: String,
        rules: Vec<ExtensionRule>,
        revision: i64,
        max_rules: usize,
    },
    /// The reply to `save_pasted_image`: the absolute path, on the daemon host, of the file the image
    /// was saved as.
    PastedImageSaved {
        id: Option<String>,
        path: String,
    },
    /// The reply to `create_pasted_image_upload`: `upload` is the handle its parts and its
    /// `save_pasted_image` name, valid on this connection only.
    PastedImageUploadCreated {
        id: Option<String>,
        upload: String,
    },
    /// The reply to `save_attachment`: the absolute path, on the daemon host, of the file the
    /// attachment was saved as.
    AttachmentSaved {
        id: Option<String>,
        path: String,
    },
    /// The reply to `create_queued_message`: `message` is the new queued message's id.
    QueuedMessageCreated {
        id: Option<String>,
        message: String,
    },
    /// A conditional edit succeeded. The content includes the final paths and normalised command
    /// captured with this write, even if another client has since edited the message.
    QueuedMessageUpdated {
        id: Option<String>,
        content: super::QueuedMessageBase,
    },
    /// The session's composer queue changed: the whole queue, in order, empty once nothing is
    /// queued (the session's messages sent, withdrawn, or dropped as it was archived or deleted).
    SessionMessageQueue {
        session: String,
        messages: Vec<super::QueuedMessage>,
    },
    /// The messages on no composer queue that wait on the session's input box changed: all of
    /// them, in the order they are written in, empty once none waits.
    SessionHeldMessages {
        session: String,
        messages: Vec<super::HeldMessage>,
    },
    /// The reply to `create_attachment_upload`: `upload` is the handle its parts and its
    /// `save_attachment` name, valid on this connection only.
    AttachmentUploadCreated {
        id: Option<String>,
        upload: String,
    },
    /// The reply to `probe_native_apps`: the agents whose desktop application is installed on the
    /// daemon's host.
    NativeApps {
        id: Option<String>,
        agents: Vec<AgentId>,
        /// The asked `sessions` whose conversation the applications can see.
        sessions_seen: Vec<String>,
        /// The asked `sessions` judged not to be seen, which the application may not show, though
        /// it is still opened. One asked about and in neither list was not judged.
        #[serde(skip_serializing_if = "Vec::is_empty")]
        #[cfg_attr(test, ts(optional = nullable))]
        sessions_unseen: Vec<String>,
    },
    /// The reply to `probe_path_links`: one entry per asked path, in the order asked.
    PathLinks {
        id: Option<String>,
        links: Vec<PathLink>,
    },
    /// The reply to `get_project_source`.
    ProjectSource {
        id: Option<String>,
        source: ProjectSourceInfo,
    },
    /// The reply to `list_project_dir`. `complete` is false when the listing was cut at a budget.
    ProjectDir {
        id: Option<String>,
        project: String,
        worktree: Option<String>,
        path: String,
        /// The identity of the directory the listing was scoped to.
        root_id: String,
        entries: Vec<BrowseEntry>,
        complete: bool,
    },
    /// Recursive filename matches, possibly cut at a traversal or reply budget.
    ProjectFileMatches {
        id: Option<String>,
        project: String,
        query: String,
        paths: Vec<String>,
        /// The `paths` Git ignores, sent only when there are any; see `browse::ignored`.
        #[serde(skip_serializing_if = "Vec::is_empty")]
        #[cfg_attr(test, ts(optional = nullable))]
        ignored: Vec<String>,
        complete: bool,
    },
    /// A batch of a content search's matches, sent as the search finds them, after the `ack` to
    /// `search_project_content`; `search` and `project` echo the request.
    ProjectContentMatches {
        search: String,
        project: String,
        matches: Vec<ContentMatch>,
    },
    /// The last event of a content search: how many matches (`matches`, counting every match in a
    /// line) and files with a match (`files`) it found, and whether it searched every file it was
    /// to (`complete`). `stopped_by` names the bound that ended it early; an incomplete search
    /// without one could not read some file or folder.
    ProjectContentSearchEnded {
        search: String,
        project: String,
        matches: u64,
        files: u64,
        complete: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        stopped_by: Option<ContentSearchStop>,
    },
    /// The reply to `read_project_file`; `project`, `worktree` and `path` echo the request.
    ProjectFile {
        id: Option<String>,
        project: String,
        worktree: Option<String>,
        path: String,
        source: ContentSource,
        file: FileContent,
    },
    /// The reply to `read_path_link`; `path` echoes the request and `version` is the live file's
    /// version at the read.
    PathLinkFile {
        id: Option<String>,
        path: String,
        version: String,
        file: FileContent,
    },
    /// The reply to `read_file_range`: `data` is the base64 of the bytes read from `offset`, empty
    /// at or past the end of the file; `size` and `version` are the file's at this read.
    /// `launchable` is set only when true: the file has an executable bit. What a name says the
    /// system would run is for the client to judge by the system that opens the copy.
    FileRange {
        id: Option<String>,
        offset: u64,
        size: u64,
        version: String,
        data: String,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        #[cfg_attr(test, ts(optional = nullable))]
        launchable: bool,
    },
    /// One part of a browse reply delivered in parts: the reply to a browse request that carried
    /// `part_bytes` and whose reply is larger, and to each `read_reply_part`. `reply` is the handle
    /// of the reply the daemon holds, `total` the length in bytes of its serialized form, and `data`
    /// the base64 of its bytes from `offset`. Joined in order, the parts are the reply as it would
    /// have been sent whole, the id of the request that asked for it included.
    ReplyPart {
        id: Option<String>,
        reply: String,
        offset: u64,
        total: u64,
        data: String,
    },
    /// The reply to `list_project_changes`. `head` is the commit the staged changes are against,
    /// `null` before the first commit; `complete` is false when the list was cut at a budget.
    ProjectChanges {
        id: Option<String>,
        project: String,
        worktree: Option<String>,
        head: Option<String>,
        changes: Vec<ChangeEntry>,
        complete: bool,
    },
    /// The reply to `read_project_change`. `head` is the commit a staged change was read against
    /// (`null` before the first commit, and for the other groups); `patch` is the change's unified
    /// patch as `git` writes it, `null` when the reply makes none.
    ProjectChange {
        id: Option<String>,
        project: String,
        worktree: Option<String>,
        group: ChangeGroup,
        head: Option<String>,
        // Boxed: two sides with their bodies would make every `Event` this large.
        old: Box<SideRead>,
        new: Box<SideRead>,
        patch: Option<FileContent>,
    },
    /// The reply to `list_project_branches`: the repository's local branches in byte order of
    /// their names; `complete` is false when the list was cut at a budget.
    ProjectBranches {
        id: Option<String>,
        project: String,
        branches: Vec<BranchInfo>,
        complete: bool,
        /// Absent when true; false when the upstream lookup was past a budget, so that the main
        /// working copy's branch may lack its `upstream` or `default_branch` though it has one.
        #[serde(skip_serializing_if = "is_true")]
        #[cfg_attr(test, ts(optional = nullable))]
        upstreams_complete: bool,
        /// The remote branch the repository's remote default branch points at, when the main
        /// working copy's branch has no `upstream`; absent when there is none to give.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        default_branch: Option<UpstreamInfo>,
    },
    /// The reply to `compare_project_branches`: the two branches with the commits they were
    /// resolved to, the commit they forked at (`base`, their merge base), and the changes from
    /// that commit to the right branch's that touch the project, each in the `committed` group;
    /// `complete` is false when the list was cut at a budget.
    ProjectComparison {
        id: Option<String>,
        project: String,
        left: ComparisonEndpoint,
        right: ComparisonEndpoint,
        base: String,
        changes: Vec<ChangeEntry>,
        complete: bool,
    },
    /// The reply to `read_project_comparison_change`: `left`, `right` and `base` echo the request,
    /// and both sides and the patch were read from exactly the base and the right commit.
    ProjectComparisonChange {
        id: Option<String>,
        project: String,
        left: ComparisonEndpoint,
        right: ComparisonEndpoint,
        base: String,
        old: Box<SideRead>,
        new: Box<SideRead>,
        patch: Option<FileContent>,
    },
    /// The reply to `read_project_change_bodies`: both sides with their whole bodies in `file`,
    /// each present or absent, never out of scope.
    ProjectChangeBodies {
        id: Option<String>,
        project: String,
        worktree: Option<String>,
        group: ChangeGroup,
        old: Box<SideRead>,
        new: Box<SideRead>,
    },
    /// The reply to `read_project_comparison_change_bodies`: `left`, `right` and `base` echo the
    /// request.
    ProjectComparisonChangeBodies {
        id: Option<String>,
        project: String,
        left: ComparisonEndpoint,
        right: ComparisonEndpoint,
        base: String,
        old: Box<SideRead>,
        new: Box<SideRead>,
    },
    /// The reply to `list_project_commits`: `base` and `tip` echo the request; `commits` are newest
    /// first. `complete` is false when the changes were cut at a budget, and `commits_complete`
    /// when there were more commits than are listed.
    ProjectCommits {
        id: Option<String>,
        project: String,
        base: String,
        tip: String,
        commits: Vec<CommitChanges>,
        complete: bool,
        commits_complete: bool,
    },
    /// The reply to `read_project_commit_change`: `commit` and `parent` echo the request, and both
    /// sides and the patch were read from exactly the parent (the empty tree for none) and the
    /// commit.
    ProjectCommitChange {
        id: Option<String>,
        project: String,
        commit: String,
        parent: Option<String>,
        old: Box<SideRead>,
        new: Box<SideRead>,
        patch: Option<FileContent>,
    },
    /// The reply to `read_project_commit_change_bodies`: `commit` and `parent` echo the request.
    ProjectCommitChangeBodies {
        id: Option<String>,
        project: String,
        commit: String,
        parent: Option<String>,
        old: Box<SideRead>,
        new: Box<SideRead>,
    },
    Ack {
        id: Option<String>,
    },
    /// The reply to `check_daemon_update`: whether it started a check (`started`), and, when it
    /// did, the `last_check.at` of the status as the check started (null for none), so that the
    /// end of this check is the status whose `last_check.at` is another. A check that did not start
    /// changes nothing; `last_check_at` is then null.
    DaemonUpdateCheck {
        id: Option<String>,
        started: bool,
        last_check_at: Option<i64>,
    },
    /// The reply to `update_daemon`, once the download has started: the `install.started_at` the
    /// status gives it, by which a client tells this install's end from another's.
    DaemonUpdateStarted {
        id: Option<String>,
        started_at: i64,
    },
    /// The reply to `handover_check`: the running sessions and shell terminals, by id, that the
    /// planned stop would not carry over. `known` is false when the request did not give a floor
    /// and target version that read, so the lists hold everything running rather than a proven
    /// answer. `unreached_shell_terminals` are those of a pending holder that would not be
    /// carried over: not registered with the daemon, their busy state unknown.
    HandoverCheck {
        id: Option<String>,
        known: bool,
        sessions: Vec<String>,
        shell_terminals: Vec<String>,
        unreached_shell_terminals: Vec<String>,
    },
    /// The reply to `connection_details`: the connection details of this daemon at the host and
    /// port the request named, with no secret in them.
    ConnectionDetails {
        id: Option<String>,
        connection: ConnectionDetails,
    },
    /// The reply to `create_push_binding`: the binding the push service made, which the app enrolls
    /// with it before `grant_expires_at`.
    PushBindingCreated {
        id: Option<String>,
        binding: String,
        grant_expires_at: i64,
    },
    /// The reply to `get_push_binding`, `update_push_binding` and `revoke_push_binding`: where the binding stands with
    /// the daemon, and whether the daemon can send at the moment.
    PushBinding {
        id: Option<String>,
        binding: String,
        state: PushBindingState,
        sending: PushSending,
        /// UTC reset time in milliseconds. Connected clients deliver locally until then.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        limited_until: Option<i64>,
    },
    /// The reply to `get_push_occurrence`: what the alert is about now. While `state` is `current`
    /// or `over`, one of `session` and `task` names it and the other is null; both are null
    /// otherwise.
    PushOccurrence {
        id: Option<String>,
        binding: String,
        occurrence: String,
        state: PushOccurrenceState,
        session: Option<String>,
        task: Option<String>,
    },
    /// A failure, with a stable `code` and the `params` that fill it. A client words the failure from
    /// them in its own language and branches on the code where it has to act rather than just show;
    /// `message` is the English text, for a client that does not know the code.
    Error {
        id: Option<String>,
        code: Code,
        params: Params,
        message: String,
    },
}

/// Something a session's user has to be told, as a coded message. Carried from where it is found to
/// where it is broadcast as a `session_notice`.
#[derive(Debug, Clone)]
pub struct Notice {
    pub code: Code,
    pub message: String,
    pub params: Params,
    /// Whether it describes a condition of the launch that lasts, and is then kept on the
    /// session's record while the condition holds (`crate::state::AppState::raise_standing_notice`)
    /// rather than only broadcast.
    pub standing: bool,
    /// What the launch left out, which the record's notice carries (`StandingNotice::skipped`).
    pub skipped: Vec<super::SkippedItem>,
}

/// How many items left out one notice lists.
const SKIPPED_LISTED: usize = 50;

impl Notice {
    pub fn new(code: Code, message: impl Into<String>, pairs: &[(&str, &str)]) -> Self {
        Self {
            code,
            message: message.into(),
            params: params(pairs),
            standing: false,
            skipped: Vec::new(),
        }
    }

    /// The standing notice that a launch of the agent named `agent` left `skipped` out. It lists the
    /// first [`SKIPPED_LISTED`] and says how many more there are, as every record of the session
    /// carries it. `kind` is what all of them are (`mixed` where they differ) and `count` how many.
    pub fn items_skipped(agent: &str, mut skipped: Vec<super::SkippedItem>) -> Self {
        let count = skipped.len().to_string();
        let first = skipped.first().map(|item| item.kind);
        let kind = match first.filter(|kind| skipped.iter().all(|item| item.kind == *kind)) {
            Some(super::SkippedItemKind::Skill) => "skill",
            Some(super::SkippedItemKind::Agent) => "agent",
            Some(super::SkippedItemKind::Command) => "command",
            None => "mixed",
        };
        let more = skipped.len().saturating_sub(SKIPPED_LISTED).to_string();
        skipped.truncate(SKIPPED_LISTED);
        let items: Vec<String> = skipped
            .iter()
            .map(|item| {
                let why = match item.reason {
                    super::SkipReason::NameTaken => "the agent or the project has one of that name",
                    super::SkipReason::NameRepeated => "another given to the session has the name",
                    super::SkipReason::TurnedOff => "the agent's configuration turns it off",
                    super::SkipReason::NotAccepted => "the agent did not accept it",
                    super::SkipReason::RunsCommands => {
                        "it holds commands to run as it loads, which the agent does not do"
                    }
                    super::SkipReason::OwnHooks => {
                        "it sets hooks of its own, which the agent does not run"
                    }
                    super::SkipReason::OutsideProject => "it leads out of the project",
                    super::SkipReason::NameUnusable => "the agent cannot use its name",
                    super::SkipReason::Unreadable => {
                        "its file is too large or could not be read as text"
                    }
                    super::SkipReason::NotPrepared => {
                        "the files the agent needs for it could not be created"
                    }
                    super::SkipReason::HoldsNameTaken => {
                        "it holds another skill whose name is in use"
                    }
                    super::SkipReason::NoRoom => {
                        "the command line that starts the agent has no room for it"
                    }
                    super::SkipReason::NotConfirmed => {
                        "the agent had not loaded it when the session started, so it may be missing"
                    }
                };
                let detail = item
                    .detail
                    .as_deref()
                    .or(item.other.as_deref())
                    .map(|detail| format!(": {detail}"))
                    .unwrap_or_default();
                format!("{} ({why}{detail})", item.name)
            })
            .collect();
        let mut pairs = vec![("agent", agent), ("kind", kind), ("count", &count)];
        let mut rest = String::new();
        if more != "0" {
            pairs.push(("more", &more));
            rest = format!(", and {more} more");
        }
        let mut notice = Self::new(
            super::notice_code::ITEMS_SKIPPED,
            format!(
                "This session runs without some of what it was to be given: {}{rest}.",
                items.join(", ")
            ),
            &pairs,
        )
        .standing();
        notice.skipped = skipped;
        notice
    }

    /// The standing notice that `agents`, each with the model it asks for, run on the model of the
    /// agent that starts them, none of the agent named `agent` matching it.
    pub fn agent_models_unmatched(agent: &str, agents: &str) -> Self {
        Self::new(
            super::notice_code::AGENT_MODELS_UNMATCHED,
            format!(
                "{agent} has no model matching the one these agents ask for: {agents}. They run on \
                 the model of the agent that starts them."
            ),
            &[("agent", agent), ("agents", agents)],
        )
        .standing()
    }

    /// This notice as a standing one: kept on the session's record for as long as its condition
    /// holds.
    pub fn standing(mut self) -> Self {
        self.standing = true;
        self
    }

    /// This notice, about a message that came back to its composer queue where `back`, saying so
    /// with `queue: "back"`: the queue's row carries it as the message's failure, and a window
    /// shows it there rather than as an alert.
    pub fn back_in_queue(mut self, back: bool) -> Self {
        if back {
            self.params.insert("queue".to_string(), "back".to_string());
        }
        self
    }

    /// The `detail` param that tells this notice from others of its code, where it has one.
    pub fn detail(&self) -> Option<&str> {
        self.params.get("detail").map(String::as_str)
    }

    /// The `session_notice` event telling the user about this, for `session`.
    pub fn about(self, session: &str) -> Event {
        Event::SessionNotice {
            session: session.to_string(),
            code: self.code,
            params: self.params,
            message: self.message,
            standing: self.standing,
        }
    }

    /// This notice as a session's record keeps it while it stands, raised at `at`.
    pub fn kept_at(&self, at: i64) -> StandingNotice {
        StandingNotice {
            code: self.code.as_str().to_string(),
            params: self.params.clone(),
            message: self.message.clone(),
            at,
            skipped: self.skipped.clone(),
        }
    }
}

/// The paths and inspection result to show before executing an agent's migration request.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Serialize)]
pub struct ProjectMigration {
    pub source: String,
    pub destination: String,
    pub check: String,
}

/// What approving a `session_request` does.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionRequestAction {
    /// Change the project directory as described in `migration`.
    MigrateProject,
    /// Starts a new session that has no owner, from the requester's brief.
    Start,
    /// Reopens the archived session that holds a conversation.
    Reopen,
    /// Resumes the interrupted session that holds a conversation.
    Resume,
    /// Opens a new session, with no owner, on an agent's own record of a conversation that no
    /// session holds.
    ResumeRecord,
    /// Makes the asking session the responsible session of the branches in `branches`, which have
    /// none.
    ClaimBranches,
    /// Moves the session `target`, which the asking session owns, to another account of its agent.
    Switch,
    /// Hands the session `target`, which the asking session owns, off to a new session of another
    /// agent.
    Handoff,
    /// Creates the scheduled task `scheduled_task` describes.
    CreateScheduledTask,
    /// Changes the scheduled task `scheduled_task.task` as `scheduled_task` and `prompt` say.
    UpdateScheduledTask,
    /// Turns the scheduled task `scheduled_task.task` on or off, as `scheduled_task.enabled`
    /// says.
    SetScheduledTaskEnabled,
    /// Deletes the scheduled task `scheduled_task.task`.
    DeleteScheduledTask,
    /// Runs the scheduled task `scheduled_task.task` once now.
    RunScheduledTask,
    /// Records the plugin marketplace at `extension.source`.
    AddExtensionMarketplace,
    /// Removes the plugin marketplace `extension.marketplace`.
    RemoveExtensionMarketplace,
    /// Installs the plugin `extension.plugin` of the marketplace `extension.marketplace` into the
    /// extension library.
    InstallMarketplacePlugin,
    /// Imports the folder or zip archive at `extension.source` into the extension library.
    ImportExtension,
    /// Installs the version the marketplace now offers of the package `extension.extension`.
    InstallExtensionUpdate,
    /// Turns the automatic updates of the package `extension.extension` on or off, as
    /// `extension.auto_update` says.
    SetExtensionAutoUpdate,
    /// Turns the package `extension.extension` on or off, as `extension.enabled` says.
    SetExtensionEnabled,
    /// Deletes the package `extension.extension` as a whole.
    DeleteExtension,
    /// Replaces the assignment rules of the package `extension.extension` with
    /// `extension.rules`.
    SetExtensionRules,
    /// Creates the connector `extension.name`, with the server `extension.connector`, the
    /// description `extension.description` and the rules `extension.rules`.
    CreateConnector,
    /// Changes the connector `extension.extension`: its name to `extension.new_name`, its
    /// description to `extension.description`, its server to `extension.connector`, each where
    /// given.
    UpdateConnector,
    /// Configures the MCP server `extension.server` of the plugin `extension.extension`, as
    /// `extension.plugin_server` says.
    UpdatePluginServer,
    /// Opens the OAuth sign-in of the connector or plugin server on the approving client.
    SignInConnector,
}

/// Why a `session_request` stopped waiting.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionRequestEnding {
    Approved,
    /// Refused by the user, dismissing the dialog included.
    Refused,
    /// Nobody answered within the request's time limit.
    TimedOut,
    /// The requesting session stopped waiting: its process ended, its call's connection to the
    /// daemon was dropped, or its agent cancelled the call.
    Withdrawn,
}

#[cfg(test)]
mod tests {
    use crate::protocol::{
        error_code, AgentId, Event, ImportFailure, ImportItem, ImportItemState, Schedule,
        ScheduledTaskAsked, ScheduledTaskLaunch, SessionKind, SessionRequestAction, SessionStatus,
        TimeOfDay,
    };

    fn session_request(
        action: SessionRequestAction,
        scheduled_task: Option<ScheduledTaskAsked>,
        prompt: Option<&str>,
    ) -> serde_json::Value {
        serde_json::to_value(Event::SessionRequest {
            request_id: "request-1".to_owned(),
            session: "s-1".to_owned(),
            action,
            kind: SessionKind::Project,
            workspace: "workspace-1".to_owned(),
            project: Some("project-1".to_owned()),
            agent: AgentId::CLAUDE,
            target: None,
            owner: None,
            reopened_owners: Vec::new(),
            account: None,
            conversation: None,
            branches: Vec::new(),
            model: None,
            effort: None,
            compatibility: Default::default(),
            scheduled_task,
            extension: None,
            migration: None,
            prompt: prompt.map(str::to_owned),
            requested_at: 7,
        })
        .unwrap()
    }

    /// A notice is marked `standing` on the wire only when it stands, so a client that does not
    /// know the flag reads a plain one as before; the record keeps a standing one with its code
    /// as text, its params, its message and the time it was raised, and a withdrawal names the
    /// detail only where it has one.
    #[test]
    fn a_standing_notice_is_marked_on_the_wire_only_when_it_stands() {
        use crate::protocol::{notice_code, Notice};
        let notice = || {
            Notice::new(
                notice_code::HOOKS_NOT_RECEIVED,
                "No hooks came.",
                &[("agent", "claude"), ("detail", "x")],
            )
        };
        assert!(!notice().standing && notice().standing().standing);
        let plain = serde_json::to_value(notice().about("s")).unwrap();
        assert!(!plain.as_object().unwrap().contains_key("standing"));
        let standing = serde_json::to_value(notice().standing().about("s")).unwrap();
        assert_eq!(standing["type"], "session_notice");
        assert_eq!(standing["standing"], true);
        assert_eq!(standing["code"], "hooks_not_received");

        assert_eq!(notice().detail(), Some("x"));
        assert_eq!(
            Notice::new(notice_code::HOOKS_NOT_RECEIVED, "m", &[]).detail(),
            None
        );
        let kept = serde_json::to_value(notice().standing().kept_at(9)).unwrap();
        assert_eq!(
            kept,
            serde_json::json!({
                "code": "hooks_not_received",
                "params": { "agent": "claude", "detail": "x" },
                "message": "No hooks came.",
                "at": 9,
            })
        );

        let withdrawn = |detail: Option<&str>| {
            serde_json::to_value(Event::SessionNoticeWithdrawn {
                session: "s".to_owned(),
                code: notice_code::HOOKS_NOT_RECEIVED,
                detail: detail.map(str::to_owned),
            })
            .unwrap()
        };
        assert_eq!(withdrawn(Some("x"))["detail"], "x");
        assert!(!withdrawn(None).as_object().unwrap().contains_key("detail"));
    }

    /// The five scheduled task actions are written as the names of the tools that ask them, which
    /// is how a client tells them apart.
    #[test]
    fn the_scheduled_task_actions_are_written_as_their_tools_names() {
        for (action, name) in [
            (
                SessionRequestAction::CreateScheduledTask,
                "create_scheduled_task",
            ),
            (
                SessionRequestAction::UpdateScheduledTask,
                "update_scheduled_task",
            ),
            (
                SessionRequestAction::SetScheduledTaskEnabled,
                "set_scheduled_task_enabled",
            ),
            (
                SessionRequestAction::DeleteScheduledTask,
                "delete_scheduled_task",
            ),
            (SessionRequestAction::RunScheduledTask, "run_scheduled_task"),
        ] {
            assert_eq!(
                session_request(action, None, None)["action"],
                name,
                "{name}"
            );
        }
    }

    /// A request that carries no scheduled task and no text of the call has neither key, so a
    /// client reads only what is there; what a scheduled task request carries is written, and a
    /// field of it the call does not carry is left out.
    #[test]
    fn a_session_request_writes_its_scheduled_task_and_prompt_only_when_it_has_them() {
        let plain = session_request(SessionRequestAction::Reopen, None, None);
        let keys = plain.as_object().unwrap();
        assert!(!keys.contains_key("scheduled_task"));
        assert!(!keys.contains_key("prompt"));

        let created = session_request(
            SessionRequestAction::CreateScheduledTask,
            Some(ScheduledTaskAsked {
                task: None,
                launch: Some(ScheduledTaskLaunch {
                    title: Some("Nightly".to_owned()),
                    ..Default::default()
                }),
                prompt: Some("Check the build".to_owned()),
                schedule: Some(Schedule::Daily {
                    time: TimeOfDay { hour: 9, minute: 0 },
                }),
                enabled: Some(true),
                auto_archive: Some(true),
                catch_up_hours: None,
                script: None,
            }),
            Some("Check the build"),
        );
        assert_eq!(created["prompt"], "Check the build");
        assert_eq!(
            created["scheduled_task"],
            serde_json::json!({
                "launch": { "title": "Nightly", "compatibility": {} },
                "prompt": "Check the build",
                "schedule": { "kind": "daily", "time": { "hour": 9, "minute": 0 } },
                "enabled": true,
                "auto_archive": true,
            })
        );

        let deleted = session_request(
            SessionRequestAction::DeleteScheduledTask,
            Some(ScheduledTaskAsked {
                task: Some("t-1".to_owned()),
                ..Default::default()
            }),
            None,
        );
        assert_eq!(
            deleted["scheduled_task"],
            serde_json::json!({ "task": "t-1" })
        );
        assert!(!deleted.as_object().unwrap().contains_key("prompt"));
    }

    #[test]
    fn a_session_interrupted_reply_serializes_with_its_type_and_fields() {
        assert_eq!(
            serde_json::to_value(Event::SessionInterrupted {
                id: Some("request-1".to_owned()),
                session: "s-1".to_owned(),
                interrupted: true,
                status: SessionStatus::Idle,
                note: "Interrupted.".to_owned(),
            })
            .unwrap(),
            serde_json::json!({
                "type": "session_interrupted",
                "id": "request-1",
                "session": "s-1",
                "interrupted": true,
                "status": "idle",
                "note": "Interrupted.",
            })
        );
    }

    #[test]
    fn a_configuration_import_progress_event_flattens_its_state_beside_its_item() {
        assert_eq!(
            serde_json::to_value(Event::ConfigurationImportProgress {
                import_id: "import-1".to_owned(),
                item: ImportItem::Project {
                    workspace: 0,
                    project: 2,
                },
                state: ImportItemState::Waiting,
            })
            .unwrap(),
            serde_json::json!({
                "type": "configuration_import_progress",
                "import_id": "import-1",
                "item": {"kind": "project", "workspace": 0, "project": 2},
                "state": "waiting",
            })
        );
        assert_eq!(
            serde_json::to_value(Event::ConfigurationImportProgress {
                import_id: "import-1".to_owned(),
                item: ImportItem::Settings,
                state: ImportItemState::Failed {
                    error: ImportFailure {
                        code: error_code::ICON_NOT_AN_IMAGE,
                        params: Default::default(),
                        message: "not an image".to_owned(),
                    },
                },
            })
            .unwrap(),
            serde_json::json!({
                "type": "configuration_import_progress",
                "import_id": "import-1",
                "item": {"kind": "settings"},
                "state": "failed",
                "error": {
                    "code": "icon_not_an_image",
                    "params": {},
                    "message": "not an image",
                },
            })
        );
    }

    /// The reply to a connector sign-in names the loopback address it waits on, taken apart; a
    /// reply with none leaves the field out.
    #[test]
    fn a_connector_sign_in_reply_carries_its_loopback_callback() {
        let started = |callback| {
            serde_json::to_value(Event::ConnectorSignInStarted {
                id: Some("r".to_owned()),
                extension: "docs".to_owned(),
                server: None,
                authorization_url: "https://auth.test/authorize".to_owned(),
                run: 3,
                callback,
                confirm_browser_open: None,
            })
            .unwrap()
        };
        assert_eq!(
            started(Some(crate::protocol::LoopbackCallback::http(
                "127.0.0.1",
                49818,
                "/callback"
            )))["callback"],
            serde_json::json!({"scheme": "http", "host": "127.0.0.1", "port": 49818,
                "path": "/callback"})
        );
        assert!(started(None).get("callback").is_none());
    }
}
