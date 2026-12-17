// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { CodedError } from "../errors/codedError";
import { t } from "../i18n/language";
import { questionSetOf, sessionOf, snapshotState } from "../fixtures/builders";
import { applyDaemonEvent, createStateStore, DaemonProvider } from "../store";
import { defaultDaemonReply, testDaemon } from "../test/testDaemon";
import type { ClientRequestBody, Session } from "../protocol";
import { useQuestionSet, type QuestionSetState } from "./useQuestionSet";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const asking = (id: string | undefined): Session =>
  sessionOf("s", "c", "p", "T", id ? "waiting_user" : "idle", id ? { pending_question_set: { id, status_beneath: "idle" } } : {});

function setup({ held, request }: { held?: string; request?: (body: ClientRequestBody) => Promise<unknown> } = {}) {
  const store = createStateStore({ ...snapshotState({ sessions: [asking("q1")] }), connectionState: "open" });
  if (held) applyDaemonEvent(store, { type: "question_set", id: null, session: "s", question_set: questionSetOf(held, "s") });
  const asked = vi.fn(async (body: ClientRequestBody) => {
    if (request) await request(body);
    return defaultDaemonReply(body);
  });

  const daemon = testDaemon({ store, request: asked as never });
  const states: QuestionSetState[] = [];
  function Probe({ id }: { id: string }) {
    states.push(useQuestionSet("s", id));
    return null;
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const render = (id: string) => act(async () => root.render(<DaemonProvider value={daemon}><Probe id={id} /></DaemonProvider>));
  onTestFinished(() => { act(() => root.unmount()); host.remove(); });
  return { store, asked, render, last: () => states.at(-1)! };
}

it("serves the set the store holds when its id is the pending one, without asking", async () => {
  const { render, asked, last } = setup({ held: "q1" });
  await render("q1");
  expect(last()).toMatchObject({ state: "loaded", set: { id: "q1" } });
  expect(asked).not.toHaveBeenCalled();
});

it("asks for the set once the connection is open and shows it as the store takes the reply", async () => {
  const { render, asked, store, last } = setup();
  await render("q1");
  expect(asked).toHaveBeenCalledWith({ type: "get_question_set", session: "s" });
  expect(last().state).toBe("loading");
  await act(async () => applyDaemonEvent(store, { type: "question_set", id: null, session: "s", question_set: questionSetOf("q1", "s") }));
  expect(last()).toMatchObject({ state: "loaded", set: { id: "q1" } });
});

it("does not show a reply for another id than the pending one", async () => {
  const { render, store, last } = setup();
  await render("q1");
  await act(async () => applyDaemonEvent(store, { type: "question_set", id: null, session: "s", question_set: questionSetOf("old", "s") }));
  expect(last().state).toBe("loading");
});

it("fails when the request fails, and asks again on retry", async () => {
  let refuse = true;
  const { render, asked, last } = setup({ request: async () => { if (refuse) throw new CodedError(t("connection.error.connectionIsClosed"), "connection_closed", {}); } });
  await render("q1");
  expect(last().state).toBe("failed");
  refuse = false;
  const failed = last();
  if (failed.state !== "failed") throw new Error("not failed");
  await act(async () => failed.retry());
  expect(asked).toHaveBeenCalledTimes(2);
  expect(last().state).toBe("loading");
});

it("asks again after a reconnect while the set is still not held", async () => {
  const { render, asked, store } = setup();
  await render("q1");
  await act(async () => store.setState({ connectionState: "closed" }));
  await act(async () => store.setState({ connectionState: "open" }));
  expect(asked).toHaveBeenCalledTimes(2);
});

it("does not ask while the connection is not open", async () => {
  const { render, asked, store } = setup();
  store.setState({ connectionState: "closed" });
  await render("q1");
  expect(asked).not.toHaveBeenCalled();
});
