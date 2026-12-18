import { useMemo } from "react";

import { ownerKey, type AsideOwner } from "../layout/asideOwner";
import type { PanelKind } from "../layout/panelKind";
import { contentKeyOf } from "../panels/PanelStack";
import { shellScopeKey, type ShellTerminalScope } from "../terminal/shell/shellTerminalScope";

/** The sessions the Report, Questions and Processes panels follow. */
export interface Following {
  reportSessionId?: string | undefined;
  questionSet?: string | undefined;
  followedProcessSession?: string | undefined;
}

/** What a panel's content is of, for `usePanelFlash`: the card's `contentKey` (the owner's `ownerKey`, the Terminal
 * panel's `shellScopeKey`), and for the kinds whose content also follows a session, that session: the Report panel's, the
 * Questions panel's set, the Processes panel's followed session (not its filter, which the user changes in the panel). */
export function flashKey(kind: PanelKind, ownerId: string | undefined, scopeId: string, { reportSessionId, questionSet, followedProcessSession }: Following): string {
  const following = kind === "report" ? reportSessionId : kind === "questions" ? questionSet : kind === "processes" ? followedProcessSession : undefined;
  return `${contentKeyOf(kind, ownerId, scopeId)}|${following ?? ""}`;
}

const NO_KEYS: Record<string, string> = {};

/** The `flashKey` of each of `kinds`, by kind; none while no owner holds the pane. Memoized on the primitives it is made
 * of, so the layout hook that calls it keeps the memoization the React Compiler gives it, and the object keeps its
 * identity until a key changes. */
export function useFlashKeys(kinds: readonly PanelKind[], owner: AsideOwner | undefined, terminalScope: ShellTerminalScope | undefined, { reportSessionId, questionSet, followedProcessSession }: Following): Record<string, string> {
  const kindsId = kinds.join(",");
  const ownerId = ownerKey(owner);
  const scopeId = terminalScope ? shellScopeKey(terminalScope) : "";
  const held = owner !== undefined;
  return useMemo(() => {
    if (!held || kindsId === "") return NO_KEYS;
    const following = { reportSessionId, questionSet, followedProcessSession };
    return Object.fromEntries(kindsId.split(",").map((kind) => [kind, flashKey(kind as PanelKind, ownerId, scopeId, following)]));
  }, [kindsId, held, ownerId, scopeId, reportSessionId, questionSet, followedProcessSession]);
}
