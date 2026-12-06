# The Skills, plugins and connectors section of Settings

Settings' **Skills, plugins and connectors** section, between **Memory** and **Git** (see `docs/product/settings.md`),
listed in Settings' list of sections as **Extensions** and headed by its full name,
manages Octoboard's library of skills, plugins and connectors (see `docs/product/skills-and-plugins.md`) and the plugin
marketplaces it installs from (see `docs/product/plugin-marketplaces-and-updates.md`). The UI's words never call a
skill, plugin or connector a "package" or the library a "library": each thing is named by its kind.

A paragraph under the heading says that skills, plugins and connectors are given to the sessions their rules match, and
that a change reaches new and restarted sessions while running sessions keep what they were launched with.

## The tab strip and its actions

One underline tab strip runs across the section, with four tabs, **Skills**, **Plugins**, **Connectors** and
**Marketplace**, and at its end its icon actions:

- **Support by agent**: opens the support table (see "The Support by agent dialog" below).
- On the Skills and Plugins tabs, **Update all** (see "Updating" below); on the Marketplace tab, **Refresh all
  marketplaces**, which reads every marketplace's catalogue again while every marketplace row's Refresh icon turns with
  it. The Connectors tab has neither: a connector has no versions.
- **Add**, a menu: **Import a folder or zip archive** (see "The Import dialog" below), **Add marketplace** (see "The
  Add marketplace dialog" below), and after a separator **New connector** (see "The connector editor" below) and
  **Import MCP JSON** (see "The Import MCP JSON dialog" below).

Under the strip, a search field filters the tab shown: the Skills and Plugins tabs by name and description, the
Connectors tab by name, description and target, the Marketplace tab by name and source, each word of the query found anywhere, without regard to case. A search matching
nothing says so, and the message is announced. The section opens on Skills.

Settings' own search finds the section as one block (see "What a query matches" in
`docs/product/searching-settings.md`).

## The Skills and Plugins tabs

What is installed, grouped by where it came from, each group under a heading with its count: **Built in**, **Imported**,
**From marketplaces**; an empty group is left out. The **Skills** tab lists every skill: each standalone skill, and
each skill a plugin holds. The **Plugins** tab lists the plugins.

A row holds, on its first line, the name and its badges, then on one line where it came from (built in, imported, from
the named marketplace, or from a removed marketplace) and its description, each clipped on its own with its full text as
a tooltip. Under that, for a standalone skill or a plugin: "Updates automatically" where its automatic updates are on,
and its rules, one a line (sessions · console · agents), or that it has no rules and so reaches no session. At the row's
end are its switch and its menu. Pressing the row opens its files (see "The Files dialog" below).

- **Badges**: a standalone skill's and a plugin's version; a plugin's number of skills; for a plugin's skill, a badge
  naming its plugin; **Disabled** for a package turned off, and for a plugin's skill turned off or whose plugin is off;
  and a small spinner while the package is being updated.
- **The switch** (named "Enable" with the name) turns a standalone skill or a whole plugin on or off, and on a plugin's
  skill row that skill alone. While a plugin is off, its skills' switches show off and cannot be changed, saying that
  the plugin is off. A failure is an error alert.
- **The menu** of a standalone skill or a plugin: **Rules**; **Update**, for a package from a marketplace still added
  (unavailable while it is being updated); **Versions**, except for an imported package, which has only the version it
  was imported with; and **Delete**, except for a built-in package. A plugin's skill has no menu, no version and no rules
  line: those are its plugin's, on the plugin's row.
- **A plugin's MCP servers**: on the Plugins tab, a plugin that declares MCP servers lists them under its rules, below
  the label "MCP servers", each by its name with a switch of its own (named "Enable MCP server" with the name) that
  turns that one server on or off while the rest of the plugin stays as it is. While the plugin is off, its servers'
  switches show off and cannot be changed, saying that the plugin is off. A failure is an error alert. A plugin that
  declares none lists nothing.

With nothing installed, the tab says so and offers **Import** and **Marketplace** (which shows the Marketplace tab).
While the list is loading it says so; a listing that failed shows the failure with **Try again**.

## The Connectors tab

The connectors, in one group under the heading **Connectors** with its count. A row holds, on its first line, the name
with a **Local** or **Remote** badge (a local command or a remote server) and **Disabled** while it is off, then on one
line its target (the command with its arguments, an argument holding a space quoted, or the URL) and its description,
each clipped with its full text as a tooltip; under that its rules, as a skill's are. At the row's end are its switch,
which turns it on or off, and its menu: **Edit**, **Rules** and, after a separator, **Delete**. Pressing the row opens
Edit.

A connector with a secret that is not set, which no session is given (see "Connectors" in
`docs/product/skills-and-plugins.md`), has a warning mark after its badges whose popover says so and offers **Edit**,
which opens the editor.

A connector whose server signs in with OAuth also shows where Octoboard's sign-in to it stands, once for the whole app:
a badge, **Signed in**, **Sign-in expired** or **Not signed in** (a state the app does not know reads as not signed
in). While signed in, a line under the target says since when; while not signed in, that sessions cannot use the
connector until it is signed in. An expired sign-in has a mark after its badge saying to sign in again, with why it
expired (in the server's or the daemon's words) under it. A connector whose sign-in expired and that has a secret not
set has one mark for both, in the danger colour, its popover holding the expiry with its reason, the secret not set and
**Edit**.

Before its switch the row has **Sign in** (**Sign in again** while expired) or **Sign out**. Sign in opens the server's
sign-in page in the browser; while a sign-in waits for the browser, the row says so, announced, with **Cancel** — in
every window, a sign-in another window started included. When the sign-in this window started ends, a success is a
notice, a failure or a timeout (and an ending the app does not know, read as a failure) is an error alert, and a cancel
says nothing; this holds while Settings is closed too, for as long as the window is open. Sign out ends with a notice.
A refused request is an error alert, and so is a failed Sign out or Cancel. The sign-in page sends the browser back to
the daemon's computer, so it has to be opened there.

A connector whose kind of server this app does not know (one a newer daemon sent) shows neither its kind nor its
target and has no Edit; pressing its row opens its rules.

With no connector, the tab says so, that an MCP server is added by hand, from MCP JSON or copied from an agent account's
Connectors and MCP, and offers **New connector** and **Import MCP JSON**. Loading and a failed listing are shown as on
the other tabs.

## The connector editor

Titled **New connector** or **Edit connector**, it holds the connector's **Name** (sessions know the server by it: 1 to
64 letters, digits, hyphens and underscores, never the app's own server's name), whether it is a **Local command** or a
**Remote server**, and an optional **Description**.

- **A local command**: the **Command**, its **Arguments** one per line, and an optional **Working directory**, which
  Browse picks. A note under the working directory names the agents that start the server in it (from
  `capabilities.connector_cwd`) and says that, while one is set, the other agents leave the connector out of their
  sessions; with none it says no session is then given the connector. Then its **Environment variables**.
- **A remote server**: the **URL** (http or https) and its **Transport** (**Streamable HTTP** or **SSE**), then **Sign
  in with OAuth**, a switch saying that the app signs in to the server once and passes the sessions' requests on with
  its token, signed in from the connector's row once saved. It is unavailable over SSE, saying only a server over
  Streamable HTTP can sign in with OAuth. While it is on, an optional **Client ID**, left blank for a server that
  registers clients itself, and once one is typed its **Client secret**, a secret kept as a header's is (Set, Clear,
  Replace). Then its **Request headers**.

Each variable or header is a card with its **Name**, how its **Value** is kept, and the value: **Plain text**, a
**Variable reference** whose each `${VAR}` is filled in from the session's environment, or a **Secret** kept in the
system's credential store and never shown again. A secret the connector already keeps reads as **Set**, with **Clear**
(it is no longer set) and **Replace**, which gives a password field for the new value with **Keep current** to go back.
A blank secret is a secret that is not set. **Add variable** or **Add header** adds a card; each card has a Remove
button. A note above the cards says what a reference and a secret are.

A blank or ill-formed field says so under itself at **Create** or **Save** (a variable name is letters, digits and
underscores not starting with a digit; a header name an HTTP token; two entries cannot share a name, header names
compared without regard to case); a refusal, a name another connector has included, is an error alert over the
dialog, which keeps what was typed. Creating shows the connector on the Connectors tab and says so as a notice.

Editing follows changes made elsewhere until the first edit. **A change made elsewhere while editing** (in another
window, or by a console session's tool) is not overwritten: the dialog keeps the edits, says above the fields, announced, that
the connector was changed elsewhere, holds Save, and offers **Reload**, which drops the edits for the connector as it is
now. A save the daemon refuses because the connector changed meanwhile (`connector_changed`) is shown the same way.

## The Import MCP JSON dialog

Creates connectors from MCP JSON in two steps.

1. **The JSON**: a code field to paste it in, and **Choose a file**, which reads a JSON file chosen on this computer
   into the same field. It holds `mcpServers`, or the map of servers itself. **Read** asks the daemon what it holds,
   storing nothing. A blank field, or text that is not MCP JSON, says so under the field.
2. **The servers**: every server the JSON holds, in its order, each a checkbox with its name, a **Local** or **Remote**
   badge and its target; every server that can be created starts chosen. A server that cannot is marked **Skipped**,
   its checkbox unavailable and saying why: a connector or an earlier server of the JSON already has its name, its name
   is not one a connector can have, it has neither a command nor a URL, its transport cannot be given to sessions, or
   one of its fields (named) cannot be. A line above says how many cannot be created. JSON holding no server says so.
   **Back** returns to the JSON, kept; **Create N connectors** creates the chosen ones one after another.

A refusal while creating stops there as an error alert, and the list is read again, so what was already created reads
as taken. Once every chosen server is created, the dialog closes onto the Connectors tab with a notice of how many.

## The Marketplace tab

The marketplaces added, and nothing else, in one list under the heading **Added marketplaces** with its count. A row
has the marketplace's name with its format (the agent's name) as a badge, then its source and a short status: how many
of its plugins are not installed, that all are installed, that it offers none, or, in the danger colour, that its
catalogue could not be listed. At its end are **Refresh**, which reads its catalogue again with its icon turning
meanwhile, and a menu with **Remove**, which asks first (see "Confirmations" below). Pressing the row opens its plugins
(see "The Plugins of a marketplace dialog" below).

With no marketplace added, the tab says so and offers **Add marketplace**.

## Updating

Update always checks the marketplace and installs what it offers, in one; nothing in the section only checks (see
"Updating" in `docs/product/plugin-marketplaces-and-updates.md`).

- **Update all** reads every marketplace again and installs the newer version of every package of a marketplace still
  added that is offered one, all at once. Its icon turns while it works, and pressing it again meanwhile does nothing; a
  package already being updated from its menu or its Versions dialog is left to that update. It ends with a notice of
  how many skills and plugins it updated, or that all are up to date; each failure is an error alert of its own, and
  when everything it tried failed no notice is given.
- **Update** in a package's menu, and **Update now** in its Versions dialog, update that one package and end with a
  notice: updated to its new version, or that it is up to date. One update of a package runs at a time, wherever it was
  started.

## The Import dialog

A path field for a folder or a zip archive on the daemon's host, with **Browse**. In the desktop application's window of
its own daemon, Browse is a menu offering the system's folder dialog and its open dialog for a zip archive; elsewhere
(a browser, a window of a daemon on another machine) Browse picks a folder through the daemon's directory listing, and
an archive's path is typed. The field's description says how a skill is told from a plugin. **Import** imports it; a
refusal (see "Importing a skill or plugin" in `docs/product/skills-and-plugins.md`) is an error alert over the dialog,
which keeps the path. Once imported, the dialog closes, the section shows the Skills or Plugins tab for what was
imported, and a notice names it.

## The Add marketplace dialog

A field for the source — a folder on the daemon's host (Browse picks one), a git URL, or a GitHub repository written
`owner/repo` — and a **Format** choice: **Detect automatically**, or each agent that defines a marketplace format, by
its name. **Add** adds it; a refusal is an error alert over the dialog, which keeps what was typed. Once added, the
dialog closes and the section shows the Marketplace tab.

## The Plugins of a marketplace dialog

Every plugin the marketplace offers, installed or not: its name, its version as a badge, and its description. An
installed plugin is marked **Installed**; any other has **Install**, which is unavailable, saying why, for a plugin
whose source Octoboard does not install from. Installing holds that plugin's button pending, one install at a time,
and the dialog cannot be closed meanwhile; a refusal is an error alert. Once installed, the dialog closes, the section
shows the Plugins tab, and a notice names the plugin. A catalogue still being read says so; one that could not be read
shows the failure with **Try again**, which also updates the marketplace's row; one offering no plugin says so.

## The Files dialog

A package's files, read only, as the current version holds them: the list, and the picked file beside it (under it in
a narrow window), headed by its path and size. A text file is shown as text, a recognised image (an SVG included) as
the image, and anything else as the file viewer shows a file it cannot display. A file larger than 512 KiB shows only
its start, and says so. The first file is picked as the dialog opens.

- **A plugin's files** are in sections: the plugin's own files outside its skills' folders first, then one section per
  skill, each file listed by its path within its section.
- **A standalone skill's files** are one list.
- **A plugin's skill**, opened from its row on the Skills tab, gets a dialog of that skill alone: titled as a skill's,
  naming the skill and its plugin, listing only the files of the skill's folder, with its `SKILL.md` picked.

Nothing in a package can be changed here.

## The Rules dialog

Edits a package's rules (see "Assignment rules" in `docs/product/skills-and-plugins.md`), titled as a skill's, a
plugin's or a connector's. It says that the package is given to every session one of the rules matches, and that changes reach new and
restarted sessions only. Each rule is a card with a **Console** choice (every console, or one; a console that is gone
is shown as a deleted console until changed), a **Sessions** choice (console and project sessions, console sessions,
project sessions) and an **Agents** choice (every agent, or chosen agents, with a checkbox for each agent Settings
lists), and a Remove button. With no rules, the dialog says the package then reaches no session. **Add rule** adds a rule
matching console and project sessions of every console and every agent, and is unavailable at the most rules a package
can have. A rule of chosen agents with none chosen is held at Save with a message under its agents.

- **Save** replaces the package's rules at once and closes the dialog.
- The rules are read as the dialog opens: it says while they are read, or that they could not be, with **Try again**;
  Save waits until they are known. Until the first edit, the dialog follows changes made elsewhere.
- **A change made elsewhere while editing** (in another window, by a console session's tool, or by deleting a console a
  rule names) is not overwritten: the dialog keeps the edits, says the rules were changed elsewhere, holds Save, and
  offers **Reload**, which drops the edits for the current rules.

## The Versions dialog

Titled **Versions**, it lists the package's stored versions, newest first, the current one marked **Current** and the
others marked as kept for running sessions (see "Versions" in `docs/product/plugin-marketplaces-and-updates.md`); a
version that states none says so. For a package from a marketplace still added it has the **Update automatically**
switch, whose description says new versions are installed at daemon start and once a day, and **Update now** (see
"Updating" above). A built-in package's dialog says instead that it comes with the app and is updated with it; one whose
marketplace was removed says it can no longer be updated. An imported package has no Versions dialog.

## The Support by agent dialog

A table of what each agent Settings lists, in Settings' order, takes of the library: **Skills**, **Plugin MCP servers**,
**Connectors** (given wherever a plugin's MCP servers are) and **Whole plugins**, each a badge, **Native**, **Fallback**
or **Not supported**, as each agent's provider declares it (see "Support by agent" in
`docs/product/skills-and-plugins.md`); and **Overrides account**, a badge **Yes** or **No** (**Unknown**, as plain text,
with a daemon that does not say), whether a connector or a plugin's server takes the place of the account's own server
of the same name. The table scrolls sideways only in a dialog narrower than 40rem.

Under the table, a legend of the states, one line each, led by the badge the table shows for it: native means the agent
loads it itself; the fallback, that the session is given a list of the skills and reads one when it needs it, a whole
plugin's hooks, agents and commands having no fallback; not supported, that the agent does not take that kind of
content. Then, under the label **Overrides account**, a line for **Yes** (the connector's or plugin's server takes the
place of the account's own server of the same name) and one for **No** (the account's server is kept and the other is
not started).

## Confirmations

- **Delete** asks first, titled as a skill's, a plugin's or a connector's deletion: it names the package, says it is
  deleted with every version it holds (a connector: with the secrets it keeps) and that sessions launched from then on
  are no longer given it, and its button is destructive.
- **Remove** of a marketplace asks first: it names the marketplace and says the plugins installed from it stay but can
  no longer be updated, and its button is destructive.

A failure of either is an error alert over the confirmation.
