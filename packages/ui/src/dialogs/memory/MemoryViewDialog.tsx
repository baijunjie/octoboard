import { History } from "lucide-react";
import React, { useId } from "react";

import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { Dialog } from "../../components/dialog/Dialog";
import { FadedScroller, useFadeRegion, useScrollFade } from "../../components/scroll/scrollFade";
import type { Session } from "../../protocol";
import { StatusBadge } from "../../components/status/StatusBadge";
import { useT } from "../../i18n/react";
import { Button } from "../../primitives";
import { useSession } from "../../store";
import type { HeldMemory } from "./memoryState";
import { MemoryUpdated } from "./MemoryUpdated";

/** An entry of a memory in full: its summary, the "This machine only" tag where it has one, content, and when and by whom it was last
 * updated. The entry is read from `memory` as it stands, so a session's save shows without reopening the dialog, and a
 * deletion says so and leaves nothing to edit. */
export function MemoryViewDialog({ id, memory, flagged, onSelectSession, onDelete, onEdit, onClose }: {
  id: string;
  /** Whether entries of this memory can be marked machine-only, and so show the tag: a workspace's, not a project's. */
  flagged: boolean;
  memory: HeldMemory;
  onDelete: (summary: string) => void;
  /** Opens the entry's edit form over this dialog. */
  onEdit: () => void;
  onSelectSession: (session: Session) => void;
  onClose: () => void;
}): React.ReactElement {
  const t = useT();
  const region = useFadeRegion({ label: t("memory.field.content") });
  const entry = memory.contents.get(id);
  const titleId = useId();
  const titleRegion = useFadeRegion({ labelledBy: titleId });
  const titleScroll = useScrollFade<HTMLSpanElement>({ region: titleRegion, className: "block max-h-[clamp(3rem,50dvh-7rem,40dvh)] overflow-y-auto" });
  const creator = useSession(entry?.creator_session_id);
  const sourceLabel = t(creator?.status === "archived" ? "memory.sourceHistory" : "memory.openSource");
  return (
    <Dialog
      title={entry ? (
        <span className={`block rounded-md ${titleRegion.insetRing}`}>
          <span {...titleScroll}>
            <span id={titleId}>
              <bdi>{entry.summary}</bdi>
              {flagged && entry.local && <StatusBadge className="ms-2 align-middle">{t("memory.local")}</StatusBadge>}
            </span>
          </span>
        </span>
      ) : t("memory.entry.viewTitle")}
      onClose={onClose}
      resetKey={entry ? creator?.id ?? "unlinked" : "deleted"}
      size="lg"
      footer={entry ? (
        <div className="flex min-w-0 items-center justify-end gap-2">
          <Button type="button" variant="danger-soft" onPress={() => onDelete(entry.summary)}>
            {t("common.delete")}
          </Button>
          <Button type="button" onPress={onEdit}>{t("common.edit")}</Button>
        </div>
      ) : (
        <Button type="button" variant="secondary" onPress={onClose}>{t("common.close")}</Button>
      )}
    >
      <StatusAnnouncer text={entry ? undefined : t("memory.entryDeleted")} />
      {entry ? (
        <>
          <div className="flex items-center justify-between gap-2">
            <p className="min-w-0 text-sm break-words text-app-muted">
              <MemoryUpdated updatedAt={entry.updated_at} writer={entry.updated_by} />
            </p>
            {creator && (
              <Button type="button" iconOnly size="sm" variant="secondary" label={sourceLabel} tooltip={sourceLabel} onPress={() => onSelectSession(creator)}>
                <History className="size-4" />
              </Button>
            )}
          </div>
          <div className={`rounded-lg bg-(--control-fill) ${region.insetRing}`}>
            <FadedScroller region={region} className="max-h-96">
              <pre dir="auto" className="p-3 text-sm break-words whitespace-pre-wrap">{entry.content}</pre>
            </FadedScroller>
          </div>
        </>
      ) : (
        <p className="text-sm text-app-muted">{t("memory.entryDeleted")}</p>
      )}
    </Dialog>
  );
}
