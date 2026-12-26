// The renderers are keyed by component type. A new protocol `Component` that is an input goes into `InputType` and
// `INPUT_TYPES` (`forms/formModel.ts`) and `FIELD_VIEWS` (`forms/fields.tsx`), which `COMPONENT_RENDERERS` spreads;
// every other kind goes into `COMPONENT_RENDERERS`.
import { SquareDashed } from "lucide-react";
import React, { createContext, useContext } from "react";

import { InlineMarkdown } from "../../components/text/TextMarkdown";
import { Message } from "../../i18n/react";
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

/** Whether `component` is a section with a heading, which has more space above it than other blocks. */
export function isHeadedSection(component: Component): boolean {
  return component.type === "section" && component.heading !== undefined;
}

/** Whether a section is inside another: its heading is a step smaller, still above the titles of tables and charts. */
const NestedSectionContext = createContext(false);

function SectionView({ component }: ComponentProps<"section">): React.ReactElement {
  const { Tag, inner } = useChildHeadingLevel(component.heading !== undefined);
  const nested = useContext(NestedSectionContext);
  return (
    <section className={`flex flex-col gap-4 ${isHeadedSection(component) ? "not-first:mt-4" : ""}`}>
      {component.heading !== undefined && <Tag className={`-mb-1.5 font-semibold align-match-parent ${nested ? "text-base" : "text-lg"}`} dir="auto"><InlineMarkdown text={component.heading} links /></Tag>}
      <HeadingLevelContext.Provider value={inner}>
        <NestedSectionContext.Provider value>
          <Components list={component.children} />
        </NestedSectionContext.Provider>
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

function UnknownComponent({ type }: { type: string }): React.ReactElement {
  return (
    <div role="note" className="flex min-w-0 items-center gap-2 rounded-lg bg-default p-2.5 text-xs text-app-muted">
      <SquareDashed aria-hidden="true" className="size-4 shrink-0">
        <path d="M9.5 9a2.5 2.5 0 1 1 4 2c-1 .7-1.5 1-1.5 2" />
        <path d="M12 16.5h.01" />
      </SquareDashed>
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <Message id="report.unknownComponent" params={{ type: <bdi dir="auto">{type}</bdi> }} />
      </span>
    </div>
  );
}

/** Check visibility before rendering either the component or its placeholder. */
export function ComponentView({ component }: { component: Component }): React.ReactElement | null {
  const form = usePageForm();
  if (!form.isShown(component)) return null;
  if (!Object.hasOwn(COMPONENT_RENDERERS, component.type)) return <UnknownComponent type={component.type} />;
  const Renderer = COMPONENT_RENDERERS[component.type] as React.ComponentType<{ component: Component }>;
  return <Renderer component={component} />;
}
