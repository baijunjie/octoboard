import { useEffect, useState } from "react";

/** One read a dialog makes as it opens, and again on Try again: where it stands, what it answered, why it failed, and
 * how many times it was asked (for a failure's announcement to repeat). A read for an earlier `key` that answers late is
 * dropped. */
export function useRequested<T>(key: string, read: () => Promise<T>): {
  value: T | undefined;
  status: "loading" | "ready" | "failed";
  failure: unknown;
  attempt: number;
  retrying: boolean;
  retry: () => void;
} {
  const [held, setHeld] = useState<{ key: string; value: T } | undefined>();
  const [failure, setFailure] = useState<{ key: string; error: unknown } | undefined>();
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    let current = true;
    read().then(
      (value) => {
        if (!current) return;
        setRetrying(false);
        setFailure(undefined);
        setHeld({ key, value });
      },
      (error: unknown) => {
        if (!current) return;
        setRetrying(false);
        setFailure({ key, error });
      },
    );
    return () => {
      current = false;
    };
  }, [key, attempt]);
  const value = held?.key === key ? held.value : undefined;
  const failed = failure?.key === key;
  return {
    value,
    status: failed ? "failed" : value === undefined ? "loading" : "ready",
    failure: failed ? failure.error : undefined,
    attempt,
    retrying,
    retry: () => {
      setRetrying(true);
      setAttempt((n) => n + 1);
    },
  };
}
