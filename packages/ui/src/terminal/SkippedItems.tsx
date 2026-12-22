import React, { useId } from "react";

import { DiagnosticBlock } from "../components/alerts/DiagnosticBlock";
import { StatusBadge } from "../components/status/StatusBadge";
import type { Translate } from "../i18n/catalog";
import { InlineReference } from "../i18n/InlineReference";
import { isolate } from "../i18n/isolate";
import { Message, useT } from "../i18n/react";
import type { SkippedItem, SkippedItemKind, SkipReason, StandingNotice } from "../protocol";
import { knownValues } from "../values/knownValue";

const isKnownKind = knownValues<SkippedItemKind>({ skill: true, agent: true, command: true });
const isKnownReason = knownValues<SkipReason>({
  name_taken: true,
  name_repeated: true,
  turned_off: true,
  not_accepted: true,
  runs_commands: true,
  own_hooks: true,
  outside_project: true,
  name_unusable: true,
  unreadable: true,
  not_prepared: true,
  holds_name_taken: true,
  no_room: true,
  not_confirmed: true,
});

/** Why an item was left out, as a sentence about it; a reason this build does not know (a newer daemon's) says only that
 * it was. `agent` is the agent's name, isolated. */
function reasonWords(t: Translate, item: SkippedItem, agent: string): string {
  switch (isKnownReason(item.reason) ? item.reason : undefined) {
    case "name_taken": return t("terminal.standingNotice.skipped.nameTaken", { agent });
    case "name_repeated": return t("terminal.standingNotice.skipped.nameRepeated");
    case "turned_off": return t("terminal.standingNotice.skipped.turnedOff", { agent });
    case "not_accepted": return t("terminal.standingNotice.skipped.notAccepted", { agent });
    case "runs_commands": return t("terminal.standingNotice.skipped.runsCommands", { agent });
    case "own_hooks": return t("terminal.standingNotice.skipped.ownHooks", { agent });
    case "outside_project": return t("terminal.standingNotice.skipped.outsideProject");
    case "name_unusable": return t("terminal.standingNotice.skipped.nameUnusable", { agent });
    case "unreadable": return t("terminal.standingNotice.skipped.unreadable");
    case "not_prepared": return t("terminal.standingNotice.skipped.notPrepared", { agent });
    case "holds_name_taken": return t("terminal.standingNotice.skipped.holdsNameTaken", { other: isolate(item.other ?? "") });
    case "no_room": return t("terminal.standingNotice.skipped.noRoom", { agent });
    case "not_confirmed": return t("terminal.standingNotice.skipped.notConfirmed", { agent });
    case undefined: return t("terminal.standingNotice.skipped.unknownReason");
  }
}

/** How many items were left out beyond those the notice lists, where there are any. */
function moreWords(t: Translate, notice: StandingNotice): string | undefined {
  return notice.params.more && t("terminal.standingNotice.skipped.more", { count: Number(notice.params.more) });
}

/** What a notice says was left out of its session (`StandingNotice.skipped`), as plain text for speaking: each item's name
 * and its reason, then how many more there are. */
export function skippedItemsText(t: Translate, notice: StandingNotice): string {
  const agent = isolate(notice.params.agent ?? "");
  return (notice.skipped ?? [])
    .map((item) => t("terminal.standingNotice.skipped.spoken", { name: isolate(item.name), reason: reasonWords(t, item, agent) }))
    .concat(moreWords(t, notice) ?? [])
    .join(t("common.sentenceSeparator"));
}

/** What a notice says was left out of its session, as a list in the notice's entry: each item's name with its kind, the
 * reason under it, then the agent's or the system's own words where there are any, their block named by that item. An
 * item of a kind this build does not know is its name alone. */
export function SkippedItems({ notice }: { notice: StandingNotice }): React.ReactElement | null {
  const t = useT();
  const id = useId();
  if (!notice.skipped?.length) return null;
  const agent = isolate(notice.params.agent ?? "");
  const more = moreWords(t, notice);
  return (
    <ul className="mt-1 flex flex-col gap-2">
      {notice.skipped.map((item, index) => (
        <li key={index} className="flex flex-col gap-0.5">
          <span id={`${id}-${index}`} className="flex flex-wrap items-center gap-x-2 text-foreground">
            <span dir="auto" className="min-w-0 wrap-anywhere">{item.name}</span>
            {isKnownKind(item.kind) && <StatusBadge>{t(`settings.extensions.kind.${item.kind}`)}</StatusBadge>}
          </span>
          <span className="text-app-muted">
            {item.reason === "holds_name_taken"
              ? <Message id="terminal.standingNotice.skipped.holdsNameTaken" params={{ other: <InlineReference dir="auto" wrap>{item.other}</InlineReference> }} />
              : reasonWords(t, item, agent)}
          </span>
          {item.detail && <DiagnosticBlock labelledBy={`${id}-${index}`}>{item.detail}</DiagnosticBlock>}
        </li>
      ))}
      {more && <li className="text-app-muted">{more}</li>}
    </ul>
  );
}
