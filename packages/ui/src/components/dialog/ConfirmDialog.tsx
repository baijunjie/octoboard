import React, { useEffect, useLayoutEffect, useRef, useState } from "react";

import { InlineReference } from "../../i18n/InlineReference";
import type { AcknowledgementView } from "../alerts/errorAlerts";
import { Message, useCurrentLanguage, useT } from "../../i18n/react";
import type { ErrorRecovery } from "../../errors/errorRecovery";
import { Dialog } from "./Dialog";
import { useDialogAction, useFocusWhenShown, useFocusLeavingWhenDisabled } from "./dialogHooks";
import { dialogAround } from "./dialogElement";
import { dialogChoice } from "./dialogSnapshot";
import { useTrimmedField } from "../form/useTrimmedField";
import { Button, Input, Label, ModalStatusIcon, TextField } from "../../primitives";

export interface ConfirmDialogProps {
  /** A plain name for what the dialog does ("Delete session"), the same whatever it is opened on: the subject goes in
   * `subject`. */
  title: string | React.ReactElement;
  /** The first sentence of the body, naming what the dialog is about ("The session Fix search will be deleted."), with
   * the names in it as `InlineReference` chips. */
  subject?: React.ReactNode;
  /** What the dialog says: a string is one paragraph; a node lays out its own structure. */
  message: React.ReactNode;
  confirmLabel?: string;
  /** What the button that declines is called. */
  cancelLabel?: string;
  /** Leaves out the Cancel button, for a question whose buttons are all ways of answering it: the
   * dialog's close button and Escape still call `onCancel`, so the way out stays. */
  hideCancel?: boolean;
  destructive?: boolean;
  /** A button before Confirm, after Cancel when there is one, for the way out that is neither: it
   * settles the question itself in `onPress`, so the caller closes the dialog there. An `onPress` that returns a promise
   * is an action as `onConfirm` is: while it runs the dialog is busy with this button pending, and a rejection is
   * reported the same way, the dialog staying open. */
  otherAction?: { label: string; onPress: () => void | Promise<void> };
  /** For a question the user did not ask for, which can come up while they are typing elsewhere:
   * focus starts on the dialog rather than on Confirm, for every subject it asks about, so an Enter
   * meant for something else (or held down past the previous answer) answers nothing. */
  unprompted?: boolean;
  /** Keeps the question out of what a modal mounting in the same commit hides (see `Dialog`'s `topLayerAtMount`). */
  topLayerAtMount?: boolean;
  /** A control shown under the message that settles what Confirm does, such as a checkbox widening
   * what the action covers; the caller holds its state and reads it in `onConfirm`. While `onConfirm` runs the dialog
   * is busy, which disables it. */
  extraControl?: React.ReactNode;
  /** What the action takes along or takes away, as body text under the options and over the buttons, so that a line
   * it gains when an option is ticked moves no checkbox. A confirmation with it, like a destructive
   * one, is a warning modal: the warning icon leads its header. */
  consequences?: React.ReactNode;
  /** Holds Confirm, shown as pending, while what it would act on is still being found out. */
  waiting?: boolean;
  /** Busy as while `onConfirm` runs, for an action the caller runs for this question that the dialog did not start (one
   * begun from another dialog that handed over to this one): Confirm is pending, and the dialog cannot be left. */
  busy?: boolean;
  /** Disables Confirm while what it would do is refused, with the reason shown in the dialog. */
  confirmDisabled?: boolean;
  /** Names what the dialog currently asks about, for one reused across subjects: a change clears
   * the failure shown for the previous one. */
  resetKey?: string;
  /** What the alert for a failure of `onConfirm` is titled: the plain name of what failed. */
  errorTitle: string;
  /** The remedy its alert gives for a failure of `onConfirm`, where the action knows a better one than the failure's
   * kind has (a write to the application's own data: `appDataRecovery`). */
  errorRecovery?: (error: unknown) => ErrorRecovery | undefined;
  /** A failure that ends the question's purpose: the dialog turns into a failure modal that says it, and its
   * acknowledgement calls `onCancel` (see `Dialog`'s `failure`). */
  failure?: AcknowledgementView;
  size?: "sm" | "md" | "lg";
  /** For an action that cannot be undone and loses a lot: the word the user has to type before
   * Confirm is enabled, shown in capitals. What is typed shows in capitals too, and is compared
   * ignoring case (`typedWordKey`), so a script without case (Chinese) works unchanged. The one string is both the
   * prompt's word and what is compared, so the two cannot drift apart: a caller never passes a second copy for either. */
  typeToConfirm?: string;
  /** Narrows what external applications are lent, which is otherwise the dialog's text and every button (see
   * `DialogLending`): `local` for a confirmation only the person at the device may give (pairing, device, key and
   * credential management, remote access, signing in, opening an application, a provider's risky choice such as full
   * access, quitting, which interrupts everything, using a reset credit, which is spent for good, and discarding
   * changes not saved, which only who typed them gives up), `none` for one that mirrors a decision the daemon lists
   * itself. A dialog with a text field is `local` without being told. */
  lending?: "local" | "none";
  /** May reject — the shared error alert reports the failure and this dialog stays open, so the
   * caller does not need its own try/catch around the request. */
  onConfirm: () => Promise<void>;
  onCancel: () => void;
}

/** The form of a typed word that `typeToConfirm` compares: its capitals in `language`, with the dotted and dotless
 * i of Turkish and Azerbaijani taken as one letter (`İ` folded into `I`), so "kaldir" typed on a keyboard without `ı`,
 * "kaldır", and a capital `I` or `İ` typed under any language all match KALDIR. In every language and for every word:
 * no word is told apart by that dot alone. */
export function typedWordKey(text: string, language: string): string {
  return text.toLocaleUpperCase(language).replace(/\u0130/g, "I");
}

export function ConfirmDialog({
  title,
  subject,
  message,
  confirmLabel,
  cancelLabel,
  hideCancel,
  extraControl,
  consequences,
  waiting = false,
  busy: callerBusy = false,
  confirmDisabled = false,
  destructive,
  otherAction,
  unprompted,
  topLayerAtMount,
  resetKey,
  errorTitle,
  errorRecovery,
  failure,
  size,
  typeToConfirm,
  lending,
  onConfirm,
  onCancel,
}: ConfirmDialogProps): React.ReactElement {
  const t = useT();
  const language = useCurrentLanguage();
  const action = useDialogAction(resetKey, errorTitle, errorRecovery);
  const busy = action.busy || callerBusy;
  const { run } = action;
  // Which of the two actions the dialog is busy with: the other action's run, by its number, so that a run that ends
  // after a later one began does not clear the later one's mark.
  const [otherRun, setOtherRun] = useState<number>();
  const otherRuns = useRef(0);
  const otherPending = action.busy && otherRun !== undefined;
  const pressOther = () => {
    const running = otherAction?.onPress();
    if (!running) return;
    const number = ++otherRuns.current;
    setOtherRun(number);
    void run(() => running).finally(() => setOtherRun((current) => (current === number ? undefined : current)));
  };
  const confirm = () => {
    setOtherRun(undefined);
    void run(onConfirm);
  };
  const [typed, setTyped] = useState("");
  const typedField = useTrimmedField(typed, setTyped);
  const word = typeToConfirm?.toLocaleUpperCase(language);
  const confirmed = !confirmDisabled && (typeToConfirm === undefined || typedWordKey(typed, language) === typedWordKey(typeToConfirm, language));

  // An unprompted question puts focus on itself at mount and for each new subject, so an Enter typed elsewhere, or
  // repeated from the press that answered the previous question, cannot land on Confirm.
  const confirmRef = useRef<HTMLButtonElement>(null);
  useFocusWhenShown(() => dialogAround(confirmRef), unprompted === true, resetKey);

  // Confirm held while the dialog is open (a refusal that arrives under it) hands its focus to Cancel,
  // or to the dialog when there is none.
  const cancelRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  // After every render, since the dialog's element is not known until its content is in the page.
  useLayoutEffect(() => {
    dialogRef.current = dialogAround(confirmRef) ?? null;
  });
  const fallbackRef = hideCancel ? dialogRef : cancelRef;
  useFocusLeavingWhenDisabled(confirmRef, !confirmed, fallbackRef, () => dialogRef.current);
  const opensOnConfirm = !destructive && !unprompted && word === undefined;
  // The `autoFocus` below is react-aria's, which for a press without a pointer (assistive technology,
  // a script) waits until no transition is running anywhere on the page, and never comes while one
  // never reports its end (in Chrome, one still running inside a disclosure as it folds away): focus
  // would stay on the page body, with the dialog's Escape and Tab containment gone. So Confirm, or
  // what stands in for it, takes focus here as well, after the effects of everything inside, and the
  // dialog's own deferred focus finds it moved and leaves it.
  useEffect(() => {
    if (opensOnConfirm) (confirmed ? confirmRef : fallbackRef).current?.focus();
  }, []);

  const footer = (
    <>
      {!hideCancel && (
        <Button ref={cancelRef} type="button" variant="secondary" {...dialogChoice("cancel", "dismiss")} onPress={onCancel} autoFocus={opensOnConfirm && !confirmed}>
          {cancelLabel ?? t("common.cancel")}
        </Button>
      )}
      {otherAction && (
        <Button type="button" variant="secondary" {...dialogChoice("other", "other")} pending={otherPending} onPress={pressOther}>
          {otherAction.label}
        </Button>
      )}
      {/* Pending rather than disabled while it runs: a natively disabled button drops the focus the
          press gave it, and the dialog's Escape and Tab containment go with it. Focus starts on it,
          so Enter confirms at once, unless the action is destructive or the question unprompted:
          there Enter must not be the way in, and focus stays on the dialog until the user moves it.
          A typed word takes focus for its field instead. */}
      <Button ref={confirmRef} type="submit" variant={destructive ? "danger" : "primary"} {...dialogChoice("confirm", destructive ? "destroy" : "confirm")} pending={(busy && !otherPending) || waiting}
        disabled={!confirmed} autoFocus={opensOnConfirm && confirmed}>
        {confirmLabel ?? t("common.confirm")}
      </Button>
    </>
  );

  return (
    <Dialog lending={lending ?? "confirmable"} title={title} headerLeading={destructive || consequences !== undefined ? <ModalStatusIcon status="warning" /> : undefined} onClose={onCancel} busy={busy} footer={footer} failure={failure} resetKey={resetKey} focusesItselfOnOpen={unprompted} topLayerAtMount={topLayerAtMount} size={size} onSubmit={() => confirmed && !busy && !waiting && confirm()} alert>
      {typeof message === "string" ? (
        // The separator (a space in English, nothing in Chinese) joins the message's own text node: VoiceOver drops a text
        // node that is only whitespace, and would run the two sentences together.
        <p className="text-sm">{subject}{subject === undefined ? message : `${t("common.sentenceSeparator")}${message}`}</p>
      ) : (
        <div className="flex flex-col gap-3 text-sm">
          {subject !== undefined && <p>{subject}</p>}
          {message}
        </div>
      )}
      {extraControl}
      {consequences}
      {word !== undefined && (
        <TextField
          fullWidth
          variant="secondary"
          {...typedField}
          autoFocus
        >
          <Label>
            <Message id="dialog.typeToConfirm.label" params={{ word: <InlineReference dir="ltr" className="italic">{word}</InlineReference> }} />
          </Label>
          {/* Capitals by styling rather than by rewriting the value: rewriting a controlled value
              mid-composition breaks an input method's composition. */}
          <Input ltrValue placeholder={t("common.example", { example: word })} className="uppercase" autoComplete="off" spellCheck={false} />
        </TextField>
      )}
    </Dialog>
  );
}
