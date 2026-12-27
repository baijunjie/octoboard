import React from "react";

/** Six verified digits. At narrow widths leave room for seven monospace cells and their tracking. */
export function PairingCode({ code }: { code: string }): React.ReactElement {
  return (
    <div role="group" dir="ltr" aria-label={code.split("").join(" ")} className="@container w-full min-w-0 text-center">
      <span aria-hidden className="whitespace-nowrap font-mono text-[length:min(var(--text-5xl),19cqi)] leading-tight font-semibold tracking-widest">
        {code.slice(0, 3)} {code.slice(3)}
      </span>
    </div>
  );
}
