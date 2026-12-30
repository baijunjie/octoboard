//! The schema text, its version, and what opening an existing database file does with each version.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use rusqlite::Connection;

/// The schema version a database is created at, recorded in SQLite's `user_version`. A database
/// at another version is not opened as it stands; see [`settle_existing_file`].
///
/// `SCHEMA` only ever runs on an empty file, so an existing database keeps the shape it was
/// created with and fails at query time unless it is brought up to date. Version changes and
/// migration code are written only between released versions: a change to `SCHEMA` that no
/// release has carried yet is made in place, at this version, with no new step (when this version
/// already has a step from a released one, that step is amended instead); the first change to the
/// schema of a released version raises this by one and appends the step from that version to
/// [`MIGRATIONS`], and the released version's schema is kept as `schema/v{N}.sql` and listed in the
/// test-only `PAST_SCHEMAS`, for the test that migrates a database built from each and compares the
/// result with a fresh one. A version is released once a `desktop-v*` tag is on a commit that carries
/// it; prerelease tags count. The number is also stated in docs/product/files-octoboard-owns.md's
/// "The database's schema version" section.
pub(super) const SCHEMA_VERSION: i64 = 17;

/// The `application_id` of an Octoboard database, "OCTB" in ASCII, written into the file's header
/// when it is created, so that a SQLite file of another program is told apart from one of ours.
pub(super) const APPLICATION_ID: i64 = 0x4F43_5442;

/// The step that adds the column for Allow browser access (5 to 6), after which a system whose
/// browser access starts from its remote access
/// ([`crate::platform::BROWSER_ACCESS_STARTS_FROM_REMOTE_ACCESS`]) runs [`CARRY_BROWSER_ACCESS`].
const BROWSER_ACCESS_STEP: usize = 5;

/// What follows the step from 5 to 6 where browser access starts equal to the remote access the
/// store had; a test runs it on any system.
const CARRY_BROWSER_ACCESS: &str =
    "UPDATE settings SET allow_browser_access = allow_remote_access;";

/// The SQL of the step from 5 to 6 before the column for Allow browser access that [`MIGRATIONS`]
/// adds to it. A macro, so that `concat!` can take it.
macro_rules! step_5_to_6 {
    () => {
        "ALTER TABLE settings ADD COLUMN memory_enabled INTEGER NOT NULL DEFAULT 0;
     CREATE TABLE memories (
         console_id         TEXT NOT NULL DEFAULT '',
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
         PRIMARY KEY (console_id, host_id, path, id)
     );
     CREATE TABLE memory_ids (
         console_id TEXT NOT NULL DEFAULT '',
         host_id    TEXT NOT NULL DEFAULT '',
         path       TEXT NOT NULL DEFAULT '',
         id         TEXT NOT NULL,
         PRIMARY KEY (console_id, host_id, path, id)
     );
     CREATE TRIGGER delete_console_memory
     AFTER DELETE ON consoles
     BEGIN
         DELETE FROM memories WHERE console_id = OLD.id;
         DELETE FROM memory_ids WHERE console_id = OLD.id;
     END;
     CREATE TABLE scheduled_tasks (
         id            TEXT PRIMARY KEY,
         console_id    TEXT NOT NULL REFERENCES consoles(id) ON DELETE CASCADE,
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
     );
     CREATE INDEX scheduled_tasks_console_id ON scheduled_tasks (console_id);
     CREATE INDEX scheduled_tasks_project_id ON scheduled_tasks (project_id);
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
     );
     CREATE INDEX scheduled_task_runs_task_id ON scheduled_task_runs (task_id, seq);"
    };
}

/// The tables of the extension library (see `crate::extensions`), created alike by `SCHEMA` and by
/// the step from 9 to 10. A macro, so that `concat!` can take it.
///
/// `extension_packages` holds one row per package: `kind` and `origin` are the wire names of
/// `ExtensionKind` and `ExtensionOrigin`; a name is unique within its origin and, for a
/// marketplace's package, within its marketplace (`marketplace_name`, kept after the marketplace
/// is removed, when `marketplace_id` is cleared), without regard to case, as the library's
/// directories are named after both on file systems that fold case; `enabled` is 0 for a package
/// that is turned off, which reaches no session whatever its rules say; `disabled_skills` is a JSON
/// list of the names of the plugin's skills turned off one by one (a name no skill of the current
/// version bears is ignored), and `disabled_servers` that of its MCP servers, alike;
/// `current_version` is the id
/// of the `extension_versions` row new sessions are given (no `REFERENCES`, the two rows being
/// written in one transaction), empty for a connector, which has no versions; `connector` is a
/// connector's server, the JSON of `ConnectorServer`, and NULL for a skill or a plugin.
/// `connector_revision` counts the changes made to a connector (`update_connector`), which a change
/// naming it as its base refuses to overwrite a later one.
/// `connector_secrets` holds, for each environment variable (`field` `env`) or request header
/// (`headers`) of a connector whose value is a secret that is set, the reference its value is kept
/// under in the system's credential store or secrets file (see `crate::extensions::secrets`),
/// never the value, and the same for the client secret of a server that signs in with OAuth
/// (`field` `oauth`, `name` `client_secret`); it goes with its package.
/// `connector_sign_ins` holds the OAuth sign-in of a connector Octoboard is signed in to: the
/// reference its tokens are kept under in the credential store or secrets file (see
/// `crate::extensions::oauth`), whether it is `signed_in` or `expired` (its refresh failed or the
/// server refused it, with the reason in `error`) and when it was signed in; no row is signed out.
/// It goes with its package.
/// `extension_versions` is as version 10 had it here (see `extension_versions_table`);
/// `rules_revision` counts the changes of the package's rules (`extension_rules`): a
/// replacement, or a workspace deletion taking a workspace out of a rule; a replacement names it as its
/// base. `extension_marketplaces` holds the plugin marketplaces (`format` the id of the provider
/// whose format the catalogue is read in, `source` as added, `revision` the git commit last read).
/// `extension_version_uses` records which stored versions each session's launch was given, so
/// that a version no running session uses can be removed; a session's rows are replaced at each
/// launch and go with its record.
macro_rules! extension_tables {
    () => {
        "CREATE TABLE extension_packages (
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
"
    };
}

/// The table of the stored versions, as version 11 has it (`server_definitions` added), created by
/// `SCHEMA` and by the step from 10 to 11, which rebuilds the version 10 one (`extension_tables`
/// creates it as it was). A macro, so that `concat!` can take it.
///
/// `extension_versions` holds each stored version, its directory's absolute path, the version its
/// manifest states (NULL for none), the skills it holds (`skills`, a JSON list of
/// `ExtensionSkill`, read when it was stored), the names of the MCP servers a plugin's version
/// declares (`servers`, a JSON list) and their definitions (`server_definitions`, a JSON object of
/// `ConnectorServer` by name, read when it was stored; `{}` for a version stored by a build that
/// did not read them, which the daemon reads at its next start); deleting the package takes them.
macro_rules! extension_versions_table {
    () => {
        "CREATE TABLE extension_versions (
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
"
    };
}

/// What a plugin's MCP servers were given (see `crate::store::plugin_servers`), created by
/// `SCHEMA` and by the step from 10 to 11. A macro, so that `concat!` can take it.
///
/// `plugin_server_settings` holds one row per server of a package that was given anything: the
/// values given to its variables, environment variables and request headers (`variables`, `env`
/// and `headers`, JSON objects of `ConnectorValue` by name, a secret only as set or not), the
/// OAuth settings Octoboard signs in with (`oauth`, the JSON of `ConnectorOAuth`; NULL where the
/// agent signs in) and how many times it was changed (`revision`). `plugin_server_secrets` holds
/// the reference each secret that is set is kept under in the system's credential store or secrets
/// file (`field` as for `connector_secrets`, with `variables` besides). `plugin_server_sign_ins`
/// holds the OAuth sign-in of a server: the reference its tokens are kept under (NULL once they
/// were removed), whether it is `signed_in` or `expired`, when it was signed in, why it expired
/// (`error`, the words of the server or the daemon; or `address_changed_through`, what moved the
/// address it was for), and a digest of the address it is for. All go with their package.
macro_rules! plugin_server_tables {
    () => {
        "CREATE TABLE plugin_server_settings (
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
"
    };
}

/// The assignment rules as versions 11 to 14 stored them.
macro_rules! extension_rule_tables_v11 {
    () => {
        "CREATE TABLE extension_rules (
    package_id    TEXT NOT NULL REFERENCES extension_packages(id) ON DELETE CASCADE,
    position      INTEGER NOT NULL,
    session_kinds TEXT NOT NULL CHECK (session_kinds IN ('console', 'project', 'both')),
    agents        TEXT,
    PRIMARY KEY (package_id, position)
);
CREATE TABLE extension_rule_consoles (
    package_id    TEXT NOT NULL,
    rule_position INTEGER NOT NULL,
    position      INTEGER NOT NULL,
    console_id    TEXT NOT NULL REFERENCES consoles(id) ON DELETE CASCADE,
    PRIMARY KEY (package_id, rule_position, position),
    FOREIGN KEY (package_id, rule_position)
        REFERENCES extension_rules(package_id, position) ON DELETE CASCADE
);
CREATE INDEX extension_rule_consoles_console_id ON extension_rule_consoles (console_id);
CREATE TRIGGER delete_rule_without_consoles
AFTER DELETE ON extension_rule_consoles
BEGIN
    DELETE FROM extension_rules
    WHERE package_id = OLD.package_id AND position = OLD.rule_position
      AND NOT EXISTS (SELECT 1 FROM extension_rule_consoles
                      WHERE package_id = OLD.package_id AND rule_position = OLD.rule_position);
END;
"
    };
}

/// The assignment rules of the extension library's packages (see
/// `crate::protocol::ExtensionRule`), created alike by `SCHEMA` and by the step from 14 to 15, after
/// `plugin_server_tables`. A macro, so that `concat!` can take it.
///
/// One row per rule, in the package's order (`position`): `session_kinds` is the wire name of
/// `ExtensionSessionKinds`; `agents` a JSON array of agent ids, NULL for every agent. A rule goes
/// with its package. `extension_rule_workspaces` holds the workspaces a rule matches, one row each, in
/// the order the rule names them (`position`): a rule with no row matches every workspace, so the
/// store deletes a rule whose last workspace row goes (`Store::delete_workspace`) and never leaves one
/// with none (a trigger deletes a rule once its last workspace row goes); a workspace row goes with its
/// rule and with its workspace.
macro_rules! extension_rule_tables {
    () => {
        "CREATE TABLE extension_rules (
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
"
    };
}

/// The tables that refer directly to a workspace, shared by fresh databases and the
/// migration from version 14. Memory uses an empty workspace id for a project's place.
macro_rules! workspace_tables {
    () => {
        r#"CREATE TABLE workspaces (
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
"#
    };
}

/// Only durable public metadata goes into SQLite. Keys live in the platform store or
/// private headless files. A NULL origin selects the build's default until first enable.
macro_rules! direct_tables {
    () => {
        r#"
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
"#
    };
}

macro_rules! external_mcp_tables {
    () => {
        r#"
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
"#
    };
}

// Existing grants remain loopback-only. A null destination disables internet access.
macro_rules! internet_mcp_columns {
    () => {
        "ALTER TABLE external_mcp ADD COLUMN internet_audience TEXT;
         ALTER TABLE external_mcp_tokens ADD COLUMN audience TEXT;"
    };
}

/// The steps that bring a database up to [`SCHEMA_VERSION`]: `MIGRATIONS[n - 1]` takes a database
/// at version `n` to version `n + 1`. Each is a batch of SQL that runs in the one transaction of
/// the whole migration, with foreign keys off, and leaves exactly the shape `SCHEMA` creates (a
/// test compares the two). A step that rebuilds a table renames the old one aside and creates the
/// new one under its final name: a table renamed into place is stored with its name quoted in
/// `sqlite_master`, which no longer matches `SCHEMA`.
pub(super) const MIGRATIONS: &[&str] = &[
    // 1 to 2: the id of the owner a release left with the notice told at the next launch.
    "ALTER TABLE sessions ADD COLUMN owner_notice_former_owner TEXT;",
    // 2 to 3: the sidebar's ordering moved into the client's own preferences, the settings that
    // resume the interrupted sessions when the daemon starts and hold the computer awake (Prevent
    // sleep, and when) are added, and so are the tables of what the holders run (see `SCHEMA`), and
    // the compatibility switches a console's launch settings, a project's and a session hold.
    "ALTER TABLE settings DROP COLUMN sidebar_order_by_status;
     ALTER TABLE settings ADD COLUMN resume_sessions_on_start INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE settings ADD COLUMN keep_awake INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE settings ADD COLUMN keep_awake_when TEXT NOT NULL DEFAULT 'working';
     CREATE TABLE held_terminals (
         kind        TEXT NOT NULL CHECK (kind IN ('session', 'shell_terminal')),
         owner_id    TEXT NOT NULL,
         holder_id   TEXT NOT NULL,
         terminal_id TEXT NOT NULL,
         launch_id   TEXT NOT NULL,
         PRIMARY KEY (kind, owner_id)
     );
     CREATE TABLE shell_terminal_titles (
         id    TEXT PRIMARY KEY,
         title TEXT NOT NULL
     );
     ALTER TABLE console_launches ADD COLUMN compatibility TEXT;
     ALTER TABLE project_providers ADD COLUMN compatibility TEXT;
     ALTER TABLE sessions ADD COLUMN compatibility TEXT;",
    // 3 to 4: a report page is a tree of components with the submission of its form, in place of an
    // HTML document. A page stored as HTML has no tree to be read as, so every one is discarded.
    // The setting that keeps a project session to its own project is added too, and the daemon's
    // update check with the channel it follows.
    "ALTER TABLE settings ADD COLUMN keep_sessions_in_own_project INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE settings ADD COLUMN daemon_update_check INTEGER NOT NULL DEFAULT 1;
     ALTER TABLE settings ADD COLUMN daemon_update_channel TEXT NOT NULL DEFAULT 'stable';
     DROP TABLE pages;
     CREATE TABLE pages (
         id         TEXT PRIMARY KEY,
         session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
         content    TEXT NOT NULL,
         submission TEXT,
         submission_revision INTEGER NOT NULL DEFAULT 0,
         created_at INTEGER NOT NULL
     );
     CREATE INDEX pages_session_id ON pages (session_id);",
    // 4 to 5: Allow remote access and the browser port on Windows; the interface language's two
    // Chinese tags become region tags (`zh-Hans` to `zh-CN`, `zh-Hant` to `zh-TW`).
    "ALTER TABLE settings ADD COLUMN allow_remote_access INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE settings ADD COLUMN remote_access_port INTEGER;
     UPDATE settings SET interface_language = 'zh-CN' WHERE interface_language = 'zh-Hans';
     UPDATE settings SET interface_language = 'zh-TW' WHERE interface_language = 'zh-Hant';",
    // 5 to 6: Octoboard's memory, the entries a console's console sessions and a place's project
    // sessions keep, and the setting that turns it on; and the scheduled tasks with the records of
    // their runs (see `SCHEMA`).
    // Allow browser access, apart from Allow remote access, joins them, off; where the browser port
    // belonged to remote access (Windows) it then starts equal to the remote access the store had
    // (`run_migrations`), so the update changes nothing a user had on.
    concat!(
        step_5_to_6!(),
        " ALTER TABLE settings ADD COLUMN allow_browser_access INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE settings ADD COLUMN auto_approve_scheduled_task_changes INTEGER NOT NULL DEFAULT 0;"
    ),
    // 6 to 7: the colours the last client reported for a terminal's display, kept so that a
    // terminal started before any client has reported answers its program's colour queries with
    // them, and the records directories a session's launches selected through their environment
    // (see `SCHEMA`); and the session composer's queue of the user's unsent messages, with each
    // session's default send mode.
    "ALTER TABLE settings ADD COLUMN last_terminal_colors TEXT;
     ALTER TABLE sessions ADD COLUMN record_roots TEXT;
     ALTER TABLE sessions ADD COLUMN send_mode TEXT NOT NULL DEFAULT 'now';
     CREATE TABLE queued_messages (
         id         TEXT PRIMARY KEY,
         session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
         position   INTEGER NOT NULL,
         text       TEXT NOT NULL,
         images     TEXT NOT NULL,
         files      TEXT NOT NULL,
         command    INTEGER NOT NULL,
         mode       TEXT NOT NULL,
         failure    TEXT,
         created_at INTEGER NOT NULL,
         owned      TEXT NOT NULL DEFAULT '[]'
     );
     CREATE INDEX queued_messages_session_id ON queued_messages (session_id, position);",
    // 7 to 8: a scheduled task's switch for archiving the sessions its runs start, its catch-up
    // window (off for the tasks that exist), its script step, and the record of what a run's
    // script came to; and the switches for which notifications the user gets, those of a
    // scheduled task's run outcomes and of a session that starts waiting (see `SCHEMA`).
    "ALTER TABLE scheduled_tasks ADD COLUMN auto_archive INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE scheduled_tasks ADD COLUMN catch_up_hours INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE scheduled_tasks ADD COLUMN script TEXT;
     ALTER TABLE scheduled_task_runs ADD COLUMN script_outcome TEXT;
     ALTER TABLE settings ADD COLUMN notify_scheduled_task_failed INTEGER NOT NULL DEFAULT 1;
     ALTER TABLE settings ADD COLUMN notify_scheduled_task_condition_not_met INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE settings ADD COLUMN notify_scheduled_task_started INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE settings ADD COLUMN notify_session_waiting INTEGER NOT NULL DEFAULT 1;",
    // 8 to 9: the switch for approving a session's claim on unowned branches without asking.
    "ALTER TABLE settings ADD COLUMN auto_approve_branch_claims INTEGER NOT NULL DEFAULT 0;",
    // 9 to 10: a queued message is stored as its ordered segments (`MessageSegment`) alone, in
    // place of its text, images and files; a message queued before is ordered as it would have
    // been sent then: its images first, then its text, then its files on a line of their own,
    // apart from one another by a space. And the extension library's tables (see
    // `extension_tables`, and the rules table as it was then), and the switch for approving an agent's
    // change to it without asking.
    concat!(
        "DROP INDEX queued_messages_session_id;
     ALTER TABLE queued_messages RENAME TO queued_messages_v9;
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
     INSERT INTO queued_messages
         (id, session_id, position, segments, command, mode, failure, created_at, owned)
     SELECT id, session_id, position,
            (SELECT json_group_array(json(segment) ORDER BY part, at) FROM (
                 SELECT 0 AS part, key AS at,
                        json_object('kind', 'image', 'path', value) AS segment
                 FROM json_each(old.images)
                 UNION ALL
                 SELECT 1, 0, json_object('kind', 'text', 'text', old.text
                     || CASE WHEN json_array_length(old.files) > 0 THEN char(10) ELSE '' END)
                 WHERE old.text <> ''
                 UNION ALL
                 SELECT 2, key * 2, json_object('kind', 'text', 'text', ' ')
                 FROM json_each(old.files) WHERE key > 0
                 UNION ALL
                 SELECT 2, key * 2 + 1, json_object('kind', 'file', 'path', value)
                 FROM json_each(old.files))),
            command, mode, failure, created_at, owned
     FROM queued_messages_v9 AS old;
     DROP TABLE queued_messages_v9;\n",
        "ALTER TABLE settings ADD COLUMN auto_approve_extension_changes INTEGER NOT NULL DEFAULT 0;\n",
        extension_tables!(),
        // The versions as this version created them: without the servers' definitions.
        "CREATE TABLE extension_versions (
    id           TEXT PRIMARY KEY,
    package_id   TEXT NOT NULL REFERENCES extension_packages(id) ON DELETE CASCADE,
    version      TEXT,
    path         TEXT NOT NULL,
    installed_at INTEGER NOT NULL,
    skills       TEXT NOT NULL DEFAULT '[]',
    servers      TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX extension_versions_package_id ON extension_versions (package_id);
",
        // The rules as this version created them: one console, or none, on the row.
        "CREATE TABLE extension_rules (
    package_id    TEXT NOT NULL REFERENCES extension_packages(id) ON DELETE CASCADE,
    position      INTEGER NOT NULL,
    console_id    TEXT REFERENCES consoles(id) ON DELETE CASCADE,
    session_kinds TEXT NOT NULL CHECK (session_kinds IN ('console', 'project', 'both')),
    agents        TEXT,
    PRIMARY KEY (package_id, position)
);
CREATE INDEX extension_rules_console_id ON extension_rules (console_id);
"
    ),
    // 10 to 11: an extension rule names a set of consoles, in the table `extension_rule_consoles`,
    // in place of the one `console_id` of its row: a rule that named a console names that console
    // alone, and one that named none still names every console. A stored version keeps the
    // definitions of the MCP servers it declares (empty for those stored before, read at the
    // daemon's next start), and a plugin's servers can be given values and a sign-in (see
    // `plugin_server_tables`).
    concat!(
        "DROP INDEX extension_versions_package_id;
     ALTER TABLE extension_versions RENAME TO extension_versions_v10;\n",
        extension_versions_table!(),
        "INSERT INTO extension_versions (id, package_id, version, path, installed_at, skills, servers)
     SELECT id, package_id, version, path, installed_at, skills, servers
     FROM extension_versions_v10;
     DROP TABLE extension_versions_v10;\n",
        plugin_server_tables!(),
        "DROP INDEX extension_rules_console_id;
     ALTER TABLE extension_rules RENAME TO extension_rules_v10;\n",
        extension_rule_tables_v11!(),
        "INSERT INTO extension_rules (package_id, position, session_kinds, agents)
     SELECT package_id, position, session_kinds, agents FROM extension_rules_v10;
     INSERT INTO extension_rule_consoles (package_id, rule_position, position, console_id)
     SELECT package_id, position, 0, console_id FROM extension_rules_v10
     WHERE console_id IS NOT NULL;
     DROP TABLE extension_rules_v10;\n"
    ),
    // 11 to 12: when a session's status last changed (`Session::status_changed_at`), which sessions of one
    // status are ordered by. A session that has ended is dated by its end, the one moment its status is
    // known to have changed; any other by its start.
    "ALTER TABLE sessions ADD COLUMN status_changed_at INTEGER NOT NULL DEFAULT 0;
     UPDATE sessions SET status_changed_at = COALESCE(ended_at, started_at);",
    // 12 to 13: form revisions and a session's immutable default name.
    "ALTER TABLE pages ADD COLUMN content_revision INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE sessions ADD COLUMN default_title TEXT;",
    // 13 to 14: the unanswered question set of a session (see `SCHEMA`).
    "CREATE TABLE question_sets (
         session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
         id         TEXT NOT NULL UNIQUE,
         content    TEXT NOT NULL,
         submitting INTEGER NOT NULL DEFAULT 0 CHECK (submitting IN (0, 1)),
         created_at INTEGER NOT NULL
     );",
    // 14 to 15: keep child references pointing at the final table names while moving their
    // parents aside. Foreign keys are off for the whole migration. Columns are in v14 order
    // in each replacement, including providers this build does not register.
    concat!(
        direct_tables!(),
        "PRAGMA legacy_alter_table = ON;
     DROP TRIGGER delete_console_memory;
     DROP TRIGGER delete_rule_without_consoles;
     DROP TRIGGER protect_locked_session_delete;
     DROP TRIGGER protect_locked_session_archive;
     DROP INDEX sessions_project_id;
     DROP INDEX sessions_bound_to;
     DROP INDEX sessions_agent_session_id;
     DROP INDEX scheduled_tasks_project_id;
     ALTER TABLE projects RENAME TO projects_v14;
     ALTER TABLE sessions RENAME TO sessions_v14;
     ALTER TABLE scheduled_tasks RENAME TO scheduled_tasks_v14;
     ALTER TABLE extension_rules RENAME TO extension_rules_v14;
     PRAGMA legacy_alter_table = OFF;
     ALTER TABLE memories RENAME COLUMN console_id TO workspace_id;
     ALTER TABLE memory_ids RENAME COLUMN console_id TO workspace_id;\n",
        workspace_tables!(),
        extension_rule_tables!(),
        "INSERT INTO workspaces SELECT * FROM consoles ORDER BY rowid;
     INSERT INTO workspace_providers SELECT * FROM console_providers;
     INSERT INTO workspace_launches
     SELECT console_id, provider, CASE session_kind WHEN 'console' THEN 'hub' ELSE session_kind END,
            model, effort, compatibility FROM console_launches;
     INSERT INTO projects SELECT * FROM projects_v14 ORDER BY rowid;
     INSERT INTO sessions SELECT * FROM sessions_v14 ORDER BY rowid;
     UPDATE sessions SET kind = 'hub' WHERE kind = 'console';
     UPDATE sessions SET origin = 'session' WHERE origin = 'console';
     INSERT INTO scheduled_tasks SELECT * FROM scheduled_tasks_v14 ORDER BY rowid;
     INSERT INTO extension_rules
     SELECT package_id, position, CASE session_kinds WHEN 'console' THEN 'hub' ELSE session_kinds END,
            agents FROM extension_rules_v14;
     INSERT INTO extension_rule_workspaces SELECT * FROM extension_rule_consoles;
     DROP TABLE extension_rule_consoles;
     DROP TABLE extension_rules_v14;
     DROP TABLE scheduled_tasks_v14;
     DROP TABLE sessions_v14;
     DROP TABLE projects_v14;
     DROP TABLE console_launches;
     DROP TABLE console_providers;
     DROP TABLE consoles;"
    ),
    // 15 to 16: user-issued credentials for the external MCP listener.
    external_mcp_tables!(),
    // 16 to 17: the creator of a memory entry and scoped internet access to MCP.
    concat!(
        "ALTER TABLE memories ADD COLUMN creator_session_id TEXT;",
        internet_mcp_columns!()
    ),
];

/// Every table, index and trigger of the current schema.
pub(super) const SCHEMA: &str = concat!(
    external_mcp_tables!(),
    internet_mcp_columns!(),
    direct_tables!(),
    r#"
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
    creator_session_id TEXT,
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
"#,
    workspace_tables!(),
    extension_tables!(),
    extension_versions_table!(),
    plugin_server_tables!(),
    extension_rule_tables!()
);

/// The schema version the file at `conn` is at; 0 for a file never given a schema.
pub(super) fn user_version(conn: &Connection) -> Result<i64> {
    Ok(conn.pragma_query_value(None, "user_version", |row| row.get(0))?)
}

/// The `application_id` in the header of the file at `conn`; 0 for a file never given one.
fn application_id(conn: &Connection) -> Result<i64> {
    Ok(conn.pragma_query_value(None, "application_id", |row| row.get(0))?)
}

/// Decides what `Store::open` does with a database file that already exists, before it opens it
/// for use:
///
/// - holding no tables at all (an empty file, which `open` initializes): left as it is;
/// - with no `application_id` (0), a database written by a build from before the first release:
///   moved aside, so `open` starts a fresh one. The old file is renamed rather than deleted, so a
///   user who needs what was in it still has it on disk; see "The database's schema version" in
///   `docs/product/files-octoboard-owns.md`;
/// - with an `application_id` that is not [`APPLICATION_ID`]: refused and left in place, since it
///   is not this app's database and must not be moved, migrated or written to. This is judged
///   before the version, so a foreign file is never taken for a newer Octoboard one;
/// - at a version below 1 or newer than [`SCHEMA_VERSION`]: refused and left in place. This build
///   cannot read it, and the user may still have a build that does, so the file is not moved aside
///   for them; the message says how to do that by hand;
/// - at [`SCHEMA_VERSION`]: left as it is;
/// - at any version in between: copied aside as a backup, then brought up to date by
///   [`MIGRATIONS`] in one transaction, which a failure rolls back, leaving the file as it was.
pub(super) fn settle_existing_file(path: &Path) -> Result<()> {
    let (version, id) = {
        let conn = Connection::open(path).with_context(|| format!("opening {}", path.display()))?;
        let version = user_version(&conn)
            .with_context(|| format!("reading the schema version of {}", path.display()))?;
        let tables: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table'",
                [],
                |row| row.get(0),
            )
            .with_context(|| format!("listing the tables of {}", path.display()))?;
        if tables == 0 {
            // An empty file is initialized by `Store::open` only at version 0; at any other
            // version it would be left without a schema.
            if version != 0 {
                anyhow::bail!(
                    "the database at {} has no tables but is stamped with schema version \
                     {version}; rename that file to move it aside (nothing is deleted) and this \
                     build starts a fresh database in its place",
                    path.display()
                );
            }
            return Ok(());
        }
        let id = application_id(&conn)
            .with_context(|| format!("reading the application id of {}", path.display()))?;
        (version, id)
    };

    if id == 0 {
        return move_aside(path);
    }
    if id != APPLICATION_ID {
        anyhow::bail!(
            "the file at {} is not this app's database (its application id is {id}); it is \
             left as it is, so choose another data folder or move that file away",
            path.display()
        );
    }
    match version {
        SCHEMA_VERSION => Ok(()),
        1.. if version < SCHEMA_VERSION => migrate(path, version, MIGRATIONS),
        _ => anyhow::bail!(
            "the database at {} is at schema version {version}, which this build does not read \
             (it reads version {SCHEMA_VERSION}); rename that file to move it aside (nothing \
             is deleted) and this build starts a fresh database in its place",
            path.display()
        ),
    }
}

impl super::Store {
    /// The schema version this build reads and creates ([`SCHEMA_VERSION`]), which an update
    /// records for the build it replaces (`crate::self_update::record`).
    pub const SCHEMA_VERSION: i64 = SCHEMA_VERSION;

    /// The schema version of the database at `path`, read without changing it, while a daemon may
    /// hold it: what a rollback checks the previous build against. `None` where there is no
    /// database there or it cannot be read.
    pub fn peek_schema_version(path: &Path) -> Option<i64> {
        if !path.is_file() {
            return None;
        }
        let conn = Connection::open_with_flags(
            path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .ok()?;
        conn.busy_timeout(std::time::Duration::from_secs(1)).ok()?;
        user_version(&conn).ok()
    }

    /// The database at `path` opened to be read, as it is: nothing is created, moved aside or
    /// migrated, and no row is added, whether or not a daemon holds it. An error for a file that
    /// is not this app's database at the schema version this build reads, which `open` would
    /// change first.
    pub fn open_unchanged(path: &Path) -> Result<Self> {
        let conn = Connection::open_with_flags(
            path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .with_context(|| format!("opening {}", path.display()))?;
        conn.busy_timeout(std::time::Duration::from_secs(1))?;
        let id = application_id(&conn)
            .with_context(|| format!("reading the application id of {}", path.display()))?;
        let version = user_version(&conn)
            .with_context(|| format!("reading the schema version of {}", path.display()))?;
        if id != APPLICATION_ID || version != SCHEMA_VERSION {
            anyhow::bail!(
                "the database at {} is not at the schema version this build reads without \
                 changing it (it is at version {version}, and this build reads version \
                 {SCHEMA_VERSION})",
                path.display()
            );
        }
        Ok(Self {
            conn: std::sync::Arc::new(std::sync::Mutex::new(conn)),
            grant: None,
            #[cfg(test)]
            before_commit: Default::default(),
            #[cfg(test)]
            before_access: Default::default(),
        })
    }

    /// The copies [`migrate`] made of the database at `path` before migrating it from schema
    /// version `version`, newest first: what a build that reads `version` can be given back.
    pub fn migration_backups(path: &Path, version: i64) -> Vec<PathBuf> {
        let name = format!("{}.pre-v{version}", file_name(path));
        let Ok(entries) = path.parent().unwrap_or_else(|| Path::new(".")).read_dir() else {
            return Vec::new();
        };
        let mut found: Vec<(std::time::SystemTime, PathBuf)> = entries
            .flatten()
            .filter_map(|entry| {
                let file_name = entry.file_name().to_string_lossy().into_owned();
                let is_backup = is_backup_named(&name, &file_name)
                    && !SIDECARS.iter().any(|suffix| file_name.ends_with(suffix));
                let meta = entry.metadata().ok().filter(|meta| meta.is_file())?;
                is_backup.then(|| {
                    (
                        meta.modified().unwrap_or(std::time::UNIX_EPOCH),
                        entry.path(),
                    )
                })
            })
            .collect();
        found.sort_by(|a, b| b.cmp(a));
        found.into_iter().map(|(_, path)| path).collect()
    }
}

/// The files SQLite keeps beside a database while it is in use, by the suffix added to its name:
/// the write-ahead log, its index, and the rollback journal.
const SIDECARS: [&str; 3] = ["-wal", "-shm", "-journal"];

fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    path.with_file_name(format!("{}{suffix}", file_name(path)))
}

/// Writes what the write-ahead log of the database at `path` holds into the file itself, so the
/// file alone has every committed row. A database not in WAL mode has nothing to write. Refused
/// while another connection keeps the log from being written back, since then the file alone is
/// not the whole database.
fn checkpoint(path: &Path) -> Result<()> {
    let conn = Connection::open(path).with_context(|| format!("opening {}", path.display()))?;
    let busy: i64 = conn
        .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))
        .with_context(|| format!("writing the log of {} into it", path.display()))?;
    if busy != 0 {
        anyhow::bail!(
            "the database at {} is in use by another process; quit it and start again",
            path.display()
        );
    }
    Ok(())
}

/// `<name>` next to `path` if neither it nor any of its [`SIDECARS`] exists, otherwise the first
/// free `<name>-<n>`, counting from 2, so nothing already there is overwritten.
fn unused_name(path: &Path, name: &str) -> std::io::Result<PathBuf> {
    let mut candidate = path.with_file_name(name);
    let mut attempt = 1;
    while !name_is_free(&candidate)? {
        attempt += 1;
        candidate = path.with_file_name(format!("{name}-{attempt}"));
    }
    Ok(candidate)
}

fn name_is_free(path: &Path) -> std::io::Result<bool> {
    for candidate in std::iter::once(path.to_path_buf())
        .chain(SIDECARS.iter().map(|suffix| sidecar(path, suffix)))
    {
        if entry_exists(&candidate)? {
            return Ok(false);
        }
    }
    Ok(true)
}

fn entry_exists(path: &Path) -> std::io::Result<bool> {
    match std::fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err),
    }
}

/// Renames the pre-release database at `path` to `<name>.superseded-<Unix seconds>` beside it
/// (see [`unused_name`] for a name already taken), so `Store::open` starts a fresh one in its
/// place. The log is written back into the file first, so the renamed file is a complete copy on
/// its own; any [`SIDECARS`] still there move with it under the new name, before the file itself,
/// so none is left for the fresh database to pick up. Nothing is deleted, and nothing in the file
/// changes beyond its log being written back.
fn move_aside(path: &Path) -> Result<()> {
    checkpoint(path)?;
    let moved_aside = unused_name(
        path,
        &format!("{}.superseded-{}", file_name(path), crate::time::now_secs()),
    )
    .with_context(|| format!("finding a free name beside {}", path.display()))?;
    let moving = |from: &Path, to: &Path| {
        std::fs::rename(from, to).with_context(|| {
            format!(
                "moving the pre-release database {} aside to {}",
                from.display(),
                to.display()
            )
        })
    };
    for suffix in SIDECARS {
        let from = sidecar(path, suffix);
        if entry_exists(&from)? {
            moving(&from, &sidecar(&moved_aside, suffix))?;
        }
    }
    moving(path, &moved_aside)?;
    tracing::warn!(
        old = %moved_aside.display(),
        new = %path.display(),
        "the database at this path is from a build before the first release; moved it aside and \
         starting a fresh one in its place"
    );
    Ok(())
}

/// Brings the database at `path`, at schema version `version`, up to the version `steps` lead to
/// (`steps[n - 1]` takes version `n` to `n + 1`, as in [`MIGRATIONS`]): backs the file up first,
/// with no connection open on it and its log written into it, then runs the pending steps and the
/// stamping in one transaction. Foreign keys are off for it, as a rebuilt table needs, and the rows
/// still have to satisfy them when it ends. A step that fails rolls the transaction back, leaving
/// the file as it was, and the error names the backup. A backup already identical to the file is
/// reused, so retrying after a failure does not pile up copies.
fn migrate(path: &Path, version: i64, steps: &[&str]) -> Result<()> {
    let target = i64::try_from(steps.len())? + 1;
    checkpoint(path)?;
    let backup = match identical_backup(path, version)
        .with_context(|| format!("looking for an earlier backup of {}", path.display()))?
    {
        Some(existing) => existing,
        None => {
            let backup = backup_path(path, version)
                .with_context(|| format!("finding a backup name for {}", path.display()))?;
            write_backup(path, &backup).with_context(|| {
                format!(
                    "backing up the database {} to {} before migrating it",
                    path.display(),
                    backup.display()
                )
            })?;
            backup
        }
    };
    run_migrations(path, version, steps, target).with_context(|| {
        format!(
            "migrating the database at {} from schema version {version} to {target} failed and \
             left it as it was; a copy from before is at {}",
            path.display(),
            backup.display()
        )
    })?;
    tracing::info!(
        database = %path.display(),
        backup = %backup.display(),
        from = version,
        to = target,
        "migrated the database to the current schema version"
    );
    Ok(())
}

fn run_migrations(path: &Path, version: i64, steps: &[&str], target: i64) -> Result<()> {
    let mut conn = Connection::open(path).with_context(|| format!("opening {}", path.display()))?;
    // The pragma has no effect inside a transaction.
    conn.pragma_update(None, "foreign_keys", "OFF")?;
    let tx = conn.transaction()?;
    for (index, step) in steps.iter().enumerate().skip(usize::try_from(version - 1)?) {
        tx.execute_batch(step)?;
        if index + 1 == BROWSER_ACCESS_STEP
            && crate::platform::BROWSER_ACCESS_STARTS_FROM_REMOTE_ACCESS
        {
            tx.execute_batch(CARRY_BROWSER_ACCESS)?;
        }
    }
    let violations: i64 =
        tx.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
            row.get(0)
        })?;
    if violations > 0 {
        anyhow::bail!("{violations} rows refer to a row that does not exist");
    }
    tx.pragma_update(None, "application_id", APPLICATION_ID)?;
    tx.pragma_update(None, "user_version", target)?;
    tx.commit()?;
    // `foreign_keys` stays off: the connection is dropped on return, and `Store::open` opens a
    // fresh one with it on.
    Ok(())
}

/// The existing backup of the database at `path`, at schema version `version`, whose content is
/// the file's current content: `<name>.pre-v<version>` or one of its timestamped siblings.
fn identical_backup(path: &Path, version: i64) -> Result<Option<PathBuf>> {
    let name = format!("{}.pre-v{version}", file_name(path));
    let size = path.metadata()?.len();
    let current = std::fs::read(path)?;
    for entry in path.parent().unwrap_or_else(|| Path::new(".")).read_dir()? {
        let candidate = entry?.path();
        let candidate_name = candidate.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if is_backup_named(&name, candidate_name)
            && candidate.metadata().is_ok_and(|m| m.len() == size)
            && std::fs::read(&candidate).is_ok_and(|bytes| bytes == current)
        {
            return Ok(Some(candidate));
        }
    }
    Ok(None)
}

/// Whether `candidate` is the name of a backup called `name` (`<db>.pre-v<N>`): that name, or one
/// of its timestamped siblings (`<name>-<n>`). Not a `.partial` file, a copy that may never have
/// finished, whatever its bytes.
fn is_backup_named(name: &str, candidate: &str) -> bool {
    !candidate.ends_with(".partial")
        && (candidate == name
            || candidate
                .strip_prefix(name)
                .is_some_and(|rest| rest.starts_with('-')))
}

/// Copies `path` to `backup` so that `backup` is either absent or complete: the copy is written
/// and synced under a `.partial` name, then renamed into place.
fn write_backup(path: &Path, backup: &Path) -> Result<()> {
    let partial = backup.with_file_name(format!("{}.partial", file_name(backup)));
    match std::fs::remove_file(&partial) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error.into()),
        _ => {}
    }
    std::fs::copy(path, &partial)?;
    std::fs::OpenOptions::new()
        .write(true)
        .open(&partial)?
        .sync_all()?;
    std::fs::rename(&partial, backup)?;
    Ok(())
}

/// Where the backup of the database at `path`, at schema version `version`, goes: next to it as
/// `<name>.pre-v<version>`, with the time added when an earlier backup already has that name, so
/// no backup is overwritten.
fn backup_path(path: &Path, version: i64) -> std::io::Result<PathBuf> {
    let name = format!("{}.pre-v{version}", file_name(path));
    let candidate = path.with_file_name(&name);
    if name_is_free(&candidate)? {
        Ok(candidate)
    } else {
        unused_name(path, &format!("{name}-{}", crate::time::now_secs()))
    }
}

fn file_name(path: &Path) -> &str {
    path.file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("octoboard.db")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Store;

    use crate::store::test_support::*;

    /// The names of the files in `path`'s directory that are databases moved aside.
    fn moved_aside(path: &Path) -> Vec<String> {
        path.parent()
            .unwrap()
            .read_dir()
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| {
                name.starts_with("octoboard.db.superseded-")
                    && !SIDECARS.iter().any(|suffix| name.ends_with(suffix))
            })
            .collect()
    }

    /// A new database is stamped with the schema version, and reopening it keeps its data and
    /// moves nothing aside.
    #[test]
    fn a_new_database_is_stamped_and_reopening_it_keeps_its_data() {
        let path = temp_db("fresh-version");
        {
            let store = Store::open(&path).expect("store");
            assert_eq!(user_version(&store.lock()).unwrap(), SCHEMA_VERSION);
            store
                .insert_workspace(&workspace(None, None, None))
                .expect("workspace");
        }
        let store = Store::open(&path).expect("reopened");
        assert_eq!(user_version(&store.lock()).unwrap(), SCHEMA_VERSION);
        assert!(store.get_workspace("workspace-1").unwrap().is_some());
        assert!(moved_aside(&path).is_empty());
    }

    /// A database from a build before the first release (tables in it, no application id) is
    /// moved aside rather than opened or deleted, at whatever version it records, and the daemon
    /// comes up on a fresh one at the original path.
    #[test]
    fn a_pre_release_database_is_moved_aside_and_a_fresh_one_opened() {
        for version in [0, 1, 2, 3] {
            let path = temp_db(&format!("pre-release-v{version}"));
            {
                let conn = Connection::open(&path).expect("old database");
                conn.execute_batch(
                    "CREATE TABLE consoles (id TEXT PRIMARY KEY, name TEXT NOT NULL);
                     INSERT INTO consoles VALUES ('console-1', 'Old');",
                )
                .expect("old schema");
                conn.pragma_update(None, "user_version", version)
                    .expect("version");
            }

            let store = Store::open(&path).expect("opens a fresh database in its place");
            assert_eq!(user_version(&store.lock()).unwrap(), SCHEMA_VERSION);
            assert_eq!(application_id(&store.lock()).unwrap(), APPLICATION_ID);
            assert!(store.get_workspace("console-1").unwrap().is_none());
            assert_eq!(
                moved_aside(&path).len(),
                1,
                "v{version}: the old file is kept, not deleted"
            );
            let kept = path.with_file_name(&moved_aside(&path)[0]);
            let old = Connection::open(&kept).expect("moved-aside file");
            let name: String = old
                .query_row(
                    "SELECT name FROM consoles WHERE id = 'console-1'",
                    [],
                    |row| row.get(0),
                )
                .expect("the old row is still there");
            assert_eq!(name, "Old");
            assert_eq!(user_version(&old).unwrap(), version);
        }
    }

    /// A file that is not a SQLite database makes `open` fail and is left byte for byte as it was.
    #[test]
    fn a_file_that_is_not_a_database_is_refused_and_left_alone() {
        let path = temp_db("not-a-database");
        let bytes = b"this is not a sqlite database, only text padded out to more than a header's worth of bytes"
            .to_vec();
        std::fs::write(&path, &bytes).expect("file");

        let error = Store::open(&path).err().expect("refused");
        assert!(
            format!("{error:#}").contains("reading the schema version of"),
            "{error:#}"
        );
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        assert!(moved_aside(&path).is_empty());
    }

    /// An existing file with no tables is initialized in place, not moved aside.
    #[test]
    fn an_empty_database_file_is_initialized_in_place() {
        let path = temp_db("empty-file");
        drop(Connection::open(&path).expect("empty database"));
        assert!(path.exists());

        let store = Store::open(&path).expect("initialized");
        assert_eq!(user_version(&store.lock()).unwrap(), SCHEMA_VERSION);
        assert!(moved_aside(&path).is_empty());
    }

    /// A database opened to be read as it is reads at this build's schema version, and writes
    /// nothing; one an ordinary open would migrate first is refused and left at its version, with
    /// no backup made.
    #[test]
    fn a_database_opened_unchanged_is_neither_migrated_nor_written() {
        let path = temp_db("unchanged");
        drop(Store::open(&path).expect("a current database"));
        let before = std::fs::read(&path).unwrap();
        let store = Store::open_unchanged(&path).expect("reads as it is");
        assert!(store.list_accounts().unwrap().is_empty());
        assert!(
            store.lock().execute("DELETE FROM settings", []).is_err(),
            "opened to be read only"
        );
        drop(store);
        assert_eq!(std::fs::read(&path).unwrap(), before);

        Connection::open(&path)
            .unwrap()
            .pragma_update(None, "user_version", SCHEMA_VERSION - 1)
            .expect("an earlier version");
        let error = Store::open_unchanged(&path).err().expect("refused");
        assert!(
            error.to_string().contains(&format!(
                "it is at version {}, and this build reads version {SCHEMA_VERSION}",
                SCHEMA_VERSION - 1
            )),
            "{error:#}"
        );
        assert_eq!(
            Store::peek_schema_version(&path),
            Some(SCHEMA_VERSION - 1),
            "left at its version"
        );
        assert!(Store::migration_backups(&path, SCHEMA_VERSION - 1).is_empty());
        assert!(Store::open_unchanged(&path.with_file_name("absent.db")).is_err());
        assert!(!path.with_file_name("absent.db").exists());
    }

    /// A file with no tables but a version stamped on it is refused rather than opened without a
    /// schema.
    #[test]
    fn an_empty_file_with_a_version_is_refused() {
        let path = temp_db("empty-stamped");
        {
            let conn = Connection::open(&path).expect("empty database");
            conn.pragma_update(None, "user_version", SCHEMA_VERSION + 1)
                .expect("version");
        }

        let error = Store::open(&path).err().expect("refused");
        assert!(error.to_string().contains("has no tables"), "{error:#}");
        assert!(path.exists());
    }

    /// A database at a schema version this build does not read is refused and left where it is,
    /// with the way to move it aside by hand.
    #[test]
    fn a_database_from_a_newer_build_is_refused_and_left_alone() {
        let path = temp_db("newer-version");
        {
            let conn = Connection::open(&path).expect("database");
            conn.execute_batch("CREATE TABLE consoles (id TEXT PRIMARY KEY);")
                .expect("schema");
            conn.pragma_update(None, "application_id", APPLICATION_ID)
                .expect("application id");
            conn.pragma_update(None, "user_version", SCHEMA_VERSION + 1)
                .expect("version");
        }

        let error = Store::open(&path).err().expect("refused");
        let message = error.to_string();
        assert!(message.contains(&path.display().to_string()), "{message}");
        assert!(message.contains("rename that file"), "{message}");
        assert!(message.contains("nothing is deleted"), "{message}");
        assert!(path.exists());
        assert!(moved_aside(&path).is_empty());
    }

    /// The schema of every version before the current one, each kept as `schema/v{N}.sql`:
    /// `PAST_SCHEMAS[n - 1]` is version `n`.
    const PAST_SCHEMAS: [&str; (SCHEMA_VERSION - 1) as usize] = [
        include_str!("schema/v1.sql"),
        include_str!("schema/v2.sql"),
        include_str!("schema/v3.sql"),
        include_str!("schema/v4.sql"),
        include_str!("schema/v5.sql"),
        include_str!("schema/v6.sql"),
        include_str!("schema/v7.sql"),
        include_str!("schema/v8.sql"),
        include_str!("schema/v9.sql"),
        include_str!("schema/v10.sql"),
        include_str!("schema/v11.sql"),
        include_str!("schema/v12.sql"),
        include_str!("schema/v13.sql"),
        include_str!("schema/v14.sql"),
        include_str!("schema/v15.sql"),
        include_str!("schema/v16.sql"),
    ];

    fn past_database(path: &Path, version: usize) -> Connection {
        let conn = Connection::open(path).expect("past database");
        conn.execute_batch(PAST_SCHEMAS[version - 1])
            .unwrap_or_else(|e| panic!("v{version} schema: {e}"));
        conn.pragma_update(None, "user_version", version as i64)
            .expect("version");
        conn.pragma_update(None, "application_id", APPLICATION_ID)
            .expect("application id");
        conn
    }

    /// The files next to `path` that are backups from before a migration.
    fn backups(path: &Path) -> Vec<PathBuf> {
        path.parent()
            .unwrap()
            .read_dir()
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|file| {
                file.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("octoboard.db.pre-v")
            })
            .collect()
    }

    /// The `sqlite_master` entries of the database at `path`, with each statement's whitespace
    /// made uniform.
    fn master(path: &Path) -> Vec<(String, String, String, Option<String>)> {
        let conn = Connection::open(path).expect("database");
        let mut stmt = conn
            .prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name")
            .unwrap();
        let rows = stmt
            .query_map([], |row| {
                let sql: Option<String> = row.get(3)?;
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    sql.map(|sql| sql.split_whitespace().collect::<Vec<_>>().join(" ")),
                ))
            })
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        rows
    }

    /// Every migration is one step from a version to the next, so there is one fewer than there
    /// are versions.
    #[test]
    fn there_is_one_migration_for_each_version_but_the_first() {
        assert_eq!(MIGRATIONS.len() as i64, SCHEMA_VERSION - 1);
    }

    /// A new database carries Octoboard's application id.
    #[test]
    fn a_new_database_carries_the_application_id() {
        let path = temp_db("fresh-application-id");
        let store = Store::open(&path).expect("store");
        assert_eq!(application_id(&store.lock()).unwrap(), APPLICATION_ID);
    }

    /// An empty database at every past version, once migrated, has exactly the shape a new one has.
    #[test]
    fn every_past_schema_migrates_to_the_shape_of_a_new_database() {
        let fresh = temp_db("past-fresh");
        drop(Store::open(&fresh).expect("fresh"));
        for version in 1..=PAST_SCHEMAS.len() {
            let path = temp_db(&format!("past-v{version}"));
            drop(past_database(&path, version));
            drop(Store::open(&path).unwrap_or_else(|e| panic!("v{version}: {e:#}")));
            assert_eq!(master(&path), master(&fresh), "v{version}");
        }
    }

    #[test]
    fn migrating_v16_preserves_old_memory_without_a_creator_session() {
        use crate::protocol::MemoryScope;

        let path = temp_db("v16-to-memory-source");
        past_database(&path, 16)
            .execute(
                "INSERT INTO memories (workspace_id, id, summary, content, local, created_at,
                     updated_at, updated_by, updated_by_agent, version)
                 VALUES ('workspace-1', 'oldentry', 'Kept summary', 'Kept content', 1, 10, 20, 'agent', 'codex', 2)",
                [],
            )
            .unwrap();
        let store = Store::open(&path).unwrap();
        let scope = MemoryScope::Workspace {
            workspace_id: "workspace-1".to_string(),
        };
        let entry = store
            .get_memory(&scope, "oldentry")
            .unwrap()
            .expect("legacy entry");
        assert_eq!(
            (entry.summary.as_str(), entry.content.as_str()),
            ("Kept summary", "Kept content"),
        );
        assert_eq!((entry.local, entry.version), (true, 2));
        assert_eq!(entry.creator_session_id, None);
    }

    #[test]
    fn migrating_v15_keeps_browser_settings_and_starts_with_no_mcp_access() {
        let path = temp_db("v15-to-external-mcp");
        past_database(&path, 15)
            .execute(
                "INSERT INTO settings (id, allow_browser_access) VALUES ('singleton', 1)",
                [],
            )
            .unwrap();
        let store = Store::open(&path).unwrap();
        assert!(store.allow_browser_access().unwrap());
        assert_eq!(store.external_mcp_settings().unwrap(), (false, None));
        assert!(store.external_mcp_tokens().unwrap().is_empty());
    }

    #[test]
    fn migrating_v14_keeps_workspace_data_and_the_order_and_scope_of_rules() {
        use crate::protocol::{ExtensionSessionKinds, Origin, SessionKind};

        let path = temp_db("migrate-workspaces");
        past_database(&path, 14)
            .execute_batch(
                r#"INSERT INTO consoles
                       (id, name, workdir, default_agent, created_at, console_session_prompt,
                        next_console_session_ordinal)
                   VALUES ('workspace-1', 'Main', '/consoles/workspace-1', 'claude', 1, 'Keep console', 73),
                          ('w2', 'Other', '/other', 'claude', 2, NULL, 1);
                   INSERT INTO console_providers VALUES ('workspace-1', 'retired', 'a');
                   INSERT INTO console_launches VALUES
                       ('workspace-1', 'retired', 'console', 'model', 'effort', '{}'),
                       ('workspace-1', 'retired', 'project', 'project-model', NULL, NULL);
                   INSERT INTO projects (id, console_id, host_id, name, path, source)
                   VALUES ('p', 'workspace-1', 'local', 'Project', '/project', 'local');
                   INSERT INTO sessions
                       (id, agent, console_id, project_id, host_id, kind, origin, title, status,
                        role, started_at, bound_to, ordinal)
                   VALUES ('h', 'claude', 'workspace-1', NULL, 'local', 'console', 'user', 'Title',
                           'idle', 'coordinator', 1, NULL, 4),
                          ('child', 'claude', 'workspace-1', 'p', 'local', 'project', 'console',
                           'Child', 'idle', 'worker', 2, 'h', NULL);
                   INSERT INTO scheduled_tasks
                       (id, console_id, project_id, prompt, schedule, created_at, updated_at, bound_to)
                   VALUES ('t', 'workspace-1', 'p', 'task', '{"kind":"manual"}', 1, 1, 'h');
                   INSERT INTO memories
                       (console_id, id, summary, content, created_at, updated_at, updated_by, version)
                   VALUES ('w2', 'entry', 'summary', 'content', 1, 2, 'user', 3);
                   INSERT INTO memory_ids (console_id, id) VALUES ('w2', 'entry'), ('w2', 'deleted');
                   INSERT INTO extension_packages
                       (id, kind, origin, name, current_version, created_at, rules_revision)
                   VALUES ('lint', 'skill', 'import', 'lint', 'lint-v', 1, 4);
                   INSERT INTO extension_rules VALUES ('lint', 0, 'console', NULL),
                       ('lint', 1, 'project', '[]'), ('lint', 2, 'both', NULL);
                   INSERT INTO extension_rule_consoles VALUES
                       ('lint', 0, 1, 'workspace-1'), ('lint', 0, 0, 'w2'), ('lint', 1, 0, 'w2');"#,
            )
            .unwrap();

        let store = Store::open(&path).unwrap();
        let copies = backups(&path);
        assert_eq!(copies.len(), 1);
        assert_eq!(Store::peek_schema_version(&copies[0]), Some(14));
        let record = store.require_workspace("workspace-1").unwrap();
        assert_eq!(record.workdir, "/consoles/workspace-1");
        assert_eq!(record.hub_session_prompt.as_deref(), Some("Keep console"));
        assert_eq!(store.require_project("p").unwrap().workspace_id, record.id);
        let parent = store.require_session("h").unwrap();
        assert_eq!(parent.kind, SessionKind::Hub);
        assert_eq!(parent.origin, Origin::User);
        assert_eq!(parent.ordinal, Some(4));
        let child = store.require_session("child").unwrap();
        assert_eq!(child.kind, SessionKind::Project);
        assert_eq!(child.origin, Origin::Session);
        assert_eq!(child.bound_to.as_deref(), Some("h"));
        let next = store.insert_hub_session(hub_session("new"), None).unwrap();
        assert_eq!(next.ordinal, Some(73));
        let task = store.get_scheduled_task("t").unwrap().unwrap();
        assert_eq!(task.workspace_id, record.id);
        assert_eq!(task.project_id.as_deref(), Some("p"));
        assert_eq!(task.launch.bound_to.as_deref(), Some("h"));
        let count = |sql| {
            store
                .lock()
                .query_row::<i64, _, _>(sql, [], |row| row.get(0))
                .unwrap()
        };
        assert_eq!(count("SELECT count(*) FROM workspace_launches JOIN workspace_providers
                          USING (workspace_id, provider) WHERE provider = 'retired' AND account_id = 'a'
                          AND ((session_kind = 'hub' AND model = 'model' AND effort = 'effort'
                                AND compatibility = '{}')
                            OR (session_kind = 'project' AND model = 'project-model'))"), 2);
        assert_eq!(
            count("SELECT count(*) FROM memories WHERE workspace_id = 'w2' AND version = 3"),
            1
        );
        assert_eq!(
            count("SELECT count(*) FROM memory_ids WHERE workspace_id = 'w2'"),
            2
        );
        let rules = store.extension_rules_at_revision("lint").unwrap();
        assert_eq!(rules.revision, 4);
        assert_eq!(rules.rules[0].session_kinds, ExtensionSessionKinds::Hub);
        assert_eq!(
            rules.rules[0].workspace_ids,
            Some(vec!["w2".to_string(), record.id.clone()])
        );
        assert_eq!(rules.rules[1].agents, Some(Vec::new()));
        assert_eq!(rules.rules[2].workspace_ids, None);
        assert_eq!(store.delete_workspace("w2").unwrap(), ["lint"]);
        let remaining = store.extension_rules("lint").unwrap();
        assert_eq!(remaining.len(), 2);
        assert_eq!(remaining[0].workspace_ids, Some(vec![record.id]));
        assert_eq!(remaining[1], rules.rules[2]);
        assert_eq!(count("SELECT count(*) FROM memories"), 0);
        assert_eq!(count("SELECT count(*) FROM memory_ids"), 0);
    }

    /// Upgrading from version 3, which kept a page as an HTML document, discards every page: there
    /// is no tree to read an HTML page as, and the new table has the shape of a fresh database's.
    #[test]
    fn migrating_a_version_3_database_discards_its_html_pages() {
        let path = temp_db("migrate-pages");
        {
            let conn = past_database(&path, 3);
            // The page's session is not stored: what is read is the page table alone.
            conn.pragma_update(None, "foreign_keys", false)
                .expect("foreign keys");
            conn.execute(
                "INSERT INTO pages (id, session_id, html, created_at)
                 VALUES ('page-1', 'session-1', '<p>old</p>', 1)",
                [],
            )
            .expect("an HTML page");
        }

        let store = Store::open(&path).expect("migrated");
        assert_eq!(user_version(&store.lock()).unwrap(), SCHEMA_VERSION);
        assert!(store.list_pages("session-1").unwrap().is_empty());
        assert!(store.get_page("page-1").unwrap().is_none());
        let columns: Vec<String> = store
            .lock()
            .prepare("SELECT name FROM pragma_table_info('pages') ORDER BY cid")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(
            columns,
            [
                "id",
                "session_id",
                "content",
                "submission",
                "submission_revision",
                "created_at",
                "content_revision"
            ]
        );
    }

    /// Migrating a version 5 database keeps its workspaces and gives it the scheduled tasks, none
    /// yet, which a workspace's task can then be stored in.
    #[test]
    fn migrating_a_version_5_database_adds_the_scheduled_tasks() {
        let path = temp_db("migrate-scheduled-v5");
        {
            let conn = past_database(&path, 5);
            conn.execute_batch(
                "INSERT INTO consoles (id, name, workdir, default_agent, created_at)
                 VALUES ('console-1', 'Console', '/tmp/console-1', 'claude', 1);",
            )
            .expect("a workspace");
        }

        let store = Store::open(&path).expect("migrated");
        assert_eq!(user_version(&store.lock()).unwrap(), SCHEMA_VERSION);
        assert!(store.get_workspace("console-1").unwrap().is_some());
        assert!(store.list_scheduled_tasks().unwrap().is_empty());
        let task = crate::protocol::ScheduledTask {
            id: "task-1".to_string(),
            workspace_id: "console-1".to_string(),
            project_id: None,
            launch: Default::default(),
            prompt: "Run".to_string(),
            schedule: crate::protocol::Schedule::Manual,
            enabled: true,
            created_at: 1,
            updated_at: 1,
            next_run_at: None,
            last_run_at: None,
            auto_archive: false,
            catch_up_hours: 0,
            script: None,
            script_running: false,
            run_sessions: vec![],
        };
        store.insert_scheduled_task(&task).unwrap();
        assert_eq!(store.list_scheduled_tasks().unwrap(), [task]);
    }

    /// Migrating a version 8 database keeps its settings and branch records and gives the switch
    /// for approving branch claims without asking its default, off, which can then be turned on.
    #[test]
    fn migrating_a_version_8_database_keeps_its_data_and_adds_the_branch_claim_switch_off() {
        let path = temp_db("migrate-branch-claims-v8");
        {
            let conn = past_database(&path, 8);
            conn.execute_batch(
                "INSERT INTO settings (id, auto_pull_repositories, interface_language,
                                       auto_approve_session_requests, auto_approve_resume_requests)
                 VALUES ('singleton', 1, 'ja', 1, 1);
                 INSERT INTO branch_origins
                     (repository, branch, created_at, birth_commit, birth_time,
                      responsible_session_id, responsible_since, responsible_title)
                 VALUES ('/r/.git', 'topic', 7000, 'abc', 7, 'session-1', 7000, 'Title');",
            )
            .expect("data");
        }

        let store = Store::open(&path).expect("migrated");
        assert_eq!(user_version(&store.lock()).unwrap(), SCHEMA_VERSION);
        assert!(!store.auto_approve_branch_claims().unwrap());
        let settings = store.get_settings().unwrap();
        assert!(!settings.auto_approve_branch_claims);
        assert!(settings.auto_pull_repositories);
        assert!(settings.auto_approve_session_requests);
        assert!(settings.auto_approve_resume_requests);
        assert_eq!(settings.interface_language.as_deref(), Some("ja"));
        let rows = store.branch_origins("/r/.git").unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].branch, "topic");
        assert_eq!(rows[0].responsible_session, "session-1");
        let backup = backups(&path);
        assert_eq!(backup.len(), 1);
        assert_eq!(
            user_version(&Connection::open(&backup[0]).unwrap()).unwrap(),
            8
        );
        assert!(store.set_auto_approve_branch_claims(true).unwrap());
        assert!(store.auto_approve_branch_claims().unwrap());
    }

    /// Migrating a version 9 database stores each queued message as its segments, ordered as it
    /// would have been sent then: its images first, then its text, then its files on a line of
    /// their own, apart from one another by a space; the rest of the row stays.
    #[test]
    fn migrating_a_version_9_database_orders_queued_messages_images_text_then_files() {
        use crate::protocol::{MessageSegment, QueuedMode};
        let path = temp_db("migrate-queued-segments-v9");
        {
            let conn = past_database(&path, 9);
            conn.execute_batch(
                r#"INSERT INTO consoles (id, name, workdir, default_agent, created_at)
                   VALUES ('console-1', 'Console', '/work', 'claude', 0);
                   INSERT INTO sessions (id, agent, console_id, host_id, kind, origin, title,
                                         status, role, started_at)
                   VALUES ('s', 'claude', 'console-1', 'local', 'console', 'user', 't', 'idle',
                           'coordinator', 0);
                   INSERT INTO queued_messages
                       (id, session_id, position, text, images, files, command, mode, failure,
                        created_at, owned)
                   VALUES
                       ('a', 's', 0, 'look', '["/a.png","/b.png"]', '["x.md","my y.md"]', 0,
                        'when_idle', NULL, 5, '["/a.png"]'),
                       ('b', 's', 1, '', '[]', '["x.md"]', 0, 'manual', NULL, 6, '[]'),
                       ('c', 's', 2, '/compact', '[]', '[]', 1, 'manual', NULL, 7, '[]');"#,
            )
            .expect("rows");
        }

        let store = Store::open(&path).expect("migrated");
        assert_eq!(user_version(&store.lock()).unwrap(), SCHEMA_VERSION);
        let image = |path: &str| MessageSegment::Image {
            path: path.to_string(),
        };
        let text = |text: &str| MessageSegment::Text {
            text: text.to_string(),
        };
        let file = |path: &str| MessageSegment::File {
            path: path.to_string(),
        };
        let queue = &store.load_queued_messages().unwrap()["s"];
        let ids: Vec<&str> = queue.iter().map(|message| message.id.as_str()).collect();
        assert_eq!(ids, ["a", "b", "c"]);
        assert_eq!(
            queue[0].segments,
            [
                image("/a.png"),
                image("/b.png"),
                text("look\n"),
                file("x.md"),
                text(" "),
                file("my y.md"),
            ]
        );
        assert_eq!(
            (queue[0].mode, queue[0].created_at),
            (QueuedMode::WhenIdle, 5)
        );
        assert_eq!(queue[1].segments, [file("x.md")]);
        assert_eq!(queue[2].segments, [text("/compact")]);
        assert!(queue[2].command);
        assert_eq!(
            store
                .load_queued_owned()
                .unwrap()
                .get("a")
                .map(|(session, paths)| (session.as_str(), paths.as_slice())),
            Some(("s", &["/a.png".to_string()][..]))
        );
    }

    /// Migrating a version 11 database dates each session's last change of status by when it ended, or,
    /// with no end, when it started.
    #[test]
    fn migrating_a_version_11_database_dates_each_sessions_status_by_its_end_or_start() {
        let path = temp_db("migrate-status-changed-at-v11");
        {
            let conn = past_database(&path, 11);
            conn.execute_batch(
                r#"INSERT INTO consoles (id, name, workdir, default_agent, created_at)
                   VALUES ('console-1', 'Console', '/work', 'claude', 0);
                   INSERT INTO sessions (id, agent, console_id, host_id, kind, origin, title,
                                         status, role, started_at, ended_at)
                   VALUES ('running', 'claude', 'console-1', 'local', 'console', 'user', 't', 'idle',
                           'coordinator', 100, NULL),
                          ('ended', 'claude', 'console-1', 'local', 'console', 'user', 't', 'archived',
                           'coordinator', 100, 500);"#,
            )
            .expect("rows");
        }

        let store = Store::open(&path).expect("migrated");
        assert_eq!(user_version(&store.lock()).unwrap(), SCHEMA_VERSION);
        let at = |id: &str| store.get_session(id).unwrap().unwrap().status_changed_at;
        assert_eq!(at("running"), 100);
        assert_eq!(at("ended"), 500);
    }

    /// Migrating a version 10 database makes a rule's one workspace the set of that workspace alone, and
    /// leaves a rule that named none naming every workspace; the rows' other columns and their order
    /// stay.
    #[test]
    fn migrating_a_version_10_database_turns_a_rules_workspace_into_a_set_of_one() {
        use crate::protocol::{AgentId, ExtensionRule, ExtensionSessionKinds};
        let path = temp_db("migrate-rule-workspaces-v10");
        {
            let conn = past_database(&path, 10);
            conn.execute_batch(
                r#"INSERT INTO consoles (id, name, workdir, default_agent, created_at)
                   VALUES ('console-1', 'Console', '/work', 'claude', 0),
                          ('console-2', 'Other', '/other', 'claude', 1);
                   INSERT INTO extension_packages
                       (id, kind, origin, name, current_version, created_at, rules_revision)
                   VALUES ('lint', 'skill', 'import', 'lint', 'lint-v', 1, 4);
                   INSERT INTO extension_rules
                       (package_id, position, console_id, session_kinds, agents)
                   VALUES ('lint', 0, 'console-2', 'project', '["claude"]'),
                          ('lint', 1, NULL, 'both', NULL),
                          ('lint', 2, 'console-1', 'console', NULL);"#,
            )
            .expect("rows");
        }

        let store = Store::open(&path).expect("migrated");
        assert_eq!(user_version(&store.lock()).unwrap(), SCHEMA_VERSION);
        let rules = store.extension_rules_at_revision("lint").unwrap();
        assert_eq!(rules.revision, 4);
        assert_eq!(
            rules.rules,
            [
                ExtensionRule {
                    workspace_ids: Some(vec!["console-2".to_string()]),
                    session_kinds: ExtensionSessionKinds::Project,
                    agents: Some(vec![AgentId::CLAUDE]),
                },
                ExtensionRule {
                    workspace_ids: None,
                    session_kinds: ExtensionSessionKinds::Both,
                    agents: None,
                },
                ExtensionRule {
                    workspace_ids: Some(vec!["console-1".to_string()]),
                    session_kinds: ExtensionSessionKinds::Hub,
                    agents: None,
                },
            ]
        );
        // The migrated rows behave as stored ones: a workspace's deletion takes its rule.
        assert_eq!(store.delete_workspace("console-2").unwrap(), ["lint"]);
        let kinds: Vec<_> = store
            .extension_rules("lint")
            .unwrap()
            .iter()
            .map(|rule| rule.session_kinds)
            .collect();
        assert_eq!(
            kinds,
            [ExtensionSessionKinds::Both, ExtensionSessionKinds::Hub]
        );
    }

    /// Migrating a version 4 database keeps the language its daemon held, which is still the one
    /// language of the daemon.
    #[test]
    fn migrating_a_version_4_database_keeps_its_language() {
        let path = temp_db("migrate-language-v4");
        {
            let conn = past_database(&path, 4);
            conn.execute_batch(
                "INSERT INTO settings (id, auto_pull_repositories, interface_language)
                 VALUES ('singleton', 1, 'ja');",
            )
            .expect("settings");
        }

        let store = Store::open(&path).expect("migrated");
        assert_eq!(user_version(&store.lock()).unwrap(), SCHEMA_VERSION);
        assert!(!store.allow_remote_access().unwrap());
        assert_eq!(store.remote_access_port().unwrap(), None);
        let backup = backups(&path);
        assert_eq!(backup.len(), 1);
        assert_eq!(
            user_version(&Connection::open(&backup[0]).unwrap()).unwrap(),
            4
        );
        assert_eq!(store.interface_language().unwrap().as_deref(), Some("ja"));
        let settings = store.get_settings().unwrap();
        assert_eq!(settings.interface_language.as_deref(), Some("ja"));
        assert!(
            settings.auto_pull_repositories,
            "the row's other values stay"
        );
    }

    /// The rename runs in the version 4 to 5 step, including for databases starting before 4.
    #[test]
    fn migrating_renames_only_the_chinese_script_tags() {
        for (version, held, current) in [
            (4, "zh-Hans", "zh-CN"),
            (4, "zh-Hant", "zh-TW"),
            (3, "zh-Hans", "zh-CN"),
            (3, "zh-Hant", "zh-TW"),
            (3, "ja", "ja"),
            (3, "zh-CN", "zh-CN"),
        ] {
            let path = temp_db(&format!("migrate-chinese-v{version}-{held}"));
            {
                let conn = past_database(&path, version);
                conn.execute(
                    "INSERT INTO settings (id, interface_language) VALUES ('singleton', ?1)",
                    [held],
                )
                .expect("settings");
            }
            let store = Store::open(&path).expect("migrated");
            assert_eq!(
                store.interface_language().unwrap().as_deref(),
                Some(current),
                "v{version} {held}"
            );
        }
    }

    /// Migrating a version 4 database adds Allow remote access, off, and the browser port, unset,
    /// so a daemon that had neither serves nobody after the upgrade; a database with no language
    /// held keeps none, and the new settings can be written and read back.
    #[test]
    fn migrating_a_version_4_database_leaves_remote_access_off_with_no_port() {
        let path = temp_db("migrate-remote-access");
        {
            let conn = past_database(&path, 4);
            conn.execute_batch(
                "INSERT INTO settings (id, auto_pull_repositories) VALUES ('singleton', 1);",
            )
            .expect("settings");
        }

        let store = Store::open(&path).expect("migrated");
        assert!(!store.allow_remote_access().unwrap());
        assert_eq!(store.remote_access_port().unwrap(), None);
        assert_eq!(store.interface_language().unwrap(), None);
        assert!(store.get_settings().unwrap().auto_pull_repositories);
        store.set_allow_remote_access(true).unwrap();
        store.set_remote_access_port(Some(4000)).unwrap();
        drop(store);
        let reopened = Store::open(&path).expect("reopened");
        assert!(reopened.allow_remote_access().unwrap());
        assert_eq!(reopened.remote_access_port().unwrap(), Some(4000));
    }

    /// Migrating a version 5 database leaves Octoboard's memory off and keeps the values the settings
    /// row holds; the migrated database holds memory, which goes with its workspace, and the switch
    /// survives reopening the store.
    #[test]
    fn migrating_a_version_5_database_adds_a_working_memory_switched_off() {
        use crate::protocol::{MemoryDraft, MemoryScope, MemoryTarget, MemoryWriter};
        let path = temp_db("migrate-memory");
        {
            let conn = past_database(&path, 5);
            conn.execute_batch(
                "INSERT INTO settings (id, auto_pull_repositories) VALUES ('singleton', 1);",
            )
            .expect("settings");
        }

        let store = Store::open(&path).expect("migrated");
        assert!(!store.memory_enabled().unwrap());
        assert!(store.get_settings().unwrap().auto_pull_repositories);
        store.set_memory_enabled(true).unwrap();
        let workspace = crate::store::test_support::workspace(None, None, None);
        store.insert_workspace(&workspace).unwrap();
        let scope = MemoryScope::Workspace {
            workspace_id: workspace.id.clone(),
        };
        let draft = MemoryDraft {
            summary: "s".to_string(),
            content: "x".to_string(),
            local: None,
        };
        store
            .save_memory(
                &scope,
                &MemoryTarget::Create,
                &draft,
                &MemoryWriter::User,
                1,
                200,
            )
            .unwrap();
        assert_eq!(store.memory_index(&scope).unwrap().len(), 1);
        store.delete_workspace(&workspace.id).unwrap();
        assert!(store.memory_index(&scope).unwrap().is_empty());
        drop(store);
        let reopened = Store::open(&path).expect("reopened");
        assert!(reopened.memory_enabled().unwrap());
    }

    /// Migrating a version 5 database adds Allow browser access, which starts off, except on
    /// Windows, where the browser port belonged to remote access and the step carries the
    /// remote access the store had into it; the carrying statement is run here on every system,
    /// and the port the store held is kept.
    #[test]
    fn migrating_a_version_5_database_adds_browser_access_carrying_windows_remote_access() {
        let path = temp_db("migrate-browser-access");
        {
            let conn = past_database(&path, 5);
            conn.execute_batch(
                "INSERT INTO settings (id, allow_remote_access, remote_access_port)
                 VALUES ('singleton', 1, 4000);",
            )
            .expect("settings");
        }

        let store = Store::open(&path).expect("migrated");
        assert_eq!(user_version(&store.lock()).unwrap(), SCHEMA_VERSION);
        assert!(store.allow_remote_access().unwrap());
        assert_eq!(store.remote_access_port().unwrap(), Some(4000));
        assert_eq!(
            store.allow_browser_access().unwrap(),
            crate::platform::BROWSER_ACCESS_STARTS_FROM_REMOTE_ACCESS
        );
        store
            .lock()
            .execute_batch(CARRY_BROWSER_ACCESS)
            .expect("the carrying statement");
        assert!(store.allow_browser_access().unwrap());
    }

    /// Migrating a version 6 database adds the colours a client last reported for a display, with
    /// nothing in them, and keeps the values the settings row holds; once stored, they survive
    /// reopening the store.
    #[test]
    fn migrating_a_version_6_database_adds_the_last_terminal_colours_unset() {
        let path = temp_db("migrate-last-terminal-colors");
        {
            let conn = past_database(&path, 6);
            conn.execute_batch(
                "INSERT INTO settings (id, auto_pull_repositories, auto_approve_handoffs)
                 VALUES ('singleton', 1, 1);",
            )
            .expect("settings");
        }

        {
            let store = Store::open(&path).expect("migrated");
            assert_eq!(user_version(&store.lock()).unwrap(), SCHEMA_VERSION);
            assert_eq!(store.last_terminal_colors().unwrap(), None);
            let settings = store.get_settings().unwrap();
            assert!(settings.auto_pull_repositories, "the row's values stay");
            assert!(settings.auto_approve_handoffs, "the row's values stay");
            assert!(store.set_last_terminal_colors("colours").unwrap());
        }
        let reopened = Store::open(&path).expect("reopened");
        assert_eq!(
            reopened.last_terminal_colors().unwrap().as_deref(),
            Some("colours")
        );
    }

    /// Migrating a version 6 database keeps its sessions, with no records directory a launch
    /// selected; one added afterwards survives reopening the store.
    #[test]
    fn migrating_a_version_6_database_keeps_sessions_with_no_record_roots() {
        let path = temp_db("migrate-record-roots");
        {
            let conn = past_database(&path, 6);
            conn.execute_batch(
                "INSERT INTO consoles (id, name, workdir, default_agent, created_at)
                 VALUES ('console-1', 'Console', '/work', 'claude', 0);
                 INSERT INTO sessions (id, agent, console_id, host_id, kind, origin, title,
                                       status, role, started_at)
                 VALUES ('s', 'claude', 'console-1', 'local', 'console', 'user', 't', 'idle',
                         'coordinator', 0);",
            )
            .expect("rows");
        }

        let root = std::env::temp_dir().join("records");
        {
            let store = Store::open(&path).expect("migrated");
            assert_eq!(user_version(&store.lock()).unwrap(), SCHEMA_VERSION);
            let session = store.require_session("s").unwrap();
            assert!(session.record_roots.is_empty());
            store.add_session_record_root("s", &root).unwrap();
        }
        let reopened = Store::open(&path).expect("reopened");
        assert_eq!(reopened.require_session("s").unwrap().record_roots, [root]);
    }

    /// Migrating a version 5 database adds the automatic approval of scheduled task changes, off,
    /// and keeps the values the settings row holds, including the other automatic approvals; once
    /// on, it survives reopening the store.
    #[test]
    fn migrating_a_version_5_database_adds_the_scheduled_task_approval_off() {
        let path = temp_db("migrate-scheduled-task-approval");
        {
            let conn = past_database(&path, 5);
            conn.execute_batch(
                "INSERT INTO settings (id, auto_pull_repositories, auto_approve_handoffs)
                 VALUES ('singleton', 1, 1);",
            )
            .expect("settings");
        }

        {
            let store = Store::open(&path).expect("migrated");
            assert_eq!(user_version(&store.lock()).unwrap(), SCHEMA_VERSION);
            let settings = store.get_settings().unwrap();
            assert!(!settings.auto_approve_scheduled_task_changes);
            assert!(!store.auto_approve_scheduled_task_changes().unwrap());
            assert!(settings.auto_pull_repositories, "the row's values stay");
            assert!(settings.auto_approve_handoffs, "the row's values stay");
            assert!(store.set_auto_approve_scheduled_task_changes(true).unwrap());
        }
        let reopened = Store::open(&path).expect("reopened");
        assert!(reopened.auto_approve_scheduled_task_changes().unwrap());
    }

    /// Migrating a version 7 database (as beta 9 released it) adds the scheduled task script step,
    /// archiving switch, catch-up window and run record, and the notification switches, each at its
    /// default (the tasks it holds get no catch-up), and keeps the values the settings row holds.
    #[test]
    fn migrating_version_7_adds_the_scheduled_task_columns_and_the_notification_switches() {
        let path = temp_db("migrate-v7");
        {
            let conn = past_database(&path, 7);
            conn.execute_batch(
                "INSERT INTO settings (id, auto_pull_repositories, last_terminal_colors)
                 VALUES ('singleton', 1, 'colors');
                 INSERT INTO consoles (id, name, workdir, default_agent, created_at)
                 VALUES ('console-1', 'Main', '/tmp/main', 'claude', 1);
                 INSERT INTO scheduled_tasks (id, console_id, prompt, schedule, created_at, updated_at)
                 VALUES ('old', 'console-1', 'Run', '{\"kind\":\"manual\"}', 1, 1);",
            )
            .expect("settings and an existing task");
        }
        let store = Store::open(&path).expect("migrated");
        assert_eq!(user_version(&store.lock()).unwrap(), SCHEMA_VERSION);
        let old = store.get_scheduled_task("old").unwrap().expect("kept");
        assert_eq!(old.catch_up_hours, 0);
        let conn = store.lock();
        let columns = |table: &str| -> Vec<String> {
            conn.prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))
                .unwrap()
                .query_map([], |row| row.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap()
        };
        let tasks = columns("scheduled_tasks");
        assert!(tasks.contains(&"auto_archive".to_string()));
        assert!(tasks.contains(&"catch_up_hours".to_string()));
        assert!(tasks.contains(&"script".to_string()));
        assert!(columns("scheduled_task_runs").contains(&"script_outcome".to_string()));
        let (failed, not_met, started, waiting, pull, colors): (
            bool,
            bool,
            bool,
            bool,
            bool,
            String,
        ) = conn
            .query_row(
                "SELECT notify_scheduled_task_failed, notify_scheduled_task_condition_not_met,
                        notify_scheduled_task_started, notify_session_waiting,
                        auto_pull_repositories, last_terminal_colors
                 FROM settings WHERE id = 'singleton'",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(
            (failed, not_met, started, waiting),
            (true, false, false, true)
        );
        assert!(pull, "the row's values stay");
        assert_eq!(colors, "colors");
    }

    /// Migrating a version 3 database adds the switch that keeps sessions to their own project,
    /// off, and keeps the values the settings row holds; once on, it survives reopening the store.
    #[test]
    fn migrating_a_version_3_database_adds_the_own_project_switch_off() {
        let path = temp_db("migrate-own-project-switch");
        {
            let conn = past_database(&path, 3);
            conn.execute_batch(
                "INSERT INTO settings (id, auto_pull_repositories) VALUES ('singleton', 1);",
            )
            .expect("settings");
        }

        {
            let store = Store::open(&path).expect("migrated");
            let settings = store.get_settings().unwrap();
            assert!(!settings.keep_sessions_in_own_project);
            assert!(
                settings.auto_pull_repositories,
                "the row's other values stay"
            );
            assert!(!store.keep_sessions_in_own_project().unwrap());
            assert!(store.set_keep_sessions_in_own_project(true).unwrap());
        }
        let reopened = Store::open(&path).expect("reopened");
        assert!(reopened.keep_sessions_in_own_project().unwrap());
        assert!(
            reopened
                .get_settings()
                .unwrap()
                .keep_sessions_in_own_project
        );
    }

    /// A second project at a path its workspace already has is refused by the store, not applied.
    #[test]
    fn a_second_project_at_one_path_of_a_workspace_is_refused() {
        let path = temp_db("project-path-unique");
        let store = Store::open(&path).expect("store");
        store
            .insert_workspace(&workspace(None, None, None))
            .expect("workspace");
        store.insert_project(&project(false)).expect("project");
        let mut twin = project(false);
        twin.id = "project-2".to_string();
        let error = store.insert_project(&twin).expect_err("refused");
        assert!(error.to_string().contains("/tmp/project-1"), "{error}");
        assert_eq!(store.list_projects().unwrap().len(), 1);
    }

    /// A test-only step from version 1 to 2 that adds a column of its own to a table no real step
    /// touches, so the machinery is exercised through it on a database whose rows it can check.
    const TEST_STEPS: &[&str] = &["ALTER TABLE consoles ADD COLUMN extra TEXT;"];

    /// A database at version 1 holding a workspace, built from the schema kept for that version.
    fn write_version_1_database(path: &Path) {
        let conn = past_database(path, 1);
        conn.execute(
            "INSERT INTO consoles (id, name, workdir, default_agent, created_at)
             VALUES ('console-1', 'Console', '/tmp/console-1', 'claude', 0)",
            [],
        )
        .expect("workspace");
    }

    /// A migration of a version 1 database holding sessions keeps every row as it was, with the
    /// column the real step adds empty in each, a pending notice and its note included.
    #[test]
    fn migrating_a_populated_version_1_database_keeps_its_sessions() {
        let path = temp_db("migrate-populated");
        write_version_1_database(&path);
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                "INSERT INTO sessions (id, agent, console_id, project_id, host_id, kind, origin,
                                       title, status, role, bound_to, started_at,
                                       owner_notice_pending, owner_notice_note)
                 VALUES ('owner', 'claude', 'console-1', NULL, 'local', 'console', 'user',
                         'Hub', 'idle', 'coordinator', NULL, 1, 0, NULL),
                        ('child', 'claude', 'console-1', NULL, 'local', 'project', 'console',
                         'Child', 'idle', 'worker', 'owner', 2, 2, 'take over the tests'),
                        ('loner', 'claude', 'console-1', NULL, 'local', 'project', 'user',
                         'Loner', 'idle', 'coordinator', NULL, 3, 0, NULL);",
            )
            .expect("sessions");
        }

        migrate(&path, 1, MIGRATIONS).expect("migrated");
        let conn = Connection::open(&path).unwrap();
        assert_eq!(user_version(&conn).unwrap(), SCHEMA_VERSION);
        type Row = (
            String,
            String,
            Option<String>,
            i64,
            Option<String>,
            Option<String>,
        );
        let rows = conn
            .prepare(
                "SELECT id, title, bound_to, owner_notice_pending, owner_notice_note,
                        owner_notice_former_owner
                 FROM sessions ORDER BY started_at",
            )
            .unwrap()
            .query_map([], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            })
            .unwrap()
            .collect::<Result<Vec<Row>, _>>()
            .unwrap();
        let s = |text: &str| Some(text.to_string());
        let row = |id: &str, title: &str, bound, pending, note| {
            (
                id.to_string(),
                title.to_string(),
                bound,
                pending,
                note,
                None,
            )
        };
        assert_eq!(
            rows,
            vec![
                row("owner", "Hub", None, 0, None),
                row("child", "Child", s("owner"), 2, s("take over the tests")),
                row("loner", "Loner", None, 0, None),
            ]
        );
    }

    /// Migrating a version 2 database drops the sidebar order column from its settings row and
    /// keeps the values the row holds in the columns that remain.
    #[test]
    fn migrating_a_populated_version_2_database_keeps_its_settings() {
        let path = temp_db("migrate-populated-v2");
        {
            let conn = past_database(&path, 2);
            conn.execute_batch(
                "INSERT INTO settings (id, auto_pull_repositories, auto_start_quota_windows,
                                       sidebar_order_by_status, interface_language)
                 VALUES ('app', 1, 1, 0, 'ja');",
            )
            .expect("settings");
        }

        migrate(&path, 2, MIGRATIONS).expect("migrated");
        let conn = Connection::open(&path).unwrap();
        assert_eq!(user_version(&conn).unwrap(), SCHEMA_VERSION);
        let row: (String, i64, i64, Option<String>, i64) = conn
            .query_row(
                "SELECT id, auto_pull_repositories, auto_start_quota_windows, interface_language,
                        resume_sessions_on_start
                 FROM settings",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(row, ("app".to_string(), 1, 1, Some("ja".to_string()), 0));
        let columns = conn
            .prepare("SELECT name FROM pragma_table_info('settings')")
            .unwrap()
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert!(!columns.iter().any(|name| name == "sidebar_order_by_status"));
    }

    /// Adds a session whose project does not exist, which the check after the steps refuses.
    fn add_orphan_session(path: &Path) {
        let conn = Connection::open(path).unwrap();
        conn.pragma_update(None, "foreign_keys", "OFF").unwrap();
        conn.execute_batch(
            "INSERT INTO sessions (id, agent, console_id, project_id, host_id, kind, origin,
                                   title, status, role, started_at)
             VALUES ('orphan', 'claude', 'console-1', 'gone', 'local', 'project', 'user', 't',
                     'idle', 'coordinator', 0);",
        )
        .unwrap();
    }

    /// A migration backs the file up untouched, runs the pending steps, keeps the rows, and stamps
    /// the version the steps lead to.
    #[test]
    fn a_migration_backs_up_then_brings_the_database_up_to_date() {
        let path = temp_db("migrate");
        write_version_1_database(&path);
        let original = std::fs::read(&path).unwrap();

        migrate(&path, 1, TEST_STEPS).expect("migrated");
        let conn = Connection::open(&path).unwrap();
        assert_eq!(user_version(&conn).unwrap(), 2);
        assert_eq!(application_id(&conn).unwrap(), APPLICATION_ID);
        let extra: Option<String> = conn
            .query_row(
                "SELECT extra FROM consoles WHERE id = 'console-1'",
                [],
                |row| row.get(0),
            )
            .expect("the row is kept, with the new column");
        assert_eq!(extra, None);

        let backups = backups(&path);
        assert_eq!(backups.len(), 1);
        assert_eq!(
            backups[0].file_name().unwrap().to_string_lossy(),
            "octoboard.db.pre-v1"
        );
        assert_eq!(std::fs::read(&backups[0]).unwrap(), original);
        assert!(moved_aside(&path).is_empty());
    }

    /// A migration that fails leaves the database as it was, and the error names the backup.
    #[test]
    fn a_failed_migration_leaves_the_database_as_it_was() {
        let path = temp_db("migrate-fails");
        write_version_1_database(&path);
        add_orphan_session(&path);
        let original = std::fs::read(&path).unwrap();

        let error = migrate(&path, 1, TEST_STEPS).expect_err("refused");
        let message = format!("{error:#}");
        assert!(message.contains("octoboard.db.pre-v1"), "{message}");
        assert!(
            message.contains("refer to a row that does not exist"),
            "{message}"
        );
        assert_eq!(std::fs::read(&path).unwrap(), original);
        assert_eq!(user_version(&Connection::open(&path).unwrap()).unwrap(), 1);
        assert_eq!(
            std::fs::read(path.with_file_name("octoboard.db.pre-v1")).unwrap(),
            original
        );
    }

    /// Migrating again after a failure reuses the backup the first try took.
    #[test]
    fn retrying_a_failed_migration_does_not_take_another_backup() {
        let path = temp_db("migrate-retry");
        write_version_1_database(&path);
        add_orphan_session(&path);

        for _ in 0..3 {
            assert!(migrate(&path, 1, TEST_STEPS).is_err());
        }
        assert_eq!(backups(&path).len(), 1);
    }

    /// A backup that already exists is not overwritten by the next one.
    #[test]
    fn an_earlier_backup_is_not_overwritten() {
        let path = temp_db("backup-names");
        write_version_1_database(&path);
        let earlier = path.with_file_name("octoboard.db.pre-v1");
        std::fs::write(&earlier, b"earlier").unwrap();

        migrate(&path, 1, TEST_STEPS).expect("migrated");
        assert_eq!(std::fs::read(&earlier).unwrap(), b"earlier");
        assert_eq!(backups(&path).len(), 2);
    }

    /// A file that has tables and another program's application id is refused and left alone,
    /// at any version.
    #[test]
    fn a_database_of_another_program_is_refused_and_left_alone() {
        for (name, version) in [
            ("foreign-v0", 0),
            ("foreign-current", SCHEMA_VERSION),
            ("foreign-newer", SCHEMA_VERSION + 1),
        ] {
            let path = temp_db(name);
            {
                let conn = Connection::open(&path).expect("database");
                conn.execute_batch("CREATE TABLE things (id TEXT PRIMARY KEY);")
                    .expect("schema");
                conn.pragma_update(None, "user_version", version).unwrap();
                conn.pragma_update(None, "application_id", 0x1234).unwrap();
            }
            let original = std::fs::read(&path).unwrap();

            let error = Store::open(&path).err().expect("refused");
            assert!(
                format!("{error:#}").contains("is not this app's database"),
                "{name}: {error:#}"
            );
            assert_eq!(std::fs::read(&path).unwrap(), original, "{name}");
            assert!(backups(&path).is_empty(), "{name}");
            assert!(moved_aside(&path).is_empty(), "{name}");
        }
    }

    /// An Octoboard database at a version below the first is refused and left alone.
    #[test]
    fn an_octoboard_database_below_the_first_version_is_refused() {
        let path = temp_db("octoboard-v0");
        {
            let conn = Connection::open(&path).expect("database");
            conn.execute_batch("CREATE TABLE consoles (id TEXT PRIMARY KEY);")
                .expect("schema");
            conn.pragma_update(None, "application_id", APPLICATION_ID)
                .unwrap();
        }
        let original = std::fs::read(&path).unwrap();

        let error = Store::open(&path).err().expect("refused");
        assert!(error.to_string().contains("schema version 0"), "{error:#}");
        assert_eq!(std::fs::read(&path).unwrap(), original);
        assert!(moved_aside(&path).is_empty());
    }

    /// Rows a pre-release build left in its write-ahead log are in the moved-aside file itself,
    /// while that build's connection is still open, and the log moves with it. Only where a file
    /// another connection holds open can be renamed, which Windows refuses.
    #[cfg(unix)]
    #[test]
    fn a_pre_release_database_moved_aside_keeps_the_rows_in_its_log() {
        let path = temp_db("pre-release-wal");
        let writer = Connection::open(&path).expect("old database");
        let mode: String = writer
            .query_row("PRAGMA journal_mode = WAL", [], |row| row.get(0))
            .unwrap();
        assert_eq!(mode, "wal");
        writer.pragma_update(None, "wal_autocheckpoint", 0).unwrap();
        writer
            .execute_batch(
                "CREATE TABLE consoles (id TEXT PRIMARY KEY, name TEXT NOT NULL);
                 INSERT INTO consoles VALUES ('console-1', 'Old'), ('console-2', 'Older');",
            )
            .unwrap();
        assert!(sidecar(&path, "-wal").metadata().unwrap().len() > 0);

        drop(Store::open(&path).expect("opens a fresh database in its place"));
        let moved = moved_aside(&path);
        assert_eq!(moved.len(), 1);
        let kept = path.with_file_name(&moved[0]);
        assert!(
            !sidecar(&path, "-wal").exists(),
            "no old log is left for the fresh one"
        );
        assert!(
            sidecar(&kept, "-wal").exists(),
            "the log moved with the file"
        );

        // The renamed file alone, without any log beside it, holds every committed row.
        let alone = temp_db("pre-release-wal-alone");
        std::fs::copy(&kept, &alone).unwrap();
        let old = Connection::open(&alone).unwrap();
        let count: i64 = old
            .query_row("SELECT COUNT(*) FROM consoles", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 2);
        drop(writer);
    }

    /// A name already taken by an earlier moved-aside copy, or by one of its sidecars, is not
    /// reused: the next free counter is.
    #[test]
    fn a_taken_name_is_not_overwritten() {
        let path = temp_db("unused-name");
        let name = "octoboard.db.superseded-7";
        assert_eq!(unused_name(&path, name).unwrap(), path.with_file_name(name));
        std::fs::write(path.with_file_name(name), b"earlier").unwrap();
        std::fs::write(path.with_file_name("octoboard.db.superseded-7-2-wal"), b"").unwrap();
        assert_eq!(
            unused_name(&path, name).unwrap(),
            path.with_file_name("octoboard.db.superseded-7-3")
        );
        assert_eq!(
            std::fs::read(path.with_file_name(name)).unwrap(),
            b"earlier"
        );
    }

    /// Moving aside a second pre-release database keeps the first copy as it was.
    #[cfg(unix)]
    #[test]
    fn an_unreadable_backup_location_is_not_a_free_name() {
        let dir = crate::test_support::ScratchDir::new("backup-bad-parent");
        let parent = dir.join("not-a-directory");
        std::fs::write(&parent, b"occupied").unwrap();
        assert!(backup_path(&parent.join("octoboard.db"), 1).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_dangling_symlink_reserves_the_backup_name() {
        let dir = crate::test_support::ScratchDir::new("backup-link");
        let path = dir.join("octoboard.db");
        let taken = backup_path(&path, 1).unwrap();
        crate::test_support::symlink(dir.join("missing"), &taken).unwrap();
        assert_ne!(backup_path(&path, 1).unwrap(), taken);
    }

    #[test]
    fn moving_aside_again_keeps_the_earlier_copy() {
        let path = temp_db("pre-release-twice");
        let write_old = |name: &str| {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(&format!(
                "CREATE TABLE consoles (id TEXT PRIMARY KEY, name TEXT NOT NULL);
                 INSERT INTO consoles VALUES ('console-1', '{name}');"
            ))
            .unwrap();
        };
        write_old("First");
        drop(Store::open(&path).unwrap());
        let first = path.with_file_name(&moved_aside(&path)[0]);
        let first_bytes = std::fs::read(&first).unwrap();
        std::fs::remove_file(&path).unwrap();
        write_old("Second");
        drop(Store::open(&path).unwrap());

        assert_eq!(moved_aside(&path).len(), 2);
        assert_eq!(std::fs::read(&first).unwrap(), first_bytes);
    }

    /// The version an update records for the build it replaces is the one the store creates.
    #[test]
    fn the_schema_version_an_update_records_is_the_one_a_new_database_is_stamped_with() {
        let path = temp_db("public-version");
        let store = Store::open(&path).expect("store");
        assert_eq!(user_version(&store.lock()).unwrap(), Store::SCHEMA_VERSION);
        assert_eq!(
            Store::peek_schema_version(&path),
            Some(Store::SCHEMA_VERSION)
        );
    }

    #[test]
    fn peeking_at_a_database_that_is_not_there_finds_no_version_and_makes_none() {
        let path = temp_db("peek-missing");
        assert_eq!(Store::peek_schema_version(&path), None);
        assert!(!path.exists());
    }

    #[test]
    fn peeking_gives_the_stamped_version_whatever_it_is() {
        let path = temp_db("peek-versions");
        for version in [1, SCHEMA_VERSION, SCHEMA_VERSION + 3] {
            let conn = Connection::open(&path).expect("database");
            conn.pragma_update(None, "user_version", version).unwrap();
            drop(conn);
            assert_eq!(Store::peek_schema_version(&path), Some(version));
        }
    }

    /// A rollback looks while the daemon holds the database: it reads, and changes nothing.
    #[test]
    fn peeking_while_a_store_holds_the_database_reads_it_and_changes_nothing() {
        let path = temp_db("peek-open");
        let store = Store::open(&path).expect("store");
        store
            .insert_workspace(&workspace(None, None, None))
            .expect("workspace");
        let modified = path.metadata().unwrap().modified().unwrap();
        assert_eq!(Store::peek_schema_version(&path), Some(SCHEMA_VERSION));
        assert_eq!(path.metadata().unwrap().modified().unwrap(), modified);
        // The store goes on working.
        store
            .insert_workspace(&crate::protocol::Workspace {
                id: "workspace-2".to_string(),
                ..workspace(None, None, None)
            })
            .expect("another workspace");
    }

    #[test]
    fn peeking_at_a_file_that_is_no_database_finds_no_version() {
        let path = temp_db("peek-garbage");
        std::fs::write(
            &path,
            b"this is not a database, and is long enough to be read as one",
        )
        .unwrap();
        assert_eq!(Store::peek_schema_version(&path), None);
        assert_eq!(
            std::fs::read(&path).unwrap(),
            b"this is not a database, and is long enough to be read as one"
        );
    }

    /// Writes a file beside `path`, last changed `seconds` after the epoch.
    fn write_at(path: &Path, name: &str, seconds: u64) -> PathBuf {
        let file = path.with_file_name(name);
        std::fs::write(&file, b"a copy").unwrap();
        std::fs::File::options()
            .write(true)
            .open(&file)
            .unwrap()
            .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(seconds))
            .unwrap();
        file
    }

    #[test]
    fn the_copies_before_a_migration_are_listed_newest_first() {
        let path = temp_db("copies-listed");
        let oldest = write_at(&path, "octoboard.db.pre-v2", 1_000);
        let middle = write_at(&path, "octoboard.db.pre-v2-1700000000", 2_000);
        let newest = write_at(&path, "octoboard.db.pre-v2-1800000000", 3_000);
        assert_eq!(
            Store::migration_backups(&path, 2),
            vec![newest, middle, oldest]
        );
    }

    #[test]
    fn what_is_not_a_finished_copy_of_that_version_is_not_listed() {
        let path = temp_db("copies-others");
        let copy = write_at(&path, "octoboard.db.pre-v2", 1_000);
        std::fs::write(&path, b"the database itself").unwrap();
        for name in [
            // Another version, one that only starts like this one, a copy never finished, and what
            // SQLite keeps beside a database.
            "octoboard.db.pre-v1",
            "octoboard.db.pre-v3",
            "octoboard.db.pre-v20",
            "octoboard.db.pre-v2.partial",
            "octoboard.db.pre-v2-1700000000.partial",
            "octoboard.db.pre-v2-wal",
            "octoboard.db.pre-v2-shm",
            "octoboard.db.pre-v2-journal",
            "octoboard.db.pre-v2-1700000000-wal",
            "octoboard.db-wal",
            "other.db.pre-v2",
        ] {
            write_at(&path, name, 5_000);
        }
        // A directory of that name is no copy either.
        std::fs::create_dir(path.with_file_name("octoboard.db.pre-v2-1900000000")).unwrap();
        assert_eq!(Store::migration_backups(&path, 2), vec![copy]);
    }

    #[test]
    fn with_no_copies_or_no_directory_none_are_listed() {
        let path = temp_db("copies-none");
        assert!(Store::migration_backups(&path, 2).is_empty());
        let gone = path.with_file_name("not-there").join("octoboard.db");
        assert!(Store::migration_backups(&gone, 2).is_empty());
    }

    /// The copies that a migration really makes are the ones listed for the version it left.
    #[test]
    fn the_copy_a_migration_makes_is_found_by_the_version_it_started_from() {
        let path = temp_db("copies-made");
        write_version_1_database(&path);
        drop(Store::open(&path).expect("migrated"));
        let made = backups(&path);
        assert_eq!(made.len(), 1);
        assert_eq!(Store::migration_backups(&path, 1), made);
        assert!(Store::migration_backups(&path, 2).is_empty());
        assert_eq!(Store::peek_schema_version(&path), Some(SCHEMA_VERSION));
    }
}
