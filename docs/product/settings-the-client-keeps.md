# Settings the client keeps

Some settings are kept by the client for itself, in its own browser storage, rather than by the daemon. The daemon
neither stores nor carries them, they are not among the files under `~/.octoboard` (see
`docs/product/files-octoboard-owns.md`), and no agent can read or change them (see "Who reads and changes what" in
`docs/product/agent-settings-tools.md`). Two machines reaching the same daemon, or a desktop window and a browser tab,
each keep their own, and in the desktop application each window keeps its own (see "One copy per window" below).

## Which settings

In Settings:

- **Theme**, **Accent colour**, **Markdown style**, **Conversation view font size** and **Scroll speed**, in Appearance (see
  `docs/product/appearance.md`, `docs/product/markdown-documents.md`, `docs/product/terminal-font-size.md` and
  `docs/product/terminal-scroll-speed.md`);
- **Sorting** — Sessions, Active projects and Inactive projects — in General (see "Choosing the sort" in
  `docs/product/order-of-projects-and-sessions.md`);
- **Message composer** and its **Send key**, in General (see "Message composer" and "Send key" in
  `docs/product/general-settings.md`);
- the changed **Keyboard shortcuts** (see "Where the shortcuts are kept" in `docs/product/keyboard-shortcuts.md`).

Outside Settings:

- the file viewer's wrap choice and its unified-or-split choice for a diff (see "Wrapping long lines" in
  `docs/product/file-viewer.md` and "What it shows" in `docs/product/project-pane-git-change-viewer.md`);
- the document-or-source choice for a Markdown file (see `docs/product/markdown-documents.md`);
- the image-or-source choice for an SVG, kept apart from the Markdown one (see "An SVG as an image or as its source" in
  `docs/product/file-viewer.md`);
- the project focus mode's switch that lists all of a project's sessions together (see "A project's focus mode" in
  `docs/product/focus-mode.md`).

On desktop and web, the language is the daemon's (see "The language the daemon holds" in
`docs/product/language.md`). Nor are the desktop application's own choices that only its main window offers — Keep
running in the background, Show menu bar icon, and its automatic update check and update channel — which are one for
the whole application. A window's layout — which panes show, their widths, the composer's height, the split of a
content search — is each window's too, by the rule in "One window per daemon" in `docs/product/remote-daemons.md`.

On iOS, choose **Settings > General > Language** or **Settings > Security > App lock**. **Appearance** holds the phone's theme, accent
color, Markdown document style and conversation font size. The phone keeps these values in its app preferences and
applies them across all remote devices.

**App lock** is off by default (see "App lock on iOS" below).

## App lock on iOS

With **App lock** on, opening the app or returning to it from the background asks for Face ID, Touch ID or the device
passcode, as the switch's footer explains in either position. The app locks as it goes to the background; turning the
switch on locks nothing until then. If authentication fails or is cancelled, tap **Unlock** to try again. When device
authentication is unavailable, the footer asks you to set a device passcode, and the app neither locks nor is covered.

**The app's content is also covered whenever the app is not active**: in the app switcher, under the notification center
and under a system prompt, such as Face ID or a permission request. The system's thumbnail of the app shows the cover
too. With App lock off, nothing is covered.

- **Covering does not lock.** Whatever makes the app inactive for a moment covers it and does not lock it. Coming back
  without having gone to the background asks for nothing: the cover goes at once, and focus and typed text are kept. An
  unfinished input-method composition, such as pinyin not yet chosen, is kept as the letters typed.
- **What it shows**: only the lock icon, where the lock screen has it. The app's name and the **Unlock** button appear
  only once the app is locked and in front again, without moving the icon. The cover and the lock screen follow the
  app's own theme, and **Unlock** its accent color. The lock screen scrolls when the largest text does not fit.
- **What it covers**: everything of the app, including sheets, alerts, the in-app browser and an iPad window of any
  size. The on-screen keyboard goes away with the cover up and comes back after it.
- **Beside another app on iPad**, the window is not covered while the other app is in use.
- **VoiceOver** does not announce the cover and does not reach what is under it.

A terminal keeps its size while the app is inactive, so the keyboard going away under the cover does not resize it.

## One copy per window

In the desktop application, **each window keeps its own copy** of every one of these settings, under its daemon: a
change made in a remote daemon's window neither changes the main window's value nor follows it, and the same holds
between two remote windows. Each remote daemon's copy is kept under that daemon's SSH destination, so it is the same
the next time that daemon's window opens (see "One window per daemon" in `docs/product/remote-daemons.md`).

**A remote daemon's window starts from the main window's value.** The first time a window of that daemon reads a
setting, it takes the value the main window has then, once; from then on the two are independent, and a later change
in the main window no longer reaches it. Choosing a setting's default in a remote window keeps the default there,
rather than going back to the main window's value.

**What shares one copy follows changes at once**: the main window and the Windows notification-area flyout, which has
no daemon of its own and shows the local daemon's values (see "The notification-area icon on Windows" in
`docs/product/menu-bar-icon.md`), share the main window's copy, and a browser's tabs open on the same address share
that browser's. A change made in one of them takes effect in the others without a reload.

The menu bar menus of the macOS application are the application's, not a window's: the Settings… item's key is the
main window's binding of Open settings (see "Where the shortcuts show" in `docs/product/keyboard-shortcuts.md`), and
what the menus and the menu bar icon's menu are drawn in is in "Windows, menus and the system" in
`docs/product/appearance.md`.

## Where they are stored

The values are kept in the client's browser storage. A client whose storage has been cleared has every default, and
where storage is unavailable, a change lasts for the current page load only. How a stored value a setting does not
recognise is read is in that setting's own document.

A configuration export carries the Settings ones among them, for the sections chosen, from the window or tab the export
is made from, and an import asked to apply those sections sets them in the window or tab that runs it, and no other
(see "The settings a client holds" in `docs/product/settings-in-a-configuration.md`). The choices made outside Settings
do not travel.
