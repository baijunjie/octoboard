# Access settings

Settings → **Access** manages how devices reach the target computer. Its main desktop window, remote
windows and browsers can pair devices and manage the available connections. The connection in use
stays open. See "In a remote window" below for the controls available through each connection.
The owner can also use commands on the target computer (see "Direct connection" and "Browser
access" in `docs/product/daemon-command-line.md`).

When the main desktop window shows tabs, the overview above them stays the same as you switch
tabs. It explains that quitting Octoboard on the computer providing access disconnects all its
clients. Each tab introduces its own connection method below the tab strip. Remote windows and
browsers keep the target computer and any restrictions on the current connection in view instead.

## Direct connection

The current authenticated snapshot must report `host.direct_access === true` to show this view.
**Direct connection** is the first tab when browser and SSH settings are also available.

Direct starts off. Enabling requires confirmation of the target computer, command and file access,
the connection service origin, the metadata visible to the services and restoration of previous pairings.
The confirmation links to the full metadata list in the remote connections guide. The service row shows
connection status and, for custom deployments, failures, browsers and remote windows, the service address.
The **Paired devices** heading explains that paired devices can read files and run commands as the
owner. **Pair device** sits beside that heading even before the first device has been paired. It is
available while Direct is enabled, the service is online and no other operation is in progress.

While Direct is enabled, the computer keeps a separate registration with the connection service
for each paired device so it can receive remote connection requests even after the device goes idle.
A network address change leaves a healthy registration in place. If the connection drops or the
registration expires, the computer retries automatically. Each successful registration counts
toward the default service's limit of 24 per pairing per UTC day. Heartbeats use none of this quota.

When the connection service moves to another host at the same address, existing Direct connections
stay open and devices keep their pairings. New connections through the service must wait for the
computer to register again. The remaining daily allowance carries over to the new host.

A service starting with a fresh set of usage records waits 90 seconds before accepting registrations
or matching devices. If an existing service loses its usage records or replay protection, it can refuse
both until the next UTC midnight or one hour after recovery, whichever comes later.

The service row stays online while any registration is active. If none is active and the service
has limited a registration, the row shows the limit even while another device is waiting to register.

When the service is online, activation requests one short-lived invitation. On later visits **Pair device**
requests a new one explicitly. Scan the QR code or copy the same link to another device. Only the issuing
window shows it. Compare the six digits and device name before allowing or rejecting the request.
Closing the dialog, leaving the panel, a new snapshot, disconnection and expiry clear the invitation.
The local time limit is two minutes from receipt. An earlier expiry reported by the daemon takes precedence.
After a disconnect the owner waits for the new snapshot before querying the daemon. No invitation is
included in SSH connection details.

The approving window refreshes its roster. Other connected windows show a pairing notice.
Where Direct status is available, the notice can open **Paired devices** with the same permissions as
a visit to **Access**. The table shows the device name and kind, current connection, pairing time,
last use and source. The source distinguishes the local application or command line from a remote
window or browser. It does not identify a person.

The row menu offers **Revoke** and, when the daemon reports `host.direct_device_rename === true`,
**Rename**. These actions remain available when the service is offline or switched off. With Direct
off, the table explains that turning it on restores access to devices that are still paired.
A window using Direct labels its own row as the current device. That device can be renamed but
cannot revoke its own pairing.

Renaming changes the label on the target computer alone. The pairing and current connection stay intact.
The name must be nonempty after trimming and fit both 64 Unicode characters and 128 UTF-8 bytes.
Line breaks, control characters and bidirectional formatting controls are invalid. If the pairing
has disappeared or the list is stale, the dialog closes and the list refreshes. A failed save
keeps the name available for another attempt.

Turning off Direct lists the devices that will disconnect and retains pairings. Revoking
one device removes its pairing and disconnects it. Every approved device has its own pairing.
Revoking a device leaves other devices it approved paired. Revoke each unwanted device separately.
Changes to the affected devices require fresh confirmation. Neither action changes SSH or browser access.

### Direct on the same local network

**Already paired devices can reconnect without internet access.** Both ends must support local
discovery, Direct must be enabled on the computer and the pairing must still be valid. The connection
service can show as offline. No new invitation, connection service or STUN lookup is needed for this
route. Sharing a Wi-Fi network is only enough if it allows discovery and traffic between the devices.

With at least one pairing, the enabled computer advertises one Bonjour (mDNS) service on eligible
local networks. The announcement exposes its local address, temporary TCP port and a stable label
derived from its public key. Observers can recognize the computer across networks. The announcement
contains no device names or pairing list. The client verifies the computer against its saved key
before sending the pairing identifier over an encrypted connection. Both ends check the saved
identities and the computer enforces revocations. Discovery alone grants no access.

On reconnect, the app first allows up to four seconds to find the computer locally and establish
a secure route. It contacts the connection service only if this attempt fails or times out.
A successful local reconnect uses no client matching quota. The computer still registers with
the service in the background for remote connections. Those registrations count separately.

**New pairings require the connection service and STUN**, even on the same Wi-Fi. An existing
pairing can also use these services, including when either end lacks local discovery support.
When the app, computer and service support a local route and both signed offers report the same
public IPv4 address, the computer can send its private IPv4 address and temporary UDP port encrypted
for the client after verifying its proof. The service sees the public candidates and whether the
computer sent this information, but cannot read the private address or port. **A valid invitation
can reveal this address and port to its holder before approval.** New access still requires the
owner's approval. This local route gets a 100 ms head start over public routes.

For either local route, each device accepts only another private IPv4 host on its own subnet
(RFC 1918, prefix length 8 to 30) and a port of 1024 or higher. Local data packets have a TTL of 1.
If local connections are blocked, Direct can still use a public route through service-assisted discovery.

## MCP

The main desktop window offers the **MCP** tab when the host reports `host.external_mcp === true`.
Remote windows, browsers and the iOS app have no MCP controls. For the switches, addresses,
port and per-app permissions on this tab, see "Access tokens", "Managing internet access"
and "Connecting an app" in `docs/product/external-mcp.md`.

## Browser and SSH

When Direct or MCP is also available, these groups occupy the **Browser and SSH** tab. Otherwise
they appear without tabs. Settings search matches the rows and controls available on the current
connection and selects the tab containing the matching rows.

- **SSH sign-in** shows Remote Login on macOS or OpenSSH Server on Windows in the main window.
  The password sign-in guidance appears whenever connection details are available.
- **App** holds **Allow apps to connect over SSH** and the connection details and QR code.
- **Browser** holds **Allow browser access** and the port. No browser group appears without a port.
  The main window offers **Open on this computer** while the port serves. See "Browser forwarding"
  for opening the address on another device.
- **Browser and SSH access key** offers rotation on eligible connections. Where there is no browser
  port the heading is **SSH access key**.

When enabling browser or SSH access remotely, the confirmation identifies the target computer when
known. If an enabled service fails to open, the switch stays on and the failure replaces its usual
description. The alert describes the problem on the target computer.

## Browser controls

Where this connection can manage the browser port, the group shows the switch, any failure to open
the port, and the port editor. The local address is available in the main window only.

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

The login group precedes the app group. The app switch controls the owner socket or pipe.
A browser forwarded to the socket uses that same connection. Forwarding to the separate browser
port uses the browser switch. Both kinds of forwarding require the system SSH server.

### The SSH server

In the main window, the first row shows the status of this computer's SSH server, **Remote Login** on macOS and **OpenSSH Server** on
Windows. Its description explains that access from another computer through the application requires an SSH connection
to this one; where the daemon has a browser port, that access through the application or a browser does (on Windows,
that both another computer's application and a browser log in to this one over SSH).
When the server is off or its status is unknown, the status and directions appear above the description.

- **On** (on Windows, running): a status badge beside a button that opens the system's settings.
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

While the host serves SSH app access, **Connection details** shows a copyable line and a QR code
for the same line. The format is described in "Printing the connection details" in
`docs/product/daemon-command-line.md`. On the other device, choose **Add remote device**,
open **SSH**, choose **Fill in from connection details…** and paste the line. The link below
the QR code opens the guide to connecting from another network.

The host starts as the computer's network name, such as its Bonjour name on macOS. The line also
includes the login name, the path of the application's `octoboardd` and the SSH host key fingerprint
when available. The SSH port starts with the one used by the current SSH window, if any.
Otherwise, Octoboard suggests a port on the host in this order.

1. On macOS, the Remote Login listening port when the system reports a single port.
2. A single distinct global `Port` in the main OpenSSH server configuration, before the first
   `Match` block. Octoboard reads `/etc/ssh/sshd_config` or `%ProgramData%\ssh\sshd_config`
   on Windows. It does not follow `Include` directives.
3. Port 22 if neither source gives a usable answer.

**Press the host** to choose a different address or enter one yourself (see "The address token"
below). The menu lists the computer's name, then its IPv4 and IPv6 addresses, with the same
exclusions as the forwarding command. See "In a remote window" below for the order in an SSH
window. The line includes the computer's name separately only when it differs from the host.

**Press the port number** in the line to enter an SSH port from 1 to 65535. Check a working SSH
connection or ask the server administrator if the suggested port is uncertain. For port forwarding,
enter the external port the other device will use. Saving updates the shared line and QR code only.
The chosen port stays in effect when choosing another host in this view. The system SSH server,
saved remote devices, current connection and browser forwarding command are unchanged.

While new details are pending, the host and port show the selection, the rest of the line and the
previous QR code are dimmed, and Copy is unavailable. If the request fails, the previous host and
port return together. An alert names the host until the next choice. Choosing the same values again
retries the request. Older daemons without address selection show a plain line with neither editor.

### SSH password sign-in

One row, shown whenever the connection details are. Its description says that anyone who can reach this computer's SSH
can try its account password, and that where SSH can be reached from outside the local network, only key sign-in should
be allowed. It holds no switch: its control is a button-styled link, **How to turn off password sign-in**, to the
documentation site's steps for that (see "Links from the application" in `docs/product/documentation-site.md`). The
application neither reads nor changes the SSH server's password setting. Searching in Settings finds the row, by its
label and description, only while it is shown.

### Browser forwarding

The forwarding instructions appear when the daemon provides a browser address for its browser
port. Direct connections receive neither the address containing the owner key nor the forward
command.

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

The daemon holds one owner key for browser and SSH access. **Rotate key** is available through the
local launch connection or Direct while either service is available. A Linux server keeps its
owner socket open, so rotation is available through Direct even with the browser port closed.

The confirmation explains that rotation disconnects pages and applications using the old key.
Applications connected over SSH reconnect automatically. Browser pages need to be opened again
at the new address. The main window updates its local address. Direct connections and pairings
survive rotation. A failure appears as an error alert. See "The owner key" in
`docs/product/who-can-reach-the-daemon.md`.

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

A remote window or browser names the target when known. It shows a status in place of the switch
for the connection in use. The daemon reports the actual connection as `host.access_via`. The same
browser can therefore have different controls depending on which address it opens.

| Connection | Protected controls |
| --- | --- |
| `ssh` — owner socket or pipe, including a browser forwarded to the socket | Cannot turn off SSH access or rotate the shared key. |
| `browser` — separate browser port, including an SSH forward to that port | Cannot turn off browser access, change its port or rotate the shared key. |
| `direct` — a paired device | Cannot turn off Direct or revoke the pairing marked `current: true`. |
| `local` — launch key on the daemon's own port, including a browser served there | No access switch controls this port. |

Each connection can enable Direct, issue an invitation, approve or reject its own pairing request
and manage other devices. Other access switches and the browser port editor remain available where
the host offers them. The Linux server's owner socket is always on and has no switch. A browser
forwarded to that socket can manage the separate browser port, including changing or closing it.
The system SSH server control and the action to open a browser on the host belong to the main
desktop window.

A protected row shows the service state, including a failure when applicable. An unknown state has
no badge. If an older daemon omits `host.access_via`, a remote window remains read-only and a browser
can only inspect Direct where offered. Only the main desktop window falls back to local management.
An unrecognized connection type enables no connection management controls.

SSH connection details remain available when the host supplies them. In an SSH window the address
menu puts the resolved SSH host first, followed by the daemon's addresses without duplicates. The
window's SSH port applies to every address until changed in the line. The host and port controls
become available once the window has checked its connection target.

In an SSH window, the forward command uses the same host order, adding `-p <port>` when the SSH
port differs from 22. Remote windows and browsers that receive a browser address show it with Copy
in the second step instead of referring to a local address row.
