// Shared by the tests of the Questions card's content (`QuestionsPanel`): a panel of a daemon holding a set, rendered as the app renders it, the
// queries over it, and a stand-in for the pattern worker.
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, vi } from "vitest";

import { stubWindow } from "../appTestSupport";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { QuoteTargetContext, type QuoteTarget } from "../components/host/quoteTarget";
import { PanelFrameProvider } from "../components/panel/PanelHeader";
import { CodedError } from "../errors/codedError";
import { questionSetContent, questionSetOf, sessionOf, snapshotState, type FieldsQuestionSpec, type QuestionSpec } from "../fixtures/builders";
import type { Fixture } from "../fixtures/fixture";
import { createFixtureDaemon } from "../fixtures/fixtureDaemon";
import { t } from "../i18n/language";
import { PlatformProvider } from "../platform/react";
import { ThemeProvider } from "../preferences/theme";
import type { ClientRequestBody, QuestionImage, Session } from "../protocol";
import { testPattern } from "../forms/patternTest";
import type { PatternReply, PatternRequest } from "../forms/patternWorker";
import { DaemonProvider, useDaemonStore } from "../store";
import { fakeTimers } from "../test/clock";
import { BROWSER_HOST } from "../test/hosts";
import { QuestionsPanel } from "./QuestionsPanel";

/** The panel while the session's record names its set, as the card shows it, so it goes when the record loses it. */
function Card({ session }: { session: Session }) {
  const id = useDaemonStore((state) => state.sessions.get(session.id)?.pending_question_set?.id);
  return id === undefined ? null : <QuestionsPanel session={session} setId={id} />;
}

/** The panel of a daemon holding a set of `questions` for session `s`, in the providers and strict mode the app renders it
 * in, with the requests it sends recorded. */
export function mount(questions: Array<QuestionSpec | FieldsQuestionSpec>, { images, refuseLoad = false, quoteTarget, ...scenario }: Partial<Fixture> & { images?: Record<string, QuestionImage[]>; refuseLoad?: boolean; quoteTarget?: QuoteTarget } = {}) {
  fakeTimers();
  stubWindow();
  const daemon = createFixtureDaemon({ state: snapshotState({ sessions: [sessionOf("s", "c", "p", "Work", "idle")] }), ...scenario });
  daemon.askQuestions(questionSetOf("q1", "s", questionSetContent(questions), { images }));
  const sent: ClientRequestBody[] = [];
  const request = daemon.request;
  const control = { refuseLoad };
  daemon.request = ((body: ClientRequestBody) => {
    sent.push(body);
    return control.refuseLoad && body.type === "get_question_set" ? Promise.reject(new CodedError(t("connection.error.connectionIsClosed"), "connection_closed", {})) : request(body);
  }) as typeof daemon.request;
  const session = daemon.store.getState().sessions.get("s")!;
  /** Renders the panel in a card of its own, as expanding the Questions card does; `close` unmounts it. */
  const show = () => {
    const container = document.body.appendChild(document.createElement("section"));
    container.dataset.region = "questions";
    const card = container.appendChild(document.createElement("div"));
    const root = createRoot(card);
    let open = true;
    const close = () => {
      if (!open) return;
      open = false;
      act(() => root.unmount());
      container.remove();
    };
    onTestFinished(close);
    act(() => root.render(
      <StrictMode>
        <PlatformProvider value={{ kind: "browser", host: BROWSER_HOST }}>
          <ThemeProvider>
            <DaemonProvider value={daemon}>
              <PanelFrameProvider value={{ canMaximize: false, maximized: false, onToggleMaximized: () => {}, onClose: () => {} }}>
                <QuoteTargetContext.Provider value={quoteTarget}>
                  <Card session={session} />
                </QuoteTargetContext.Provider>
              </PanelFrameProvider>
            </DaemonProvider>
          </ThemeProvider>
        </PlatformProvider>
      </StrictMode>,
    ));
    return { card, close };
  };
  const { card, close } = show();
  onTestFinished(() => act(() => { while (errorAlerts.getSnapshot().length > 0) errorAlerts.acknowledge(); }));
  return {
    daemon,
    control,
    card,
    close,
    show,
    sent,
    submits: () => sent.filter((body) => body.type === "submit_question_set"),
  };
}

export const settle = () => act(async () => { await Promise.resolve(); });
export const buttonNamed = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === name || button.getAttribute("aria-label") === name);
export const option = (label: string) => [...document.querySelectorAll<HTMLInputElement>("input[type=radio], input[type=checkbox]")].find((input) => input.closest("label")?.textContent?.startsWith(label))!;
export const text = () => document.body.textContent ?? "";
export const shownQuestion = () => document.querySelector("[data-question-page] [data-page-field]")?.getAttribute("data-page-field");
export const position = () => document.querySelector<HTMLElement>("span[dir=ltr]")?.textContent;

/** The element of field `name` of the question shown. */
export const slot = (name: string) => document.querySelector<HTMLElement>(`[data-question-page] [data-page-field="${name}"]`)!;

/** The error shown under field `name`, if any. */
export const fieldError = (name: string) => slot(name)?.querySelector("[role=alert]")?.textContent || undefined;

/** Stands in for the pattern worker, which jsdom has no Workers to run: it answers from the same test (`testPattern`), a
 * microtask later, and says it is ready as a real one does. */
export function installPatternWorker(): void {
  class FakeWorker {
    onmessage: ((event: MessageEvent<PatternReply>) => void) | null = null;
    constructor() {
      queueMicrotask(() => this.onmessage?.({ data: { ready: true } } as MessageEvent<PatternReply>));
    }
    postMessage({ id, pattern, text }: PatternRequest) {
      queueMicrotask(() => this.onmessage?.({ data: { id, verdict: testPattern(pattern, text) } } as MessageEvent<PatternReply>));
    }
    terminate() {}
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  vi.stubGlobal("Worker", FakeWorker);
  onTestFinished(() => {
    if (previous) Object.defineProperty(globalThis, "Worker", previous);
    else Reflect.deleteProperty(globalThis, "Worker");
  });
}
