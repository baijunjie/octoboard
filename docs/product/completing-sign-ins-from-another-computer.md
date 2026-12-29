# Completing sign-ins from another computer

Some sign-ins end with the sign-in page sending the browser back to a loopback address of the daemon's machine, where a
listener waits for that redirect: `http://127.0.0.1:<port>/<path>?code=…&state=…`. A browser on another computer than
the daemon's — the one a remote window of the desktop application opens pages in, or one the UI itself runs in — cannot
reach that address as written. A remote desktop window forwards the callback port before opening the page.
Desktop windows on remote daemons and the web interface also accept a pasted callback address. The iOS app can
deliver the callback directly for a connector sign-in approved on the phone.

## Sign-ins with a loopback callback

A sign-in carries its **callback** — the address it waits on, taken apart as scheme (`http`), host (`127.0.0.1`,
`localhost` or `[::1]`), port and path — only where Octoboard knows that address:

- **A connector's OAuth sign-in**, and a sign-in to a plugin's MCP server that Octoboard signs in to (see "Connectors
  that sign in with OAuth" in `docs/product/skills-and-plugins.md`): the daemon waits on a port it opens for that
  sign-in alone, at `http://127.0.0.1:<port>/callback`, and gives it to the window that started the sign-in.
- **An account login** whose agent's CLI waits on a loopback redirect and whose address the agent's provider can read
  (see "How each agent signs in" in `docs/product/logging-accounts-in.md`): Claude Code, Codex, and Pi's Anthropic,
  OpenAI and OpenRouter logins. The login's callback is part of the login's state, so every window following the
  login knows it.

Every other login carries none and is completed as before, with neither forwarding nor the paste field: one that shows
a device code to confirm, Antigravity CLI's code copied from the page, and Qwen Code's key page. Qwen Code's key page
is itself an address on the daemon machine's loopback, not a redirect back to one: a remote window opens it through
its forwarding of such addresses, as any loopback link (see "Loopback addresses of the remote machine" in
`docs/product/links-and-files-in-a-remote-window.md`).

## Approving a connector sign-in on iOS

For a standalone connector or a plugin's MCP server, the app opens the HTTPS authorization page in its in-app
browser. The phone receives the redirect on `127.0.0.1` at the port and path registered for the sign-in. It accepts
one callback with the matching OAuth `state` and sends the address to the daemon over the existing connection.
This works over SSH and direct connections without forwarding a port or pasting an address.

Only one page can use the in-app browser at a time. If the browser is busy or the callback port is unavailable,
the app reports the error and requests cancellation of that run. Closing the browser early also cancels that run.
When the sign-in ends, the browser closes and the app reports any failure or timeout. After reconnecting, the app
checks which run is still waiting and closes the page if its run has ended or been replaced.

## Forwarding the callback port in a remote window

Before a remote window opens the page of a sign-in that has a callback, it forwards the callback's port to **the same
port number on this computer**, so that the browser's redirect travels over the window's SSH connection to the listener
on the daemon's machine and the sign-in completes with nothing more for the user to do than authorize. Only the window
that opens the page forwards: the window that started a connector's sign-in, or the login (see "How each agent signs
in" in `docs/product/logging-accounts-in.md` for which window opens a login's page, and which pages the agent opens
itself, as Pi does for Anthropic, which are not forwarded). **Open the page again** opens the page without forwarding
anything again.

- **Never another port.** The callback address is part of the authorization and cannot be rewritten, so where the same
  number cannot be had, no other port is used and **forwarding is unavailable** for that sign-in: the port is taken on
  this computer (something answers or listens at it, or this window already forwards that remote port at another
  number), the remote machine's SSH server does not allow forwarding, nothing listens on the port on the remote
  machine, the connection to the daemon is down, or the forward fails otherwise. The page opens either way, and no
  error alert is raised: the paste field (below) is how such a sign-in is finished.
- **One forward per port.** A forward this window already holds at that number for the same remote port is used, and
  is held for the sign-in as well.
- **Listed like any other.** While held, the forward is a row of the Forwarded ports popover (see "Forwarded ports on
  the rail" in `docs/product/links-and-files-in-a-remote-window.md`) and can be stopped there. Stopping it there makes
  the sign-in read as not forwarded, and the paste field becomes its main prompt.
- **It lasts until the sign-in ends** — succeeded, failed, cancelled or timed out, whether or not Settings is still
  open — and is then stopped and its port on this computer let go, unless another sign-in still holds it, it was there
  before the sign-in, or an address opened from the window has gone through it since, any of which keeps it as an
  ordinary forward.

## Pasting the callback address

Where the redirect cannot reach the listener, the browser shows that the page could not be opened, while its address bar
holds the whole callback address with its code and state. **Web and remote desktop windows offer a field for that
address** while a sign-in with a callback waits. The desktop app hides it in a local window that reaches the daemon
at a loopback address (`localhost`, `127.0.0.1` or `[::1]`). A browser page at a loopback address cannot tell whether
it runs on the daemon's machine or reaches it through an SSH forward, as the server form's browser access and Open
in browser do. It offers the field folded, as while the callback is forwarded (below). A browser at any other address
offers it as the main prompt.

How prominently the field is offered depends on whether the redirect is expected to come through:

- **As the main prompt** where the callback is not forwarded: forwarding was unavailable, the forward was stopped, the
  sign-in's page was opened by another window, or the window has no forwarding at all (a browser at an address other
  than a loopback one). Its description says that after authorizing, the browser cannot open the page it is sent to, and
  to copy the whole address from the address bar and paste it here.
- **As a secondary entry** while the callback is being forwarded or is forwarded, or in a browser page at a loopback
  address, in case the redirect still fails. Its description says to paste the address if the page after authorizing did
  not open.

The field is labelled "Address from the browser", its placeholder an example address built from the sign-in's callback
ending in `?code=…`. Its **Send** stays available while it is empty, and a submit with nothing typed asks under the
field for the address. While an address is being sent, Send is pending.

- **A refused address** stands under the field, the address kept to be corrected: one that is not an address on a
  loopback host (`sign_in_callback_not_loopback`, asking for the whole address from the address bar), and one whose
  port or path is not the sign-in's (`sign_in_callback_mismatch`, asking for the address the browser was sent to this
  time, or to start again). Every other failure — the sign-in no longer waiting (`login_not_running`,
  `connector_sign_in_not_running`), nothing answering at the callback (`sign_in_callback_not_answered`), a connection
  failure — raises an error alert titled "Could not send the address".
- **A delivered address** says that the address was sent and the window waits for the result; the sign-in's own
  outcome then follows as for a browser on the daemon's machine (see "How a login ends" in
  `docs/product/logging-accounts-in.md`, and "Connectors that sign in with OAuth" in
  `docs/product/skills-and-plugins.md`). Delivery only means the listener answered: whether the callback signs in is
  the listener's to decide.

### In the login dialog

The field sits in the login dialog's body, under the line saying where the login is, with **Send** beside it; Enter in
the field sends too. As the main prompt it stands as it is. As a secondary entry it is folded under a disclosure, "Page
did not open after authorizing?". A field that has once been shown unfolded — because it started as the main prompt,
or came out of the disclosure when the forward became unavailable or was stopped, taking keyboard focus back to the
field where the move lost it — stays unfolded until the login starts again (**Log in again**), across a question of the agent's in
between, so a forward that starts later never folds it away with what is typed.

Once delivered, the field is emptied and a line under it says that the address was sent and the window waits for the
result, until something is typed again. Assistive technology is told so once, while focus stays on Send; a field shown
again on a delivery already made — the disclosure opened again, or the dialog back from a question — shows the line
without saying it again. A login that succeeds within seconds of the delivery closes the dialog, which can cut that
announcement short.

### For a connector or a plugin's MCP server

Once the authorization page has opened and the sign-in is waiting for its callback, the window that started it shows
**Paste address** before Cancel in the row of the connector or plugin's MCP server. It is a secondary button where
the field is the main prompt and a tertiary one while the callback is forwarded or in a browser page at a loopback
address. Its accessible name includes the server name. It opens a dialog titled "Finish signing in" that asks for the
address the browser was sent to. The field has keyboard focus and the dialog offers Cancel and Send. A delivered address closes the
dialog and is confirmed in a toast (see `docs/product/toasts.md`); a refused one stays under the field. A sign-in that
ends while the dialog is open takes it away, keyboard focus then going to the row's Sign in or Sign out.

For a hub session's request, the approving window opens the paste dialog automatically when pasting is the main
way to finish. This works with Settings closed. Dismissing the dialog leaves the sign-in waiting.

## How the daemon delivers a pasted address

The daemon takes the pasted address for an account's running login (`submit_account_login_callback`: `agent`,
`account?`, `address`) or for a connector's or plugin MCP server's waiting sign-in
(`submit_connector_sign_in_callback`: `extension`, `server?`, `address`), and requests it once on its own loopback, as
a browser on its machine would have. It never branches on the agent or the connector.

- **What it accepts**: an `http` address on a loopback host (`127.0.0.1`, `localhost` or `[::1]`, any of them, without
  a user name or password), else `sign_in_callback_not_loopback`; with the port and path of the sign-in's callback,
  else `sign_in_callback_mismatch`, which is also the answer for a login that has no callback. Spaces around the
  address are ignored. A sign-in that is not running is refused with `login_not_running` or
  `connector_sign_in_not_running`. Whatever is refused, nothing is requested.
- **What it requests**: a `GET` at the sign-in's own callback — its host and port, `localhost` tried at `127.0.0.1` and
  then `::1` — never at a host the pasted address names. The pasted address supplies only its query, passed on as
  written, without its fragment. So the request reaches nothing but the listener the sign-in waits on, and the daemon
  cannot be used to reach anything else.
- **Its answer**: `ack` once the listener answers with any HTTP status, within 30 seconds; else
  `sign_in_callback_not_answered` — nothing listens there, the connection was closed unanswered, or no answer came in
  time — after which the sign-in may still be waiting.
- **The outcome**: the listener's own checks decide whether the callback signs in (the `state` check and the code
  exchange, by the agent's CLI or, for a connector, by the daemon), and the sign-in ends as it would for a browser on the
  daemon's machine.
