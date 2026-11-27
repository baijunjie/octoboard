import { knownValues } from "./knownValue";

/** The conditions on a script's result that start a task's session, in the order the form offers them. They stand here,
 * as plain strings, so that the store, which reads a task request's script, and the Scheduled tasks page, which words and
 * edits one, share one list; `scheduledTasks/scriptText.ts` checks it against the protocol's `ScriptCondition`. */
export const SCRIPT_CONDITIONS = ["always", "exit_code_zero", "exit_code_nonzero", "stdout_not_empty", "never"] as const;

export type ScriptCondition = (typeof SCRIPT_CONDITIONS)[number];

/** Whether `raw`, the `condition` of a script, is one this client words: a newer daemon may send another, which the form
 * shows as none picked and keeps as it is until one is picked, and which a confirmation is not offered for. */
export const isKnownScriptCondition = knownValues<ScriptCondition>({ always: true, exit_code_zero: true, exit_code_nonzero: true, stdout_not_empty: true, never: true });

/** Whether `raw`, the `kind` of a script's source, is one this client knows (`inline` or `file`): a newer daemon may add
 * another, which the form shows as none picked and a confirmation is not offered for. */
export const isKnownScriptSourceKind = knownValues<"inline" | "file">({ inline: true, file: true });
