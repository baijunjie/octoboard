# Native message view

> Goal: a session can be shown in a mobile-friendly native message view instead of its conversation view (its
> terminal), and the user switches freely between the two.
> Completion criteria: for a running session of each supported agent the native view shows the conversation with
> rendered Markdown and tool calls, follows it live, sends messages, and answers a permission prompt and a question;
> switching to the conversation view and back keeps both current; against a daemon without the feed the app offers the
> conversation view only. Unit tests cover the conversation model's append, in-progress and replace handling.

## Technical design

- [x] **View switch**: a control on the session view that switches between the message view and the conversation
      view. A session that supports the message view opens in it by default and one that does not opens in the
      conversation view; a client-held
      setting changes the default, and each session remembers its own choice.
- [x] **Message list**: our own list of user messages, Octoboard's messages, assistant text rendered as Markdown with
      highlighted code, and tool calls as collapsible cards showing the tool, its input and its result (a file change
      as a diff).
- [x] **Live updates**: the list follows the daemon's feed, shows text in progress as it grows, stays pinned to the
      bottom unless the user has scrolled up, and replaces its content on the feed's replace signal.
- [x] **Composer**: the same composer as the conversation view, now also sending slash commands and attached images
      through the composer requests.
- [x] **Pending interactions**: a permission prompt or question appears as a native card with its choices; answering
      sends the answer request. An interaction the app does not know sends the user to the conversation view.
- [x] **Working state**: the session's status drives a working indicator and the Stop button.
- [x] **Fallback**: a daemon or a provider that does not offer the feed leaves only the conversation view, with no
      error.

## Implementation plan

- [x] The terminal is not attached while only the message view is shown.
- [x] Markdown, code highlighting and diffs use the libraries chosen for the file viewer and the change viewer.

## Notes for the developer

- **Reusable capabilities**: the composer, the Markdown and diff rendering and the store of earlier milestones; the
  conversation feed and pending interactions of
  [11-daemon-live-conversation-feed.md](11-daemon-live-conversation-feed.md) and
  [12-daemon-pending-interactions-and-composer-requests.md](12-daemon-pending-interactions-and-composer-requests.md).
- **Development notes**: the view renders the neutral shapes the daemon publishes and holds no knowledge of any one
  agent's tools; a tool it has no dedicated card for gets the generic card.
- **Reference docs**: `apps/daemon/PROTOCOL.md` (the sections the two daemon milestones add),
  `docs/conventions/provider-neutral-core.md`, `docs/product/session-statuses.md`,
  `docs/product/values-a-newer-daemon-sends.md`.
