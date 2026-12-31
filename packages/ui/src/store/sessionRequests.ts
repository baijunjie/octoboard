import type { Agent, ConnectorServer, ConnectorTransport, ConnectorValue, Event, ExtensionKind, ExtensionRule, ExtensionSessionKinds, PluginServerAsked, Schedule, ScheduledTaskLaunch, ScheduledTaskScript, ScriptCondition, SessionKind, SessionRequestAction } from "../protocol";
import { migrationAction } from "../values/projectMigration";
import { isSessionKind } from "../sessions/sessionKind";
import { knownValues } from "../values/knownValue";
import { isKnownScheduleKind } from "../values/scheduleKind";
import { isKnownScriptCondition, isKnownScriptSourceKind } from "../values/scriptCondition";

/** The package kinds a request has wording of its own for. */
const isExtensionKind = knownValues<ExtensionKind>({ skill: true, plugin: true, connector: true });
/** The kinds of a connector's server, its remote transports and its values this client can show. */
const isServerType = knownValues<ConnectorServer["type"]>({ local: true, remote: true });
const isTransport = knownValues<ConnectorTransport>({ streamable_http: true, sse: true });
const isValueKind = knownValues<ConnectorValue["kind"]>({ plain: true, env: true, secret: true });
/** The session kinds a rule may match that this client words. */
const isRuleSessionKinds = knownValues<ExtensionSessionKinds>({ hub: true, project: true, both: true });

/** What approving a `session_request` does, every value this client knows. A request with a value it does not know is
 * not offered, and the daemon's timeout ends the call. */
const isRequestAction = knownValues<SessionRequestAction>({
  start: true, reopen: true, resume: true, resume_record: true, claim_branches: true, migrate_project: true, switch: true, handoff: true,
  create_scheduled_task: true, update_scheduled_task: true, set_scheduled_task_enabled: true, delete_scheduled_task: true, run_scheduled_task: true,
  add_extension_marketplace: true, remove_extension_marketplace: true, install_marketplace_plugin: true, import_extension: true,
  install_extension_update: true, set_extension_auto_update: true, set_extension_enabled: true, delete_extension: true, set_extension_rules: true,
  create_connector: true, update_connector: true, update_plugin_server: true, sign_in_connector: true,
});

/** What every session request says, whatever an approval does. */
interface SessionRequestBase {
  requestId: string;
  /** The requesting session. */
  session: string;
  /** Whether the session asked for would be a hub session or a project session. */
  kind: SessionKind;
  /** The workspace the new session would be in, or the workspace of the session to bring back. */
  workspace: string;
  /** The project the new session would be in, or the project of the session to bring back; null
   * for a hub session. */
  project: string | null;
  /** The agent the new session would run, or the agent of the session to bring back. Without meaning for a
   * scheduled task request, whose own launch settings name the agent. */
  agent: Agent;
  /** The branches an approval would hand to the new session, as wire paths; empty for none. */
  branches: string[];
  /** The text the requesting agent wrote for the request, verbatim, which the dialog shows folded away: the brief of a
   * `start`, the note of a `handoff`, the prompt of a task created or changed. Absent where there is none. */
  prompt?: string;
  requestedAt: number;
}

/** A session's request for a session with no owner, to resume a conversation, to switch or hand
 * off a session it owns, or to create, change, turn on or off, delete or run a scheduled task, waiting for the user's answer. What it carries depends on what an approval
 * does, which `action` tells. */
export type SessionRequest = SessionRequestBase & (
  | { action: "start" }
  | { action: "claim_branches" }
  | { action: "migrate_project"; migration: { source: string; destination: string; check: string } }
  | {
    action: "reopen" | "resume";
    /** The session an approval brings back. */
    target: string;
    /** The session the target reports to; absent when it has none. */
    owner?: string;
    /** The archived owners that come back with the target, topmost first. */
    reopenedOwners: string[];
  }
  | {
    action: "resume_record";
    /** The account that holds the record; null for the agent's default account. */
    account: string | null;
    /** The conversation's id. */
    conversation: string;
  }
  | {
    action: "switch";
    /** The session an approval moves. */
    target: string;
    /** The account the call asked for; null for the agent's default account. */
    account: string | null;
  }
  | {
    action: "handoff";
    /** The session an approval hands off. */
    target: string;
    /** The account the receiving session would run on; null for the agent's default account. */
    account: string | null;
    /** The model and effort the call asked for, absent where it left them out. */
    model?: string | null;
    effort?: string | null;
    compatibility?: Record<string, boolean | null>;
  }
  | {
    action: "create_scheduled_task";
    /** The task's prompt; blank (not carried) for a task whose script's condition is Never. */
    prompt: string;
    /** The whole task as it would be saved: its launch settings (`launch.title` is its name), its schedule and whether it is on. */
    launch: ScheduledTaskLaunch;
    schedule: Schedule;
    enabled: boolean;
    /** Whether the task would archive the sessions its runs start; absent from a daemon that does not say. */
    autoArchive?: boolean;
    /** The catch-up window in hours the task would be saved with; absent from a daemon that does not say. */
    catchUpHours?: number;
    /** The script step the task would be saved with, absent for a task without one. */
    script?: AskedScript;
  }
  | {
    action: "update_scheduled_task";
    task: string;
    /** The new prompt, present only where the call changes it; blank where it clears it. */
    prompt?: string;
    /** The whole new launch settings, present only where the call changes them. */
    launch?: ScheduledTaskLaunch;
    /** The new schedule, present only where the call changes it. */
    schedule?: Schedule;
    /** The new automatic-archiving switch, present only where the call changes it. */
    autoArchive?: boolean;
    /** The new catch-up window in hours, present only where the call changes it. */
    catchUpHours?: number;
    /** The script step as the task would hold it, present only where the call changes it; `null` where it removes it. */
    script?: AskedScript | null;
  }
  | { action: "set_scheduled_task_enabled"; task: string; enabled: boolean }
  | { action: "delete_scheduled_task" | "run_scheduled_task"; task: string }
  | {
    action: "add_extension_marketplace";
    /** The marketplace's source as the call gave it: a folder, a git URL or a GitHub repository. */
    source: string;
    /** The provider whose format the call asked the catalogue to be read in; absent where it is detected. */
    format?: Agent;
  }
  | {
    action: "remove_extension_marketplace";
    /** The marketplace an approval removes, its name (absent where the daemon has none to give) and its source. */
    marketplace: string;
    marketplaceName?: string;
    source?: string;
  }
  | {
    action: "install_marketplace_plugin";
    /** The marketplace the plugin is installed from, and its name. */
    marketplace: string;
    marketplaceName?: string;
    /** The plugin by its name in the catalogue, and the name the catalogue gives it. */
    plugin: string;
    name?: string;
    /** The rules the installed package is given in the same approval: those the call named, else the daemon's default. */
    rules: ExtensionRule[];
  }
  | {
    action: "import_extension";
    /** The folder or zip archive to import, as the call gave it. */
    source: string;
    /** The rules the imported package is given in the same approval: those the call named, else the daemon's default. */
    rules: ExtensionRule[];
  }
  | (AskedPackage & { action: "install_extension_update" | "delete_extension" })
  | (AskedPackage & { action: "set_extension_auto_update"; autoUpdate: boolean })
  | (AskedPackage & { action: "set_extension_enabled"; enabled: boolean; /** The one skill of the plugin it turns on or off; absent for the package. */ skill?: string; /** The one MCP server of the plugin it turns on or off; absent for the package. */ server?: string })
  | (AskedPackage & {
    action: "set_extension_rules";
    /** The rules that would replace the package's, in order; empty leaves it reaching no session. */
    rules: ExtensionRule[];
  })
  | {
    action: "create_connector";
    /** The new connector's name. */
    name: string;
    /** Its description; absent where the call gives none. */
    description?: string;
    /** Its MCP server, each secret only as set or not set. */
    server: ConnectorServer;
    /** The rules it is given in the same approval: those the call named, else the daemon's default. */
    rules: ExtensionRule[];
  }
  | (AskedPackage & {
    action: "update_connector";
    /** The name it is given, where the call renames it. */
    newName?: string;
    /** The description it is given, where the call sets one. */
    description?: string;
    /** Whether the call clears its description. */
    descriptionCleared: boolean;
    /** The MCP server that would replace its own, where the call replaces it. */
    server?: ConnectorServer;
  })
  | (AskedPackage & {
    action: "sign_in_connector";
    server?: string;
  })
  | (AskedPackage & {
    action: "update_plugin_server";
    /** The plugin's MCP server it configures. */
    server: string;
    /** What the call gives the server, each part left out where the call does not change it; each secret only as set or not
     * set. */
    asked: PluginServerAsked;
  })
);

/** What a request about one package of the extension library says of it. */
export interface AskedPackage {
  /** The package's id. */
  extension: string;
  /** Its name; absent where the daemon has none to give. */
  name?: string;
  /** Its kind; absent where the daemon does not say, or names one this client does not word. Not `kind`, which every
   * request has for the session kind. */
  packageKind?: ExtensionKind;
  /** The marketplace it came from, by name, while that marketplace is recorded. */
  marketplaceName?: string;
}

/** A script step a task request carries, of a source kind and a condition this client knows: a request with any other is
 * not offered (`sessionRequestOf`). */
export type AskedScript = Omit<ScheduledTaskScript, "condition"> & { condition: ScriptCondition };

/** Whether `script`, which a request carries (none for a create without one, `null` for an update that removes it), is one
 * this client can show in full: a newer daemon's source kind or condition is not. */
function scriptKnown(script: ScheduledTaskScript | null | undefined): script is AskedScript | null | undefined {
  return !script || (isKnownScriptSourceKind(script.source.kind) && isKnownScriptCondition(script.condition));
}

/** The actions that act on a scheduled task. */
const TASK_ACTIONS = ["create_scheduled_task", "update_scheduled_task", "set_scheduled_task_enabled", "delete_scheduled_task", "run_scheduled_task"] as const satisfies readonly SessionRequestAction[];

/** The actions that change the extension library. */
const EXTENSION_ACTIONS = [
  "add_extension_marketplace", "remove_extension_marketplace", "install_marketplace_plugin", "import_extension",
  "install_extension_update", "set_extension_auto_update", "set_extension_enabled", "delete_extension", "set_extension_rules",
  "create_connector", "update_connector", "update_plugin_server", "sign_in_connector",
] as const satisfies readonly SessionRequestAction[];

/** The requests that change the extension library. */
export type ExtensionRequest = Extract<SessionRequest, { action: (typeof EXTENSION_ACTIONS)[number] }>;

/** Whether the request is to change the extension library: its marketplaces, its packages or their rules. */
export function isExtensionRequest(request: SessionRequest): request is ExtensionRequest {
  return (EXTENSION_ACTIONS as readonly string[]).includes(request.action);
}

/** Whether every rule of `rules` matches a session kind this client words, or there are none: a rule of a newer kind
 * cannot be shown for what it is. */
function rulesKnown(rules: ExtensionRule[] | undefined): boolean {
  return !rules || rules.every((rule) => isRuleSessionKinds(rule.session_kinds));
}

/** Whether `server` is of a type, a transport and value kinds this client can show: a newer daemon's are not. */
function serverKnown(server: ConnectorServer): boolean {
  if (!isServerType(server.type)) return false;
  const values = server.type === "local" ? server.env : server.headers;
  return (server.type === "local" || isTransport(server.transport)) && Object.values(values ?? {}).every((value) => isValueKind(value.kind));
}

/** Whether every value of the maps `asked` gives is of a kind this client can show: a newer daemon's are not. */
function askedKnown(asked: PluginServerAsked): boolean {
  return [asked.variables, asked.env, asked.headers].every((values) => Object.values(values ?? {}).every((value) => isValueKind(value.kind)));
}

/** The requests that act on a scheduled task, whose `kind`, `workspace` and `project` are the task's target after the change. */
export type ScheduledTaskRequest = Extract<SessionRequest, { action: (typeof TASK_ACTIONS)[number] }>;

/** Whether the request is to create, change, turn on or off, delete or run a scheduled task. */
export function isScheduledTaskRequest(request: SessionRequest): request is ScheduledTaskRequest {
  return (TASK_ACTIONS as readonly string[]).includes(request.action);
}

/** The request a `session_request` event describes, or undefined for one that does not carry what
 * its action needs (a reopen, resume, switch or handoff without a target, a record without its conversation, a task
 * request without its task or what it creates or changes, or a schedule of a kind this client does not word) or
 * has an action or a session kind this client does not know: the dialog is the one place an approval is enforced, so
 * a request it cannot describe is not offered at all, and the daemon's own timeout ends the call. An extension library
 * request is offered with what it acts on (a marketplace's source or id, a plugin and its marketplace, an import's
 * source, a package's id, an automatic-update value, a package's new rules, a connector's name and server, or a
 * connector change), and not with a marketplace format, a rule's session kind or a connector's server type, transport
 * or value kind this client does not word. */
export function sessionRequestOf(event: Extract<Event, { type: "session_request" }>): SessionRequest | undefined {
  // The wire carries what a newer daemon may add, which the type does not know.
  const { action, kind } = event;
  if (!isRequestAction(action) || !isSessionKind(kind)) return undefined;
  const base: SessionRequestBase = {
    requestId: event.request_id,
    session: event.session,
    kind,
    workspace: event.workspace,
    project: event.project,
    agent: event.agent,
    branches: event.branches,
    ...(event.prompt !== undefined && event.prompt !== "" && { prompt: event.prompt }),
    requestedAt: event.requested_at,
  };
  const asked = event.scheduled_task;
  const extension = event.extension;
  switch (action) {
    case "migrate_project": {
      const migration = event.migration;
      if (!event.project || !migration?.source || !migration.destination || !migrationAction(migration.check)?.allowed) return undefined;
      return { ...base, action, migration };
    }
    case "reopen":
    case "resume":
      if (event.target === null) return undefined;
      return { ...base, action, target: event.target, owner: event.owner ?? undefined, reopenedOwners: event.reopened_owners };
    case "resume_record":
      if (event.conversation === null) return undefined;
      return { ...base, action, account: event.account, conversation: event.conversation };
    case "switch":
      if (event.target === null) return undefined;
      return { ...base, action, target: event.target, account: event.account };
    case "handoff":
      if (event.target === null) return undefined;
      return { ...base, action, target: event.target, account: event.account, model: event.model, effort: event.effort, compatibility: event.compatibility };
    case "create_scheduled_task":
      if (!asked?.launch || !asked.schedule || asked.enabled === undefined || !isKnownScheduleKind(asked.schedule.kind) || !scriptKnown(asked.script)) return undefined;
      // A prompt is blank only where the script's condition is Never.
      if (!(asked.prompt ?? base.prompt) && asked.script?.condition !== "never") return undefined;
      return { ...base, action, prompt: asked.prompt ?? base.prompt ?? "", launch: asked.launch, schedule: asked.schedule, enabled: asked.enabled, autoArchive: asked.auto_archive, catchUpHours: asked.catch_up_hours, script: asked.script ?? undefined };
    case "update_scheduled_task":
      if (!asked?.task || (asked.schedule && !isKnownScheduleKind(asked.schedule.kind)) || !scriptKnown(asked.script)) return undefined;
      // An older daemon sends an update's new prompt only as the event's own text.
      return { ...base, action, task: asked.task, prompt: asked.prompt ?? base.prompt, launch: asked.launch, schedule: asked.schedule, autoArchive: asked.auto_archive, catchUpHours: asked.catch_up_hours, script: asked.script };
    case "set_scheduled_task_enabled":
      if (!asked?.task || asked.enabled === undefined) return undefined;
      return { ...base, action, task: asked.task, enabled: asked.enabled };
    case "delete_scheduled_task":
    case "run_scheduled_task":
      if (!asked?.task) return undefined;
      return { ...base, action, task: asked.task };
    case "add_extension_marketplace":
      if (!extension?.source) return undefined;
      return { ...base, action, source: extension.source, ...(extension.format && { format: extension.format }) };
    case "remove_extension_marketplace":
      if (!extension?.marketplace) return undefined;
      return { ...base, action, marketplace: extension.marketplace, marketplaceName: extension.marketplace_name, source: extension.source };
    case "install_marketplace_plugin":
      if (!extension?.marketplace || !extension.plugin || !extension.rules || !rulesKnown(extension.rules)) return undefined;
      return { ...base, action, marketplace: extension.marketplace, marketplaceName: extension.marketplace_name, plugin: extension.plugin, name: extension.name, rules: extension.rules };
    case "import_extension":
      if (!extension?.source || !extension.rules || !rulesKnown(extension.rules)) return undefined;
      return { ...base, action, source: extension.source, rules: extension.rules };
    case "install_extension_update":
    case "delete_extension":
    case "set_extension_auto_update":
    case "set_extension_enabled":
    case "set_extension_rules": {
      if (!extension?.extension) return undefined;
      const pkg: AskedPackage = {
        extension: extension.extension,
        name: extension.name,
        packageKind: isExtensionKind(extension.kind) ? extension.kind : undefined,
        marketplaceName: extension.marketplace_name,
      };
      if (action === "set_extension_auto_update") return extension.auto_update === undefined ? undefined : { ...base, ...pkg, action, autoUpdate: extension.auto_update };
      if (action === "set_extension_enabled") return extension.enabled === undefined ? undefined : { ...base, ...pkg, action, enabled: extension.enabled, skill: extension.skill, server: extension.server };
      if (action === "set_extension_rules") return !extension.rules || !rulesKnown(extension.rules) ? undefined : { ...base, ...pkg, action, rules: extension.rules };
      return { ...base, ...pkg, action };
    }
    case "create_connector":
      if (!extension?.name || !extension.connector || !serverKnown(extension.connector) || !extension.rules || !rulesKnown(extension.rules)) return undefined;
      return { ...base, action, name: extension.name, description: extension.description, server: extension.connector, rules: extension.rules };
    case "update_connector": {
      if (!extension?.extension || (extension.connector && !serverKnown(extension.connector))) return undefined;
      if (!extension.new_name && extension.description === undefined && !extension.description_cleared && !extension.connector) return undefined;
      return {
        ...base,
        action,
        extension: extension.extension,
        name: extension.name,
        packageKind: isExtensionKind(extension.kind) ? extension.kind : undefined,
        newName: extension.new_name,
        description: extension.description,
        descriptionCleared: extension.description_cleared ?? false,
        server: extension.connector,
      };
    }
    case "sign_in_connector": {
      if (!extension?.extension || !extension.name || (extension.kind === "plugin" ? !extension.server : extension.kind !== "connector" || extension.server !== undefined)) return undefined;
      return { ...base, action, extension: extension.extension, name: extension.name, packageKind: isExtensionKind(extension.kind) ? extension.kind : undefined, server: extension.server };
    }
    case "update_plugin_server": {
      if (!extension?.extension || !extension.server || !extension.plugin_server || !askedKnown(extension.plugin_server)) return undefined;
      return {
        ...base,
        action,
        extension: extension.extension,
        name: extension.name,
        packageKind: isExtensionKind(extension.kind) ? extension.kind : undefined,
        server: extension.server,
        asked: extension.plugin_server,
      };
    }
    default:
      return { ...base, action };
  }
}

/** The requests with `request` added, kept in the order they were made whatever order the
 * broadcast and the repeat after a snapshot arrive in. */
export function withRequest(requests: SessionRequest[], request: SessionRequest): SessionRequest[] {
  return [...requests, request].sort((a, b) => a.requestedAt - b.requestedAt);
}
