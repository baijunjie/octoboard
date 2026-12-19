// Texts of files that the Skills and plugins scenarios show in the files dialog: the built-in plugin's one skill as it
// ships, and a plugin's long skill, long enough that the dialog's content pane scrolls.

/** `apps/daemon/src/extensions/built_in/orchestration/skills/orchestrate-child-sessions/SKILL.md`, as it ships. */
export const ORCHESTRATE_CHILD_SESSIONS_SKILL = `---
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
- Create the integration branch from the target branch, named after the requirement (\`integration/<short-name>\`,
  say), the way your development rule creates a branch: with its own worktree where the rule uses worktrees. Its
  target branch is the target branch. Octoboard records the branch a local branch was created from as its target
  branch; where the project's own instructions say how to record a branch's target as well, do that too.
- You are responsible for the integration branch for its whole life. Keep it out of \`branches\` when you open or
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
`;

/** The `SKILL.md` of a plugin's skill, long enough to scroll. */
export const WRITE_PRODUCT_DOCS_SKILL = `---
name: write-product-docs
description: Writes the product page for a feature from its code and its tests.
---

# Writing a product page

Use this when a feature has shipped, or is about to, and its page under \`docs/product/\` is missing or out of date.

## 1. Find what the feature does

- Read the code that carries the feature, starting from where a person reaches it (a screen, a command, a setting).
- Read its tests: they say what the author meant to keep true, including the cases that are easy to miss.
- Note every limit, default and refusal. A page that leaves them out sends the reader to the code.
- Do not describe what the code is meant to do from a commit message alone. Where the code and the message differ,
  the code is what ships.

## 2. Choose the page

- One page per feature, named after what a person calls it, not after the module that holds it.
- If the feature is part of a larger one, add a section to that page instead of a page of its own.
- Keep the page index (\`docs/product/README.md\`) in step: one line per page, in the order a newcomer would read them.

## 3. Write it

Open with one sentence that says what the feature is for. Then, in this order:

1. **What a person does.** The steps, in the words the interface uses. Name a button as it is labelled.
2. **What they get.** The result, including what is saved and where.
3. **Limits and refusals.** Each one with the reason, so the reader can tell a bug from a rule.
4. **How it behaves over time.** What happens on restart, when a session is running, when the data is gone.
5. **Related settings.** Only those that change the behaviour above, each with its default.

Write in the present tense and the active voice. Prefer a short sentence to a long one, and a list to a paragraph of
alternatives. Use the product's own names for things and keep one name for one thing throughout the page.

## 4. Check what you wrote

- Read each statement against the code once more. A statement the code does not bear out is removed, not softened.
- Run every command and open every screen the page tells the reader to. If a step does not work as written, the page
  is wrong, or the feature is.
- Check that each link resolves and that each file name exists.
- Read the page as someone who has never seen the feature. Anything that needs a second reading is rewritten.

## 5. Style

- Say what is, not what might be. Leave out "should", "may" and "can" where the behaviour is fixed.
- Give a number its unit and a path its full form the first time it appears.
- Show an example only where the words alone leave the reader guessing; keep it as short as the feature allows.
- A table is for facts that share the same columns. A list of steps is a numbered list.
- Do not repeat a statement that another page owns: link to it.

## 6. Hand it back

Report what the page now says that it did not say before, which statements you removed because the code did not bear
them out, and anything in the feature that looked wrong while you were reading it. Do not fix the feature yourself:
a page that documents a defect as if it were the design is worse than a page that is missing.

## Reference

The page's wording rules live in \`references/style-guide.md\`. Read it before the first page you write in a session, and
again when a reviewer asks for a change of wording.

### Page skeleton

\`\`\`markdown
# Feature name

One sentence on what it is for.

## Using it

1. Open ...
2. Choose ...

## Limits

- ...

## Behaviour over time

- ...
\`\`\`

### Common mistakes

- Describing the interface from memory. Open it and read the labels.
- Documenting every option. Document the ones a person needs to reach the goal, and link to the settings page for the
  rest.
- Writing the page once and never revisiting it. A page is part of the change that alters the feature.
- Leaving a placeholder such as "TODO" or "to be written". Either the page is written or it is not in the index.
- Copying the test names into the page. Tests say what is kept true; the page says what a person can rely on.

### When the feature is not finished

Write only the part that works and say plainly which part is not there yet. Do not describe a plan as if it shipped,
and do not leave the page out because the feature is partial: the reader of a partial feature needs the page most.
`;

/** A small 64 x 64 PNG, the icon of the plugin whose files are shown (`assets/icon.png`): a violet rounded square holding a
 * page, as base64. */
export const PLUGIN_ICON_PNG = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAE3klEQVR42uWbW3MUVRDHz2faz7DlXXMhWXJBBEEYUBPlKhi5BBDU2le/gF/BsnzwCadKXnzeTwCykETUQMQabbt7+sx2xt1kTZ85RWZO1f956/fb3Zlz+nS7iZfuO8qkZIry8n03zXngDkhmKK88cLOSDucXzsFX88xJ5jkP3cJreRYlhyRvv07pu8Mq77yR5wjnkTsqeffNPMckxzmP3XtvDXJCcpIyseYSySnJacrkmnufs+4+kHw4te4aDc8C/id8G+G7CJ5i+gieYWBOMs95CAjOWZQckiA8pg+HVRCcc4TzCI5KEJxzTHKc8xgQusiJPBnC9xE+RfAupj0ufCFgDPgE00N4QHAOgb8A8HCSMrEGieRUnh7CJ7vBL5GAXeBbCJ7OMvi+gYfTlMk1QPgU4Vuj4JemNtxO8B0Ez/YxPGYdEDzDdIbBL5OAHeChBvAchKZ0yvDL0yxg6M8+qxk8JUP4lob/iAQMeeClNYSHJc5GquELAaWnfV3hYZkyvZF4+I9JQOk936s5PCB4z8PnArZvcuoOz0HwNsGfIQFqe9ttCDylS/BnDvzq9N4+bQg8IHxK8GdJgDrY9BsCDwjfPzsQUJzqghxsfvj2KWw9+xss6+d7f/0n9+4+h2++3gwBDwieEfw5L0COtEHgQ6xhAnwCwHPOeQHqPG/+2Vu/+d0EBITfLkCKGeb/fKgVAZ4FnJ9BAaqSY37gVSWgAngg+PMzT5wuY5mf9lUIqAgeCP4CCVA1PPOrLrSACuHhwkBAUcA0v+dDCqgYngVcJAGqemve5MRaAeDhohYgpWvzDi+aADs8C/hkFgWour15extrBYAHgi8EyKWFeW8fU4ARngVcIgHqxsZ8sIm1AsDDJRbwm9PXVeZTXUwBRngg+MskQN3VmY+0o9ZXq0/2lFErADxcHggoLinN5/loAuzwLODTDgpQt7TmYkasFQAeCH6bgBCVnJgCjPAsYMULkPt5cxkr1goADytegGpOMNfwYgswwIuA353uzDAXMGM9BAPAA8F/dhAFqLYUc/U2loAA8EDwIqDoyTGXrmOtAPAs4AoJUA1J5rp9rBUAHq5oAdKNZb60iCnACM8CrpIA1YpmvrGJtQLAw1UtQPrwzNdVe30I7kWAEZ4FXJtDAaoJ0XxXF0tAAHgg+GtzfzjdgWm+qIy1AsADwV8nAar91HxLG2sFgIfrAwFF3635ijqeADM8C1glAarx2Hw/v/Xsn8rh/8TPCAAPq2UBIZoT7n63VbmAn75/HgKeBdyYFwHScp6F6Mz4ESVU8Uugbz4gfEbwLED12/crbksJVcmxwgOC93MBm04PG6QNgaekBH+TBKhJi25D4DGb3ZuFgMGYSbsh8IDgbYK/RQJKMza9BsD3PPytBRGgZmySmsNTEg//OQkYMmCU1hg+1fCFgNJ0VUvGTOoGnyF8S8PfJgEjRss6NYMHhO+U4W8vPHU7zdV1ZMykDt/8UPg7JGCXubqWjJns5/98axT8nUUWMHqoUA0YJTJpsZ9edUn5gVeG/4IEjAHv1IxNW4YNUmk5z14A+Ez29qns8Nr6Pb8TfCFgTHjnx0z8sIFvOffx7ae+CdG3ovmGJN+W4psT/BX1SpH8tsZfWvjStS9g+jKWL2b4I60/2Pjt7bjwX5KAJsNT/gW6fAqojTqnuwAAAABJRU5ErkJggg==";
