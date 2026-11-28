> Severity: Major

# A launch whose other arguments hold a line break may not start through a batch shim on Windows

## Symptom

On Windows, an agent whose launch runs through a `.cmd` or `.bat` shim may fail to start when Octoboard's own launch
arguments (not the first task) hold a line break or exceed `cmd.exe`'s command-line limit, as Claude Code's role text
does.

## Reproduction steps

1. On Windows, with Claude Code installed, create a folder holding a `claude.cmd` whose only line is
   `@"<full path of the installed claude.exe>" %*`, and put that folder first on the user's `PATH`, so that the
   `claude` found on the `PATH` is a batch shim (as a package manager's shim would be).
2. Restart Octoboard so that its launch environment picks up the new `PATH`.
3. Open a project session of Claude Code, with or without a first task.
4. Look at whether the session starts, and at the notice shown for it.

## Expected vs. actual

- Expected: the session starts, with Octoboard's additions or, where they cannot be carried, plain with the standing
  notice that says why (`docs/product/launching-without-octoboards-additions.md`: "A session always starts as its
  agent's CLI would in a plain terminal, whatever Octoboard can or cannot add to it", and "What refuses a launch" does
  not list this case).
- Actual: Unknown — not run. From the code, the spawn is expected to fail with "a batch file's argument holds a NUL or
  a line break" and the session not to start.

## Environment

Windows; any agent whose resolved launch program is a `.cmd` or `.bat` file and whose launch with Octoboard's additions
passes text with a line break, or a command longer than `cmd.exe` takes, on its command line.

## Scope of impact

Users on Windows whose agent CLI is reached through a batch shim. Workaround: put the agent's own executable, not a
shim, first on the `PATH`.

## Leads

- Verified: `apps/daemon/src/platform/term/windows.rs` `push_batch_arg` refuses any argument holding a line break, and
  a batch file is started through `cmd.exe`, whose command line is limited to 8191 characters.
- Verified: Claude Code's launch with Octoboard's additions passes its role text with `--append-system-prompt`, and
  that text holds line breaks (`apps/daemon/src/adapter/claude/mod.rs`, the `plan` that builds the role).
- Verified: a first task is no longer put on a script shim's command line (`adapter::place_first_task` with
  `LaunchSpec::script_launcher`); the other arguments are not measured against the batch rules or `cmd.exe`'s limit.
- Inferred: whether a failed spawn of the launch with additions falls back to the plain launch is not known; Claude
  Code's provider declares no native program to start in place of a shim (Codex's does, so Codex is not affected).
  Which other providers' launches through a shim pass such text is not checked.

## Acceptance criteria

- [ ] On Windows, a Claude Code session whose `claude` on the `PATH` is a batch shim starts, as the expected line
      above states.
- [ ] On Windows, a launch through a batch shim whose arguments would exceed `cmd.exe`'s command-line limit still
      starts the session, as the expected line above states.
