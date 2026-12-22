# Codex captures of an exit at start

Measured on Codex 0.167.1 (`codex-cli 0.167.1`, standalone release, macOS arm64) on 2026-11-26, each from the start
of a launch on a 120x40 pseudoterminal with a scratch `CODEX_HOME` and working directory, the terminal's queries
answered and no key typed. Nothing reached a model: no prompt was sent. Each `.bin` is the raw output, to be made plain
text as the early exit makes it (`crate::terminal::plain_text::strip_escapes`). What each one shows is set out in
`docs/agent-cli-reference.md`, "Codex", "What Codex does with an option or a setting it does not take".

- `codex_exit_unknown_option.bin`: `codex --definitely-not-an-option`. Argument parsing refuses it before anything is
  drawn: `error: unexpected argument '--definitely-not-an-option' found`, a tip, the usage, exit status 2. A release
  without an option Octoboard passes (`--dangerously-bypass-hook-trust`, `--remote`) would refuse it the same way.
- `codex_exit_unknown_variant.bin`: `codex -c approvals_reviewer="bogus"`, a value of a setting the release does not
  know. Refused while the configuration loads, before anything is drawn: `Error: unknown variant `bogus`, expected one
  of …` and `in `approvals_reviewer``, exit status 1.
- `codex_exit_unknown_variant_mcp.bin`: the same for `mcp_servers.octoboard.default_tools_approval_mode="bogus"`
  (with `mcp_servers.octoboard.command="true"`), a key under a table: the line names the whole key path.
- `codex_exit_unknown_profile.bin`: `codex -c default_permissions=":bogus"`. Refused only after the terminal took
  bracketed paste and the alternate screen: `Error loading configuration: default_permissions refers to unknown
  built-in profile `:bogus``, exit status 1, still before anything is drawn: an early exit, whose refusal names
  `default_permissions`, so the reduced launch leaves out the permission preset and keeps the hooks.
- `codex_exit_home_missing.bin` (the near-miss): `CODEX_HOME` naming a directory that does not exist (rewritten to
  `/scratch/missing-home`). A fast exit at start, exit status 1, that names no option or setting.

Keys 0.167.1 does not know at all are passed over without a word, the launch going on to draw its screen: an unknown
top-level key, a hook event (`hooks.BogusEvent`), a field of a hook entry or of an MCP server, a `tui.`, `notice.` or
`features.` key, and an unknown terminal title item.

## Codex 0.175.0

Taken the same way on 2026-12-22 (`codex-cli 0.175.0`, macOS arm64). Each override is refused before anything is drawn,
with exit status 1. The first two are what the reduced launch reads as a refusal of the agents, the hooks' as one of the
hooks, and the last two as one of the key they name.

- `codex_exit_refused_agents_setting.bin`: `codex -c 'agents={enabled={config_file="/scratch/a.toml"}}'`, a role named
  as one of the table's settings: `Error: unknown configuration field `agents.enabled.config_file` for -c/--config. Use
  a dedicated flag or set the key in config.toml.`
- `codex_exit_refused_agents_type.bin`: `codex -c 'agents={'`, which Codex reads as text: `Error: invalid type: string
  "{", expected struct AgentsToml` and `in `agents``.
- `codex_exit_refused_hooks_event.bin`: `codex -c 'hooks.Gone=[{hooks=[{type="command",command="true"}]}]'`: `Error:
  unknown configuration field `hooks.Gone` for -c/--config. …`
- `codex_exit_refused_hooks_field.bin`: `codex -c
  'hooks.PreToolUse=[{hooks=[{type="command",command="true",bogus=1}]}]'`: `Error: unknown configuration field
  `hooks.PreToolUse.hooks.bogus` for -c/--config. …`, without the places in the lists.
- `codex_exit_refused_hooks_type.bin`: `codex -c 'hooks.PreToolUse="x"'`: `Error: invalid type: string "x", expected a
  sequence` and `in `hooks``.
- `codex_exit_refused_mcp_field.bin`: `codex -c 'mcp_servers.octoboard.command="true"' -c
  'mcp_servers.octoboard.bogus=1'`: `Error: unknown configuration field `mcp_servers.*.bogus` for -c/--config. …`, with
  `*` for the server's name.
- `codex_exit_refused_title_type.bin`: `codex -c 'tui.terminal_title=5'`: `Error: invalid type: integer `5`, expected a
  sequence` and `in `tui.terminal_title``, the key in full.

Unknown keys at the top level and below `tui`, `notice` and `features` are refused like the first of these, by their
full path. An unknown terminal title item, and an unknown key in `config.toml` itself, are passed over.
