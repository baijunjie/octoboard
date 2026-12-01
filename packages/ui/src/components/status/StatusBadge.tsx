import React from "react";

import { Chip } from "../../primitives";

export type StatusBadgeColor = "default" | "accent" | "help" | "success" | "warning" | "danger";
export type StatusBadgeVariant = "soft" | "bordered";
export type StatusBadgeSize = "sm" | "md" | "lg";

/* `wrapRadius` is half the one-line height, so a wrapping badge that fits on one line is the same pill as any
   other, and one that wraps keeps the corners of that pill instead of turning into a blob. */
const SIZES: Record<StatusBadgeSize, { spacing: string; single: string; wrapRadius: string }> = {
  sm: { spacing: "px-2 py-0.5 text-xs leading-4", single: "w-5", wrapRadius: "rounded-[10px]" },
  md: { spacing: "px-2 py-0.5 text-xs leading-5", single: "w-6", wrapRadius: "rounded-[12px]" },
  lg: { spacing: "px-3 py-1 text-sm leading-5", single: "w-7", wrapRadius: "rounded-[14px]" },
};

/* Fill, text and edge are the shared tints of styles/palette.css (`--tint-{colour}-bg`, `-fg` and `-edge`), the same
   colours an `InlineReference` is drawn from; the edge is the bordered variant's hairline and the chip never takes it.
   The neutral badge's text is HeroUI's `--default-foreground`, which styles/palette.css has no token for.
   The classes are spelled out, since Tailwind finds them by their text. */
const COLORS: Record<StatusBadgeColor, { soft: string; ring: string }> = {
  default: { soft: "bg-[var(--tint-default-bg)] text-[var(--default-foreground)]", ring: "ring-[var(--tint-default-edge)]" },
  accent: { soft: "bg-[var(--tint-accent-bg)] text-[var(--tint-accent-fg)]", ring: "ring-[var(--tint-accent-edge)]" },
  help: { soft: "bg-[var(--tint-help-bg)] text-[var(--tint-help-fg)]", ring: "ring-[var(--tint-help-edge)]" },
  success: { soft: "bg-[var(--tint-success-bg)] text-[var(--tint-success-fg)]", ring: "ring-[var(--tint-success-edge)]" },
  warning: { soft: "bg-[var(--tint-warning-bg)] text-[var(--tint-warning-fg)]", ring: "ring-[var(--tint-warning-edge)]" },
  danger: { soft: "bg-[var(--tint-danger-bg)] text-[var(--tint-danger-fg)]", ring: "ring-[var(--tint-danger-edge)]" },
};

const RING = "ring-1 ring-inset";

function colorClasses(color: StatusBadgeColor, variant: StatusBadgeVariant): string {
  const { soft, ring } = COLORS[color];
  return variant === "soft" ? soft : `${soft} ${RING} ${ring}`;
}

/** A small pill after a name, carrying a state or qualifier of it: a status ("Not added", "Logged
 * in"), the account a session runs under, an agent, the value an unset field inherits, the size of a
 * context. Built on HeroUI's Chip, with `sm` (20px, the default), `md` (24px) and `lg` (28px) sizes.
 * Rounded and never shrinking (unless `overflow` says otherwise), so the name beside it is
 * what gives way when the room runs out.
 *
 * `color` is one of the shared tints of styles/palette.css (`--tint-{colour}-bg`, `-fg`, `-edge`: neutral, HeroUI's four and
 * the app's purple `help`, for help and hints), the colours an `InlineReference` is drawn from too. `variant` is
 * `"soft"` (borderless, for a state) or `"bordered"` (a hairline edge, for a qualifier of the name; the default).
 *
 * The neutral badge is the foreground at 8% in light and 10% in dark, with `--default-foreground` as text and a
 * hairline of `--app-muted` at 28%. The fill is translucent, as the coloured ones are, so it deepens on a grey surface
 * (a hovered or selected row) instead of vanishing into it. A coloured badge has HeroUI's soft fill (12-15% of the
 * colour) and, bordered, a hairline mixed 35% from the solid colour; HeroUI's soft foreground alone falls to
 * 3.5:1-4.3:1 on some surfaces, so the text is mixed toward the foreground (15% in light for accent, warning and
 * danger, 20% for success; 15% for accent and 25% for danger in dark, none for success and warning). Measured with the
 * fill composited over the field and the floating surfaces (dialog, popover, tooltip), the floating and the pane's
 * control fill and their hovers, the sidebar row resting, hovered and selected, `--panel` with its hover and selected
 * fills, `--background`, `--panel-sidebar` and `--chrome`, the Git change list's rows (the sidebar's surface) and a
 * card on `--surface`, the text minima are, in light, 10.68:1 neutral, 4.51:1 accent, 4.65:1 success, 4.65:1 warning,
 * 4.75:1 danger and 6.45:1 help, at the worst on a hovered control fill (the neutral fill read by the focus view's
 * count badge on the sidebar's hovered tertiary button is 9.42:1); in dark 7.26:1 neutral, 4.51:1 accent, 5.06:1
 * success, 5.54:1 warning, 4.59:1 danger and 5.71:1 help, at the worst on a floating surface's hovered control fill.
 * The fills and the hairline are decorative, held to no contrast ratio: the fills stay a faint step off their surface
 * and the hairline a faint edge off its fill.
 *
 * A comma that only assistive technology reads keeps the name and the value apart, which
 * `separated={false}` leaves out for a badge with no name before it. Text or a number of one
 * character (counted by code point, after dropping empty children such as a `false` condition) is a
 * circle: a fixed width as wide as the badge is tall, with no side padding, so the character is
 * centred in either reading direction. `single` forces that layout for content that is not detected
 * as one character, such as an element holding one glyph. `overflow` lets the badge shrink for text
 * that may be long: `"wrap"` breaks it inside a long word (a path in a tooltip, which cannot run past
 * its width); `"fade"` keeps it on one line and lets the badge shrink to what its row leaves it, a flex
 * row of its own (a glyph and the text), with the caller giving the text a `FadeOverflow` that fades it
 * once it no longer fits, and is never the circle. `dir` is the direction of that text where it is not the UI's. The other props, a `ref`
 * among them, go to the badge's span. */
export function StatusBadge({ children, className = "", color = "default", variant = "bordered", size = "sm", separated = true, single = false, overflow, dir, ...rest }: Omit<React.ComponentProps<"span">, "color"> & {
  children?: React.ReactNode;
  className?: string;
  color?: StatusBadgeColor;
  variant?: StatusBadgeVariant;
  size?: StatusBadgeSize;
  separated?: boolean;
  single?: boolean;
  overflow?: "wrap" | "fade";
  dir?: "ltr" | "auto";
}): React.ReactElement {
  const round = overflow !== "fade" && (single || isSingleCharacter(children));
  return (
    <>
      {separated && <span className="sr-only">, </span>}
      <Chip
        {...rest}
        size={size}
        color={color === "help" ? "default" : color}
        dir={dir}
        data-color={color}
        data-variant={variant}
        data-size={size}
        className={`font-[weight:inherit] ${overflow === "fade" ? "inline-flex min-w-0 shrink items-center whitespace-nowrap rounded-full" : `inline w-auto ${overflow === "wrap" ? `min-w-0 shrink ${SIZES[size].wrapRadius} whitespace-normal [overflow-wrap:anywhere]` : "shrink-0 whitespace-nowrap rounded-full"}`} ${colorClasses(color, variant)} ${SIZES[size].spacing} ${round ? `inline-block ${SIZES[size].single} px-0 text-center` : ""} ${className}`}
      >
        {/* Content goes directly in the badge, with no chip label: its padding is more than a
            single-character badge and the compact metadata badges can take. */}
        {children}
      </Chip>
    </>
  );
}

/** Whether the content is text (or a number) of one character, counted by code point so a letter outside the BMP
 * is one. Empty children (`false`, `null`) are dropped first, so a conditional sibling that renders nothing does not
 * hide a lone character. */
function isSingleCharacter(children: React.ReactNode): boolean {
  const parts = React.Children.toArray(children);
  if (parts.length !== 1) return false;
  const [only] = parts;
  return (typeof only === "string" || typeof only === "number") && Array.from(String(only)).length === 1;
}
