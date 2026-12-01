import { SearchX } from "lucide-react";
import React from "react";

import { StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { FlatCard } from "../components/card/FlatCard";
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
    // The header names the card with the count, then the filter in force, Select all and the filter button at the end.
    // The buttons keep their width and the count wraps, so a long label in a narrow window never runs over them.
    <FlatCard>
      <FlatCard.Header className="flex items-center gap-2">
        <FlatCard.Heading className="min-w-0 break-words">
          {t("configuration.export.projects", { count: selected, total: projects.length })}
        </FlatCard.Heading>
        {isFiltering(filter) ? <ProjectFilterSummary filter={filter} /> : <span className="flex-1" />}
        {shown.length > 0 && (
          <span className="flex shrink-0">
            <Button size="xs" variant="ghost" onPress={() => setChosen(shown.map((p) => p.id), !allShownChosen)}>
              {t(allShownChosen ? "configuration.export.projects.deselectAll" : "configuration.export.projects.selectAll")}
            </Button>
          </span>
        )}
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
              <Checkbox
                variant="secondary"
                className="w-fit min-w-0"
                dir="auto"
                selected={!excluded.has(project.id)}
                onSelectedChange={(on) => setChosen([project.id], on)}
              >
                {project.name}
              </Checkbox>
            </div>
          ))}
        </div>
      )}
    </FlatCard>
  );
}
