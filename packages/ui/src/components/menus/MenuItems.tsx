import { CircleAlert, TriangleAlert, type LucideIcon } from "lucide-react";
import React, { useCallback, useContext, useEffect, useId, useRef, useState } from "react";

import { errorPresentation, type ErrorPresentation } from "../../errors/errorPresentation";
import { isolate } from "../../i18n/isolate";
import { NO_RECORDS } from "../../errors/daemonMessage";
import { failureSummaryText, rawFailureText } from "../../errors/errorText";
import { DaemonErrorMessage } from "../alerts/DaemonErrorMessage";
import { errorRemedy } from "../alerts/errorParts";
import { useAlertAnnouncement } from "../announce/useAlertAnnouncement";
import { HeadedTooltip } from "../hint/HeadedTooltip";
import { ReasonText } from "../text/ReasonText";
import { reasonText } from "../../format/reason";
import { AFTER_FOCUS_MOVE_DELAY_MS, StatusAnnouncer } from "../announce/StatusAnnouncer";
import { useCurrentLanguage, useT } from "../../i18n/react";
import { FadeOverflow } from "../text/FadeOverflow";
import { registerMenuCommand } from "./menuCommands";
import { useLatest } from "../hooks/useLatest";
import { MODAL_DIALOG, TABBABLE } from "../focus/selectors";
import { useResolvedMenuEntries } from "./useResolvedMenuEntries";
import { MenuShortcutScope } from "./menuShortcutScope";
import type { ActionMenuEntry, ActionMenuItem, ActionMenuLoadResult, ActionMenuPanel, ActionMenuPanelContext, ActionMenuSubmenu } from "./menuEntries";
import { activateMenuItem, containsText, Description, Kbd, KbdContent, Label, MenuChoices, MenuItem, MenuItemCheck, MenuList, MenuPopover, MenuSection, MenuSeparator, Spinner, Submenu, SubmenuIndicator, Tooltip, useCloseSubmenu, useKeyboardModality, useMenuFiltered, useSubmenuPanel, useTooltipHover } from "../../primitives";

/** HeroUI's menu item label ignores the pointer, and its content inherits that, so a clipped label never sees
 * the hover that opens its tooltip. The label's content takes the pointer back, a disabled item's too (see
 * `DISABLED_ROW_CLASS`); a press on it still bubbles to the item, which runs it as before.
 *
 * The cursor over that content stays the one the row shows elsewhere: the row's hand on an item that can be
 * chosen, where WebKit gives the `label` element its own arrow, and on a disabled item the arrow the pointer
 * passing through the row shows, where HeroUI's disabled label would show `not-allowed`. */
function labelPointerClass(disabled: boolean): string {
  return `*:pointer-events-auto ${disabled ? "cursor-default" : "cursor-[inherit]"}`;
}

/** A disabled row that its label's content has given the pointer back to matches `:hover` and `:active` while the
 * pointer is on that content, so HeroUI's hover fill and press shrink are cancelled on it; it stays at full
 * opacity too (see `renderItem`). */
const DISABLED_ROW_CLASS = "ui-disabled:opacity-100 ui-disabled:hover:bg-transparent ui-disabled:active:transform-none";

/** Whether an item cannot be chosen: it is disabled, or it gives a reason it cannot be. */
function isDisabledItem(entry: ActionMenuItem): boolean {
  return Boolean(entry.disabled || entry.reason);
}

/** A lucide glyph is drawn quieter than the label beside it, or in the danger colour with a
 * destructive item's label; an element (an agent's mark) keeps its own colours. */
function ItemIcon({
  icon,
  destructive,
  className,
}: {
  icon: LucideIcon | React.ReactElement;
  destructive?: boolean;
  className?: string;
}): React.ReactElement {
  if (React.isValidElement(icon)) return icon;
  const Icon = icon;
  return <Icon className={`size-4 shrink-0 ${destructive ? "text-danger" : "text-app-muted"}${className ? ` ${className}` : ""}`} />;
}

function isLeaf(entry: ActionMenuEntry | undefined): entry is ActionMenuItem {
  return entry !== undefined && entry !== "separator" && !("items" in entry) && !("panel" in entry) && !("heading" in entry);
}

function isChoice(entry: ActionMenuEntry | undefined): entry is ActionMenuItem {
  return isLeaf(entry) && entry.selected !== undefined;
}


/** What a panel of custom content sits in. react-aria hands a submenu's props to its menu, which a
 * panel is not, so the ones that make it part of the menu are applied here (`useSubmenuPanel`): the
 * ref that keeps the pointer's way to it open, and the keys that leave it. Content that moves focus
 * with the arrow keys marks the elements on its start edge `data-panel-edge="start"`: the key
 * towards the menu leaves from one of those, where anywhere else it moves within the content. */
function PanelBody({ children }: { children: (context: ActionMenuPanelContext) => React.ReactNode }): React.ReactElement {
  const { ref, id, labelledBy, autoFocus, close, onKeyDown, onKeyUp } = useSubmenuPanel();
  return (
    <div
      ref={ref}
      id={id}
      // Focusable so that the arrow key which opens a submenu a hover opened can land here (react-aria
      // focuses this element); focus is passed on to the content's first tabbable element at once.
      tabIndex={-1}
      onFocus={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.querySelector<HTMLElement>(TABBABLE)?.focus();
      }}
      // react-aria's handler stops the key it acts on, which keeps the content from also moving
      // focus; one it does not act on (the key away from the menu) goes on to the content.
      onKeyDownCapture={(event) => {
        if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && (event.target as Element).closest('[data-panel-edge="start"]')) onKeyDown?.(event);
      }}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
    >
      {children({ close, labelledBy, autoFocus })}
    </div>
  );
}

/** `autoFocus` is the root menu's, for a menu opened on its context target: the keyboard's focuses its first item
 * as a menu opened from its trigger with the keyboard does, a right-click's the menu itself. `noMatch` is for a menu
 * a `MenuFilter` narrows to the items whose label contains `query`: `message` is what the menu says while none does. */
export function MenuItems({ entries: source, autoFocus, noMatch }: { entries: ActionMenuEntry[]; autoFocus?: "first" | "menu"; noMatch?: { query: string; message: string } }): React.ReactElement {
  // A heading with no plain item after it draws nothing, so it is dropped before a separator next to it is judged.
  const entries = useResolvedMenuEntries(source).filter((entry, index, all) => typeof entry !== "object" || !("heading" in entry) || (isLeaf(all[index + 1]) && !isChoice(all[index + 1])));
  const t = useT();
  // A filtered menu runs no shortcut letter, so it draws no key cap for one either.
  const filtered = useMenuFiltered();
  const shortcutsActive = useContext(MenuShortcutScope) && !filtered;
  const prefix = useId();
  const root = useRef<HTMLDivElement>(null);
  const itemRefs = useRef(new Map<number, HTMLElement>());
  const itemId = (index: number) => `${prefix}:${index}`;
  const rememberItem = useCallback((node: HTMLElement | null, index: number) => {
    if (node) itemRefs.current.set(index, node);
    else itemRefs.current.delete(index);
  }, []);
  const latest = useLatest({ entries, shortcutsActive });
  useEffect(() => registerMenuCommand((event) => {
    if (!latest.current.shortcutsActive || event.repeat || event.isComposing || event.keyCode === 229) return false;
    const menu = root.current?.querySelector('[role="menu"]');
    if (!menu || document.activeElement?.closest('[role="menu"]') !== menu || document.querySelectorAll('[role="menu"]').length !== 1) return false;
    const dialog = root.current?.closest('[role="dialog"]');
    if ([...document.querySelectorAll(MODAL_DIALOG)].some((held) => held !== dialog)) return false;
    const index = latest.current.entries.findIndex((entry) => isLeaf(entry) && entry.commandShortcut?.matches(event));
    if (index < 0) return false;
    const entry = latest.current.entries[index];
    const item = itemRefs.current.get(index);
    if (!isLeaf(entry) || isDisabledItem(entry) || !item) return false;
    activateMenuItem(item);
    return true;
  }), [latest]);
  // Each menu owns its keys, including actions bubbling from a deeper submenu.
  const run = (key: string) => {
    if (!key.startsWith(`${prefix}:`)) return;
    const entry = entries[Number(key.slice(prefix.length + 1))];
    if (entry && isLeaf(entry)) entry.onClick();
  };

  // The disabled style fades the whole item, which would take its text below the contrast it needs; so a
  // disabled item stays at full opacity and is dimmed by its icon fading and its label taking the secondary
  // text colour. A shortcut at its end keeps its colour. Its label still takes the pointer, so that a clipped
  // name shows its tooltip, without the row lighting or shrinking under it. Overriding HeroUI's disabled look
  // this way, the row's fade and the label's (`[data-disabled=true] .label`) and the label taking the pointer, is
  // by the user's decision.
  const renderItem = (entry: ActionMenuItem, index: number) => {
    const disabled = isDisabledItem(entry);
    const note = entry.reason ?? entry.note;
    return (
      <MenuItem
        key={index}
        id={itemId(index)}
        textValue={entry.label}
        ref={(node) => rememberItem(node, index)}
        shortcut={entry.commandShortcut?.label ?? entry.shortcut}
        data-marquee-scope
        label={note && !entry.description ? t("menu.nameWithReason", { name: isolate(entry.ariaLabel ?? entry.label), reason: reasonText(note) }) : entry.ariaLabel}
        className={disabled ? DISABLED_ROW_CLASS : undefined}
        danger={entry.destructive}
        disabled={disabled}
        closeOnSelect={entry.closeOnSelect}
      >
        {disabled ? (
          <span aria-hidden="true" className="flex shrink-0 opacity-(--disabled-opacity)">
            <ItemIcon icon={entry.icon} destructive={entry.destructive} className={entry.iconClassName} />
          </span>
        ) : (
          <ItemIcon icon={entry.icon} destructive={entry.destructive} className={entry.iconClassName} />
        )}
        {/* A label is often a name the user typed, so it reads in its own direction; `content` sets
            its own. */}
        <span className="flex min-w-0 flex-1 flex-col">
          {/* HeroUI sizes a menu item's label to its text (`w-fit`), which would run a long one under
              `end`; `max-w-full` keeps it to its column, where it fades. */}
          <Label className={`min-w-0 max-w-full text-clip ${labelPointerClass(disabled)}${disabled ? " text-app-muted opacity-100" : ""}`}>
            {entry.content ?? <FadeOverflow as="span" className="block" dir="auto" titleWhenClipped={entry.label}>{entry.label}</FadeOverflow>}
          </Label>
          {entry.description && <Description className="sr-only">{entry.description}</Description>}
          {note && <span aria-hidden="true" className="text-xs text-app-muted"><ReasonText reason={note} /></span>}
        </span>
        {!entry.reason && (entry.shortcut ? (filtered ? null : <MenuShortcut letter={entry.shortcut} />) : entry.end)}
        {entry.selected !== undefined && <MenuItemCheck />}
      </MenuItem>
    );
  };

  const nodes: React.ReactNode[] = [];
  // A run of consecutive `selected` items is a section of its own with single selection, so the
  // menu's other items stay plain menu items rather than becoming radios.
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (isChoice(entry)) {
      const group: number[] = [];
      while (index < entries.length && isChoice(entries[index])) group.push(index++);
      index--;
      nodes.push(
        <MenuChoices key={group[0]} selected={group.filter((i) => (entries[i] as ActionMenuItem).selected).map(itemId)}>
          {group.map((i) => renderItem(entries[i] as ActionMenuItem, i))}
        </MenuChoices>,
      );
    } else if (entry === "separator") {
      // A menu built from conditional items can leave a separator with nothing on one side; a separator
      // is drawn only between two items, and a run of them draws one.
      if (nodes.length > 0 && index < entries.length - 1 && entries[index + 1] !== "separator") nodes.push(<MenuSeparator key={index} />);
    } else if ("heading" in entry) {
      // The plain items that follow, up to the first entry that is not a plain item, are its section.
      const group: number[] = [];
      while (index + 1 < entries.length && isLeaf(entries[index + 1]) && !isChoice(entries[index + 1])) group.push(++index);
      nodes.push(
        <MenuSection key={index} heading={entry.label} headingClassName="px-2.5 pt-2 pb-1 text-xs font-medium text-app-muted [overflow-wrap:anywhere]">
          {group.map((i) => renderItem(entries[i] as ActionMenuItem, i))}
        </MenuSection>,
      );
    } else if ("items" in entry || "panel" in entry) {
      nodes.push(<SubmenuEntry key={`${index}:${entry.label}`} entry={entry} id={itemId(index)} />);
    } else {
      nodes.push(renderItem(entry, index));
    }
  }
  return (
    <div ref={root} className="contents" onKeyDownCapture={(event) => {
      if (!shortcutsActive || event.defaultPrevented || event.repeat || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (!(event.target instanceof Element) || event.target.closest('[role="menu"]') !== root.current?.querySelector('[role="menu"]')) return;
      const index = entries.findIndex((entry) => isLeaf(entry) && entry.shortcut?.toLowerCase() === event.key.toLowerCase());
      if (index < 0) return;
      event.preventDefault();
      event.stopPropagation();
      const entry = entries[index];
      if (isLeaf(entry) && isDisabledItem(entry)) return;
      const item = itemRefs.current.get(index);
      if (!item) return;
      // Selection and closing stay react-aria's, including entries that keep their menu open.
      activateMenuItem(item);
    }}>
      <MenuList onAction={run} autoFocus={autoFocus}>
        {nodes}
      </MenuList>
      {noMatch && <NoMatchLine message={noMatch.message} nothingMatches={!entries.some((entry) => entry !== "separator" && !("heading" in entry) && containsText(entry.label, noMatch.query))} />}
    </div>
  );
}

/** What a filtered menu says while no item matches: quiet text on the column of the items' labels, with no glyph,
 * drawn after the menu rather than as its empty state, which react-aria would wrap in a menu item with no name. Focus
 * stays in the filter field, so a status region speaks the sentence, which lives as long as the menu so that it exists
 * before the list empties, and the text itself is hidden from assistive technology. `className` is the line's inset,
 * for a list whose labels stand elsewhere than a menu's. */
export function NoMatchLine({ message, nothingMatches, className = "ps-11 pe-2.5" }: { message: string; nothingMatches: boolean; className?: string }): React.ReactElement {
  return (
    <>
      <StatusAnnouncer text={nothingMatches ? message : undefined} />
      {nothingMatches && <p aria-hidden="true" className={`${className} py-2 text-sm text-app-muted`}>{message}</p>}
    </>
  );
}

type SubmenuStatus = { warning: string } | { error: ErrorPresentation };

function SubmenuEntry({ entry, id }: { entry: ActionMenuSubmenu | ActionMenuPanel; id: string }): React.ReactElement {
  const t = useT();
  const language = useCurrentLanguage();
  const [status, setStatus] = useState<SubmenuStatus>();
  const [statusAttempt, setStatusAttempt] = useState(0);
  const [focused, setFocused] = useState(false);
  const keyboardFocus = useKeyboardModality() && focused;
  const anchor = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLDivElement>(null);
  const { hoverProps, isHovered } = useTooltipHover({});
  const descriptionId = useId();
  const error = status && "error" in status ? status.error : undefined;
  const warning = status && "warning" in status ? status.warning : undefined;
  const summary = error === undefined ? warning : failureSummaryText(t, language, error, NO_RECORDS);
  const remedy = error === undefined ? undefined : errorRemedy(error);
  const diagnostic = error === undefined ? undefined : error instanceof Error && error.cause instanceof Error ? error.message : rawFailureText(error);
  // The pointer cannot scroll a tooltip. Keep a short excerpt and retain the full text in the description.
  const diagnosticExcerpt = diagnostic?.slice(0, 400).split("\n").slice(0, 4).join("\n");
  return (
    <Submenu>
      {/* HeroUI gives submenu triggers ps-2, while Dropdown items use px-2.5. */}
      <MenuItem ref={trigger} id={id} textValue={entry.label} describedBy={summary ? descriptionId : undefined} onFocusChange={setFocused} data-marquee-scope className="ps-2.5!">
        <ItemIcon icon={entry.icon} className={entry.iconClassName} />
        <Label className={`min-w-0 flex-1 text-clip ${labelPointerClass(false)}`}>
          <FadeOverflow as="span" className="block" dir="auto" titleWhenClipped={entry.label}>{entry.label}</FadeOverflow>
        </Label>
        {summary && <span id={descriptionId} className="sr-only">{summary}{remedy && <> {remedy}</>}{diagnostic && <> {diagnostic}</>}</span>}
        {error !== undefined && <SubmenuFailureAnnouncement key={String(statusAttempt)} summary={summary} />}
        {warning && <StatusAnnouncer text={warning} firstWriteDelayMs={AFTER_FOCUS_MOVE_DELAY_MS} element="span" />}
        {status && (
          <>
            <span {...hoverProps} ref={anchor} role="img" aria-label={t(error === undefined ? "mark.tone.warning" : "mark.tone.danger")} className="flex shrink-0">
              {error === undefined
                ? <TriangleAlert className="size-3.5 text-warning-soft-foreground" />
                : <CircleAlert className="size-3.5 text-danger-soft-foreground" />}
            </span>
            <Tooltip trigger="anchored" anchor={anchor} hovered={isHovered || keyboardFocus} immediate={keyboardFocus} key={String(keyboardFocus)} content={error === undefined ? warning : (
              <HeadedTooltip heading={t("menu.loadFailed")}>
                <p><DaemonErrorMessage error={error} part="summary" /></p>
                {remedy && <div>{remedy}</div>}
                {diagnosticExcerpt && <p dir="auto" className="font-mono whitespace-pre-line [overflow-wrap:anywhere]">{diagnosticExcerpt}{diagnosticExcerpt !== diagnostic ? "…" : ""}</p>}
              </HeadedTooltip>
            )} />
          </>
        )}
        {/* The chevron points toward the submenu in either reading direction. */}
        <SubmenuIndicator className="rtl:-scale-x-100" />
      </MenuItem>
      <MenuPopover className={error === undefined ? "max-w-72" : "max-w-72 opacity-0 pointer-events-none"}>
        {"panel" in entry ? <PanelBody>{entry.panel}</PanelBody> : entry.loadItems ? (
          <LoadedMenuItems load={entry.loadItems} onStatus={(next, restoreFocus) => {
            setStatus(next);
            if (next && "error" in next) setStatusAttempt((attempt) => attempt + 1);
            if (restoreFocus) trigger.current?.focus();
          }} />
        ) : <MenuItems entries={entry.items} />}
      </MenuPopover>
    </Submenu>
  );
}

/** The list is read afresh on open. Failed loads close only this submenu and leave their explanation on its trigger. */
function LoadedMenuItems({ load, onStatus }: {
  load: () => Promise<ActionMenuLoadResult>;
  onStatus: (status: SubmenuStatus | undefined, restoreFocus?: boolean) => void;
}): React.ReactElement {
  const t = useT();
  const closeSubmenu = useCloseSubmenu();
  const [result, setResult] = useState<ActionMenuLoadResult>();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let current = true;
    const closeWithStatus = (status: SubmenuStatus) => {
      const restoreFocus = root.current?.contains(document.activeElement) ?? false;
      closeSubmenu();
      onStatus(status, restoreFocus);
    };
    load().then(
      (loaded) => {
        if (!current) return;
        const warning = loaded.warning ? { warning: loaded.warning } : undefined;
        if (warning && !loaded.items.length) closeWithStatus(warning);
        else {
          setResult(loaded);
          onStatus(warning);
        }
      },
      (err: unknown) => {
        if (current) closeWithStatus({ error: errorPresentation(err) });
      },
    );
    return () => { current = false; };
  }, []);
  return (
    <div ref={root} className="contents">
      <StatusAnnouncer text={result ? undefined : t("menu.loading")} />
      <MenuItems entries={result?.items ?? [{ label: t("menu.loading"), icon: <Spinner size="sm" />, disabled: true, onClick: () => {} }]} />
    </div>
  );
}

function SubmenuFailureAnnouncement({ summary }: { summary?: string }): React.ReactElement {
  const t = useT();
  const announcement = useAlertAnnouncement(true, undefined, AFTER_FOCUS_MOVE_DELAY_MS);
  return (
    <span key={announcement.key} role={announcement.role} className="sr-only">
      {t("menu.loadFailed")}{t("common.sentenceSeparator")}{summary}
    </span>
  );
}

function MenuShortcut({ letter }: { letter: string }): React.ReactElement {
  return <Kbd decorative dir="ltr" slot="keyboard" className="ms-auto shrink-0 in-ui-hovered:bg-surface"><KbdContent>{letter}</KbdContent></Kbd>;
}
