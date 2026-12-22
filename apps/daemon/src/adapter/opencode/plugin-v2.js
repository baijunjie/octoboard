// Translate OpenCode 2's bus into the lifecycle consumed by the shared Octoboard hook forwarder.
import {
  chosen, forbids, inTime, readAgents, reportAgents, unmatched, v2Models, v2Rules, wildcard,
} from "../octoboard-agents.js";
import { OctoboardPlugin } from "../octoboard.js";

// How often, and how many times, the catalogue is asked for again while OpenCode is still loading
// the plugins that bring its model providers.
const CATALOGUE_RETRY_MS = 250;
const CATALOGUE_TRIES = 32;

// What a call of OpenCode's plugin interface answers with, in either of the shapes it has.
const answered = (answer) => answer?.data ?? answer;

// The models an agent can run on, or `undefined` where they cannot be read.
async function catalogue(ctx) {
  const listed = answered(await inTime(ctx.model.list()));
  return Array.isArray(listed) ? v2Models(listed) : undefined;
}

// Whether `entry`, of a name of `agent`'s, is an agent of the user's: OpenCode puts what their
// configuration says of the name over ours.
const isTheirs = (entry, agent) => entry.mode !== "subagent" || Boolean(entry.model)
  || entry.description !== agent.description || entry.system !== agent.prompt;

// Gives the launch's agents: added to OpenCode's own once these are known, as `settle` is called on
// the first event that says so, since the user's are not there yet while plugins are set up. One the
// user adds later under a name of ours takes the place of ours.
async function agentGiver(ctx) {
  const given = readAgents();
  let agents = new Map();
  if (!given) return { agents: () => agents, observe: () => {} };
  await ctx.agent.transform((entries) => {
    for (const agent of agents.values()) {
      entries.update(agent.name, (entry) => {
        if (process.env.OCTOBOARD_OPENCODE_APPROVAL === "ask") askByDefault(entry);
        entry.mode = "subagent";
        entry.description = agent.description;
        entry.system = agent.prompt;
        entry.permissions.push(...v2Rules(agent, [...entry.permissions]));
      });
    }
  });
  let settled = false;
  let pluginsLoaded = false;
  const settle = async () => {
    const own = new Set(answered(await ctx.agent.list()).map((agent) => agent.id));
    agents = new Map(given.agents.filter((agent) => !own.has(agent.name)).map((agent) => [agent.name, agent]));
    await ctx.agent.reload();
    const taken = given.agents.filter((agent) => own.has(agent.name)).map((agent) => agent.name);
    const mapped = [...agents.values()].filter((agent) => agent.model?.family);
    if (mapped.length) reportAgents(given, { taken });
    let missing = mapped.length ? undefined : [];
    for (let tried = 0; mapped.length && tried < CATALOGUE_TRIES; tried += 1) {
      const loaded = pluginsLoaded;
      const models = await catalogue(ctx);
      const lacking = models && unmatched(mapped, models);
      // A family is missing only from a catalogue that is whole.
      if (lacking && (loaded || !lacking.length)) missing = lacking;
      if (missing || loaded) break;
      await new Promise((resolve) => setTimeout(resolve, CATALOGUE_RETRY_MS));
    }
    reportAgents(given, { taken, unmatched: missing, done: true });
  };
  const giveWay = async () => {
    const theirs = answered(await ctx.agent.list())
      .filter((entry) => agents.has(entry.id) && isTheirs(entry, agents.get(entry.id))).map((entry) => entry.id);
    if (!theirs.length) return;
    agents = new Map([...agents].filter(([name]) => !theirs.includes(name)));
    await ctx.agent.reload();
  };
  return {
    agents: () => agents,
    observe: (event) => {
      if (event.type === "plugin.updated") pluginsLoaded = true;
      if (event.type !== "agent.updated") return;
      (settled ? giveWay() : settle()).catch(() => {});
      settled = true;
    },
  };
}

// What `agent` is to run on when the session `sessionID` starts it, as the `subagent` tool takes it.
async function modelFor(ctx, agent, sessionID) {
  if (!agent.model && !agent.effort) return undefined;
  const session = answered(await ctx.session.get({ sessionID }));
  const starter = session.model ?? answered(await ctx.model.default());
  if (!starter) return undefined;
  const models = await catalogue(ctx);
  const choice = models && chosen(agent, { provider: starter.providerID, id: starter.id, variant: starter.variant }, models);
  return choice ? `${choice.provider}/${choice.id}${choice.variant ? `#${choice.variant}` : ""}` : undefined;
}

// Has `entry` ask where the default it was made with allows.
function askByDefault(entry) {
  const rule = entry.permissions.findLast((rule) => rule.action === "*" && rule.resource === "*");
  if (rule?.effect === "allow") rule.effect = "ask";
}

// The entry point is total: a plugin interface that changed in a later release turns Octoboard's
// plugin off rather than failing OpenCode's start, and the daemon tells the session that no events
// arrive. Hooks registered before the failure stay.
export default {
  id: "octoboard",
  async setup(ctx) {
    try {
      return await setUp(ctx);
    } catch {
      return () => {};
    }
  },
};

async function setUp(ctx) {
  const bridge = await OctoboardPlugin({ directory: ctx.location.directory }, true);
  if (!bridge.event) return;

  const emit = (type, properties) => bridge.event({ event: { type, properties } });
  const pending = new Map();

  const observe = async (event) => {
    const data = event.data;
    const sessionID = data?.sessionID;
    switch (event.type) {
      case "session.created":
        return emit(event.type, { info: { id: sessionID, parentID: data.parentID } });
      case "session.inbox.enqueued":
        if (data.item.type === "user") pending.set(data.inboxID, data.item.payload.text);
        return;
      case "session.inbox.cancelled":
        pending.delete(data.inboxID);
        return;
      case "session.inbox.delivered": {
        const id = data.inboxID;
        const text = pending.get(id);
        pending.delete(id);
        await emit("message.updated", { info: { id, sessionID, role: "user" } });
        if (typeof text === "string") {
          await emit("message.part.updated", { part: { type: "text", sessionID, messageID: id, text } });
        }
        return emit("session.status", { sessionID, status: { type: "busy" } });
      }
      case "session.step.started":
        await emit("message.updated", { info: { id: data.assistantMessageID, sessionID, role: "assistant" } });
        return emit("session.status", { sessionID, status: { type: "busy" } });
      case "session.text.ended":
        return emit("message.part.updated", {
          part: { type: "text", sessionID, messageID: data.assistantMessageID, id: data.ordinal, text: data.text },
        });
      case "session.step.ended":
      case "session.step.failed":
        return emit("message.updated", {
          info: { id: data.assistantMessageID, sessionID, role: "assistant", time: { completed: event.created } },
        });
      case "session.execution.succeeded":
        return emit("session.idle", { sessionID });
      case "session.execution.failed":
        return emit("session.error", { sessionID, error: { data: { message: data.error?.message } } });
      case "session.execution.interrupted":
        return emit("session.error", { sessionID, error: { name: "MessageAbortedError" } });
      case "permission.asked":
        return emit(event.type, {
          ...data,
          permission: data.action === "shell" ? "bash" : data.action,
          patterns: data.resources,
          always: data.save,
          metadata: {
            ...data.metadata,
            v2: "true",
            ...(data.action === "shell" && data.resources.length === 1 ? { command: data.resources[0] } : {}),
          },
          tool: { callID: data.source?.id },
        });
      case "permission.replied":
        return emit(event.type, data);
      case "form.created": {
        const form = data.form;
        if (form.metadata?.kind !== "question" || !form.fields.every((field) => Array.isArray(field.options))) return;
        return emit("question.asked", {
          id: form.id,
          sessionID: form.sessionID,
          tool: { callID: form.metadata.tool?.id },
          questions: form.fields.map((field) => ({
            question: field.description,
            header: field.title,
            multiple: field.type === "multiselect",
            options: field.options.map((option) => ({ label: option.label, description: option.description })),
          })),
        });
      }
      case "form.replied":
      case "form.cancelled":
        return emit(event.type === "form.replied" ? "question.replied" : "question.rejected", {
          sessionID,
          requestID: data.id,
        });
    }
  };

  const giver = await agentGiver(ctx);

  await ctx.tool.hook("execute.before", async (call) => {
    try {
      const agent = call.tool === "subagent" ? giver.agents().get(call.input?.agent) : undefined;
      // A model the starting agent was told to use stays.
      const model = agent && !call.input.model ? await modelFor(ctx, agent, call.sessionID) : undefined;
      if (model) call.input = { ...call.input, model };
    } catch {}
    const tool = call.tool === "patch" ? "apply_patch" : call.tool;
    const args = call.input && typeof call.input === "object"
      ? { ...call.input, filePath: call.input.path ?? call.input.filePath }
      : call.input;
    await bridge["tool.execute.before"]({ tool }, { args });
  });
  await ctx.shell.hook("create.before", async (shell) => {
    await bridge["shell.env"](null, shell);
    shell.env.OPENCODE_PASSWORD = undefined;
    shell.env.OPENCODE_CLI_CONFIG_CONTENT = process.env.OCTOBOARD_OPENCODE_ORIGINAL_CLI_CONFIG || "";
    shell.env.OCTOBOARD_OPENCODE_ORIGINAL_CLI_CONFIG = undefined;
    shell.env.OCTOBOARD_OPENCODE_APPROVAL = undefined;
  });
  await ctx.permission.hook("evaluate", async (request) => {
    const given = giver.agents().get(request.agent);
    if (given && forbids(given, request.action, request.resources)) {
      request.effect = "deny";
      return;
    }
    if (request.effect !== "ask") return;
    if (process.env.OCTOBOARD_OPENCODE_SERVER === "auto") {
      request.effect = "allow";
      return;
    }
    if (!request.agent || !request.action.startsWith("octoboard_")) return;

    // OpenCode applies configuration transforms after this plugin's agent transform. Query
    // the resolved rules so a user's explicit policy still applies to Octoboard's own tools.
    try {
      const [{ data: agent }, session] = await Promise.all([
        ctx.agent.get({ agentID: request.agent }),
        ctx.session.get({ sessionID: request.sessionID }),
      ]);
      const rules = [...agent.permissions, ...((session.data ?? session).permissions ?? [])];
      const specific = rules.some((rule) => (rule.action !== "*" || rule.resource !== "*")
        && wildcard(request.action, rule.action)
        && request.resources.some((resource) => wildcard(resource, rule.resource)));
      if (!specific) request.effect = "allow";
    } catch {}
  });
  if (process.env.OCTOBOARD_OPENCODE_APPROVAL === "ask") {
    await ctx.agent.transform((agents) => {
      for (const agent of agents.list()) {
        agents.update(agent.id, askByDefault);
      }
    });
  }

  const events = ctx.event.subscribe()[Symbol.asyncIterator]();
  void (async () => {
    for (;;) {
      const { done, value } = await events.next();
      if (done) break;
      giver.observe(value);
      try {
        await observe(value);
      } catch {}
    }
  })().catch(() => {});
  return () => { void events.return?.(); };
}
