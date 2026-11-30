# Verifying the account features built without real accounts

## Problem

Six account features were built from upstream documentation and the agents' own code, because no account of the
needed kind (a paid plan, a subscription, an OAuth sign-in) was available:

| Feature | Built from |
|---|---|
| OpenCode Go plan quota | The documented usage endpoint (opencode.ai docs, "Go", section "Usage") |
| OpenCode sign-in with ChatGPT or GitHub Copilot | OpenCode's bundle, and probes up to the device code |
| GitHub Copilot CLI paid-plan quota, Session and Weekly limits | The CLI's SDK types, and its runtime fed a made-up user |
| Antigravity CLI Pro and Ultra five-hour windows | The CLI binary's output types, and a third-party parser for the window name |
| Qwen Code subscription sign-in | Qwen Code's bundle, and a probe up to the device code |
| Pi sign-in routes beyond xAI | Pi's package source, and probes up to the device code or page |

Each reads an unrecognised shape as unreadable rather than as a wrong number or a refused account, but none has run
against a real account. The code marks every unverified point with a `TODO` naming the milestone below that settles it.

## Plan

Each milestone takes one feature through a real account of the needed kind, compares what the agent really answers
with what the code expects, fixes any difference, and removes that feature's `TODO`s. The milestones are independent:
whichever account becomes available first goes first.

## Key decisions

- **OpenCode Go reads its quota with the user's key, an exception the user approved.** Octoboard otherwise never uses a
  credential nor contacts a service of its own; OpenCode's CLI has no usage command, the endpoint is documented for this
  use, and the key is a plain API key with no refresh. The key goes only to that endpoint and is never stored or logged.
- **OpenCode Go's windows are the plan's own** (`session_model`, `weekly_model`, `monthly_model`, labelled "OpenCode
  Go"), so a used-up Go meter never marks the account used up: OpenCode still works on other keys and free models.
- **An unlimited Copilot budget, and a used-up one with additional paid usage on, show no Plan window**, so Octoboard
  never refuses an account GitHub keeps serving.
- **Antigravity's five-hour window is a model group's own window** (`session_model`), like its weekly one, so one group
  running out never marks the whole account used up.
- **Antigravity's AI credits are not shown** until a paid account shows their shape: they are a balance with no total
  or period, and reading them costs a second CLI run per reading.
- **Sign-in routes are the agents' own OAuth or device sign-ins**; the Log in dialog still takes no API key.

## Milestones

1. [OpenCode Go quota](01-opencode-go-quota.md)
2. [OpenCode sign-in](02-opencode-sign-in.md)
3. [Copilot paid quota](03-copilot-paid-quota.md)
4. [Antigravity paid quota](04-antigravity-paid-quota.md)
5. [Qwen subscription sign-in](05-qwen-subscription-sign-in.md)
6. [Pi sign-in routes](06-pi-sign-in-routes.md)

## Open

- OpenCode 2 keeps credentials in its database: whether a Go key is still found in `auth.json` there, and the v2
  sign-in menus, are unmeasured (the sign-in is tried on v2 the way it is on 1.x).
- The device-code lifetimes of Qwen Code and OpenCode, which may call for a login wait other than the default.
- Pi's browser-redirect routes cannot finish against a remote daemon; whether to add a paste-back fallback.
