# 02 Session order and console badges

> Goal: sessions of one status are ordered by when they entered it, and console avatars carry the desktop's badge.
> Completion criteria: the session order parity cases, including status-entry cases, pass against the desktop's
> `compareSessions`; the sidebar and the console switcher show the desktop's badges, as checked by the app's tests.

## Technical design

- [ ] Per-device tracking of when each session entered its rank, ported from the desktop's `trackRankEntries`. An
  entry is the later of `status_changed_at` and the change the app observed.
- [ ] Within one status, ties break by entry, then start time, then id. A project's top-status tie-break follows the
  desktop.
- [ ] The parity cases gain sessions with stamps and observed entries.
- [ ] Console avatar badge: the hand while any session waits for the user; otherwise the count of unarchived sessions
  (shown as "99+" past 99); otherwise none. The switcher's per-console marks and the "others active" dot follow the
  desktop.

## Notes for the developer

- **Reusable capabilities**: the app's session order and its parity harness against the desktop's order module; the
  device store's console badges.
- **Reference docs**: `docs/product/order-of-projects-and-sessions.md` ("The order within one status"),
  `docs/product/session-statuses.md`, `docs/product/console-switcher.md`.
