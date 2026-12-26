# Supported agents

Which agents an Octoboard build supports, how the window names and marks each one, and what becomes of stored data
that names an agent the running build does not support. Which of the supported agents the user has added, and so which
ones the window offers, is in "Added agents" in `docs/product/agent-accounts.md`; how each one is launched is in
`docs/product/launching-agents.md`.

## The agents and their order

Octoboard supports eight agents, each known by an id that names it wherever an agent is named in data — the daemon's
protocol, a configuration document, a session's tools:

| Agent | Id |
|---|---|
| Claude Code | `claude` |
| Codex | `codex` |
| Grok Build | `grok` |
| Antigravity CLI | `antigravity` |
| GitHub Copilot CLI | `copilot` |
| OpenCode | `opencode` |
| Qwen Code | `qwen` |
| Pi | `pi` |

The daemon decides which agents are supported and serves them to every window in a fixed order, the order above. The
window lists them in the order the daemon serves them wherever it lists the supported agents, and a value given per agent, such as a workspace's
account for each agent, holds one entry for each of them. The first agent served, Claude Code, is the one a control
opens on when nothing else chooses one. A request from a window or a program naming any other agent id is refused as
an unreadable request (`unreadable_request`).

## How an agent is named and marked

Each of the eight agents has its own name and mark. A provider's presentation is registered with its name, mark
and brand colour where it has one. The window can also list and use an agent with no registered presentation.
It uses the name the daemon gives it, the short name in places such as the menu bar menu, and a generic, neutral
mark in the text colour.

## Data of an agent this build does not support

The database may name an agent the running build does not support — data written by a build that supported another
agent. Opening it never fails on that account, and nothing of that agent is deleted:

- **Its accounts and sessions** stay stored and are left out of everything the window shows and every session's tools
  read: they are not listed, counted or offered anywhere.
- **A workspace's or project's values for that agent** — the workspace's account and the project's account for it
  (including a project's choice of the agent's default account against its workspace), and the model and reasoning
  effort for its hub and project sessions — stay stored, are left out the same way, and survive later edits of the
  workspace or project.
- **A workspace's or project's default agent** naming that agent reads as Claude Code, the first agent served, and the
  workspace or project is shown as usual, not hidden. A workspace's default agent for project sessions naming that agent
  reads as unset, following the default agent for hub sessions. Either stays stored through a later edit of the
  workspace or project that leaves it reading so — Claude Code, or unset — and is replaced once another agent is chosen
  for it.
- **The application settings' entries for that agent** — its place on the list of added agents, its account order, its
  default account's name, whether its default account is turned off, its tags and its provider settings — are ignored,
  and kept through later changes to those settings.

A configuration export carries none of what is left out (see "The configuration document" in
`docs/product/configuration-export-and-import.md`). What is left out comes back, unchanged, when a build that supports
the agent opens the database again.
