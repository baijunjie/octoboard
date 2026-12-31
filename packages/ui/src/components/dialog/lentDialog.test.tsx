// @vitest-environment jsdom
import { act, StrictMode, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { componentRoot } from "../rootTestSupport";
import { fakeTimers, flushPromises, runOutTimers } from "../../test/clock";
import { errorAlerts } from "../alerts/errorAlerts";
import { CodedError } from "../../errors/codedError";
import type { PlatformAdapter } from "../../platform";
import { PlatformProvider } from "../../platform/react";
import { ErrorAlerts } from "../../shell/ErrorAlerts";
import { DaemonProvider, type Daemon } from "../../store";
import { format, messageText } from "../../i18n/catalog";
import { queuedMessage } from "../../fixtures/builders";
import { QueueSection } from "../../dialogs/confirmations/QueueSection";
import { ProcessTreeDetails } from "../../process/ProcessTreeDetails";
import { BROWSER_HOST } from "../../test/hosts";
import { testDaemon } from "../../test/testDaemon";
import type { ClientRequestBody, Event } from "../../protocol";
import { Button, Checkbox, Input, Label, TextField } from "../../primitives";
import { ConfirmDialog, type ConfirmDialogProps } from "./ConfirmDialog";
import { Dialog } from "./Dialog";
import { DEVICE_ONLY_MESSAGE, truncateBytes } from "./dialogSnapshot";
import { withModality } from "./dialogTestSupport";
import { PUBLISH_DELAY_MS } from "./lentDialog";
import { UnsavedChangesProvider, useUnsavedChanges, useUnsavedChangesGuard } from "./UnsavedChanges";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => { vi.restoreAllMocks(); });

type Publication = Extract<ClientRequestBody, { type: "publish_client_dialog" }>;

/** A connected daemon that records what is published and can answer it, as `client_dialog_answered` does. */
function lendingDaemon(refusal?: Error) {
  const sent: ClientRequestBody[] = [];
  const listeners = new Set<(dialog: string, choice: string) => void>();
  const daemon = testDaemon({
    state: { connectionState: "open", snapshotEpoch: 1 },
    lentDialogs: true,
    request: async (body) => {
      sent.push(body);
      if (refusal) throw refusal;
      return { type: "ack", id: null } as Event;
    },
    onClientDialogAnswered: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  });
  const published = () => sent.filter((body): body is Publication => body.type === "publish_client_dialog");
  const withdrawn = () => sent.flatMap((body) => (body.type === "withdraw_client_dialog" ? [body.dialog] : []));
  const answer = async (dialog: string, choice: string) => {
    await act(async () => listeners.forEach((listener) => listener(dialog, choice)));
  };
  return { daemon, sent, listeners, published, withdrawn, answer };
}

/** Lets the dialog's contents stand still long enough to be published. */
async function settle(): Promise<void> {
  await act(async () => {
    await flushPromises();
    await vi.advanceTimersByTimeAsync(PUBLISH_DELAY_MS);
    await flushPromises();
  });
}

function mount(daemon: Daemon, node: React.ReactNode, platform: PlatformAdapter = { kind: "browser", host: BROWSER_HOST }) {
  fakeTimers();
  const { root } = componentRoot();
  const render = (next: React.ReactNode) => act(() => root.render(
    <StrictMode>
      <PlatformProvider value={platform}><DaemonProvider value={daemon}>{next}</DaemonProvider></PlatformProvider>
    </StrictMode>,
  ));
  render(node);
  return render;
}

function Confirm(props: Partial<ConfirmDialogProps>) {
  return <ConfirmDialog title="Delete session" message="It is deleted." confirmLabel="Delete" errorTitle="Failed" onConfirm={async () => {}} onCancel={() => {}} {...props} />;
}

const button = (name: string) => [...document.querySelectorAll("button")].find((element) => element.textContent === name)!;

it("publishes a confirmation's text, option states and buttons", async () => {
  const lending = lendingDaemon();
  mount(lending.daemon, <Confirm destructive subject="The session Fix will go." otherAction={{ label: "Keep", onPress: () => {} }}
    extraControl={<Checkbox selected onSelectedChange={() => {}}>Delete the branch</Checkbox>} />);
  await settle();
  expect(lending.published()).toHaveLength(1);
  expect(lending.published()[0]).toMatchObject({
    client: "Browser",
    title: "Delete session",
    message: "The session Fix will go. It is deleted.\nDelete the branch: on",
    local_only: false,
    choices: [
      { id: "cancel", label: messageText("en", "common.cancel"), effect: "dismiss" },
      { id: "other", label: "Keep", effect: "other" },
      { id: "confirm", label: "Delete", effect: "destroy" },
    ],
  });
});

it("publishes changed contents under a new id and takes no answer for the old one", async () => {
  const lending = lendingDaemon();
  const onConfirm = vi.fn(async () => {});
  const render = mount(lending.daemon, <Confirm onConfirm={onConfirm} />);
  await settle();
  const first = lending.published()[0]!.dialog;
  render(<Confirm onConfirm={onConfirm} message="Two are deleted." />);
  // Before the new contents are published, an answer to what was read does not press.
  await lending.answer(first, "confirm");
  expect(onConfirm).not.toHaveBeenCalled();
  await settle();
  expect(lending.published()).toHaveLength(2);
  expect(lending.published()[1]!.dialog).not.toBe(first);
  await lending.answer(first, "confirm");
  await lending.answer("unknown", "confirm");
  expect(onConfirm).not.toHaveBeenCalled();
});

it("presses the answered button once and offers nothing while its action runs", async () => {
  const lending = lendingDaemon();
  let fail = (_: Error) => {};
  const onConfirm = vi.fn(() => new Promise<void>((_, reject) => { fail = reject; }));
  mount(lending.daemon, <Confirm onConfirm={onConfirm} />);
  await settle();
  const first = lending.published()[0]!.dialog;
  await lending.answer(first, "confirm");
  await lending.answer(first, "confirm");
  expect(onConfirm).toHaveBeenCalledTimes(1);
  await settle();
  expect(lending.published()).toHaveLength(1);
  // The action failed and the dialog stays: it is published anew.
  await act(async () => fail(new Error("no")));
  await settle();
  expect(lending.published()).toHaveLength(2);
});

it("withdraws a dialog as it becomes busy and as it closes", async () => {
  const lending = lendingDaemon();
  const render = mount(lending.daemon, <Confirm />);
  await settle();
  render(<Confirm busy />);
  expect(lending.withdrawn()).toEqual([lending.published()[0]!.dialog]);
  render(<Confirm />);
  await settle();
  render(null);
  expect(lending.withdrawn()).toEqual(lending.published().map((publication) => publication.dialog));
  expect(lending.listeners.size).toBe(0);
});

it("leaves a disabled confirm button out", async () => {
  const lending = lendingDaemon();
  mount(lending.daemon, <Confirm confirmDisabled />);
  await settle();
  expect(lending.published()[0]!.choices.map((choice) => choice.id)).toEqual(["cancel"]);
});

it("publishes what is open again after a snapshot", async () => {
  const lending = lendingDaemon();
  mount(lending.daemon, <Confirm />);
  await settle();
  act(() => lending.daemon.store.setState({ connectionState: "reconnecting" }));
  await settle();
  expect(lending.published()).toHaveLength(1);
  act(() => lending.daemon.store.setState({ connectionState: "open", snapshotEpoch: 2 }));
  await settle();
  expect(lending.published()).toHaveLength(2);
  expect(lending.published()[1]!.dialog).not.toBe(lending.published()[0]!.dialog);
});

it("replaces its copy after a catch-up snapshot, which the daemon keeps on the same connection", async () => {
  const lending = lendingDaemon();
  mount(lending.daemon, <Confirm />);
  await settle();
  act(() => lending.daemon.store.setState({ snapshotEpoch: 2 }));
  await settle();
  const [first, second] = lending.published().map((publication) => publication.dialog);
  expect(second).not.toBe(first);
  expect(lending.sent.map((body) => body.type)).toEqual(["publish_client_dialog", "withdraw_client_dialog", "publish_client_dialog"]);
  expect(lending.withdrawn()).toEqual([first]);
});

it("stops silently with a daemon that does not know the request", async () => {
  const lending = lendingDaemon(new CodedError("unreadable", "unreadable_request", { detail: "unknown variant `publish_client_dialog`, expected `ping`" }));
  const render = mount(lending.daemon, <Confirm />);
  await settle();
  render(<Confirm message="Changed." />);
  await settle();
  render(null);
  expect(lending.sent).toHaveLength(1);
  expect(errorAlerts.getSnapshot()).toHaveLength(0);
});

it("publishes the next dialog after the daemon rejects one", async () => {
  const lending = lendingDaemon(new CodedError("refused", "client_dialog_refused", { cause: "too_many" }));
  const render = mount(lending.daemon, <Confirm />);
  await settle();
  render(<Confirm message="Changed." />);
  await settle();
  expect(lending.published()).toHaveLength(2);
  expect(errorAlerts.getSnapshot()).toHaveLength(0);
});

it("takes no answer for the subject it asked about before", async () => {
  const lending = lendingDaemon();
  const onConfirm = vi.fn(async () => {});
  const render = mount(lending.daemon, <Confirm resetKey="one" onConfirm={onConfirm} />);
  await settle();
  const first = lending.published()[0]!.dialog;
  render(<Confirm resetKey="two" onConfirm={onConfirm} />);
  await lending.answer(first, "confirm");
  await settle();
  expect(onConfirm).not.toHaveBeenCalled();
  expect(lending.published()).toHaveLength(2);
  expect(lending.published()[1]!.dialog).not.toBe(first);
});

it("keeps the pointer's modality through a remote answer, so what takes focus draws no ring", async () => {
  const lending = lendingDaemon();
  // The other action is no request, so it moves focus without the dialog turning busy under it.
  mount(lending.daemon, <Confirm extraControl={<Button>Elsewhere</Button>} otherAction={{ label: "Keep", onPress: () => button("Elsewhere").focus() }} />);
  await settle();
  act(() => withModality("pointer"));
  await lending.answer(lending.published()[0]!.dialog, "other");
  expect(document.activeElement).toBe(button("Elsewhere"));
  expect(button("Elsewhere").hasAttribute("data-focus-visible")).toBe(false);
});

it("leaves out queued messages and a process tree's changing facts", async () => {
  const lending = lendingDaemon();
  const tree = { id: "1:1", command: "npm run dev", cwd: "/work/search", cwd_missing: false, kept: false, keepable: true, started_at: 0, process_count: 1, memory_bytes: 1_000_000, ports: [4321] };
  mount(lending.daemon, <Confirm extraControl={<>
    <QueueSection messages={[queuedMessage({ id: "m1", text: "draft words" })]} divided={false} />
    <ProcessTreeDetails tree={tree} />
  </>} />);
  await settle();
  expect(document.body.textContent).toContain("draft words");
  expect(document.body.textContent).toContain("4321");
  const { message } = lending.published()[0]!;
  expect(message).toContain(format("en", "dialog.session.discardQueued", { count: 1 }));
  expect(message).toContain("/work/search");
  expect(message).not.toContain("draft words");
  expect(message).not.toContain("4321");
});

function UnsavedForm({ discard }: { discard: () => void }) {
  useUnsavedChanges({ unsaved: true, saving: false, discard });
  return null;
}

function Leaving({ discard, leave }: { discard: () => void; leave: () => void }) {
  const unsaved = useUnsavedChangesGuard();
  return (
    <UnsavedChangesProvider guard={unsaved.guard}>
      <UnsavedForm discard={discard} />
      <button type="button" onClick={() => unsaved.run(leave)}>Leave</button>
      {unsaved.confirmation}
    </UnsavedChangesProvider>
  );
}

it("lends the question about unsaved changes without a way to discard them", async () => {
  const lending = lendingDaemon();
  const discard = vi.fn();
  const leave = vi.fn();
  mount(lending.daemon, <Leaving discard={discard} leave={leave} />);
  await act(async () => button("Leave").click());
  await settle();
  const question = lending.published().at(-1)!;
  expect(question).toMatchObject({ local_only: true, choices: [{ id: "cancel", label: messageText("en", "unsavedChanges.keep"), effect: "dismiss" }] });
  expect(question.choices).toHaveLength(1);
  await lending.answer(question.dialog, "confirm");
  expect(document.querySelector("[role=alertdialog]")).not.toBeNull();
  expect(discard).not.toHaveBeenCalled();
  await settle();
  await lending.answer(lending.published().at(-1)!.dialog, "cancel");
  act(() => runOutTimers());
  expect(document.querySelector("[role=alertdialog]")).toBeNull();
  expect(discard).not.toHaveBeenCalled();
  expect(leave).not.toHaveBeenCalled();
});

it.each([
  ["marked as needing the device", { lending: "local" as const }],
  ["holding a text field", { extraControl: <TextField value="hunter2" onChange={() => {}}><Label>Token</Label><Input /></TextField> }],
])("lends a confirmation %s without its text or its confirm button", async (_name, props) => {
  const lending = lendingDaemon();
  const onConfirm = vi.fn(async () => {});
  mount(lending.daemon, <Confirm {...props} message="Code 123456" onConfirm={onConfirm} />);
  await settle();
  expect(lending.published()[0]).toMatchObject({ local_only: true, message: DEVICE_ONLY_MESSAGE, choices: [{ id: "cancel", effect: "dismiss" }] });
  expect(JSON.stringify(lending.published())).not.toMatch(/123456|hunter2/);
  await lending.answer(lending.published()[0]!.dialog, "confirm");
  expect(onConfirm).not.toHaveBeenCalled();
});

it("does not publish a confirmation the daemon lists itself", async () => {
  const lending = lendingDaemon();
  mount(lending.daemon, <Confirm lending="none" />);
  await settle();
  expect(lending.published()).toEqual([]);
});

it("lends a form by its title alone, and only the dialog on top", async () => {
  const lending = lendingDaemon();
  const onClose = vi.fn();
  function Host() {
    const [over, setOver] = useState(false);
    return (
      <>
        <Dialog title="Edit project" onClose={onClose} submitLabel="Save" onSubmit={() => {}}>
          <p>Private path</p>
          <button type="button" onClick={() => setOver(true)}>Cover</button>
        </Dialog>
        {over && <Confirm />}
      </>
    );
  }
  mount(lending.daemon, <Host />, { kind: "tauri", host: BROWSER_HOST } as PlatformAdapter);
  await settle();
  const form = lending.published()[0]!;
  expect(form).toEqual({ type: "publish_client_dialog", dialog: form.dialog, client: "Desktop app", title: "Edit project", local_only: true, choices: [] });
  await act(async () => button("Cover").click());
  await settle();
  expect(lending.withdrawn()).toEqual([form.dialog]);
  expect(lending.published().map((publication) => publication.title)).toEqual(["Edit project", "Delete session"]);
});

it("does not let a form be closed from elsewhere", async () => {
  const lending = lendingDaemon();
  const onClose = vi.fn();
  mount(lending.daemon, <Dialog title="Edit project" onClose={onClose} footer={null}><p>Fields</p></Dialog>);
  await settle();
  await lending.answer(lending.published()[0]!.dialog, "close");
  expect(onClose).not.toHaveBeenCalled();
});

it("lends an error alert's words, acknowledged by the dismiss answer", async () => {
  const lending = lendingDaemon();
  errorAlerts.report({ message: "The disk is full." });
  mount(lending.daemon, <ErrorAlerts daemon={lending.daemon} />);
  await settle();
  const alert = lending.published().at(-1)!;
  expect(alert.local_only).toBe(false);
  expect(alert.message).toContain("The disk is full.");
  expect(alert.choices).toEqual([{ id: "acknowledge", label: messageText("en", "error.acknowledge"), effect: "dismiss" }]);
  await lending.answer(alert.dialog, "acknowledge");
  expect(errorAlerts.getSnapshot()).toHaveLength(0);
});

it("lends an error alert holding the user's own text without it or a way to acknowledge it", async () => {
  const lending = lendingDaemon();
  errorAlerts.report({ message: "Not sent.", attached: <p>draft words</p> });
  mount(lending.daemon, <ErrorAlerts daemon={lending.daemon} />);
  await settle();
  const alert = lending.published().at(-1)!;
  expect(alert.message).toContain("Not sent.");
  expect(alert.message).not.toContain("draft words");
  expect(alert.choices).toEqual([]);
});

it("cuts text to a byte limit between characters", () => {
  expect(truncateBytes("ab€d", 4)).toBe("ab");
  expect(truncateBytes("ab€d", 5)).toBe("ab€");
});
