import React from "react";

import { providerLabel } from "../../agents/providers";
import { ErrorAlert } from "../../components/alerts/ErrorAlert";
import { InlineReference } from "../../i18n/InlineReference";
import { Message, useT } from "../../i18n/react";
import type { ServerOverriddenBy, ServerOverrideSource } from "../../protocol";
import { useDaemonStore, useProviders } from "../../store";
import { knownValues } from "../../values/knownValue";

const isKnownSource = knownValues<ServerOverrideSource>({ account_config: true, project_config: true });

/** The name of an agent, account or project in one line of `OverriddenNote`, in the words of the message. */
function overriddenLine(entry: ServerOverriddenBy, agent: string, accountName: string | undefined, projectName: string | undefined): React.ReactElement {
  const reference = (name: string) => <InlineReference dir="auto" wrap>{name}</InlineReference>;
  // A source this build does not know (a newer daemon's) is said neutrally.
  if (!isKnownSource(entry.source)) return <Message id="settings.extensions.overridden.unknownSource" params={{ agent }} />;
  if (entry.source === "project_config") {
    return projectName === undefined
      ? <Message id="settings.extensions.overridden.projectGone" params={{ agent }} />
      : <Message id="settings.extensions.overridden.project" params={{ agent, project: reference(projectName) }} />;
  }
  return accountName === undefined
    ? <Message id="settings.extensions.overridden.account" params={{ agent }} />
    : <Message id="settings.extensions.overridden.accountNamed" params={{ agent, account: reference(accountName) }} />;
}

/** The line of each agent that runs its own server of the name instead, in the words of `overriddenLine`. */
function useOverriddenLines(overriddenBy: readonly ServerOverriddenBy[]): React.ReactElement[] {
  const t = useT();
  const providers = useProviders();
  const accounts = useDaemonStore((s) => s.settings.accounts);
  const projects = useDaemonStore((s) => s.projects);
  return overriddenBy.map((entry) => overriddenLine(
    entry,
    providerLabel(t, providers, entry.agent),
    entry.account === undefined ? undefined : accounts.find((account) => account.id === entry.account)?.name,
    entry.project === undefined ? undefined : projects.get(entry.project)?.name,
  ));
}

/**
 * Which agents run their own MCP server of a library server's name in its place, and where theirs comes from, as a section
 * of the server's details under its own heading: a line saying that those agents do not use this server, then one line for
 * each of them, the agent by its provider's label with the account and the project named
 * where the daemon gave them (an account or project the window no longer holds is left unnamed). Nothing where none did.
 */
export function OverriddenNote({ overriddenBy }: { overriddenBy: readonly ServerOverriddenBy[] | undefined }): React.ReactElement | null {
  const t = useT();
  const lines = useOverriddenLines(overriddenBy ?? []);
  if (!overriddenBy || overriddenBy.length === 0) return null;
  return (
    <section className="flex flex-col gap-1">
      <h4 className="text-xs font-medium text-app-muted">{t("settings.extensions.serverStatus.section.overridden")}</h4>
      <p>{t("settings.extensions.overridden.title", { count: overriddenBy.length })}</p>
      <ul className="flex flex-col gap-0.5 ps-4">
        {lines.map((line, index) => <li key={index} className="list-disc">{line}</li>)}
      </ul>
    </section>
  );
}

/** The same in a warning Alert, for the top of an editor's body: the server of that name the agents use instead is not the
 * one being edited, which no point of the form carries. Nothing where there is none. */
export function OverriddenAlert({ overriddenBy }: { overriddenBy: readonly ServerOverriddenBy[] | undefined }): React.ReactElement | null {
  const t = useT();
  const lines = useOverriddenLines(overriddenBy ?? []);
  if (!overriddenBy || overriddenBy.length === 0) return null;
  return (
    <ErrorAlert status="warning" title={t("settings.extensions.overridden.title", { count: overriddenBy.length })}>
      <span className="flex flex-col gap-0.5">
        {lines.map((line, index) => <span key={index}>{line}</span>)}
      </span>
    </ErrorAlert>
  );
}
