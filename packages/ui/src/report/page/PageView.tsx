import React, { useMemo } from "react";

import { InlineMarkdown } from "../../components/text/TextMarkdown";
import type { Component, Page, PageContent } from "../../protocol";
import { HeadingLevelContext } from "./headingLevel";
import { PageFormContext, type PageFormState } from "../../forms/PageFormContext";
import { PageTablesContext, tableNumbers } from "./PageTable";
import { Components } from "./registry";
import { defaultValues, questionFields, pageVisibility, valuesOfSubmission } from "../../forms/formModel";
import { PageDescription } from "./PageMarkdown";

/** The kinds that submit a form, which a page that was never submitted no longer draws. */
const SUBMITTERS: ReadonlySet<Component["type"]> = new Set(["submit", "choices"]);

/**
 * One page's content, read-only: a page is a report, and what the user is asked goes through the Questions card. A page
 * stored with a form before then shows its fields as values to read, with nothing to edit or press. One with a
 * `submission` shows what it was submitted with, the pressed submitter included (drawn unavailable, as it was once
 * sent), the same in every window and after a reload; one never submitted shows the fields' defaults and draws no
 * submitter.
 */
export function PageView({ content, submission }: { content: PageContent; submission: Page["submission"] }): React.ReactElement {
  const values = useMemo(() => (submission ? valuesOfSubmission(content, submission) : defaultValues(content)), [content, submission]);
  const tables = useMemo(() => tableNumbers(content.body), [content]);
  const questions = useMemo(() => questionFields(content), [content]);
  const isShown = useMemo(() => {
    const visible = pageVisibility(content, values, questions);
    return (component: Component) => (submission !== null || !SUBMITTERS.has(component.type)) && visible(component);
  }, [content, values, questions, submission]);

  const form: PageFormState = {
    values,
    setValue: () => {},
    issues: new Map(),
    locked: true,
    checkPattern: () => {},
    renderDescription: (text) => <PageDescription text={text} />,
    submission,
    isShown,
    answerNames: questions.answers,
  };

  return (
    <PageFormContext.Provider value={form}>
      <div className="@container flex flex-col gap-6">
        {content.title !== undefined && <h3 className="-mb-2 text-xl font-semibold tracking-tight align-match-parent [overflow-wrap:anywhere]" dir="auto"><InlineMarkdown text={content.title} links /></h3>}
        <HeadingLevelContext.Provider value={content.title !== undefined ? 3 : 2}>
          <PageTablesContext.Provider value={tables}>
            <Components list={content.body} />
          </PageTablesContext.Provider>
        </HeadingLevelContext.Provider>
      </div>
    </PageFormContext.Provider>
  );
}
