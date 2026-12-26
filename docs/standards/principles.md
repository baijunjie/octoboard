# General principles

The principles every convention document builds on. A case no convention writes down is judged by these; each document
opens with its own domain principles and states only the rules these do not already settle.

- **P1 Follow the surrounding code.** Naming, structure, comment density and error handling follow the habit of the
  code around the change, and a change clears out the dead code and stale comments it leaves behind: code that reads as
  one hand is cheaper to read and review.
- **P2 Reuse before writing.** Go through the shared entry point or component the structure doc lists for the job;
  where it cannot hold the case, extend it with a parameter or a kind, never a second implementation, and a missing
  one is added to the structure doc's list in the same change: two implementations drift apart.
- **P3 One source per fact.** A value is defined once and everything else derives from it; a copy another toolchain
  forces is pinned to its source by a check (a parity test, a case table or a typed record), so the copies cannot drift.
- **P4 Complete the set in the same change.** Whatever enumerates a kind of thing gets the new member in the change
  that adds it (a setting: its MCP tools, configuration export, search index and field versions; a code: its UI record
  and words; an account refusal reason: every picker; a region: F6): a member missed in one list is a silent gap.
- **P5 Agent differences live in the provider.** Generic code never branches on which agent it is
  ([provider-neutral core](provider-neutral-core.md)).
- **P6 Unknown is not "no".** An unrecognised value, an unreadable file or an unresolvable path takes the safe reading:
  it destroys nothing, offers nothing and counts nothing, since a guess can do damage a refusal cannot.
- **P7 Facts about outside programs come from real runs.** What an agent CLI, git, a daemon or WKWebView does is taken
  from a capture or a run against the real thing, never from memory or documentation alone.
- **P8 A failing check is fixed at its cause.** A check is never bypassed, loosened or retried until it passes; the
  failure is traced to what made it fail.
- **P9 Leave the user's own system as it was.** What Octoboard gives an agent (hooks, its MCP server, the role text,
  settings) reaches it per launch, through an argument, an environment variable or a file in Octoboard's own
  directories, never by editing a file the user or an agent keeps. The application never drives an agent into a write
  the user did not agree to in the window (a background CLI run that changes its configuration, a confirmation answered
  for the user; the trust confirmation of a workspace's own directory is Octoboard's to answer); what an agent writes for
  itself is the agent's, and work inside a project the user added is development work, outside this rule. Nothing
  relies on an uninstall hook: once the application is deleted, only static files in its own directories may remain.
  The application's own writes outside its own directories are forbidden unless registered as an exception, which the
  product owner approves one by one and `scripts/verify/registered-writes.mjs` (part of `pnpm verify`) enforces. An
  exception is all of:
  - needed by a capability that cannot be had without it;
  - agreed to by the user in the window, which says what is changed and where (a mention in the docs is not agreement);
  - undone when the feature is turned off, except where undoing would lose the user's data;
  - visible in the application, which lists the exceptions in effect and has one action that clears them all, for the
    moment before an uninstall and nothing else (one is undone at its own feature's switch, never there), restoring
    only what exists for Octoboard alone;
  - listed in `docs/product/launching-agents.md`, "What Octoboard never modifies".
- **P10 Terminal first.** A session always starts and runs as its agent's CLI would in a plain terminal: no list of CLI
  versions gates it, and each Octoboard enhancement (records, status, hooks, quota, title) detects at runtime whether
  it can work and degrades on its own, the user told by a non-blocking notice in the terminal area.
- **P11 OS differences sit in per-OS modules behind one surface, and shared code branches on what the host declares
  (`HostFacts` and its `os`, `TermFacts`, capabilities), never on a probe of its own (`navigator`, the user agent, an OS
  `cfg` outside the per-OS module).** A probe in shared code is a second, hidden description of the platform, and a
  needed one means the surface is wrong.
