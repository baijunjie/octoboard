// What the fixture daemon answers for the workspaces: creating one, saving its settings and deleting it.
import { type Workspace, type ClientRequestBody } from "../protocol";
import { isLive } from "../sessions/sessionStatus";
import { workspaceOf } from "./builders";
import { HOME, trimmedOrNull, changedPerAgent, changedLaunch, type FixtureContext, type Handlers } from "./fixtureContext";

/** What a `create_workspace` or `update_workspace` request sets of the workspace, each field only where
 * the request names it, on top of the workspace it changes (a blank one for a new workspace); an
 * `update_workspace` that leaves a field out leaves it alone, and one that names it as `null`
 * clears it, as `update_workspace` of `coordinator/workspaces.rs` does. Account and model references
 * are taken as given, not checked against the settings or an agent's list. */
function workspaceFields(current: Workspace, body: Extract<ClientRequestBody, { type: "create_workspace" | "update_workspace" }>): Partial<Workspace> {
  const fields: Partial<Workspace> = {};
  if (body.name !== undefined) fields.name = body.name.trim();
  if (body.default_agent !== undefined) fields.default_agent = body.default_agent;
  if (body.project_session_agent !== undefined) fields.project_session_agent = body.project_session_agent;
  fields.accounts = changedPerAgent(current.accounts, body.accounts, (_, account) => account);
  fields.launch = changedPerAgent(current.launch, body.launch, changedLaunch);
  fields.project_session_launch = changedPerAgent(current.project_session_launch, body.project_session_launch, changedLaunch);
  if (body.icon !== undefined) fields.icon = body.icon;
  if (body.hub_session_prompt !== undefined) fields.hub_session_prompt = trimmedOrNull(body.hub_session_prompt);
  return fields;
}

/** The replies about workspaces. */
export function createWorkspaceReplies({ store, fail, refuseLocked }: FixtureContext): Handlers {
  return {
    create_workspace: (body) => {
      // As the daemon does, the new workspace reaches the store before the request is answered
      // (`coordinator/workspaces.rs` broadcasts first), so a scenario can reach the first
      // workspace's arrival.
      const id = `workspace-${Date.now()}`;
      const blank = workspaceOf(id, body.name.trim(), { workdir: `${HOME}/.octoboard/consoles/${id}`, created_at: Date.now() });
      store.setState((state) => ({
        workspaces: new Map(state.workspaces).set(id, {
          ...blank,
          ...workspaceFields(blank, body),
          name: body.name.trim(),
          default_agent: body.default_agent,
        }),
      }));
      return { type: "ack", id: null };
    },
    update_workspace: (body) => {
      // Broadcast before the answer, as the daemon does, so a dialog reopened on the workspace
      // reads what was saved.
      const current = store.getState().workspaces.get(body.workspace);
      if (current) store.setState((state) => ({ workspaces: new Map(state.workspaces).set(current.id, { ...current, ...workspaceFields(current, body) }) }));
      return { type: "ack", id: null };
    },
    delete_workspace: (body) => {
      const current = store.getState();
      if (!current.workspaces.has(body.workspace)) return fail({ code: "unknown_workspace", params: { workspace: body.workspace }, message: `unknown workspace ${body.workspace}` });
      refuseLocked([...current.sessions.values()].filter((session) => session.workspace_id === body.workspace));
      if ([...current.sessions.values()].some((session) => session.workspace_id === body.workspace && isLive(session.status))) return fail({ code: "workspace_has_running_sessions", params: {}, message: "This workspace still has running sessions" });
      const workspaces = new Map(current.workspaces);
      workspaces.delete(body.workspace);
      const projects = new Map([...current.projects].filter(([, project]) => project.workspace_id !== body.workspace));
      const sessions = new Map([...current.sessions].filter(([, session]) => session.workspace_id !== body.workspace));
      const pages = new Map([...current.pages].filter(([id]) => sessions.has(id)));
      const gitStatuses = new Map([...current.gitStatuses].filter(([id]) => projects.has(id)));
      const shellTerminals = new Map([...current.shellTerminals].filter(([, terminal]) => (terminal.project_id === null ? terminal.workspace_id !== body.workspace : projects.has(terminal.project_id))));
      store.setState({ workspaces, projects, sessions, pages, gitStatuses, shellTerminals });
      return { type: "ack", id: null };
    },
  };
}
