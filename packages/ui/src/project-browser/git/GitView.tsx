import { FileCheck, GitBranch, GitFork } from "lucide-react";
import React, { useMemo, useState } from "react";

import { CopyButton } from "../../components/controls/CopyButton";
import { FieldRow } from "../../components/form/FieldRow";
import { errorDetails, failureParam } from "../../components/alerts/errorParts";
import { RecoveryGuidance, RecoveryLink, recoveryAction } from "../../components/alerts/ErrorGuidance";
import { CenteredEmptyPanel } from "../../components/panel/EmptyPanel";
import { LoadingState } from "../../components/panel/LoadingState";
import { FailureAlert } from "../../components/alerts/FailureAlert";
import { RetryStatusMark } from "../../components/status/RetryStatusMark";
import { StatusMark } from "../../components/status/StatusMark";
import { PaneFailure } from "../../components/alerts/PaneFailure";
import { FadeOverflow } from "../../components/text/FadeOverflow";
import { useHasPainted } from "../../components/motion/useHasPainted";
import { CodedError } from "../../errors/codedError";
import { CODE } from "../../errors/codes";
import { InlineReference } from "../../i18n/InlineReference";
import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { useFocusHandoff } from "../../components/focus/useFocusHandoff";
import { useStableHandler } from "../../components/hooks/useLatest";
import type { ErrorPresentation } from "../../errors/errorPresentation";
import type { ScopeCause } from "../../errors/causes";
import { classifyError, retryCanHelp } from "../../errors/errorRecovery";
import type { PlainMessageKey, Translate } from "../../i18n/catalog";
import { isolate } from "../../i18n/isolate";
import { joinPhrases } from "../../i18n/joinPhrases";
import { Message, useCurrentLanguage, useT } from "../../i18n/react";
import { displayWirePath, wireRelativeOrAbsolute } from "../../format/wirePath";
import { selectorButtonIn } from "../focusRow";
import { BranchSelect } from "./BranchSelect";
import { ChangeList } from "./ChangeList";
import type { ChangeViewState } from "./changeView";
import type { ChangeItem, ChangeSection } from "./changes";
import { branchGone, changesStatus, partsLoading, type ChangesFailure, type ChangesNotice } from "./changesStatus";
import type { BranchList } from "./useBranchList";
import type { CommittedState, UncommittedState } from "./gitReviewState";
import type { SourceState } from "./useProjectSource";

/** What the Changes view shows and does: one branch's changes, uncommitted and committed, as one
 * list. */
export interface ChangesViewProps {
  branches: BranchList;
  /** The branch shown, as a wire path; none when no branch is chosen and the worktree holding the
   * project's directory has none checked out. */
  branch: string | undefined;
  onBranchChange: (branch: string) => void;
  uncommitted: UncommittedState;
  committed: CommittedState;
  /** Every change listed, uncommitted and committed, in list order. */
  items: ChangeItem[];
  selectedChange: string | undefined;
  onOpen: (item: ChangeItem) => void;
  listRef: React.Ref<HTMLDivElement>;
  /** The branch selector's strip, which takes keyboard focus when what held it below goes. */
  selectorsRef: React.RefObject<HTMLDivElement | null>;
  changeView: ChangeViewState;
  /** The session selected in the sidebar, whose branches the selector's list marks. */
  selectedSessionId: string | undefined;
  /**
   * Asks again for whatever failed. `from` is the control pressed, which goes away with the
   * failure.
   */
  onRetry: (from: Element | null) => void;
}

/**
 * The project pane's Git mode: the changes of one branch, chosen in the selector at the top. What
 * is uncommitted is read from the worktree that has the branch checked out, in the worktree's
 * sections — Conflicted, Staged, Unstaged, Untracked — and what the branch has committed since it
 * forked from the branch the repository's main working copy has checked out follows them, as one
 * Committed section, grouped by commit or not. The lines above the list say what it is made of and
 * what could not be read; a part that failed says why while the rest is shown. Nothing here checks
 * anything out.
 */
export function GitView(props: { source: SourceState } & ChangesViewProps): React.ReactElement {
  const t = useT();
  const { source } = props;
  // One region for every loading the mode shows, outside `GitContent`, which swaps its whole tree
  // as the source loads. The source's loading and the list's say the same words, so the handoff
  // between them leaves the text as it is and it is said once.
  const loading = source.state === "loading" ? t("git.loading") : source.state === "loaded" && source.source.git ? loadingText(t, props) : undefined;
  const spoken = useSpokenFailures(props, source.state === "loaded" && Boolean(source.source.git));
  return (
    <>
      <StatusAnnouncer text={loading ?? spoken} />
      <GitContent {...props} />
    </>
  );
}

/** What the view is reading, as it is announced: the list as a whole while it has nothing to show,
 * and otherwise the part of it still being read. */
function loadingText(t: Translate, props: ChangesViewProps): string | undefined {
  const { committed, items, branch } = props;
  if (branch === undefined) return undefined;
  const parts = partsLoading(props);
  if (items.length === 0) return parts.uncommitted || parts.committed ? t("git.loading") : undefined;
  if (committed.state !== "compare" || !parts.committed) return undefined;
  return committed.comparison.state === "loading" ? t("git.changes.comparing", { base: isolate(displayWirePath(committed.base)) }) : t("git.changes.listingCommits");
}

const UNAVAILABLE_TITLE = <Message id="git.unavailable" />;

function GitContent(props: { source: SourceState } & ChangesViewProps): React.ReactElement {
  const t = useT();
  const { source, onRetry } = props;
  const diagnostic = source.state === "loaded" ? source.source.git_error ?? undefined : undefined;
  // A Git that cannot be found is worded as Git missing, with its install remedy as text and the link to the download
  // page before Try again, which looks for it again; any other failure is Git unable to read the repository.
  const gitMissing = source.state === "loaded" && source.source.git_error_code === CODE.binary_not_found;
  const failure = useMemo(
    () => diagnostic === undefined ? undefined : gitMissing ? new CodedError(diagnostic, CODE.binary_not_found, { binary: "git" }) : new CodedError(diagnostic, "git_unavailable", { detail: diagnostic }),
    [diagnostic, gitMissing],
  );
  const painted = useHasPainted();
  if (source.state === "loading") return <LoadingState label={t("git.loading")} />;
  if (source.state === "error") return <PaneFailure title={t("git.error.source")} message={source.message} announce={painted} onRetry={onRetry} />;
  const git = source.source.git;
  if (!git) {
    // The remedy and its link come from what the failure classifies as, its code's record, so a missing Git reads
    // the same here as wherever else that code is shown.
    const classified = gitMissing && failure ? classifyError(failure) : undefined;
    const recovery = classified?.kind === "actionable" ? classified.recovery : undefined;
    return failure ? (
      <PaneFailure
        title={UNAVAILABLE_TITLE}
        message={failure}
        remedy={recovery && <RecoveryGuidance recovery={recovery} />}
        linkAction={recovery && <RecoveryLink action={recoveryAction(t, recovery)} size="sm" />}
        announce={painted}
        onRetry={gitMissing ? onRetry : undefined}
      />
    ) : (
      <CenteredEmptyPanel icon={GitFork} message={<Message id="git.notARepository" />} />
    );
  }
  return <ChangesView {...props} projectRoots={[source.source.root, source.source.resolved_root]} />;
}

const code = (text: string) => (
  <InlineReference monospace wrap>
    {text}
  </InlineReference>
);

/** The mark of the base branch a comparison was made with that the repository no longer has, at the branch's name in
 * the "Forked from" line: the glyph names the state and its popover says what the comparison still stands on. (The
 * compared branch itself is marked by the selector's own "No longer exists" badge.) */
function BranchGoneMark({ name }: { name: string }): React.ReactElement {
  const t = useT();
  return (
    <StatusMark tone="warning" inline label={t("git.branch.deletedMark", { branch: isolate(name) })}>
      <p><Message id="git.branch.deleted" params={{ branch: code(name) }} /></p>
    </StatusMark>
  );
}

/** What the mark of a worktree whose copy of the project's folder cannot be read says, by why: the reason, then what
 * to do about it. */
const SCOPE_MARK = {
  missing: ["git.changes.scope.missing", "git.changes.scope.missingRemedy"],
  link: ["git.changes.scope.link", "git.changes.scope.linkRemedy"],
  not_a_directory: ["git.changes.scope.notFolder", "git.changes.scope.notFolderRemedy"],
  other: ["git.changes.scope.unreadable", "git.changes.scope.unreadableRemedy"],
  permission_denied: ["git.changes.scope.denied", "git.changes.scope.deniedRemedy"],
} as const satisfies Record<ScopeCause, readonly [PlainMessageKey, PlainMessageKey]>;

/** A line above the list, said in the words of the message it is. `goneBranches` are the branches of the
 * comparison the repository no longer has, whose name a line draws carries the mark. */
function Notice({ notice, projectRoots, goneBranches }: { notice: ChangesNotice; projectRoots: readonly string[]; goneBranches: readonly string[] }): React.ReactElement {
  const t = useT();
  switch (notice.id) {
    case "unborn":
      return <>{t("git.changes.unborn")}</>;
    case "worktree": {
      const markLabel = notice.cut && notice.scope ? "git.changes.cutAndScope" : notice.cut ? "git.changes.cut.uncommitted" : notice.scope ? "git.changes.scope.mark" : undefined;
      return (
        <>
          <span className="font-medium">{t("git.changes.worktree")}</span>{" "}
          {/* A line holds one mark: changes cut short and an unreadable folder are both said in it. */}
          {markLabel && (
            <span className="inline-flex shrink-0">
              <StatusMark tone="warning" label={t(markLabel)}>
                {notice.cut && (
                  <>
                    <p>{t("git.changes.cut.uncommittedReason")}</p>
                    <p><Message id="git.changes.cut.uncommittedRemedy" params={{ gitignore: code(".gitignore") }} /></p>
                  </>
                )}
                {notice.scope && SCOPE_MARK[notice.scope].map((id) => <p key={id}><Message id={id} /></p>)}
              </StatusMark>
            </span>
          )}
          <FadeOverflow as="span" dir="ltr" clip="start" className="min-w-0 flex-1" titleWhenClipped={notice.name}>{notice.name}</FadeOverflow>
          <CopyButton
            text={wireRelativeOrAbsolute(notice.root, projectRoots)}
            beforeCopyText={t("git.changes.copyWorktreePath")}
            failedText={t("git.changes.copyWorktreePathFailed")}
            variant="tertiary"
          />
        </>
      );
    }
    case "noRemote":
      return <Message id="git.changes.noRemote" params={{ branch: code(notice.branch) }} />;
    case "noBase":
      return <>{t("git.changes.noBase")}</>;
    case "comparing":
      return <Message id="git.changes.comparing" params={{ base: code(notice.base) }} />;
    case "base": {
      const params = {
        base: <>{code(notice.base)}{goneBranches.includes(notice.base) && <BranchGoneMark name={notice.base} />}</>,
        baseCommit: code(notice.baseCommit),
      };
      return notice.tip === null
        ? <Message id="git.changes.atFork" params={params} />
        : <Message id="git.changes.base" params={{ ...params, tip: code(notice.tip) }} />;
    }
    case "listingCommits":
      return <>{t("git.changes.listingCommits")}</>;
  }
}

/** The failure of one part of the list while the rest still shows, other than the uncommitted changes' (an Alert
 * above the list): a danger glyph named by what failed, whose popover holds the reason, its remedy, the raw text of
 * the failure and Try again, which a failure that is the state of the repository (no common commit) has none of, a
 * retry giving the same answer. `inHeader` is for the mark a section's heading carries, which the list's own walk
 * does not reach (see `StatusMark`). */
function PartFailureMark({ label, line, message, inHeader = false, markId, onRetry }: { markId?: string; label: string; line: ChangesFailure["line"] | "git.branch.branchesError"; message: ErrorPresentation; inHeader?: boolean; onRetry: () => void }): React.ReactElement {
  return <RetryStatusMark markId={markId} label={label} inHeader={inHeader} error={message} summary={<Message id={line} params={{ message: failureParam(message) }} />} onRetry={onRetry} />;
}

/** Where each failed part of the list is shown. With nothing to list and a part failed, the failure
 * takes the list's place (`panelFailures`: the one, or the two together, with Try again); otherwise
 * each is shown beside the rest (`lineFailures`): the uncommitted changes' as an Alert above the
 * sections they span, the committed part's as a mark on the Committed heading. A branch list
 * that failed to refresh stays and says why in a mark by the selector; one that never came says so
 * in the list's place. */
function failureParts({ branches, branch, uncommitted, committed, items }: Pick<ChangesViewProps, "branches" | "branch" | "uncommitted" | "committed" | "items">, keepList = false) {
  const { failures } = changesStatus({ branches, uncommitted, committed });
  const loading = partsLoading({ uncommitted, committed });
  const panelFailures = !keepList && items.length === 0 && !loading.uncommitted && !loading.committed ? failures : [];
  const branchesError = branches.state === "error" ? branches.message : branches.state === "loaded" ? branches.error : undefined;
  return {
    panelFailures,
    lineFailures: panelFailures.length > 0 ? [] : failures,
    branchesError,
    branchesMark: branchesError !== undefined && !(branch === undefined && branches.state === "error"),
  };
}

/** The uncommitted changes and the branch's commits both failed and nothing is listed: one heading
 * and one Try again, with each part's own sentence on the details surface, then its raw text, in
 * place of the two marks. */
function BothFailed({ failures, announce, onRetry }: { failures: ChangesFailure[]; announce: boolean; onRetry: (from: Element | null) => void }): React.ReactElement {
  const t = useT();
  return (
    <PaneFailure
      title={t("git.changes.failed")}
      summary={t("git.changes.failed.summary")}
      details={failures.map((failure) => (
        <div key={failure.key} className="flex flex-col gap-2">
          <p><Message id={failure.line} params={{ message: failureParam(failure.message) }} /></p>
          {errorDetails(failure.message)}
        </div>
      ))}
      announce={announce}
      onRetry={failures.some((failure) => retryCanHelp(failure.message)) ? onRetry : undefined}
    />
  );
}

/** The failures shown beside the list (marks, and the uncommitted changes' Alert, which does not announce itself) and
 * the branches found gone (the base's mark, or the compared branch's badge in the selector) that appear once the view
 * is open, said once through the view's status region. What was there before the view first painted is part of what it
 * opened with and stays unspoken. */
function useSpokenFailures(props: ChangesViewProps, enabled: boolean): string | undefined {
  const t = useT();
  const language = useCurrentLanguage();
  const { lineFailures, branchesMark } = failureParts(props, props.changeView.byCommit !== undefined);
  const { goneBranches } = changesStatus(props);
  const all = [
    ...lineFailures.map((failure) => ({ key: failure.key, text: t(failure.title) })),
    ...(branchesMark ? [{ key: "branches", text: t("git.branch.branchesFailed") }] : []),
    ...goneBranches.map((name) => ({ key: `gone:${name}`, text: t("git.branch.deletedMark", { branch: isolate(name) }) })),
  ];
  const [openedWith] = useState(() => new Set(all.map((failure) => failure.key)));
  if (!enabled) return undefined;
  const spoken = all.filter((failure) => !openedWith.has(failure.key)).map((failure) => failure.text);
  return spoken.length > 0 ? joinPhrases(language, spoken) : undefined;
}

function ChangesView({
  branches,
  branch,
  onBranchChange,
  uncommitted,
  committed,
  items,
  selectedChange,
  onOpen,
  onRetry,
  listRef,
  selectorsRef,
  changeView,
  selectedSessionId,
  projectRoots,
}: ChangesViewProps & {
  /** The project's directory as stored and as it resolves, either of which a worktree's root may be
   * relative to. */
  projectRoots: readonly string[];
}): React.ReactElement {
  const t = useT();
  // When a focused worktree control or list row goes away, focus goes to the selector rather
  // than falling to `<body>`; with nothing chosen in a
  // repository that has no branches the selector is disabled, and focus leaves for the top bar as
  // it does from any pane with nothing to hold it.
  const selectorButton = () => selectorButtonIn(selectorsRef.current);
  const handoff = useFocusHandoff(() => selectorButton()?.focus());
  const listed = branches.state === "loaded" ? branches.branches : [];
  // Nothing chosen in a repository that has no branches: the selector has nothing to offer, and the
  // panel below says so.
  const noBranches = branch === undefined && branches.state === "loaded" && listed.length === 0;
  const gone = branchGone(branch, branches, uncommitted.state === "listed" ? uncommitted.worktree : undefined);
  const painted = useHasPainted();
  const { notices, goneBranches, partial, committedPartial, commitsCut } = changesStatus({ branches, uncommitted, committed });
  const worktree = notices.find((notice) => notice.id === "worktree");
  const loading = partsLoading({ uncommitted, committed });
  const nothingYet = items.length === 0 && !changeView.byCommit;
  const { panelFailures, lineFailures, branchesError, branchesMark } = failureParts({ branches, branch, uncommitted, committed, items }, changeView.byCommit !== undefined);
  const retryAll = useStableHandler(() => onRetry(null));
  // `headingMarks` keeps its identity while what it is made of does, since the list rebuilds its sections whenever it
  // changes. `lineFailures` is rebuilt on every render, so what the marks are made of is taken from it: at most
  // one failure of the uncommitted part (shown as an Alert, not a mark), and one of the committed part (the
  // comparison's or the commits').
  const uncommittedFailure = lineFailures.find((failure) => failure.key === "uncommitted");
  const committedFailure = lineFailures.find((failure) => failure.key !== "uncommitted");
  // The committed failure's parts, as locals: what the marks are made of, in values that keep their identity.
  const committedKey = committedFailure?.key;
  const committedTitle = committedFailure?.title;
  const committedLine = committedFailure?.line;
  const committedMessage = committedFailure?.message;
  const committedCut = [...(committedPartial ? [t("git.partial")] : []), ...(commitsCut !== undefined ? [t("git.changes.commitsPartial", { count: commitsCut })] : [])];
  // The committed part cut short is a warning on the Committed heading; a section whose part failed has the failure's
  // mark instead, as a heading holds one mark (the walk along it reaches one). The uncommitted part spans several
  // sections: its failure is an Alert above the list, its cut a mark beside the Worktree label.
  const committedMark = committedKey !== undefined && committedTitle !== undefined && committedLine !== undefined && committedMessage !== undefined
    ? <PartFailureMark key={committedKey} inHeader label={t(committedTitle)} line={committedLine} message={committedMessage} onRetry={retryAll} />
    : committedCut.length > 0
      ? (
        <StatusMark key="committedPartial" tone="warning" inHeader label={t("git.changes.cut.committed")}>
          {committedCut.map((sentence) => <p key={sentence}>{sentence}</p>)}
        </StatusMark>
      )
      : undefined;
  const headingMarks = new Map<ChangeSection, React.ReactNode>(committedMark ? [["committed", committedMark]] : []);

  return (
    <>
      <div ref={selectorsRef} className="shrink-0 groove-b py-2 px-(--pane-inset)" onFocus={handoff.onFocus} onBlur={handoff.onBlur}>
        <FieldRow labelled>
          <BranchSelect
            label={t("git.changes.branch")}
            labelMark={branchesMark && branchesError !== undefined ? (markId) => (
              <PartFailureMark markId={markId} label={t("git.branch.branchesFailed")} line="git.branch.branchesError" message={branchesError} onRetry={retryAll} />
            ) : undefined}
            branches={listed}
            value={branch}
            gone={gone}
            isDisabled={noBranches}
            isLoading={branches.state === "loading"}
            selectedSessionId={selectedSessionId}
            onChange={onBranchChange}
          />
          {branch !== undefined && (
            <CopyButton
              text={displayWirePath(branch)}
              beforeCopyText={t("git.changes.copyBranch")}
              failedText={t("git.changes.copyBranchFailed")}
              variant="tertiary"
            />
          )}
        </FieldRow>
        {branch !== undefined && worktree && (
          <p className="mt-2 flex min-w-0 items-center gap-(--field-row-gap) text-sm">
            <Notice notice={worktree} projectRoots={projectRoots} goneBranches={goneBranches} />
          </p>
        )}
        {branch !== undefined && (
          <div className="mt-2 flex flex-col text-xs leading-6 text-app-muted empty:hidden">
            {notices.map((notice) => notice.id !== "worktree" && (
              <p key={notice.id}>
                <Notice notice={notice} projectRoots={projectRoots} goneBranches={goneBranches} />
              </p>
            ))}
          </div>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col" onFocus={handoff.onFocus} onBlur={handoff.onBlur}>
        {branch === undefined ? (
          branches.state === "error" ? (
            <PaneFailure title={t("git.branch.branchesFailed")} message={branches.message} announce={painted} onRetry={onRetry} />
          ) : noBranches ? (
            <CenteredEmptyPanel icon={GitFork} message={t("git.branch.noBranches")} />
          ) : (
            <CenteredEmptyPanel icon={GitBranch} message={t("git.changes.prompt")} description={t("git.changes.prompt.description")} />
          )
        ) : (
          <>
            {nothingYet && (loading.uncommitted || loading.committed) ? (
              <LoadingState label={t("git.loading")} />
            ) : panelFailures.length === 1 ? (
              <PaneFailure title={t(panelFailures[0].title)} message={panelFailures[0].message} announce={painted} onRetry={onRetry} />
            ) : panelFailures.length > 1 ? (
              <BothFailed failures={panelFailures} announce={painted} onRetry={onRetry} />
            ) : nothingYet && !partial && lineFailures.length === 0 ? (
              <CenteredEmptyPanel icon={FileCheck} message={t("git.changes.empty")} />
            ) : (
              <>
                {/* The uncommitted changes are listed as one list across their sections, and a failure to list them
                    leaves that list unable to do its job: an Alert at its top, above the sections. It does not
                    announce itself; the view's status region speaks it with the marks. (A list cut short is a
                    warning about the worktree, a mark beside its label above.) */}
                {uncommittedFailure && (
                  <div className="shrink-0 px-(--pane-inset) py-2">
                    <FailureAlert title={t(uncommittedFailure.title)} message={uncommittedFailure.message} announce={false} onRetry={retryAll} focusFallback={selectorButton} />
                  </div>
                )}
                <ChangeList commitsCut={commitsCut} headingMarks={headingMarks} items={items} selected={selectedChange} label={t("git.changes.list.label")} onOpen={onOpen} listRef={listRef} changeView={changeView} />
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}
