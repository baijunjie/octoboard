import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { ModelDisplay, ProviderInfo, SettingDescriptor } from "../protocol";
import { BUILT_IN_SERVED } from "../providers/servedFixtures";
import { FIXTURE_PROVIDERS } from "./fixtureProviders";

// The fixture daemon serves a hand-written copy of what the daemon's registry describes of each provider, so a
// descriptor that changes there would otherwise leave every scenario showing the old install link, window names or
// settings. This reads each provider's descriptor out of `apps/daemon/src/providers/<id>.rs` by its shape (rustfmt's
// four-space fields) and holds the copy to it; a field it cannot find fails the test rather than passing it.
const PROVIDERS = new URL("../../../../apps/daemon/src/providers/", pathToFileURL(`${import.meta.dirname}/`));

function read(file: string): string {
  return readFileSync(new URL(file, PROVIDERS), "utf8").replace(/^\s*\/\/.*$/gm, "");
}

function required(source: string, pattern: RegExp, what: string): string {
  const found = pattern.exec(source)?.[1];
  if (found === undefined) throw new Error(`The descriptor has no ${what}`);
  return found;
}

/** The text between `start` and the first `end` after it, the descriptor's field of that name. */
function between(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error(`The descriptor has no ${start}`);
  return source.slice(from + start.length, to);
}

const snake = (name: string) => name.replace(/(?<!^)([A-Z])/g, "_$1").toLowerCase();

// The interaction kinds a descriptor declares by its `InteractionKinds` constant.
function kinds(constant: string): ProviderInfo["capabilities"]["interactions"] {
  if (constant !== "ALL" && constant !== "NONE") throw new Error(`unknown InteractionKinds::${constant}`);
  return { permission: constant === "ALL", question: constant === "ALL" };
}

// How a descriptor names a skill: its `SkillMention`, or none.
function skillMention(body: string): ProviderInfo["capabilities"]["skill_mention"] {
  const declared = required(body, /\bskill_mention: (None|Some\(super::SkillMention \{[^}]*\}\))/, "skill_mention");
  if (declared === "None") return null;
  return { prefix: required(declared, /\bprefix: "([^"]+)"/, "prefix"), anywhere: required(declared, /\banywhere: (true|false)/, "anywhere") === "true" };
}

// What a descriptor declares of its `ExtensionSupport`: a constant, or fields of its own over one.
function extensionsOf(body: string): ProviderInfo["capabilities"]["extensions"] {
  const declared = required(body, /\bextensions: (super::ExtensionSupport::[A-Z_]+|super::ExtensionSupport \{[^}]*\})/, "extensions");
  const own = [...declared.matchAll(/\b(\w+): super::ExtensionDelivery::(\w+)/g)].map(([, field, delivery]) => [field, delivery!.toLowerCase()]);
  return { ...extensionSupport(required(declared, /ExtensionSupport::([A-Z_]+)/, "extensions")), ...Object.fromEntries(own) };
}

// An `ExtensionSupport` constant.
function extensionSupport(constant: string): ProviderInfo["capabilities"]["extensions"] {
  if (constant === "FALLBACK") return { skills: "fallback", plugin_mcp_servers: "native", plugin_agents: "unsupported", plugin_commands: "unsupported", plugins: "unsupported" };
  if (constant === "NATIVE_SKILLS") return { skills: "native", plugin_mcp_servers: "native", plugin_agents: "unsupported", plugin_commands: "unsupported", plugins: "unsupported" };
  if (constant === "NATIVE") return { skills: "native", plugin_mcp_servers: "native", plugin_agents: "native", plugin_commands: "native", plugins: "native" };
  if (constant === "NONE") return { skills: "unsupported", plugin_mcp_servers: "unsupported", plugin_agents: "unsupported", plugin_commands: "unsupported", plugins: "unsupported" };
  throw new Error(`unknown ExtensionSupport::${constant}`);
}

function capabilitiesOf(source: string): ProviderInfo["capabilities"] {
  const body = between(source, "capabilities: Capabilities {", "quota_windows:");
  const flag = (name: string) => required(body, new RegExp(`\\b${name}: (true|false)`), name) === "true";
  return {
    preallocates_session_id: flag("preallocates_session_id"),
    hook_script: flag("hook_script"),
    status_line: flag("status_line"),
    reset_credits: flag("reset_credits"),
    native_app_scheme: required(body, /\bnative_app_scheme: (Some\("[a-z]+"\)|None)/, "native_app_scheme").replace(/^Some\("([a-z]+)"\)$/, "$1").replace(/^None$/, "") || null,
    per_session_trust: flag("per_session_trust"),
    config_sharing: flag("config_sharing"),
    owned_accounts: flag("owned_accounts"),
    login_flow: flag("login_flow"),
    mcp_inventory: flag("mcp_inventory"),
    ends_command_groups_on_exit: flag("ends_command_groups_on_exit"),
    interactions: kinds(required(body, /\binteractions: InteractionKinds::([A-Z]+)/, "interactions")),
    message_images: flag("message_images"),
    slash_commands: flag("slash_commands"),
    skill_mention: skillMention(body),
    extensions: extensionsOf(body),
    overrides_account_mcp_servers: flag("overrides_account_mcp_servers"),
    connector_cwd: flag("connector_cwd"),
    delivery: {
      confirms_by_reported_prompt: flag("confirms_by_reported_prompt"),
      holds_report_for_completion_notice: flag("holds_report_for_completion_notice"),
      resume_instruction_as_launch_prompt: flag("resume_instruction_as_launch_prompt"),
    },
  };
}

function quotaWindowsOf(source: string): ProviderInfo["quota_windows"] {
  const body = between(source, "quota_windows: QuotaWindowNaming {", "model_display:");
  const creditPeriod = body.match(/credit_period: Some\(CreditPeriodName::(\w+)\)/)?.[1];
  return {
    kinds: [...between(body, "kinds:", "session_window:").matchAll(/QuotaWindowKind::(\w+)/g)].map(([, kind]) => snake(kind)) as ProviderInfo["quota_windows"]["kinds"],
    session_window: snake(required(body, /session_window: SessionWindowName::(\w+)/, "session window")) as ProviderInfo["quota_windows"]["session_window"],
    weekly_all_models: required(body, /weekly_all_models: (true|false)/, "weekly_all_models") === "true",
    ...(creditPeriod ? { credit_period: snake(creditPeriod) as ProviderInfo["quota_windows"]["credit_period"] } : {}),
  };
}

function modelDisplayOf(source: string): ModelDisplay {
  const body = between(source, "model_display:", "compatibility_source:");
  if (body.includes("ModelDisplay::PLAIN")) return { family_version: false, id_prefix: null, aliases: [], retired: [] };
  const words = (field: string) => [...required(body, new RegExp(`${field}: &\\[([^\\]]*)\\]`), field).matchAll(/"([^"]+)"/g)].map(([, word]) => word);
  const prefix = required(body, /id_prefix: (None|Some\("[^"]*"\))/, "id_prefix");
  return {
    family_version: required(body, /family_version: (true|false)/, "family_version") === "true",
    id_prefix: prefix === "None" ? null : prefix.slice(6, -2),
    aliases: words("aliases"),
    retired: words("retired"),
  };
}

function settingsOf(source: string): SettingDescriptor[] {
  const body = between(source, "settings: &[", "codes:");
  const constant = (name: string) => required(source, new RegExp(`\\bconst ${name}: &str = "([a-z_][a-z_0-9]*)";`), "setting id");
  // A setting made by the function the providers share (`agent_model_setting`) comes after the ones written out.
  const made = [...body.matchAll(/^ {8}agent_model_setting\((\w+), AGENT_MODEL_CHOICES, "(\w+)"\),$/gm)].map(([, id, chosen]): SettingDescriptor => {
    const values = [...between(source, "const AGENT_MODEL_CHOICES", "];").matchAll(/agent_model_choice\((?:"(\w+)"|AGENT_MODEL_PARENT)\)/g)];
    return {
      id: constant(id!),
      kind: { type: "choice", choices: values.map(([, value]) => ({ value: value ?? "parent", confirm: false })), default: chosen! },
      exported: true,
      shown_to_agents: false,
      compatibility_with: null,
    };
  });
  // OpenCode's settings of a family of models, made by a function of its module.
  const families = [...body.matchAll(/^ {8}claude_agent_model\((\w+)\),$/gm)].map(([, id]): SettingDescriptor => ({
    id: constant(id!),
    kind: { type: "model_family", choices: [constant("AGENT_MODEL_SAME_FAMILY"), "parent"].map((value) => ({ value, confirm: false })), default: constant("AGENT_MODEL_SAME_FAMILY") },
    exported: true,
    shown_to_agents: false,
    compatibility_with: null,
  }));
  return [...body.split("SettingDescriptor {").slice(1).map((setting): SettingDescriptor => {
    const compatibility = required(setting, /compatibility_with: (None|Some\("[^"]*"\))/, "compatibility_with");
    const kind: SettingDescriptor["kind"] = setting.includes("SettingKind::Choice")
      ? { type: "choice", choices: [...setting.matchAll(/value: "([^"]+)",\s*confirm: (true|false)/g)].map(([, value, confirm]) => ({ value, confirm: confirm === "true" })) }
      : { type: "switch", default: switchDefault(required(setting, /default: SwitchDefault::(\w+)/, "default")) };
    const id = required(setting, /\bid: ("[a-z_][a-z_0-9]*"|[A-Z][A-Z_0-9]*),/, "setting id");
    return {
      id: id.startsWith('"') ? id.slice(1, -1) : constant(id),
      kind,
      exported: required(setting, /exported: (true|false)/, "exported") === "true",
      shown_to_agents: required(setting, /shown_to_agents: (true|false)/, "shown_to_agents") === "true",
      compatibility_with: compatibility === "None" ? null : compatibility.slice(6, -2),
    };
  }), ...made, ...families];
}

function nativeMemory(variant: string): ProviderInfo["native_memory"] {
  if (variant === "Absent") return "absent";
  if (variant === "Switchable") return "switchable";
  if (variant === "Unswitchable") return "unswitchable";
  throw new Error(`unknown native memory ${variant}`);
}

function switchDefault(rule: string): Extract<SettingDescriptor["kind"], { type: "switch" }>["default"] {
  if (rule === "On") return "on";
  if (rule === "Off") return "off";
  throw new Error(`unknown switch default ${rule}`);
}

it.each(BUILT_IN_SERVED)("serves the daemon descriptor for $id", (served) => {
  const source = read(`${served.id}.rs`);

  expect(served.id).toBe(required(source, /^ {4}id: "([a-z_]+)",$/m, "id"));
  expect(served.label).toBe(required(source, /^ {4}label: "([^"]+)",$/m, "label"));
  expect(served.short_name).toBe(required(source, /^ {4}short_name: "([^"]+)",$/m, "short_name"));
  expect(served.install_url).toBe(required(source, /^ {4}install_url: "([^"]+)",$/m, "install_url"));
  expect(served.default_config_dir).toBe(required(source, /const LAYOUT: AgentLayout = AgentLayout \{[\s\S]*?default_dir: "([^"]+)"/, "default_dir"));

  const body = between(source, "detection: DetectionMarkers {", "instruction_file:");
  const names = (field: string) => [...between(body, `${field}: &[`, "]").matchAll(/"([^"]+)"/g)].map(([, name]) => name);
  expect(served.detection_markers).toEqual([...names("own"), ...names("generic")]);

  expect(served.capabilities).toEqual(capabilitiesOf(source));
  expect(served.quota_windows).toEqual(quotaWindowsOf(source));
  expect(served.model_display).toEqual(modelDisplayOf(source));
  const variant = required(source, /^ {4}native_memory: NativeMemory::(\w+),/m, "native_memory");
  expect(served.native_memory).toBe(nativeMemory(variant));
  expect(served.settings).toEqual(settingsOf(source));
});

/** The released descriptors in registry order, before the test-only provider. */
function daemonRegistry(): string[] {
  const body = between(read("mod.rs"), "const REGISTRY: &[&ProviderDescriptor] = &[", "#[cfg(test)]");
  return [...body.matchAll(/&(\w+)::DESCRIPTOR,/g)].map(([, module]) => module);
}

it("registers and serves every released provider in daemon order", () => {
  const ids = daemonRegistry();
  expect(BUILT_IN_SERVED.map(({ id }) => id)).toEqual(ids);
  expect(FIXTURE_PROVIDERS.map(({ id }) => id)).toEqual(ids);
});

describe("a released provider with no registered served-info fixture", () => {
  afterEach(() => {
    vi.doUnmock("../providers/servedFixtures");
    vi.resetModules();
  });

  it("fails the import of the fixture providers, naming it", async () => {
    vi.resetModules();
    vi.doMock("../providers/servedFixtures", async (importOriginal) => {
      const actual = await importOriginal<typeof import("../providers/servedFixtures")>();
      return { ...actual, BUILT_IN_SERVED: actual.BUILT_IN_SERVED.filter(({ id }) => id !== "codex") };
    });
    await expect(import("./fixtureProviders")).rejects.toThrow(/codex.*no registered served-info fixture/);
  });
});
