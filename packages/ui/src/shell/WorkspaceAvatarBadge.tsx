import React from "react";

import { useT } from "../i18n/react";
import { RailCountBadge } from "./RailCountBadge";
import { WavingHandBadge } from "./WavingHandBadge";

/** A workspace avatar's decorative badge, on its top end corner as the rail's other counts are: the waving hand while
 * any of the workspace's sessions waits for the user, otherwise how many of its sessions are not archived; nothing when
 * there are none. The avatar supplies its tooltip and accessible name. */
export function WorkspaceAvatarBadge({ waiting, count }: {
  /** Whether a session of the workspace shows as waiting for the user. */
  waiting: boolean;
  /** The workspace's unarchived sessions, its hub sessions included. */
  count: number;
}): React.ReactElement | null {
  const t = useT();
  if (waiting) return <WavingHandBadge />;
  if (count === 0) return null;
  return <RailCountBadge count={count} overflowLabel={t("rail.countBadgeOverflow")} color="success" />;
}
