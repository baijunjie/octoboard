import { useMemo } from "react";

import type { QueuedMessage, QueuedMode, SendMode } from "../protocol";
import { useDaemonStore } from "../store";
import type { ShownHeldMessage, ShownQueuedMessage } from "../store/boxWaits";
import { knownValues } from "../values/knownValue";
import { unquotedPath } from "../terminal/pastedPath";
import { segmentsOfMessage, type MentionChip, type ShownSegment } from "./draftSegments";
import { waitingMessages, type WaitingMessage } from "./writeOrder";

const NO_MESSAGES: readonly ShownQueuedMessage[] = [];
const NO_HELD: readonly ShownHeldMessage[] = [];

/** The send modes the composer offers, in the order its selector lists them. */
export const SEND_MODES = ["now", "when_idle", "manual"] as const satisfies readonly SendMode[];

/** Whether `raw`, a mode the daemon sent, is one this client knows. */
export const isKnownSendMode = knownValues<SendMode>({ now: true, when_idle: true, manual: true });

/** The mode a queued message waits in as this client reads it: a mode a newer daemon added reads as `manual`, the one
 * that never sends by itself. */
export function queuedMode(message: Pick<QueuedMessage, "mode">): QueuedMode {
  return message.mode === "when_idle" ? "when_idle" : "manual";
}

/** A session's default send mode as this client reads it (`Session.send_mode`); `undefined` for one it does not know (a
 * newer daemon's), which the composer shows as not chosen and leaves to the daemon by sending no mode. */
export function sendModeOf(raw: string | undefined): SendMode | undefined {
  return raw !== undefined && isKnownSendMode(raw) ? raw : undefined;
}

/** `session`'s composer queue in queue order, as the daemon last sent it; empty with nothing queued. */
export function useMessageQueue(session: string | undefined): readonly ShownQueuedMessage[] {
  return useDaemonStore((s) => (session === undefined ? NO_MESSAGES : (s.messageQueues?.get(session) ?? NO_MESSAGES)));
}

/** `session`'s messages that wait on its input box, in the order they are written in. */
export function useWaitingMessages(session: string | undefined): readonly WaitingMessage[] {
  const messages = useMessageQueue(session);
  const held = useDaemonStore((s) => (session === undefined ? NO_HELD : (s.heldMessages?.get(session) ?? NO_HELD)));
  return useMemo(() => waitingMessages(messages, held), [messages, held]);
}

/** How many of `messages` came back marked Not delivered or Refused (`failure`): the queue entry says so while the
 * queue is closed, as the only place besides their rows that tells of them. */
export function failedCount(messages: readonly QueuedMessage[]): number {
  return messages.filter((message) => message.failure).length;
}

/** Whether this session has any queued messages. */
export function useHasQueuedMessages(session: string | undefined): boolean {
  return useDaemonStore((s) => session !== undefined && (s.messageQueues?.get(session)?.length ?? 0) > 0);
}

/** Whether the daemon keeps a composer queue at all: one that predates it sends none, and the window then offers none. */
export function useQueueOffered(): boolean {
  return useDaemonStore((s) => s.messageQueues !== null);
}

/** Whether `text` alone is one slash command for the agent to run (`/name` and what follows it, on one line), which the
 * composer sends as a command rather than as a message. */
export function isLoneSlashCommand(text: string): boolean {
  // The command's name is everything up to the first space; a second `/` in it makes it a path (`/usr/bin/env`).
  return /^\/[^\s/]+(?:[^\S\n][^\n]*)?$/.test(text.trim());
}

/** How many images and files a queued message carries. */
export function messageAttachmentCount(message: Pick<QueuedMessage, "segments">): number {
  return segmentsOfMessage(message).filter((segment) => segment.kind === "image" || segment.kind === "file").length;
}

/** A queued message's segments as one line, for a row that shows only its start: each run of whitespace one space,
 * none at either end; its chips as they are. */
export function excerptSegments(segments: readonly ShownSegment[]): ShownSegment[] {
  const line = segments.map((segment) => (segment.kind === "text" ? { ...segment, text: segment.text.replace(/\s+/g, " ") } : segment));
  const first = line[0];
  if (first?.kind === "text") line[0] = { ...first, text: first.text.trimStart() };
  const last = line.at(-1);
  if (last?.kind === "text") line[line.length - 1] = { ...last, text: last.text.trimEnd() };
  return line.filter((segment) => segment.kind !== "text" || segment.text !== "");
}

/** A queued message's segments as one line of text written as their chips show them, for the row's tooltip: a file's
 * or directory's mention by its path (unquoted), a session's by `title`, an image or a file by its path as `path` shows
 * it; each run of whitespace one space, as `excerptSegments` makes it. */
export function excerptAsShown(segments: readonly ShownSegment[], { title, path }: { title: (chip: MentionChip) => string; path: (path: string) => string }): string {
  return excerptSegments(segments)
    .map((segment) => {
      if (segment.kind === "text") return segment.text;
      if (segment.kind === "mention") return segment.mention === "session" ? title(segment) : unquotedPath(segment.content);
      return path(segment.path);
    })
    .join("");
}
