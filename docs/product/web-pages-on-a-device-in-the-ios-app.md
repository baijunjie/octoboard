# Web pages on a device in the iOS app

A program on a device — an agent serving a video, a development server — gives its page an address on that machine's
own loopback, such as `http://localhost:3000/`, which on the phone would lead to the phone itself. **The iOS app opens
such an address in a browser inside the app over the device's current connection, Direct or SSH.**

- **Which addresses**: the ones a remote window forwards, by the same rule (see "Which addresses" under "Loopback
  addresses of the remote machine" in `docs/product/links-and-files-in-a-remote-window.md`), reached on the device's
  `127.0.0.1` or `::1` as described there. It holds for every web link on the device's screens in **Sessions**, its
  panels, sheets and terminals included, and in **Scheduled tasks**; which text of a terminal is a link is in "In the
  iOS app" in `docs/product/terminal-links.md`. Every other web address opens in the system browser.
- **How the page shows**: full screen, in Safari's in-app view, until it is closed.
- **One page at a time**, for the whole app: a second address opened while one is being tried is ignored.

## Opening a page

With **Direct**, the paired device can reach only the computer's own `127.0.0.1` and `::1` through the forward.
The daemon's own port and its active browser port are excluded. The app never switches to SSH to open a link,
even if the device has SSH settings.

The device's port is tried once first, for up to 10 seconds, with a loading notice meanwhile. Where it cannot be
reached, nothing opens and an alert titled that the link could not be opened says why:

- **nothing listens on that port** of the device, naming both;
- **Direct cannot open the address**, including when the computer runs an older daemon without forwarding support
  or the link names an excluded port;
- **the device's SSH server does not allow port forwarding**, with what to do: allow TCP forwarding in that server's
  settings, or open the address on that computer;
- **the connection to the device is down**, with the advice to check the network and the connection. Opening does not
  wait for a reconnection: open the link again once the device is connected;
- **anything else**, the port not answering in time included, as an unexpected error, with **Report issue**.

## The port on the phone

While a page is open, the app listens on the phone's own loopback, `127.0.0.1` and `::1`, never on another interface,
and carries each connection made there to the device's port.

- **Its number** is the device's own port number where that is free on the phone, otherwise one the system gives. iOS
  lets no app listen on a port below 1024, so a page on port 80 or 443 always gets another. With the same number, a
  page that names its own port, in an absolute link or a sign-in's return address, works as it does on the device. Only
  where the number had to change does the browser show another port than the link, and what the page addresses to its
  original port then does not reach it. The rest of the address stays as written, but for `0.0.0.0` and `[::]`, which
  become `localhost`.
- **Closing the browser ends it**: the port is let go and the connections through it are cut. Nothing is kept or listed,
  unlike a remote window's forward, which lasts until it is stopped or its window closes.
- **Other apps on the phone can reach the port** while the page is open, and through it what listens on the device's
  port, as with a forward made with `ssh -L`.
- **Opening the page in Safari from the in-app browser does not keep it working**: that puts this app in the background,
  where iOS suspends it, so the page stops answering.

## While a page is open

- **Locking the app or sending it to the background** pauses Direct forwarding. The page stays open while the app
  reconnects after it is active and unlocked. Revoking the pairing ends the forward.
- **Back from the background**, the app listens again at the same port and the page goes on. Where another app has taken
  the port meanwhile, the browser closes and an alert says so and asks to open the link again. Where listening fails
  for another reason, the browser closes with an alert about an unexpected error.
- **While the device's connection is down and the app is still trying to restore it**, the page stays open and each new
  request waits up to a minute for the connection. Requests already under way when it dropped are cut.
- **Tapping a notification** closes the page and shows the session or task the notification names.
- **Where the connection stops for good**, on a failure the app does not try again by itself, or the device is
  disconnected, the browser closes and an alert says that the connection is down.
- **A server that moves between `127.0.0.1` and `::1`** while its page is open is followed, for an address that names
  neither. With SSH on a Windows device, the page keeps to the one that answered first. Close the page and open
  the link again.

## Cookies and certificates

- **Cookies are shared between devices**: the in-app browser keeps them by host name, and every device's page is at
  `localhost` or a loopback address, so a page of one device sees the cookies another device's page set there.
- **An `https` page with a self-signed certificate** gets the browser's own certificate warning. The app neither
  suppresses it nor adds to it.
