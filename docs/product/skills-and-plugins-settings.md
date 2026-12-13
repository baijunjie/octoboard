# The Extensions section of Settings

Settings' **Extensions** section, between **Memory** and **Git** (see `docs/product/settings.md`), named the same in
Settings' list of sections and in its heading, manages Octoboard's library of connectors, skills and plugins (see
`docs/product/skills-and-plugins.md`) and the plugin marketplaces it installs from (see
`docs/product/plugin-marketplaces-and-updates.md`). The UI's words never call a
skill, plugin or connector a "package" or the library a "library": each thing is named by its kind.

The paragraph under the heading follows the tab order. It explains that connectors, skills and plugins are available
in sessions that match their rules. Changes take effect when a session starts or restarts, and running sessions keep
their launch configuration. The paragraph also points to the marketplace for finding and installing plugins.

## The tab strip and its actions

One underline tab strip runs across the section, with four tabs, **Connectors**, **Skills**, **Plugins** and
**Marketplace**, and at its end its icon actions:

- **Support by agent**: opens the support table (see "The Support by agent dialog" below).
- On the Skills and Plugins tabs, **Update all** (see "Updating" below); on the Marketplace tab, **Refresh all
  marketplaces**, which reads every marketplace's catalogue again while every marketplace row's Refresh icon turns with
  it. The Connectors tab has neither: a connector has no versions.
- **Add** (a plus icon), offering only what adds to the tab shown: on the Connectors tab a menu of **New connector**
  (see "The connector editor" below) and **Import MCP JSON** (see "The Import MCP JSON dialog" below); on the Skills
  and Plugins tabs a button, named **Import from a repository, folder or zip archive**, that opens the Import dialog directly (see "The
  Import dialog" below); on the Marketplace tab a button, named **Add marketplace**, that opens the Add marketplace
  dialog directly (see "The Add marketplace dialog" below).

Under the strip, a search field filters the tab shown: the Skills and Plugins tabs by name and description, the
Connectors tab by name, description and target (a plugin's server also by its plugin's name), the Marketplace tab by
name and source, each word of the query found anywhere, without regard to case. A search matching
nothing says so, and the message is announced. The section opens on Connectors, its first tab.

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

- **Badges**: a standalone skill's and a plugin's version; a plugin's number of skills, where it holds any, and of MCP
  servers, where it declares any; for a plugin's skill, a badge naming its plugin; **Disabled** for a package turned
  off, and for a
  plugin's skill turned off or whose plugin is off; and a small spinner while the package is being updated.
- **The switch** (named "Enable" with the name) turns a standalone skill or a whole plugin on or off, and on a plugin's
  skill row that skill alone. While a plugin is off, its skills' switches show off and cannot be changed, saying that
  the plugin is off. A failure is an error alert.
- **The menu** of a standalone skill or a plugin: **Rules**; **Versions**, except for an imported package, which has only
  the version it was imported with (updating one package is done there, see "Updating"); and **Delete**, except for a
  built-in package. A plugin's skill has no menu, no version and no rules
  line: those are its plugin's, on the plugin's row.
- **A plugin's MCP servers** are not listed on its row, which only counts them: each is shown, turned on or off and
  configured on the Connectors tab (see "A plugin's MCP servers" below).

With nothing installed, the tab says so and offers **Import** and **Marketplace** (which shows the Marketplace tab).
While the list is loading it says so; a listing that failed shows the failure with **Try again**.

## The Connectors tab

Every MCP server the library gives to sessions, in two groups, each under a heading with its count and left out while
empty: **Connectors**, the servers defined in the app, and **From plugins**, the servers the installed plugins declare
(see "A plugin's MCP servers" below). A connector's row holds, on its first line, the name
with a **Local** or **Remote** badge (a local command or a remote server) and ONE **status badge** (see "The status
badge" below), then on one line its target (the command with its arguments, an argument holding a space quoted, or the
URL) and its description, each clipped with its full text as a tooltip; under that its rules, as a skill's are. At the
row's end are, for a server the app signs in to, **Sign in** (**Sign in again** while expired) or **Sign out**, then its
switch, which turns it on or off, and its menu: **Edit**, **Rules** and, after a separator, **Delete**. **Test
connection** is in the status details and the editor. Pressing the row opens Edit. Sign in opens the server's sign-in page in the browser; while a sign-in waits
for the browser, the status reads **Signing in…** (announced) with **Cancel** beside the switch — in every window, a
sign-in another window started included. When the sign-in this window started ends, a success is a notice, a failure or
a timeout (and an ending the app does not know, read as a failure) is an error alert, and a cancel says nothing; this
holds while Settings is closed too, for as long as the window is open. Sign out ends with a notice. A refused request
is an error alert, and so is a failed Sign out or Cancel. The sign-in page sends the browser back to the daemon's
computer, so it has to be opened there.

### The status badge

A row carries one status, the most pressing of what is known of the server, in this order: **Disabled** (the connector,
the server or its plugin is off, so no session is given it); **Secret not set**, **Variables not set** or **Values not
set** (both), which leave the server out of sessions (see "Connectors" in `docs/product/skills-and-plugins.md`; the
variables follow the login shell's environment as the app captures it: opening this section has it captured again, in
the background, where the last capture is over a minute old, and the status changes in every open window as soon as a
capture finds otherwise); **Signing in…**, **Sign-in expired** or **Not signed in** for a server the app signs in to (a
state the app does not know reads as not signed in); a connection test that did not connect (**Needs sign-in or
credentials**, **Unreachable**, **Test failed**, **Not tried**); **Overridden** (an agent's current configuration
takes precedence for the server name); **Connected**; **Signed in**. A server of which nothing is known reads **Not
tested**, in the neutral colour, so that its details can always be opened. The colours are the neutral one for Disabled, Not tried and Not
tested, the warning one for values not set, Not signed in, Needs sign-in or credentials and Overridden, the danger one
for an expired sign-in, Unreachable and Test failed, the accent one for Signing in…, and the success one for Connected
and Signed in. The badge ends in a disclosure chevron and is a button named by the status and the server, saying that
it opens the details ("Disabled. Show details of github"). Where the status is Connected and the latest connection test
counted one or more tools, a plain badge with that number (**N tools**) follows it; at none, or with no count known, there
is no such badge.

The badge opens a **details popover** (a resting mouse opens it; a tap, assistive technology or the keyboard open it
with focus inside) that holds every fact, not only the most pressing: that the server is off; a secret not set and the
variables the environment does not set, by name, with where each is given a value; the **sign-in**, with since when it
is signed in, why it expired (that the server's address changed, and for a plugin's server what moved it: a value given
to a variable, a plugin update or a change in the login shell's environment, each in the app's words; otherwise that it
expired, with the server's or the system's own words, where given, in a diagnostic block) or that sessions cannot use
the server until it is signed in (the state only: Sign in, Sign in again, Sign out and Cancel are the row's own
buttons, not repeated here); the latest **connection test** (see "Connection and override marks" below), or that it
has not been tested yet; the agents that use their own server of the name; and, under a divider across the popover's
full width, **Test connection** and **Edit** (**Configure** for a plugin's server), which opens the editor. Test
connection leaves the popover open, to show the test
running; Edit and Configure close it before the editor opens, and closing the editor returns focus to the badge.

A connector whose kind of server this app does not know (one a newer daemon sent) shows neither its kind nor its
target and has no Edit; pressing its row opens its rules.

With no connector and no plugin's server, the tab says so, that an MCP server is added by hand, from MCP JSON or copied
from an agent account's Connectors and MCP, and offers **New connector** and **Import MCP JSON**. Loading and a failed
listing are shown as on the other tabs.

### A plugin's MCP servers

A row of **From plugins** is one MCP server of an installed plugin, the rows sorted by plugin and then by name. The
server is the plugin's: the row shows what the plugin declares, and the user only turns it on or off, gives it values
and chooses whether the app signs in to it (see "Configuring a plugin's MCP server" in
`docs/product/skills-and-plugins.md`).

- **The row** holds, on its first line, the server's name with a badge naming its plugin, a **Local** or **Remote**
  badge and the one **status badge** of a connector's row (Disabled while the server or its plugin is off, and the
  rest in the order of "The status badge" above), then its target as a connector's is shown. It has no description
  and no rules line: its rules are its plugin's, on the plugin's row. Pressing the row opens Configure.
- **The switch** (named "Enable MCP server" with the name) turns that one server on or off while the rest of the
  plugin stays as it is. While the plugin is off it shows off and cannot be changed, saying that the plugin is off. A
  failure is an error alert.
- **The menu** holds **Configure** (see "The plugin server editor" below) and **Plugin rules**, which opens the Rules
  dialog of its plugin. There is no Delete: the server goes with its plugin.
- **The status details** hold what keeps the server from sessions and offer **Configure**: a secret that is not set,
  or the variables the server still needs that have no value, each by name, with a line saying that each is given a
  value in Configure or set in the login shell's environment, and they follow the environment as a connector's do.
- **A server the app signs in to** shows the sign-in actions of a connector that signs in with OAuth beside its switch,
  its sign-in state in the status and its details, and behaves as one. Once the server's address is no longer the one
  signed in to, it reads **Sign-in expired**, with the reason (a value given to a variable, a plugin update or the
  environment changed the address), and offers **Sign in again**. **Sign in** is unavailable, saying which, while a
  variable the server's URL names has no value.

A server whose definition the app cannot show (one that could not be read, or of a kind a newer daemon sent) has
neither a kind nor a target and no Configure; pressing its row opens its plugin's rules.

### Connection and override marks

- **Connection.** The details of a connector's or plugin server's row show the latest connection test in a section
  headed **Connection test**. At the right end of the heading's line, in smaller muted type, stands when the test ended
  ("5 minutes ago"); there is none while a test runs or where none has run. Under the heading, one line holds a badge
  with the result alone (**Connected**, **Needs sign-in or credentials**, **Unreachable**, **Test failed** or **Not
  tried**) and, for a connected server where it is known, the number of tools the server listed as a badge of its own,
  as on the row (**0 tools** included here). A test that did not connect gives its short reason on a line of its own
  beneath: what it found, in the app's own words (the server answered with an HTTP status, and which; the sign-in is
  missing; no answer in time; could not connect; the server was reached but the exchange broke down; the command was
  not found or could not be started; the process ended, with its exit code where known; the server answered with an
  error; and the like; a finding the app does not know is left to the result's words); under that, as a diagnostic,
  stand the server's own words or the system's text where the daemon passed them on (never holding a secret's value).
  **Not tried** means a launch would leave the server out (a variable with no value, a secret not set, a definition or
  given values that cannot be read), and its reason is given in the app's language (a reason the app does not know is
  shown by its code). A test that did not connect is also the row's status where nothing more pressing is known (see
  "The status badge"). The details have **Test connection**, which runs a test now; while one runs, the section says
  so, announced (the row's menu has none). The editors carry neither the state of the latest result nor Test
  connection: a server is tested from its row's details, and the app also tests by itself (see "Testing a connection"
  in `docs/product/skills-and-plugins.md`). Where no test has run since the daemon started, the details say the server
  has not been tested yet.
- **Overridden.** A server an agent's own configuration took the place of reads **Overridden** as the row's status
  where nothing more pressing is known, and its details hold a section headed **Overridden**: a sentence saying that
  these agents' own configurations (for one, this agent's own configuration) define an MCP server of this name, which
  they use instead of this one, then one line for each such agent, naming the agent and where its server came from:
  the account's configuration (with the account's name where known), a project's (with the project's name where
  known), or, for a source the app does not know, the agent's own configuration. The editors show the same as a
  warning alert at the top of the dialog's body, the sentence as its title and the lines under it.
  The Extensions section checks for overrides when it opens, when its window
  regains focus while the section is open, and when the open section receives a new snapshot from the daemon, including
  after reconnecting. See "MCP servers of one name" in `docs/product/skills-and-plugins.md` for which configurations are checked.

## The connector editor

Titled **New connector** or **Edit connector**, it holds the connector's **Name** (sessions know the server by it: 1 to
64 letters, digits, hyphens and underscores, never the app's own server's name), whether it is a **Local command** or a
**Remote server**, and an optional **Description**.

Editing a saved connector, the dialog lists the agents that use their own server of the name instead in a warning alert at the top of its body.

- **A local command**: the **Command**, its **Arguments** one per line, and an optional **Working directory**, which
  Browse picks. A note under the working directory names the agents that start the server in it (from
  `capabilities.connector_cwd`) and says that, while one is set, the other agents leave the connector out of their
  sessions; with none it says no session is then given the connector. Then its **Environment variables**.
- **A remote server**: the **URL** (http or https) and its **Transport** (**Streamable HTTP** or **SSE**), then **Sign
  in with OAuth**, a switch with a "?" help tip beside its title. The help tip says that while the switch is on the app
  signs in to the server once, in the browser, and every session, agent and account shares that sign-in through the
  app, signed in from the connector's row once saved; that while it is off the definition goes to each agent as it is,
  so a server that needs a sign-in is signed in to by each agent itself, per account, and some agents cannot; that it
  is not for a server that gave the user a token or API key (leave it off and send the token in an `Authorization`
  header as a Secret); and, while it is on, that the **Client ID** is usually left blank, to be entered only when the
  server's operator asked for an app to be registered and gave a client ID. The switch is unavailable over SSE, the
  reason (only a server over Streamable HTTP can sign in with OAuth) standing under it, said once: the switch carries no tooltip repeating it, and the "?" does not either. While it is on, an optional
  **Client ID** and, once one is typed, its **Client secret**, a secret kept as a header's is (Set, Clear, Replace).
  Then its **Headers**.

Each variable or header is a card with its **Name**, how its **Value** is kept, and the value: **Plain text**, a
**Variable reference** or a **Secret**. A "?" help tip beside the section's title says when to pick each: plain text is
for a value that is not private, sent as typed and shown; a reference is for a value already in the login shell's
environment (an `export` in `~/.zshrc`, say), read when a session starts so it stays out of the app, written as
`${NAME}` (`Bearer ${API_TOKEN}` for a header); a secret is for a token, password or key, kept in the system's credential
store, sent as typed and never shown again; and, for headers, that a header's value is sent exactly as typed, so a
token usually needs its scheme in front (`Bearer <token>` in an `Authorization` header). A secret the connector already
keeps reads as **Set**, with **Clear** (it is no longer set) and **Replace**, which gives a password field for the new
value with an icon-only **Cancel replacing** button (an X) after the show/hide toggle, which discards what was typed
and keeps the stored value (named so it is not taken for saving the new one). A blank secret is a secret that is not
set. **Add variable** or **Add header** adds a card; each card has a Remove button.

A sign-in the app cannot begin because the server offers no sign-in service of its own, or no client to sign in as, is
reported as an error that says so and what to do: turn OAuth sign-in off and send a token or API key as a Secret in an
`Authorization` header, or enter the client ID its operator issued.

A second note, above the cards while editing a connector whose references name a variable
the environment does not set, with no default, names the variables, as the row's mark does, and says that the
connector reaches no session until they are set. It goes by the connector as saved and by the environment as the
daemon last read it, not by what is being typed.

A blank or ill-formed field says so under itself at **Create** or **Save** (a variable name is letters, digits and
underscores not starting with a digit; a header name an HTTP token; two entries cannot share a name, header names
compared without regard to case); a refusal, a name another connector has included, is an error alert over the
dialog, which keeps what was typed. Creating shows the connector on the Connectors tab and says so as a notice.

Editing follows changes made elsewhere until the first edit. **A change made elsewhere while editing** (in another
window, or by a console session's tool) is not overwritten: the dialog keeps the edits, says above the fields, announced, that
the connector was changed elsewhere, holds Save, and offers **Reload**, which drops the edits for the connector as it is
now. A save the daemon refuses because the connector changed meanwhile (`connector_changed`) is shown the same way.

## The plugin server editor

Titled **Configure** with the server's name, with **From the plugin** and the plugin's name and the kind of server
(**Local command** or **Remote server**) under the title. What the plugin declares (a local command's command with its
arguments, or a remote server's URL and transport, and the environment variables or headers it gives) is read only: a definition of one line (a command, or a URL, with no environment variables or headers declared) is shown as it is, and one with more is a disclosure **The plugin's definition** that starts closed, each `${NAME}` reference in it marked. Under that, a
underline tab strip divides the rest, at the dialog's one step of spacing: **Variables** (only where the plugin names any, or one was given a value
earlier), **Environment variables** for a local server or **Headers** for a remote one, and, for a remote server only,
**Sign-in** (the OAuth switch with its client). Where only one part would show (a local server whose plugin names no variable), no strip of a single tab is drawn: the part stands under its own heading with its "?". The panels carry no heading that repeats the tab's name: one "?" help tip at the end of the strip, named for the selected tab ("About variables", "About environment variables", "About headers"), holds its explanation, and the Sign-in tab keeps its own beside the OAuth switch; the body keeps only what is state-specific. A tab that
holds something needing attention (a variable or secret not set, an invalid entry once Save was pressed, or a sign-in
waiting for a variable its address names) shows a warning mark in its label (the tab's name and that it needs attention in one name, with a tooltip on the mark, as the import dialog's tabs do). The dialog
opens on the first tab that needs attention, else on the first, with focus on the first text field of that tab, else on Save, and no focus ring until the keyboard is used; a definition this build cannot read leaves no kind in the subtitle, no tabs and nothing to save; a Save refused by validation selects the first tab with
an error and puts focus on its field. The panels stay laid out one over another, so the dialog keeps its height from tab
to tab. The footer holds Cancel and Save; the connection is tested from the row's details, not here (see "Connection and override marks").

- **Variables** tab: one compact row for each variable the plugin names (`${NAME}`): its name (monospace) with small
  tags for where the plugin uses it (**Command**, **Argument**, **URL**, **Environment variable**, **Header**), the kind
  of its value and the value inline. The kind is **From environment**, how every row starts, **Plain text** or a
  **Secret**; From environment shows "Read from your login shell's environment" in place of a field, a text kind a field, and a Secret what
  the connector editor shows (Set, Clear, Replace, with the icon-only Cancel replacing). Choosing From environment takes
  the value back. The help tip at the end of the strip says that the rows are the variable references in the plugin's
  definition, that one left as From environment is read from the login shell, and what Plain text and Secret mean. A
  hint line under a row appears only where useful: a variable left to the environment that the environment does not set
  says that sessions do not get the server yet, and a Secret that the plugin names in the command, an argument or the
  URL says that it appears on the command line. Each
  control is named with the variable's name. There is no Add: the variables are the plugin's. One given a value earlier
  that the plugin no longer names stays as a row saying so, with a Remove button (an X).
- **Environment variables** or **Headers** tab: **each variable or header the plugin declares** is a row of the same shape with its name, which cannot
  be changed, and how its value is kept: **Plugin's value**, how every row starts, which shows the plugin's own value
  read only (its references marked); or **Plain text**, a **Variable reference** or a **Secret**, each as in the
  connector editor. Choosing Plugin's value again takes the value back. The help tip at the end of the strip says that a value
  given here replaces the plugin's own, and explains the kinds (and, for headers, that a value is sent as typed).
- **Add environment variable** or **Add header** adds a row under a small subheading **Added by you**, after the
  declared rows, for an environment variable or header the plugin does not declare: the name is an editable field in
  place of the fixed name (a blank or ill-formed name says so under it at Save, and drives the tab's warning mark and
  the focus), then the kind select and the value, and an icon-only X Remove button named "Remove" with the name (an entry with no name yet reads "New entry", its button "Remove the new entry"). One
  given earlier that the plugin no longer declares is shown as such a row. There are no numbered cards in this dialog.
- **Sign-in** tab: **Sign in with OAuth** is a switch, off to begin with, with a "?" help tip beside its title that says that while it is on the app signs in to the server
  once for every session, agent and account, and that while it is off each agent signs in on its own (and the rest of the
  connector editor's help). While it is on
  it has the optional **Client ID** and **Client secret** of the connector editor; the sign-in itself is made from the
  server's row once saved. It is unavailable, saying why, for a server over SSE, and for one at an `http` address
  other than a loopback one where the URL names no variable. Where the URL names a variable, the help tip
  adds that the sign-in is for the address as it stands when signing in, and is made again when the address changes;
  while one of those variables has no value, a line under the title says that the server cannot be signed in to until
  it has, naming it.

A blank or ill-formed name says so under itself at **Save**, as in the connector editor; a refusal is an error alert
over the dialog, which keeps what was typed. Saving closes the dialog. Editing follows changes made elsewhere until the
first edit, and **a change made elsewhere while editing** is handled as in the connector editor: the dialog keeps the
edits, says that the server's values were changed elsewhere, holds Save and offers **Reload**; a save the daemon
refuses for that reason (`plugin_server_changed`) is shown the same way. A plugin update while the dialog is open
changes what it shows of the plugin and keeps the edits.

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
  package already being updated from its Versions dialog is left to that update. It ends with a notice of
  how many skills and plugins it updated, or that all are up to date; each failure is an error alert of its own, and
  when everything it tried failed no notice is given.
- **Update now** in a package's Versions dialog updates that one package and ends with a notice: updated to its new
  version, or that it is up to date. The package's row shows a small spinner while it runs, and the button is pending.
  One update of a package runs at a time, wherever it was started.

## The Import dialog

Titled **Import a skill or plugin**, it imports from one source, in up to two steps (see
`docs/product/importing-skills-and-plugins.md` for what a source can be and what is refused).

- **The source step.** One **Source** field, whose description names the forms a source takes (a GitHub repository
  written `owner/repo`, a git URL, a folder or zip archive on the computer where sessions run) and how a skill is told
  from a plugin. Under it, small secondary buttons fill it in another way than typing: **Choose a folder**, through the
  system's folder dialog in the desktop application's window of its own daemon and through the daemon's directory
  listing elsewhere; and, only in the desktop application's window of its own daemon, **Choose a zip archive**, through
  the system's open dialog. An empty field is held at Import with a message.
- **Import** first asks the daemon what the source holds, the dialog busy meanwhile (a repository is cloned, which can
  take seconds). A source that is one package is imported at once. A refusal is an error alert over the dialog, which
  keeps the source.
- **A source holding skills rather than being one package** moves the dialog, wider, to a list of them (even of one): a line saying how many skills the
  source holds, then **Select all** (**Deselect all** once all are ticked) beside the count ticked of all, then one
  checkbox per skill, with its name, its description and its path in the source, none ticked to begin with. Focus moves
  to Select all, and a screen reader is told how many skills were found. The primary button reads **Import N skills**,
  for the number ticked, and is unavailable while none is; **Back** returns to the source step with the source kept.
- **A source that is also a plugin marketplace** one could add says so in a note above the list, with a small **Add
  marketplace** button.
- **A source that is only a plugin marketplace** says so in a note under the field, that it holds nothing to import
  and is to be added as a marketplace; the buttons under the field are hidden, and the primary button becomes **Add
  marketplace**.
- **A search cut short** (see "Looking at what a source holds" in `docs/product/importing-skills-and-plugins.md`) says
  that the source is too large to search fully: above the list, that only some of its skills are listed; with none
  found, in a note under the field, that none was found in the part searched. Either advises choosing a folder inside
  it, or, for a GitHub repository, adding the folder to the source as `owner/repo/path`. A source that is a marketplace
  as well and lists no skill keeps the buttons under the field, and its marketplace note says only that it is one.
- **Editing the source** takes a note under the field away, and the primary button is **Import** again. Each note is
  told to a screen reader as it shows.
- **Add marketplace**, from either note, closes this dialog and opens the Add marketplace dialog with the source filled
  in (see "The Add marketplace dialog" below).

Once imported, the dialog closes. One package imported shows the Skills or Plugins tab for what it is, with a notice
naming it; several skills ticked in the list show the Skills tab, with one notice of how many were imported.

## The Add marketplace dialog

A field for the source, whose description names, first, a GitHub repository written `owner/repo`, then a git URL, or a
folder on the computer where sessions run, with a small secondary **Choose a folder** button under it, working as the
Import dialog's does; and a **Format** choice: **Detect automatically**, or each agent that defines a marketplace
format, by its name. Opened from the Import dialog, the field starts with that dialog's source. **Add** adds it; a
refusal is an error alert over the dialog, which keeps what was typed. Once added, the dialog closes.

## The Plugins of a marketplace dialog

Every plugin the marketplace offers, installed or not: its name, its version as a badge, and its description, wrapping
onto as many lines as it needs. An installed plugin is marked **Installed**; any other has **Install**, which is
unavailable, saying why, for a plugin whose source Octoboard does not install from. Installing holds that plugin's
button pending, one install at a time, and the dialog cannot be closed meanwhile; a refusal is an error alert. Once
installed, the dialog stays open with the plugin's row marked Installed, focus moving to the next Install still there
(else the one before it, else the dialog's close button), the section stays on its tab, and a notice names the
plugin. A catalogue still being read says so; one that could not be read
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
restarted sessions only. Each rule is a card with a **Console** choice (every console, or chosen consoles, ticked in a group like the agents; a chosen rule
with none ticked is held at Save; a console that is gone is shown as Deleted console, ticked, until it is unticked), a **Sessions** choice (console and project sessions, console sessions,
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
of the same name; where it is **No**, a confirmed same-name entry in the agent's own configuration is shown on the
library server's row (see "Connection and override marks" above). The table scrolls sideways only in a dialog narrower
than 40rem.

Under the table, a legend of the states, one line each, led by the badge the table shows for it: native means the agent
loads it itself; the fallback, that the session is given a list of the skills and reads one when it needs it, a whole
plugin's hooks, agents and commands having no fallback; not supported, that the agent does not take that kind of
content. Then, under the label **Overrides account**, a line for **Yes** (the connector's or plugin's server takes the
place of the account's own server of the same name) and one for **No** (the account's server is kept and the other is
not started).

## Confirmations

- **Delete** asks first, titled as a skill's, a plugin's or a connector's deletion: it names the package, says it is
  deleted with every version it holds (a connector: with the secrets it keeps; a plugin whose MCP servers were given
  values or a sign-in: with those) and that sessions launched from then on are no longer given it, and its button is
  destructive.
- **Remove** of a marketplace asks first: it names the marketplace and says the plugins installed from it stay but can
  no longer be updated, and its button is destructive.

A failure of either is an error alert over the confirmation.

## In the iOS app

The iOS app has the section in its Settings sheet, listed as **Extensions** between Memory and Git and headed by
that name at every width, the tabs under it spelling out the parts. Against a daemon that sends the library it shows
and does everything above, following the library as broadcast, with these differences:

- **The tabs** are a segmented control under the section's paragraph; at an accessibility text size, or wherever
  their names do not fit the width (a long translation on a compact phone), they are a menu whose button is the shown
  tab's name with an up-and-down chevron. The toolbar holds Support by
  agent, Update all on the Skills and Plugins tabs or Refresh all marketplaces on the Marketplace tab, held while it
  runs, and the tab's own Add (Import on Skills and Plugins, Add marketplace on Marketplace, a menu of New connector
  and Import MCP JSON on Connectors); on a compact width, Support with Update all or Refresh all is one More menu
  beside Add, so the title is not cut short, its button a spinner while Update all or Refresh all runs. The search
  field is a row under the tabs.
- **A row** holds its switch, its badges wrapping under its name, and a menu of its actions. On the Connectors tab the
  status badge and the tool count stand on a line of their own under the row's text, with Cancel or Sign out at its
  end; where the line cannot hold them (a long status word, a long translation, a large text size) the tool count
  goes under the status and Cancel and Sign out, as a group, under both, wrapping within it where even the pair does
  not fit. The badge opens the server's details as a sheet titled **Status**, the server's name at its top, where Test
  connection is a button of the connection's group; the server's or the system's own words, a diagnostic block on the
  desktop, are behind Error details there, as an expired sign-in's are. A test that fails is an alert over the sheet, as is an update run
  from Versions; if the sheet was closed, or replaced by the editor Configure opens, meanwhile, the alert is over
  whatever sheet the section has open then, else over the section, else, once the section was left, over Settings;
  several wait their turn, a copy of one waiting not added. Once Settings is closed too, a refusal of the daemon is the
  app's error alert, while a lost connection says nothing more than the device's screen does.
- **A connector's sign-in is shown, never started.** The sign-in page returns to the daemon's computer, so the app
  offers no Sign in or Sign in again: a connector that is signed out or whose sign-in expired says, under what that
  means, that signing in is done on the daemon's computer, from the connector's row in Settings there. A sign-in
  started there shows here as waiting, with **Cancel**; a signed-in connector has **Sign out**, held while a new
  sign-in waits. A plugin's MCP server is shown and acted on in the same way. The connector editor's and the plugin
  server editor's OAuth switch, while on, says the same of where to sign in once saved, and an import's result that
  created connectors to sign in to says it too.
- **Every dialog is a sheet over Settings**, with Close, or Cancel and its action, in its toolbar. The Files dialog is
  the list of files, each opening its content on a screen of its own, and the picked file is opened as the list loads; a
  text file is shown as code, a recognised image as an image that zooms, anything else as a file that cannot be shown
  with its size. The Rules dialog's choices are menus, a rule's chosen consoles and chosen agents each a list of rows
  checked when chosen. The Support by agent dialog is a group per agent, its badges one per row, then the legend. The
  connector editor's fields are rows of its groups, each variable or header a group of its own with Remove; what the "?"
  beside the Environment variables or Request headers title says stands at the foot of that group instead; a problem is
  said under its field from a pressed Create or Save on, and the first is scrolled into view and said to VoiceOver with
  its field's name. The plugin server editor has no tabs: Variables, Environment
  variables or Request headers, and Sign-in are groups of one form, each with a warning mark in its heading while it
  needs attention; the help of Variables and of Environment variables or Request headers stands right under the
  heading, Sign-in's at the group's foot. The Import MCP JSON dialog's servers are rows checked when
  chosen, and **Choose a file** picks a file on the device.
- **Choose a folder** in the Import and Add marketplace dialogs, and **Browse** in the connector editor, pick a folder
  through the daemon's directory listing, on a screen pushed over the dialog; an archive's path is typed. A missing
  source is said under the field from a pressed Import or Add on.
- **The Import dialog is titled Import**, short enough to fit between the toolbar's buttons on a compact phone; on
  iOS 26 and later **Import a skill or plugin** is its subtitle, which a compact phone may cut short, and earlier
  systems show the title alone.
  Its primary button reads Import (Add where the source is only a marketplace), VoiceOver saying the desktop's full
  action ("Import N skills", Add marketplace).
- **The Import dialog's skill list** is a group of rows, each a switch with the skill's name, its description and its
  path in the source, under a row of Select all (Deselect all) and the count ticked of all, and **Back** takes Cancel's
  place in the toolbar while it shows. The notes are rows under the field, or above the list.
- **A daemon older than 0.2.1 cannot say what a source holds**, so against one the Import dialog imports a folder or a
  zip archive in one step, as that daemon's own window did: the field is named **Folder or zip archive**, says only
  those, with **Browse** under it, and offers no repository, which that daemon refuses. The desktop has no such
  fallback, since its window always matches its daemon.
- **Copy to Connectors** is a button on an account's MCP server that can be copied, in the account's MCP screen; the
  connector editor opens over that screen.
