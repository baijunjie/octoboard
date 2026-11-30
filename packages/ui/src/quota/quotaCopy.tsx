import React from "react";

import { FadeOverflow } from "../components/text/FadeOverflow";
import { InlineReference } from "../i18n/InlineReference";
import type { Translate } from "../i18n/catalog";
import { Message } from "../i18n/react";
import type { QuotaWindow } from "../protocol";
import { modelFiveHourLabelKey, modelFiveHourPhraseKey, quotaResetsIn, quotaWindowLabel, quotaWindowPhrase, type QuotaNaming } from "../accounts/quotaFormat";

/** Whether the window is a model's own and names its model (`weekly_model`, `session_model`, `monthly_model` with a
 * label). */
export function namesModel(window: QuotaWindow): window is QuotaWindow & { label: string } {
  return (window.kind === "weekly_model" || window.kind === "session_model" || window.kind === "monthly_model") && !!window.label;
}

/** A piece of a one-line headline that fades at its end where the line is too short, with what it cuts in a tooltip:
 * a box of its own around the fading text, which is the flex item that gives way (by the shrink in `className`) and
 * what the tooltip hangs off (`FadeOverflow` anchors it to the box around its text), so the tooltip opens at the piece
 * rather than over the whole line. */
export function LinePiece({ className = "", ...fade }: { className?: string } & Omit<React.ComponentProps<typeof FadeOverflow>, "as" | "className">): React.ReactElement {
  return (
    <span className={`flex min-w-0 ${className}`}>
      <FadeOverflow as="span" className="min-w-0" {...fade} />
    </span>
  );
}

/** The model a model's own window names, as an inline reference; `undefined` for any other window. `oneLine` keeps it
 * on its line as a piece that gives way first (`QuotaWindowName`), fading at its end, with the full name in a tooltip
 * while it is cut. */
function modelReference(window: QuotaWindow, oneLine = false): React.ReactElement | undefined {
  if (!namesModel(window)) return undefined;
  if (!oneLine) return <InlineReference monospace wrap>{window.label}</InlineReference>;
  return (
    <LinePiece dir="ltr" className="shrink-[1000000]" titleWhenClipped={window.label}>
      <InlineReference monospace>{window.label}</InlineReference>
    </LinePiece>
  );
}

/** A quota window referenced in copy, keeping model values apart from its translated label.
 *
 * `oneLine` is for a line that never wraps, laid out as a flex row with white space kept (`QuotaMeter`'s headline),
 * into which the name goes as pieces of their own that each fade at their end, with the full name in a tooltip while
 * cut: a model's name, which gives way before anything else on the line, and the rest of the window's name, which
 * gives way last (the default shrink of 1, against the far larger shrink of what goes first). */
export function QuotaWindowName({ naming, window, t, oneLine }: { naming: QuotaNaming; window: QuotaWindow; t: Translate; oneLine?: boolean }): React.ReactElement {
  const model = modelReference(window, oneLine);
  const label = quotaWindowLabel(t, naming, window);
  const piece = (text: string) => <LinePiece keepWhiteSpace titleWhenClipped={label}>{text}</LinePiece>;
  if (!model) return oneLine ? piece(label) : <>{label}</>;
  const literal = oneLine ? piece : undefined;
  if (window.kind === "session_model") return <Message id={modelFiveHourLabelKey(naming)} params={{ model }} literal={literal} />;
  return <Message id={window.kind === "monthly_model" ? "quota.window.monthlyModel" : "quota.window.weeklyModel"} params={{ model }} literal={literal} />;
}

/** Rich visible counterpart to the plain `quotaUsedUpSentence`: one sentence saying the account cannot be used for
 * now and why, for the error text under the field that holds the account and for the content of an error alert
 * that refuses the account. */
export function quotaUsedUpMessage(t: Translate, naming: QuotaNaming, account: string, window: QuotaWindow, now: number): React.ReactNode {
  const resets = quotaResetsIn(t, window, now);
  const model = modelReference(window);
  const quota = !model
    ? quotaWindowPhrase(t, naming, window)
    : window.kind === "session_model"
      ? <Message id={modelFiveHourPhraseKey(naming)} params={{ model }} />
      : <Message id={window.kind === "monthly_model" ? "quota.windowPhrase.monthlyModel" : "quota.windowPhrase.weeklyModel"} params={{ model }} />;
  const name = <InlineReference dir="auto" wrap>{account}</InlineReference>;
  return resets
    ? <Message id="quota.accountUsedUp.resets" params={{ account: name, quota, resets }} />
    : <Message id="quota.accountUsedUp" params={{ account: name, quota }} />;
}
