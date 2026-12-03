// @vitest-environment jsdom
import { act, useState } from "react";
import { expect, it } from "vitest";

import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { useRequested } from "./useRequested";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Seen = ReturnType<typeof useRequested<string>>;

/** Mounts a probe whose read is `read`, kept as the test's own so that each ask can be answered by hand. */
function mount(read: (key: string) => Promise<string>, initialKey = "a") {
  const seen: { now?: Seen } = {};
  let setKey!: (key: string) => void;
  const asked: string[] = [];
  function Probe() {
    const [key, setKeyState] = useState(initialKey);
    setKey = setKeyState;
    seen.now = useRequested(key, () => {
      asked.push(key);
      return read(key);
    });
    return null;
  }
  mountHost(<Probe />, { daemon: testDaemon() });
  return { seen, asked, changeKey: (key: string) => act(() => setKey(key)) };
}

const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await act(async () => {});
};

/** A read each ask of which waits for the test: `answers[n]` settles the nth ask. */
function pending() {
  const answers: { resolve: (value: string) => void; reject: (error: unknown) => void }[] = [];
  const read = () => new Promise<string>((resolve, reject) => void answers.push({ resolve, reject }));
  return { answers, read };
}

it("is loading until the read answers, then ready with the answer", async () => {
  const { answers, read } = pending();
  const { seen } = mount(read);
  await settle();
  expect(seen.now).toMatchObject({ status: "loading", value: undefined, attempt: 0, retrying: false });
  await act(async () => answers[0]!.resolve("first"));
  expect(seen.now).toMatchObject({ status: "ready", value: "first", failure: undefined });
});

it("is failed with the reason when the read fails, and asks again on retry, counting the attempts", async () => {
  const { answers, read } = pending();
  const { seen, asked } = mount(read);
  await settle();
  const reason = new Error("offline");
  await act(async () => answers[0]!.reject(reason));
  expect(seen.now).toMatchObject({ status: "failed", failure: reason, attempt: 0 });

  act(() => seen.now!.retry());
  await settle();
  expect(asked).toEqual(["a", "a"]);
  expect(seen.now).toMatchObject({ retrying: true, attempt: 1 });
  await act(async () => answers[1]!.resolve("second"));
  expect(seen.now).toMatchObject({ status: "ready", value: "second", retrying: false, failure: undefined });
});

it("drops the answer to an earlier key that arrives after the key changed", async () => {
  const { answers, read } = pending();
  const { seen, changeKey } = mount(read);
  await settle();
  await changeKey("b");
  await settle();
  expect(seen.now).toMatchObject({ status: "loading", value: undefined });
  await act(async () => answers[0]!.resolve("for a"));
  expect(seen.now).toMatchObject({ status: "loading", value: undefined });
  await act(async () => answers[1]!.resolve("for b"));
  expect(seen.now).toMatchObject({ status: "ready", value: "for b" });
});

it("drops the failure of an earlier key that arrives after the key changed", async () => {
  const { answers, read } = pending();
  const { seen, changeKey } = mount(read);
  await settle();
  await changeKey("b");
  await settle();
  await act(async () => answers[0]!.reject(new Error("late")));
  expect(seen.now).toMatchObject({ status: "loading", failure: undefined });
});
