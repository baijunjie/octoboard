import React from "react";

import { FadeOverflow } from "../text/FadeOverflow";
import { SessionAgentIcon } from "../icons/SessionAgentIcon";
import { StatusIcon } from "../status/StatusIcon";
import { AFTER_FOCUS_MOVE_DELAY_MS } from "../announce/StatusAnnouncer";
import { useAlertAnnouncement } from "../announce/useAlertAnnouncement";
import { useListMotion } from "../motion/useListMotion";
import { isolate } from "../../i18n/isolate";
import { useT } from "../../i18n/react";
import type { Session } from "../../protocol";
import { sessionAgentLabel, sessionDisplayTitle } from "../../sessions/sessionLabel";
import { useDaemonStore, useProviders, useSessionShownStatus } from "../../store";

/** A line the dialog's consequences add while an option is ticked: `key` names its kind, so a line
 * whose count changes stays the same line. */
export type ConsequenceLine = { key: string; text: React.ReactNode };

function SessionStatusIcon({ session }: { session: Session }): React.ReactElement {
  return <StatusIcon status={useSessionShownStatus(session)} withTooltip touchPopover />;
}

/** The sessions a confirmation names, each with its agent's icon and title, plus a status glyph for live
 * sessions; archived sessions are already identified by the wording of what heads the list. `more` is a last row, such
 * as for the sessions left out, set level with the titles above it. */
export function SessionList({ sessions, more }: { sessions: Session[]; more?: string }): React.ReactElement {
  const t = useT();
  const accounts = useDaemonStore((s) => s.settings.accounts);
  const defaultNames = useDaemonStore((s) => s.settings.default_account_names);
  const providers = useProviders();
  const rows = sessions.map((session) => ({
    id: session.id,
    title: sessionDisplayTitle(t, session),
    // The list items are not pressable, so a tap on a mark opens the popover.
    status: session.status !== "archived" ? <SessionStatusIcon session={session} /> : undefined,
    agent: <SessionAgentIcon providers={providers} session={session} accounts={accounts} defaultNames={defaultNames} touchPopover />,
    agentLabel: sessionAgentLabel(t, providers, session, accounts, defaultNames),
  }));
  return <SessionRows rows={rows} more={more} />;
}

/** A row of `SessionRows`: the session's title as shown, its status glyph (`undefined` for none, its place left out),
 * its agent's mark, and the agent and its account as one phrase, which the mark does not say. */
export interface SessionRow {
  id: string;
  title: string;
  status: React.ReactNode | undefined;
  agent: React.ReactNode;
  agentLabel: string;
}

/** The rows of a list of sessions, laid out as `SessionList` lays them out, for sessions whose glyphs and labels are
 * resolved already: this window's own (`SessionList`), or another daemon's, which this window holds no records of
 * (`ConfirmConsequences`'s `rows`). */
export function SessionRows({ rows, more }: { rows: SessionRow[]; more?: string }): React.ReactElement {
  const sessionsRef = useListMotion<HTMLUListElement>();
  return (
    <ul ref={sessionsRef} className="relative flex min-w-0 flex-col gap-1">
      {rows.map((row) => (
        <li key={row.id} data-list-motion={row.id} className="flex min-w-0 items-center gap-2">
          {row.status}
          {row.agent}
          {/* The icon is decorative, and nothing else here names the agent. The comma keeps the name apart from the
              title when the row is read as one phrase: a hidden element's trailing space is dropped in rendering. */}
          <span className="sr-only">{`${isolate(row.agentLabel)}, `}</span>
          <FadeOverflow as="span" dir="auto" className="min-w-0 flex-1" titleWhenClipped={row.title}>
            {row.title}
          </FadeOverflow>
        </li>
      ))}
      {/* Level with the titles: past a status glyph and an agent icon, or the icon alone for archived sessions. */}
      {more && <li data-list-motion="more" className={rows.some((row) => row.status !== undefined) ? "ps-12" : "ps-6"}>{more}</li>}
    </ul>
  );
}

/** The consequence lines of what is ticked, one paragraph each. Always mounted, so a line added or
 * removed by an option moves in and out. */
export function ConsequenceLines({ lines }: { lines: ConsequenceLine[] }): React.ReactElement {
  const linesRef = useListMotion<HTMLDivElement>();
  return (
    <div ref={linesRef} className="relative flex min-w-0 flex-col gap-1">
      {lines.map((line) => <p key={line.key} data-list-motion={line.key}>{line.text}</p>)}
    </div>
  );
}

/** What a confirmation says it is about to take along or take away, as body text under its options:
 * `title` when there is one, over the list of sessions when there is one to show (`SessionList`; or `rows`, for
 * sessions resolved already, `SessionRows`), and `lines`: further consequences, such as one for each option the user
 * has ticked; `sessionsMore` ends the list of sessions with a row of its own. Nothing at all when there is no title,
 * session or line. `titleId` names the title for a control it describes, and `announceTitle` speaks it once as the
 * consequences appear, after the move of focus or the state change that brought them (`ErrorAlert`'s
 * `announceDelayMs`). */
export function ConfirmConsequences({ title, titleId, announceTitle = false, sessions, rows, sessionsMore, lines = [] }: { title?: string; titleId?: string; announceTitle?: boolean; sessions?: Session[]; rows?: SessionRow[]; sessionsMore?: string; lines?: ConsequenceLine[] }): React.ReactElement | null {
  const announcement = useAlertAnnouncement(announceTitle, undefined, announceTitle ? AFTER_FOCUS_MOVE_DELAY_MS : undefined);
  if (!title && lines.length === 0 && !sessions?.length && !rows?.length) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm">
      {title && <p id={titleId} key={announceTitle ? announcement.key : undefined} role={announceTitle ? announcement.role : undefined}>{title}</p>}
      {sessions && <SessionList sessions={sessions} more={sessionsMore} />}
      {rows && <SessionRows rows={rows} more={sessionsMore} />}
      <ConsequenceLines lines={lines} />
    </div>
  );
}
