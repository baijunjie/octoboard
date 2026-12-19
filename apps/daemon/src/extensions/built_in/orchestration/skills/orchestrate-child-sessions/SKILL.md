---
name: orchestrate-child-sessions
description: How a session that splits one requirement across several child sessions of its own, each on its own git branch, gathers their work on a temporary integration branch and delivers it into the target branch in one piece. Use when you are about to open child sessions to develop parts of one requirement in parallel, while they deliver, and when wrapping the requirement up. Not for a session working on its own, or a child session, which follows its parent's brief.
---

# Orchestrating child sessions through an integration branch

This applies only while you coordinate child sessions that develop parts of one requirement in parallel on branches of
their own. A session that works alone, or a child session, branches and delivers as its own development rule says and
ignores this skill.

The development rule in your role description says how one session branches and delivers. This skill adds how the work
of several children is gathered: the children deliver into a temporary integration branch, never straight into the
target branch, and you deliver the integration branch once, when every child's work is in. Where the project's own
instructions set out how to use branches or how parallel work is gathered, follow them instead.

## 1. Create the integration branch

- The target branch is the branch the requirement is to land on: the branch you would otherwise have branched from
  yourself, or the one the user or your parent session named.
- Create the integration branch from the target branch, named after the requirement (`integration/<short-name>`,
  say), the way your development rule creates a branch: with its own worktree where the rule uses worktrees. Its
  target branch is the target branch. Octoboard records the branch a local branch was created from as its target
  branch; where the project's own instructions say how to record a branch's target as well, do that too.
- You are responsible for the integration branch for its whole life. Keep it out of `branches` when you open or
  instruct a child: that would move the responsibility for it to the child.

## 2. Brief each child

Each child's development rule tells it to branch from its current branch, unless the user or its parent session names
the branch to start from. So say in every brief:

- the integration branch's name, and that the child creates its own branch from it, with the integration branch as its
  target branch;
- that it delivers into the integration branch only, never into the target branch or any other branch, and never
  pushes its branch or the integration branch or opens a pull request for it;
- whether it merges into the integration branch itself or reports and leaves the merge to you (see below);
- the part of the requirement that is its own, and which parts other children hold, so their changes overlap as
  little as possible.

## 3. Gather the children's work

- A child prepares its branch as its development rule says for delivery (squashing, rebasing onto its target branch),
  so it rebases onto the integration branch as it stands at that moment and resolves conflicts in its own branch.
- Only one branch is merged into the integration branch at a time. Either merge each child's branch yourself when it
  reports it ready, in the worktree of the integration branch, or tell one child at a time to merge its branch there.
- When a merge conflicts, either resolve it yourself while merging, or abort the merge and send it back to the child
  that owns the branch, to rebase onto the integration branch again and report once more. Prefer the child where the
  conflict needs knowledge of its own change.
- Once a child's branch is in, have the child clean its branch and worktree up as its development rule says, or
  archive the child when it has nothing more to do.

## 4. Deliver the integration branch

- When every child's work is in the integration branch, check it as a whole: the project's checks for a delivery, and
  that the parts work together.
- Then deliver the integration branch into the target branch as your development rule says for any branch: squash and
  rebase as it says, and merge, push or open a pull request as the user or your parent session says, else as the rule
  says.
- Remove the integration branch and its worktree as the rule's clean-up says for a delivered branch.
