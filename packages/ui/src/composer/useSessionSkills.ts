import { useEffect } from "react";

import { useLatestRequest } from "../components/hooks/useLatestRequest";
import type { SessionSkill } from "../protocol";
import { useDaemon } from "../store";

export type SessionSkills =
  | { state: "loading"; skills: readonly SessionSkill[] }
  | { state: "loaded"; skills: readonly SessionSkill[] }
  | { state: "error"; skills: readonly SessionSkill[] };

const NONE: readonly SessionSkill[] = [];

/**
 * The skills of `session`'s agent the skill picker offers, asked of the daemon once each time `active` turns on (the
 * picker opening), not per keystroke: the picker filters them itself (`mentionSkills`). What was listed last stays
 * while the next answer is out; a reconnect asks again.
 */
export function useSessionSkills(session: string, active: boolean): SessionSkills {
  const { request } = useDaemon();
  const latest = useLatestRequest<SessionSkills>({ scope: session, initial: { state: "loading", skills: NONE } });

  useEffect(() => {
    if (!active) return;
    void latest.send({
      request: () => request({ type: "list_session_skills", session }),
      pending: (held) => ({ state: "loading", skills: held.skills }),
      accept: (reply) => (reply.type === "session_skills_listed" && reply.session === session ? () => ({ state: "loaded", skills: reply.skills }) : undefined),
      failed: () => ({ state: "error", skills: NONE }),
    });
  }, [session, active, latest.reconnects]);

  return latest.value;
}
