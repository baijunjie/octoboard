import type { ProviderInfo } from "../protocol";

/** What the daemon serves for OpenCode (`apps/daemon/src/providers/opencode.rs`), for the tests: a preview provider whose plugin runs
 * the hook script, whose permission prompts and questions are answered from Octoboard, which takes images
 * and slash commands in a message, confirms a delivery by the prompt it reports, and ends its command groups
 * when it exits; with the Go plan's three quota windows (a model's own: session, weekly and monthly), a login flow, and settings for approval, Claude compatibility and the models of Claude's agents. The gallery
 * and the fixture daemon do not serve it until it is released (`fixtures/fixtureProviders.ts`). */
export const served: ProviderInfo = {
  id: "opencode",
  label: "OpenCode",
  short_name: "OpenCode",
  install_url: "https://opencode.ai",
  default_config_dir: ".local/share/opencode",
  detection_markers: [".opencode", "opencode.json", "opencode.jsonc", "AGENTS.md"],
  capabilities: {
    preallocates_session_id: false,
    hook_script: true,
    status_line: false,
    reset_credits: false,
    native_app_scheme: null,
    per_session_trust: false,
    config_sharing: false,
    owned_accounts: false,
    login_flow: true,
    mcp_inventory: true,
    ends_command_groups_on_exit: true,
    interactions: { permission: true, question: true },
    message_images: true,
    slash_commands: true,
    skill_mention: null,
    extensions: { skills: "native", plugin_mcp_servers: "native", plugin_agents: "unsupported", plugin_commands: "unsupported", plugins: "unsupported" },
    overrides_account_mcp_servers: true,
    connector_cwd: false,
    delivery: { confirms_by_reported_prompt: true, holds_report_for_completion_notice: false, resume_instruction_as_launch_prompt: false },
  },
  quota_windows: { kinds: ["session_model", "weekly_model", "monthly_model"], session_window: "five_hour", weekly_all_models: false },
  model_display: { family_version: false, id_prefix: null, aliases: [], retired: [] },
  native_memory: "absent",
  marketplace_format: false,
  settings: [
    {
      id: "approval_mode",
      kind: { type: "choice", choices: [{ value: "ask", confirm: false }, { value: "auto", confirm: true }] },
      exported: true,
      shown_to_agents: false,
      compatibility_with: null,
    },
    { id: "claude_compatibility", kind: { type: "switch", default: "off" }, exported: true, shown_to_agents: true, compatibility_with: "claude" },
    ...["haiku", "sonnet", "opus", "fable"].map((tier) => ({
      id: `agent_model_${tier}`,
      kind: { type: "model_family" as const, choices: ["same_family", "parent"].map((value) => ({ value, confirm: false })), default: "same_family" },
      exported: true,
      shown_to_agents: false,
      compatibility_with: null,
    })),
  ],
};
