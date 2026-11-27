import React, { useId } from "react";

import { DiagnosticBlock } from "../components/alerts/DiagnosticBlock";
import { TextDisclosure } from "../components/disclosure/TextDisclosure";
import { useT } from "../i18n/react";
import type { ScriptOutcome } from "../protocol";

/** What a run's script came to, under the run's own outcome: one quiet line saying how it ended (its exit code, a signal,
 * a timeout, or that it could not be started) and, for a script that ended, whether its condition held (`showCondition`;
 * left out where the run's own words already say it did not), and, where there is anything to read, a `TextDisclosure`
 * folded away to begin with and flush with the line above (`code`), holding each stream the script wrote to as the tail the daemon kept (the last of it, with a
 * line saying earlier output was cut where it was) in a bounded block that scrolls on its own and copies whole
 * (`DiagnosticBlock`), so a long output cannot stretch the page; a script that could not be started holds the reason the
 * system gave there instead. The output is shown as written, plain, never Markdown or links. */
export function RunScriptResult({ script, showCondition }: { script: ScriptOutcome; showCondition: boolean }): React.ReactElement {
  const t = useT();
  const triggerId = useId();
  const stdoutId = useId();
  const stderrId = useId();
  const { end } = script;
  const ended =
    end.kind === "exited"
      ? end.code === null ? t("scheduledTasks.runs.script.signal") : t("scheduledTasks.runs.script.exited", { code: end.code })
      : end.kind === "timed_out" ? t("scheduledTasks.runs.script.timedOut") : end.kind === "could_not_start" ? t("scheduledTasks.runs.script.couldNotStart") : undefined;
  const condition = end.kind === "exited" && showCondition ? t(script.condition_held ? "scheduledTasks.runs.script.conditionHeld" : "scheduledTasks.runs.script.conditionNotHeld") : undefined;
  const reason = end.kind === "could_not_start" && end.message.trim() !== "" ? end.message : undefined;
  const streams = [
    { id: stdoutId, label: t("scheduledTasks.runs.script.stdout"), tail: script.stdout_tail, cut: script.stdout_cut },
    { id: stderrId, label: t("scheduledTasks.runs.script.stderr"), tail: script.stderr_tail, cut: script.stderr_cut },
  ].filter((stream) => stream.tail !== "");
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm">
      {ended !== undefined && <p className="min-w-0 text-app-muted [overflow-wrap:anywhere]">{condition === undefined ? ended : t("scheduledTasks.runs.script.summary", { end: ended, condition })}</p>}
      {(streams.length > 0 || reason !== undefined) && (
        <TextDisclosure code id={triggerId} label={t(reason !== undefined ? "scheduledTasks.runs.script.reason" : "scheduledTasks.runs.script.output")}>
          <div className="flex min-w-0 flex-col gap-3">
            {reason !== undefined && <DiagnosticBlock dir="auto" wrap labelledBy={triggerId}>{reason}</DiagnosticBlock>}
            {streams.map((stream) => (
              <div key={stream.id} className="flex min-w-0 flex-col gap-1">
                <p id={stream.id} className="text-app-muted">{stream.label}</p>
                {stream.cut && <p className="text-xs text-app-muted">{t("scheduledTasks.runs.script.cut")}</p>}
                <DiagnosticBlock dir="auto" wrap labelledBy={stream.id} failedText={t("scheduledTasks.runs.script.copyFailed")}>{stream.tail}</DiagnosticBlock>
              </div>
            ))}
          </div>
        </TextDisclosure>
      )}
    </div>
  );
}
