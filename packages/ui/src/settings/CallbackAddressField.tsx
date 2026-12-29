import React, { useEffect, useRef, useState } from "react";

import { StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { raiseError } from "../components/alerts/raiseError";
import { useRefocusIfLost, useSubmitValidation } from "../components/dialog/dialogHooks";
import { TextDisclosure } from "../components/disclosure/TextDisclosure";
import { TextInput } from "../components/form/TextInput";
import { settle } from "../components/hooks/settle";
import { CodedError } from "../errors/codedError";
import { isolate } from "../i18n/isolate";
import { useT } from "../i18n/react";
import { useOptionalPlatform } from "../platform/react";
import { Button } from "../primitives";
import type { LoopbackCallback } from "../protocol";
import { callbackAddress, useCallbackForwardFor } from "../remoteDaemons/callbackForwards";
import { useDaemon, type CallbackSignIn } from "../store";

/** How a sign-in offers the field for the address its browser was sent back to:
 * - `hidden`: the sign-in has no loopback callback, or the window is the desktop app's own on the daemon's machine,
 *   whose browser reaches the callback itself;
 * - `prompt`: the window is elsewhere and the callback is not forwarded (a browser reaching the daemon from another
 *   computer, a forward that is unavailable, or a sign-in this window did not open), so the redirect cannot come
 *   through and the field is the way to finish;
 * - `secondary`: the redirect is expected to come through and the field stands by in case it does not: the callback is
 *   being forwarded or is forwarded, or the window is a browser page reaching the daemon at a loopback address, which
 *   is either on the daemon's machine or forwarded to it over SSH, and cannot tell which. */
export type CallbackPaste = "hidden" | "prompt" | "secondary";

/** How `signIn`, whose browser is sent back to `callback`, offers the field for that address (`CallbackPaste`). Only the
 * desktop app's window that the connection establishes is on the daemon's machine hides it (`Daemon.isLocal` with a
 * `tauri` platform); a browser page counted local by its loopback address keeps it, folded, since an SSH forward to a
 * daemon elsewhere reaches it at a loopback address too; a window that cannot tell counts as elsewhere. */
export function useCallbackPaste(signIn: CallbackSignIn, callback: LoopbackCallback | undefined): CallbackPaste {
  return useCallbackPasteFor()(signIn, callback);
}

export function useCallbackPasteFor(): (signIn: CallbackSignIn, callback: LoopbackCallback | undefined) => CallbackPaste {
  const forwardFor = useCallbackForwardFor();
  const { isLocal } = useDaemon();
  const desktop = useOptionalPlatform()?.kind === "tauri";
  return (signIn, callback) => {
    const forward = forwardFor(signIn);
    if (!callback || (isLocal === true && desktop)) return "hidden";
    if (isLocal === true) return "secondary";
    return forward?.status === "forwarding" || forward?.status === "forwarded" ? "secondary" : "prompt";
  };
}

/** The refusals that find the pasted address itself wrong, worded under the field with the address kept. Any other
 * failure, one saying the sign-in can no longer go on included, is raised as an error alert. */
const FIELD_REFUSALS = new Set(["sign_in_callback_not_loopback", "sign_in_callback_mismatch"]);

/** The state of the field for a pasted callback address: what is typed (trimmed by the field), whether it is being sent,
 * what is wrong with it (nothing typed, once a submit found it so, or the daemon's refusal of the last address sent,
 * worded), whether the last one was delivered, and how a section shows it (`CallbackAddressSection`), which lives here so
 * that it outlasts the section: a question the login asks takes the section away and brings it back. `send` resolves
 * once the daemon has delivered the address (`ack`) and rejects with its refusal; the sign-in's own outcome comes as it
 * always does. Everything starts afresh with `reset`. */
export interface CallbackSubmission {
  address: string;
  setAddress: (address: string) => void;
  busy: boolean;
  /** What is wrong with the address, worded under the field. */
  error: string | undefined;
  sent: boolean;
  /** Whether a section has shown the field unfolded, which keeps it so until the reset. */
  keptUnfolded: boolean;
  keepUnfolded: () => void;
  /** Whether a section's disclosure holding the field is open. */
  expanded: boolean;
  setExpanded: (expanded: boolean) => void;
  /** Whether the delivery the field shows is not to be said by a status region: one mounted after it (the disclosure
   * opened again, the field unfolded from a closed disclosure, the section back from a question), since it was said
   * already or its moment has passed. A new delivery is said again. */
  quiet: boolean;
  /** Marks the delivery the field shows as not to be said. */
  hush: () => void;
  /** Sends the address typed, unless one is being sent; with nothing typed it says so under the field instead. Resolves
   * `true` once it was delivered. */
  submit: () => Promise<boolean>;
  /** Clears the field and what the last address came to, for a new sign-in; an answer still on its way is ignored. */
  reset: () => void;
}

export function useCallbackSubmission(send: (address: string) => Promise<void>): CallbackSubmission {
  const t = useT();
  const [address, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string>();
  const [sent, setSent] = useState(false);
  const [keptUnfolded, setKeptUnfolded] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const validation = useSubmitValidation();
  // Set as an address goes out, before any render could show it, so a second press in the same moment sends nothing.
  const sending = useRef(false);
  // Counts resets, so the answer to an address sent before one is not shown after it.
  const generation = useRef(0);
  const missing = address ? undefined : t("settings.signInCallback.required");
  const setAddress = (next: string) => {
    setTyped(next);
    setRefusal(undefined);
    setSent(false);
  };
  const reset = () => {
    generation.current += 1;
    sending.current = false;
    setTyped("");
    setBusy(false);
    setRefusal(undefined);
    setSent(false);
    setKeptUnfolded(false);
    setExpanded(false);
    setQuiet(false);
    validation.clear();
  };
  const submit = async () => {
    if (sending.current || !validation.attempt(missing)) return false;
    sending.current = true;
    const run = generation.current;
    const current = () => run === generation.current;
    let went = false;
    setBusy(true);
    setRefusal(undefined);
    setSent(false);
    await settle(
      async () => {
        await send(address);
        if (!current()) return;
        went = true;
        // The field empties, and an empty field that was just delivered from is not wanting anything.
        setTyped("");
        validation.clear();
        setSent(true);
        setQuiet(false);
      },
      (err) => {
        if (!current()) return;
        // The typed address stays, for the user to correct or send again.
        if (err instanceof CodedError && FIELD_REFUSALS.has(err.code)) setRefusal(err.message);
        else raiseError(err, { title: t("settings.signInCallback.failedTitle"), keepTitle: true });
      },
      () => {
        if (!current()) return;
        sending.current = false;
        setBusy(false);
      },
    );
    return went;
  };
  return {
    address,
    setAddress,
    busy,
    error: refusal ?? validation.shown(missing),
    sent,
    keptUnfolded,
    keepUnfolded: () => setKeptUnfolded(true),
    expanded,
    setExpanded,
    quiet,
    hush: () => setQuiet(true),
    submit,
    reset,
  };
}

/** The field for the address the browser was sent back to: its label, an example built from `callback` as its
 * placeholder, the line saying what to paste (`paste` sets it: what to do after authorizing as the main way to finish,
 * or what to do if the page did not open), the daemon's refusal under it, and, with `sendButton`, a Send button beside
 * it that submits the form it is in. Send stays available with nothing typed, where a submit says under the field that
 * an address is wanted, and clearing the field once an address was delivered does not take focus from it. Once an
 * address was delivered, a visible line says so; with `announced`, a status region of the caller is saying it, so the
 * line is hidden from assistive technology, and otherwise it stays readable as a plain line. */
export function CallbackAddressInput({ submission, callback, paste, sendButton = false, autoFocus = false, announced = false }: {
  submission: CallbackSubmission;
  callback: LoopbackCallback;
  paste: Exclude<CallbackPaste, "hidden">;
  sendButton?: boolean;
  autoFocus?: boolean;
  announced?: boolean;
}): React.ReactElement {
  const t = useT();
  const direct = useOptionalPlatform()?.remoteConnection?.direct;
  return (
    <div className="flex flex-col gap-1">
      <TextInput
        label={t("settings.signInCallback.field")}
        // An address reads left to right; the placeholder, prose in the UI's language, follows the UI's direction.
        dir={submission.address ? "ltr" : undefined}
        placeholder={t("common.example", { example: isolate(`${callbackAddress(callback)}?code=…`) })}
        description={t(direct ? "remoteDaemons.direct.callback" : paste === "prompt" ? "settings.signInCallback.prompt" : "settings.signInCallback.ifNotOpened")}
        errorMessage={submission.error}
        value={submission.address}
        onChange={submission.setAddress}
        autoFocus={autoFocus}
        trailing={sendButton ? <Button type="submit" variant="secondary" pending={submission.busy}>{t("settings.signInCallback.send")}</Button> : undefined}
      />
      {submission.sent && <p aria-hidden={announced ? "true" : undefined} className="text-sm text-app-muted">{t("settings.signInCallback.sent")}</p>}
    </div>
  );
}

/** The status region saying an address was delivered. Mounted on a delivery already there (the disclosure opened again,
 * the field unfolded out of a closed disclosure, the section back from a question), it marks that delivery quiet and
 * stays empty: it was said already, or its moment has passed. The text its first render still passes, before the mark
 * lands, is never written: a new region waits FIRST_WRITE_DELAY_MS before its first write. */
function DeliveryAnnouncer({ submission }: { submission: CallbackSubmission }): React.ReactElement {
  const t = useT();
  // Read once, at mount: only a delivery from before the region came is held back.
  useEffect(() => {
    if (submission.sent) submission.hush();
  }, []);
  return <StatusAnnouncer text={submission.sent && !submission.quiet ? t("settings.signInCallback.sent") : undefined} />;
}

/** The field in a dialog's body that already shows the sign-in: as it stands where it is the main way to finish, and
 * folded under "Page did not open after authorizing?" where the redirect is expected to come through (the callback
 * forwarded) or in a browser page at a loopback address (`useCallbackPaste`); in the desktop app's own window on the
 * local daemon it is not shown at all. Its Send button submits the dialog's form, whose `onSubmit` sends the address.
 * Once shown as it stands, the field stays so until the submission is reset (`CallbackSubmission.keptUnfolded`),
 * across a question the login asks in between: a forward that starts afterwards never folds it away from under the
 * user, focus and what is typed included. A field that starts folded comes out of the disclosure when the forward
 * becomes unavailable, taking focus back if focus fell with the move, and is not folded again either. The status
 * saying an address was delivered is mounted beside the disclosure, not in its folded body, and only while the field
 * shows (unfolded, or the disclosure open); one mounted on a delivery already there does not say it
 * (`CallbackSubmission.quiet`), and the visible line is then left readable. */
export function CallbackAddressSection({ submission, callback, paste }: {
  submission: CallbackSubmission;
  callback: LoopbackCallback;
  paste: Exclude<CallbackPaste, "hidden">;
}): React.ReactElement {
  const t = useT();
  const section = useRef<HTMLDivElement>(null);
  const unfolded = submission.keptUnfolded || paste === "prompt";
  useEffect(() => {
    if (unfolded && !submission.keptUnfolded) submission.keepUnfolded();
  }, [unfolded]);
  useRefocusIfLost(() => section.current?.querySelector("input"), [unfolded]);
  const shown = unfolded || submission.expanded;
  const input = <CallbackAddressInput submission={submission} callback={callback} paste={paste} sendButton announced={shown && submission.sent && !submission.quiet} />;
  return (
    <div ref={section} className="mt-3">
      {unfolded ? input : (
        <TextDisclosure label={t("settings.signInCallback.disclosure")} expanded={submission.expanded} onExpandedChange={submission.setExpanded}>
          {input}
        </TextDisclosure>
      )}
      {shown && <DeliveryAnnouncer submission={submission} />}
    </div>
  );
}
