import { FileQuestion, MessageSquareOff } from "lucide-react";
import React, { Suspense, useCallback, useId, useRef } from "react";

import { trackSuspenseFallback } from "../../components/hooks/lazyReadiness";
import { retryableLazy } from "../../components/hooks/retryableLazy";
import { useHasPainted } from "../../components/motion/useHasPainted";
import { EmptyPanel } from "../../components/panel/EmptyPanel";
import { LoadingState } from "../../components/panel/LoadingState";
import { InlineSessionLink } from "../../components/text/InlineSessionLink";
import { PaneFailure } from "../../components/alerts/PaneFailure";
import { PaneTitle } from "../../components/panel/PaneTitle";
import { ArchivedSessionMetadata, SessionContextLabel } from "../../components/status/SessionMetadata";
import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { useFocusHandoff } from "../../components/focus/useFocusHandoff";
import { useFadeRegion, useScrollFade } from "../../components/scroll/scrollFade";
import { isolate } from "../../i18n/isolate";
import { Message as CatalogMessage, useCurrentLanguage, useT } from "../../i18n/react";
import { usePlatform } from "../../platform/react";
import type { HistoryMessage, Session } from "../../protocol";
import { useDaemonStoreOrEmpty, useSession } from "../../store";
import { useOctoboardTheme } from "../../preferences/theme";
import { RendererBoundary } from "../../viewer/code/codeRenderer";
import { FencedCode } from "../../viewer/markdown/FencedCode";
import { useHeldWhileHidden } from "../useHeldWhileHidden";
import { useSessionHistory } from "./useSessionHistory";
import { sessionIdSegments } from "../../composer/draftSegments";
import { SegmentsText } from "../../composer/SegmentsText";
import { sessionChoiceTitle } from "../../sessions/sessionLabel";
import { useFocusVisibleProps } from "../../primitives";
import { knownValues } from "../../values/knownValue";

/** A message of the conversation: its speaker is `undefined` for one of a newer daemon's, whose text is still shown,
 * with no name above it and not as the user's. */
type ConversationMessage = Omit<HistoryMessage, "speaker"> & { speaker: "user" | "agent" | undefined };

const isConversationSpeaker = knownValues<"user" | "agent">({ user: true, agent: true });

// The Markdown renderer, with its library, loads the first time a reply is shown.
const markdownDocument = retryableLazy(() => import("../../viewer/markdown/MarkdownDocument").then((module) => ({ default: module.MarkdownDocument })));
const MarkdownDocument = markdownDocument.Component;

/**
 * What an archived session was about, in place of its terminal: the messages the user sent and
 * the agent's final reply to each turn, with its context size beside the heading and, for a session
 * bound to an owner, a link to it beneath. Read-only; the way back to the terminal is reopening the
 * session.
 */
export function SessionHistoryView({
  session,
  onSelectSession,
  restoreFocus,
  exposed = true,
}: {
  session: Pick<Session, "id" | "context" | "started_at" | "ended_at" | "bound_to">;
  /** Shows a session as selecting it in the sidebar would; without it the owner is not linked. */
  onSelectSession?: (session: Session) => void;
  /** Where focus goes when the owner link goes away while it holds focus; without it, to the
   * messages, or to the view itself while there are none. */
  restoreFocus?: () => void;
  /** False while the view is inert under a panel or the archive view: its status sentence is held until it is exposed. */
  exposed?: boolean;
}): React.ReactElement {
  const t = useT();
  const { history, reload } = useSessionHistory(session.id);
  const painted = useHasPainted();
  const focus = useFocusVisibleProps();
  const rootRef = useRef<HTMLElement>(null);
  // The retry button goes away under focus, into the loading state: it moves to the messages when
  // there are any, else to the view itself.
  const focusMessagesOrView = () => {
    (rootRef.current?.querySelector<HTMLElement>("[role=region][tabindex]") ?? rootRef.current)?.focus();
  };
  const held = useFocusHandoff(focusMessagesOrView);
  const messages = history.state === "loaded" ? history.messages
    .filter((message) => message.speaker !== "octoboard")
    .map((message): ConversationMessage => ({ ...message, speaker: isConversationSpeaker(message.speaker) ? message.speaker : undefined })) : [];
  const sentence =
    history.state === "loading"
      ? t("history.loading")
      : history.state === "unavailable"
        ? t("history.unavailable.sentence")
        : history.state === "loaded" && messages.length === 0
          ? t("history.empty")
          : undefined;
  const spoken = useHeldWhileHidden(sentence, !exposed);
  return (
    <section
      ref={rootRef}
      tabIndex={-1}
      {...focus}
      onFocus={(event) => { focus.onFocus?.(event); held.onFocus(event); }}
      onBlur={(event) => { focus.onBlur?.(event); held.onBlur(event); }}
      aria-label={t("history.title")}
      className="absolute inset-0 flex flex-col bg-panel outline-none ui-keyboard-focus:ring-2 ui-keyboard-focus:ring-focus ui-keyboard-focus:ring-inset"
    >
      {/* At narrow widths the header wraps its contents so the dates stay readable. */}
      <header className="flex min-h-(--pane-header-height) shrink-0 flex-wrap items-center gap-x-3 gap-y-2 groove-b px-(--pane-inset) py-1">
        <div className="flex min-w-24 flex-1 flex-col gap-0.5">
          {/* The context badge follows the heading and never shrinks; the heading clips first. */}
          <div className="flex items-center gap-2">
            <PaneTitle heading={t("history.title")} className="min-w-0" />
            <SessionContextLabel context={session.context} />
          </div>
          <OwnerLine ownerId={session.bound_to} onSelectSession={onSelectSession} restoreFocus={restoreFocus ?? focusMessagesOrView} />
        </div>
        <ArchivedSessionMetadata session={session} />
      </header>
      <StatusAnnouncer text={spoken} />
      {history.state === "loading" && (
        <LoadingState size="md" label={t("history.loading")} />
      )}
      {history.state === "failed" && <PaneFailure title={t("history.failed")} message={history.error} announce={painted} onRetry={() => reload()} />}
      {history.state === "unavailable" && (
        // The record's state, not a failed load: reading it again would not change the answer, so it
        // is an empty state rather than a failure. Spoken by the status region above, with its
        // remedy, so it is silent here.
        <HistoryEmpty>
          <EmptyPanel icon={FileQuestion} message={t("history.unavailable")} description={t("history.unavailable.description")} remedy={t("history.unavailable.remedy")} silent />
        </HistoryEmpty>
      )}
      {history.state === "loaded" &&
        (messages.length === 0 ? (
          <HistoryEmpty>
            <EmptyPanel icon={MessageSquareOff} message={t("history.empty")} silent />
          </HistoryEmpty>
        ) : (
          <MessageList messages={messages} />
        ))}
    </section>
  );
}

/** An empty state centred in the space the history leaves. */
function HistoryEmpty({ children }: { children: React.ReactNode }): React.ReactElement {
  return <div className="flex flex-1 items-center justify-center-safe">{children}</div>;
}

/** The "Reports to" line under the heading: the owner as a link that shows it as selecting it in the
 * sidebar would. Nothing without an owner this window knows, or without a way to show it.
 *
 * The owner's record going away (deleted here, in another window or by an agent) takes the link
 * with it, so the line hands focus on itself (`restoreFocus`): it renders on that change because it
 * selects the owner, which nothing above it is sure to. */
function OwnerLine({
  ownerId,
  onSelectSession,
  restoreFocus,
}: {
  ownerId: string | null | undefined;
  onSelectSession?: (session: Session) => void;
  restoreFocus: () => void;
}): React.ReactElement | null {
  const held = useFocusHandoff(restoreFocus);
  const owner = useSession(ownerId);
  if (!owner || !onSelectSession) return null;
  return (
    <p onFocus={held.onFocus} onBlur={held.onBlur} className="flex min-w-0 whitespace-pre text-xs text-app-muted">
      <CatalogMessage
        id="history.owner"
        params={{
          owner: <InlineSessionLink session={owner} onOpen={onSelectSession} />,
        }}
      />
    </p>
  );
}

/** The messages in a scrolling region of their own, which takes focus so they can be scrolled from
 * the keyboard. The bottom padding clears the floating bar the pane lays over the view. */
function MessageList({ messages }: { messages: ConversationMessage[] }): React.ReactElement {
  const t = useT();
  // Always a region, even when the messages fit: it is the pane's F6 landing and what the keyboard
  // scrolls.
  const region = useFadeRegion({ label: t("history.messages"), always: true });
  const fade = useScrollFade({ region, className: "min-h-0 flex-1 overflow-auto px-(--pane-inset) pt-4 pb-24" });
  return (
    <div className={`flex min-h-0 flex-1 flex-col rounded-xl ${region.insetRing}`}>
      <div {...fade}>
        <ol className="flex flex-col gap-4">
          {messages.map((message, index) => (
            <li key={index}>
              <Message message={message} />
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

/** What the user sent, which names a session it mentioned by its id alone: one the window knows shows as its chip. Only
 * the sessions its words name are read from the store, as their ids and titles, so another session changing does not
 * render it again. */
function UserText({ text }: { text: string }): React.ReactElement {
  const t = useT();
  // As a string, which compares equal while those sessions read the same.
  const named = useDaemonStoreOrEmpty((state) => {
    const found: Array<[string, string]> = [];
    for (const [word] of text.matchAll(/[\w-]+/gu)) {
      const session = state.sessions.get(word);
      if (session) found.push([word, sessionChoiceTitle(t, session)]);
    }
    return JSON.stringify(found);
  });
  const titles = new Map(JSON.parse(named) as Array<[string, string]>);
  return <SegmentsText segments={sessionIdSegments(text, (id) => titles.get(id))} />;
}

function Message({ message }: { message: ConversationMessage }): React.ReactElement {
  const t = useT();
  const language = useCurrentLanguage();
  const { resolved: theme } = useOctoboardTheme();
  const links = usePlatform().links;
  const onOpenLink = useCallback((url: string) => links?.open(url), [links]);
  const renderCode = useCallback(
    ({ language: fence, text, highlight }: { language?: string; text: string; highlight: boolean }) => (
      <FencedCode language={fence} text={text} theme={theme} highlight={highlight} />
    ),
    [theme],
  );
  const speaker = message.speaker && t(`history.speaker.${message.speaker}`);
  const speakerId = useId();
  const plain = <p dir="auto" className="break-words whitespace-pre-wrap">{message.text}</p>;
  const userText = <p dir="auto" className="break-words whitespace-pre-wrap"><UserText text={message.text} /></p>;
  return (
    <article aria-labelledby={speaker ? speakerId : undefined} className="flex flex-col gap-1">
      {(speaker || message.at !== undefined) && (
        <div className="flex items-baseline gap-2 text-xs text-app-muted">
          {speaker && (
            <span id={speakerId} className="font-medium">
              {speaker}
            </span>
          )}
          {message.at !== undefined && (
            <time dateTime={new Date(message.at).toISOString()}>{isolate(new Date(message.at).toLocaleString(language))}</time>
          )}
        </div>
      )}
      <div data-speaker={message.speaker} className="history-message rounded-xl bg-default px-3 py-2 text-sm leading-6">
        {message.speaker === "agent" ? (
          <RendererBoundary resetKey={message.text} fallback={plain} retry={markdownDocument.retry}>
            <Suspense fallback={trackSuspenseFallback(plain)}>
              <MarkdownDocument embedded text={message.text} path="" theme={theme} renderCode={renderCode} onOpenLink={links && onOpenLink} />
            </Suspense>
          </RendererBoundary>
        ) : message.speaker === "user" ? userText : plain}
      </div>
    </article>
  );
}
