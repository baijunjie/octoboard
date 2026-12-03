import { useEffect, useRef, useState } from "react";

import type { ExtensionRule } from "../../protocol";
import { useDaemon, useDaemonStore } from "../../store";

/** Where one package's rules stand: asked for and not answered yet, held with the `revision` they are at and the most
 * rules a package can have (`maxRules`, the daemon's), or refused (the package is gone, say), with asking again. */
export type PackageRules =
  | { status: "loading" }
  | { status: "ready"; rules: readonly ExtensionRule[]; revision: number; maxRules: number }
  | { status: "failed"; retry: () => void; retrying: boolean };

/** The assignment rules of the package `extension` as they stand now, kept current for as long as the caller is mounted:
 * asked for at mount and after every `snapshot`, and replaced by each broadcast of that package's rules. A broadcast that
 * arrives while an ask is out is newer than its reply, which is then dropped. For a reader of one package's rules that
 * does not keep the whole library (`useExtensionLibrary`). */
export function usePackageRules(extension: string): PackageRules {
  const { request, onExtensionChange } = useDaemon();
  const snapshotEpoch = useDaemonStore((s) => s.snapshotEpoch);
  const [held, setHeld] = useState<Exclude<PackageRules, { status: "failed" }> | { status: "failed" }>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const broadcast = useRef(0);

  useEffect(
    () =>
      onExtensionChange((event) => {
        if (event.type !== "extension_rules" || event.extension !== extension) return;
        broadcast.current += 1;
        setHeld({ status: "ready", rules: event.rules, revision: event.revision, maxRules: event.max_rules });
      }),
    [extension],
  );

  useEffect(() => {
    let current = true;
    const seen = broadcast.current;
    request({ type: "get_extension_rules", extension }).then(
      (reply) => {
        if (!current) return;
        setRetrying(false);
        if (broadcast.current === seen) setHeld({ status: "ready", rules: reply.rules, revision: reply.revision, maxRules: reply.max_rules });
      },
      () => {
        if (!current) return;
        setRetrying(false);
        setHeld((now) => (now.status === "ready" ? now : { status: "failed" }));
      },
    );
    return () => {
      current = false;
    };
  }, [extension, snapshotEpoch, attempt]);

  return held.status === "failed"
    ? { status: "failed", retry: () => { setRetrying(true); setAttempt((n) => n + 1); }, retrying }
    : held;
}
