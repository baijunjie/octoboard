import React, { useRef, useState } from "react";

import { applyCompatibility, changedCompatibility, type Compatibility } from "../agents/launchCompatibility";

import { ActionableError } from "../errors/actionableError";
import { providerModelDisplay } from "../agents/providers";
import { shownModel, type LaunchOverrides } from "../agents/agentLaunchSettings";
import { inheritedSessionLaunch, launchWithOverrides } from "../agents/agents";
import { ErrorAlert } from "../components/alerts/ErrorAlert";
import { InlineReference } from "../i18n/InlineReference";
import { AFTER_FOCUS_MOVE_DELAY_MS, StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { useHasPainted } from "../components/motion/useHasPainted";
import { useFocusHandoff } from "../components/focus/useFocusHandoff";
import type { PlainMessageKey } from "../i18n/catalog";
import { isolate } from "../i18n/isolate";
import { Message, useT } from "../i18n/react";
import type { Launch, Session } from "../protocol";
import type { AcknowledgementView } from "../components/alerts/errorAlerts";
import { sessionDisplayTitle } from "../sessions/sessionLabel";
import { runningLaunch, type SessionModelChange } from "../sessions/sessionModel";
import { agentStatus, isLive } from "../sessions/sessionStatus";
import { useAccountSwitchHeld, useDaemonStore, useProviders } from "../store";
import { Dialog } from "../components/dialog/Dialog";
import { dialogAround } from "../components/dialog/dialogElement";
import { LaunchPickers, useLaunchModels } from "./LaunchSettingsFields";
import { useFailureWhenBlocked } from "../components/dialog/useFailureWhenBlocked";
import { Description, partSelector } from "../primitives";

/** The edits that differ from what the pickers started on, so a value that now equals the one shown
 * (another window made the same change) is not sent, and a session is never restarted for nothing. */
function changedFrom(shown: Launch, picked: LaunchOverrides): LaunchOverrides {
  const compatibility = changedCompatibility(applyCompatibility(shown.compatibility, picked.compatibility), shown.compatibility);
  return {
    ...(Object.keys(compatibility).length > 0 ? { compatibility } : {}),
    ...(picked.model !== undefined && picked.model !== shown.model ? { model: picked.model } : {}),
    ...(picked.effort !== undefined && picked.effort !== shown.effort ? { effort: picked.effort } : {}),
  };
}

/** What a confirmed change sends: the user's `edits`, and with them each untouched model or effort the pickers show
 * (`shown`) that is not what the session is launched with (`launched`), so the restart gives every value the dialog
 * showed rather than a launch value it never did, and `reapply` when any is shown from the records, so that an edit
 * back to a launch value is applied to the process too. Nothing is sent from the records without an edit. */
function sentWith(launched: Launch, shown: Launch, edits: LaunchOverrides): SessionModelChange {
  if (Object.keys(edits).length === 0) return edits;
  return {
    // The session's process runs what the records show, so a pick of the launch value still has to reach it.
    ...(shown.model !== launched.model || shown.effort !== launched.effort ? { reapply: true as const } : {}),
    ...(shown.model !== launched.model ? { model: shown.model } : {}),
    ...(shown.effort !== launched.effort ? { effort: shown.effort } : {}),
    ...edits,
  };
}

/**
 * Changes the model and reasoning effort a session runs with (`set_session_model`), on its own agent
 * and account. The pickers are shown at once, since they are what the dialog is for. They start on
 * what the session is launched with — its own choice, else what its project or workspace gives it — or,
 * where the agent's records show it running with another model or effort, on that (`runningLaunch`), so
 * the value it is launched with can be chosen as a change. They follow the session while the dialog is
 * open, except for a field the user has edited; the values the user changes become the session's own,
 * as does an untouched value shown from the records, and clearing one chooses the agent's own default.
 * Confirm waits for a change. A field changed back to the value shown follows the session again. A running
 * session is restarted to take them, which the dialog says: keeping its
 * conversation, or starting a fresh one where it has none, and ending the prompt a session waiting for
 * the user is showing. An interrupted session takes them at its next resume. Confirm closes the
 * dialog at once and `onChangeModel` carries the change out in the background: the session shows as
 * starting while it restarts, and the daemon's refusal or a failure, which can come seconds later, is
 * an error alert where the sessions are shown. A session that is deleted or archived while the dialog
 * is open ends its purpose, so the dialog turns into a failure modal saying so; one that is starting
 * or switching its account is a momentary hold, Confirm waiting.
 */
export function SessionModelDialog({
  session: opened,
  onClose,
  onChangeModel,
}: {
  session: Session;
  onClose: () => void;
  /** Starts changing the model and effort of the session `sessionId` to `change` in the background and
   * returns at once; the outcome is announced, or reported as an error alert, where the session is shown. */
  onChangeModel: (sessionId: string, change: SessionModelChange) => void;
}): React.ReactElement | null {
  const t = useT();
  const stored = useDaemonStore((s) => s.sessions.get(opened.id));
  const [latest, setLatest] = useState(opened);
  if (stored && stored !== latest) setLatest(stored);
  const session = stored ?? latest;
  const parentWorkspace = useDaemonStore((s) => s.workspaces.get(session.workspace_id));
  const project = useDaemonStore((s) => (session.project_id ? s.projects.get(session.project_id) : undefined));
  const display = providerModelDisplay(useProviders(), session.agent);
  // Held from the moment it happens, with the title the session had.
  const gone = stored === undefined;
  const title = isolate(sessionDisplayTitle(t, session));
  const failure = useFailureWhenBlocked(
    gone || session.status === "archived",
    new ActionableError(t(gone ? "daemon.session_model_session_gone" : "daemon.session_model_session_archived", { title }), "none", { code: gone ? "session_model_session_gone" : "session_model_session_archived", params: { title: sessionDisplayTitle(t, session) } }),
    t("dialog.sessionModel.blockedTitle"),
  );
  if (!parentWorkspace && !failure) return null;
  const inherited = parentWorkspace ? inheritedSessionLaunch(parentWorkspace, project, session.agent, display, session.kind === "project") : { model: null, effort: null, compatibility: {} };
  const own = launchWithOverrides(inherited, { model: session.model, effort: session.effort });
  // A stored retired `best` is no model, so clearing the picker back to unset over it is no edit.
  const launched = { ...own, compatibility: session.compatibility, model: shownModel(display, own.model) };
  return <SessionModelForm session={session} launched={launched} inheritCompatibility={inherited.compatibility} followLabel={session.kind === "project" ? "dialog.agentSettings.sameAsProject" : "dialog.agentSettings.sameAsWorkspace"} failure={failure} onClose={onClose} onChangeModel={onChangeModel} />;
}

function SessionModelForm({
  session,
  launched,
  inheritCompatibility,
  followLabel,
  failure,
  onClose,
  onChangeModel,
}: {
  session: Session;
  launched: Launch;
  inheritCompatibility: Compatibility;
  followLabel: PlainMessageKey;
  failure: AcknowledgementView | undefined;
  onClose: () => void;
  onChangeModel: (sessionId: string, change: SessionModelChange) => void;
}): React.ReactElement {
  const t = useT();
  const painted = useHasPainted();
  const [picked, setPicked] = useState<LaunchOverrides>({});
  const launch = useLaunchModels(session.agent, session.account_id ?? null, true);
  const pickers = useRef<HTMLDivElement>(null);
  // An account change can remove the focused failure mark and disable both pickers in one render.
  const focusHandoff = useFocusHandoff(() => {
    const trigger = pickers.current?.querySelector<HTMLButtonElement>(partSelector.selectTrigger);
    const target = trigger && !trigger.disabled
      ? trigger
      : dialogAround(pickers)?.querySelector<HTMLButtonElement>(`:is(${partSelector.dialogFooter}) button[type="button"]`);
    target?.focus();
  });
  const shown = runningLaunch(session, launched, launch.models, launch.defaultModel, launch.display);
  const edits = changedFrom(shown, picked);
  const { model, effort } = launchWithOverrides(shown, picked);
  // The daemon would refuse these; the menu does not offer the dialog for them, but one can come about while it
  // is open, so Confirm waits. Any other refusal comes after the dialog has closed, as an error alert.
  const switching = useAccountSwitchHeld(session);
  const held = session.status === "starting" || switching;
  // A status this client does not know is not running: nothing is said of a restart it may not need.
  const running = isLive(session.status);
  // A value picked back to the one shown is no edit: the field follows the session again.
  const pick = (field: "model" | "effort", value: string | null) => setPicked((now) => {
    const next = { ...now, [field]: value };
    if (value === shown[field]) delete next[field];
    return next;
  });
  const restart = session.has_conversation ? "dialog.sessionModel.restart" : "dialog.sessionModel.restartFresh";

  const submit = () => {
    onChangeModel(session.id, sentWith(launched, shown, edits));
    onClose();
  };

  return (
    <Dialog
      title={t("dialog.sessionModel.title")}
      onClose={onClose}
      failure={failure}
      submitLabel={t("dialog.sessionModel.confirm")}
      submitDisabled={Object.keys(edits).length === 0 || held}
      autoFocusSubmit
      onSubmit={submit}
    >
      <p className="text-sm">
        <Message id="dialog.sessionModel.subjectLaunch" params={{ title: <InlineReference dir="auto" wrap>{sessionDisplayTitle(t, session)}</InlineReference> }} />
        {`${t("common.sentenceSeparator")}${t(running ? restart : "dialog.sessionModel.nextResume")}`}
        {running && agentStatus(session) === "waiting_user" ? `${t("common.sentenceSeparator")}${t("dialog.sessionModel.restartPrompt")}` : null}
        {running && agentStatus(session) === "dormant" ? `${t("common.sentenceSeparator")}${t("dialog.sessionModel.restartDormant")}` : null}
      </p>
      {held && (
        <ErrorAlert
          status="warning"
          announce={painted}
          announceDelayMs={AFTER_FOCUS_MOVE_DELAY_MS}
          title={t(switching ? "dialog.sessionModel.heldSwitching" : "dialog.sessionModel.heldStarting")}
          remedy={t("dialog.sessionModel.heldRemedy")}
        />
      )}
      <StatusAnnouncer text={launch.modelText} firstWriteDelayMs={AFTER_FOCUS_MOVE_DELAY_MS} />
      <div ref={pickers} {...focusHandoff} className="flex flex-col gap-4">
        <Description>{t("dialog.sessionModel.noteShown")}</Description>
        <LaunchPickers
          launch={launch}
          model={model}
          effort={effort}
          compatibility={{ value: { ...shown.compatibility, ...picked.compatibility },
            onChange: (compatibility) => setPicked((now) => ({ ...now, compatibility: changedCompatibility(applyCompatibility(shown.compatibility, compatibility), shown.compatibility) })),
            inherit: inheritCompatibility, followLabel,
          }}
          onModelChange={(value) => pick("model", value)}
          onEffortChange={(value) => pick("effort", value)}
        />
      </div>
    </Dialog>
  );
}
