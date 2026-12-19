/** How long a card's frame plays (`PanelFlash.css` holds it for 30% and fades it for the rest). */
export const PANEL_FLASH_ANIMATION_MS = 1400;

/** How long a card's flash is kept (`usePanelFlash`): the animation, with a margin. */
export const PANEL_FLASH_MS = PANEL_FLASH_ANIMATION_MS + 100;

/**
 * The frame a panel card shows as it comes on screen or on an explicit request to show it: the focus ring's colour,
 * 2 px inside the card's edge, holding briefly and fading away. It is only drawn, never focus: it takes no pointer and
 * is hidden from assistive technology. The card is its positioned, rounded parent; a new `key` plays it again.
 */
export function PanelFlash(): React.ReactElement {
  return <span aria-hidden="true" style={{ animationDuration: `${PANEL_FLASH_ANIMATION_MS}ms` }} className="panel-flash pointer-events-none absolute inset-0 z-10 rounded-[inherit] ring-2 ring-inset ring-focus" />;
}
