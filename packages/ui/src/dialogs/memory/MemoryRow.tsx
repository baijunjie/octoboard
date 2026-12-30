import { History, Pencil, Trash2 } from "lucide-react";
import React from "react";

import { ActionMenu } from "../../components/menus/ActionMenu";
import { FadeOverflow } from "../../components/text/FadeOverflow";
import { StatusBadge } from "../../components/status/StatusBadge";
import { useT } from "../../i18n/react";
import { isolate } from "../../i18n/isolate";
import type { MemoryIndexEntry, Session } from "../../protocol";
import { BareButton } from "../../primitives";
import { useSession } from "../../store";
import { MemoryUpdated } from "./MemoryUpdated";

/** One line of a memory: its summary on a line of its own, which fades where it is clipped and never wraps,
 * with the "This machine only" tag after it where the entry has it, and under it when and by whom the entry was last updated. Pressing the line shows the
 * entry; its menu links to the source session and offers editing and deletion. */
export function MemoryRow({ line, selected, flagged, actionsRef, onFocus, onView, onSelectSession, onEdit, onDelete }: {
  line: MemoryIndexEntry;
  selected?: boolean;
  /** The row's action menu button, which focus can be handed to. */
  actionsRef?: React.Ref<HTMLButtonElement>;
  /** Focus has moved into the row. */
  onFocus?: () => void;
  /** Whether entries of this memory can be marked machine-only, and so show the tag: a workspace's, not a project's. */
  flagged: boolean;
  onSelectSession: (session: Session) => void;
  onView: () => void;
  onEdit: () => void;
  onDelete: () => void;
}): React.ReactElement {
  const t = useT();
  const creator = useSession(line.creator_session_id);
  return (
    <li data-memory-entry={line.id} onFocus={onFocus} className="py-1 first:pt-0 last:pb-0">
      <div className={`relative flex items-center gap-2 rounded-lg px-2 ${selected ? "bg-panel-selected" : "hover:bg-panel-hover has-ui-pressed:bg-panel-selected has-[[aria-expanded=true]]:bg-panel-selected"}`}>
        <BareButton onPress={onView} className="flex min-w-0 flex-1 flex-col gap-1 py-2 text-start outline-none before:absolute before:inset-0 before:rounded-lg ui-keyboard-focus:before:ring-2 ui-keyboard-focus:before:ring-focus">
          <span className="relative flex min-w-0 items-center gap-2">
            <FadeOverflow as="span" dir="auto" className="min-w-0 flex-1 font-medium" titleWhenClipped={line.summary}>{line.summary}</FadeOverflow>
            {flagged && line.local && <span className="shrink-0"><StatusBadge>{t("memory.local")}</StatusBadge></span>}
          </span>
          <span className="text-xs text-app-muted">
            <MemoryUpdated updatedAt={line.updated_at} writer={line.updated_by} />
          </span>
        </BareButton>
        <div className="relative">
          <ActionMenu
            triggerRef={actionsRef}
            label={t("memory.row.actions", { summary: isolate(line.summary) })}
            items={[
              { label: t("common.edit"), icon: Pencil, onClick: onEdit },
              ...(creator ? [{
                label: t(creator.status === "archived" ? "memory.sourceHistory" : "memory.openSource"),
                icon: History,
                onClick: () => onSelectSession(creator),
              }] : []),
              "separator",
              { label: t("common.delete"), icon: Trash2, onClick: onDelete, destructive: true },
            ]}
          />
        </div>
      </div>
    </li>
  );
}
