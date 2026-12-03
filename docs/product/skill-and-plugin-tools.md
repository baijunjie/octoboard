# Skill and plugin tools for agents

The tools of Octoboard's MCP server through which a session reads, and a console session changes, Octoboard's library
of skills and plugins (see `docs/product/skills-and-plugins.md`) and its marketplaces (see
`docs/product/plugin-marketplaces-and-updates.md`). They do what the Settings section does (see
`docs/product/skills-and-plugins-settings.md`), and refuse what it refuses. The library is the application's, not a
console's: every session reads the same library.

## Who is offered which tools

| Tools | Console session | Project coordinator | Project worker |
|---|---|---|---|
| `extensions_guide`, `list_extensions`, `list_extension_files`, `read_extension_file`, `list_extension_marketplaces`, `list_marketplace_plugins` | yes | yes | yes |
| `refresh_extension_marketplace`, `check_extension_updates` | yes | — | — |
| `add_extension_marketplace`, `remove_extension_marketplace`, `install_marketplace_plugin`, `import_extension`, `install_extension_update`, `set_extension_auto_update`, `set_extension_enabled`, `delete_extension`, `set_extension_rules` | yes, with the user's approval | — | — |

The role descriptions and the console session's instruction file name only `extensions_guide` for the library, and
leave the rest of the tools to it (see "What is injected on every launch" in `docs/product/launching-agents.md`).

## The guide: `extensions_guide`

Takes no arguments and returns `guide` and `tools`. `guide` says what the library is (packages reaching the sessions
their rules match, none while a package has no rule or is turned off, an imported or installed one starting with the
rule for every session, and that it is the user's), that a change reaches only sessions started or restarted afterwards,
and, to a console session, that it changes the library only when the user asked, that each change waits for the user's
approval unless they chose to have such changes approved automatically, and how a refusal or a withdrawal ends; to a
project session, that it only reads. `tools` lists the extension tools the caller is offered, each `{tool, when}`.

## Reading the library

- **`list_extensions`** (no arguments) returns `extensions`, each `{id, kind, origin, name, description, version,
  auto_update, enabled, skills, marketplace, marketplace_name, rules}`: `skills` is a plugin's skills, each `{name,
  enabled}` (empty for a standalone skill, which is turned on or off as one), and `rules` the package's rules in order
  (see "Arguments and shapes" below). Optional fields absent are `null`.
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
  - `set_extension_enabled` (`extension`, `skill?`, `enabled`; returns `extension`, `skill` and `enabled` and a `note`):
    turns a standalone skill or a whole plugin on or off, a built-in one included, or with `skill` that one skill of a
    plugin, by the name `list_extensions` shows;
  - `delete_extension` (`extension`; returns `deleted` and a `note`);
  - `set_extension_rules` (`extension`, `rules`; returns `extension`, `rules` as stored and a `note`), replacing the
    package's rules whole.

The descriptions and the notes say that a change reaches sessions started or restarted afterwards only.

### Arguments and shapes

A package is named by its `id`, a marketplace by its `id`, and a plugin of a marketplace by its name in the catalogue,
compared without regard to case. A rule is `{console_id?, session_kinds, agents?}`: `console_id` the one console whose
sessions it matches (absent for every console), `session_kinds` `console`, `project` or `both`, and `agents` the agent
ids whose sessions it matches (absent for every agent; an empty list matches none). A `path` to import is absolute or
starts with `~`.

## The user's approval of a change

**Every write is a session request** (see `docs/product/session-requests.md`), unless the user has turned on
**Automatically approve skill and plugin changes** (see that section in `docs/product/agent-behavior-settings.md`): the
change is made only once the user approves it. The call waits for the user's answer for up to 8 minutes, with the
caller's hand raised meanwhile, and ends as any request ends — approved, refused, timed out, or withdrawn, the agent
cancelling the call or its connection dropping included; a refusal or no answer changes nothing (see "Waiting for the
answer", "How a request ends" and "The outcome message" in `docs/product/session-requests.md`).

**What can be told to be refused is refused before the user is asked**, with no dialog: an unknown package or
marketplace; a plugin the marketplace does not offer, whose source Octoboard does not install from, or that is
installed already; an import path that is not absolute or holds nothing; an update, or automatic updates, for a package
of no marketplace still added; a skill the plugin does not hold; rules naming a console there is none of, or more than
32 rules; and deleting a built-in package, which can be turned off instead. Anything else is refused when the approved
change is carried out, as the Settings section's would be.

**One request per tool and package.** A request of the same tool for the same package (for
`remove_extension_marketplace`, the same marketplace) takes the place of the caller's waiting one, which is withdrawn;
the writes that add something (`add_extension_marketplace`, `install_marketplace_plugin`, `import_extension`) name
neither, so they replace nothing and wait side by side.

**With Automatically approve skill and plugin changes on, a write is not a request at all**: the change is made at
once, with no dialog, no raised hand and no wait; what it refuses is refused at that moment, and the result is the
tool's own. The setting is read once, when the call is made (see "Approving requests automatically" in
`docs/product/session-requests.md`).

## The confirmation of a change

A plain confirmation, with **Refuse** and a confirm button for what an approval does, and nothing to change. Its title
and button say what the call asks: to add or remove a marketplace, install a plugin, import a skill or plugin, update a
plugin, enable or disable automatic updates, enable or disable a skill or plugin, delete a skill or plugin (titled by
its kind where the request says it), or change rules. Deleting a package and removing a marketplace have a destructive
confirm button.

- **One sentence says who asks and for what**, naming the requesting session as a request for a session names it (see
  "The confirmation dialog" in `docs/product/session-requests.md`), and the package, the plugin's skill or the
  marketplace by its name (by its id where the request does not name it).
- **A line on what follows**, where there is more: a removed marketplace's plugins stay but can no longer be updated;
  automatic updates install new versions at daemon start and once a day, or, turned off, only when the user updates
  the plugin; turning off keeps the rules.
- **A list of values**: a marketplace's source and format (the agent's name, or found automatically); an import's
  folder or archive; the kind and the marketplace of the package acted on; the rules an install or import gives the new
  package (those the call gave, else the default rule); and for new rules, the package's **current rules**, read from
  the library as they stand now, beside the **new rules**. Rules are worded as the Settings section words them. A
  source or path is shown as the call gave it.
- **A change that reaches sessions** ends by saying it reaches only new and restarted sessions.

Every value is plain text, and the text wraps anywhere so a long name or source does not widen the dialog.
