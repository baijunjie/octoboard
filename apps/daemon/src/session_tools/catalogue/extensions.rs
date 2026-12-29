//! The tools that read and change Octoboard's extension library: the skill, plugin and connector
//! packages Octoboard keeps for the user and hands to the sessions it launches, and the plugin marketplaces
//! it installs them from. Every session reads the library; only a hub session changes it, and
//! each change waits for the user's approval unless the user chose to have extension changes
//! approved without asking.

use serde_json::{json, Value};

use crate::protocol::EXTENSION_MAX_RULES;

use super::schemas::{agent_enum, object_schema};
use super::ToolDef;

/// What every one of these tools says of what the library is.
macro_rules! about_the_library {
    () => {
        "Octoboard's extension library holds the skill, plugin and connector packages Octoboard hands to the \
         sessions it launches, whatever their agent or account, without writing anything into a \
         project or an agent's own configuration. A package reaches the sessions its assignment \
         rules match, and none while it has no rule or is turned off (a package that is imported or \
         installed starts with one rule matching every session). A package is a `skill`, a \
         `plugin` or a `connector` (one standalone MCP server defined in Octoboard); its `origin` \
         is `marketplace` (installed from a plugin marketplace), `import` (imported from a folder \
         or a zip archive), `built_in` (shipped with Octoboard, which cannot be deleted) or \
         `created` (a connector created in Octoboard). "
    };
}

/// What every tool that changes which packages a session is given says of when it applies.
macro_rules! new_sessions_only {
    () => {
        "The change reaches sessions started or restarted from then on; a running session keeps \
         the packages and versions it was launched with. "
    };
}

/// What every tool that writes says of the user's approval.
macro_rules! asks_first {
    () => {
        "The library is the user's: change it only when the user asked you to. The user is asked \
         first, and the call waits for their answer, for several minutes at most — unless the \
         user has chosen to have extension changes approved automatically, in which case the call \
         does not wait. A refusal, or no answer in time, comes back as an error and changes \
         nothing. What could never be carried out is refused before the user is asked."
    };
}

/// How a package is shown, in `list_extensions` and in the writes' `extension`.
macro_rules! package_fields {
    () => {
        "A package is shown with its `id`, `kind`, `origin`, `name`, `description` (null where \
         its manifest states none), `version` (the version it is at, null where it states none), \
         `auto_update` (whether Octoboard brings it up to date by itself; only a marketplace's \
         package is ever updated), `enabled` (whether the package is turned on; a package that is \
         turned off reaches no session and keeps its rules), `skills` (for a plugin, each skill it \
         holds as `{name, enabled}`, a skill turned off reaching no session while the plugin is on; \
         empty for a skill package), `servers` (for a plugin, each MCP server it declares as \
         `{name, enabled, definition, named_variables, variables, env, headers, oauth, sign_in, \
         revision, missing_variables, overridden_by, connection}`: a server turned off given to no \
         session while the plugin is on, `definition` what the plugin declares, `variables`, `env`, \
         `headers` and `oauth` what the user gave it (a secret only as set or not), \
         `missing_variables` what the login shell's environment lacks for it, `overridden_by` the \
         agents that keep their own server of its name, `connection` its latest connection test \
         (see `test_connector`; null until one ran since the daemon started); empty for a skill \
         package or a connector), `marketplace` (the id of the marketplace it was installed \
         from, null for any other package and once that marketplace is removed), \
         `marketplace_name` (the name of that marketplace, kept after it is removed; null for any \
         other package), `connector` (for a connector, its MCP server, as `create_connector` takes \
         it, each secret shown only as `{kind: \"secret\", set}`, never its value; null for any \
         other package), `connector_sign_in` (OAuth state and optional waiting_run, null without OAuth), `connector_missing_variables` (for a connector, the variables its `env` \
         references lack), `overridden_by` and `connection` (as for a plugin's server, for a \
         connector) and `rules` (its assignment rules, in order)."
    };
}

/// What a rule is, as the reads show it and `set_extension_rules` takes it.
macro_rules! about_rules {
    () => {
        "A rule is `{workspace_ids?, session_kinds, agents?}`: `workspace_ids` the workspaces whose \
         sessions it matches (ids from `list_workspaces`, at least one; a workspace named twice counts once), left \
         out for every workspace; \
         `session_kinds` `hub`, `project` or `both`; `agents` the agents whose sessions it \
         matches, left out for every agent. A package reaches a session that any of its rules \
         matches. "
    };
}

/// How a marketplace is shown.
macro_rules! marketplace_fields {
    () => {
        "A marketplace is shown with its `id`, `name`, `format` (the id of the agent whose \
         catalogue format it is read in), `source` (an absolute folder on the daemon's \
         machine, or a git repository's URL), `revision` (the git commit of the catalogue as last \
         read, null for a folder that is no git repository) and `refreshed_at` (when it was last \
         read, epoch milliseconds)."
    };
}

fn extension_id(description: &str) -> Value {
    json!({ "type": "string", "description": description })
}

fn rules_schema() -> Value {
    json!({
        "type": "array",
        "maxItems": EXTENSION_MAX_RULES,
        "description": "The package's assignment rules, in order; an empty list leaves it \
                        reaching no session.",
        "items": {
            "type": "object",
            "properties": {
                "workspace_ids": {
                    "type": "array",
                    "minItems": 1,
                    "items": { "type": "string" },
                    "description": "The workspaces whose sessions the rule matches, by id \
                                    (`list_workspaces`); left out for every workspace.",
                },
                "session_kinds": {
                    "type": "string",
                    "enum": ["hub", "project", "both"],
                    "description": "Which sessions it matches: hub sessions, project \
                                    sessions, or both.",
                },
                "agents": {
                    "type": "array",
                    "items": { "type": "string", "enum": agent_enum() },
                    "description": "The agents whose sessions it matches; left out for every \
                                    agent. An empty list matches none.",
                },
            },
            "required": ["session_kinds"],
        },
    })
}

fn optional_rules_schema() -> Value {
    let mut schema = rules_schema();
    schema["description"] = json!(
        "Rules to give the package in the same approval, as `set_extension_rules` takes them. \
         Left out, the package keeps its default rule: every workspace's workspace and \
         project sessions, of every agent."
    );
    schema
}

pub(super) const EXTENSIONS_GUIDE: ToolDef = ToolDef {
    name: "extensions_guide",
    description:
        "Read before you look at or change the user's skill, plugin and connector library \
                  (Octoboard's extension library): it says what the library is, that a change \
                  reaches only sessions started or restarted afterwards, whether and how a \
                  change waits for the user's approval, and lists the extension tools you are \
                  offered, each with when to use it. Returns `{guide, tools}`, each tool \
                  `{tool, when}`.",
    schema: || object_schema(json!({}), &[]),
};

pub(super) const LIST_EXTENSIONS: ToolDef = ToolDef {
    name: "list_extensions",
    description: concat!(
        "List the packages of Octoboard's extension library, built-in ones first, then those of \
         marketplaces, then imported ones. ",
        about_the_library!(),
        about_rules!(),
        "Returns `{extensions}`. ",
        package_fields!(),
        " What a package holds is read with `list_extension_files` and `read_extension_file`."
    ),
    schema: || object_schema(json!({}), &[]),
};

pub(super) const LIST_EXTENSION_FILES: ToolDef = ToolDef {
    name: "list_extension_files",
    description: "List the files and directories of a package of Octoboard's extension library, \
                  as the version new sessions are given holds them. Returns `{extension, files}`, \
                  each entry `{path, kind, size}`: `path` below the package's directory, \
                  `/`-separated; `kind` `file` or `directory`; `size` in bytes, null for a \
                  directory. Read a file with `read_extension_file`.",
    schema: || {
        object_schema(
            json!({ "extension": extension_id("The package's id (`list_extensions`).") }),
            &["extension"],
        )
    },
};

pub(super) const READ_EXTENSION_FILE: ToolDef = ToolDef {
    name: "read_extension_file",
    description: "Read one file of a package of Octoboard's extension library, as the version new \
                  sessions are given holds it; nothing can be changed. Returns `{extension, \
                  path, size, content, media_type, truncated}`: `size` in bytes; `content` the \
                  file's text, null for a file that is not UTF-8 text (an image or other binary \
                  file is not returned, only its `size` and, for an image, its `media_type` such \
                  as `image/png`; null otherwise); `truncated` whether `content` stops short of \
                  the file's end, at 512 KiB.",
    schema: || {
        object_schema(
            json!({
                "extension": extension_id("The package's id (`list_extensions`)."),
                "path": {
                    "type": "string",
                    "description": "The file's path below the package's directory, `/`-separated, \
                                    as `list_extension_files` gives it.",
                },
            }),
            &["extension", "path"],
        )
    },
};

pub(super) const LIST_EXTENSION_MARKETPLACES: ToolDef = ToolDef {
    name: "list_extension_marketplaces",
    description: concat!(
        "List the plugin marketplaces Octoboard installs packages of its extension library from. \
         Returns `{marketplaces}`. ",
        marketplace_fields!(),
        " What one offers is listed with `list_marketplace_plugins`."
    ),
    schema: || object_schema(json!({}), &[]),
};

pub(super) const LIST_MARKETPLACE_PLUGINS: ToolDef = ToolDef {
    name: "list_marketplace_plugins",
    description:
        "List the plugins a marketplace's catalogue offers, as the catalogue was last read \
                  (a hub session reads it again with `refresh_extension_marketplace`). \
                  Returns `{marketplace, plugins}`, each plugin `{name, description, version, \
                  installable, extension}`: `name` its name in the catalogue, which the installed \
                  package takes; `description` and `version` null where neither the catalogue nor \
                  the plugin states one; `installable` whether Octoboard can install it (its \
                  source is in the marketplace, a GitHub repository or a git URL); `extension` \
                  the id of the library's package installed from it, null where none is.",
    schema: || {
        object_schema(
            json!({ "marketplace": extension_id(
                "The marketplace's id (`list_extension_marketplaces`)."
            ) }),
            &["marketplace"],
        )
    },
};

pub(super) const REFRESH_EXTENSION_MARKETPLACE: ToolDef = ToolDef {
    name: "refresh_extension_marketplace",
    description: concat!(
        "Read a marketplace's catalogue again (a git repository fetched afresh), so that \
         `list_marketplace_plugins` shows what it offers now. Installs and changes no package, \
         and does not ask the user. Returns `{marketplace}`. ",
        marketplace_fields!()
    ),
    schema: || {
        object_schema(
            json!({ "marketplace": extension_id(
                "The marketplace's id (`list_extension_marketplaces`)."
            ) }),
            &["marketplace"],
        )
    },
};

pub(super) const CHECK_EXTENSION_UPDATES: ToolDef = ToolDef {
    name: "check_extension_updates",
    description: "Read every marketplace's catalogue again and tell which of their packages they \
                  offer another version of. Installs nothing, and does not ask the user; install \
                  an update with `install_extension_update`. Returns `{updates}`, each \
                  `{extension, version, latest_version}`: the package's id, the version it is at \
                  and the version offered (each null where none is stated).",
    schema: || object_schema(json!({}), &[]),
};

pub(super) const SIGN_IN_CONNECTOR: ToolDef = ToolDef {
    name: "sign_in_connector",
    description: "Ask the user to sign Octoboard in with OAuth to a connector or a plugin's MCP server. Only when requested. Always waits for explicit approval, even with automatic changes on. Returns {extension, server, run, note} when the browser flow starts, not when signed in. Wait for the matching outcome message before testing. Check connector_sign_in or servers[].sign_in in list_extensions if needed. Never ask for credentials or callback URLs. Do not retry a refusal.",
    schema: TEST_CONNECTOR.schema,
};

pub(super) const TEST_CONNECTOR: ToolDef = ToolDef {
    name: "test_connector",
    description: "Test the connection to a connector's MCP server, or to an MCP server a plugin \
                  declares: Octoboard connects to it as a launch would give it to an agent (its \
                  values and secrets settled, signed in to where Octoboard signs in to it), lists \
                  its tools and lets go, within twenty seconds. Changes nothing and does not ask \
                  the user; the result is also what `list_extensions` shows as `connection`. \
                  Returns `{result, tools?, reason?, failure?, status?, exit_code?, message?, \
                  at}`: `result` is `connected` (`tools` the count), `auth_required`, \
                  `unreachable`, `failed` or `left_out` (not tried, `reason` saying why: \
                  `no_server`, `variable_not_set`, `secret_not_set`, `definition_unreadable` or \
                  `given_unreadable`); for any other result than `connected`, `failure` says what \
                  was found (`http_status` with `status`, `sign_in_needed`, `timed_out`, \
                  `connect_failed`, `transport_failed`, `request_refused`, `session_ended`, `no_answer`, \
                  `answer_not_json`, `tools_not_a_list`, `output_too_large`, `no_sse_endpoint`, \
                  `command_not_found`, `start_failed`, `process_exited` with `exit_code`, \
                  `server_error` or `internal_error`), and `message` holds the server's own words \
                  or the system's where there are any.",
    schema: || {
        object_schema(
            json!({
                "extension": extension_id("The connector's or the plugin's id (`list_extensions`)."),
                "server": {
                    "type": "string",
                    "description": "For a plugin: the name of its MCP server (`servers` of the \
                                    plugin). Left out for a connector.",
                },
            }),
            &["extension"],
        )
    },
};

pub(super) const ADD_EXTENSION_MARKETPLACE: ToolDef = ToolDef {
    name: "add_extension_marketplace",
    description: concat!(
        "Add a plugin marketplace to Octoboard's extension library: its catalogue is read (a git \
         repository is cloned by Octoboard into its own directory) and recorded, and its plugins \
         can then be listed with `list_marketplace_plugins` and installed with \
         `install_marketplace_plugin`. Installs nothing by itself. ",
        asks_first!(),
        " Returns `{marketplace, note}`. ",
        marketplace_fields!()
    ),
    schema: || {
        object_schema(
            json!({
                "source": {
                    "type": "string",
                    "description": "Where the marketplace is: an absolute folder on the daemon's \
                                    machine (or one starting with `~`), a git repository's URL, \
                                    or a GitHub repository as `owner/repo`.",
                },
                "format": {
                    "type": "string",
                    "enum": crate::providers::marketplace_formats()
                        .map(|(agent, _)| agent.wire_name())
                        .collect::<Vec<_>>(),
                    "description": "The agent whose catalogue format to read it in, by its id. \
                                    Left out, the format the source has; of several, the first \
                                    of these that it has.",
                },
            }),
            &["source"],
        )
    },
};

pub(super) const REMOVE_EXTENSION_MARKETPLACE: ToolDef = ToolDef {
    name: "remove_extension_marketplace",
    description: concat!(
        "Remove a plugin marketplace from Octoboard's extension library. The packages installed \
         from it stay in the library, and keep reaching the sessions their rules match, but can \
         no longer be updated. ",
        asks_first!(),
        " Returns `{removed, note}`, `removed` the marketplace's id."
    ),
    schema: || {
        object_schema(
            json!({ "marketplace": extension_id(
                "The marketplace's id (`list_extension_marketplaces`)."
            ) }),
            &["marketplace"],
        )
    },
};

pub(super) const INSTALL_MARKETPLACE_PLUGIN: ToolDef = ToolDef {
    name: "install_marketplace_plugin",
    description: concat!(
        "Install a plugin a marketplace offers into Octoboard's extension library, fetched by \
         Octoboard itself (no agent's plugin command is run). A plugin already installed from \
         that marketplace is refused: update it with `install_extension_update`. A new package is \
         given a default rule, every workspace's hub and project sessions of every agent: pass \
         `rules` to give it others in the same approval, or call `set_extension_rules` \
         afterwards. ",
        new_sessions_only!(),
        asks_first!(),
        " Returns `{extension, note}`, `extension` the package as `list_extensions` shows it."
    ),
    schema: || {
        object_schema(
            json!({
                "marketplace": extension_id(
                    "The marketplace's id (`list_extension_marketplaces`)."
                ),
                "plugin": {
                    "type": "string",
                    "description": "The plugin's name in the catalogue, as \
                                    `list_marketplace_plugins` gives it.",
                },
                "rules": optional_rules_schema(),
            }),
            &["marketplace", "plugin"],
        )
    },
};

pub(super) const IMPORT_EXTENSION: ToolDef = ToolDef {
    name: "import_extension",
    description: concat!(
        "Import a skill or plugin package into Octoboard's extension library from a folder or a \
         zip archive on the daemon's machine, or from a git repository (cloned with the user's \
         `git`): a skill is a directory with a `SKILL.md`, a plugin one with a plugin manifest. \
         It is copied into the library, so the source can go \
         afterwards; an imported package is never updated, and a package of the same name \
         imported before is refused. A new package is given a default \
         rule, every workspace's hub and project sessions of every agent: pass `rules` to give \
         it others in the same approval, or call `set_extension_rules` afterwards. ",
        new_sessions_only!(),
        asks_first!(),
        " Returns `{extension, note}`, `extension` the package as `list_extensions` shows it."
    ),
    schema: || {
        object_schema(
            json!({
                "path": {
                    "type": "string",
                    "description": "What to import: an absolute path on the daemon's machine (or one \
                                    starting with `~`) to a folder or zip archive, or a git \
                                    source: a git URL (`https://`, `ssh://`, `file://` or \
                                    `user@host:path`), a GitHub repository as `owner/repo`, a \
                                    folder inside one as `owner/repo/<path>`, or a GitHub \
                                    `https://github.com/owner/repo/tree/<ref>/<path>` URL. The \
                                    repository, or the folder, is the package: one package per \
                                    call.",
                },
                "rules": optional_rules_schema(),
            }),
            &["path"],
        )
    },
};

pub(super) const INSTALL_EXTENSION_UPDATE: ToolDef = ToolDef {
    name: "install_extension_update",
    description: concat!(
        "Bring a marketplace's package up to the version its marketplace offers now (see \
         `check_extension_updates`); a package already up to date is left as it is. Only a \
         package installed from a marketplace that is still recorded can be updated. ",
        new_sessions_only!(),
        asks_first!(),
        " Returns `{extension, note}`, `extension` the package as `list_extensions` shows it."
    ),
    schema: || {
        object_schema(
            json!({ "extension": extension_id("The package's id (`list_extensions`).") }),
            &["extension"],
        )
    },
};

pub(super) const SET_EXTENSION_AUTO_UPDATE: ToolDef = ToolDef {
    name: "set_extension_auto_update",
    description: concat!(
        "Turn the automatic updates of a marketplace's package on or off: while on, Octoboard \
         installs the version its marketplace offers when it starts and once a day. Turning them \
         on is refused for a package that is not from a marketplace still recorded. ",
        asks_first!(),
        " Returns `{extension, auto_update, note}`, `extension` the package's id."
    ),
    schema: || {
        object_schema(
            json!({
                "extension": extension_id("The package's id (`list_extensions`)."),
                "auto_update": { "type": "boolean" },
            }),
            &["extension", "auto_update"],
        )
    },
};

pub(super) const SET_EXTENSION_ENABLED: ToolDef = ToolDef {
    name: "set_extension_enabled",
    description: concat!(
        "Turn a package of Octoboard's extension library on or off. A package that is off reaches \
         no session, whatever its rules say, and keeps its rules for when it is turned on again; \
         this is the way to stop a package, a built-in one included, without deleting it. A skill \
         package or a whole plugin is turned on or off as one; with `skill`, only that one skill \
         of a plugin is turned on or off (the names are those `skills` of `list_extensions` \
         shows), its other skills and its MCP servers staying as they are; with `server`, only \
         that one MCP server of a plugin (the names are those `servers` of `list_extensions` \
         shows), the rest of the plugin staying as it is. Name a skill or a server, not both. ",
        new_sessions_only!(),
        asks_first!(),
        " Returns `{extension, skill, server, enabled, note}`, `extension` the package's id, \
         `skill` the skill's name and `server` the server's, each null where not named."
    ),
    schema: || {
        object_schema(
            json!({
                "extension": extension_id("The package's id (`list_extensions`)."),
                "skill": {
                    "type": "string",
                    "description": "The name of one skill of a plugin to turn on or off on its \
                                    own; leave out for the package as a whole."
                },
                "server": {
                    "type": "string",
                    "description": "The name of one MCP server of a plugin to turn on or off on \
                                    its own; leave out for the package as a whole."
                },
                "enabled": { "type": "boolean" },
            }),
            &["extension", "enabled"],
        )
    },
};

pub(super) const DELETE_EXTENSION: ToolDef = ToolDef {
    name: "delete_extension",
    description: concat!(
        "Delete a package from Octoboard's extension library as a whole, with its rules and \
         every version it stored. A built-in package cannot be deleted; turn it off with \
         `set_extension_enabled` to stop it reaching sessions. ",
        new_sessions_only!(),
        asks_first!(),
        " Returns `{deleted, note}`, `deleted` the package's id."
    ),
    schema: || {
        object_schema(
            json!({ "extension": extension_id("The package's id (`list_extensions`).") }),
            &["extension"],
        )
    },
};

pub(super) const SET_EXTENSION_RULES: ToolDef = ToolDef {
    name: "set_extension_rules",
    description: concat!(
        "Replace the assignment rules of a package of Octoboard's extension library, which say \
         which sessions it reaches; an empty list leaves it reaching none. A built-in package's \
         rules can be changed too. ",
        about_rules!(),
        new_sessions_only!(),
        asks_first!(),
        " Returns `{extension, rules, note}`, `extension` the package's id and `rules` as stored."
    ),
    schema: || {
        object_schema(
            json!({
                "extension": extension_id("The package's id (`list_extensions`)."),
                "rules": rules_schema(),
            }),
            &["extension", "rules"],
        )
    },
};

/// What a connector's server is, as `create_connector` and `update_connector` take it.
fn connector_server_schema(description: &str) -> Value {
    let value = json!({
        "type": "object",
        "description": "A value: `{kind: \"plain\", text}` passed as written; `{kind: \"env\", \
                        text}` whose `${NAME}` and `${NAME:-default}` are filled in from the \
                        launch's environment (`Bearer ${API_TOKEN}`); or `{kind: \"secret\"}`, a \
                        secret the user fills in Settings, kept in the system's credential \
                        store. A secret cannot be given a value here: give a token as an `env` \
                        reference, or as a secret for the user to fill in. In `update_connector`, \
                        `{kind: \"secret\", set: true}`, as `list_extensions` shows it, keeps the \
                        secret that is set.",
        "properties": {
            "kind": { "type": "string", "enum": ["plain", "env", "secret"] },
            "text": { "type": "string" },
            "set": { "type": "boolean" },
        },
        "required": ["kind"],
    });
    json!({
        "type": "object",
        "description": description,
        "properties": {
            "type": {
                "type": "string",
                "enum": ["local", "remote"],
                "description": "`local`, a command the agent starts and speaks to over its \
                                standard input and output; `remote`, a server reached over HTTP.",
            },
            "command": {
                "type": "string",
                "description": "For `local`: the program, a name on the `PATH` or a path.",
            },
            "args": {
                "type": "array",
                "items": { "type": "string" },
                "description": "For `local`: its arguments, in order.",
            },
            "env": {
                "type": "object",
                "additionalProperties": value.clone(),
                "description": "For `local`: environment variables by name, besides the \
                                session's own.",
            },
            "cwd": {
                "type": "string",
                "description": "For `local`: the absolute directory it starts in; left out for \
                                the session's own.",
            },
            "url": {
                "type": "string",
                "description": "For `remote`: its `http` or `https` URL.",
            },
            "transport": {
                "type": "string",
                "enum": ["streamable_http", "sse"],
                "description": "For `remote`: MCP's streamable HTTP, or the older SSE transport.",
            },
            "headers": {
                "type": "object",
                "additionalProperties": value,
                "description": "For `remote`: request headers by name, sent with every request.",
            },
            "oauth": {
                "type": "object",
                "description": "For `remote` over `streamable_http` only: the server signs in \
                                with OAuth, which the user does via sign_in_connector or Settings; Octoboard \
                                holds the sign-in and forwards the sessions' requests, so no \
                                agent holds a token. Leave out for a server that does not. \
                                `{}` registers a client at each sign-in, where the server \
                                offers that. An update that leaves `oauth` out turns OAuth off \
                                and signs Octoboard out: send it back as `list_extensions` \
                                shows it to keep it.",
                "properties": {
                    "client_id": {
                        "type": "string",
                        "description": "The client id the server's operator issued, for a \
                                        server that offers no dynamic client registration.",
                    },
                    "client_secret": {
                        "type": "object",
                        "description": "The client's secret, only with a `client_id`: \
                                        `{kind: \"secret\"}`, for the user to fill in Settings, \
                                        or `{kind: \"secret\", set: true}` in an update, as \
                                        `list_extensions` shows it, to keep the one that is \
                                        set. A value cannot be given here.",
                        "properties": {
                            "kind": { "type": "string", "enum": ["secret"] },
                            "set": { "type": "boolean" },
                        },
                        "required": ["kind"],
                    },
                },
            },
        },
        "required": ["type"],
    })
}

pub(super) const CREATE_CONNECTOR: ToolDef = ToolDef {
    name: "create_connector",
    description: concat!(
        "Create a connector in Octoboard's extension library: one standalone MCP server Octoboard \
         gives the sessions its rules match, whatever their agent, alongside the agent's own \
         servers (a connector wins over a plugin's or the account's own server of the same name). \
         Give `name` and `server`, or `mcp_json`: an MCP configuration such as `{\"mcpServers\": \
         {...}}` from an MCP server's README, whose server is created under its key (with `name` \
         to choose one where it defines several, or to rename its only one; call once per \
         server). In an `mcp_json`, a value holding `${` is an environment reference and any \
         other is plain text. Never pass a token's value: give it as `${VAR}`, or create the \
         entry as a secret for the user to fill in Settings. A connector of the same name is \
         refused: change it with `update_connector`. A new connector is given a default rule, \
         every workspace's hub and project sessions of every agent: pass `rules` to give it \
         others in the same approval. ",
        new_sessions_only!(),
        asks_first!(),
        " Returns `{extension, note}`, `extension` the connector as `list_extensions` shows it."
    ),
    schema: || {
        object_schema(
            json!({
                "name": {
                    "type": "string",
                    "description": "The connector's name, the key its MCP server has in each \
                                    agent's configuration: 1 to 64 letters, digits, `-` and \
                                    `_`, not `octoboard`. Required with `server`.",
                },
                "description": {
                    "type": "string",
                    "description": "What the connector is for, shown in Settings.",
                },
                "server": connector_server_schema(
                    "The connector's MCP server; give this or `mcp_json`."
                ),
                "mcp_json": {
                    "type": "string",
                    "description": "An MCP JSON configuration defining the server, as text: \
                                    `{\"mcpServers\": {\"name\": {...}}}`, VS Code's \
                                    `{\"servers\": {...}}`, or the bare object of servers by \
                                    name. Give this or `server`.",
                },
                "rules": optional_rules_schema(),
            }),
            &[],
        )
    },
};

pub(super) const UPDATE_PLUGIN_SERVER: ToolDef = ToolDef {
    name: "update_plugin_server",
    description: concat!(
        "Configure an MCP server a plugin of Octoboard's extension library declares (`servers` of \
         the plugin in `list_extensions`, which also shows what the server names in \
         `named_variables`, what is given, and `missing_variables`). A plugin defines its server; \
         the user configures it: `variables` gives values to the `${NAME}` references the \
         definition names, used ahead of the launch's environment and the reference's default; \
         `env` (local server) and `headers` (remote server) replace or add entries; `oauth` has \
         Octoboard sign in to a remote server over streamable HTTP, which the user does via sign_in_connector or \
         Settings. Each is left as it is where not given, taken back where null, and replaces the \
         whole where an object: send back a secret that is set as `list_extensions` shows it \
         (`{kind: \"secret\", set: true}`) to keep it; one left out is removed. A secret cannot be \
         given a value here, and a variable's value is plain text or a secret, not a reference. \
         A server left with a variable nothing fills is not given to sessions. ",
        new_sessions_only!(),
        asks_first!(),
        " Returns `{extension, note}`, `extension` the plugin as `list_extensions` shows it."
    ),
    schema: || {
        let value = json!({
            "type": "object",
            "description": "A value: `{kind: \"plain\", text}`; `{kind: \"env\", text}` whose \
                            `${NAME}` is filled in from the launch's environment (not for \
                            `variables`); or `{kind: \"secret\"}`, a secret the user fills in \
                            Settings. `{kind: \"secret\", set: true}` keeps the secret that is \
                            set.",
            "properties": {
                "kind": { "type": "string", "enum": ["plain", "env", "secret"] },
                "text": { "type": "string" },
                "set": { "type": "boolean" },
            },
            "required": ["kind"],
        });
        let entries = |description: &str| {
            json!({
                "type": ["object", "null"],
                "additionalProperties": value.clone(),
                "description": description,
            })
        };
        object_schema(
            json!({
                "extension": extension_id("The plugin's id (`list_extensions`)."),
                "server": {
                    "type": "string",
                    "description": "The name of the plugin's MCP server (`servers` of the plugin).",
                },
                "variables": entries(
                    "Values by variable name, for the names `named_variables` lists."
                ),
                "env": entries("For a local server: values by environment variable name."),
                "headers": entries("For a remote server: values by header name."),
                "oauth": {
                    "type": ["object", "null"],
                    "description": "For a remote server over streamable HTTP: Octoboard signs in \
                                    to it. `client_id` and `client_secret` (a secret value) are \
                                    for a server with no dynamic client registration.",
                    "properties": {
                        "client_id": { "type": "string" },
                        "client_secret": value,
                    },
                },
            }),
            &["extension", "server"],
        )
    },
};

pub(super) const UPDATE_CONNECTOR: ToolDef = ToolDef {
    name: "update_connector",
    description: concat!(
        "Change a connector of Octoboard's extension library: its name, its description or its \
         MCP server, each left as it is where not given. A `server` replaces the connector's \
         whole: send back a secret that is set as `list_extensions` shows it (`{kind: \
         \"secret\", set: true}`) to keep it; one left out is removed. Send `oauth` back too: a \
         server without it no longer signs in with OAuth, and Octoboard is signed out. A secret \
         cannot be given a value here. Turning a connector on or off, its rules and its deletion are \
         `set_extension_enabled`, `set_extension_rules` and `delete_extension`. ",
        new_sessions_only!(),
        asks_first!(),
        " Returns `{extension, note}`, `extension` the connector as `list_extensions` shows it."
    ),
    schema: || {
        object_schema(
            json!({
                "extension": extension_id("The connector's id (`list_extensions`)."),
                "name": {
                    "type": "string",
                    "description": "Its new name: 1 to 64 letters, digits, `-` and `_`, not \
                                    `octoboard`.",
                },
                "description": {
                    "type": ["string", "null"],
                    "description": "Its new description; null or blank clears it.",
                },
                "server": connector_server_schema(
                    "The MCP server that replaces the connector's, whole."
                ),
            }),
            &["extension"],
        )
    },
};
