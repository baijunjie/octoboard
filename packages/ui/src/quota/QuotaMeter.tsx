import React from "react";

import { Message, useT } from "../i18n/react";
import type { Agent, QuotaWindow } from "../protocol";
import { useNow } from "../format/useNow";
import { PROVIDER_FILL_CLASS, providerFillVars } from "./providerFill";
import { LinePiece, QuotaWindowName } from "./quotaCopy";
import { quotaResetsIn, quotaWindowLabel, remainingPercentAt, remainingTimePercentAt, type QuotaNaming } from "../accounts/quotaFormat";
import { Meter } from "../primitives";
import { TimeLeftTick } from "./TimeLeftTick";

/** The line above or beneath a quota bar: the window's headline ("5h 82% remaining") with the
 * countdown to its reset ("resets in 1h 57m") at its end. It is hidden from assistive technology,
 * since the bar carries the same facts as its name and value.
 *
 * It is a size smaller than the account's name over it (`AccountNameLine`), as every line under that name is.
 *
 * It keeps to one line and never cuts the remaining percentage. The line is one flex row with white space kept as
 * written, holding the window's name in pieces (`QuotaWindowName`), the headline's own text and the countdown, so
 * that where it is too short they give way in turn, each fading at its end with what it cuts in a tooltip: first a
 * model's name, then the countdown, last the rest of the window's name. The headline's own text around the
 * percentage is no piece and never shrinks. Each gives way before the next by a shrink factor far larger than the
 * next one's: flex shares a shortfall by shrink factor times width, so the next one barely moves until the one before
 * is gone. */
function QuotaHeadline({ naming, window, resets, percent, muted }: { naming: QuotaNaming; window: QuotaWindow; resets: string | null; percent: number; muted?: boolean }): React.ReactElement {
  const t = useT();
  return (
    // The headline's pieces are children of the row itself, with no wrapper of `display: contents` between, which
    // would leave a piece with no box to give way as; the row's weight is the headline's, and the countdown takes the
    // normal weight back.
    <div aria-hidden="true" className={`flex items-baseline whitespace-pre text-xs font-medium ${muted ? "text-app-muted" : ""}`}>
      <Message id="quota.remaining" params={{ window: <QuotaWindowName naming={naming} window={window} t={t} oneLine />, percent }} />
      {resets && (
        <>
          <span className="ms-auto w-3 shrink-0" />
          <LinePiece className="shrink-[1000] font-normal text-app-muted" titleWhenClipped={resets}>{resets}</LinePiece>
        </>
      )}
    </div>
  );
}

/** The bar of what remains of a window, in the provider's colour, or in a neutral grey when `muted`, named by
 * the window and valued by the remaining percent and the countdown. `thin` is the slim bar of a window that
 * sits beneath another. A tick across it marks how much of the window's time is left (`remainingTimePercentAt`,
 * as of `now`), so a fill that ends past the tick has quota to spare until the reset; a window whose length or reset
 * is unknown has none. The tick is decorative: the countdown in the value says the same in words. */
function MeterBar({ agent, naming, window, now, resets, percent, thin, muted, className }: {
  agent: Agent;
  naming: QuotaNaming;
  window: QuotaWindow;
  now: number;
  resets: string | null;
  percent: number;
  thin?: boolean;
  muted?: boolean;
  className: string;
}): React.ReactElement {
  const t = useT();
  const timeLeft = remainingTimePercentAt(window, now);
  return (
    <Meter
      label={quotaWindowLabel(t, naming, window)}
      value={percent}
      valueLabel={resets ? t("quota.meterValueResets", { percent, resets }) : t("quota.meterValue", { percent })}
      className={`gap-0 ${muted ? "quota-meter--used-up" : PROVIDER_FILL_CLASS} ${className}`}
      style={muted ? undefined : providerFillVars(agent)}
      trackClassName={thin ? "h-1.5" : undefined}
      trackOverlay={timeLeft !== undefined && <TimeLeftTick percent={timeLeft} />}
    />
  );
}

/** One quota window of an account: its headline with the countdown to its reset at the end of the
 * same line, and a bar of what remains beneath. The drawn text is hidden from assistive technology
 * and the meter carries the same facts as its name and value, so they are read once. `usedUp` draws
 * it receded, its text in the muted colour and its bar in grey, for an account that cannot be used. */
export function QuotaMeter({ agent, naming, window, usedUp }: { agent: Agent; naming: QuotaNaming; window: QuotaWindow; usedUp?: boolean }): React.ReactElement {
  const t = useT();
  const now = useNow();
  const resets = quotaResetsIn(t, window, now);
  const percent = remainingPercentAt(window, now);
  return (
    <div className="min-w-0">
      <QuotaHeadline naming={naming} window={window} resets={resets} percent={percent} muted={usedUp} />
      <MeterBar agent={agent} naming={naming} window={window} now={now} resets={resets} percent={percent} muted={usedUp} className="mt-1.5" />
    </div>
  );
}

/** The 5-hour window and the account-wide weekly one as one meter: the 5-hour headline over a bar,
 * and directly beneath it the weekly window's slim bar with its own headline under that. Each bar
 * keeps its own accessible name and value, as a lone `QuotaMeter` does, and `usedUp` recedes it as it
 * does a lone one. */
export function QuotaMeterPair({ agent, naming, session, weekly, usedUp }: { agent: Agent; naming: QuotaNaming; session: QuotaWindow; weekly: QuotaWindow; usedUp?: boolean }): React.ReactElement {
  const t = useT();
  const now = useNow();
  const sessionResets = quotaResetsIn(t, session, now);
  const weeklyResets = quotaResetsIn(t, weekly, now);
  const sessionPercent = remainingPercentAt(session, now);
  const weeklyPercent = remainingPercentAt(weekly, now);
  return (
    <div className="min-w-0">
      <QuotaHeadline naming={naming} window={session} resets={sessionResets} percent={sessionPercent} muted={usedUp} />
      <MeterBar agent={agent} naming={naming} window={session} now={now} resets={sessionResets} percent={sessionPercent} muted={usedUp} className="mt-1.5" />
      <MeterBar agent={agent} naming={naming} window={weekly} now={now} resets={weeklyResets} percent={weeklyPercent} thin muted={usedUp} className="mt-1" />
      <div className="mt-1 text-app-muted">
        <QuotaHeadline naming={naming} window={weekly} resets={weeklyResets} percent={weeklyPercent} />
      </div>
    </div>
  );
}
