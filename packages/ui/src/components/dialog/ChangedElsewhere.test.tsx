// @vitest-environment jsdom
import { act, useRef, useState } from "react";
import { expect, it, vi } from "vitest";

import { FIRST_WRITE_DELAY_MS } from "../announce/StatusAnnouncer";
import { useHandoffAfterRemoval } from "../focus/HandoffOnUnmount";
import { fakeTimers } from "../../test/clock";
import { click } from "../../test/dom";
import { mountHost } from "../../test/mountHost";
import { ChangedElsewhere } from "./ChangedElsewhere";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TEXT = "This changed elsewhere while you were editing.";
const line = () => document.body.querySelector<HTMLElement>("[data-changed-elsewhere]");
const region = () => document.body.querySelector<HTMLElement>('[role="status"]');
const reload = () => [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Reload");

function Line({ changed, onReload = () => {}, handoffFrom = () => <></> }: { changed: boolean; onReload?: () => void; handoffFrom?: (from: string) => React.ReactElement }) {
  return <ChangedElsewhere changed={changed} text={TEXT} reloadLabel="Reload" onReload={onReload} handoffFrom={handoffFrom} />;
}

it("shows nothing while the record is unchanged, but keeps its announcer mounted, so the text is spoken when it appears", () => {
  fakeTimers();
  const host = mountHost(<Line changed={false} />);
  expect(line()).toBeNull();
  expect(reload()).toBeUndefined();
  const before = region();
  expect(before).not.toBeNull();
  expect(before!.textContent).toBe("");

  host.render(<Line changed />);
  act(() => void vi.advanceTimersByTime(FIRST_WRITE_DELAY_MS));
  expect(line()!.textContent).toContain(TEXT);
  // The region that was there empty is the one that now says it.
  expect(region()).toBe(before);
  expect(region()!.textContent).toBe(TEXT);

  host.render(<Line changed={false} />);
  expect(line()).toBeNull();
  expect(region()).toBe(before);
  expect(region()!.textContent).toBe("");
});

it("shows the line with a Reload that calls onReload, and hands the line's own selector to the caller's handoff", async () => {
  fakeTimers();
  const onReload = vi.fn();
  const handoffFrom = vi.fn((_from: string) => <i data-handoff />);
  const host = mountHost(<Line changed={false} onReload={onReload} handoffFrom={handoffFrom} />);
  expect(handoffFrom).not.toHaveBeenCalled();

  host.render(<Line changed onReload={onReload} handoffFrom={handoffFrom} />);
  expect(handoffFrom).toHaveBeenCalledWith("[data-changed-elsewhere]");
  // The handoff is drawn inside the line it is to watch, which is what the selector names.
  expect(line()!.querySelector("[data-handoff]")).not.toBeNull();
  expect(onReload).not.toHaveBeenCalled();
  await click(reload());
  expect(onReload).toHaveBeenCalledTimes(1);
});

it("hands the focus Reload held to the caller's target when Reload removes the line", async () => {
  fakeTimers();
  function Host() {
    const [changed, setChanged] = useState(true);
    const target = useRef<HTMLInputElement>(null);
    const handoffFrom = useHandoffAfterRemoval(() => target.current);
    return (
      <>
        <input aria-label="Name" ref={target} />
        <ChangedElsewhere changed={changed} text={TEXT} reloadLabel="Reload" onReload={() => setChanged(false)} handoffFrom={handoffFrom} />
      </>
    );
  }
  mountHost(<Host />);
  act(() => reload()!.focus());
  expect(document.activeElement).toBe(reload());

  await click(reload());
  expect(line()).toBeNull();
  expect(document.activeElement).toBe(document.body.querySelector('input[aria-label="Name"]'));
});
