// What the fixture daemon answers for the composer queue: putting a message on a session's queue, editing, re-moding,
// moving, sending, withdrawing and transferring one, and a session's default send mode, each change broadcast as the whole
// queue (`session_message_queue`) as the daemon does; and the skills a session's agent offers the skill picker.
import type { BoxWait, HeldMessage, QueuedMessage, QueuedMessageBase } from "../protocol";
import { transferableBetween } from "../sessions/order";
import { applyDaemonEvent } from "../store";
import { sameValue } from "../values/sameValue";
import { neverReplied, type FixtureContext, type Handlers } from "./fixtureContext";
import { SAMPLE_SKILLS } from "./sampleSkills";

/** What the daemon holds of a session's queue at most (`MAX_QUEUED` in `apps/daemon/src/state/composer.rs`). */
const MAX_QUEUED = 100;

/** The replies about the composer queue. Where it differs from the daemon: a message sent (now, or a waiting one sent
 * by hand) leaves the queue at once, as if delivery wrote it straight away, and a message set to go once the agent is
 * idle is never sent by itself, so a scenario's queue stays as it shows it. For the same reason no message is ever held
 * in delivery here, so a transfer never takes one out of it, as the daemon does for a message still unwritten, and a
 * transfer does not copy files between the sessions' composer directories. A scenario's `composerRefusal` refuses every
 * request that puts or sends a message, for a refusal shown in place. */
export function createComposerReplies({ scenario, store, fail }: FixtureContext): Handlers {
  let created = 0;
  const queueOf = (session: string): QueuedMessage[] => [...(store.getState().messageQueues?.get(session) ?? [])];
  const broadcast = (session: string, messages: QueuedMessage[]) => applyDaemonEvent(store, { type: "session_message_queue", session, messages });
  const heldOf = (session: string): HeldMessage[] => [...(store.getState().heldMessages?.get(session) ?? [])];
  /** Writes the messages waiting on the session's input box up to the one at `place`, in their order, and moves up those
   * after it: the next one now waits for what the box holds. */
  const releaseThrough = (session: string, place: number) => {
    const after = <M extends { wait?: BoxWait }>(messages: M[]): M[] => messages.flatMap((message) => {
      if (!message.wait) return [message];
      const left = message.wait.place - place - 1;
      if (left < 0) return [];
      return [{ ...message, wait: left === 0 ? { reason: "text", place: 0, within_ms: 30_000 } : { ...message.wait, place: left } }];
    });
    broadcast(session, after(queueOf(session)));
    applyDaemonEvent(store, { type: "session_held_messages", session, messages: after(heldOf(session)) });
  };
  const sessionOf = (id: string) => {
    const session = store.getState().sessions.get(id);
    if (!session) return fail({ code: "unknown_session", params: { session: id }, message: `unknown session ${id}` });
    if (session.status === "archived") return fail({ code: "session_archived", params: { session: id }, message: "the session is archived" });
    return session;
  };
  const messageOf = (session: string, id: string) => {
    const message = queueOf(session).find((queued) => queued.id === id);
    if (!message) return fail({ code: "queued_message_not_found", params: { session, message: id }, message: `no queued message ${id}` });
    return message;
  };
  const editableMessage = (session: string, id: string, base?: QueuedMessageBase) => {
    const message = messageOf(session, id);
    if (message.state === "sending") return fail({ code: "queued_message_sending", params: { session, message: id }, message: "the message is being sent" });
    if (base) {
      const fields = [];
      if (!sameValue(base.segments, message.segments)) fields.push("segments");
      if (base.command !== message.command) fields.push("command");
      if (fields.length) return fail({ code: "write_conflict", params: { fields: fields.join(","), versions: "{}" }, message: "queued message changed since it was read" });
    }
    return message;
  };
  const refuse = () => {
    if (scenario.composerRefusal) fail(scenario.composerRefusal);
  };
  const replace = (session: string, id: string, change: (message: QueuedMessage) => QueuedMessage | undefined) => {
    broadcast(session, queueOf(session).flatMap((message) => {
      if (message.id !== id) return [message];
      const changed = change(message);
      return changed ? [changed] : [];
    }));
  };
  return {
    create_queued_message: (body) => {
      sessionOf(body.session);
      refuse();
      const blank = body.segments.every((segment) => (segment.kind === "text" ? segment.text.trim() === "" : segment.kind === "mention" ? segment.content.trim() === "" : false));
      if (blank) {
        return fail({ code: "field_required", params: { field: "segments" }, message: "a message needs text, an image or a file" });
      }
      created += 1;
      const id = `queued-${created}`;
      // With no mode the session's default applies, as the daemon applies it: `now` sends at once like an explicit one.
      const mode = body.mode ?? store.getState().sessions.get(body.session)?.send_mode ?? "now";
      if (mode !== "now") {
        broadcast(body.session, [...queueOf(body.session), {
          id,
          segments: body.segments,
          command: body.command ?? false,
          mode: mode === "manual" ? "manual" : "when_idle",
          state: "waiting",
          created_at: Date.now(),
        }]);
      }
      return { type: "queued_message_created", id: null, message: id };
    },
    update_queued_message: (body) => {
      const message = editableMessage(body.session, body.message, body.base);
      const content = { segments: body.segments ?? message.segments, command: body.command ?? message.command };
      const next = { ...message, ...content };
      delete next.failure;
      replace(body.session, body.message, () => next);
      return body.base ? { type: "queued_message_updated", id: null, content } : { type: "ack", id: null };
    },
    set_queued_message_mode: (body) => {
      editableMessage(body.session, body.message, body.base);
      replace(body.session, body.message, (current) => ({ ...current, mode: body.mode }));
      return { type: "ack", id: null };
    },
    move_queued_message: (body) => {
      const message = messageOf(body.session, body.message);
      const others = queueOf(body.session).filter((queued) => queued.id !== body.message);
      others.splice(Math.min(body.position, others.length), 0, message);
      broadcast(body.session, others);
      return { type: "ack", id: null };
    },
    send_queued_message: (body) => {
      const message = messageOf(body.session, body.message);
      const waits = message.wait && message.wait.reason !== "sending" ? message.wait : undefined;
      if (message.state === "sending" && !waits) return fail({ code: "queued_message_sending", params: { session: body.session, message: body.message }, message: "the message is being sent" });
      refuse();
      if (waits) releaseThrough(body.session, waits.place);
      else replace(body.session, body.message, () => undefined);
      return { type: "ack", id: null };
    },
    // As the daemon ends the waits: the message goes in after those before it; one named late changes nothing.
    send_waiting_message: (body) => {
      sessionOf(body.session);
      const message = heldOf(body.session).find((held) => held.id === body.message);
      if (message) {
        refuse();
        releaseThrough(body.session, message.wait.place);
      }
      return { type: "ack", id: null };
    },
    withdraw_queued_message: (body) => {
      messageOf(body.session, body.message);
      replace(body.session, body.message, () => undefined);
      return { type: "ack", id: null };
    },
    list_session_skills: (body) => {
      // As the daemon answers: an archived session is listed like any other, and only one that is not there is refused.
      if (!store.getState().sessions.has(body.session)) return fail({ code: "unknown_session", params: { session: body.session }, message: `unknown session ${body.session}` });
      const skills = scenario.sessionSkills ?? SAMPLE_SKILLS;
      if (skills === "pending") return neverReplied();
      if (!Array.isArray(skills)) return fail(skills);
      // Sorted by name, as the daemon's listing is.
      return { type: "session_skills_listed", id: null, session: body.session, skills: [...skills].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) };
    },
    transfer_queued_message: (body) => {
      const from = sessionOf(body.session);
      const target = sessionOf(body.to);
      // As the daemon checks it before looking the message up: only another session of the message's own level, in its
      // project (a project session) or console (a console session).
      const sameLevel = from.id !== target.id && transferableBetween(from, target);
      if (!sameLevel) return fail({ code: "unreadable_request", params: { field: "to" }, message: `a queued message of ${from.id} cannot be transferred to ${target.id}` });
      const message = messageOf(body.session, body.message);
      if (queueOf(body.to).length >= MAX_QUEUED) {
        return fail({ code: "limit_exceeded", params: { limit: "queued_messages", max: String(MAX_QUEUED) }, message: `a session's composer queue holds at most ${MAX_QUEUED} messages` });
      }
      if (message.state === "sending") return fail({ code: "queued_message_sending", params: { session: body.session, message: body.message }, message: "the message is being sent" });
      refuse();
      created += 1;
      const id = `queued-${created}`;
      replace(body.session, body.message, () => undefined);
      const { failure: _failure, ...kept } = message;
      broadcast(body.to, [...queueOf(body.to), { ...kept, id, state: "waiting", created_at: Date.now() }]);
      return { type: "queued_message_created", id: null, message: id };
    },
    set_session_send_mode: (body) => {
      const session = store.getState().sessions.get(body.session);
      if (!session) return fail({ code: "unknown_session", params: { session: body.session }, message: `unknown session ${body.session}` });
      applyDaemonEvent(store, { type: "session_upserted", session: { ...session, send_mode: body.mode } });
      return { type: "ack", id: null };
    },
  };
}
