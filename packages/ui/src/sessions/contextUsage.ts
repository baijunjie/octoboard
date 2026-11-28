import type { SessionContext } from "../protocol";

/** How full a context window is: filling up above half, nearly full above 80%. */
export type ContextLevel = "normal" | "high" | "critical";

/** A context window: its size, the whole percent of it in use, what is left of it and how full that makes it. */
export interface ContextWindowUsage {
  size: number;
  percent: number;
  remaining: number;
  level: ContextLevel;
}

export function hasVisibleContext(context: SessionContext | null | undefined): context is SessionContext {
  return (context?.tokens ?? 0) > 0;
}

function contextLevel(percent: number): ContextLevel {
  if (percent > 80) return "critical";
  if (percent > 50) return "high";
  return "normal";
}

/** The use of a context's window, undefined where the agent gives no limit. The iOS app's port
 * (`SessionContextUsage`) is held to it by the case table `apps/ios/scripts/context-usage-cases.json`. */
export function contextWindowUsage(context: SessionContext): ContextWindowUsage | undefined {
  if (context.window == null) return undefined;
  // The daemon sends the agent's own share, a whole percent, with every limit; working it out is
  // only a fallback.
  const percent = context.used_percent ?? Math.round((context.tokens / context.window) * 100);
  return { size: context.window, percent, remaining: Math.max(0, context.window - context.tokens), level: contextLevel(percent) };
}
