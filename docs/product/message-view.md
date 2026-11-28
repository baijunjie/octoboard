# The message view

The iOS app can show a session in its message view instead of its conversation view (the agent's terminal, see
`docs/product/conversation-view.md`): the app's own list of what was said and done in the session, built from the
daemon's live conversation feed (see `docs/product/live-conversation-feed.md`) and followed as the agent works. The
desktop application's windows and a browser connected to one have no message view.

What else the message view holds is described where it is shared with the conversation view: the cards that answer
the agent's prompts in "In the iOS app" in `docs/product/pending-interactions.md`, the composer below the list in "In
the iOS app" in `docs/product/message-composer.md` and in `docs/product/composer-queue.md`, and the banner of standing
notices above it in `docs/product/standing-session-notices.md`.

## Switching between the message view and the conversation view

- **A session is shown either in its message view or in its conversation view**, never both at once. It opens in the
  view it was last switched to on this device; a session never switched opens in the default view, the **Session view**
  setting among the app's appearance settings (Message view or Conversation view, Message view unless changed). The
  setting is kept in the app, holds for every device, and is not part of a configuration exported or imported.
- **The switch is a button in the top bar** that shows the other view: Show conversation view while the message view
  shows, Show message view while the conversation view shows. Each session remembers the view it was switched to, across
  launches of the app, for up to 500 sessions; past that, the earliest switched are forgotten and open in the default
  view again. Sessions are told apart by their device as well as their id.
- **The switch shows only where the session's messages can be followed** (see "When the messages cannot be followed"
  below). An archived session has no switch: it keeps its read-only history view (see "An archived session" in
  `docs/product/conversation-view-of-interrupted-and-archived-sessions.md`).
- **The terminal is not attached while the message view shows.** The app then plays no part in the terminal's size or
  in which client is the most recently active one (see `docs/product/terminals-on-several-clients.md`). Switching to the
  conversation view attaches the terminal again and paints it afresh.
- An interrupted session's message view shows the same Not running card with Resume over the bottom of the list as its
  conversation view does (see "Resuming on selection, and the card" in
  `docs/product/conversation-view-of-interrupted-and-archived-sessions.md`); the end of the list scrolls clear of the
  card.

## Following the messages

- **The conversation is followed only while the message view shows.** The app subscribes to the session's feed when the
  view appears and unsubscribes when it goes, and subscribes again after each new connection to the daemon. What it held
  is shown at once when the view comes back, then replaced by the fresh latest page.
- **The list opens at the newest entry**, with the latest 50 entries. Where the conversation has earlier entries, a Load
  earlier messages row at the top reads the 50 before the earliest shown: by itself as the row comes into view once
  the person has scrolled up, or by its button. The entries shown at the top stay in place as the earlier ones arrive
  above them.
- **While the list is loading** it shows a spinner. A conversation with no entries says that the session is starting,
  for a session still starting, and that there are no messages otherwise.
- **When the feed ends or the subscription is refused**, a notice at the end of the list says so — that the
  message view stopped updating, or the refusal's own message — with a **Reload** button, unavailable while the device
  is not connected. Nothing is followed again until Reload is pressed; the entries already held stay shown.

## The message list

The list shows the conversation's entries in order, then the entries the agent is still producing (its pending
entries). An entry of a kind the app does not know is left out.

- **What the user typed** is a bubble at the trailing side.
- **A message Octoboard wrote into the session** is a box labelled as a message from Octoboard, set apart from what the
  user typed. One longer than six lines, or than six lines hold, is folded to six lines with Show more, and Show less
  once opened.
- **Text the agent wrote** is rendered as Markdown, a code block highlighted where its fence names a language the app
  knows. A pending text is drawn slightly faded and
  grows as the agent writes it. A web address (`http` or `https`) linked in it opens in the browser; any other link
  opens nothing, since it names something on the daemon's machine.
- **The agent's todo list** is a To-do list box of its items, each marked by its status: completed and cancelled items
  are struck through, cancelled ones dimmed, and a status the app does not know is shown as pending.
- **A compaction** is a Context compacted divider; where the agent wrote a summary, pressing it shows the summary below,
  and pressing it again hides it.
- The text of user and Octoboard messages and of a tool call's input and output can be selected and copied.

## Tool call cards

Every tool call is a card of the same form, whatever the tool or the agent; the app reads only the neutral shape the
feed gives a call (see "Tool calls" in `docs/product/live-conversation-feed.md`).

- **Closed, the card shows** a symbol of the call's category (command, file edit, file read, search, web, MCP,
  subagent, or a generic one for other and for a category the app does not know), the first line of the call's title on
  one line, or the tool's name where the call has no title, the tool's name below a title, and the call's status:
  running (a spinner), completed, failed or declined. A status the app does not know reads as running.
- **Pressing the card opens it**, and pressing it again closes it. Opened, the title takes up to four lines, and the
  card shows, in order:
  - the **files the call changed**, where it changed any;
  - the call's **change as a diff**, where it carries one (see "Which change a card shows" below);
  - the call's **input** as fields, each key with its value: a string as it is, any other value as JSON, and a value
    that spans lines, is longer than 80 characters or is a list or an object as a block of its own; marked Shortened
    where the daemon cut it;
  - once the call has ended, its **output**, under its exit code where it has one (shown as a failure when it is not
    0), marked Shortened where the daemon cut it.

  Long blocks, the diff included, scroll within the card.
- **A card keeps its place and whether it is open** while the call goes from pending to recorded, when its result
  arrives, and when the conversation is replaced.

### Which change a card shows

**Where the daemon sends the call's change to each file** (see "The change a call proposes" in
`docs/product/live-conversation-feed.md`), that change alone is shown, as one diff with a section per file, a file cut
to no hunks still shown as its section with none. Where the daemon cut any of it, the diff is marked Shortened.

Where the daemon sends none for the call (a daemon that predates it, or a call whose change its agent's provider does
not read), the change is read from the call's input and output alone, never from which tool it is:

1. the first string of the input (keys in alphabetical order, depth first), else the output, that reads as a unified
   patch with at least one hunk, shown as it is;
2. else, where the input holds exactly one pair of strings whose keys are `old…` and `new…` with the same rest (such as
   `old_string` and `new_string`) and the two differ, the line by line difference between them, under the first file
   the call changed (or its title where it names none).

A call that carries neither shows no diff.

## Live updates

- **New entries appear at the end as the agent adds them**, a call's result fills in its card, and pending text grows in
  place. When the daemon replaces the conversation, the list shows the replacement in place of everything it held.
- **The list stays at the bottom while new content arrives**, including a row that grows after it is drawn, until the
  person scrolls away from the bottom; content arriving never moves it then. Scrolling back to the bottom pins it
  again.

## The working state

- **While the session shows the working status** (see "Which status a session shows" in
  `docs/product/session-statuses.md`), a spinner with the word Working sits at the end of the list. It is not shown for
  an interrupted or archived session.
- The composer's Stop button, which interrupts the turn, follows the same status (see "In the iOS app" in
  `docs/product/message-composer.md`).
- The card of the prompt the agent waits on shows only while the session runs: under the tool call the prompt belongs
  to, else at the end of the list. A prompt the app cannot answer offers Show conversation view, which switches the
  session to its conversation view as the top bar's switch does, remembered the same way.

## When the messages cannot be followed

The conversation view is then the only view: no switch shows, and no error is shown.

- **A daemon that predates the conversation feed**: the app learns it from the daemon refusing the subscription, and
  from then on offers only the conversation view for every session of that device, until a daemon of another version is
  reached there.
- **A session whose agent the daemon does not follow** (`provider_unsupported`): only that session falls back to its
  conversation view, and the app does not ask for its conversation again while it runs.

A session opened in the message view whose feed turns out not to be offered switches to its conversation view as soon
as the refusal arrives. Any other refusal of the subscription is shown in the list with Reload, as "Following the
messages" above describes.
