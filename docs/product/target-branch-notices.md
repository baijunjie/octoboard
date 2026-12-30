# Target branch notices

When a local target branch moves, Octoboard can tell the agent working on a branch that will merge into it. For
example, if a session is running tests on `topic` and another session advances `main`, the agent working on `topic`
can learn about the change while the tests are still running. This works without changes to the project's scripts
or Git configuration.

## Which changes count

Octoboard follows the **recorded local target** of each branch with a responsible session (see "What the record is"
in `docs/product/branch-responsible-session.md`). It checks the local branches when a session reports a change to
Git refs, when the repository watch detects one, and during project Git checks. This covers changes made in another
worktree or outside Octoboard. Checking for a notice fetches nothing. A change to `origin/main` alone leaves a
local target of `main` unchanged.

The first observation of a target in a repository establishes its current commit silently, including after a daemon
restart. Octoboard groups reports that arrive close together and compares the latest observed commit with the
previous one. Intermediate commits can therefore pass without a separate notice. Repeated observations of the same
commit, a missing target and a branch that already contains the new target commit all produce no notice. If Git
cannot tell whether the branch contains that commit, Octoboard keeps the previous target commit for a later check.

## Who gets the notice

Octoboard sends a notice only to a working agent. It checks the branch record and its current responsible session
again before delivery, so the notice follows a transfer. It skips the notice if the agent is idle, writes are held
(for example at a trust prompt or a usage limit), or messages are already waiting to be written. It does not save a
skipped notice for the next turn.

One message groups the affected branches of that session found in the same check. For each it gives the branch,
its target and the first 12 characters of the previous and current target commit IDs. It asks the agent to check the
refs before merging and consider whether any verification in progress still applies. The agent's CLI may handle the
message during the turn or defer it until the turn ends (see "Messages held until a session can take them" in
`docs/product/message-delivery.md`). The notice itself neither interrupts a command nor changes a branch, and grants
no permission to do either.
