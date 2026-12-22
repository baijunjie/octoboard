import { Clock, MousePointerClick, Zap, type LucideIcon } from "lucide-react";

import type { SendMode } from "../protocol";

export const SEND_MODE_ICONS: Record<SendMode, LucideIcon> = {
  now: Zap,
  when_idle: Clock,
  manual: MousePointerClick,
};
