const hints = {
  same: "dialog.project.sameHint",
  matched: "dialog.project.linkHint",
  different: "dialog.project.differentHint",
  unknown: "dialog.project.unknownHint",
  empty: "dialog.project.emptyHint",
  missing: "dialog.project.moveHint",
  occupied: "dialog.project.occupiedHint",
  unavailable: "dialog.project.unavailableHint",
} as const;

/** Unknown assessments cannot authorize a write, even if the destination exists. */
export function migrationAction(check?: string) {
  if (!check) return undefined;
  const copy = check === "copy" || check === "copy_empty";
  const destination = check === "copy_empty" ? "empty" : check === "copy" ? "missing" : check;
  if (!Object.hasOwn(hints, destination)) return undefined;
  const move = destination === "empty" || destination === "missing";
  const confirm = copy ? "dialog.project.copyFiles" : move ? "dialog.project.moveFiles" : "dialog.project.relink";
  return {
    hint: hints[destination as keyof typeof hints],
    copy,
    allowed: check !== "occupied" && check !== "unavailable",
    verify: check === "unknown" || check === "different",
    move,
    confirm,
  } as const;
}
