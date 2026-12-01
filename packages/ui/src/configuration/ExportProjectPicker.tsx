import { SearchX } from "lucide-react";
import React from "react";

import { StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { FlatCard } from "../components/card/FlatCard";
import { FadeOverflow } from "../components/text/FadeOverflow";
import { useListMotion } from "../components/motion/useListMotion";
import { EmptyPanel } from "../components/panel/EmptyPanel";
import { useScrollFade } from "../components/scroll/scrollFade";
import { useT } from "../i18n/react";
import { Button, Checkbox, liveAnnouncerProps } from "../primitives";
import type { Project } from "../protocol";
import { applyProjectFilter, type FilterUpdate, isFiltering, type ProjectFilter, ProjectFilterButton, ProjectFilterSummary } from "../sidebar/ProjectFilter";

/**
 * Which of one console's projects an export holds: a `FlatCard` whose header counts them and holds the list's
 * controls, over the list, which scrolls inside the frame past a height so the dialog's later options stay near. Every
 * project is chosen until the user leaves it out: the dialog holds the projects left out (`excluded`), so a project
 * added while the dialog is open is chosen like the rest. The list is narrowed by the same filter as the sidebar's
 * Projects heading (`applyProjectFilter`: the keyword a name must contain and the tags it must all carry), kept here and
 * starting empty, and the filter only narrows what is shown: a project it hides stays chosen or left out as it was, and
 * the count covers them all. Select all and Deselect all act on the projects shown.
 */
export function ExportProjectPicker({
  projects,
  excluded,
  onExcludedChange,
  filter: stored,
  onFilterChange,
}: {
  /** The console's projects, in the order shown. */
  projects: Project[];
  excluded: ReadonlySet<string>;
  onExcludedChange: (excluded: Set<string>) => void;
  filter: ProjectFilter;
  onFilterChange: (update: FilterUpdate) => void;
}): React.ReactElement {
  const t = useT();
  const listRef = useListMotion<HTMLDivElement>();
  const fade = useScrollFade({ ref: listRef, className: "relative flex max-h-60 flex-col gap-2 overflow-y-auto px-4 py-3" });
  const { vocabulary, filter, shown } = applyProjectFilter(projects, stored);
  const selected = projects.filter((p) => !excluded.has(p.id)).length;
  const allShownChosen = shown.every((p) => !excluded.has(p.id));
  const noMatch = shown.length === 0 ? t("sidebar.filter.noMatch") : undefined;

  const setChosen = (ids: string[], chosen: boolean) => {
    const next = new Set(excluded);
    for (const id of ids) {
      if (chosen) next.delete(id);
      else next.add(id);
    }
    onExcludedChange(next);
  };

  return (
    // The header holds Select all, the count, the filter in force and the filter button at the end; only the filter
    // strip gives way in a narrow window, clipping with a fade.
    <FlatCard>
      <FlatCard.Header compact className="flex items-center gap-2">
        {/* Select all first, its label over the boxes it acts on (the button's own inset taken back), then the count as
            the card's heading: the bare fraction on screen, drawn left to right as a count is, the full sentence to a screen reader. */}
        {shown.length > 0 && (
          <span className="-ms-2 flex shrink-0">
            <Button size="xs" variant="ghost" onPress={() => setChosen(shown.map((p) => p.id), !allShownChosen)}>
              {t(allShownChosen ? "configuration.export.projects.deselectAll" : "configuration.export.projects.selectAll")}
            </Button>
          </span>
        )}
        <FlatCard.Heading quiet className="shrink-0 tabular-nums">
          <span aria-hidden="true" dir="ltr">{t("configuration.export.projects.fraction", { count: selected, total: projects.length })}</span>
          <span className="sr-only">{t("configuration.export.projects", { count: selected, total: projects.length })}</span>
        </FlatCard.Heading>
        {isFiltering(filter) ? <ProjectFilterSummary filter={filter} /> : <span className="flex-1" />}
        <span className="flex shrink-0">
          <ProjectFilterButton filter={filter} vocabulary={vocabulary} onChange={onFilterChange} />
        </span>
      </FlatCard.Header>
      {/* The filter popover is modal and hides the dialog from assistive technology while the keyword is typed;
          React Aria keeps a mounted live announcer exposed, so a filter matching nothing is still heard. */}
      <div {...liveAnnouncerProps()}>
        <StatusAnnouncer text={noMatch} />
      </div>
      {noMatch ? (
        <EmptyPanel compact silent icon={SearchX} message={noMatch} />
      ) : (
        <div {...fade}>
          {shown.map((project) => (
            <div key={project.id} data-list-motion={project.id} className="flex">
              {/* A name stays on one line and clips with a fade, as project names do elsewhere; the label takes the row's
                  width so the clip lands at the card's edge. */}
              <Checkbox
                variant="secondary"
                className="min-w-0 flex-1"
                contentClassName="w-full min-w-0"
                labelClassName="flex min-w-0 flex-1"
                selected={!excluded.has(project.id)}
                onSelectedChange={(on) => setChosen([project.id], on)}
              >
                <FadeOverflow dir="auto" className="min-w-0 flex-1" titleWhenClipped={project.name}>{project.name}</FadeOverflow>
              </Checkbox>
            </div>
          ))}
        </div>
      )}
    </FlatCard>
  );
}
