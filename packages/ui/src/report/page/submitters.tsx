// The submitting components of a stored page. No page is submitted any more: a page is always locked, so they are drawn
// only on a page that was submitted before then, as disabled buttons with the one that was pressed marked.
import React, { useId } from "react";

import { InlineMarkdown } from "../../components/text/TextMarkdown";
import { useT } from "../../i18n/react";
import { Button, Label } from "../../primitives";
import type { Component } from "../../protocol";
import { usePageForm } from "../../forms/PageFormContext";

type Of<K extends "submit" | "choices"> = Extract<Component, { type: K }>;

export function SubmitView({ component }: { component: Of<"submit"> }): React.ReactElement {
  const t = useT();
  const { submission } = usePageForm();
  const named = component.name !== undefined && component.value !== undefined;
  // The button that sent the submission is the one drawn as pressed; with none named, they all are.
  const sent = submission !== null && (!named || submission[component.name!] === component.value);
  return (
    <Button variant={sent ? "primary" : "secondary"} disabled current={sent && named}>
      <span dir={component.label === undefined ? undefined : "auto"}>{component.label === undefined ? t("report.submit") : <InlineMarkdown text={component.label} />}</span>
    </Button>
  );
}

export function ChoicesView({ component }: { component: Of<"choices"> }): React.ReactElement {
  const { submission } = usePageForm();
  const labelId = useId();
  return (
    <div role="group" aria-labelledby={component.label ? labelId : undefined} className="flex flex-col gap-1.5">
      {component.label && <Label id={labelId} dir="auto" className="align-match-parent"><InlineMarkdown text={component.label} /></Label>}
      <div className="flex flex-wrap gap-2">
        {component.options.map((option) => {
          const sent = submission?.[component.name] === option.value;
          return (
            <Button key={option.value} variant={sent ? "primary" : "secondary"} disabled current={sent}>
              <span dir="auto"><InlineMarkdown text={option.label ?? option.value} /></span>
            </Button>
          );
        })}
      </div>
    </div>
  );
}
