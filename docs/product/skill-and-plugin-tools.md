# Skill and plugin tools for agents

The tools of Octoboard's MCP server through which a session reads, and a console session changes, Octoboard's library
of skills, plugins and connectors (see `docs/product/skills-and-plugins.md`) and its marketplaces (see
`docs/product/plugin-marketplaces-and-updates.md`). They do what the Settings section does (see
`docs/product/skills-and-plugins-settings.md`), and refuse what it refuses. The library is the application's, not a
console's: every session reads the same library.

## Who is offered which tools

| Tools | Console session | Project coordinator | Project worker |
|---|---|---|---|
| `extensions_guide`, `list_extensions`, `list_extension_files`, `read_extension_file`, `list_extension_marketplaces`, `list_marketplace_plugins` | yes | yes | yes |
| `refresh_extension_marketplace`, `check_extension_updates` | yes | — | — |
| `add_extension_marketplace`, `remove_extension_marketplace`, `install_marketplace_plugin`, `import_extension`, `install_extension_update`, `set_extension_auto_update`, `set_extension_enabled`, `delete_extension`, `set_extension_rules`, `create_connector`, `update_connector` | yes, with the user's approval | — | — |

The role descriptions and the console session's instruction file name only `extensions_guide` for the library, and
leave the rest of the tools to it (see "What is injected on every launch" in `docs/product/launching-agents.md`).

## The guide: `extensions_guide`

Takes no arguments and returns `guide` and `tools`. `guide` says what the library is (packages reaching the sessions
their rules match, none while a package has no rule or is turned off, an imported, installed or created one starting
with the rule for every session, and that it is the user's), what a connector is (one standalone MCP server, winning
over a plugin's or the account's own server of the same name, its secrets never shown, only whether each is set), that a change reaches only sessions started or restarted afterwards,
and, to a console session, that it changes the library only when the user asked, that each change waits for the user's
approval unless they chose to have such changes approved automatically, how a refusal or a withdrawal ends, and that a
token is given only as a `${VAR}` reference or as a secret the user fills in Settings; to a project session, that it
only reads. `tools` lists the extension tools the caller is offered, each `{tool, when}`.

## Reading the library

- **`list_extensions`** (no arguments) returns `extensions`, each `{id, kind, origin, name, description, version,
  auto_update, enabled, skills, servers, marketplace, marketplace_name, connector, rules}`: `kind` is `skill`, `plugin`
  or `connector`; `origin` is `marketplace`, `import`, `built_in` or, for a connector, `created`; `skills` is a
  plugin's skills, each `{name, enabled}` (empty for a standalone skill, which is turned on or off as one, and for a
  connector); `servers` is the MCP servers a plugin declares, each `{name, enabled}` (empty for any other package);
  `connector` is a connector's MCP server as `create_connector` takes it, each
  secret shown only as `{kind: "secret", set}`, never its value (`null` for any other package); and `rules` the
  package's rules in order (see "Arguments and shapes" below). Optional fields absent are `null`.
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

A console session also has:

- **`refresh_extension_marketplace`** (`marketplace`; returns `marketplace`) and **`check_extension_updates`** (no
  arguments; returns `updates`, each `{extension, version, latest_version}`, after reading every marketplace again).
  They change no package and run without asking; the check installs nothing.
- **The writes**, each asking the user first (see "The user's approval of a change" below):
  - `add_extension_marketplace` (`source`, `format?`; returns `marketplace` and a `note`);
  - `remove_extension_marketplace` (`marketplace`; returns `removed` and a `note`);
  - `install_marketplace_plugin` (`marketplace`, `plugin`, `rules?`) and `import_extension` (`path`, `rules?`), each
    returning `extension` (the package, as `list_extensions` shows it) and a `note`; `rules`, when given, are set on
    the new package in the same approval, in place of the default rule;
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
    it is where not given.

Turning a connector on and off, its rules and its deletion are `set_extension_enabled`, `set_extension_rules` and
`delete_extension`, as for any package.

The descriptions and the notes say that a change reaches sessions started or restarted afterwards only.

### Connectors

A connector's server is `{type: "local", command, args?, env?, cwd?}` or `{type: "remote", url, transport, headers?,
oauth?}` (`transport` `streamable_http` or `sse`), checked as the Settings section checks it. `oauth`, for a server over
streamable HTTP only, says that it signs in with OAuth, which the user does in Settings (see "Connectors that sign in
with OAuth" in `docs/product/skills-and-plugins.md`): `{}`, or `{client_id, client_secret?}` for a server that offers no
dynamic client registration, `client_secret` only ever `{kind: "secret"}` or, kept, `{kind: "secret", set: true}`. An
`update_connector` whose `server` leaves `oauth` out turns OAuth off, which signs Octoboard out. Each environment variable and
header is a value: `{kind: "plain", text}` passed as written, `{kind: "env", text}` whose `${NAME}` and
`${NAME:-default}` are filled in from the launch's environment, or `{kind: "secret"}`, a secret kept in the system's
credential store.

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

### Arguments and shapes

A package is named by its `id`, a marketplace by its `id`, and a plugin of a marketplace by its name in the catalogue,
compared without regard to case. A rule is `{console_id?, session_kinds, agents?}`: `console_id` the one console whose
sessions it matches (absent for every console), `session_kinds` `console`, `project` or `both`, and `agents` the agent
ids whose sessions it matches (absent for every agent; an empty list matches none). A `path` to import is absolute or
starts with `~`.

## The user's approval of a change

**Every write is a session request** (see `docs/product/session-requests.md`), unless the user has turned on
**Automatically approve skill, plugin and connector changes** (see that section in `docs/product/agent-behavior-settings.md`): the
change is made only once the user approves it. The call waits for the user's answer for up to 8 minutes, with the
caller's hand raised meanwhile, and ends as any request ends — approved, refused, timed out, or withdrawn, the agent
cancelling the call or its connection dropping included; a refusal or no answer changes nothing (see "Waiting for the
answer", "How a request ends" and "The outcome message" in `docs/product/session-requests.md`).

**What can be told to be refused is refused before the user is asked**, with no dialog: an unknown package or
marketplace; a plugin the marketplace does not offer, whose source Octoboard does not install from, or that is
installed already; an import path that is not absolute or holds nothing; an update, or automatic updates, for a package
of no marketplace still added; a skill the plugin does not hold, or a server it does not declare; rules naming a console there is none of, or more than
32 rules; deleting a built-in package, which can be turned off instead; and for connectors, a name or server the
Settings section would refuse, a name another connector holds (compared without regard to case), a secret given a value
or kept where it is not set, a server and an MCP JSON at once, an MCP JSON that defines no server, or several and no
`name` among them, an update of a package that is no connector, and an update that changes nothing. Anything else is refused when the approved
change is carried out, as the Settings section's would be.

**One request per tool and package.** A request of the same tool for the same package (for
`remove_extension_marketplace`, the same marketplace) takes the place of the caller's waiting one, which is withdrawn;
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
delete a skill, plugin or connector (titled by its kind where the request says it), change rules, or create or change a
connector. Deleting a package and removing a
marketplace have a destructive confirm button.

- **One sentence says who asks and for what**, naming the requesting session as a request for a session names it (see
  "The confirmation dialog" in `docs/product/session-requests.md`), and the package, the plugin's skill or the
  marketplace by its name (by its id where the request does not name it); for a plugin's MCP server, the server and its
  plugin.
- **A line on what follows**, where there is more: a removed marketplace's plugins stay but can no longer be updated;
  automatic updates install new versions at daemon start and once a day, or, turned off, only when the user updates
  the plugin; turning off keeps the rules.
- **A list of values**: a marketplace's source and format (the agent's name, or found automatically); an import's
  folder or archive; the kind and the marketplace of the package acted on; the rules an install, an import or a new
  connector gives the new package (those the call gave, else the default rule); for a new connector its description and
  server, and for a connector's change its new name, its new description (or that it is removed) and its new server,
  where the call changes them — a local server's command line, working directory and environment variables, a remote
  one's URL, transport and headers, each value as written, an `env` value said to come from the environment, and a
  secret only as set or not set; and for new rules, the package's **current rules**, read from
  the library as they stand now, beside the **new rules**. Rules are worded as the Settings section words them. A
  source or path is shown as the call gave it.
- **A change that reaches sessions** ends by saying it reaches only new and restarted sessions.

Every value is plain text, and the text wraps anywhere so a long name or source does not widen the dialog.
