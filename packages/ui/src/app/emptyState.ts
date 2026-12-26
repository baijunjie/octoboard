import { noAgentState, type NoAgentReason } from "../agents/agents";
import type { NewSessionBinding } from "../dialogs/dialogRequest";
import type { Agent, AgentAvailability, Workspace, Project, ProviderInfo, Session } from "../protocol";
import { hubSessionAbove } from "../sessions/order";
import { listedAmongHubSessions } from "../sessions/sessionKind";
import type { FocusTarget } from "../sidebar/types";

export type TerminalEmptyState =
  | { kind: "add-project" }
  | { kind: "new-session"; project: Project; binding: NewSessionBinding }
  | { kind: "new-hub-session" }
  | { kind: "no-agents"; reason: NoAgentReason };

/** The next step while the terminal has no selection. Archives do not supply a live session;
 * project focus considers only the sessions its own list shows, not another owner's team.
 * A selected terminal and the archive overlay suppress the offer at their call site. `added` is the
 * user's added agents, `null` while the daemon has not decided them. */
export function terminalEmptyState(
  ready: boolean,
  workspace: Workspace | undefined,
  focus: FocusTarget | undefined,
  projects: Project[],
  sessions: Session[],
  availability: Map<Agent, AgentAvailability>,
  added: Agent[] | null,
  providers: readonly ProviderInfo[],
): TerminalEmptyState | undefined {
  if (!ready || !workspace) return undefined;
  const inWorkspace = sessions.filter((s) => s.workspace_id === workspace.id);
  const listedProjects = projects.filter((p) => p.workspace_id === workspace.id);
  const reason = noAgentState(availability, added, providers);
  const noAgents: TerminalEmptyState | undefined = reason && { kind: "no-agents", reason };
  if (focus && "hubSession" in focus) return undefined;
  if (focus && "project" in focus) {
    const byId = new Map(sessions.map((s) => [s.id, s]));
    if (inWorkspace.some((s) => s.project_id === focus.project.id && s.status !== "archived" && !hubSessionAbove(s, (id) => byId.get(id)))) return undefined;
    return noAgents ?? { kind: "new-session", project: focus.project, binding: { kind: "unbound" } };
  }
  if (!inWorkspace.some((s) => listedAmongHubSessions(s) && s.status !== "archived")) {
    return noAgents ?? { kind: "new-hub-session" };
  }
  if (listedProjects.length === 0) return { kind: "add-project" };
  if (listedProjects.length > 1) return undefined;
  if (noAgents) return noAgents;
  return { kind: "new-session", project: listedProjects[0], binding: { kind: "choose" } };
}
