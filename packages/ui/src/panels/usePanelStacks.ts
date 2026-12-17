import { useMemo } from "react";

import { useStableHandler } from "../components/hooks/useLatest";
import { questionsOpen } from "../questions/offeredQuestionSet";
import { createPersistedPreference } from "../preferences/persistedPreference";
import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";
import { closedQuestionSetsPreference, closeQuestionSet, reopenQuestionSet } from "./closedQuestionSets";
import { OWNER_KINDS, parseStacks, serializeStacks, shownKinds, type OwnerKind, type PanelStack, type PanelStacks } from "./stackState";

/** The right pane's old visibility preference, which a pane the user had hidden carries over as no
 * panel open. Read once, when no stack is stored yet. */
function legacyHidden(): boolean {
  try {
    return localStorage.getItem(PREFERENCE_KEYS.asideVisible) === "false";
  } catch {
    return false;
  }
}

export const stacksPreference = createPersistedPreference<PanelStacks>(
  PREFERENCE_KEYS.panelStacks,
  (raw) => parseStacks(raw, raw === null && legacyHidden()),
  serializeStacks,
  { scope: "daemon" },
);

/** How many sessions' closed Report panels are remembered: the most recent ones, so that sessions
 * that are gone do not pile up in storage for good. */
const MAX_CLOSED_REPORTS = 200;

/** The project sessions whose Report panel the user closed, as ids, oldest first. A session not in
 * it has the panel open (the default, as it is for a console session). */
export const closedReportsPreference = createPersistedPreference<readonly string[]>(
  PREFERENCE_KEYS.closedReportPanels,
  (raw) => {
    try {
      const value: unknown = raw === null ? [] : JSON.parse(raw);
      return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string").slice(-MAX_CLOSED_REPORTS) : [];
    } catch {
      return [];
    }
  },
  (ids) => (ids.length > 0 ? JSON.stringify(ids) : null),
  { scope: "daemon" },
);

/**
 * The right pane's stacks of panels, one per owner, shared by everything that shows or changes
 * them (the top bar's toggles, the F6 cycle, the pane itself), and a setter. The open kinds and
 * their shares are kept across reloads, per client; `persist: false` is for a drag that sets on
 * every pointer move and writes once, at the end (`persist`).
 *
 * A project's stack is shared by all its sessions, except for the Report panel, which belongs to a
 * project session: `reportSession` is the one whose Report panel the project's stack carries now
 * (the selected one, while it has pages; none otherwise, and then the stack has no Report panel).
 * Whether that panel is open is kept for the session (`closedReportsPreference`), and the stack
 * seen and set here has it in its `open` like any other kind, split off again when set, so callers
 * treat all of a project's kinds alike. The stored stack never holds it.
 *
 * The Questions panel is carried the same way, per question set: `questions` names the owner kind whose stack carries it
 * and the set offered (`offeredQuestionSet`). While that set is not among the closed ones (`closedQuestionSetsPreference`)
 * the stack as read has `questions` open and maximized, and nothing else says it is open, so a new or replacing set
 * opens by itself. It is only ever shown maximized: a stack set with another panel maximized while it is open closes it
 * for its set, and every other write leaves it as it is. `openQuestions` and `closeQuestions` write the closed list.
 */
export function usePanelStacks(
  reportSession?: string,
  questions?: { owner: OwnerKind; set: string | undefined },
): {
  stacks: PanelStacks;
  /** The stacks as they are stored, without what is carried for a session or a set. */
  stored: PanelStacks;
  setStack: (owner: OwnerKind, stack: PanelStack, options?: { persist?: boolean }) => void;
  persist: () => void;
  /** Whether the Questions panel is open for the offered set. */
  questionsOpen: boolean;
  /** Opens the Questions panel for its set. */
  openQuestions: () => void;
  /** Closes the Questions panel for its set. */
  closeQuestions: () => void;
} {
  const stored = stacksPreference.useValue();
  const closedReports = closedReportsPreference.useValue();
  const closedSets = closedQuestionSetsPreference.useValue();
  const reportOpen = reportSession !== undefined && !closedReports.includes(reportSession);
  const questionSet = questions?.set;
  const open = questionsOpen(questionSet, closedSets);
  const questionsOwner = questions?.owner;
  const stacks = useMemo(() => {
    if (!reportOpen && !open) return stored;
    const carry = (owner: OwnerKind, stack: PanelStack): PanelStack => {
      const kinds = OWNER_KINDS[owner].filter((kind) => stack.open.includes(kind) || (kind === "report" && owner === "project" && reportOpen) || (kind === "questions" && open && owner === questionsOwner));
      return { ...stack, open: kinds, ...(open && owner === questionsOwner ? { maximized: "questions" } : {}) };
    };
    return { ...stored, project: carry("project", stored.project), report: carry("report", stored.report) };
  }, [stored, reportOpen, open, questionsOwner]);
  const closeQuestions = useStableHandler(() => {
    if (questionSet !== undefined) closeQuestionSet(questionSet);
  });
  const openQuestions = useStableHandler(() => {
    if (questionSet !== undefined) reopenQuestionSet(questionSet);
  });
  return {
    stacks,
    stored,
    setStack: (owner, stack, options) => {
      const storedStack = stacksPreference.get()[owner];
      // A maximized Report or Terminal panel while the Questions panel is open closes the Questions panel and stays.
      const carriesQuestions = questionSet !== undefined && owner === questionsOwner;
      if (carriesQuestions && stack.maximized !== undefined && stack.maximized !== "questions" && questionsOpen(questionSet, closedQuestionSetsPreference.get())) closeQuestionSet(questionSet);
      let kept: PanelStack = { ...stack, open: stack.open.filter((kind) => kind !== "questions"), maximized: stack.maximized === "questions" ? storedStack.maximized : stack.maximized };
      if ("questions" in kept.shares) kept = { ...kept, shares: Object.fromEntries(Object.entries(kept.shares).filter(([kind]) => kind !== "questions")) };
      if (owner === "project" && reportSession !== undefined) {
        const reportShown = shownKinds(stack, OWNER_KINDS.project).includes("report");
        if (reportShown !== reportOpen) {
          const others = closedReportsPreference.get().filter((id) => id !== reportSession);
          closedReportsPreference.set(reportShown ? others : [...others, reportSession].slice(-MAX_CLOSED_REPORTS));
        }
        kept = { ...kept, open: kept.open.filter((kind) => kind !== "report") };
      }
      stacksPreference.set({ ...stacksPreference.get(), [owner]: kept }, options);
    },
    persist: stacksPreference.persist,
    questionsOpen: open,
    openQuestions,
    closeQuestions,
  };
}
