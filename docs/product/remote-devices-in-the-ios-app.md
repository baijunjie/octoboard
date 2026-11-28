# Remote devices in the iOS app

The iOS app reaches daemons only over SSH, as the desktop application reaches its remote daemons (see
`docs/product/remote-daemons.md`). The daemons the user has saved in the app are its **devices**: each is a saved
remote daemon with the same fields as the desktop application's — a name, the SSH host, port and user, the host key
fingerprint pinned for it and the path of `octoboardd` where it is not found by itself — and what the app knows of its
own key there (see "This app's key" below). They are the app's own, kept in the app's data on the phone; no daemon holds
them and no configuration export carries them. Any number of devices can be connected at once, each independently of
the others.

The app signs in with the remote user's **password**, asked for at a connection that needs it, or with **this app's
key** once it has been added (see below). There is no key file to choose. The password is never stored: it is kept in
memory for the reconnections of that device's connection, and dropped when the user disconnects it, or when the server
refuses it. A server that accepts only keyboard-interactive sign-in cannot be signed in to; the failure says so.

## The device list

The list of devices is titled **Remote devices**, as the desktop application's page is (see
`docs/product/remote-devices-page.md`). Each row shows the device's name, its `user@host` and where its connection
stands, and connects, disconnects or tries again; a row is swiped to edit or remove the device. Removing a device asks
first; where this app's key is added for it, the confirmation says that the key is removed from the server and its
private key from the app.

The list also holds **Clean up before uninstalling**, reached without connecting to any daemon (see "Clean up before
uninstalling" below).

## Connecting again

A connection that drops, or an attempt that fails for a reason waiting may mend (the server not answering, say), is
tried again by itself after pauses that grow between failed attempts — 1 second, then 2, 4, 8 and 16, up to
**30 seconds** — and the count starts over once a connection has carried the daemon's state. These attempts ask
nothing.

**A refusal** — the server refuses the sign-in, shows a host key other than the one pinned, or the daemon refuses the
key it published for connecting — is tried again by itself only after **5 minutes**, so that a password the server
refuses is not sent again and again. Meanwhile the device's row and its connection banner name the refusal and offer
**Try again**, which connects at once and asks again what the connection needs, a password included. A failure that
waiting does not mend stops the connection, and the row offers Connect.

## This app's key

**The app can sign in to a device with a key of its own**, so that later connections ask for no password. It is added
to the device's host only where the user agrees to it, and taken back from the host and from the app when the user
turns it off, removes the device or changes its host, port or user. Adding and taking out this key's line is the only
change the app makes to a host's files.

- The key is an Ed25519 key pair made for that device. The private key is kept in the app's keychain, readable only on
  this phone while it is unlocked, and never synced; only the public key is sent.
- Its line is the public key, marked `Octoboard on <the phone's name>`, in the remote user's authorized keys, the same
  file the desktop application's key goes in (see "Device keys" in `docs/product/remote-daemons.md`), and added and
  taken out by the same rules: the line is appended only where it is not there, every other line is kept as it was, and
  a host that does not accept a key that was just added has it taken out again.

A device's key is **added**, **not added but asked for at the next connection** (what a new device starts as, and what
turning the key on leads to), or **off** (the user said no when asked, or turned it off).

### Asking before the key is added

After a sign-in with the password, once the daemon has been reached, a connection the user asked for asks about a key
that is neither added nor off: **Add this app's key** names the device and says that one line, this app's public key
with its mark, is written to the named file for that user on that host and nothing else in the file changes; that
later connections sign in with it without asking for a password; that the private key is kept in the app's keychain
and that removing the device or turning its key off removes the line and the private key; and that without it
connections keep signing in as they do, the question is not asked again, and the key can be turned on later when the
device is edited.

- **Add key** adds the key; the device signs in with it from then on, once a sign-in with it has been accepted.
- **Do not add**, or dismissing the question, adds nothing; the answer is remembered with the device, whose key is off
  from then on. Where the app still holds a key for it (one the host stopped accepting, say), that key's line is taken
  out of the host over the same connection.
- **A question left unanswered** — the device disconnected, or its host, port or user changed while it was open — is
  remembered as nothing, and the next connection the user asks for asks again.
- Reconnections and attempts the app makes by itself ask nothing about the key and add none. A host that cannot say
  which file its keys are in is not asked about; the next connection asks again.
- A key the host no longer accepts makes a connection the user asked for ask for the password, after which the key is
  asked about again as at a first connection; an attempt the app makes by itself takes it as a refusal (see
  "Connecting again" above).

### The key in the device's form

Editing a saved device shows **This app's key** with a switch and a line saying the key's state: that it is added for
`user@host` and connections sign in with it, that it is not added yet and the next connection asks before adding it,
or, while off, that turning it on makes the next connection ask. The switch is unavailable while the key is being
turned off.

- **Off, where the key is added**, asks first, saying that the key's line is taken out of the server's authorized keys,
  its private key removed from the app, and later connections ask for the password. The key is then taken back (see
  "Taking the key back" below) and the device kept, signing in with the password from then on.
- **Off, where nothing is added**, changes nothing on the host; the answer is only remembered.
- **On** adds nothing by itself; the next connection asks before adding the key.
- **A change of host, port or user** while the key is added warns before the save that the key does not move to the new
  address and that saving removes it from the old host, and that the next connection asks before adding it at the new
  address. Saving disconnects the device first, takes the key back from the old host, and connects again at the new
  address where the device was connected.

### Taking the key back

The key is taken back when the device is removed, when its key is turned off, and when its host, port or user changes.
Taking it back signs in to the host with the key itself, as pinned, takes out exactly the line that carries this key,
and then removes the private key from the keychain.

- **A host that cannot be reached, refuses the key, or whose file does not hold the line** does not hold up the
  removal, the change or the switch, and the private key is removed all the same. An alert then says that this app's
  key could not be removed from the host, so the line with its mark may still be in the user's authorized keys there,
  in the named file where the app knows it, for the user to delete on the server; it adds that the private key was
  removed from the app where it was. What the host said follows.
- **A rewrite of the host's file cut short** is told instead, in an alert saying that the user's authorized keys may be
  incomplete and naming the copy of their earlier content the server keeps, to restore the file from.
- **A keychain that does not remove the private key** is told too, naming whom the key was kept for, with what the
  keychain said; where the line stays as well, one alert tells both.
- **A private key kept for a device that no longer signs in with it** (one whose line may still be on the host, see
  below) is taken back the same way where the host's key is pinned: a host that refuses the key holds no line of it in
  effect, and the private key is removed; a host the key signs in to but whose file does not hold its line has the line
  somewhere the app does not look, which is told as a line that may still be there, and the private key is removed too;
  where the line could not be taken out for any other reason (a host that cannot be reached, say), the private key is
  kept, so that a later take-back can still sign in with it, and the alert and the clean-up's result add that the app
  keeps the private key for that, and that deleting the device removes it. Without a pinned host key the private key is
  removed at once.

**A key change, once it has started on the host, finishes there** even if the device disconnects or is pointed
elsewhere meanwhile: the line being added is then taken out again, and the device is not recorded as signing in with
the key. A private key made for an add is removed only once its line is known to be gone; while the line may still be
on the host, the private key stays, for the next add to reuse and for the clean-up before uninstalling to sign in with.
The same holds for the key taken back after the user said no to it.

## Clean up before uninstalling

The iOS app has its own clean-up before uninstalling, for what it adds outside itself: its key's lines on the devices'
hosts, and the private keys its keychain holds. It acts only on what this app itself left — never on any daemon's own
items, which are each daemon's machine's to clean up (see `docs/product/clean-up-before-uninstalling.md`) — and it is
done on the phone the app is about to be deleted from. It is reached from the device list, with no connection needed. A
daemon's Settings › Cleanup in the app shows only one sentence, that this app's clean-up is done from the Remote
devices list on the device the app is on, with no status and no action.

**It can be undone.** The saved devices are kept: each key is only turned off, and turning **This app's key** on again
in a device's settings has its next connection offer to add the key again.

Its screen says what the clean-up removes and, under that, how many items are in effect, that there is nothing to
remove, or that not everything in effect could be read. It is read each time it is shown and again after every
clean-up. Its one action, **Remove all**, is unavailable until the first read has answered and while nothing is in
effect.

### The items

Each item is shown as **This app's key**, with the `user@host` it signs in as where its device is saved, and marked
**Private key only** where only the private key is left:

- **A saved device whose key is added**: the line on its host and the private key.
- **A saved device that no longer signs in with its key** while the keychain still holds the private key (a take-back or
  an add that could not tell whether its line is gone): the private key only.
- **A private key the keychain holds for a device no longer saved**: the private key only, with no `user@host`.

A device whose key is being turned off is left out; its own take-back says what becomes of it.

**What could not be read is reported, never guessed at.** A saved device the keychain would not answer about is
reported as unread, and Remove all still tries to remove its private key. Where the list of saved devices could not be
read when the app started, the clean-up says so and takes no private key for a device no longer saved, since every key
the keychain holds may then belong to a saved device.

### Remove all

**It asks first.** As the confirmation opens everything is read again; where nothing is in effect and everything was
read, it closes without removing anything. It holds, from top to bottom: one sentence on what it removes; where
something could not be read, an alert saying so, that Remove all still tries to remove it, with what was said behind
Details and **Try again**, which reads again; the count of the items, opening their list; that the app's own data and
the saved devices stay and how a key is added again; and the field the word for "remove" in the current language is
typed into before the confirm button is enabled.

Once confirmed, every item is acted on side by side, so a host that does not answer holds up no other:

- **an added key is taken back** and its device's key turned off as soon as its host answers, unless the device was
  pointed at another host, port or user meanwhile;
- **a private key kept for a saved device** is taken back as "Taking the key back" above says: used first to sign in
  and take out a line that may still be on the host;
- **a private key of a device no longer saved** is removed from the keychain, with no host spoken to.

### The result

The result takes the confirmation's place, with **Close**. It holds a summary marked by its outcome (everything removed,
or how many items could not be removed and how many were); each item not removed, marked as such, with one sentence for
each part that stays — the line possibly left on the server, the server's authorized keys possibly incomplete, the
private key the keychain kept — and a Details disclosure worded as the take-back's alerts above; the removed items'
count, opening their list, each marked removed; and that the saved devices stay and how a key is added again.
