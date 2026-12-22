import { useEffect } from "react";

import { useLatest } from "../../components/hooks/useLatest";
import { useLatestRequest } from "../../components/hooks/useLatestRequest";
import { shownError } from "../../dialogs/shownError";
import { CodedError } from "../../errors/codedError";
import { daemonMessage } from "../../errors/daemonMessage";
import type { ErrorPresentation } from "../../errors/errorPresentation";
import { useCurrentLanguage } from "../../i18n/react";
import type { Agent, ModelProviderFamilies, ModelsUnavailable } from "../../protocol";
import { useDaemon, useDaemonStore } from "../../store";

interface Answer {
  status: ModelFamilies["status"];
  providers: ModelProviderFamilies[];
  /** Why the last reading that ended gave none: the request failed, or the daemon says it could not read them. */
  failure?: { error: ErrorPresentation } | { unavailable: ModelsUnavailable };
  failures: number;
}

/** The families of models an agent's account offers. `providers` is empty until they are known; `failure` says why they
 * could not be read, also while they are asked for again, `failures` counts the readings that failed, and `retry` asks
 * again. */
export interface ModelFamilies {
  status: "idle" | "loading" | "ready" | "failed";
  providers: ModelProviderFamilies[];
  failure: ErrorPresentation | undefined;
  failures: number;
  retry: () => void;
}

/** Asks the daemon which families of models the account of `agent` offers (`list_model_families`) while `enabled`: a
 * reading that can take seconds, so only what shows the choices of a `model_family` setting asks. */
export function useModelFamilies(agent: Agent, enabled: boolean): ModelFamilies {
  const { request } = useDaemon();
  const language = useCurrentLanguage();
  const scope = enabled ? agent : undefined;
  const { value, send, reconnects } = useLatestRequest<Answer>({ scope, initial: { status: enabled ? "loading" : "idle", providers: [], failures: 0 } });
  const ask = () => send({
    request: () => request({ type: "list_model_families", agent }),
    accept: ({ providers, unavailable }) => ({ failures }) => (unavailable ? { status: "failed", providers: [], failure: { unavailable }, failures: failures + 1 } : { status: "ready", providers, failures }),
    pending: ({ failure, failures }) => ({ status: "loading", providers: [], failure, failures }),
    failed: (failure, { failures }, t) => ({ status: "failed", providers: [], failure: { error: shownError(failure, t) }, failures: failures + 1 }),
  });
  const latestAsk = useLatest(ask);
  useEffect(() => {
    if (scope !== undefined) void latestAsk.current();
  }, [scope, reconnects]);
  const unavailable = value.failure && "unavailable" in value.failure ? value.failure.unavailable : undefined;
  // The worded text rather than the records it names, as in `useLaunchModels`.
  const text = useDaemonStore((s) => (unavailable ? daemonMessage(language, unavailable.code, unavailable.params, unavailable.message, s) : undefined));
  const failure = unavailable
    ? new CodedError(text ?? unavailable.message, unavailable.code, unavailable.params)
    : value.failure && "error" in value.failure ? value.failure.error : undefined;
  return { status: value.status, providers: value.providers, failure, failures: value.failures, retry: () => void ask() };
}
