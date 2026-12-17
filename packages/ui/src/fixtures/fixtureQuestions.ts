// What the fixture daemon answers for the question sets: reading a session's unanswered set and submitting answers to
// it, and the sets a scenario or a test gives sessions, which the session records carry as the daemon publishes them
// (the hand, and the status beneath it).
import { takesMessageImages } from "../agents/providers";
import { defaultValues, inputsOf } from "../report/page/formModel";
import { updateQuestionDraft } from "../questions/questionDrafts";
import { isLive } from "../sessions/sessionStatus";
import { type MessageSegment, type QuestionSet, type Session } from "../protocol";
import { applyDaemonEvent } from "../store";
import type { FixtureError } from "./sampleFiles";
import { neverReplied, type FixtureContext, type Handlers } from "./fixtureContext";

/** The statuses a session keeps under unanswered questions: the daemon moves a working, idle or dormant session to
 * `waiting_user`, and leaves a starting, interrupted or archived one as it is (`AppState::wire_session`). */
const RAISES_HAND: ReadonlySet<string> = new Set(["working", "idle", "dormant"]);

/** `session` as it is published while `id` waits: showing the hand, with the status beneath it, where the questions
 * alone make it wait. The status beneath is kept across a replacing set. */
function withPendingSet(session: Session, id: string): Session {
  const agent = session.pending_question_set?.status_beneath ?? session.status;
  return RAISES_HAND.has(agent)
    ? { ...session, status: "waiting_user", pending_question_set: { id, status_beneath: agent } }
    : { ...session, status: agent, pending_question_set: { id } };
}

/** `session` as it is published once its set is gone: the status beneath the hand is shown again. */
function withoutPendingSet(session: Session): Session {
  const { pending_question_set: pending, ...rest } = session;
  return { ...rest, status: pending?.status_beneath ?? session.status };
}

/** What the daemon refuses of the `segments` of a submission before it marks the set: a key that is no text area of the
 * set, more than ten images in all, a path named twice, and images for a provider that takes none. */
function refusedSegments(set: QuestionSet, segments: Record<string, MessageSegment[]> | undefined, takesImages: boolean, agent: string): FixtureError | undefined {
  if (!segments) return undefined;
  const unreadable = (message: string): FixtureError => ({ code: "unreadable_request", params: { field: "segments" }, message });
  const areas = new Set(inputsOf(set.content).filter((input) => input.type === "textarea").map((input) => input.name));
  if (Object.keys(segments).some((name) => !areas.has(name))) return unreadable("segments name a field that is no text area of the set");
  const attachments = Object.values(segments).flat().flatMap((segment) => (segment.kind === "image" || segment.kind === "file" ? [segment] : []));
  const images = attachments.filter((segment) => segment.kind === "image");
  if (images.length > 0 && !takesImages) return { code: "provider_unsupported", params: { agent, operation: "message_images" }, message: `${agent} takes no images` };
  if (images.length > 10) return unreadable("a set takes at most ten images");
  if (new Set(attachments.map((segment) => segment.path)).size < attachments.length) return unreadable("a path is named more than once");
  return undefined;
}

/** The replies about question sets, and `ask`, which gives a session a set, or replaces the one it has with another of
 * a new id, as `ask_questions` does: the session is published again with the hand. */
export function createQuestionReplies({ scenario, store, fail }: FixtureContext): { replies: Handlers; ask: (set: QuestionSet) => void } {
  /** The unanswered set of each session, by session id. */
  const held = new Map<string, QuestionSet>();
  /** The sets being delivered: a set takes one submission. */
  const delivering = new Set<string>();

  const publish = (session: Session) => applyDaemonEvent(store, { type: "session_upserted", session });
  const ask = (set: QuestionSet) => {
    const session = store.getState().sessions.get(set.session_id);
    if (!session) throw new Error(`the fixture daemon holds no session ${set.session_id} to ask questions in`);
    held.set(set.session_id, set);
    delivering.delete(set.id);
    publish(withPendingSet(session, set.id));
  };
  for (const set of scenario.questionSets ?? []) ask(set);
  for (const [id, seed] of Object.entries(scenario.questionDrafts ?? {})) {
    const set = scenario.questionSets?.find((candidate) => candidate.id === id);
    if (!set) throw new Error(`the scenario seeds a draft for question set ${id}, which it does not hold`);
    updateQuestionDraft(store, id, (held) => ({
      ...held,
      values: { ...defaultValues(set.content), ...seed.values },
      attachments: seed.attachments ?? held.attachments,
      index: seed.index ?? held.index,
    }));
  }

  const replies: Handlers = {
    get_question_set: (body) => {
      if (scenario.questionSetError) return fail(scenario.questionSetError);
      if (!store.getState().sessions.has(body.session)) return fail({ code: "unknown_session", params: { session: body.session }, message: `unknown session ${body.session}` });
      const reply = { type: "question_set", id: null, session: body.session, question_set: held.get(body.session) ?? null } as const;
      // As the real client's replies are, the answer reaches the store, which keeps the set the record names.
      applyDaemonEvent(store, reply);
      return reply;
    },
    submit_question_set: async (body) => {
      const found = [...held].find(([, set]) => set.id === body.question_set);
      if (!found) return fail({ code: "unknown_question_set", params: { question_set: body.question_set }, message: `unknown question set ${body.question_set}` });
      // The daemon's own order: the set is marked as being delivered in one step that also checks it is still there,
      // then delivered; a delivery that certainly failed takes the mark off again and keeps the set.
      if (delivering.has(body.question_set)) return fail({ code: "question_set_already_submitted", params: { question_set: body.question_set }, message: "another submission of this question set is being delivered" });
      const [sessionId, set] = found;
      const session = store.getState().sessions.get(sessionId)!;
      const refused = refusedSegments(set, body.segments, takesMessageImages(store.getState().providers ?? [], session.agent), session.agent);
      if (refused) return fail(refused);
      if (!isLive(session.status)) return fail({ code: "session_not_running", params: { session: sessionId }, message: "This session is not running." });
      delivering.add(body.question_set);
      const outcome = scenario.questionSetSubmit;
      if (outcome === "pending") return neverReplied();
      if (outcome !== undefined && !outcome.delivered) {
        delivering.delete(body.question_set);
        return fail(outcome.error);
      }
      held.delete(sessionId);
      publish(withoutPendingSet(session));
      if (outcome !== undefined) return fail(outcome.error);
      return { type: "ack", id: null };
    },
  };
  return { replies, ask };
}
