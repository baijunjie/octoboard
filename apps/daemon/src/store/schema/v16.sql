CREATE TABLE external_mcp (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
    port INTEGER CHECK (port BETWEEN 1 AND 65535)
);
INSERT INTO external_mcp (id, enabled) VALUES (1, 0);
CREATE TABLE external_mcp_tokens (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    digest BLOB UNIQUE NOT NULL CHECK (length(digest) = 32),
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
);
-- Record a reference before its first protected write. After a crash or
-- failed removal, unreferenced keys can be retried without listing secrets.
CREATE TABLE direct_keys (reference TEXT PRIMARY KEY NOT NULL);
CREATE TABLE direct_host (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
    origin TEXT,
    computer BLOB CHECK (length(computer) = 32),
    identity_ref TEXT,
    CHECK ((computer IS NULL) = (identity_ref IS NULL)),
    CHECK (enabled = 0 OR (computer IS NOT NULL AND origin IS NOT NULL))
);
INSERT INTO direct_host (id, enabled) VALUES (1, 0);
CREATE TABLE direct_devices (
    device BLOB PRIMARY KEY NOT NULL CHECK (length(device) = 32),
    client BLOB NOT NULL UNIQUE CHECK (length(client) = 32),
    admission BLOB NOT NULL UNIQUE CHECK (length(admission) = 32),
    room BLOB NOT NULL UNIQUE CHECK (length(room) = 32),
    room_ref TEXT NOT NULL UNIQUE,
    origin TEXT NOT NULL,
    client_max INTEGER NOT NULL,
    computer_max INTEGER NOT NULL,
    version INTEGER NOT NULL,
    profile TEXT NOT NULL,
    paired_at INTEGER NOT NULL,
    last_used_at INTEGER,
    shared_owner INTEGER NOT NULL CHECK (shared_owner IN (0,1))
);
CREATE TRIGGER direct_capacity BEFORE INSERT ON direct_devices
WHEN (SELECT count(*) FROM direct_devices) >= 32
BEGIN
    SELECT RAISE(ABORT, 'direct device limit');
END;

CREATE TABLE hosts (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    kind        TEXT NOT NULL,
    ssh_config  TEXT
);
CREATE TABLE accounts (
    id         TEXT PRIMARY KEY,
    agent      TEXT NOT NULL,
    name       TEXT NOT NULL,
    config_dir TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    -- Whether the account reads the default account's configuration, and where that
    -- stands: a change that did not finish reads as incomplete, for the user to retry.
    share_default_config           INTEGER NOT NULL DEFAULT 0,
    share_default_config_incomplete INTEGER NOT NULL DEFAULT 0,
    share_default_config_completed INTEGER NOT NULL DEFAULT 0,
    share_default_config_backup    TEXT,
    share_default_config_dir       TEXT,
    -- 1 while the account is switched off.
    disabled                       INTEGER NOT NULL DEFAULT 0
);
-- Backstop for the rule that an account's name is required and unique within its
-- agent: `coordinator` checks this before every write that can affect a name, but
-- the invariant belongs on the table it protects, not only on the callers that happen
-- to remember to check it. `LOWER` matches `accounts::account_name_key`'s
-- case-insensitive comparison; it is ASCII-only in SQLite, which is a narrower fold
-- than `str::to_lowercase`, so this index is a backstop and not a full substitute for
-- that check. A write that trips it surfaces through `Store::account_write_error` as
-- the protocol's own `account_name_taken` rather than a raw SQLite error.
CREATE UNIQUE INDEX accounts_agent_name_unique
    ON accounts (agent, LOWER(name));
-- What a project sets for each provider; a provider with no row inherits everything from its
-- workspace. `account_id` is the account the provider's sessions here read, by id; NULL with
-- `account_default` clear inherits the workspace's reference. The flag, set only where the id is
-- NULL, says the project pins the provider's default account instead, even where the workspace
-- names an account: a separate column so that no stored value in the id column can be mistaken
-- for an account id. The id is cleared by `Store::delete_account`, like the workspace's; the flag
-- names no account. `model` and `effort` are what a session here is launched with; NULL means
-- the provider's own default. `compatibility` is as in `workspace_launches`. Read at launch, so
-- nothing is copied onto the session. A row exists only while it holds a value; rows naming a
-- provider this build does not register are kept and ignored.
CREATE TABLE project_providers (
    project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    provider        TEXT NOT NULL,
    account_id      TEXT,
    account_default INTEGER NOT NULL DEFAULT 0,
    model           TEXT,
    effort          TEXT,
    compatibility   TEXT,
    PRIMARY KEY (project_id, provider)
);
CREATE TABLE trusted_directories (
    path TEXT PRIMARY KEY
);
-- A report page. `session_id` is the session that pushed it, a hub session or a project
-- session that faces the user; deleting it takes its pages, and deleting a workspace or a project
-- therefore takes all of theirs. `content` is the page's JSON, an optional title and its tree of
-- components (`PageContent`). `submission` is what its form was submitted with, a JSON object:
-- NULL until it is, and again when the delivery of the submission certainly failed.
-- `submission_revision` counts the changes of `submission`, raised by the statement that makes each
-- one, so that a client can tell which of two announcements is the later. These notes sit
-- outside the statement because the 3 to 4 step creates the table without them, and a statement is
-- stored with its comments.
CREATE TABLE pages (
    id         TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    content    TEXT NOT NULL,
    submission TEXT,
    submission_revision INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
    , content_revision INTEGER NOT NULL DEFAULT 0);
CREATE INDEX pages_session_id ON pages (session_id);
-- A session's unanswered question set, at most one (`ask_questions`; see `Store::replace_question_set`).
-- `id` is the set's own, new with each replacement. `content` is the JSON of the set's page
-- content and its images (`QuestionSet`). `submitting` marks a submission being delivered, so that
-- of several answers racing for the set exactly one is. Deleting the session takes its set.
CREATE TABLE question_sets (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    id         TEXT NOT NULL UNIQUE,
    content    TEXT NOT NULL,
    submitting INTEGER NOT NULL DEFAULT 0 CHECK (submitting IN (0, 1)),
    created_at INTEGER NOT NULL
);
-- Messages for a session that was interrupted (shared information, and the reports and
-- notices for an owner), held to be written into it once it is resumed
-- (`Store::add_kept_message`), oldest first by `id`. Deleting the session takes its rows.
CREATE TABLE kept_messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    text       TEXT NOT NULL
);
CREATE INDEX kept_messages_session_id ON kept_messages (session_id);
-- The session composer's queue of the user's unsent messages, in `position` order from 0
-- (`Store::replace_queued_messages_owning`). `segments` is the JSON array of the message's
-- ordered segments (`MessageSegment`), `mode` `when_idle` or `manual`, and `failure` the JSON of
-- what became of the last attempt to send the message (`QueuedMessageFailure`), NULL for none.
-- `owned` is a JSON array of the paths the message's own create or update moved into the
-- session's composer directory, the only files withdrawing or editing it may remove; it is not
-- sent to clients. Deleting the session takes its rows.
CREATE TABLE queued_messages (
    id         TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    position   INTEGER NOT NULL,
    segments   TEXT NOT NULL,
    command    INTEGER NOT NULL,
    mode       TEXT NOT NULL,
    failure    TEXT,
    created_at INTEGER NOT NULL,
    owned      TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX queued_messages_session_id ON queued_messages (session_id, position);
-- The session working on a branch, keyed on the branch because one session works on
-- many and a branch has one responsible session. It starts as the session whose own git
-- reported creating the branch and moves only by a transfer. No `REFERENCES` on
-- `responsible_session_id`: a project's deletion cascades its sessions away and the
-- record outlives them, which is what `responsible_title`, the title the session had
-- when it became responsible, is for. `responsible_since` is when that was, in
-- milliseconds. `repository` is the repository's canonical common directory, so a row
-- belongs to the repository and not to any project.
-- `birth_commit` and `birth_time` are the commit and the second the branch was created
-- at, which tell a branch deleted and made again under the same name from the one the
-- row was made for; `created_at` is that time in milliseconds, or when the creation was
-- reported.
-- `target_branch` is the branch the branch was created from, which the revert gate
-- holds its commits against, together with `birth_commit` as the fork point; NULL for
-- one created from something that is no branch.
CREATE TABLE branch_origins (
    repository     TEXT NOT NULL,
    branch         TEXT NOT NULL,
    created_at     INTEGER NOT NULL,
    birth_commit   TEXT NOT NULL,
    birth_time     INTEGER NOT NULL,
    responsible_session_id TEXT NOT NULL,
    responsible_since      INTEGER NOT NULL,
    responsible_title      TEXT NOT NULL,
    target_branch          TEXT,
    PRIMARY KEY (repository, branch)
);
CREATE TABLE settings (
    id                     TEXT PRIMARY KEY,
    auto_pull_repositories INTEGER NOT NULL DEFAULT 0,
    auto_close_idle_shell_terminals INTEGER NOT NULL DEFAULT 0,
    auto_delete_unresumable_archives INTEGER NOT NULL DEFAULT 1,
    auto_approve_session_requests INTEGER NOT NULL DEFAULT 0,
    auto_approve_resume_requests INTEGER NOT NULL DEFAULT 0,
    auto_approve_account_switches INTEGER NOT NULL DEFAULT 0,
    auto_approve_handoffs INTEGER NOT NULL DEFAULT 0,
    ask_questions_as_choices INTEGER NOT NULL DEFAULT 1,
    auto_select_account INTEGER NOT NULL DEFAULT 0,
    auto_switch_on_usage_limit INTEGER NOT NULL DEFAULT 0,
    auto_start_quota_windows INTEGER NOT NULL DEFAULT 0,
    -- NULL until the user sets one; see `Store::default_clone_dir`.
    default_clone_dir      TEXT,
    -- NULL until a client reports the language the user picked; see
    -- `Store::interface_language`.
    interface_language     TEXT,
    -- NULL until the list is first decided; see `Store::added_agents`.
    added_agents           TEXT,
    account_order          TEXT,
    -- NULL until the user names a default account; see `Store::default_account_names`.
    default_account_names  TEXT,
    -- NULL until a default account is turned off; see `Store::disabled_default_accounts`.
    disabled_default_accounts TEXT,
    -- NULL until the user puts a tag on an agent; see `Store::agent_tags`.
    agent_tags             TEXT,
    development         TEXT NOT NULL DEFAULT 'worktree',
    squash_before_delivery INTEGER NOT NULL DEFAULT 0,
    rebase_before_delivery INTEGER NOT NULL DEFAULT 1,
    delivery            TEXT NOT NULL DEFAULT 'ask',
    revert_gate         INTEGER NOT NULL DEFAULT 0 , resume_sessions_on_start INTEGER NOT NULL DEFAULT 0, keep_awake INTEGER NOT NULL DEFAULT 0, keep_awake_when TEXT NOT NULL DEFAULT 'working', keep_sessions_in_own_project INTEGER NOT NULL DEFAULT 0, daemon_update_check INTEGER NOT NULL DEFAULT 1, daemon_update_channel TEXT NOT NULL DEFAULT 'stable', allow_remote_access INTEGER NOT NULL DEFAULT 0, remote_access_port INTEGER, memory_enabled INTEGER NOT NULL DEFAULT 0, allow_browser_access INTEGER NOT NULL DEFAULT 0, auto_approve_scheduled_task_changes INTEGER NOT NULL DEFAULT 0, last_terminal_colors TEXT, notify_scheduled_task_failed INTEGER NOT NULL DEFAULT 1, notify_scheduled_task_condition_not_met INTEGER NOT NULL DEFAULT 0, notify_scheduled_task_started INTEGER NOT NULL DEFAULT 0, notify_session_waiting INTEGER NOT NULL DEFAULT 1, auto_approve_branch_claims INTEGER NOT NULL DEFAULT 0, auto_approve_extension_changes INTEGER NOT NULL DEFAULT 0);
-- `resume_sessions_on_start`, `keep_awake`, `keep_awake_when`, `keep_sessions_in_own_project`,
-- `daemon_update_check`, `daemon_update_channel`, `allow_remote_access`, `remote_access_port`,
-- `memory_enabled`, `allow_browser_access`, `auto_approve_scheduled_task_changes`,
-- `last_terminal_colors`, the three `notify_scheduled_task_*`, `notify_session_waiting`,
-- `auto_approve_branch_claims` and `auto_approve_extension_changes` are the last columns, spelled
-- as a migration leaves them; see
-- `Store::resume_sessions_on_start`, `Store::keep_awake`,
-- `Store::keep_sessions_in_own_project`, `Store::daemon_update_check`,
-- `Store::allow_remote_access`, `Store::remote_access_port`, `Store::memory_enabled`,
-- `Store::allow_browser_access`, `Store::auto_approve_scheduled_task_changes`,
-- `Store::last_terminal_colors` (NULL until a client first reports a display) and
-- `Store::notify_scheduled_task_failed`, `Store::notify_scheduled_task_condition_not_met` and
-- `Store::notify_scheduled_task_started`, `Store::notify_session_waiting`,
-- `Store::auto_approve_branch_claims` and `Store::auto_approve_extension_changes`.
-- The user's explicit choice for a setting of a provider, as JSON (`true`, `false` or a quoted
-- choice); a setting with no row follows its default. Rows naming a provider or setting this
-- build does not declare are kept and ignored. See `Store::provider_settings`.
CREATE TABLE provider_settings (
    provider TEXT NOT NULL,
    setting  TEXT NOT NULL,
    value    TEXT NOT NULL,
    PRIMARY KEY (provider, setting)
);
-- Which holder runs the latest launch of each session (`kind` 'session', `owner_id` the session)
-- and each shell terminal ('shell_terminal', the terminal, which is its own launch), with the
-- terminal's id there: a start that cannot link to a holder reads it to know exactly which
-- sessions that holder runs. A later launch replaces a session's row; the rows of a holder are
-- forgotten once it is gone. See `Store::record_held_terminal`.
CREATE TABLE held_terminals (
    kind        TEXT NOT NULL CHECK (kind IN ('session', 'shell_terminal')),
    owner_id    TEXT NOT NULL,
    holder_id   TEXT NOT NULL,
    terminal_id TEXT NOT NULL,
    launch_id   TEXT NOT NULL,
    PRIMARY KEY (kind, owner_id)
);
-- Octoboard's memory: the entries sessions keep across sessions, whatever their agent or account
-- (see `Store::save_memory`). A row belongs to one memory: a workspace's (`workspace_id` set,
-- `host_id` and `path` empty), which its hub sessions keep and which goes with the workspace,
-- or a place's (`workspace_id` empty, `host_id` and `path` the host and stored path of the projects
-- there), which the project sessions of every project at the place keep and which outlives them.
-- `id` is the daemon's, unique within the memory. `local` marks a workspace's entry that holds only
-- on this machine. `updated_by` says who wrote the entry last, the user or an agent, and
-- `updated_by_agent` the agent's id for an agent (`NULL` for the user). `version` starts at 1 and
-- is raised by every update, which names the version it read.
CREATE TABLE memories (
    workspace_id       TEXT NOT NULL DEFAULT '',
    host_id            TEXT NOT NULL DEFAULT '',
    path               TEXT NOT NULL DEFAULT '',
    id                 TEXT NOT NULL,
    summary            TEXT NOT NULL,
    content            TEXT NOT NULL,
    local              INTEGER NOT NULL DEFAULT 0,
    created_at         INTEGER NOT NULL,
    updated_at         INTEGER NOT NULL,
    updated_by         TEXT NOT NULL CHECK (updated_by IN ('user', 'agent')),
    updated_by_agent   TEXT,
    version            INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, host_id, path, id)
);
-- Every id a memory has given an entry, kept after the entry is deleted, so that no later entry of
-- the memory is given it: a session holding the id of a deleted entry never reaches another.
CREATE TABLE memory_ids (
    workspace_id TEXT NOT NULL DEFAULT '',
    host_id    TEXT NOT NULL DEFAULT '',
    path       TEXT NOT NULL DEFAULT '',
    id         TEXT NOT NULL,
    PRIMARY KEY (workspace_id, host_id, path, id)
);
-- A run of a scheduled task (see `Store::record_scheduled_task_run`), the last
-- `SCHEDULED_TASK_RUNS_KEPT` of each task kept; deleting the task takes them. `seq` orders the runs
-- of a task as they were recorded. `trigger` is the `ScheduledRunTrigger` wire name, `due_at` the
-- occurrence it stands for (NULL for a run now). A started run holds its session in `session_id`
-- (no `REFERENCES`: the session may be deleted while the record is kept) and whether it started
-- independent; a failed one holds the coded failure in the `failure_*` columns, `failure_params`
-- as a JSON object; a run with neither is one whose script's condition did not hold. A run of a
-- task with a script holds what the script came to in `script_outcome`, as its wire JSON, in
-- whichever of the three it is.
CREATE TABLE scheduled_task_runs (
    seq                 INTEGER PRIMARY KEY AUTOINCREMENT,
    id                  TEXT NOT NULL UNIQUE,
    task_id             TEXT NOT NULL REFERENCES scheduled_tasks(id) ON DELETE CASCADE,
    ran_at              INTEGER NOT NULL,
    due_at              INTEGER,
    trigger             TEXT NOT NULL,
    session_id          TEXT,
    started_independent INTEGER NOT NULL DEFAULT 0,
    failure_code        TEXT,
    failure_params      TEXT,
    failure_message     TEXT
, script_outcome TEXT);
CREATE INDEX scheduled_task_runs_task_id ON scheduled_task_runs (task_id, seq);
-- The name the user gave a shell terminal, by its id, which a daemon that puts the terminal back
-- from its holder shows again. Forgotten with the terminal. See `Store::shell_terminal_title`.
CREATE TABLE shell_terminal_titles (
    id    TEXT PRIMARY KEY,
    title TEXT NOT NULL
);
CREATE TABLE workspaces (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    workdir       TEXT NOT NULL,
    default_agent TEXT NOT NULL,
    -- The agent a project session here falls back to when its project names none;
    -- NULL follows `default_agent`.
    project_session_agent TEXT,
    icon          TEXT,
    -- The user's own addition to the hub session's instruction file; NULL means
    -- none.
    hub_session_prompt TEXT,
    -- The ordinal a hub session created in this workspace is given next, one past
    -- the highest ever used here. Kept on the workspace rather than derived from the
    -- sessions in it, because a hub session that is later deleted must not free its
    -- number for reuse (see `Store::insert_hub_session`).
    next_hub_session_ordinal INTEGER NOT NULL DEFAULT 1,
    created_at    INTEGER NOT NULL
);
CREATE TABLE projects (
    id            TEXT PRIMARY KEY,
    workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    host_id       TEXT NOT NULL,
    name          TEXT NOT NULL,
    path          TEXT NOT NULL,
    default_agent TEXT,
    source        TEXT NOT NULL,
    remote_url    TEXT,
    trust_consent INTEGER NOT NULL DEFAULT 0,
    pinned        INTEGER NOT NULL DEFAULT 0,
    tags          TEXT NOT NULL DEFAULT '[]',
    description   TEXT,
    -- NULL follows the application-wide value; see `Store::git_workflow_settings`.
    development         TEXT,
    squash_before_delivery INTEGER,
    rebase_before_delivery INTEGER,
    delivery            TEXT,
    revert_gate         INTEGER
);
-- A path is one project of its workspace. `coordinator` checks this before it adds a project,
-- by what the path is on the file system; the index is the backstop for two requests racing
-- past that check, and compares the stored text. Its leading column also serves the lookup
-- of a workspace's projects.
CREATE UNIQUE INDEX projects_workspace_path_unique
    ON projects (workspace_id, path);
-- The account each provider's sessions in a workspace read, by id; a provider with no row
-- uses its default account. No `REFERENCES` on `account_id`: `Store::delete_account` removes
-- these rows itself, in the same locked step as the account's removal, rather than relying on
-- a cascade. A row exists only while it names an account. Rows naming a provider this build
-- does not register are kept and ignored.
CREATE TABLE workspace_providers (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    provider   TEXT NOT NULL,
    account_id TEXT NOT NULL,
    PRIMARY KEY (workspace_id, provider)
);
-- The model and reasoning effort sessions in a workspace are launched with, per provider because
-- each has its own model names; NULL means the provider's own default. `session_kind` says which
-- sessions the pair launches: `hub` for a hub session of the workspace, `project` for a
-- project session there when neither it nor its project names one. Read at launch, so nothing
-- is copied onto the session. `compatibility` is a JSON object of the compatibility switches the
-- pair holds its own value for (setting id to `true` or `false`), NULL for none. A row exists only
-- while it names a model or an effort or holds a switch.
CREATE TABLE workspace_launches (
    workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    provider      TEXT NOT NULL,
    session_kind  TEXT NOT NULL CHECK (session_kind IN ('hub', 'project')),
    model         TEXT,
    effort        TEXT,
    compatibility TEXT,
    PRIMARY KEY (workspace_id, provider, session_kind)
);
CREATE TABLE sessions (
    id               TEXT PRIMARY KEY,
    agent            TEXT NOT NULL,
    agent_session_id TEXT,
    workspace_id     TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    project_id       TEXT REFERENCES projects(id) ON DELETE CASCADE,
    host_id          TEXT NOT NULL,
    kind             TEXT NOT NULL,
    origin           TEXT NOT NULL,
    title            TEXT NOT NULL,
    terminal_title   TEXT,
    -- What the agent's own records call the session: a title it was named with, and a
    -- stand-in from its first prompt.
    record_title     TEXT,
    record_prompt    TEXT,
    context          TEXT,
    -- The model and reasoning effort the agent's records show the session running with.
    observed_model   TEXT,
    observed_effort  TEXT,
    -- The old-record model boundary of the last restart, private to the collector.
    observed_boundary TEXT,
    status           TEXT NOT NULL,
    has_conversation INTEGER NOT NULL DEFAULT 0,
    -- 1 while the session's last turn ended abnormally: cancelled, declined, stopped on a
    -- usage limit, failed, or cut short by its process ending mid-turn. Cleared by a
    -- status off the prompt and by a turn that ends normally (see `Session::paused`).
    last_turn_abnormal INTEGER NOT NULL DEFAULT 0,
    -- The hub session this (project) session reports to, or NULL outside the
    -- orchestration. Always NULL for a hub session itself. No `REFERENCES`, because
    -- what follows a hub session is decided by the coordinator, not by the
    -- database: archiving one archives its interrupted bound sessions, and deleting an
    -- archived one deletes its archived bound sessions. An `ON DELETE CASCADE` would be
    -- wrong twice over: it would take a bound session that is not archived, and it
    -- would remove rows behind the daemon's back, so no `session_deleted` would be
    -- broadcast and every client would keep a ghost row.
    bound_to         TEXT,
    -- `coordinator` or `worker` (see `Session::role`). Written with `bound_to`: a hub session,
    -- a session with no parent and one opened under a hub session are always coordinators.
    role             TEXT NOT NULL,
    -- Above 0 while the session has a change of its owner it was not running to be
    -- told of (one count per change): its next launch tells it, from the binding as
    -- it then stands, and clears what it saw.
    owner_notice_pending INTEGER NOT NULL DEFAULT 0,
    -- The parting note of the owner that released the session while it was not running,
    -- told with the notice while the session is still unbound; NULL for none. Written
    -- with the release, or with the mark a failed write to the running session left,
    -- and cleared by the next change of owner and by the delivery.
    owner_notice_note TEXT,
    -- Set only for a hub session (`kind = 'hub'`); NULL for a project session.
    colour           TEXT,
    ordinal          INTEGER,
    -- The account this session's own agent reads, by id; NULL means the default
    -- account. Written with `config_dir` below, which is that account's directory at
    -- the time, when the session is opened and when its account is switched — see
    -- `Session::account_id`.
    account_id       TEXT,
    config_dir       TEXT,
    -- A clear override flag inherits the project's or workspace's current setting.
    -- A set flag with a NULL value explicitly leaves the choice to the agent.
    model            TEXT,
    effort           TEXT,
    model_override   INTEGER NOT NULL DEFAULT 0,
    effort_override  INTEGER NOT NULL DEFAULT 0,
    pinned           INTEGER NOT NULL DEFAULT 0,
    locked           INTEGER NOT NULL DEFAULT 0,
    started_at       INTEGER NOT NULL,
    ended_at         INTEGER ,
    owner_notice_former_owner TEXT, compatibility TEXT, record_roots TEXT, send_mode TEXT NOT NULL DEFAULT 'now', status_changed_at INTEGER NOT NULL DEFAULT 0, default_title TEXT);
-- `owner_notice_former_owner` is the id of the owner that released the session while it was
-- not running, named in the notice with the parting note; NULL for none. Written and cleared
-- with `owner_notice_note`. `compatibility` is a JSON object of the compatibility switches the
-- session holds its own value for, as for a workspace's launch pair; NULL for none.
-- `record_roots` is a JSON array of the records directories the session's launches selected
-- through their environment instead of the account's (see `Session::record_roots`); NULL for
-- none. `send_mode` is the session composer's default send mode for new messages (`now`,
-- `when_idle` or `manual`). `status_changed_at` is when `status` last changed to another value
-- (see `Session::status_changed_at`). They are the last columns, spelled as a migration leaves them.
-- The lookups by the columns that other rows and the daemon's queries hold sessions by.
CREATE INDEX sessions_workspace_id ON sessions (workspace_id);
CREATE INDEX sessions_project_id ON sessions (project_id);
CREATE INDEX sessions_bound_to ON sessions (bound_to);
CREATE INDEX sessions_agent_session_id ON sessions (agent_session_id);
CREATE TRIGGER protect_locked_session_delete
BEFORE DELETE ON sessions WHEN OLD.locked = 1
BEGIN SELECT RAISE(ABORT, 'locked sessions cannot be deleted'); END;
CREATE TRIGGER protect_locked_session_archive
BEFORE UPDATE OF status ON sessions
WHEN OLD.locked = 1 AND NEW.status = 'archived' AND OLD.status != 'archived'
BEGIN SELECT RAISE(ABORT, 'locked sessions cannot be archived'); END;
-- A scheduled task: a session Octoboard starts on a schedule with `prompt` as its opening task
-- (see `Store::insert_scheduled_task`). `workspace_id` and `project_id` say what it starts: a hub
-- session of the workspace when `project_id` is NULL, else a project session of that project; deleting
-- either takes its tasks. The launch settings are as `open_session` takes them: `title` NULL names
-- the session by default, `agent` NULL resolves the agent at each run, and each `*_set` flag says
-- whether the value beside it is chosen (a NULL value then choosing the default account or the
-- agent's own default) or inherited (flag clear). `compatibility` is as in `workspace_launches`.
-- `bound_to` is the hub session a project task's session reports to, NULL for none; no
-- `REFERENCES`, as a session that is gone by run time leaves the session independent. No
-- `REFERENCES` on `account_id` either: `Store::delete_account` clears it from the tasks that name
-- it (`account_set` back to 0, so the task inherits again, and `agent` set to the account's where
-- it was NULL, so its runs do not begin to pick one), in the same locked step as the account's
-- removal, and an insert or edit refuses an account that is no longer there. `schedule`
-- is the `Schedule` as its wire JSON. `next_run_at` and `last_run_at` are instants in
-- milliseconds, NULL for none. `auto_archive` says the session a run starts is archived once its
-- first turn ends. `catch_up_hours` is how old a missed run may be and still be made up, 0 for
-- none. `script` is the task's `ScheduledTaskScript` as its wire JSON, NULL for a task
-- without a script step.
CREATE TABLE scheduled_tasks (
    id            TEXT PRIMARY KEY,
    workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    project_id    TEXT REFERENCES projects(id) ON DELETE CASCADE,
    title         TEXT,
    agent         TEXT,
    account_id    TEXT,
    account_set   INTEGER NOT NULL DEFAULT 0,
    model         TEXT,
    model_set     INTEGER NOT NULL DEFAULT 0,
    effort        TEXT,
    effort_set    INTEGER NOT NULL DEFAULT 0,
    compatibility TEXT,
    bound_to      TEXT,
    prompt        TEXT NOT NULL,
    schedule      TEXT NOT NULL,
    enabled       INTEGER NOT NULL DEFAULT 1,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    next_run_at   INTEGER,
    last_run_at   INTEGER
, auto_archive INTEGER NOT NULL DEFAULT 0, catch_up_hours INTEGER NOT NULL DEFAULT 0, script TEXT);
CREATE INDEX scheduled_tasks_workspace_id ON scheduled_tasks (workspace_id);
CREATE INDEX scheduled_tasks_project_id ON scheduled_tasks (project_id);
-- A place's memory names no workspace, so its rows cannot use a foreign key.
CREATE TRIGGER delete_workspace_memory
AFTER DELETE ON workspaces
BEGIN
    DELETE FROM memories WHERE workspace_id = OLD.id;
    DELETE FROM memory_ids WHERE workspace_id = OLD.id;
END;
CREATE TABLE extension_packages (
    id              TEXT PRIMARY KEY,
    kind            TEXT NOT NULL CHECK (kind IN ('skill', 'plugin', 'connector')),
    origin          TEXT NOT NULL
        CHECK (origin IN ('marketplace', 'import', 'built_in', 'created')),
    name            TEXT NOT NULL,
    description     TEXT,
    auto_update     INTEGER NOT NULL DEFAULT 0,
    enabled         INTEGER NOT NULL DEFAULT 1,
    disabled_skills TEXT NOT NULL DEFAULT '[]',
    current_version TEXT NOT NULL,
    created_at      INTEGER NOT NULL,
    marketplace_id   TEXT,
    marketplace_name TEXT,
    rules_revision   INTEGER NOT NULL DEFAULT 0,
    connector        TEXT,
    disabled_servers TEXT NOT NULL DEFAULT '[]',
    connector_revision INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX extension_packages_origin_name_unique
    ON extension_packages (origin, LOWER(COALESCE(marketplace_name, '')), LOWER(name));
CREATE TABLE connector_secrets (
    package_id TEXT NOT NULL REFERENCES extension_packages(id) ON DELETE CASCADE,
    field      TEXT NOT NULL CHECK (field IN ('env', 'headers', 'oauth')),
    name       TEXT NOT NULL,
    reference  TEXT NOT NULL UNIQUE,
    PRIMARY KEY (package_id, field, name)
);
CREATE TABLE connector_sign_ins (
    package_id   TEXT PRIMARY KEY REFERENCES extension_packages(id) ON DELETE CASCADE,
    reference    TEXT NOT NULL UNIQUE,
    state        TEXT NOT NULL CHECK (state IN ('signed_in', 'expired')),
    signed_in_at INTEGER NOT NULL,
    error        TEXT
);
CREATE TABLE extension_marketplaces (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    format       TEXT NOT NULL,
    source       TEXT NOT NULL,
    revision     TEXT,
    refreshed_at INTEGER NOT NULL,
    created_at   INTEGER NOT NULL
);
CREATE UNIQUE INDEX extension_marketplaces_name_unique ON extension_marketplaces (LOWER(name));
CREATE TABLE extension_version_uses (
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    version_id TEXT NOT NULL,
    PRIMARY KEY (session_id, version_id)
);
CREATE INDEX extension_version_uses_version_id ON extension_version_uses (version_id);
CREATE TABLE extension_versions (
    id           TEXT PRIMARY KEY,
    package_id   TEXT NOT NULL REFERENCES extension_packages(id) ON DELETE CASCADE,
    version      TEXT,
    path         TEXT NOT NULL,
    installed_at INTEGER NOT NULL,
    skills       TEXT NOT NULL DEFAULT '[]',
    servers      TEXT NOT NULL DEFAULT '[]',
    server_definitions TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX extension_versions_package_id ON extension_versions (package_id);
CREATE TABLE plugin_server_settings (
    package_id TEXT NOT NULL REFERENCES extension_packages(id) ON DELETE CASCADE,
    server     TEXT NOT NULL,
    variables  TEXT NOT NULL DEFAULT '{}',
    env        TEXT NOT NULL DEFAULT '{}',
    headers    TEXT NOT NULL DEFAULT '{}',
    oauth      TEXT,
    revision   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (package_id, server)
);
CREATE TABLE plugin_server_secrets (
    package_id TEXT NOT NULL REFERENCES extension_packages(id) ON DELETE CASCADE,
    server     TEXT NOT NULL,
    field      TEXT NOT NULL CHECK (field IN ('variables', 'env', 'headers', 'oauth')),
    name       TEXT NOT NULL,
    reference  TEXT NOT NULL UNIQUE,
    PRIMARY KEY (package_id, server, field, name)
);
CREATE TABLE plugin_server_sign_ins (
    package_id     TEXT NOT NULL REFERENCES extension_packages(id) ON DELETE CASCADE,
    server         TEXT NOT NULL,
    reference      TEXT UNIQUE,
    state          TEXT NOT NULL CHECK (state IN ('signed_in', 'expired')),
    signed_in_at   INTEGER NOT NULL,
    error          TEXT,
    address_changed_through TEXT CHECK (address_changed_through IN ('variable', 'update', 'environment')),
    address_digest TEXT,
    PRIMARY KEY (package_id, server)
);
CREATE TABLE extension_rules (
    package_id    TEXT NOT NULL REFERENCES extension_packages(id) ON DELETE CASCADE,
    position      INTEGER NOT NULL,
    session_kinds TEXT NOT NULL CHECK (session_kinds IN ('hub', 'project', 'both')),
    agents        TEXT,
    PRIMARY KEY (package_id, position)
);
CREATE TABLE extension_rule_workspaces (
    package_id    TEXT NOT NULL,
    rule_position INTEGER NOT NULL,
    position      INTEGER NOT NULL,
    workspace_id  TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    PRIMARY KEY (package_id, rule_position, position),
    FOREIGN KEY (package_id, rule_position)
        REFERENCES extension_rules(package_id, position) ON DELETE CASCADE
);
CREATE INDEX extension_rule_workspaces_workspace_id ON extension_rule_workspaces (workspace_id);
CREATE TRIGGER delete_rule_without_workspaces
AFTER DELETE ON extension_rule_workspaces
BEGIN
    DELETE FROM extension_rules
    WHERE package_id = OLD.package_id AND position = OLD.rule_position
      AND NOT EXISTS (SELECT 1 FROM extension_rule_workspaces
                      WHERE package_id = OLD.package_id AND rule_position = OLD.rule_position);
END;
