import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { focusTopBar } from "../components/focus/regionFocus";
import { isMaximizedOnly } from "../layout/panelKind";
import { landInPanel } from "./panelLanding";
import { OWNER_KINDS, shownKinds, type OwnerKind, type PanelStacks } from "./stackState";
import type { PanelKind } from "../layout/panelKind";

type Kinds = Partial<Record<OwnerKind, PanelKind>>;

export interface FloatingPanel {
  /** The panel floating over the agent terminal for `owner`, if one is: never while the window docks
   * the pane, nor while the sidebar's drawer is open. */
  kind: PanelKind | undefined;
  /** Floats `kind` for `owner` kind in place of whichever floated for it, and sends focus into it
   * once it is on screen. */
  open: (owner: OwnerKind, kind: PanelKind) => void;
  /** Closes the panel floating for `owner`, if one is. */
  close: () => void;
  /** Records a panel opened in the docked pane, the one to float first when the window narrows. */
  noteOpened: (owner: OwnerKind, kind: PanelKind) => void;
  /** The panel `owner` had open last, docked or floating, if it ever had one. */
  lastOpened: (owner: OwnerKind) => PanelKind | undefined;
}

/** A panel that floats whenever it is open, in place of the one kept: the Questions panel, open for its set. */
export interface ForcedPanel {
  owner: OwnerKind;
  kind: PanelKind;
  /** Whether the panel is open. */
  open: boolean;
  /** Closes it for good (for its set), so it does not float again by itself. */
  close: () => void;
}

/**
 * The one panel that floats over the agent terminal in a window too narrow to dock the right pane
 * (`floats`, from `useAsideFloats`), per owner kind. It is kept apart from the stacks (`stacks`), so
 * nothing done while the window is narrow rewrites the docked layout the user keeps for a wider
 * one: the stacks only seed it, as the window narrows, with the panel the user opened last in the
 * docked pane (`noteOpened`, or floated since: `open`) if it is still open, else the stack's top one.
 * `lastOpened` also tells a swipe which panel to bring back (`paneSwipe.ts`).
 *
 * A panel that is open for something outside this hook (`forced`, the Questions panel while its set is open) is the one
 * that floats in place of the one kept, so a new set floats it and so does narrowing the window. It is never kept: floating
 * another panel in its place, and every way a floating panel is closed, close it for good through `forced.close`, and the
 * panel kept before is not floated again by that.
 *
 * The sidebar's drawer and a floating panel are never on screen together: opening the drawer closes
 * the panel of every owner kind, the window narrowing while the drawer is open floats none, and no
 * panel shows while it is open.
 *
 * Focus follows the user's own opening and closing: `open` sends it into the panel, waiting for a
 * lazily loaded panel's content unless the user moves it first, and a panel closing, or the window
 * crossing the width that floats panels, with focus left nowhere or in what that made inert (the
 * panel fading away, the terminal now covered) hands it to `focusTerminal`, which lands in a panel
 * still floating over the terminal, or to the top bar when there is no terminal to take it.
 */
export function useFloatingPanel({
  floats,
  owner,
  stacks,
  drawerOpen,
  focusTerminal,
  unavailable = [],
  forced,
}: {
  floats: boolean;
  owner: OwnerKind | undefined;
  stacks: PanelStacks;
  drawerOpen: boolean;
  focusTerminal: () => void;
  /** Kinds of `owner` with no panel just now (a project's Report panel while the selected session
   * has no pages): one that was floating floats no more, and stays closed when its panel comes back. */
  unavailable?: readonly string[];
  forced?: ForcedPanel;
}): FloatingPanel {
  const [lastOpened, setLastOpened] = useState<Kinds>({});
  const seeded = (): Kinds =>
    Object.fromEntries((Object.keys(OWNER_KINDS) as OwnerKind[]).map((kind) => {
      const open = (shownKinds(stacks[kind], OWNER_KINDS[kind]) as PanelKind[]).filter((candidate) => !isMaximizedOnly(candidate));
      const last = lastOpened[kind];
      return [kind, last !== undefined && open.includes(last) ? last : open[0]];
    }));
  const [kinds, setKinds] = useState<Kinds>(() => (floats && !drawerOpen ? seeded() : {}));
  const [seen, setSeen] = useState({ floats, drawerOpen });
  if (seen.floats !== floats || seen.drawerOpen !== drawerOpen) {
    setSeen({ floats, drawerOpen });
    if (drawerOpen && !seen.drawerOpen) {
      // The panel that was on screen is the one to bring back, as when `close` takes it away.
      const onScreen = floats && owner ? kinds[owner] : undefined;
      if (owner && onScreen !== undefined) setLastOpened((current) => ({ ...current, [owner]: onScreen }));
      setKinds({});
    } else if (floats && !seen.floats) setKinds(drawerOpen ? {} : seeded());
  }
  const forcedKind = forced?.open && forced.owner === owner ? forced.kind : undefined;
  const floating = floats && owner && !drawerOpen ? (forcedKind ?? kinds[owner]) : undefined;
  const kind = floating !== undefined && !unavailable.includes(floating) ? floating : undefined;
  // A kind that went unavailable is no longer the one floating: it is not floated again by itself
  // when it comes back, which would drop focus into a panel the user did not open.
  if (owner && floating !== undefined && kind === undefined && forcedKind === undefined) setKinds((current) => ({ ...current, [owner]: undefined }));

  // Each `open` asks once, whether or not the kind it floats was already floating.
  const [focusRequest, setFocusRequest] = useState<{ kind: PanelKind }>();
  useEffect(() => (focusRequest ? landInPanel(focusRequest.kind) : undefined), [focusRequest]);

  const shown = kind !== undefined;
  const layout = useRef({ shown, floats });
  // A panel that floats in by itself (`forced`) takes only the focus that was left in what it made inert, in the commit
  // that does it, before the browser drops it; the user's own opening is `open`'s request.
  useLayoutEffect(() => {
    const appeared = shown && !layout.current.shown && layout.current.floats === floats;
    if (!appeared || kind === undefined || kind !== forcedKind || !document.activeElement?.closest("[inert]")) return;
    return landInPanel(kind);
  }, [shown]);
  useEffect(() => {
    const before = layout.current;
    layout.current = { shown, floats };
    const closed = before.shown && !shown;
    // Focus is lost on `<body>`, and as good as lost in what was just made inert: the panel fading
    // away as it closes, or the agent terminal a panel now floats over.
    const active = document.activeElement;
    const lost = active === document.body || active === null || active.closest("[inert]") !== null;
    if (!(closed || before.floats !== floats) || !lost) return;
    focusTerminal();
    // With no session there is no terminal to take it, and the terminal leaves `<body>` as it is:
    // the top bar's first control takes it, as it does when a session goes away under focus.
    if (document.activeElement === document.body || document.activeElement === null) focusTopBar();
  }, [shown, floats]);

  return {
    kind,
    open: (ownerKind, next) => {
      if (forced && forced.owner === ownerKind) {
        // The forced panel is opened by the caller, for its set; another panel takes its place for good.
        if (next === forced.kind) return setFocusRequest({ kind: next });
        if (forced.open) forced.close();
      }
      setLastOpened((current) => ({ ...current, [ownerKind]: next }));
      setKinds((current) => ({ ...current, [ownerKind]: next }));
      setFocusRequest({ kind: next });
    },
    close: () => {
      if (forcedKind !== undefined && kind === forcedKind) {
        forced?.close();
        // The panel kept before is not what is left on screen once it is closed.
        if (owner) setKinds((current) => ({ ...current, [owner]: undefined }));
        return;
      }
      // A panel seeded as the window narrowed was never opened, but it was the one on screen.
      if (owner && kind !== undefined) setLastOpened((current) => ({ ...current, [owner]: kind }));
      if (owner) setKinds((current) => ({ ...current, [owner]: undefined }));
    },
    noteOpened: (ownerKind, opened) => {
      if (!isMaximizedOnly(opened)) setLastOpened((current) => ({ ...current, [ownerKind]: opened }));
    },
    lastOpened: (ownerKind) => lastOpened[ownerKind],
  };
}
