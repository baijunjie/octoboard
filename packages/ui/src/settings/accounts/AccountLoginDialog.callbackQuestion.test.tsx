// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { firstWriteDelayPassed } from "../../components/announce/statusAnnouncerTestSupport";
import { settleFrames } from "../../components/dialog/dialogTestSupport";
import type { AccountLogin, LoopbackCallback } from "../../protocol";
import { callbackSignInKey } from "../../remoteDaemons/callbackSignInKey";
import type { CallbackForward } from "../../store";
import { click, type, withoutIsolates } from "../../test/dom";
import { KEEP_TOKEN } from "../../test/loginQuestionProvider";
import { TestHost } from "../../test/TestHost";
import { testDaemon } from "../../test/testDaemon";
import { AccountLoginDialog } from "./AccountLoginDialog";

// The test-only provider words a question, so the field can be seen giving way to a question dialog and coming back.
vi.mock("../../providers/registry", async (importOriginal) => (await import("../../test/loginQuestionProvider")).withLoginQuestionProvider(await importOriginal()));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CALLBACK: LoopbackCallback = { scheme: "http", host: "localhost", port: 1455, path: "/auth/callback" };
const PASTED = "http://localhost:1455/auth/callback?code=abc&state=xyz";
const SENT = "Address sent. Waiting for the result…";
const DISCLOSURE = "Page did not open after authorizing?";
const ACK = { type: "ack", id: null };

// The test-only provider's login, waiting at a loopback callback on the daemon's machine, with no question yet.
const waiting = (patch: Partial<AccountLogin> = {}): AccountLogin => ({
  agent: "test_agent", account: null, status: "waiting", authorization_url: "https://test.example/authorize", device_code: null, opened_by_agent: false, failure: null, callback: CALLBACK, ...patch,
});
const QUESTION = { id: KEEP_TOKEN, params: { path: "/home/dev/.test_agent/token" }, message: "Keep the token in a file?" };

function setup(forward: CallbackForward["status"]) {
  const signIn = { kind: "account_login" as const, agent: "test_agent" as never, account: null };
  const callbackForward = (status: CallbackForward["status"]): CallbackForward =>
    status === "forwarded" ? { signIn, port: CALLBACK.port, status, lease: 1 }
      : status === "unavailable" ? { signIn, port: CALLBACK.port, status, reason: "port_taken" }
        : { signIn, port: CALLBACK.port, status } as CallbackForward;
  const daemon = testDaemon({
    isLocal: false,
    state: { accountLogins: [waiting()], callbackForwards: new Map([[callbackSignInKey(signIn), callbackForward(forward)]]) },
    request: vi.fn(() => Promise.resolve(ACK)) as never,
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  act(() => root.render(<TestHost daemon={daemon}><AccountLoginDialog agent={"test_agent" as never} account={null} start={false} onClose={() => {}} /></TestHost>));
  const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"], [role="dialog"]')!;
  const field = () => Array.from(dialog().querySelectorAll("input")).find((input) => input.labels?.[0]?.textContent === "Address from the browser");
  const button = (name: string) => Array.from(dialog().querySelectorAll("button")).find((found) => found.textContent === name);
  const statuses = () => [...dialog().querySelectorAll('[role="status"]')];
  const setLogin = (login: AccountLogin) => act(() => daemon.store.setState({ accountLogins: [login] }));
  const setForward = (status: CallbackForward["status"]) =>
    act(() => daemon.store.setState({ callbackForwards: new Map([[callbackSignInKey(signIn), callbackForward(status)]]) }));
  return { dialog, field, button, statuses, setLogin, setForward };
}

it("brings the field back as it was once a question the login asked in between is answered", async () => {
  const { dialog, field, button, statuses, setLogin, setForward } = setup("unavailable");
  await settleFrames();
  await firstWriteDelayPassed();
  type(field()!, PASTED);
  await click(button("Send"));
  await settleFrames();
  expect(statuses().some((region) => region.textContent === SENT)).toBe(true);
  type(field()!, `${PASTED}&next=1`);
  // The forward starts while the field stands unfolded, then the login asks its question.
  setForward("forwarded");
  await settleFrames();
  setLogin(waiting({ question: QUESTION }));
  await settleFrames();
  expect(field()).toBeUndefined();
  expect(withoutIsolates(dialog().textContent)).toContain("Keep the token in the file /home/dev/.test_agent/token?");
  // Answered: the running dialog comes back.
  setLogin(waiting());
  await settleFrames();
  await firstWriteDelayPassed();
  expect(withoutIsolates(dialog().textContent)).not.toContain(DISCLOSURE);
  expect(field()!.value).toBe(`${PASTED}&next=1`);
});

it("does not say a delivery again when the field comes back from a question", async () => {
  const { dialog, field, button, statuses, setLogin } = setup("unavailable");
  await settleFrames();
  await firstWriteDelayPassed();
  type(field()!, PASTED);
  await click(button("Send"));
  await settleFrames();
  const regions = statuses().length;
  setLogin(waiting({ question: QUESTION }));
  await settleFrames();
  setLogin(waiting());
  await settleFrames();
  await firstWriteDelayPassed();
  // The field and its status region are back, so the region's silence is its own, not its absence.
  expect(field()).toBeDefined();
  expect(statuses().length).toBe(regions);
  const line = [...dialog().querySelectorAll("p")].find((found) => found.textContent === SENT);
  expect(line).toBeDefined();
  expect(line!.getAttribute("aria-hidden")).toBeNull();
  expect(statuses().some((region) => region.textContent === SENT)).toBe(false);
});
