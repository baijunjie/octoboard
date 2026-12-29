# Skill and plugin tools for agents

The tools of Octoboard's MCP server through which a session reads, and a hub session changes, Octoboard's library
of skills, plugins and connectors (see `docs/product/skills-and-plugins.md`) and its marketplaces (see
`docs/product/plugin-marketplaces-and-updates.md`). They do what the Settings section does (see
`docs/product/skills-and-plugins-settings.md`), and refuse what it refuses. The library is the application's, not a
workspace's: every session reads the same library.

## Who is offered which tools

| Tools | Hub session | Project coordinator | Project worker |
|---|---|---|---|
| `extensions_guide`, `list_extensions`, `list_extension_files`, `read_extension_file`, `list_extension_marketplaces`, `list_marketplace_plugins` | yes | yes | yes |
| `refresh_extension_marketplace`, `check_extension_updates`, `test_connector` | yes | — | — |
| `sign_in_connector` | yes, always with the user's explicit approval | — | — |
| `add_extension_marketplace`, `remove_extension_marketplace`, `install_marketplace_plugin`, `import_extension`, `install_extension_update`, `set_extension_auto_update`, `set_extension_enabled`, `delete_extension`, `set_extension_rules`, `create_connector`, `update_connector`, `update_plugin_server` | yes, with the user's approval | — | — |

The role descriptions and the hub session's instruction file name only `extensions_guide` for the library, and
leave the rest of the tools to it (see "What is injected on every launch" in `docs/product/launching-agents.md`).

## The guide: `extensions_guide`

Takes no arguments and returns `guide` and `tools`. `guide` says what the library is (packages reaching the sessions
their rules match, none while a package has no rule or is turned off, an imported, installed or created one starting
with the rule for every session, and that it is the user's), what a connector is (one standalone MCP server, winning
over a plugin's or the account's own server of the same name, its secrets never shown, only whether each is set), that a
plugin's MCP server stays the plugin's and is only given values, that a change reaches only sessions started or
restarted afterwards, and, to a hub session, that it changes the library only when the user asked, that each
library change waits for approval unless the user chose automatic approval, that OAuth sign-in always asks, how a refusal or
a withdrawal ends, and that a token is given only as a `${VAR}` reference or as a secret the user fills in Settings; to
a project session, that it only reads. `tools` lists the extension tools the caller is offered, each `{tool, when}`.

## Reading the library

- **`list_extensions`** (no arguments) returns `extensions`, each `{id, kind, origin, name, description, version,
  auto_update, enabled, skills, servers, marketplace, marketplace_name, connector, connector_sign_in,
  connector_missing_variables, overridden_by, connection, rules}`: `kind` is `skill`, `plugin` or `connector`; `origin` is `marketplace`, `import`,
  `built_in` or, for a connector, `created`; `skills` is a plugin's skills, each `{name, enabled}` (empty for a
  standalone skill, which is turned on or off as one, and for a connector); `servers` is the MCP servers a plugin
  declares, each `{name, enabled, definition, named_variables, variables, env, headers, oauth, sign_in, revision,
  missing_variables, overridden_by, connection}` (see "A plugin's MCP servers" below; empty for any other package);
  `connector` is a connector's MCP server as `create_connector` takes it, each secret shown only as `{kind: "secret",
  set}`, never its value (`null` for any other package); and `rules` the package's rules in order (see "Arguments and
  shapes" below). Optional fields absent are `null`.
- `connector_sign_in` is a standalone OAuth connector's sign-in record, in the same form as a plugin server's
  `sign_in` (see "A plugin's MCP servers" below). It is `null` for other entries.
- For a connector, `connector_missing_variables` is the variables its references name that the environment, as the
  daemon last read it, does not set and that have no default, which keep it from sessions (empty where there are none,
  and until the daemon has read the environment once, and for any other package). Listing the library has the
  environment read again in the background where the daemon's last reading is over a minute old (see "Configuring a
  plugin's MCP server" in `docs/product/skills-and-plugins.md`).
- `overridden_by`, for a connector and for each plugin's server with no connector of its name, lists the agents whose
  current configuration takes precedence, each `{agent, account?, source, project?}`. The listing rechecks the
  configurations described in "MCP servers of one name" in `docs/product/skills-and-plugins.md`. The default account
  omits `account`. The `source` is `account_config` or `project_config`, with `project` set for the latter.
  An empty list means no conflict was confirmed. `connection`, for the same servers, is the latest result as
  `test_connector` returns it. It is `null` until a test runs after the daemon starts, and for a skill or plugin.
- **`list_extension_files`** takes `extension` and returns `extension` and `files`, each `{path, kind, size}`, of the
  current version.
- **`read_extension_file`** takes `extension` and `path` and returns `{extension, path, size, content, media_type,
  truncated}`: `content` is the text of a text file and `null` otherwise; `media_type` is that of a recognised image,
  whose bytes are not returned, and `null` otherwise. A file over 512 KiB is read in part, with `truncated` set.
- **`list_extension_marketplaces`** (no arguments) returns `marketplaces`, each `{id, name, format, source, revision,
  refreshed_at}`, `format` the id of the agent whose format it is.
- **`list_marketplace_plugins`** takes `marketplace` and returns `marketplace` and `plugins`, each `{name, description,
  version, installable, extension}`, `extension` the id of the package installed from it, where there is one.

## Changing the library

A hub session also has:

- **`refresh_extension_marketplace`** (`marketplace`; returns `marketplace`) and **`check_extension_updates`** (no
  arguments; returns `updates`, each `{extension, version, latest_version}`, after reading every marketplace again).
  They change no package and run without asking; the check installs nothing.
- **`test_connector`** (`extension`, `server?`; returns `{result, tools, reason, failure, status, exit_code, message,
  at}`, those that do not apply `null`) connects to a connector's, or with `server` a plugin's, MCP server as a launch
  would give it and lists its tools, within twenty seconds (see "Testing a connection" in
  `docs/product/skills-and-plugins.md`). `result` is `connected` (`tools` the count), `auth_required`, `unreachable`,
  `failed` or `left_out`; with `left_out`, `reason` says why it was not tried (`no_server`, `variable_not_set`,
  `secret_not_set`, `definition_unreadable`, `given_unreadable`); with any other result but `connected`, `failure`
  says what went wrong (`http_status` with `status`, `sign_in_needed`, `timed_out`, `connect_failed`,
  `transport_failed`, `request_refused`, `session_ended`, `no_answer`, `answer_not_json`, `tools_not_a_list`,
  `output_too_large`, `no_sse_endpoint`, `command_not_found`, `start_failed`, `process_exited` with `exit_code` where
  the system gave one, `server_error`, `internal_error`); `message` holds only the server's own words or the system's
  error text, where there are any. It changes nothing and runs without asking.
- **The writes**, each asking the user first (see "The user's approval of a change" below):
  - `add_extension_marketplace` (`source`, `format?`; returns `marketplace` and a `note`);
  - `remove_extension_marketplace` (`marketplace`; returns `removed` and a `note`);
  - `install_marketplace_plugin` (`marketplace`, `plugin`, `rules?`) and `import_extension` (`path`, `rules?`), each
    returning `extension` (the package, as `list_extensions` shows it) and a `note`; `rules`, when given, are set on
    the new package in the same approval, in place of the default rule. `import_extension` imports one package per call,
    from a folder, a zip archive or a git source (see "Sources" in `docs/product/importing-skills-and-plugins.md`); the
    repository, or the folder of it the source names, is the package. Choosing several skills out of a source has no
    tool;
  - `install_extension_update` (`extension`; returns `extension` and a `note` saying whether a new version was
    installed);
  - `set_extension_auto_update` (`extension`, `auto_update`; returns both and a `note`);
  - `set_extension_enabled` (`extension`, `skill?`, `server?`, `enabled`; returns `extension`, `skill`, `server` and
    `enabled` and a `note`): turns a standalone skill, a whole plugin or a connector on or off, a built-in one
    included, or with `skill` that one skill of a plugin, or with `server` that one MCP server of a plugin, by the name
    `list_extensions` shows; a skill and a server are not named together;
  - `delete_extension` (`extension`; returns `deleted` and a `note`);
  - `set_extension_rules` (`extension`, `rules`; returns `extension`, `rules` as stored and a `note`), replacing the
    package's rules whole;
  - `create_connector` (`name?`, `description?`, `server?`, `mcp_json?`, `rules?`; returns `extension`, the connector as
    `list_extensions` shows it, and a `note`): from `name` and `server`, or from an MCP JSON (see "Connectors" below);
    `rules`, when given, are set in the same approval, in place of the default rule;
  - `update_connector` (`extension`, `name?`, `description?`, `server?`; returns `extension` and a `note`): changes a
    connector's name, its description (`null` clears it) or its server, which `server` replaces whole; each is left as
    it is where not given;
  - `update_plugin_server` (`extension`, `server`, `variables?`, `env?`, `headers?`, `oauth?`; returns `extension` and
    a `note`):
    gives one MCP server of a plugin its values and says whether Octoboard signs in to it (see "A plugin's MCP servers"
    below); each is left as it is where not given.

Turning a connector on and off, its rules and its deletion are `set_extension_enabled`, `set_extension_rules` and
`delete_extension`, as for any package. A plugin's MCP server is turned on and off with `set_extension_enabled` and its
`server`; it has no rules and no deletion of its own. A hub session can ask the user to sign in (see
"Requesting an OAuth sign-in" below). Signing out is available in Settings only.

The descriptions and the notes say that a change reaches sessions started or restarted afterwards only.

### Connectors

A connector's server is `{type: "local", command, args?, env?, cwd?}` or `{type: "remote", url, transport, headers?,
oauth?}` (`transport` `streamable_http` or `sse`), checked as the Settings section checks it. `oauth`, for a server over
streamable HTTP only, says that Octoboard signs in with OAuth (see "Connectors that sign in
with OAuth" in `docs/product/skills-and-plugins.md`): `{}`, or `{client_id, client_secret?}` for a server that offers no
dynamic client registration, `client_secret` only ever `{kind: "secret"}` or, kept, `{kind: "secret", set: true}`. An
`update_connector` whose `server` leaves `oauth` out turns OAuth off, which signs Octoboard out. Each environment variable and
header is a value: `{kind: "plain", text}` passed as written, `{kind: "env", text}` whose `${NAME}` and
`${NAME:-default}` are filled in from the launch's environment, or `{kind: "secret"}`, a secret kept in the system's
credential store, or in Octoboard's secrets file where the store does not keep it (see "Connectors" in
`docs/product/skills-and-plugins.md`).

**A secret's value never passes through a tool**: a value the agent could pass would already be in its conversation.
A token is given as an `env` reference (`Bearer ${API_TOKEN}`), or the entry is left a secret that is not set, for the
user to fill in Settings; a secret given a `value` is refused before the user is asked. In `update_connector`, a secret
that is set is kept by sending it back as `list_extensions` shows it, `{kind: "secret", set: true}`; one left out of the
new server is removed. No tool returns a secret's value: the reads, the results, the request's dialog and the refusals
say only whether it is set.

An **MCP JSON** is the configuration most agents' files and MCP servers' READMEs give: an object of servers by name under
`mcpServers` (or VS Code's `servers`), or the bare object. A server with a `command` is local, with its `args`, `env`
and `cwd`; one with a `url` (Gemini CLI's `httpUrl`, Windsurf's `serverUrl`) is remote, over SSE where its `type` (or
`transport`) says `sse` and over streamable HTTP otherwise, with its `headers`. A value holding `${` becomes an `env`
value, any other a `plain` one; other keys of a server are passed over. The server is created under its key; of an MCP
JSON defining several, `name` picks one, and the call is made once per server; of one defining a single server, `name`
renames it. The JSON is passed as text (or as an object).

### A plugin's MCP servers

A plugin's MCP server is the plugin's own, and a tool gives it only what Settings does (see "Configuring a plugin's MCP
server" in `docs/product/skills-and-plugins.md`). `list_extensions` shows each as `{name, enabled, definition,
named_variables, variables, env, headers, oauth, sign_in, revision, missing_variables, overridden_by, connection}`
(`overridden_by` and `connection` as for a connector, above):

- `definition` is the server as the plugin's current version declares it, in a connector's shape without `cwd` and
  `oauth`, each of its own environment and header values an `env` value (`null` where it could not be read);
- `named_variables` is the variables the definition names (`${NAME}`), each `{name, places}` with `places` among
  `command`, `args`, `url`, `env` and `headers`, and `variables` the values given to variables, by name, each `plain`
  or a secret;
- `env` and `headers` are the values given to its environment variables or headers, by name, as a connector's values
  are shown; a secret, here and in `variables`, only as `{kind: "secret", set}`;
- `oauth` is `{}` or `{client_id, client_secret?}` where Octoboard signs in to it and `null` where the agent does, and
  `sign_in` then `{state, signed_in_at?, error?, expiry?, address_changed_through?, waiting_run?}` as Settings shows
  it: `state` `signed_out`, `signed_in` or `expired`; `error` why it expired in the server's or the system's words;
  `expiry` `address_changed` where Octoboard expired it because the server's address changed, with
  `address_changed_through` `variable`, `update` or `environment`; `waiting_run` while a browser sign-in waits;
- `revision` is how many times its values have been changed, from 0;
- `missing_variables` names the variables it still needs that have no value: none given, none in the environment as
  the daemon last read it, and no default (empty where there are none, and until the daemon has read the environment
  once).

`update_plugin_server` names the plugin by `extension` and the server by `server`, as `list_extensions` shows them.
`variables`, `env` (for a local server) and `headers` (for a remote one) each replace the values given whole: an empty
object takes every value back, a secret that is set is kept by sending it back as `{kind: "secret", set: true}`, and
one given a `value` is refused before the user is asked. A value of `variables` fills in the variable of that name
wherever the server names it and is `{kind: "plain", text}` or a secret, never a reference; a value of `env` or
`headers` replaces the plugin's own for that entry, or adds the entry, and is given as a connector's is. To give what a
definition asks for as `${NAME}`, set `variables`, not the entry that names it. `oauth`, for a remote server that can
be signed in to, is `{}` or `{client_id, client_secret?}` to have Octoboard sign in to it, and `null` to leave signing
in to the agent, which signs Octoboard out. The command, arguments, URL and transport cannot be changed.

### Arguments and shapes

A package is named by its `id`, a marketplace by its `id`, and a plugin of a marketplace by its name in the catalogue,
compared without regard to case. A rule is `{workspace_ids?, session_kinds, agents?}`: `workspace_ids` the workspaces whose
sessions it matches (absent for every workspace), `session_kinds` `hub`, `project` or `both`, and `agents` the agent
ids whose sessions it matches (absent for every agent; an empty list matches none). A `path` to import is absolute or
starts with `~`, or is a git source in one of the forms of "Sources" in `docs/product/importing-skills-and-plugins.md`.

## Requesting an OAuth sign-in

A hub session calls `sign_in_connector` with `extension`, the package id from `list_extensions`. For a standalone
connector, omit `server`. For a plugin, supply its MCP server's name as `server`. Octoboard checks that the target
exists and has OAuth enabled before asking the user. If the package name, version or selected server's configuration
changes before the page is ready, the call fails. Trying again requires a new approval.

**The user must approve each sign-in**, even with automatic approval of extension changes on. The request names the
package and, for a plugin, the server. It waits up to 8 minutes (see "Waiting for the answer" in
`docs/product/session-requests.md`). A repeat request from the same session for the same target replaces the one
still waiting. A refusal, timeout or withdrawal opens no page. Only the client that approves receives the sign-in
page, where the user completes authorization (see "Connectors that sign in with OAuth" in
`docs/product/skills-and-plugins.md`).

The tool returns `{extension, server, run, note}` once the page is ready, with `server` set to `null` for a standalone
connector. The run still awaits the user. A separate message to the requesting session identifies the run and reports
success, failure, cancellation or timeout. If Octoboard loses track of the run, the message asks the agent to check
`list_extensions`. Look for `state` and `waiting_run` in `connector_sign_in` or the matching entry's `servers[].sign_in`.
The tool result and messages contain no authorization URL, callback address or credentials.

## The user's approval of a change

**Every write is a session request** (see `docs/product/session-requests.md`), unless the user has turned on
**Automatically approve skill, plugin and connector changes** (see that section in `docs/product/agent-behavior-settings.md`): the
change is made only once the user approves it. The call waits for the user's answer for up to 8 minutes, with the
caller's hand raised meanwhile, and ends as any request ends — approved, refused, timed out, or withdrawn, the agent
cancelling the call or its connection dropping included; a refusal or no answer changes nothing (see "Waiting for the
answer", "How a request ends" and "The outcome message" in `docs/product/session-requests.md`).

**What can be told to be refused is refused before the user is asked**, with no dialog: an unknown package or
marketplace; a plugin the marketplace does not offer, whose source Octoboard does not install from, or that is
installed already; an import path that is neither absolute nor a git source; an update, or automatic updates, for a package
of no marketplace still added; a skill the plugin does not hold, or a server it does not declare; values or a sign-in a
plugin's server cannot be given (a reference as a variable's value, or a variable under a name no environment variable
can have; environment variables for a remote server; headers or a sign-in for a local one; a sign-in for a server that
cannot be signed in to; a name Settings would refuse); rules naming a workspace there is none of, or more than
32 rules; deleting a built-in package, which can be turned off instead; and for connectors, a name or server the
Settings section would refuse, a name another connector holds (compared without regard to case), a secret given a value
or kept where it is not set, a server and an MCP JSON at once, an MCP JSON that defines no server, or several and no
`name` among them, an update of a package that is no connector, and an update that changes nothing. Anything else is refused when the approved
change is carried out, as the Settings section's would be.

**One request per tool and package.** A request of the same tool for the same package (for
`remove_extension_marketplace`, the same marketplace; for `update_plugin_server`, the same server of the plugin) takes
the place of the caller's waiting one, which is withdrawn;
the writes that add something (`add_extension_marketplace`, `install_marketplace_plugin`, `import_extension`,
`create_connector`) name neither, so they replace nothing and wait side by side.

**With Automatically approve skill, plugin and connector changes on, a write is not a request at all**: the change is made at
once, with no dialog, no raised hand and no wait; what it refuses is refused at that moment, and the result is the
tool's own. The setting is read once, when the call is made (see "Approving requests automatically" in
`docs/product/session-requests.md`).

## The confirmation of a change

A plain confirmation, with **Refuse** and a confirm button for what an approval does, and nothing to change. Its title
and button say what the call asks: to add or remove a marketplace, install a plugin, import a skill or plugin, update a
plugin, enable or disable automatic updates, enable or disable a skill, a plugin, a plugin's MCP server or a connector,
delete a skill, plugin or connector (titled by its kind where the request says it), change rules, create or change a
connector, or configure a plugin's MCP server. Deleting a package and removing a
marketplace have a destructive confirm button.

- **One sentence says who asks and for what**, naming the requesting session as a request for a session names it (see
  "The confirmation dialog" in `docs/product/session-requests.md`), and the package, the plugin's skill or the
  marketplace by its name (by its id where the request does not name it); for a plugin's MCP server, the server and its
  plugin.
- **A line on what follows**, where there is more: a removed marketplace's plugins stay but can no longer be updated;
  automatic updates install new versions at daemon start and once a day, or, turned off, only when the user updates
  the plugin; turning off keeps the rules.
- **A list of values**: a marketplace's source and format (the agent's name, or found automatically); an import's
  source; the kind and the marketplace of the package acted on; the rules an install, an import or a new
  connector gives the new package (those the call gave, else the default rule); for a new connector its description and
  server, and for a connector's change its new name, its new description (or that it is removed) and its new server,
  where the call changes them — a local server's command line, working directory and environment variables, a remote
  one's URL, transport and headers, each value as written, an `env` value said to come from the environment, and a
  secret only as set or not set; for a plugin's MCP server, the server and its plugin, the values its variables and
  its environment variables or headers would be given, worded the same way (or that every value is taken back), and
  whether the app or each agent signs in to it, with the client id, where the call changes them; and for new rules,
  the package's **current rules**, read from the library as they stand now, beside the **new rules**. Rules are worded
  as the Settings section words them. A source or path is shown as the call gave it.
- **A change that reaches sessions** ends by saying it reaches only new and restarted sessions.

Every value is plain text, and the text wraps anywhere so a long name or source does not widen the dialog.
