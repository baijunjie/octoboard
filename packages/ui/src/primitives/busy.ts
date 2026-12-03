import type React from "react";
import { createContext, useContext, useEffect, useId } from "react";

import { useObjectRef } from "./focus";

/** Whether the modal around a control is busy: a request it started is out and cannot be taken back, so every control
 * in it is disabled, except the action that is pending. `Modal` provides it (its `busy` prop). */
export const BusyContext = createContext(false);

/** Whether the control is in a busy modal. For one that is not drawn by a wrapper (a link, a raw element), which then
 * renders unavailable; every interactive wrapper reads it through `useDisabled`. */
export function useBusy(): boolean {
  return useContext(BusyContext);
}

/** The disabled state of a control: its own `disabled`, and always disabled in a busy modal. `exempt` is for the one
 * control that stays operable there: a pending button, which holds the focus the busy modal hands on to it. Left
 * `undefined` while nothing disables the control, so the library's context can still fill it in. */
export function useDisabled(disabled?: boolean, exempt = false): boolean | undefined {
  const busy = useBusy();
  return busy && !exempt ? true : disabled;
}

/** What a pending button shares, `Button` and `MenuTrigger` alike: the ref to its element, kept in step with `ref`, and
 * the id for the element holding its content, which names it while it is pending (the indicator that covers the content
 * is hidden from assistive technology). While `pending` the element reports itself busy (`aria-busy`), which React Aria's
 * button drops from props. */
export function usePendingButton<T extends HTMLElement>(pending: boolean | undefined, forwarded?: React.Ref<T>): { ref: React.RefObject<T | null>; contentId: string } {
  const ref = useObjectRef(forwarded);
  const contentId = useId();
  useEffect(() => {
    if (!pending) return;
    const element = ref.current;
    element?.setAttribute("aria-busy", "true");
    return () => element?.removeAttribute("aria-busy");
  }, [pending, ref]);
  return { ref, contentId };
}
