import type { LucideIcon } from "lucide-react";
import React from "react";

import { Button } from "../../primitives";

/** One action under a field: `label` names it, `icon` leads it, `pending` holds it unavailable while what it started runs. */
export interface FieldAction {
  key: string;
  label: string;
  icon?: LucideIcon;
  pending?: boolean;
  onPress: () => void;
}

/** The secondary actions under a field, after its description and error, for another way to fill the field than typing
 * (choose a folder, choose a file). Each is a standard small secondary button, with its icon before the label, a tab
 * stop of its own. They wrap onto further lines when the width runs out. */
export function FieldActions({ actions }: { actions: readonly FieldAction[] }): React.ReactElement {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {actions.map((action) => (
        <Button key={action.key} size="sm" variant="secondary" pending={action.pending} onPress={action.onPress}>
          {action.icon && <action.icon className="size-4" />}
          {action.label}
        </Button>
      ))}
    </div>
  );
}
