import React, { useId, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { isUnkeepable, unkeepableMessage } from "../process/processes";
import { ProcessCommand, ProcessTreeDetails, StopGlyph } from "../process/ProcessTreeDetails";
import { useT } from "../i18n/react";
import type { ProcessTree } from "../protocol";
import { useDaemonStore } from "../store";
import type { ConsequenceLine } from "../components/dialog/ConfirmConsequences";
import { OptionDetails } from "../components/form/OptionDetails";
import { Checkbox } from "../primitives";

/** One process tree an archive stops while selected: the command on one line is the checkbox's
 * label, with the whole command as its tooltip when the line cuts it, and under it a disclosure of
 * where it works and what it is doing. A tree that cannot be kept passes `unavailable`, the reason: its box stays checked,
 * focusable and faded, a press does nothing, and the reason is its tooltip and description. */
function StopOption({ tree, isSelected, onChange, unavailable }: {
  tree: ProcessTree;
  isSelected: boolean;
  onChange: (selected: boolean) => void;
  unavailable?: string;
}): React.ReactElement {
  const t = useT();
  const optionId = useId();
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
      <div id={optionId} className="col-span-2 grid grid-cols-subgrid">
        <Checkbox variant="secondary" className="col-span-2 grid min-w-0 grid-cols-subgrid gap-x-[normal]" contentClassName="col-span-2 grid min-h-6 min-w-0 grid-cols-subgrid gap-x-[normal]" labelClassName="min-w-0" selected={isSelected} onSelectedChange={onChange} unavailable={unavailable}>
          <ProcessCommand tree={tree} leading={isSelected ? <StopGlyph /> : undefined} />
        </Checkbox>
      </div>
      <div className="col-start-2 min-w-0">
        <OptionDetails describedBy={optionId} name={t("processes.details")}>
          <ProcessTreeDetails tree={tree} />
        </OptionDetails>
      </div>
    </div>
  );
}

/** One tree that is always stopped, such as a console session's in an archive or a project process in a project's removal: a row of its own, with no checkbox, since
 * there is no choice to make (a disabled checkbox would show an option the user cannot reach, and drop out
 * of the Tab order), with the same details disclosure under it. */
export function StoppedRow({ tree }: { tree: ProcessTree }): React.ReactElement {
  const t = useT();
  const rowId = useId();
  return (
    <div className="flex flex-col gap-1">
      <div id={rowId} className="min-h-6">
        <ProcessCommand tree={tree} leading={<StopGlyph />} />
      </div>
      <OptionDetails describedBy={rowId} name={t("processes.details")}>
        <ProcessTreeDetails tree={tree} />
      </OptionDetails>
    </div>
  );
}

/** The processes an archive can stop. Each checkbox starts selected; unchecked trees are sent as
 * `keep_process_ids`. Choices are kept by tree id across inspections, and a new tree starts selected.
 * A console session offers no Keep, so its trees are listed apart as rows that are stopped whatever is
 * chosen, under a line saying so, and count as stopped. A tree the daemon says cannot be kept is a checkbox that stays
 * checked and is unavailable, with the reason as its tooltip and description, and is never sent in `keep_process_ids`: a
 * Keep sent for it would be refused and nothing archived. It closes the list of trees that can be kept, and with none it
 * stands alone, without the lead that invites unchecking. */
export function useProcessStopping(processes: ProcessTree[]): {
  choices: { keep_process_ids?: string[] };
  consequences: ConsequenceLine[];
  extraControl: React.ReactNode;
} {
  const t = useT();
  const alwaysIds = useDaemonStore(useShallow((s) => processes
    .filter((tree) => tree.session_id !== undefined && s.sessions.get(tree.session_id)?.kind === "console")
    .map((tree) => tree.id)));
  const [keptIds, setKeptIds] = useState<ReadonlySet<string>>(new Set());
  const always = processes.filter((tree) => alwaysIds.includes(tree.id));
  const unkeepable = processes.filter((tree) => !alwaysIds.includes(tree.id)).filter(isUnkeepable);
  const keepable = processes.filter((tree) => !alwaysIds.includes(tree.id) && !isUnkeepable(tree));
  const unkeepableOptions = unkeepable.map((tree) => (
    <StopOption key={tree.id} tree={tree} isSelected onChange={() => {}} unavailable={t(unkeepableMessage(tree))} />
  ));
  const kept = keepable.filter((tree) => keptIds.has(tree.id));
  const stopped = processes.length - kept.length;
  return {
    choices: kept.length > 0 ? { keep_process_ids: kept.map((tree) => tree.id) } : {},
    consequences: [
      ...(stopped > 0 ? [{ key: "processesStopped", text: t("dialog.archiveSession.processesStopped", { count: stopped }) }] : []),
      ...(kept.length > 0 ? [{ key: "processesKept", text: t("dialog.archiveSession.processesKept", { count: kept.length }) }] : []),
    ],
    extraControl: (
      <div className="flex min-w-0 flex-col gap-3">
        {keepable.length > 0 && (
          <div className="flex min-w-0 flex-col gap-2">
            <p>{t("dialog.archiveSession.processesStopLead")}</p>
            <div className="flex min-w-0 flex-col gap-2">
              {keepable.map((tree) => (
                <StopOption
                  key={tree.id}
                  tree={tree}
                  isSelected={!keptIds.has(tree.id)}
                  onChange={(selected) => setKeptIds((current) => {
                    const next = new Set(current);
                    if (selected) next.delete(tree.id);
                    else next.add(tree.id);
                    return next;
                  })}
                />
              ))}
              {unkeepableOptions}
            </div>
          </div>
        )}
        {keepable.length === 0 && unkeepable.length > 0 && (
          <div className="flex min-w-0 flex-col gap-2">
            {unkeepableOptions}
          </div>
        )}
        {always.length > 0 && (
          <div className="flex min-w-0 flex-col gap-2">
            <p>{t("dialog.archiveSession.processesConsoleLead")}</p>
            <div className="flex min-w-0 flex-col gap-2">
              {always.map((tree) => <StoppedRow key={tree.id} tree={tree} />)}
            </div>
          </div>
        )}
      </div>
    ),
  };
}
