import { ChevronRight } from "lucide-react";
import React, { useEffect, useId, useRef } from "react";

import { DaemonErrorMessage } from "../components/alerts/DaemonErrorMessage";
import { ErrorAlert } from "../components/alerts/ErrorAlert";
import { errorDetails } from "../components/alerts/errorParts";
import { useHasPainted } from "../components/motion/useHasPainted";
import { useListMotion } from "../components/motion/useListMotion";
import { FadedScroller } from "../components/scroll/scrollFade";
import { CountBadge } from "../components/status/CountBadge";
import { FadeOverflow } from "../components/text/FadeOverflow";
import type { ErrorPresentation } from "../errors/errorPresentation";
import { lacksSummary } from "../errors/daemonMessage";
import { isUncataloguedFailure } from "../errors/uncataloguedFailure";
import { formatFileSize } from "../format/fileSize";
import type { Translate } from "../i18n/catalog";
import { isolate } from "../i18n/isolate";
import { useCurrentLanguage, useT } from "../i18n/react";
import type { ProcessJump } from "./processJump";
import { Button } from "../primitives";

/** The attribute that marks the panel's root, for finding what holds focus. */
export const PANEL_ATTRIBUTE = "data-rail-processes-panel";

/** One line of the panel: a project or a console session with running trees, and where its Processes panel is. */
export interface ProcessRow {
  key: string;
  title: string;
  /** What the title sits in: the console of the project or console session. */
  context?: string;
  count: number;
  /** The memory footprint of the row's processes, summed; absent from a daemon that does not send it. */
  memoryBytes?: number;
  target: ProcessJump;
}

/** The popover's contents: the memory of every row's processes, a failed refresh, then a row for each of `rows`, with
 * its memory. A memory not known is shown as nothing, never as zero, and leaves the total out. A failure the
 * application words says why ahead of the counts being out of date; one it has no words for leaves its own text to
 * Details. */
export function ProcessCounts({ rows, error, focusFirst, onPress }: {
  rows: ProcessRow[];
  error: ErrorPresentation | undefined;
  focusFirst: boolean;
  onPress: (target: ProcessJump) => void;
}): React.ReactElement {
  const t = useT();
  const language = useCurrentLanguage();
  const root = useRef<HTMLDivElement>(null);
  const totalMemory = rows.every((row) => row.memoryBytes !== undefined)
    ? rows.reduce((sum, row) => sum + (row.memoryBytes ?? 0), 0)
    : undefined;
  const listRef = useListMotion<HTMLDivElement>({ descendants: true, fitHeight: true });
  const groups = [
    { key: "consoleSessions", title: "processes.global.consoleSessionsWithCount", rows: rows.filter((row) => "consoleSession" in row.target) },
    { key: "projects", title: "processes.global.projectsWithCount", rows: rows.filter((row) => "project" in row.target) },
  ] as const;
  // A failure already there as the popover opens is part of what it opened with; one that arrives while it is open is
  // announced.
  const hasPainted = useHasPainted();
  useEffect(() => {
    if (focusFirst) root.current?.querySelector<HTMLElement>("ul button")?.focus();
  }, []);
  return (
    <FadedScroller ref={root} {...{ [PANEL_ATTRIBUTE]: "" }} className="flex max-h-[70vh] flex-col gap-1 p-2">
      <div className="flex flex-col gap-1 px-2 py-1.5">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-sm font-semibold">{t("panel.processes.name")}</h2>
          {totalMemory !== undefined && <span className="shrink-0 text-xs text-app-muted tabular-nums">{t("processes.global.totalMemory", { size: formatFileSize(language, totalMemory) })}</span>}
        </div>
        <p className="text-xs text-app-muted">{t("processes.global.openPanelDescription")}</p>
      </div>
      {error !== undefined && (
        <ErrorAlert status="warning" title={t("processes.refreshFailedTitle")} details={errorDetails(error)} announce={hasPainted}>
          {typeof error !== "string" && !isUncataloguedFailure(error) && !lacksSummary(error.code)
            ? <><DaemonErrorMessage error={error} part="summary" />{`${t("common.sentenceSeparator")}${t("processes.global.refreshFailed")}`}</>
            : t("processes.global.refreshFailed")}
        </ErrorAlert>
      )}
      <div ref={listRef} className="relative flex min-w-0 flex-col gap-1">
        {groups.filter((group) => group.rows.length > 0).map((group) => (
          <ProcessGroup key={group.key} groupKey={group.key} title={t(group.title, { count: group.rows.length })} rows={group.rows} onPress={onPress} />
        ))}
      </div>
    </FadedScroller>
  );
}

/** A row's name for assistive technology: where it is, how many processes run there and, when known, their memory
 * (`size`, as shown). */
function rowLabel(t: Translate, row: ProcessRow, size: string | undefined): string {
  const name = isolate(row.title);
  if (row.context === undefined) {
    return size === undefined
      ? t("processes.global.show", { name, count: row.count })
      : t("processes.global.showWithMemory", { name, count: row.count, size });
  }
  const console = isolate(row.context);
  return size === undefined
    ? t("processes.global.showIn", { name, console, count: row.count })
    : t("processes.global.showInWithMemory", { name, console, count: row.count, size });
}

function ProcessGroup({ groupKey, title, rows, onPress }: {
  groupKey: string;
  title: string;
  rows: ProcessRow[];
  onPress: (target: ProcessJump) => void;
}): React.ReactElement {
  const t = useT();
  const language = useCurrentLanguage();
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-1">
      <h3 id={headingId} data-list-motion={`heading:${groupKey}`} className="px-2 pt-2 text-xs font-medium text-app-muted">{title}</h3>
      <ul className="relative flex min-w-0 flex-col gap-1">
        {rows.map((row) => {
          const size = row.memoryBytes === undefined ? undefined : formatFileSize(language, row.memoryBytes);
          return (
            <li key={row.key} data-list-motion={row.key} className="min-w-0">
              <Button variant="ghost" size="sm" className="h-auto min-h-0 w-full justify-start gap-2 rounded-lg px-2 py-1.5 font-normal"
                label={rowLabel(t, row, size)}
                onPress={() => onPress(row.target)}>
                <span className="flex min-w-0 flex-1 flex-col text-start">
                  <FadeOverflow as="span" dir="auto" className="block font-semibold" titleWhenClipped={row.title}>{row.title}</FadeOverflow>
                  {row.context !== undefined && <FadeOverflow as="span" dir="auto" className="block text-xs text-app-muted" titleWhenClipped={row.context}>{row.context}</FadeOverflow>}
                </span>
                {size !== undefined && <span className="shrink-0 text-xs text-app-muted tabular-nums">{size}</span>}
                <CountBadge count={row.count} color="success" />
                <ChevronRight className="-me-0.5 size-3.5 shrink-0 text-app-muted rtl:-scale-x-100" />
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
