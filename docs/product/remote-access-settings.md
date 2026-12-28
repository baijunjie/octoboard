# Access settings

Settings → **Access** covers Direct, browser, SSH and local MCP access. Only the desktop application's
main window can change these settings. Remote windows and browsers can inspect the settings available
to them. The owner can also use commands on the target computer (see "Direct connection" and "Browser
access" in `docs/product/daemon-command-line.md`).

## Direct connection

The current authenticated snapshot must report `host.direct_access === true` to show this view. The
flag grants visibility. The window determines which controls appear.

- The main window offers the switch, pairing and revocation. Renaming is available when the host
  also reports `host.direct_device_rename === true`.
- An SSH window or a browser, even one on the target computer, shows **On** or **Off** in place of the
  switch, the service state while enabled, and any paired devices even while disabled. It identifies the
  target when known and directs the owner there to make changes. Settings search covers the status,
  service and device list and omits the management actions.
- A window connected through Direct has no **Access** section, even if the saved device also has SSH
  settings.

**Direct connection** is the first tab when browser and SSH settings are also available. A browser
shows the read-only view alone, without tabs.

In the main window the switch starts off. Enabling requires confirmation of the target computer, command and file access,
the connection service origin, the metadata visible to the services and restoration of previous pairings.
The confirmation links to the full metadata list in the remote connections guide. The status row shows the
service address for custom deployments, failures and remote windows. When the service is online, activation
requests one short-lived invitation. On later visits **Pair device**
requests a new one explicitly. Scan the QR code or copy the same link to another device. Only the issuing
window shows it. Compare the six digits and device name before allowing or rejecting the request.
Closing the dialog, leaving the panel, a new snapshot, disconnection and expiry clear the invitation.
The local time limit is two minutes from receipt. An earlier expiry reported by the daemon takes precedence.
After a disconnect the owner waits for the new snapshot before querying the daemon. No invitation is
included in SSH connection details.

The approving window refreshes its roster. Other connected windows show a public pairing notice.
Where Direct status is available, the notice can open **Paired devices** with the same permissions as
a visit to **Access**. A window connected through Direct can only dismiss the notice.
The table shows the device name and kind, current connection, pairing time, last use and source.
In the main window, the row menu offers **Rename** and **Revoke** even while the service is offline
or switched off.

Renaming changes the label on this computer alone. The pairing and current connection stay intact.
The name must be nonempty after trimming and fit both 64 Unicode characters and 128 UTF-8 bytes.
Line breaks, control characters and bidirectional formatting controls are invalid. If the pairing
has disappeared or the list is stale, the dialog closes and the list refreshes. A failed save
keeps the name available for another attempt.

Turning off Direct lists the devices that will disconnect and retains pairings. Revoking
one device removes its pairing. Changes to the affected devices require fresh confirmation. Neither action
changes SSH or browser access.

### Direct on the same local network

During pairing and reconnection, Direct tries a local route first when the app, target computer and
connection service support it and both devices report the same public IPv4 address in their signed
offers. Existing pairings work without a new invitation. Even on the same Wi-Fi, both devices need
the connection service and STUN. Direct never scans the network or broadcasts to find devices.

After verifying the client's proof, the computer can send its private IPv4 address and temporary UDP
port encrypted for that client. The connection service sees the public candidates and whether the
computer sent this information, but cannot read the private address or port. **A valid invitation can
reveal this address and port to its holder before approval.** Access still requires the owner's approval
for a new pairing. Both routes enforce the same identity checks and revocations.

For the local route, each device accepts only another private IPv4 host on its own subnet (RFC 1918,
prefix length 8 to 30) and a port of 1024 or higher. Local packets have a TTL of 1.
The local route gets a 100 ms head start, then public routes compete within the same time limit.
If the local route is unavailable or unsupported, Direct can still connect over a public route.

## MCP

The main desktop window offers the **MCP** tab when the host reports `host.external_mcp === true`.
Remote windows, browsers and the iOS app have no MCP controls. See "Access tokens" and
"Connecting an app" in `docs/product/external-mcp.md`.

## Browser and SSH

When Direct or MCP is also available, these controls occupy the **Browser and SSH** tab.
A remote window shows them read-only.
A browser has no Browser and SSH tab. Search selects the tab containing the matching rows.
The controls retain the behavior described below, in the following groups, without an inner tab strip.

- **SSH sign-in** shows Remote Login on macOS or OpenSSH Server on Windows. Both applications and browsers on
  other devices need it for SSH. Local browsers and Direct work without it. The password sign-in guidance is here
  whenever connection details are available. A remote window omits the system control.
- **App** holds **Allow apps to connect over SSH** and the connection details and QR code. In a remote window
  **App connections over SSH** shows the status, or explains that connections are always allowed on a Linux server.
- **Browser** holds **Allow browser access** and the port. While the port serves, **Open on this computer** gives
  the local address and **Open on another device** gives both SSH forwarding steps. A remote window shows the
  address in the second step. With browser access off the steps disappear. No browser group appears without a port.
- **Browser and SSH access key** offers rotation in the main window while either service is available.
  Where there is no browser port the heading is **SSH access key**.

With neither Direct nor MCP available, these groups appear without tabs. A browser without Direct has no Access
section. The introduction describes how to reach the app on this computer and explains that quitting it
ends access. A remote window explains where to change the settings. Search matches rows by their group and
section headings as well as row text.

## Browser controls

Only where the daemon has a browser port. In order: the Allow browser access switch, why the port could not be opened
(while it could not), the browser port, and, while the port is open, the local address.

### Allow browser access

A switch, **off to begin with** (on Windows, a store from before the setting began with the value remote access had, so
an update changes nothing a user had on). The description covers both browsers on this computer and browsers
on other devices that forward the browser port over SSH. The switch opens only the loopback port.

**Turning it on asks first**, in a confirmation saying that whoever reaches the address with its key can do everything
the owner can on this computer, running any command included; that the key lasts until it is rotated and travels with
the browser's history, bookmarks and sync; and that, on a computer other people also log in to, one of them can take the
browser port while the application is not running or is restarting, and a browser that reconnects then sends them the
key. **Allow** turns it on; Cancel leaves it off. Turning it off asks nothing, and closes the port and the connections
made through it, leaving the socket or pipe as it is. A change that fails is an error alert. The daemon keeps the
setting like remote access's, and it is in no export and no settings tool; `octoboardd browser on` and `off` change it
too (see `docs/product/daemon-command-line.md`).

While it is on but the daemon could not open the port, the section shows an error under the switch, titled that browser
access is on but the browser port is not open, with the reason in the application's words and the system's own behind
its details:

- the browser port is already in use, by another program or another user of the computer, and is to be changed to a
  free one;
- the application could not listen on the browser port for another reason;
- the daemon has no interface to serve, or the key that signs a browser in could not be created or read.

The error is read out when it appears while the section is shown, not when the section opens on it. Remote access, where
it serves, goes on meanwhile. The section offers no forward to the socket meanwhile: while the port is not open it shows
no address and no steps.

### Browser port

A row giving the loopback port the daemon serves the browser at, the default browser port, 3369, to begin with, whatever
the switch's state, with **Change port**. It is the user's setting whether or not the daemon serves. Its description
says that it is the port a browser on this computer, and an SSH forward from another computer, reach the application
at, and that changing it disconnects the pages open at the old port. Change port opens a dialog with one field, a whole
number from 1 to 65535 that no other program uses; anything else is refused under the field. The change is sent on Save
and takes effect at once: while browser access is on, the old port is let go, every page connected through it is
disconnected, and the new port is listened on. A port already in use is no failure of the change: the section then
shows the error above. The port, like the switches, is in no export and no settings tool.

### Local address

Where the browser port is open (not while another program holds it, which the error above says), the **Local address**
row: the address `http://127.0.0.1:<port>/?key=<owner key>` in a field that carries two icon buttons at its end, **Open
in browser**, which opens it in the user's default browser as every link the application shows is opened, and Copy. Its
description says to open the address in a browser on this computer and that the key in it signs the browser in.

## SSH sign-in and app connections

The login group precedes the app group. The app switch controls app connections only. Browser forwarding
uses the browser switch and requires the same system SSH server.

### The SSH server

The first row shows the status of this computer's SSH server, **Remote Login** on macOS and **OpenSSH Server** on
Windows. Its description explains that access from another computer through the application requires an SSH connection
to this one; where the daemon has a browser port, that access through the application or a browser does (on Windows,
that both another computer's application and a browser log in to this one over SSH).
When the server is off or its status is unknown, the status and directions appear above the description.

- **On** (on Windows, running): a badge saying so.
- **Off** (on Windows, not running or not installed): a line saying how to turn it on in the system's settings — on
  macOS under General, then Sharing, then Remote Login; on Windows by adding OpenSSH Server under System, then Optional
  features, then starting the OpenSSH SSH Server service in Services and setting it to start automatically — with a
  button that opens the system's settings there.
- **Not known**, where it cannot be read: a line saying the application could not tell, where to check, and the same
  button.

Turning it on needs an administrator, which the application never asks for itself. It is read when the section opens
and again whenever the window gets the focus back, and a change of it is read out. A system settings app that does not
open is an error alert saying where to go by hand.

### Allow apps to connect over SSH

A switch, **off to begin with**. While it is off its description says what turning it on allows, that another computer's
application can use the application through an SSH connection to this one; while it is on, that such an application can
do everything the owner can on this computer. It opens the socket on macOS and Linux and, on Windows, the named pipe; it
opens no browser port, whatever that setting is. The application no longer offers a browser the SSH forward to the
socket: a browser is let in through Allow browser access. The socket itself still serves, and a browser that reaches it
by the owner's own forward still works (see "Remote access to the desktop application's daemon" in
`docs/product/who-can-reach-the-daemon.md`).

**Turning it on asks first**, in a confirmation saying that whoever reaches the address with its key can do everything
the owner can on this computer, running any command included; that the key lasts until it is rotated; that reaching
it from another computer goes through an SSH login to this one; and that where SSH can be reached from outside the
local network anyone who gets to it can try the account password, so only key sign-in should be allowed. It says nothing of the browser, its history, bookmarks
and sync, or its port: those are the Allow browser access confirmation's. **Allow** turns it on; Cancel leaves it off.
Turning it off asks nothing, and closes the socket or pipe and the connections made through it, leaving whatever runs
through the browser port as it is. The switch shows the daemon's own state throughout, and a change that fails is an
error alert.

The daemon keeps the setting, so it holds from the daemon's start, and takes effect at once in both directions. It is
offered neither to the agents' settings tools (see `docs/product/agent-settings-tools.md`) nor in a configuration
export (see "Which settings travel" in `docs/product/settings-in-a-configuration.md`).

### When remote access cannot be served

While remote access is on but the daemon could not open its way in, the section shows an error under the switch, titled
that remote access is on but this computer cannot be reached, with the reason in the application's words and the
system's own words behind its details, all worded for another computer's application and never for a browser:

- the daemon has no interface to serve;
- the folder that holds the application's data is not private to the user, so the socket another computer's application
  connects through was not opened (macOS; on Linux, nothing is served);
- that socket could not be opened (macOS);
- the key that signs another computer's application in could not be created or read;
- the named pipe other computers connect through could not be opened, another program or user possibly holding its
  name (Windows).

The error is read out when it appears while the section is shown, not when the section opens on it. Nothing of remote
access is served meanwhile; the rest of the daemon, browser access included, runs as usual.

### Connection details

One row, while remote access serves: the line another device's application is set up from, as `octoboardd connection`
prints it (see "Printing the connection details" in `docs/product/daemon-command-line.md`), with a copy action, and its
QR code below it. The daemon gives the line and draws its QR code. The host is, to begin with, the name this computer
announces on its network (on macOS its Bonjour name, `<LocalHostName>.local`; on Linux its host name and on Windows its
computer name, as the system reports them), the port the default SSH port, the fingerprint that of this computer's SSH
host key where it can be read, and the path of `octoboardd` the application's own. Its description says that on the
other device **Add remote device** is chosen and then **Fill in from connection details…**, and the details pasted (see
"Saved remote devices" in `docs/product/remote-daemons.md`). Under the QR code is a link, **Connecting from another
network**, to the documentation site's guide on it (see "Links from the application" in
`docs/product/documentation-site.md`).

**The host in the line is an address token** (see "The address token" below), and the description adds that the host is
pressed to use another address. Its menu lists the machine's names and addresses as the daemon lists them (this
computer's name first, then its IPv4 and then its IPv6 addresses, with the same exclusions as the forward command's, see
"Browser forwarding"), the first chosen to begin with; with none listed it holds **Enter the address yourself** alone. The
line and the QR code shown are always those of the host the token shows:

- **Choosing another host asks the daemon** for the details at that host (the `connection_details` request: a blank host
  is refused, as is one longer than 253 characters); a host whose details are already shown asks nothing. The name of
  the machine is carried in the line only where it is not the host itself.
- **While the answer is awaited**, the token already shows the host chosen, the rest of the line and the QR code are
  faded, and Copy is unavailable, so that what is copied is always the details of the host the token shows.
- **A request that fails** puts the choice back on the host (and SSH port) of the details shown before, and an error
  alert under the line, titled that the connection details for the host chosen (named) could not be got, stays until
  the next choice. Choosing the same host again tries again.

A daemon from before the host could be chosen gives the line with no token, and the description says nothing of
pressing the host.

### SSH password sign-in

One row, shown whenever the connection details are. Its description says that anyone who can reach this computer's SSH
can try its account password, and that where SSH can be reached from outside the local network, only key sign-in should
be allowed. It holds no switch: its control is a button-styled link, **How to turn off password sign-in**, to the
documentation site's steps for that (see "Links from the application" in `docs/product/documentation-site.md`). The
application neither reads nor changes the SSH server's password setting. Searching in Settings finds the row, by its
label and description, only while it is shown.

### Browser forwarding

Only where the daemon has a browser port. It depends on Allow browser access:

- **While the browser port is open**, two steps:
  - **Step 1: SSH forward**: the command that forwards a port on the other computer to the browser port, with a copy
    action, `ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:<port>:127.0.0.1:<port> <user>@<server>`, `<user>` being
    this computer's login name; its description says to run it on the other computer and keep it running while the
    browser is in use. It names no other tool, and reaching the port with a tool such as `tailscale serve` is described
    on the documentation site. Where the daemon lists the
    names and addresses another computer can reach this one by (this computer's name first, its IPv4 and then its IPv6
    addresses after; loopback, unspecified, multicast and link-local addresses, `localhost` names, deprecated,
    tentative and failed addresses, and on Linux temporary IPv6 addresses are left out), the `<server>` in the command
    is an address token (see "The address token" below) showing the first of them, so that the command is ready to
    copy; what is chosen is in the command and in what the copy action copies, and the description says to press the
    address to use another one. With none listed the token shows `<server>` itself, its menu holds **Enter the address
    yourself** alone, and the description says to press `<server>` to enter the address of the computer the command
    connects to.
  - **Step 2** asks the user to open the local address above in a browser on the other device.
- When the switch is off or the port cannot be opened, the two steps disappear. A failure alert under
  the switch gives the reason when the port is unavailable.

Running the command needs this computer's SSH server to be running.

## Browser and SSH access key

**Rotate key**, a button shown while either way in serves (Allow apps to connect over SSH or Allow browser access): the daemon
holds one owner key for both. Its description says that browser access and remote access share one key, that a new key
disconnects the browser pages and the other computers' applications that use the old one, that the applications
reconnect with the new key by themselves, and that the pages have to be opened again at the new address. It asks first,
in a confirmation saying the same; **Rotate** replaces the key, as `octoboardd address --rotate` does (see "The owner
key" in `docs/product/who-can-reach-the-daemon.md`), cutting off every connection the old key opened (see "Revoking it"
there), and the local address shows the new one. A rotation that fails is an error alert.

## The address token

The host of the connection details and the `<server>` of the forward command are each an **address token**: a part of
the monospace text that reads as pressable, named for assistive technology by the address it shows and that it changes
it, reached and opened from the keyboard. Pressing it opens a menu of the addresses offered, the one chosen checked, and
a last item, **Enter the address yourself**, checked while a typed address stands. An IPv6 address is shown in brackets.
A pick the daemon stops listing falls back to the first address listed; a typed address stays.

**Enter the address yourself** opens a dialog, **Enter the address**, with one field, starting from the address chosen,
for a host name or an IP address. From the first Save on, it refuses under the field an address that is blank or longer
than 253 characters, and one with a character other than letters, digits and `.` `-` `_` `:` `%`. One pair of brackets
around the whole address is taken off, so an IPv6 address may be typed in them. Save makes the address the choice;
Cancel changes nothing.

## In a remote window

An SSH window shows the target's access settings read-only (see "Direct connection" above).
It omits the SSH server control, switches, port editor, local address and key rotation. On Linux, terminal
commands `octoboardd browser on` and `octoboardd browser off` change browser access on the target.

**The App group** opens with an **App connections over SSH** row whose badge is the daemon's state in place of the switch: **On**,
**Off** or **Not working** (a state this build does not know shows no badge). Its description says, while it is on, that
another computer's application can do everything the owner can there, and, while it is off, that such an application
cannot connect there. While it is not working the row has no description, and the alert under it, titled that remote
access is on but other computers' applications cannot connect there, gives the reason as in "When remote access cannot
be served", worded for that computer and with no remedy that would need changing a setting here. Where the daemon
always serves remote access and it is no setting there (the server form, which says so in its state), the row has no
badge and its description says that another computer's application can always connect there over SSH and that remote
access is not a setting on that computer. Then, while the daemon gives them (while remote access serves, and on the
server form while it holds its owner key), the connection details, as in "Connection details", so that another device
can be set up for that computer from what this window shows; and the SSH password sign-in row, its description worded
for that computer.

The hosts the connection details offer begin with **the host this window's SSH connection goes to**, as the SSH
configuration resolves the saved device's host, chosen to begin with, then the addresses the daemon lists, each once;
where that connection's SSH port is not 22, the details at every host carry that port. The token is offered once the
window has learnt that host.

**The Browser group** opens with a **Browser access** row, its badge the daemon's browser state as above. Its description
says, while it is on, that a browser that reaches the browser port with the key can do everything the owner can there,
with the port, and, while it is off, that a browser cannot open the application there until browser access is turned on
on that computer. While the port could not be opened the row has no description, and the alert under it gives the
reason as in "Allow browser access", worded for that computer and without the advice to change the port. While the port
is open, the steps follow:

- **Step 1: SSH forward**, as in the main window, but its address token offers the host this window's SSH connection
  goes to first, chosen to begin with, then the addresses the daemon lists; where that connection's SSH port is not 22,
  the command carries `-p <port>` after `ssh`, so that it works as copied from this computer. The command is shown once
  the window has learnt that host.
- **Step 2: Open the address** gives the address itself, `http://127.0.0.1:<port>/?key=<owner key>`, with Copy, there
  being no Local address row to point at; its description says to open it in a browser on the other computer once step
  1 is running, and that the key in it signs the browser in.

There is no line saying to turn browser access on, nor one pointing at the alert: the badge and the alert say it.
