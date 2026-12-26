import React, { useId } from "react";

import { CodedError, type MessageParams } from "../../errors/codedError";
import { messageKey } from "../../errors/codes";
import { accountNameText, daemonParams, NO_RECORDS, hasTrustDiagnostic, richMessageCode, lacksSummary, runningSessionIds, hasRefusedQuotaWindow, servedAgentLabels } from "../../errors/daemonMessage";
import { leftBranchDetail, leftBranchGroups, leftBranchName, type LeftBranchItem } from "../../errors/branchCleanupItems";
import { isWordedFailure, hasShellTimeoutDetails, systemCauseKey, uncataloguedSummaryKey, type ErrorPresentation } from "../../errors/errorPresentation";
import { isUncataloguedFailure } from "../../errors/uncataloguedFailure";
import { UNUSABLE_ACCOUNT_PHRASES, unusableAccounts, type UnusableAccount } from "../../errors/unusableAccounts";
import { ActionableError } from "../../errors/actionableError";
import { isOwnSentence, type DroppedFileEntry } from "../../errors/droppedFileEntries";
import { errorText, unexpectedFailureDiagnostic } from "../../errors/errorText";
import { isMessageKey, type MessageKey } from "../../i18n/catalog";
import { joinNodes } from "../../i18n/joinPhrases";
import { Message, useCurrentLanguage, useT } from "../../i18n/react";
import { sessionTitleParts } from "../../sessions/sessionLabel";
import { useDaemonStoreOrEmpty } from "../../store";
import { useHostPathsOrEmpty } from "../hooks/useHostPaths";
import { BranchGroups } from "./BranchGroups";
import { DiagnosticBlock } from "./DiagnosticBlock";
import { daemonErrorParts } from "./daemonErrorParts";
import { hasErrorDetails, hasErrorRemedy } from "./errorPartPresence";
import { InlineReference } from "../../i18n/InlineReference";
import { AgentNameList } from "../text/AgentNameList";
import { SharingCauseSummary, SharingDetails, SharingFailureReason } from "./SharingFailure";

export function DaemonErrorTitle(): React.ReactElement {
  const t = useT();
  return <>{t("daemon.shell_environment_timeout.title")}</>;
}

/** The three layers of a failure: `summary` is what happened and `remedy` the one main thing to do about
 * it, both in the application's own words and always visible (a code with `noSummary` has no summary, as its
 * alert's title says what happened); `details` is what the Details button
 * holds: first any further explanation in the application's own words (the catalog's `.details` line, a reason per cause with its
 * fix, the lead lines of several groups), then the raw text that was not written for the reader (a
 * diagnostic block, the system's own message, raw entries). `further` and `raw` are those two halves of
 * `details` apart, for a surface whose body is the application's own words and keeps only the raw text
 * behind a disclosure (the error alert dialog). `own` is text the user wrote that the failure carries
 * (`detailLabel`), under its label: the whole message and `details` show it after the explanation, unless the
 * surface shows it apart (`ownTextApart`, the error alert dialog). */
export type DaemonErrorPart = "summary" | "remedy" | "details" | "further" | "raw" | "own";

/** What a `session_branches_not_removed` alert names, grouped by why each is still there: a lead
 * line per group over a list of names as code chips, with a locked worktree's uncommitted changes
 * and git's own message for one that failed, and a group's note after its list. With a single group its lead says it all, and the
 * line over the groups is left out. All of it is Details: the summary is the line over the groups, or
 * the one group's lead, and there is no remedy. Where the raw text is kept apart (`further`, `raw`, or the
 * whole message), git's message is not under its name in the list but in `raw`, under that name again. */
function LeftBranches({ count, items, part }: { count: number; items: LeftBranchItem[]; part?: DaemonErrorPart }): React.ReactElement | null {
  const t = useT();
  const { home, style } = useHostPathsOrEmpty();
  const groups = leftBranchGroups(items).map((group) => ({
    key: group.key,
    // A `Message` rather than `t`, so a product name in the lead is a chip as in any prose.
    lead: <Message id={group.lead} params={{ count: group.items.length }} />,
    note: group.note && <Message id={group.note} params={{ count: group.items.length }} />,
    rows: group.items.map((item, at) => ({
      id: `${at}`,
      worktree: item.kind === "worktree",
      path: leftBranchName(item, home, style),
      branch: item.kind === "worktree" ? item.branch : item.name,
      uncommitted: item.state === "locked" && item.uncommitted,
      detail: leftBranchDetail(item),
    })),
  }));
  if (part === "remedy") return null;
  if (part === "summary") return <>{groups.length === 1 ? groups[0].lead : t("daemon.session_branches_not_removed.list", { count })}</>;
  if (part === "raw") {
    const failed = groups.flatMap((group) => group.rows).filter((row) => row.detail);
    return failed.length === 0 ? null : <>{failed.map((row) => <LeftBranchDetail key={`${row.worktree}:${row.path}`} name={row.path} detail={row.detail!} />)}</>;
  }
  const shown = part === "details" ? groups : groups.map((group) => ({ ...group, rows: group.rows.map((row) => ({ ...row, detail: undefined })) }));
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {!part && groups.length > 1 && <span>{t("daemon.session_branches_not_removed.list", { count })}</span>}
      <BranchGroups groups={part && shown.length === 1 ? shown.map((group) => ({ ...group, lead: undefined })) : shown} />
    </div>
  );
}

/** What a `dropped_files_refused` alert lists: the files of one drop that were refused, each with its reason. The lead
 * line is the summary and the list is the further explanation, as the groups of `LeftBranches` are, and there is no
 * remedy or raw text. A file the window refused is one sentence with its name in it, as it is when it is the only one
 * refused; one the daemon failed has its name first, then the failure's own summary. A long name wraps. */
function RefusedFiles({ entries, part }: { entries: DroppedFileEntry[]; part?: DaemonErrorPart }): React.ReactElement | null {
  if (part === "remedy" || part === "raw" || part === "own") return null;
  const lead = <Message id="daemon.dropped_files_refused" />;
  if (part === "summary") return lead;
  const list = (
    <ul className="ms-4 flex min-w-0 list-disc flex-col gap-1 [overflow-wrap:anywhere]">
      {entries.map((entry, at) => {
        const failure = new CodedError(entry.message, entry.code, entry.params);
        return (
          <li key={at}>
            {isOwnSentence(entry)
              ? <DaemonErrorMessage error={failure} part="summary" />
              : <Message id="daemon.dropped_files_refused.row" params={{ name: <InlineReference dir="ltr" monospace wrap>{entry.name}</InlineReference>, reason: <DaemonErrorMessage error={failure} part="summary" /> }} />}
          </li>
        );
      })}
    </ul>
  );
  if (part) return list;
  return <div className="flex min-w-0 flex-col gap-2"><span>{lead}</span>{list}</div>;
}

/** What a `no_usable_account` passed over, one item each, under its sentence. Spans with list roles, since the
 * sentence they close may stand in a paragraph. */
function UnusableAccountList({ accounts }: { accounts: UnusableAccount[] }): React.ReactElement {
  const language = useCurrentLanguage();
  return (
    <span role="list" className="ms-4 mt-1 flex min-w-0 flex-col gap-1 [overflow-wrap:anywhere]">
      {accounts.map(({ agent, account, cause }, at) => (
        <span key={at} role="listitem" className="list-item list-disc">
          <Message id={UNUSABLE_ACCOUNT_PHRASES[cause]} params={{ account: account === undefined ? "" : <InlineReference dir="auto" wrap>{accountNameText(language, account)}</InlineReference>, agent: <bdi dir="auto">{agent}</bdi> } as never} />
        </span>
      ))}
    </span>
  );
}

/** Git's own message for one branch or worktree that could not be removed, under its name, which names the block. */
function LeftBranchDetail({ name, detail }: { name: string; detail: string }): React.ReactElement {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h3 id={id} dir="ltr" className="font-mono text-sm font-semibold [overflow-wrap:anywhere]">{name}</h3>
      <DiagnosticBlock labelledBy={id}>{detail}</DiagnosticBlock>
    </div>
  );
}

/** Text the user wrote that a failure carries (`detailLabel`), under its label, which names the block's region
 * once it scrolls. It reads in its own direction, its long lines wrap, and its copy button copies it as it is. */
function OwnText({ label, text }: { label: MessageKey; text: string }): React.ReactElement {
  const t = useT();
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span id={id}><Message id={label} params={{} as never} /></span>
      <DiagnosticBlock labelledBy={id} dir="auto" wrap failedText={t("error.copyTextFailed")}>{text}</DiagnosticBlock>
    </div>
  );
}

/** A failure with names or technical literals set apart as chips in the catalog's wording. */
function CodedDaemonMessage({ error, part, ownTextApart }: { error: CodedError; part?: DaemonErrorPart; ownTextApart?: boolean }): React.ReactElement | null {
  // Kept out of the React Compiler: the message the code is worded under (`messageCode`) depends on the announced
  // daemon host, state outside React that `useT` re-renders this for, which its memoization by `error` would not see.
  "use no memo";
  const t = useT();
  const language = useCurrentLanguage();
  // The records are subscribed to only for a message that names one, so a failure that does not
  // re-renders with none of them.
  const workspaces = useDaemonStoreOrEmpty((s) => ("workspace" in error.params ? s.workspaces : NO_RECORDS.workspaces));
  const projects = useDaemonStoreOrEmpty((s) => ("project" in error.params ? s.projects : NO_RECORDS.projects));
  const sessions = useDaemonStoreOrEmpty((s) => ("session" in error.params || "receiving_session" in error.params || "session_ids" in error.params ? s.sessions : NO_RECORDS.sessions));
  const shellTerminals = useDaemonStoreOrEmpty((s) => ("shell_terminal" in error.params ? s.shellTerminals : NO_RECORDS.shellTerminals));
  const accounts = useDaemonStoreOrEmpty((s) => (error.code === "unknown_account" ? s.settings.accounts : undefined));
  const providers = useDaemonStoreOrEmpty((s) => (error.code === "account_quota_exhausted" || error.code === "provider_unsupported" || error.code === "agent_not_available" ? s.providers : undefined));
  const id = messageKey(richMessageCode(error.code, error.params));
  const parts = daemonErrorParts(error);
  // An `ActionableError`'s `detail` is raw text of its own, whatever the catalog says of its code.
  const actionableRaw = parts.actionableDetail ? <DiagnosticBlock>{parts.actionableDetail}</DiagnosticBlock> : null;
  const summaryless = lacksSummary(error.code);
  if (!parts.worded) return part === undefined || part === "summary" ? <>{error.message}</> : part === "details" || part === "raw" ? actionableRaw : null;
  if (parts.droppedFiles) return <RefusedFiles entries={parts.droppedFiles} part={part} />;
  const left = parts.left;
  if (left) return <LeftBranches count={left.length} items={left} part={part} />;
  const params = daemonParams<React.ReactNode>(language, error.code, error.params, { workspaces, projects, sessions, shellTerminals, accounts, providers }, (value, monospace, plain) => plain ? <bdi dir="auto">{value}</bdi> : <InlineReference dir={monospace ? "ltr" : "auto"} monospace={monospace} wrap>{value}</InlineReference>);
  if (error.code === "conversation_held_in_project" || error.code === "conversation_held_in_workspace") {
    const holder = sessions.get(error.params.session);
    const names = holder && sessionTitleParts(holder);
    if (names && names.length > 1) {
      const title = names.map((name) => <bdi key={name}>{name}</bdi>).reduce((title, name) => <Message id="session.displayTitle" params={{ title, name }} />);
      params.session = <InlineReference dir="auto" wrap>{title}</InlineReference>;
    }
  }
  if (error.code === "account_quota_exhausted" && error.params.window && !hasRefusedQuotaWindow(error.params, providers)) {
    params.quota = <Message id="quota.windowPhrase.named" params={{ window: <InlineReference dir="auto" wrap>{error.params.window}</InlineReference> }} />;
  }
  const running = error.code === "session_has_running_sessions" ? runningSessionIds(error.params) : undefined;
  if (running) {
    params.sessions = joinNodes(language, running, (id, key) => <InlineReference key={key} dir={sessions.has(id) ? "auto" : "ltr"} monospace={!sessions.has(id)} wrap>{sessions.get(id)?.title ?? id}</InlineReference>);
  }
  const unusable = error.code === "no_usable_account" ? unusableAccounts(error.params) : undefined;
  const structuredNested = parts.nested && new CodedError(parts.nested.message, parts.nested.code, parts.nested.params);
  if (structuredNested) params.reason = <DaemonErrorMessage error={structuredNested} part="summary" nested />;
  const trustReasonId = `daemon.trust_reason.${error.params.reason_code}`;
  if ((error.code === "trust_answer_failed" || error.code === "trust_not_carried_over") && isMessageKey(trustReasonId)) {
    params.reason = <Message id={trustReasonId} params={{ ...params } as never} />;
  }
  const trustDiagnostic = hasTrustDiagnostic(error.code, error.params);
  const trustReason = `daemon.trust_reason.${error.params.reason_code}.summary`;
  if (trustDiagnostic && isMessageKey(trustReason)) params.reason = <Message id={trustReason} params={{} as never} />;
  // A cause the application has no words for is said as a generic reason, its own text being raw.
  const unworded = parts.unworded;
  if (unworded) params.reason = <Message id={unworded.summary} />;
  // A sharing failure says why, and what to do about each cause, ahead of the raw text in Details (a
  // disclosure, or the alert's popover), and the raw entries and the system's own reason follow it,
  // whether it names entries or only says why the change could not start (the failure's `detail`, or a
  // repair's own message). A cause with no line of its own points at the raw reason, which is only
  // useful where the raw reason is folded away, so Details leaves that pointer out.
  const sharing = parts.sharing?.items;
  const rawReason = parts.sharing?.raw;
  const pointedAt = part === "details" ? undefined : rawReason;
  const reasonLines = sharing
    ? <SharingCauseSummary items={sharing} />
    : parts.sharing && (parts.sharing.hasReasonLine || !!pointedAt)
      ? <span className="block"><SharingFailureReason cause={parts.sharing.cause} detail={pointedAt} /></span>
      : null;
  const sharingRaw = sharing || (parts.sharing && rawReason) ? <SharingDetails items={sharing ?? []} detail={rawReason} /> : null;
  const diagnostic = parts.diagnostic ? <DiagnosticBlock fromEnd={parts.diagnosticFromEnd}>{parts.diagnostic}</DiagnosticBlock> : null;
  const unwordedRaw = unworded ? <DiagnosticBlock>{unworded.raw}</DiagnosticBlock> : null;
  // The supported agents follow their sentence as a list, one agent to an item.
  const recovery = !parts.recovery
    ? null
    : error.code === "agent_not_available"
      ? <AgentNameList lead={<Message id={parts.recovery} params={params as never} />} labels={servedAgentLabels(language, providers ?? [])} />
      : <span className="block"><Message id={parts.recovery} params={params as never} /></span>;
  // The application's own further explanation, which leads Details, ahead of the raw text.
  const furtherId = parts.further;
  const further = furtherId ? <span className="block"><Message id={furtherId} params={params as never} /></span> : null;
  // The nested cause's recovery is the failure's own, a launch failure having none of its own.
  const remedy = recovery ?? (parts.nestedRemedy && structuredNested && hasErrorRemedy(structuredNested) ? <DaemonErrorMessage error={structuredNested} part="remedy" nested /> : null);
  const nestedFurther = structuredNested ? <DaemonErrorMessage error={structuredNested} part="further" nested /> : null;
  const nestedRaw = structuredNested ? <DaemonErrorMessage error={structuredNested} part="raw" nested /> : null;
  const ownText = parts.ownText ? <OwnText label={parts.ownText.label} text={parts.ownText.text} /> : null;
  if (part === "own") return ownText;
  const explanation = <>{further}{reasonLines}{nestedFurther}{ownTextApart ? null : ownText}</>;
  const raw = <>{actionableRaw}{sharingRaw}{diagnostic}{unwordedRaw}{nestedRaw}</>;
  if (part === "details") return <>{explanation}{raw}</>;
  if (part === "further") return explanation;
  if (part === "raw") return raw;
  if (part === "remedy") return remedy;
  // One element, so a container that lays its children out as flex items (an alert's column) keeps
  // the sentence whole instead of making each run of text and each literal an item of its own.
  // A code with no opening sentence (`noSummary`) has no sentence: the body starts with the remedy.
  // A failure that states only its cause says the cause the system's text names after its sentence.
  const systemCause = systemCauseKey(error);
  const opening = summaryless ? null : <span><Message id={id as MessageKey} params={params as never} />{systemCause && `${t("common.sentenceSeparator")}${t(systemCause)}`}</span>;
  const sentence = unusable ? <span className="block">{opening}<UnusableAccountList accounts={unusable} /></span> : opening;
  // A failed automatic switch says what happened in its sentence and why on a line of its own, which is
  // the nested failure's summary (or the generic sentence of one the application has no words for).
  const reasonLine = error.code === "account_switch_automatically_failed" && params.reason !== undefined ? <span className="block">{params.reason}</span> : null;
  if (part === "summary" || (!reasonLine && !hasErrorRemedy(error) && !hasErrorDetails(error))) return sentence;
  // With no opening sentence and nothing else of the application's own, the body is empty rather than an empty column, so the
  // alert lays out the remedy it adds as its first line.
  if (summaryless && !remedy && !further && !reasonLines && !nestedFurther && (ownTextApart || !ownText)) return null;
  // The whole message is the application's own words; the raw text is the `raw` part, kept behind a disclosure.
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {sentence}
      {reasonLine}
      {remedy}
      {explanation}
    </div>
  );
}

/** The login-shell command that timed out and for how long, which a shell-environment failure's details close with. */
export function ShellTimeoutCommand({ params: { shell, command, timeout } }: { params: MessageParams }): React.ReactElement {
  return (
    <p className="[overflow-wrap:anywhere]">
      <Message
        id="daemon.shell_environment_timeout.command"
        params={{ command: <InlineReference monospace wrap>{`${shell} -l -i -c '${command}'`}</InlineReference>, timeout }}
      />
    </p>
  );
}

/** Structured failures retain their metadata; `summary` is inline-safe for AlertDescription (empty for a code with
 * `noSummary`), `remedy` holds the one main thing to do (also inline-safe) and `details` the further explanation, then
 * the raw blocks (`further` and `raw` apart), and `own` the text the user wrote that the failure carries. Omitting
 * `part` renders the complete message in the application's own words: the sentence, the remedy and the further
 * explanation, then the user's own text unless `ownTextApart` (a surface that shows it on its own), never the raw
 * text; a code with `noSummary` has no sentence, and its whole message is empty where nothing else remains. A failure
 * the application has no words for shows its generic sentence, and its raw message is its `details` and its `raw`
 * (with a script error's stack). `nested` draws a failure another one nests (a snapshot that timed out, under a CLI not
 * found on the launch's fallback environment), which says what follows from it in its own sentence: a timed-out
 * snapshot leaves out what the refusal of a request that needed it would say. */
export function DaemonErrorMessage({ error, showTitle = true, part, ownTextApart, nested = false }: { error: ErrorPresentation; showTitle?: boolean; part?: DaemonErrorPart; ownTextApart?: boolean; nested?: boolean }): React.ReactElement | null {
  const t = useT();
  if (typeof error !== "string" && isUncataloguedFailure(error)) {
    if (part === undefined || part === "summary") return <>{t(uncataloguedSummaryKey(error))}</>;
    if (part === "details") return errorText(error) !== "" ? <DiagnosticBlock>{errorText(error)}</DiagnosticBlock> : null;
    const diagnostic = unexpectedFailureDiagnostic(error);
    return part === "raw" && diagnostic !== "" ? <DiagnosticBlock>{diagnostic}</DiagnosticBlock> : null;
  }
  if (typeof error !== "string" && !hasShellTimeoutDetails(error) && isWordedFailure(error)) return <CodedDaemonMessage error={error} part={part} ownTextApart={ownTextApart} />;
  if (typeof error === "string" || !hasShellTimeoutDetails(error)) {
    if (part === "summary" || !part) return <>{errorText(error)}</>;
    const detail = error instanceof ActionableError ? error.detail : undefined;
    return detail && (part === "details" || part === "raw") ? <DiagnosticBlock>{detail}</DiagnosticBlock> : null;
  }
  if (part === "summary") return <>{t("daemon.shell_environment_timeout.cause")}</>;
  if (part === "own") return null;
  // What a request refused for want of the environment cannot do; a nested timeout's failure says what followed instead.
  const consequence = nested ? null : <p><Message id="daemon.shell_environment_timeout.refusedConsequence" /></p>;
  if (part === "remedy") return <span className="block">{t("daemon.shell_environment_timeout.recovery")}</span>;
  if (part === "raw") return null;
  if (part === "details" || part === "further") return <>{consequence}<ShellTimeoutCommand params={error.params} /></>;
  return (
    <div className="flex min-w-0 flex-col gap-2 [overflow-wrap:anywhere]">
      {showTitle && <h3 className="text-base font-semibold text-foreground"><DaemonErrorTitle /></h3>}
      <ShellTimeoutCommand params={error.params} />
      <p>{t("daemon.shell_environment_timeout.cause")}</p>
      {consequence}
      <p>{t("daemon.shell_environment_timeout.recovery")}</p>
    </div>
  );
}
