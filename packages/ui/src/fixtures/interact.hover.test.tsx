// @vitest-environment jsdom

import { messageText } from "../i18n/catalog";
import React, { act } from "react";
import { useHover } from "react-aria";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { change, changeViewFixture, mountRows } from "../project-browser/browserTestSupport";
import { ChangeList } from "../project-browser/git/ChangeList";
import { changeItems } from "../project-browser/git/changes";
import { TopStatusMarker } from "../components/status/TopStatusMarker";
import { AgentIcon } from "../components/icons/AgentIcon";
import { HelpTip } from "../components/hint/HelpTip";
import { SessionAgentTooltip } from "../components/icons/SessionAgentIcon";
import { SessionContextLabel, SessionRelativeTime } from "../components/status/SessionMetadata";
import { StatusIcon } from "../components/status/StatusIcon";
import { StatusMark } from "../components/status/StatusMark";
import { leave, mountForTooltip, openPopover, openTooltip } from "../components/hint/tooltipTestSupport";
import { gitBadgeAriaLabel } from "../git/gitStatusLabel";
import { isolate } from "../i18n/isolate";
import { LanguageProvider } from "../i18n/react";
import type { Account, ChangeEntry, Launch } from "../protocol";
import { GitBadge } from "../sidebar/GitBadge";
import { ProjectFilterSummary } from "../sidebar/ProjectFilter";
import { RailQuotaEntry } from "../shell/RailQuotaEntry";
import { DaemonProvider } from "../store";
import { TitleStatusBadge } from "../viewer/headerParts";
import { testDaemon } from "../test/testDaemon";
import { accountOf, gitStatusOf, sessionOf } from "./builders";
import { settleInAct } from "./clockTestSupport";
import { fakeTimers } from "../test/clock";
import { createUi, POLL_MS, TIMEOUT_MS, TOOLTIP_DELAY_MS, TOOLTIP_SHOW_MS } from "./interact";
import { FIXTURE_PROVIDERS } from "./fixtureProviders";
import { Button, Checkbox, partSelector, Switch, Tooltip } from "../primitives";

/** The tooltip of a Claude Code session's agent mark, drawn by the app's own `SessionAgentTooltip`: the
 * agent's name, then the account the session runs under as a badge or, given `launch`, a list of the
 * account, model and effort (as a sidebar row's and a focus card's are). */
function agentTooltip(account: string, launch?: Launch): React.ReactElement {
  const stored: Account = accountOf("account", "claude", account, "/Users/dev/.claude-work");
  return (
    <LanguageProvider>
      <SessionAgentTooltip providers={FIXTURE_PROVIDERS} session={sessionOf("s-tooltip", "c", "p", "Tooltip", "idle", { account_id: stored.id })} accounts={[stored]} defaultNames={{}} launch={launch} />
    </LanguageProvider>
  );
}

beforeEach(() => {
  fakeTimers();
  // jsdom does not load the app's styles, so supply its global tooltip delay for HeroUI.
  document.documentElement.style.setProperty("--tooltip-delay", "0.5s");
  onTestFinished(() => {
    document.documentElement.style.removeProperty("--tooltip-delay");
  });
});

/** The hidden press-target button every `TreeRow` leads its row with. */
const pressTarget = <button type="button" hidden tabIndex={-1} aria-hidden="true" />;

/** The placements the hover steps reach, built from the real glyph: the top bar, a session row with
 * a status glyph and an agent mark that has a tooltip of its own, a row with a status glyph only, a
 * row like focus mode's card, whose glyph carries no tooltip and whose agent mark does, and the
 * status marker's two hosts: a row with a status glyph before the marker, as a project row has its
 * git badge, and a chip with the marker alone. "Docs" is named as a row with a status but draws no
 * marker, as an expanded project row does, which is what the step's failure case needs. A confirmation
 * dialog's callout lists sessions, one with a tooltip on its glyph and on its agent icon and one
 * with neither; unlike the rows above, that glyph is the named `role="img"` rather than a
 * presentational one. Two rail-style avatars carry a tooltip of their own: one opens on hover, one
 * only on focus, as while the hidden sidebar can float in. */
function mountWindow(): void {
  mountForTooltip(
    <>
      <header data-region="topbar">
        <StatusIcon status="archived" withTooltip />
      </header>
      <div role="button" aria-label="Fix the layout, Claude Code, Working">
        {pressTarget}
        <StatusIcon status="working" decorative withTooltip />
        <AgentIcon agent="claude" tooltip={agentTooltip("Work")} />
      </div>
      <div role="button" aria-label="Write the migration, Claude Code, Waiting for you">
        {pressTarget}
        <StatusIcon status="waiting_user" decorative withTooltip />
      </div>
      <div role="button" aria-label="Website, Awaiting instructions">
        <span>Website</span>
        <StatusIcon status="idle" decorative withTooltip />
        <TopStatusMarker status="idle" />
      </div>
      <div role="button" aria-label="Hub 2, Working">
        <span>Hub 2</span>
        <TopStatusMarker status="working" />
      </div>
      <div role="button" aria-label="Docs, Done">
        <span>Docs</span>
      </div>
      <div role="alertdialog">
        <ul>
          <li>
            <StatusIcon status="interrupted" withTooltip />
            <AgentIcon agent="claude" tooltip={agentTooltip("Work")} />
            <span className="sr-only">Claude Code</span>
            <span>Tidy the changelog</span>
          </li>
          <li>
            <StatusIcon status="archived" />
            <AgentIcon agent="claude" />
            <span className="sr-only">Claude Code</span>
            <span>Bare glyph</span>
          </li>
        </ul>
      </div>
      <Button iconOnly label="Operations, a session is working" tooltip="Operations, a session is working" tooltipPlacement="end" />
      <Button iconOnly label="Billing" tooltip="Billing" tooltipPlacement="end" tooltipFocusOnly />
      <HelpTip label="About Billing">Billing is charged monthly.</HelpTip>
      <div role="button" aria-label="Card, Claude Code, Idle">
        {pressTarget}
        <div>
          <StatusIcon status="idle" decorative />
        </div>
        <AgentIcon agent="claude" tooltip={agentTooltip("Work", { compatibility: {}, model: "claude-opus-5-5", effort: "high" })} />
      </div>
    </>,
  );
}

/** Takes the pointer off what is hovered and runs out the timers left, as the tests of the glyph do,
 * so that the test shows none still pending. */
function release(target: Element): void {
  leave(target);
  runOut();
}

/** Runs out the timers left, for a test that ends with no pointer on anything. */
function runOut(): void {
  act(() => void vi.runOnlyPendingTimers());
  expect(openTooltip()).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
}

/** The glyph a row's step hovers: the row's first visible child, found from the row's name. */
const glyphOf = (title: string): Element =>
  Array.from(document.querySelector(`[aria-label^="${title}"]`)!.children).find((child) => !child.matches("button[hidden]"))!;

const row = (title: string) => (name: string) => name.startsWith(title);

it("hoverTopBarStatus puts the tooltip of the top bar's glyph up", async () => {
  mountWindow();
  await settleInAct(createUi(document, "en").hoverTopBarStatus());
  expect(openTooltip()?.textContent).toBe("Archived");
  release(document.querySelector("[data-region=topbar] [role=img]")!);
});

it("hoverRowStatus puts up the status of the row it names", async () => {
  mountWindow();
  await settleInAct(createUi(document, "en").hoverRowStatus(row("Write the migration")));
  expect(openTooltip()?.textContent).toBe("Waiting for you");
  release(glyphOf("Write the migration"));
});

it("hoverRowStatus takes the glyph, not the agent mark's tooltip beside it", async () => {
  mountWindow();
  await settleInAct(createUi(document, "en").hoverRowStatus(row("Fix the layout")));
  expect(openTooltip()?.textContent).toBe("Working");
  release(glyphOf("Fix the layout"));
});

it("hoverRowStatus fails for a row whose glyph has no tooltip rather than hover the agent mark", async () => {
  mountWindow();
  await expect(createUi(document, "en").hoverRowStatus(row("Card"))).rejects.toThrow(/has no tooltip on its status glyph/);
  expect(openTooltip()).toBeNull();
});

it("hoverRowStatus fails for a row that is not there", async () => {
  mountWindow();
  const done = expect(createUi(document, "en").hoverRowStatus("Nothing")).rejects.toThrow(/No session row/);
  await settleInAct(done);
});

it("hoverStatusMarker puts up the status of the chip it names", async () => {
  mountWindow();
  await settleInAct(createUi(document, "en").hoverStatusMarker((name) => name.startsWith("Hub 2")));
  expect(openTooltip()?.textContent).toBe("Working");
  release(document.querySelector('[aria-label^="Hub 2"] [role=presentation]')!);
});

it("hoverStatusMarker takes the marker, not the trigger before it", async () => {
  mountWindow();
  await settleInAct(createUi(document, "en").hoverStatusMarker((name) => name.startsWith("Website")));
  expect(openTooltip()?.textContent).toBe(messageText("en", "session.status.idle"));
  release(Array.from(document.querySelectorAll('[aria-label^="Website"] [role=presentation]')).at(-1)!);
});

it("hoverStatusMarker fails for a control with no marker rather than hover another tooltip", async () => {
  mountWindow();
  const done = expect(createUi(document, "en").hoverStatusMarker((name) => name.startsWith("Docs"))).rejects.toThrow(/No row or chip/);
  await settleInAct(done);
  expect(openTooltip()).toBeNull();
});

it("hoverStatusMarker fails where the last tooltip is not a marker's", async () => {
  mountWindow();
  const done = expect(createUi(document, "en").hoverStatusMarker((name) => name.startsWith("Fix the layout"))).rejects.toThrow(
    /has no status marker.*Claude Code/,
  );
  await settleInAct(done);
  release(Array.from(document.querySelectorAll('[aria-label^="Fix the layout"] [role=presentation]')).at(-1)!);
});

it("hoverCalloutStatus puts up the status of the callout's session it names", async () => {
  mountWindow();
  await settleInAct(createUi(document, "en").hoverCalloutStatus("Tidy the changelog"));
  expect(openTooltip()?.textContent).toBe("Interrupted");
  release(document.querySelector("[role=alertdialog] li")!.firstElementChild!);
});

it("hoverCalloutStatus fails for a session whose glyph has no tooltip", async () => {
  mountWindow();
  const done = expect(createUi(document, "en").hoverCalloutStatus("Bare glyph")).rejects.toThrow(/has no tooltip: its last tooltip is none/);
  await settleInAct(done);
  expect(openTooltip()).toBeNull();
});

it("hoverCalloutStatus fails for a session that is not listed", async () => {
  mountWindow();
  const done = expect(createUi(document, "en").hoverCalloutStatus("Nothing")).rejects.toThrow(/callout list/);
  await settleInAct(done);
  expect(openTooltip()).toBeNull();
});

it("hoverCalloutAgent puts up the agent and account of the callout's session it names", async () => {
  mountWindow();
  await settleInAct(createUi(document, "en").hoverCalloutAgent("Tidy the changelog", "Claude Code", "Work"));
  expect(openTooltip()?.textContent).toBe("Claude Code, Work");
  release(document.querySelector("[role=alertdialog] li")!.children[1]);
});

it("hoverCalloutAgent fails where the tooltip is not the one it was told", async () => {
  mountWindow();
  const done = expect(createUi(document, "en").hoverCalloutAgent("Tidy the changelog", "Claude Code", "Home")).rejects.toThrow(
    /has no tooltip "Claude Code, Home": its last tooltip is "Claude Code, Work"/,
  );
  await settleInAct(done);
  release(document.querySelector("[role=alertdialog] li")!.children[1]);
});

it("hoverCalloutAgent fails for an agent icon with no tooltip", async () => {
  mountWindow();
  const done = expect(createUi(document, "en").hoverCalloutAgent("Bare glyph", "Claude Code", "Work")).rejects.toThrow(/with an agent icon to hover/);
  await settleInAct(done);
  expect(openTooltip()).toBeNull();
});

it("hoverSessionAgent puts up the agent and the account, model and effort listed for the card it names", async () => {
  mountWindow();
  await settleInAct(createUi(document, "en").hoverSessionAgent(row("Card"), "Claude Code", { account: "Work", model: "Opus 5.5", effort: "high" }));
  expect(openTooltip()?.querySelector("dl")?.textContent).toBe("AccountWorkModelOpus 5.5Efforthigh");
  release(document.querySelector('[aria-label^="Card"] [role=presentation]')!);
});

it("hoverSessionAgent fails where the tooltip is not the one it was told", async () => {
  mountWindow();
  await expect(settleInAct(createUi(document, "en").hoverSessionAgent(row("Card"), "Claude Code", { account: "Home", model: "Opus 5.5", effort: "high" }))).rejects.toThrow(
    /has no tooltip "Claude Code \| Account: Home \| Model: Opus 5.5 \| Effort: high": its last tooltip is "Claude Code \| Account: Work \| Model: Opus 5.5 \| Effort: high"/,
  );
  release(document.querySelector('[aria-label^="Card"] [role=presentation]')!);
});

it("hoverSessionAgent fails for a card with no agent mark", async () => {
  mountWindow();
  const done = expect(createUi(document, "en").hoverSessionAgent(row("Docs"), "Claude Code", { account: "Work", model: "Opus 5.5", effort: "high" })).rejects.toThrow(/with an agent mark to hover/);
  await settleInAct(done);
  expect(openTooltip()).toBeNull();
});

/** A change list of a modified file and a deleted one, as a change row is mounted in the app: each
 * row a collection item whose status letter is `aria-hidden` and carries the anchored tooltip. */
function mountChanges(layout: "flat" | "tree"): void {
  const index = { kind: "index", worktree: "w", blob: "b" } as const;
  const deleted: ChangeEntry = { group: "unstaged", old: { state: "present", path: "gone.ts", kind: "file", source: index }, new: { state: "absent" } };
  mountRows(
    <ChangeList
      items={changeItems([change("unstaged", "kept.ts"), deleted])}
      selected={undefined}
      label="Changes"
      onOpen={() => {}}
      listRef={() => {}}
      changeView={changeViewFixture({ layout })}
    />,
  );
}

const changeRow = (name: string) => (label: string) => label.startsWith(name);
const letterOf = (name: string): Element => document.querySelector(`[aria-label*="${name}"]`)!.querySelector("[data-variant]")!;

it.each(["flat", "tree"] as const)("hoverChangeStatus puts up the word of the status of the %s row's letter", async (layout) => {
  mountChanges(layout);
  await settleInAct(createUi(document, "en").hoverChangeStatus(changeRow("gone.ts"), "deleted"));
  expect(openTooltip()?.textContent).toBe("Deleted");
  release(letterOf("gone.ts"));
});

it("hoverChangeStatus fails where the tooltip that opens is another status's", async () => {
  mountChanges("flat");
  const done = expect(createUi(document, "en").hoverChangeStatus(changeRow("kept.ts"), "deleted")).rejects.toThrow(/for deleted \(Deleted\): "Modified" is up/);
  await settleInAct(done);
  release(letterOf("kept.ts"));
});

it("hoverChangeStatus fails for a row that is not there", async () => {
  mountChanges("flat");
  const done = expect(createUi(document, "en").hoverChangeStatus(changeRow("nothing.ts"), "modified")).rejects.toThrow(/No change row/);
  await settleInAct(done);
  expect(openTooltip()).toBeNull();
});

it("hoverTooltip puts up the tooltip of the control it names", async () => {
  mountWindow();
  await settleInAct(createUi(document, "en").hoverTooltip((name) => name.startsWith("Operations")));
  expect(openTooltip()?.textContent).toBe("Operations, a session is working");
  release(document.querySelector('[aria-label^="Operations"]')!);
});

it("hoverTooltip fails for a control whose tooltip stays shut under the pointer", async () => {
  mountWindow();
  const done = expect(createUi(document, "en").hoverTooltip("Billing")).rejects.toThrow(/has no tooltip of its name: its last tooltip is none/);
  await settleInAct(done);
  expect(openTooltip()).toBeNull();
});

it("hoverTooltip fails for a control that is not there", async () => {
  mountWindow();
  const done = expect(createUi(document, "en").hoverTooltip("Nothing")).rejects.toThrow(/Nothing to hover/);
  await settleInAct(done);
});

/** A control whose tooltip the test puts in the page itself, `after` ms from now, as a loaded page opens one later than
 * the hover step's fixed wait. `tooltip` is its text, or a function that fills the tooltip with other markup. */
function mountProbe(tooltip: string | ((shown: HTMLElement) => void), after: number, unavailable = false): void {
  mountForTooltip(<div role="button" aria-label="Probe" aria-disabled={unavailable || undefined}>Probe</div>);
  const timer = setTimeout(() => {
    const shown = document.body.appendChild(document.createElement("div"));
    shown.setAttribute("role", "tooltip");
    if (typeof tooltip === "string") shown.textContent = tooltip;
    else tooltip(shown);
  }, after);
  onTestFinished(() => {
    clearTimeout(timer);
    document.querySelector("[role=tooltip]")?.remove();
  });
}

it("a hover step waits for the tooltip it expects past the time a tooltip is given to open", async () => {
  mountProbe("Probe", TOOLTIP_DELAY_MS + TOOLTIP_SHOW_MS + POLL_MS);
  const started = Date.now();
  await settleInAct(createUi(document, "en").hoverTooltip("Probe"));
  expect(openTooltip()?.textContent).toBe("Probe");
  expect(Date.now() - started).toBeGreaterThan(TOOLTIP_DELAY_MS + TOOLTIP_SHOW_MS);
});

it("a hover step fails, naming the last tooltip, only once its patience has run out", async () => {
  mountProbe("Other", 0);
  const started = Date.now();
  const done = expect(createUi(document, "en").hoverTooltip("Probe")).rejects.toThrow(/has no tooltip of its name: its last tooltip is "Other"/);
  await settleInAct(done);
  expect(Date.now() - started).toBeGreaterThanOrEqual(TOOLTIP_DELAY_MS + TOOLTIP_SHOW_MS + TIMEOUT_MS);
});

it("hoverTooltip compares the words of a tooltip, not the key caps of the shortcut beside them", async () => {
  mountProbe((shown) => { shown.innerHTML = "<span><span>Probe</span><kbd>\u2318N</kbd></span>"; }, 0);
  await settleInAct(createUi(document, "en").hoverTooltip("Probe"));
});

it("hoverTooltip with a tooltip passes for a control whose tooltip reads it, though it is not the control's name", async () => {
  mountProbe("Cannot be kept", 0);
  await settleInAct(createUi(document, "en").hoverTooltip("Probe", "Cannot be kept"));
  expect(openTooltip()?.textContent).toBe("Cannot be kept");
});

it("hoverTooltip with a tooltip fails where the tooltip that opens reads something else, the control's name included, and names both", async () => {
  mountProbe("Probe", 0);
  const done = expect(createUi(document, "en").hoverTooltip("Probe", "Cannot be kept")).rejects.toThrow(/has no tooltip "Cannot be kept": its last tooltip is "Probe"/);
  await settleInAct(done);
});

it("hoverTooltip reaches an unavailable control (aria-disabled), whose tooltip is its reason", async () => {
  mountProbe("Cannot be kept", 0, true);
  await settleInAct(createUi(document, "en").hoverTooltip("Probe", "Cannot be kept"));
  expect(openTooltip()?.textContent).toBe("Cannot be kept");
});

it("hoverTooltip does not reach a natively disabled control, even one marked aria-disabled", async () => {
  mountForTooltip(<button disabled aria-disabled="true" aria-label="Probe">Probe</button>);
  const done = expect(createUi(document, "en").hoverTooltip("Probe", "Cannot be kept")).rejects.toThrow(/Nothing to hover matching Probe/);
  await settleInAct(done);
});

it("hoverTooltip with a region hovers the unavailable control of that region, not the first of the same name", async () => {
  mountForTooltip(
    <>
      <div data-region="update"><Button unavailable="In the notice">Restart</Button></div>
      <div data-region="rail"><Button unavailable="On the rail">Restart</Button></div>
    </>,
  );
  await settleInAct(createUi(document, "en").hoverTooltip((name) => name.endsWith("Restart"), "On the rail", "rail"));
  expect(openTooltip()?.textContent).toBe("On the rail");
});

it("hoverTooltip rests on the track of a locked switch and the box of a locked checkbox, which carry the tooltip", async () => {
  mountForTooltip(
    <>
      <Switch label="Share" selected={false} onSelectedChange={() => {}} unavailable="Sessions are running" />
      <Checkbox selected onSelectedChange={() => {}} unavailable="Cannot be kept">Command</Checkbox>
    </>,
  );
  const ui = createUi(document, "en");
  await settleInAct(ui.hoverTooltip("Share", "Sessions are running"));
  expect(openTooltip()?.textContent).toBe("Sessions are running");
  const [switchBox, checkboxBox] = document.querySelectorAll(partSelector.toggleBox);
  release(switchBox!);
  await settleInAct(ui.hoverTooltip("Command", "Cannot be kept"));
  expect(openTooltip()?.textContent).toBe("Cannot be kept");
  release(checkboxBox!);
});

/** The rail's quota entry over a daemon with Claude Code available, the panel a resting pointer floats in. */
function mountQuotaEntry(): void {
  // jsdom has no Web Animations, which the popover's exit waits for.
  HTMLElement.prototype.animate = vi.fn(() => ({ cancel: vi.fn(), finished: Promise.resolve(), onfinish: null })) as unknown as typeof HTMLElement.prototype.animate;
  onTestFinished(() => void delete (HTMLElement.prototype as Partial<HTMLElement>).animate);
  const daemon = testDaemon({ state: { agentAvailability: new Map([["claude", { agent: "claude", availability: "available", default_account_dir: null }]]) }, request: () => Promise.resolve({ type: "ack", id: null }) });
  mountForTooltip(
    <DaemonProvider value={daemon}>
      <RailQuotaEntry onOpenSettingsAt={() => {}} />
    </DaemonProvider>,
  );
}

it("hoverPanel floats in the panel of the control it names", async () => {
  mountQuotaEntry();
  await settleInAct(createUi(document, "en").hoverPanel("Account usage", "Account usage"));
  expect(document.querySelector('[role="dialog"][aria-label="Account usage"]')).not.toBeNull();
  release(document.querySelector('[aria-label="Account usage"]')!);
});

it("hoverPanel fails for a control whose hover floats in no such panel", async () => {
  mountQuotaEntry();
  const done = expect(createUi(document, "en").hoverPanel("Account usage", "Nothing")).rejects.toThrow(/floated in no dialog matching Nothing/);
  await settleInAct(done);
  release(document.querySelector('[aria-label="Account usage"]')!);
});

it("hoverPanel fails for a control that is not there", async () => {
  mountQuotaEntry();
  const done = expect(createUi(document, "en").hoverPanel("Nothing", "Account usage")).rejects.toThrow(/Nothing to hover/);
  await settleInAct(done);
});

/** A status mark with a reason, as a row of the file tree draws it. */
function mountStatusMark(): void {
  // jsdom has no Web Animations, which the popover's exit waits for.
  HTMLElement.prototype.animate = vi.fn(() => ({ cancel: vi.fn(), finished: Promise.resolve(), onfinish: null })) as unknown as typeof HTMLElement.prototype.animate;
  onTestFinished(() => void delete (HTMLElement.prototype as Partial<HTMLElement>).animate);
  mountForTooltip(<StatusMark label="Could not list this folder">Permission denied.</StatusMark>);
}

it("hoverStatusMark opens the popover of the mark it names without moving focus", async () => {
  mountStatusMark();
  const mark = document.querySelector<HTMLElement>('[aria-label="Could not list this folder"]')!;
  await settleInAct(createUi(document, "en").hoverStatusMark("Could not list this folder"));
  const popover = document.querySelector("[data-status-mark-popover]");
  expect(popover?.textContent).toBe("Permission denied.");
  expect(popover?.querySelector("[role=dialog]")?.getAttribute("aria-modal")).toBe("false");
  expect(document.activeElement).not.toBe(mark);
  expect(popover?.contains(document.activeElement)).toBe(false);
  release(mark);
});

it("hoverStatusMark opens a help tip's popover as it does a mark's", async () => {
  mountForTooltip(<HelpTip label="About Billing">Billing is charged monthly.</HelpTip>);
  const tip = document.querySelector<HTMLElement>('[aria-label="About Billing"]')!;
  await settleInAct(createUi(document, "en").hoverStatusMark("About Billing"));
  const popover = document.querySelector('[role="dialog"]');
  expect(popover?.textContent).toBe("Billing is charged monthly.");
  expect(popover?.getAttribute("aria-modal")).toBe("false");
  expect(document.activeElement).not.toBe(tip);
  release(tip);
});

it("hoverStatusMark opens the popover of a bare mark, whose one line is its name", async () => {
  mountForTooltip(<StatusMark tone="note" label="Shown as source because it is large." />);
  const mark = document.querySelector<HTMLElement>('[aria-label="Shown as source because it is large."]')!;
  await settleInAct(createUi(document, "en").hoverStatusMark("Shown as source because it is large."));
  expect(document.querySelector("[data-status-mark-popover]")?.textContent).toBe("Shown as source because it is large.");
  release(mark);
});

it("hoverStatusMark fails for a mark that is not there", async () => {
  mountStatusMark();
  const done = expect(createUi(document, "en").hoverStatusMark("Nothing")).rejects.toThrow(/Nothing to hover/);
  await settleInAct(done);
});

it("hoverStatusMark waits for the popover of the mark it names, not for one that is already up", async () => {
  HTMLElement.prototype.animate = vi.fn(() => ({ cancel: vi.fn(), finished: Promise.resolve(), onfinish: null })) as unknown as typeof HTMLElement.prototype.animate;
  onTestFinished(() => void delete (HTMLElement.prototype as Partial<HTMLElement>).animate);
  mountForTooltip(
    <>
      <StatusMark label="First">One.</StatusMark>
      <StatusMark label="Second">Two.</StatusMark>
    </>,
  );
  const ui = createUi(document, "en");
  await settleInAct(ui.hoverStatusMark("First"));
  await settleInAct(ui.hoverStatusMark("Second"));
  const second = document.querySelector<HTMLElement>('[aria-label="Second"]')!;
  const popovers = [...document.querySelectorAll("[data-status-mark-popover]")];
  expect(popovers.map((popover) => popover.textContent)).toContain("Two.");
  expect(popovers.find((popover) => popover.getAttribute("aria-labelledby") === second.id)?.textContent).toBe("Two.");
  release(second);
  release(document.querySelector('[aria-label="First"]')!);
});

it("hoverStatusMark fails for a control that opens nothing while another mark's popover is up", async () => {
  HTMLElement.prototype.animate = vi.fn(() => ({ cancel: vi.fn(), finished: Promise.resolve(), onfinish: null })) as unknown as typeof HTMLElement.prototype.animate;
  onTestFinished(() => void delete (HTMLElement.prototype as Partial<HTMLElement>).animate);
  mountForTooltip(
    <>
      <StatusMark label="First">One.</StatusMark>
      <button type="button">Plain</button>
    </>,
  );
  const ui = createUi(document, "en");
  await settleInAct(ui.hoverStatusMark("First"));
  const done = expect(ui.hoverStatusMark("Plain")).rejects.toThrow(/opened no popover/);
  await settleInAct(done);
  release(document.querySelector('[aria-label="First"]')!);
});

it("touchPressStatusMark opens the press form of the mark it names", async () => {
  mountStatusMark();
  await settleInAct(createUi(document, "en").touchPressStatusMark("Could not list this folder"));
  const popover = document.querySelector("[data-status-mark-popover]");
  expect(popover?.textContent).toBe("Permission denied.");
  expect(popover?.querySelector("[aria-modal=false]")).toBeNull();
  expect(popover?.contains(document.activeElement)).toBe(true);
});

it("touchPressStatusMark fails for a control that opens no popover", async () => {
  mountForTooltip(<button type="button">Plain</button>);
  const done = expect(createUi(document, "en").touchPressStatusMark("Plain")).rejects.toThrow(/opened no popover/);
  await settleInAct(done);
});

it("hoverStatusMark fails for a control whose hover opens no status mark popover", async () => {
  mountForTooltip(<button type="button">Plain</button>);
  const done = expect(createUi(document, "en").hoverStatusMark("Plain")).rejects.toThrow(/opened no popover/);
  await settleInAct(done);
});

/** A viewer's title as the file viewer draws it for a conflicted path: the heading's name is one string that repeats the
 * badge's tooltip as the detail, and the drawn badge, which opens that tooltip, is hidden from assistive technology. */
function mountConflictTitle(headingName: string): void {
  mountForTooltip(
    <div role="dialog" aria-labelledby="viewer-title">
      <h2 id="viewer-title">
        <span className="sr-only">{headingName}</span>
        <span aria-hidden="true">
          c.ts
          <TitleStatusBadge status="conflicted" label="Conflicted" tooltip="Both modified" />
        </span>
      </h2>
    </div>,
  );
}

it("hoverTitleStatus puts up the tooltip its dialog's heading repeats as the detail of its name", async () => {
  mountConflictTitle("c.ts: Conflicted. Both modified");
  await settleInAct(createUi(document, "en").hoverTitleStatus("conflicted"));
  expect(document.querySelector("[role=tooltip]")?.textContent).toBe("Both modified");
  release(document.querySelector("[role=dialog] [data-variant]")!);
});

it("hoverTitleStatus fails where the tooltip is not the open dialog's subject", async () => {
  mountConflictTitle("c.ts: Conflicted. Deleted by them");
  const done = expect(createUi(document, "en").hoverTitleStatus("conflicted")).rejects.toThrow(
    /Conflicted chip opened no tooltip that its heading repeats as the detail of its name: its last tooltip is "Both modified"/,
  );
  await settleInAct(done);
  release(document.querySelector("[role=dialog] [data-variant]")!);
});

it("hoverTitleStatus fails for a title with no chip reading the status", async () => {
  mountConflictTitle("c.ts: Conflicted. Both modified");
  const done = expect(createUi(document, "en").hoverTitleStatus("deleted")).rejects.toThrow(/title has no status chip reading Deleted/);
  await settleInAct(done);
  expect(document.querySelector("[role=tooltip]")).toBeNull();
});

const branchStatus = gitStatusOf("p-1", { ahead: 3, behind: 2 });
const sentenceOf = (status: typeof branchStatus) => gitBadgeAriaLabel("en", createUi(document, "en").t, status);
/** The sentence as the badge's tooltip shows it: references are chips there, so no isolates. */
const tooltipSentenceOf = (status: typeof branchStatus) => sentenceOf(status).replace(/[\u2068\u2069]/g, "");

/** The badge as focus mode's header draws it: in the sidebar, and named by itself. */
function mountFocusBadge(status: typeof branchStatus): void {
  mountForTooltip(
    <div data-region="sidebar">
      <GitBadge status={status} />
    </div>,
  );
}

/** A project row as the sidebar draws it: named with the badge's sentence folded in, the badge (which
 * names nothing itself there) and then the status marker. */
function mountProjectRow(status: typeof branchStatus): void {
  mountForTooltip(
    <div role="button" aria-label={`Website, ${sentenceOf(status)}`}>
      <span>Website</span>
      <GitBadge status={status} decorative />
      <TopStatusMarker status="idle" />
    </div>,
  );
}

it("hoverGitBadge puts the pointer on the line of a row's badge and puts up the badge's sentence", async () => {
  mountProjectRow(branchStatus);
  const badge = document.querySelector("[role=button] [role=presentation]")!;
  const seen: Element[] = [];
  document.addEventListener("pointerover", (event) => seen.push(event.target as Element), { capture: true });
  await settleInAct(createUi(document, "en").hoverGitBadge(branchStatus, "line", (name) => name.startsWith("Website")));
  expect(openTooltip()?.textContent).toBe(tooltipSentenceOf(branchStatus));
  // The row's badge holds its parts in a box of their own, which is not itself one of them.
  expect(seen[0]).toBe(badge.querySelector("[dir=ltr]"));
  release(badge);
});

it.each(["idle", "checking", "pulling", "pushing"] as const)("hoverGitBadge puts the pointer on the glyph or line for %s, as asked", async (activity) => {
  const status = { ...branchStatus, activity };
  const targets: Element[] = [];
  for (const over of ["glyph", "line"] as const) {
    mountFocusBadge(status);
    const badge = document.querySelector("[role=img]")!;
    document.addEventListener("pointerover", (event) => targets.push(event.target as Element), { capture: true, once: true });
    await settleInAct(createUi(document, "en").hoverGitBadge(status, over));
    expect(openTooltip()?.textContent).toBe(tooltipSentenceOf(status));
    release(badge);
    document.body.replaceChildren();
  }
  expect(targets.map((target) => target.tagName.toLowerCase())).toEqual(["svg", "span"]);
  expect(targets[1]!.textContent).toBe("main");
  expect(targets[1]!.getAttribute("dir")).toBe("ltr");
  const glyph = { idle: "svg.lucide-git-branch", checking: "svg.lucide-refresh-cw", pulling: `${partSelector.spinner} > svg`, pushing: `${partSelector.spinner} > svg` }[activity];
  expect(targets[0]!.matches(glyph)).toBe(true);
});

it.each(["checking", "pulling", "pushing"] as const)("hoverGitBadge takes the badge of the %s glyph the status draws", async (activity) => {
  const status = gitStatusOf("p-1", { activity, error: "fetch failed" });
  mountFocusBadge(status);
  await settleInAct(createUi(document, "en").hoverGitBadge(status, "glyph"));
  expect(openTooltip()?.textContent).toBe(tooltipSentenceOf(status));
  release(document.querySelector("[role=img]")!);
});

it("hoverGitBadge fails for a line the badge does not have", async () => {
  const lone = gitStatusOf("p-1", { branch: null, error: "fetch failed", activity: "checking" });
  mountFocusBadge(lone);
  await expect(createUi(document, "en").hoverGitBadge(lone, "line")).rejects.toThrow(/no line to hover/);
  expect(openTooltip()).toBeNull();
});

it("hoverGitBadge fails for a failed read that shows its failure mark alone, which has no tooltip", async () => {
  const lone = gitStatusOf("p-1", { branch: null, error: "fetch failed" });
  mountFocusBadge(lone);
  await expect(createUi(document, "en").hoverGitBadge(lone, "line")).rejects.toThrow(/nothing to hover/);
  expect(openTooltip()).toBeNull();
});

it("hoverGitBadge fails for the glyph of a failed check, which is the failure mark outside the tooltip", async () => {
  const failed = gitStatusOf("p-1", { error: "fetch failed" });
  mountFocusBadge(failed);
  await expect(createUi(document, "en").hoverGitBadge(failed, "glyph")).rejects.toThrow(/no glyph to hover/);
  expect(openTooltip()).toBeNull();
});

it("hoverGitBadge puts up the sentence of a failed check from its branch line, not the failure mark", async () => {
  const failed = gitStatusOf("p-1", { ahead: 3, error: "fetch failed" });
  mountProjectRow(failed);
  await settleInAct(createUi(document, "en").hoverGitBadge(failed, "line", (name) => name.startsWith("Website")));
  expect(openTooltip()?.textContent).toBe(tooltipSentenceOf(failed));
  release(document.querySelector("[role=button] [role=presentation]")!);
});

/** The row as the sidebar names it with a failed check: the badge's sentence, then the mark's name. */
function mountFailedRow(status: typeof branchStatus): void {
  // jsdom has no Web Animations, which the popover's exit waits for.
  HTMLElement.prototype.animate = vi.fn(() => ({ cancel: vi.fn(), finished: Promise.resolve(), onfinish: null })) as unknown as typeof HTMLElement.prototype.animate;
  onTestFinished(() => void delete (HTMLElement.prototype as Partial<HTMLElement>).animate);
  mountForTooltip(
    <div data-region="sidebar">
      <div role="button" aria-label={`Website, ${sentenceOf(status)}, Git check failed`}>
        <span>Website</span>
        <GitBadge status={status} decorative />
      </div>
    </div>,
  );
}

it("openGitFailure opens the press form of the failure mark of a row", async () => {
  const failed = gitStatusOf("p-1", { error: "fatal: unable to access 'origin'" });
  mountFailedRow(failed);
  await settleInAct(createUi(document, "en").openGitFailure((name) => name.startsWith("Website")));
  const popover = document.querySelector("[data-status-mark-popover]");
  expect(popover?.textContent).toContain("fatal: unable to access 'origin'");
  expect(popover?.querySelector("[aria-modal=false]")).toBeNull();
  expect(popover?.contains(document.activeElement)).toBe(true);
});

it("openGitFailure fails while the next check runs, when the spinning glyph takes the mark's place", async () => {
  mountFocusBadge(gitStatusOf("p-1", { activity: "checking", error: "fetch failed" }));
  const done = expect(createUi(document, "en").openGitFailure()).rejects.toThrow(/No git failure mark in the sidebar/);
  await settleInAct(done);
});

it("openGitFailure fails for a badge whose check did not fail", async () => {
  mountFocusBadge(branchStatus);
  const done = expect(createUi(document, "en").openGitFailure()).rejects.toThrow(/No git failure mark in the sidebar/);
  await settleInAct(done);
});

it("hoverGitBadge fails for a header badge that says so in text and has no tooltip", async () => {
  const empty = gitStatusOf("p-1", { branch: null, upstream: null });
  mountFocusBadge(empty);
  await expect(createUi(document, "en").hoverGitBadge(empty, "glyph")).rejects.toThrow(/carries no tooltip/);
  runOut();
});

it("hoverGitBadge fails for a row that does not name the sentence of the status it was given", async () => {
  mountProjectRow(branchStatus);
  const other = gitStatusOf("p-1", { ahead: 9 });
  await expect(createUi(document, "en").hoverGitBadge(other, "glyph", (name) => name.startsWith("Website"))).rejects.toThrow(
    /does not name the badge's sentence/,
  );
  runOut();
});

it("hoverGitBadge fails where there is no such row", async () => {
  mountProjectRow(branchStatus);
  const done = expect(createUi(document, "en").hoverGitBadge(branchStatus, "glyph", (name) => name.startsWith("Nothing"))).rejects.toThrow(/No sidebar row/);
  await settleInAct(done);
});

it("hoverGitBadge says a row's badge has no tooltip rather than hover the status marker beside it", async () => {
  const empty = gitStatusOf("p-1", { branch: null, upstream: null });
  mountProjectRow(empty);
  await expect(createUi(document, "en").hoverGitBadge(empty, "glyph", (name) => name.startsWith("Website"))).rejects.toThrow(
    /has a badge that carries no tooltip/,
  );
  runOut();
});

it.each(["flat", "tree"] as const)("pressChangeStatus dismisses the %s tooltip without a pointerleave", async (layout) => {
  mountChanges(layout);
  const ui = createUi(document, "en");
  await settleInAct(ui.hoverChangeStatus(changeRow("gone.ts"), "deleted"));
  const events: string[] = [];
  const chip = letterOf("gone.ts");
  for (const event of ["pointerdown", "pointerup", "pointerleave", "click"]) chip.addEventListener(event, () => events.push(event));
  await settleInAct(ui.pressChangeStatus(changeRow("gone.ts")));
  expect(events).toEqual(["pointerdown", "pointerup", "click"]);
  expect(document.querySelector("[data-anchored-tooltip]")).toBeNull();
  release(chip);
});

/** A session card as focus mode draws it, named by its title, with its context size among the
 * metadata. A card without one draws no count, as the real one does. */
function mountCard(context?: { tokens: number; window?: number; used_percent?: number }): void {
  mountForTooltip(
    <div role="button" aria-label="Add idempotency keys, Claude Code, Working">
      <StatusIcon status="working" decorative />
      <SessionContextLabel context={context} />
    </div>,
  );
}

it("hoverSessionContext puts up the tooltip of the card's context size", async () => {
  mountCard({ tokens: 1500, window: 475000, used_percent: 40 });
  await settleInAct(createUi(document, "en").hoverSessionContext((name) => name.startsWith("Add idempotency keys")));
  expect(openTooltip()!.textContent).toBe(`Context window${isolate("1.5K")} / ${isolate("475K")}${isolate("40%")} used${isolate("473.5K")} left`);
  release(document.querySelector("[role=img]")!);
});

it("hoverSessionContext fails for a card whose context size is hidden", async () => {
  mountCard({ tokens: 0 });
  const done = expect(createUi(document, "en").hoverSessionContext((name) => name.startsWith("Add idempotency keys"))).rejects.toThrow(/with a context size to hover/);
  await settleInAct(done);
  runOut();
});

/** Closes the tooltip. The relative time keeps its own clock ticking until the test unmounts it, so the
 * timers left are not counted as in `runOut`. */
function closeTimed(): void {
  leave(document.querySelector("[role=img]")!);
  act(() => void vi.runOnlyPendingTimers());
  expect(openTooltip()).toBeNull();
}

/** A session card or row as the sidebar draws it, with its relative time among the metadata. */
function mountTimedRow(session: { started_at: number; ended_at?: number | null }): void {
  mountForTooltip(
    <div role="button" aria-label="Add idempotency keys, Claude Code, Working">
      <SessionRelativeTime session={{ ended_at: null, ...session }} />
    </div>,
  );
}

it("hoverSessionDates puts up the creation date of a session that is not archived", async () => {
  mountTimedRow({ started_at: Date.now() - 3 * 60 * 60_000 });
  await settleInAct(createUi(document, "en").hoverSessionDates((name) => name.startsWith("Add idempotency keys"), false));
  expect(Array.from(openTooltip()!.querySelectorAll("span"), (line) => line.textContent)).toEqual([expect.stringMatching(/^Created /)]);
  closeTimed();
});

it("hoverSessionDates puts up the archive date above the creation date of an archived session", async () => {
  mountTimedRow({ started_at: Date.now() - 3 * 60 * 60_000, ended_at: Date.now() - 60_000 });
  await settleInAct(createUi(document, "en").hoverSessionDates((name) => name.startsWith("Add idempotency keys"), true));
  expect(Array.from(openTooltip()!.querySelectorAll("span"), (line) => line.textContent)).toEqual([expect.stringMatching(/^Archived /), expect.stringMatching(/^Created /)]);
  closeTimed();
});

it("hoverSessionDates fails where the tooltip lacks the lines it was told", async () => {
  mountTimedRow({ started_at: Date.now() - 3 * 60 * 60_000 });
  const done = expect(createUi(document, "en").hoverSessionDates((name) => name.startsWith("Add idempotency keys"), true)).rejects.toThrow(/lines shaped "Archived …", "Created …"/);
  await settleInAct(done);
  closeTimed();
});

it("hoverSessionDates fails for a row with no relative time", async () => {
  mountCard({ tokens: 1500 });
  const done = expect(createUi(document, "en").hoverSessionDates((name) => name.startsWith("Add idempotency keys"), false)).rejects.toThrow(/with a relative time to hover/);
  await settleInAct(done);
  runOut();
});

/** The filter's conditions on a heading line, which clips them where `clipped` and fits them
 * otherwise: jsdom lays nothing out, so the box the strip measures is given its width. */
function mountFilter(clipped: boolean): void {
  for (const [name, width] of [["scrollWidth", 400], ["clientWidth", clipped ? 100 : 400]] as const) {
    const own = Object.getOwnPropertyDescriptor(Element.prototype, name)!;
    Object.defineProperty(Element.prototype, name, { configurable: true, get: () => width });
    onTestFinished(() => void Object.defineProperty(Element.prototype, name, own));
  }
  mountForTooltip(<ProjectFilterSummary filter={{ keyword: "site", tags: ["docs", "customer-facing"] }} />);
}

it("hoverFilterConditions puts up the tokens of the clipped filter", async () => {
  mountFilter(true);
  await settleInAct(createUi(document, "en").hoverFilterConditions());
  expect(Array.from(openTooltip()!.querySelectorAll("[data-list-motion]"), (chip) => chip.textContent)).toEqual(["site", "docs", "customer-facing"]);
  release(document.querySelector("[role=group]")!.parentElement!);
});

it("hoverFilterConditions fails for a filter that fits the heading's line", async () => {
  mountFilter(false);
  const done = expect(createUi(document, "en").hoverFilterConditions()).rejects.toThrow(/fit the heading's line/);
  await settleInAct(done);
  runOut();
});

/** A tab whose tooltip is the anchored shape, which the tab's own hover opens, beside one with none. */
function TabWithTip(): React.ReactElement {
  const ref = React.useRef<HTMLDivElement>(null);
  const { hoverProps, isHovered } = useHover({});
  return (
    <div role="tab" aria-label="Codex (not installed)" ref={ref} {...hoverProps}>
      Codex
      <Tooltip trigger="anchored" content="Codex is not installed." anchor={ref} hovered={isHovered} />
    </div>
  );
}

function mountTabs(): void {
  mountForTooltip(
    <div role="tablist">
      <div role="tab" aria-label="Claude Code">Claude Code</div>
      <TabWithTip />
    </div>,
  );
}

it("hoverAnchored puts up the tooltip of the control it names", async () => {
  mountTabs();
  await settleInAct(createUi(document, "en").hoverAnchored("Codex (not installed)", "Codex is not installed."));
  expect(openTooltip()?.textContent).toBe("Codex is not installed.");
  release(document.querySelector('[aria-label="Codex (not installed)"]')!);
});

it("hoverAnchored fails for a control with no tooltip", async () => {
  mountTabs();
  const done = expect(createUi(document, "en").hoverAnchored("Claude Code", "Codex is not installed.")).rejects.toThrow(/has no tooltip "Codex is not installed\.": its anchored tooltip is none/);
  await settleInAct(done);
  expect(openTooltip()).toBeNull();
});

it("hoverAnchored fails where the tooltip that opens is not the one named", async () => {
  mountTabs();
  const done = expect(createUi(document, "en").hoverAnchored("Codex (not installed)", "Grok is not installed.")).rejects.toThrow(
    /has no tooltip "Grok is not installed\.": its anchored tooltip is "Codex is not installed\."/,
  );
  await settleInAct(done);
  release(document.querySelector('[aria-label="Codex (not installed)"]')!);
});

/** A text field in a group whose hover opens a tooltip anchored to the input, as the clone directory field's does. */
function FieldWithTip({ tip }: { tip?: string }): React.ReactElement {
  const ref = React.useRef<HTMLInputElement>(null);
  const { hoverProps, isHovered } = useHover({});
  return (
    <div {...hoverProps}>
      <input ref={ref} aria-label="Directory" defaultValue="~/Projects" />
      {tip !== undefined && <Tooltip trigger="anchored" content={tip} anchor={ref} hovered={isHovered} />}
    </div>
  );
}

it("hoverField puts up the tooltip of the text field it names", async () => {
  mountForTooltip(<FieldWithTip tip="/Users/dev/Projects" />);
  await settleInAct(createUi(document, "en").hoverField("Directory", "/Users/dev/Projects"));
  expect(openTooltip()?.textContent).toBe("/Users/dev/Projects");
  release(document.querySelector("input")!);
});

it("hoverField fails for a text field with no tooltip", async () => {
  mountForTooltip(<FieldWithTip />);
  const done = expect(createUi(document, "en").hoverField("Directory", "/Users/dev/Projects")).rejects.toThrow(
    /has no tooltip "\/Users\/dev\/Projects": its anchored tooltip is none/,
  );
  await settleInAct(done);
  expect(openTooltip()).toBeNull();
});

/** A menu item whose label's content (not the item) carries the anchored tooltip, as a clipped menu label does. */
function ItemWithLabelTip({ tip, disabled }: { tip: string; disabled?: boolean }): React.ReactElement {
  const ref = React.useRef<HTMLSpanElement>(null);
  const { hoverProps, isHovered } = useHover({});
  return (
    <div role="menuitem" aria-disabled={disabled ? "true" : undefined}>
      <span data-slot="label">
        <span ref={ref} {...hoverProps}>
          feature/a-long-branch
          <Tooltip trigger="anchored" content={tip} anchor={ref} hovered={isHovered} />
        </span>
      </span>
    </div>
  );
}

it("hoverMenuLabel puts up the tooltip of a menu item's label content", async () => {
  mountForTooltip(<ItemWithLabelTip tip="feature/a-long-branch-name" />);
  await settleInAct(createUi(document, "en").hoverMenuLabel("feature/a-long-branch", "feature/a-long-branch-name"));
  expect(openTooltip()?.textContent).toBe("feature/a-long-branch-name");
  release(document.querySelector(`${partSelector.itemLabel} > *`)!);
});

it("hoverMenuLabel reaches the label of a disabled menu item too", async () => {
  mountForTooltip(<ItemWithLabelTip tip="feature/a-long-branch-name" disabled />);
  await settleInAct(createUi(document, "en").hoverMenuLabel("feature/a-long-branch", "feature/a-long-branch-name"));
  expect(openTooltip()?.textContent).toBe("feature/a-long-branch-name");
  release(document.querySelector(`${partSelector.itemLabel} > *`)!);
});

it("hoverMenuLabel fails where the tooltip that opens is not the one named", async () => {
  mountForTooltip(<ItemWithLabelTip tip="feature/a-long-branch-name" />);
  const done = expect(createUi(document, "en").hoverMenuLabel("feature/a-long-branch", "main")).rejects.toThrow(
    /has no tooltip "main": its anchored tooltip is "feature\/a-long-branch-name"/,
  );
  await settleInAct(done);
  release(document.querySelector(`${partSelector.itemLabel} > *`)!);
});

/** A menu item whose label holds two lines, the second of which (an identifier) carries the anchored tooltip, as the
 * Copy session ID item does: the pointer entering the first line, or the wrapper around both, opens nothing. */
function ItemWithLineTip({ tip }: { tip: string }): React.ReactElement {
  const ref = React.useRef<HTMLSpanElement>(null);
  const { hoverProps, isHovered } = useHover({});
  return (
    <div role="menuitem">
      <span data-slot="label">
        <span className="flex-col">
          <span>Copy session ID</span>
          <span ref={ref} {...hoverProps}>
            bb1cf4cb-37e3-4ea1
            <Tooltip trigger="anchored" content={tip} anchor={ref} hovered={isHovered} />
          </span>
        </span>
      </span>
    </div>
  );
}

it("hoverMenuLabel with a line points at that line inside the label", async () => {
  mountForTooltip(<ItemWithLineTip tip="bb1cf4cb-37e3-4ea1-9907" />);
  await settleInAct(createUi(document, "en").hoverMenuLabel((name) => name.startsWith("Copy session ID"), "bb1cf4cb-37e3-4ea1-9907", "bb1cf4cb-37e3-4ea1"));
  expect(openTooltip()?.textContent).toBe("bb1cf4cb-37e3-4ea1-9907");
  release(document.querySelector(`${partSelector.itemLabel} span span:last-child`)!);
});

it("hoverMenuLabel without a line leaves a tooltip on the second line shut", async () => {
  mountForTooltip(<ItemWithLineTip tip="bb1cf4cb-37e3-4ea1-9907" />);
  const done = expect(createUi(document, "en").hoverMenuLabel((name) => name.startsWith("Copy session ID"), "bb1cf4cb-37e3-4ea1-9907")).rejects.toThrow(
    /its anchored tooltip is none/,
  );
  await settleInAct(done);
});

it("hoverMenuLabel fails where no line of the label reads the one named", async () => {
  mountForTooltip(<ItemWithLineTip tip="bb1cf4cb-37e3-4ea1-9907" />);
  const done = expect(createUi(document, "en").hoverMenuLabel((name) => name.startsWith("Copy session ID"), "x", "no such line")).rejects.toThrow(
    /that reads no such line/,
  );
  await settleInAct(done);
});

it("touchPress opens a help tip's explanation in the popover a finger gets", async () => {
  mountWindow();
  await settleInAct(createUi(document, "en").touchPress("About Billing"));
  expect(openPopover()?.textContent).toBe("Billing is charged monthly.");
  expect(openTooltip()).toBeNull();
});

it("touchPress fails for a control whose touch press opens no popover", async () => {
  mountWindow();
  const done = expect(createUi(document, "en").touchPress("Billing")).rejects.toThrow(/opened no popover/);
  await settleInAct(done);
});

it("tapTopBarStatus opens the top bar glyph's text in a popover", async () => {
  mountWindow();
  await settleInAct(createUi(document, "en").tapTopBarStatus());
  expect(openPopover()?.textContent).toBe("Archived");
  expect(openTooltip()).toBeNull();
});
