import React, { useId } from "react";

import { DiagnosticBlock } from "../components/alerts/DiagnosticBlock";
import { BadgeRow } from "../components/status/BadgeRow";
import { StatusBadge } from "../components/status/StatusBadge";
import type { Translate } from "../i18n/catalog";
import { InlineReference } from "../i18n/InlineReference";
import { isolate } from "../i18n/isolate";
import { Message, useT } from "../i18n/react";
import type { ItemPlace, ItemSource, SkippedItem, SkippedItemKind, SkipReason, StandingNotice } from "../protocol";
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

const isKnownPlace = knownValues<ItemPlace>({ library: true, user: true, project: true });

/** Where an item comes from, as a phrase; `undefined` where it is not told or is a place this build does not know. */
function sourceWords(t: Translate, source: ItemSource | undefined): string | undefined {
  if (!source || !isKnownPlace(source.place)) return undefined;
  const agent = isolate(source.agent ?? "");
  const plugin = source.plugin && isolate(source.plugin);
  if (source.place === "library") {
    const place = t("terminal.standingNotice.skipped.source.library");
    return plugin ? t("terminal.standingNotice.skipped.source.plugin", { plugin, place }) : place;
  }
  if (plugin) return t("terminal.standingNotice.skipped.source.plugin", { plugin, place: agent });
  return t(`terminal.standingNotice.skipped.source.${source.place}`, { agent });
}

/** How to use an item left out for its name instead: said only where the one in use is the library's, which the app can
 * turn off. */
function switchWords(t: Translate, item: SkippedItem): string | undefined {
  return item.kept?.place === "library" ? t("terminal.standingNotice.skipped.nameRepeated.switch") : undefined;
}

/** Of an item left out for its name, where the one in use and it come from; `undefined` where either is not known, and
 * where both come from one plugin or one configuration, which cannot be turned off for one of them alone. */
function sameNamed(t: Translate, item: SkippedItem): { kept: string; source: string; howToSwitch?: string } | undefined {
  const kept = item.reason === "name_repeated" ? sourceWords(t, item.kept) : undefined;
  const source = sourceWords(t, item.source);
  if (!kept || !source) return undefined;
  const isStandalone = item.source?.place === "library" && !item.source.plugin;
  return kept === source && !isStandalone ? undefined : { kept, source, howToSwitch: switchWords(t, item) };
}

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

/** Everything said of an item left out, as plain text for speaking: the reason, then for one left out for its name which
 * is in use and how to switch. */
function spokenWords(t: Translate, item: SkippedItem, agent: string): string {
  const reason = reasonWords(t, item, agent);
  const same = sameNamed(t, item);
  if (!same) return reason;
  const { kept, source, howToSwitch } = same;
  return [reason, t("terminal.standingNotice.skipped.nameRepeated.spoken", { kept, source })]
    .concat(howToSwitch ?? [])
    .join(t("common.sentenceSeparator"));
}

/** What a notice says was left out of its session (`StandingNotice.skipped`), as plain text for speaking: each item's name
 * and its reason, then how many more there are. */
export function skippedItemsText(t: Translate, notice: StandingNotice): string {
  const agent = isolate(notice.params.agent ?? "");
  return (notice.skipped ?? [])
    .map((item) => t("terminal.standingNotice.skipped.spoken", { name: isolate(item.name), reason: spokenWords(t, item, agent) }))
    .concat(moreWords(t, notice) ?? [])
    .join(t("common.sentenceSeparator"));
}

/** What a notice says was left out of its session, as a list in the notice's entry: each item's name with its kind, the
 * reason under it, where it comes from (for one left out for its name, also where the one in use does and how to switch),
 * then the agent's or the system's own words where there are any, their block named by that item. An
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
          <BadgeRow id={`${id}-${index}`} className="items-center gap-x-2 text-foreground" below={2}>
            <span dir="auto" className="min-w-0 wrap-anywhere">{item.name}</span>
            {isKnownKind(item.kind) && <StatusBadge>{t(`settings.extensions.kind.${item.kind}`)}</StatusBadge>}
          </BadgeRow>
          <span className="text-app-muted">
            {item.reason === "holds_name_taken"
              ? <Message id="terminal.standingNotice.skipped.holdsNameTaken" params={{ other: <InlineReference dir="auto" wrap>{item.other}</InlineReference> }} />
              : reasonWords(t, item, agent)}
          </span>
          <ItemOrigin item={item} />
          {item.detail && <DiagnosticBlock labelledBy={`${id}-${index}`}>{item.detail}</DiagnosticBlock>}
        </li>
      ))}
      {more && <li className="text-app-muted">{more}</li>}
    </ul>
  );
}

/** Where an item left out comes from; for one left out for its name, beside where the one in use does, then how to use it
 * instead where the app can say. */
function ItemOrigin({ item }: { item: SkippedItem }): React.ReactElement | null {
  const t = useT();
  const same = sameNamed(t, item);
  if (same) {
    return (
      <>
        <span className="text-app-muted">{t("terminal.standingNotice.skipped.inUse", { source: same.kept })}</span>
        <span className="text-app-muted">{t("terminal.standingNotice.skipped.leftOut", { source: same.source })}</span>
        {same.howToSwitch && <span className="text-app-muted">{same.howToSwitch}</span>}
      </>
    );
  }
  const source = sourceWords(t, item.source);
  return source ? <span className="text-app-muted">{t("terminal.standingNotice.skipped.from", { source })}</span> : null;
}
