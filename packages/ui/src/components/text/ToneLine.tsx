import { Info } from "lucide-react";
import React from "react";

/** A note: a line marked by the circled `i`. */
export function ToneLine({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <p className="flex items-start gap-2 text-sm">
      <Info className="mt-0.5 size-4 shrink-0 text-accent-soft-foreground" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}
