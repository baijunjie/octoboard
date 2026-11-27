import { TIMEOUT_UNITS, type TimeoutUnit } from "../format/duration";
import { basename, type PathStyle } from "../format/hostPath";
import type { PlainMessageKey } from "../i18n/catalog";
import type { ScheduledTaskScript, ScriptCondition as WireCondition } from "../protocol";
import { SCRIPT_CONDITIONS, type ScriptCondition } from "../values/scriptCondition";

// The shared list of conditions and the protocol's `ScriptCondition` name the same ones: a condition in either and not the
// other fails type-checking, the first line for the list holding a condition the protocol lacks, the second for the reverse.
SCRIPT_CONDITIONS satisfies readonly WireCondition[];
true satisfies WireCondition extends ScriptCondition ? true : false;
// Likewise the source kinds `isKnownScriptSourceKind` lists.
true satisfies ScheduledTaskScript["source"]["kind"] extends "inline" | "file" ? true : false;

/** The words of each condition, as the form's choice and the confirmation of a task change give it. */
export const SCRIPT_CONDITION_LABELS: Record<ScriptCondition, PlainMessageKey> = {
  always: "scheduledTasks.script.condition.always",
  exit_code_zero: "scheduledTasks.script.condition.exitCodeZero",
  exit_code_nonzero: "scheduledTasks.script.condition.exitCodeNonzero",
  stdout_not_empty: "scheduledTasks.script.condition.stdoutNotEmpty",
  never: "scheduledTasks.script.condition.never",
};

/** The default timeout of a script a form starts, in seconds, as the agents' tools leave it
 * (`DEFAULT_SCRIPT_TIMEOUT_SECONDS`). */
export const DEFAULT_TIMEOUT_SECONDS = 600;

/** The least and the most the daemon accepts as a script's timeout, in seconds (`SCRIPT_TIMEOUT_MIN_SECONDS` and
 * `SCRIPT_TIMEOUT_MAX_SECONDS`). */
export const MIN_TIMEOUT_SECONDS = 1;
export const MAX_TIMEOUT_SECONDS = 86_400;

/** The most a timeout may be in `unit`, as the number field's bound. */
export function maxTimeout(unit: TimeoutUnit): number {
  return Math.floor(MAX_TIMEOUT_SECONDS / TIMEOUT_UNITS[unit]);
}

/** The arguments a file script's field holds, one per line: lines of only whitespace are left out. */
export function argsOf(text: string): string[] {
  return text.split("\n").map((line) => line.replace(/\r$/, "")).filter((line) => line.trim() !== "");
}

/** What names a task that has neither a name nor a prompt: its script's first line of text, else its file's name, the last
 * part of its path as the daemon host (`style`) writes paths. */
export function scriptName(script: ScheduledTaskScript | null | undefined, style: PathStyle): string {
  if (!script) return "";
  // A source of a kind this client does not know (a newer daemon's) names nothing.
  if (script.source.kind === "file") return basename(script.source.path.trim(), style);
  if (script.source.kind !== "inline") return "";
  return script.source.text.split(/\r?\n/).map((line) => line.trim()).find((line) => line !== "") ?? "";
}
