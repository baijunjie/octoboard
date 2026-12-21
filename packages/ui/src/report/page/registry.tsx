// The renderers are keyed by component type. A new protocol `Component` that is an input goes into `InputType` and
// `INPUT_TYPES` (`forms/formModel.ts`) and `FIELD_VIEWS` (`forms/fields.tsx`), which `COMPONENT_RENDERERS` spreads;
// every other kind goes into `COMPONENT_RENDERERS`.
import React from "react";

import type { Component } from "../../protocol";
import { isInput } from "../../forms/formModel";
import { ChartView } from "./ChartView";
import { HeadingLevelContext, useChildHeadingLevel } from "./headingLevel";
import { usePageForm } from "../../forms/PageFormContext";
import { PageMarkdown } from "./PageMarkdown";
import { FIELD_VIEWS } from "../../forms/fields";
import { ChoicesView, SubmitView } from "./submitters";
import { CalloutView, CodeView, DiffView, KeyValuesView, StatView } from "./content";
import { CopyableView } from "./copyable";
import { ColumnsView, DividerView, TabsView } from "./layout";
import { TableView } from "./PageTable";

export type ComponentType = Component["type"];

/** What the renderer of one kind is given: its component, typed as that kind. */
export interface ComponentProps<K extends ComponentType> {
  component: Extract<Component, { type: K }>;
}

/** Draws the components of `list` that are shown, one after the other. */
export function Components({ list }: { list: readonly Component[] }): React.ReactElement {
  return <>{list.map((component, index) => <ComponentView key={isInput(component) ? JSON.stringify(component) : index} component={component} />)}</>;
}

function SectionView({ component }: ComponentProps<"section">): React.ReactElement {
  const { Tag, inner } = useChildHeadingLevel(component.heading !== undefined);
  return (
    <section className="flex flex-col gap-4">
      {component.heading !== undefined && <Tag className="-mb-2.5 text-base font-semibold align-match-parent" dir="auto">{component.heading}</Tag>}
      <HeadingLevelContext.Provider value={inner}>
        <Components list={component.children} />
      </HeadingLevelContext.Provider>
    </section>
  );
}

function MarkdownView({ component }: ComponentProps<"markdown">): React.ReactElement {
  return <PageMarkdown text={component.text} imageSources={component.image_sources} />;
}

export const COMPONENT_RENDERERS: { [K in ComponentType]: React.ComponentType<ComponentProps<K>> } = {
  section: SectionView,
  markdown: MarkdownView,
  ...FIELD_VIEWS,
  submit: SubmitView,
  choices: ChoicesView,
  columns: ColumnsView,
  tabs: TabsView,
  divider: DividerView,
  callout: CalloutView,
  key_values: KeyValuesView,
  stat: StatView,
  code: CodeView,
  diff: DiffView,
  copyable: CopyableView,
  table: TableView,
  chart: ChartView,
};

/** One component through its kind's renderer, or nothing while its `visible_when` is not met or for a `type` of a newer
 * daemon, which a page leaves out (`apps/daemon/PROTOCOL.md`). */
export function ComponentView({ component }: { component: Component }): React.ReactElement | null {
  const form = usePageForm();
  if (!form.isShown(component)) return null;
  if (!Object.hasOwn(COMPONENT_RENDERERS, component.type)) return null;
  const Renderer = COMPONENT_RENDERERS[component.type] as React.ComponentType<{ component: Component }>;
  return <Renderer component={component} />;
}
