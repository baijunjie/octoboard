> Severity: Major

# A multi-line first task may not start an agent launched through a batch shim on Windows

## Symptom

On Windows, an agent whose launch runs through a `.cmd` or `.bat` shim may fail to start when its first task holds a
line break, which every scheduled task with a script hands it.

## Reproduction steps

1. On Windows, install the GitHub Copilot CLI from npm, so that `copilot` on the `PATH` is the npm `copilot.cmd` shim.
2. In Octoboard, create a project scheduled task whose agent is Copilot, with any prompt and an inline script
   `Write-Output hello` whose condition is Always.
3. Choose Run now.
4. Open the task's Run history and look at the run's outcome.

## Expected vs. actual

- Expected: the run starts its session and the session is handed the prompt followed by the script's result block
  (`docs/product/scheduled-tasks.md`, "The script step"; `docs/product/launching-agents.md`, "The first task").
- Actual: Unknown — not run. From the code, the launch is expected to fail to spawn and the run to be recorded as
  failed.

## Environment

Windows; GitHub Copilot CLI installed through npm. Any agent whose Windows launch resolves to a batch file is in the same
position.

## Scope of impact

Users on Windows running such an agent: every scheduled task with a script, and any session whose opening task has more
than one line. Workaround: install the agent in a form whose executable is a program, not a batch shim, or keep the
opening task on one line (impossible for a task with a script).

## Leads

- Verified: `platform/term/windows.rs` `push_batch_arg` refuses any argument holding a line break ("a batch file's
  argument holds a NUL or a line break"), and a batch file is started through `cmd.exe`, whose command line is limited
  to 8191 characters.
- Verified: `adapter::fits_command_line` measures a first task by the C runtime's quoting (`platform::term`
  `argument_length`), not by the batch rules, so a multi-line first task that fits that budget stays on the command
  line.
- Inferred: Copilot's npm install launches through `copilot.cmd` on Windows; not confirmed. Codex already sends its
  task as the first message when it runs through its shim, and Qwen avoids the shim by running Node on its entry point.

## Acceptance criteria

- [ ] On Windows, a session of an agent launched through a batch shim starts with a multi-line first task, the task
      reaching it whole.
- [ ] On Windows, a scheduled task with a script run with such an agent starts its session and hands it the result
      block.
- [ ] A first task that would exceed `cmd.exe`'s command-line limit for such a launch still reaches the session whole.
