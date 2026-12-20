import React, { useId } from "react";

import { providerLabel } from "../agents/providers";
import { agentIconPickerOptions } from "../components/icons/AgentIcon";
import { DaemonErrorMessage } from "../components/alerts/DaemonErrorMessage";
import { errorDetails, errorRemedy } from "../components/alerts/errorParts";
import { ErrorAlert } from "../components/alerts/ErrorAlert";
import { ChoiceWarning } from "../components/alerts/ChoiceWarning";
import { InlineReference } from "../i18n/InlineReference";
import { StatusAnnouncer } from "../components/announce/StatusAnnouncer";
import { useFocusHandoff } from "../components/focus/useFocusHandoff";
import { EXAMPLE_CONVERSATION_ID } from "../agents/conversationId";
import { isolate } from "../i18n/isolate";
import { Message, useT } from "../i18n/react";
import type { Agent } from "../protocol";
import { sessionAccountName } from "../sessions/sessionLabel";
import { useDaemonStore, useProviders } from "../store";
import { AgentAccountField } from "./AgentAccountField";
import { LaunchSettingsFields } from "./LaunchSettingsFields";
import type { useLaunchChoice } from "./useLaunchChoice";
import type { useResumeTarget } from "./useResumeTarget";
import { TextInput } from "../components/form/TextInput";
import { Spinner } from "../primitives";

/** An agent and account fixed by what holds the conversation, shown as the picker pair a new session
 * has, disabled (and marked invalid with `errorMessage`, when the account cannot run a session, or warned of with
 * `warning`, when it can all the same). Each is a single option, so the field reads as the enabled one does; the account
 * half is there as in a new session's, unless the account has no name to show. */
function HeldAgentAccount({ agent, accountName, errorMessage, warning }: { agent: Agent; accountName: string | undefined; errorMessage?: React.ReactNode; warning?: React.ComponentProps<typeof AgentAccountField>["warning"] }): React.ReactElement {
  const t = useT();
  const providers = useProviders();
  const agentAvailability = useDaemonStore((s) => s.agentAvailability);
  const addedAgents = useDaemonStore((s) => s.settings.added_agents);
  return (
    <AgentAccountField
      label={t("dialog.session.agent")}
      options={agentIconPickerOptions(t, agentAvailability, addedAgents, providers, agent).filter((option) => option.value === agent)}
      value={agent}
      onChange={() => {}}
      account={accountName === undefined ? undefined : {
        label: t("dialog.agentSettings.account", { agent: isolate(providerLabel(t, providers, agent)) }),
        options: [{ value: "held", label: accountName }],
        value: "held",
        onChange: () => {},
      }}
      isDisabled
      errorMessage={errorMessage}
      warning={warning}
    />
  );
}

/**
 * The Resume tab's fields: the Session ID with the live region saying what was found, then the
 * fields that depend on the `resume` target (see `useResumeTarget`). A session of the project shows
 * its name (editable only while it is archived, as `name` and `onNameChange`), agent and account,
 * fixed; the launch settings are the session's own, so none are offered. An agent's record shows
 * `recordName`, the Name field of a new session, the agent and account that hold it, fixed, and
 * the launch settings (`launch`). An ID found nowhere is no refusal: a warning stands under the ID
 * field, saying the agent will be asked all the same, and `nowhere` follows it, the fields of a new
 * session whose agent and account the user picks. With no target the ID alone shows.
 *
 * `shownProblem` is the ID's own problem once the user has tried to submit, and `idFieldRef` is the
 * ID field's wrapper, for the caller to focus it. What the daemon refuses the submit for is not
 * shown here: it is the error alert dialog's.
 *
 * When the kind of target changes under a focused field (the archived Name turning disabled, the
 * record's fields leaving), focus would be lost to `<body>` or stay on a disabled field, so it
 * goes to the ID input, which stays.
 */
export function ResumeConversationFields({
  idFieldRef,
  resumeId,
  onResumeIdChange,
  shownProblem,
  resume: { target, looking, notFound, problem, status },
  name,
  onNameChange,
  recordName,
  launch,
  nowhere,
  accountError,
  accountWarning,
}: {
  idFieldRef: React.RefObject<HTMLDivElement | null>;
  resumeId: string;
  onResumeIdChange: (value: string) => void;
  shownProblem: "required" | "invalid" | undefined;
  resume: ReturnType<typeof useResumeTarget>;
  name: string;
  onNameChange: (value: string) => void;
  recordName: React.ReactNode;
  launch: ReturnType<typeof useLaunchChoice>["launch"];
  /** The fields of a new session that resumes an ID found nowhere, on the agent and account the user picks. */
  nowhere: React.ReactNode;
  /** Why the account that holds an agent's record cannot run a session, as that field's error text. */
  accountError?: React.ReactNode;
  /** What opening on the account that holds an agent's record means, where it was last read as not logged in. */
  accountWarning?: React.ComponentProps<typeof AgentAccountField>["warning"];
}): React.ReactElement {
  const t = useT();
  const lookupAlertId = useId();
  const notFoundWarningId = useId();
  // An ID no account holds is still resumed, on the agent the user picks; the ID's own problem comes first.
  const nowhereShown = notFound && !shownProblem;
  const accounts = useDaemonStore((s) => s.settings.accounts);
  const defaultNames = useDaemonStore((s) => s.settings.default_account_names);
  const handoff = useFocusHandoff(() => idFieldRef.current?.querySelector("input")?.focus());
  const idProblems = {
    required: t("dialog.session.resumeRequired"),
    invalid: <Message id="dialog.session.resumeInvalid" params={{ example: <InlineReference monospace wrap>{EXAMPLE_CONVERSATION_ID}</InlineReference> }} />,
  };
  return (
    <>
      <div ref={idFieldRef}>
        <TextInput
          label={t("dialog.session.resumeId")}
          value={resumeId}
          onChange={onResumeIdChange}
          placeholder={t("common.example", { example: EXAMPLE_CONVERSATION_ID })}
          // The ID's text is wrong once a submit has tried it.
          errorMessage={shownProblem ? idProblems[shownProblem] : undefined}
          describedBy={nowhereShown ? notFoundWarningId : !shownProblem && problem ? lookupAlertId : undefined}
          endAdornment={looking ? <Spinner size="sm" /> : null}
          ltrValue
        />
        {/* What the lookup the field makes on its own found against the ID is not a verdict on its text
            (that is the field's error, above) but the state of the lookup, so it is an Alert directly
            under the field; it is announced as it appears. */}
        {!shownProblem && problem && (
          <ErrorAlert
            id={lookupAlertId}
            className="mt-2"
            announce
            title={t("dialog.session.resumeProblemTitle")}
            remedy={errorRemedy(problem)}
            details={errorDetails(problem)}
          >
            {typeof problem === "string" ? problem : <DaemonErrorMessage error={problem} part="summary" />}
          </ErrorAlert>
        )}
        {/* No account holding the conversation is the consequence of the ID typed, not a refusal: the
            session opens on the agent picked below, which says whether it has the conversation. */}
        {nowhereShown && (
          <div className="mt-2">
            <ChoiceWarning id={notFoundWarningId} title={t("dialog.session.resumeNotFoundTitle")} remedy={t("dialog.session.resumeNotFoundRemedy")}>
              {t("dialog.session.resumeNotFoundReason")}
            </ChoiceWarning>
          </div>
        )}
        {/* Always mounted, so an outcome that appears is announced; the fields that follow it
            are what is seen. */}
        <StatusAnnouncer text={status} />
      </div>
      <div className="contents" {...handoff}>
        {target && target.kind !== "record" && (
          <>
            <TextInput
              label={t("dialog.session.namePrefix")}
              value={name}
              onChange={onNameChange}
              placeholder={t("dialog.session.prefixPlaceholder")}
              isDisabled={target.kind !== "archived"}
            />
            <HeldAgentAccount agent={target.session.agent} accountName={sessionAccountName(t, target.session, accounts, defaultNames)} />
          </>
        )}
        {target?.kind === "record" && (
          <>
            {recordName}
            <HeldAgentAccount agent={target.agent} accountName={target.accountName} errorMessage={accountError} warning={accountWarning} />
            <LaunchSettingsFields {...launch} note={t("dialog.session.launchInheritanceNote")} />
          </>
        )}
        {nowhereShown && nowhere}
      </div>
    </>
  );
}
