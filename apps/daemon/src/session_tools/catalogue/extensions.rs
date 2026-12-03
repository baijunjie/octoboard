//! The tools that read and change Octoboard's extension library: the skill and plugin packages
//! Octoboard keeps for the user and hands to the sessions it launches, and the plugin marketplaces
//! it installs them from. Every session reads the library; only a console session changes it, and
//! each change waits for the user's approval unless the user chose to have extension changes
//! approved without asking.

use serde_json::{json, Value};

use crate::protocol::EXTENSION_MAX_RULES;

use super::schemas::{agent_enum, object_schema};
use super::ToolDef;

/// What every one of these tools says of what the library is.
macro_rules! about_the_library {
    () => {
        "Octoboard's extension library holds the skill and plugin packages Octoboard hands to the \
         sessions it launches, whatever their agent or account, without writing anything into a \
         project or an agent's own configuration. A package reaches the sessions its assignment \
         rules match, and none while it has no rule or is turned off (a package that is imported or \
         installed starts with one rule matching every session). A package is a `skill` or a \
         `plugin`; its `origin` is `marketplace` (installed from a plugin marketplace), `import` (imported from \
         a folder or a zip archive) or `built_in` (shipped with Octoboard, which cannot be \
         deleted). "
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
         empty for a skill package), `marketplace` (the id of the marketplace it was installed \
         from, null for any other package and once that marketplace is removed), \
         `marketplace_name` (the name of that marketplace, kept after it is removed; null for any \
         other package) and `rules` (its assignment rules, in order)."
    };
}

/// What a rule is, as the reads show it and `set_extension_rules` takes it.
macro_rules! about_rules {
    () => {
        "A rule is `{console_id?, session_kinds, agents?}`: `console_id` the one console whose \
         sessions it matches (an id from `list_consoles`), left out for every console; \
         `session_kinds` `console`, `project` or `both`; `agents` the agents whose sessions it \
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
                "console_id": {
                    "type": "string",
                    "description": "The one console whose sessions the rule matches, by id \
                                    (`list_consoles`); left out for every console.",
                },
                "session_kinds": {
                    "type": "string",
                    "enum": ["console", "project", "both"],
                    "description": "Which sessions it matches: console sessions, project \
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
         Left out, the package keeps its default rule: every console's console and \
         project sessions, of every agent."
    );
    schema
}

pub(super) const EXTENSIONS_GUIDE: ToolDef = ToolDef {
    name: "extensions_guide",
    description: "Read before you look at or change the user's skill and plugin library \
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
                  (a console session reads it again with `refresh_extension_marketplace`). \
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
         given a default rule, every console's console and project sessions of every agent: pass \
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
         zip archive on the daemon's machine: a skill is a directory with a `SKILL.md`, a plugin \
         one with a plugin manifest. It is copied into the library, so the source can go \
         afterwards; an imported package is never updated, and a package of the same name \
         imported before is refused. A new package is given a default \
         rule, every console's console and project sessions of every agent: pass `rules` to give \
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
                    "description": "The folder or zip archive to import: an absolute path on the \
                                    daemon's machine, or one starting with `~`.",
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
         shows), its other skills and its MCP servers staying as they are. ",
        new_sessions_only!(),
        asks_first!(),
        " Returns `{extension, skill, enabled, note}`, `extension` the package's id and `skill` the \
         skill's name, null for the package as a whole."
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
