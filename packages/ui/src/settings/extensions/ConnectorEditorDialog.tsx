import React, { useRef, useState } from "react";

import { servedAgents } from "../../agents/agents";
import { providerLabel, startsConnectorsInCwd } from "../../agents/providers";
import { ChangedElsewhere } from "../../components/dialog/ChangedElsewhere";
import { Dialog } from "../../components/dialog/Dialog";
import { useDirectoryBrowse } from "../../components/dialog/DirectoryPicker";
import { useDialogAction, useSubmitValidation } from "../../components/dialog/dialogHooks";
import { OptionSelect } from "../../components/form/OptionSelect";
import { TextAreaInput } from "../../components/form/TextAreaInput";
import { TextInput } from "../../components/form/TextInput";
import { useHandoffAfterRemoval } from "../../components/focus/HandoffOnUnmount";
import { CodedError } from "../../errors/codedError";
import { joinValues } from "../../i18n/joinPhrases";
import { useCurrentLanguage, useT } from "../../i18n/react";
import type { ConnectorServer, ConnectorTransport, ExtensionPackage } from "../../protocol";
import { useDaemon, useProviders } from "../../store";
import {
  blankDraft,
  type ConnectorDraft,
  draftOf,
  entryProblem,
  type EntryDraft,
  HEADER_NAME,
  isConnectorUrl,
  nameProblem,
  serverInput,
  VARIABLE_NAME,
} from "./connectorDraft";
import { ConnectorPanels, useConnectorValidation } from "./ConnectorPanels";
import { OAuthFields } from "./connectorFields";
import { MissingVariables } from "./ServerAttention";
import { OverriddenAlert } from "./OverriddenNote";

/** What the editor starts from: a connector to edit, or a new one, blank or filled in (from an account's server). */
export type ConnectorEditorSubject =
  | { kind: "edit"; connector: ExtensionPackage }
  | { kind: "new"; name?: string; server?: ConnectorServer; intro?: React.ReactNode };

/**
 * Creates a connector, or edits one: its name, an optional description, and its MCP server, a local command (the command,
 * its arguments one to a line, an optional working directory, which Browse picks, and its environment variables) or a
 * remote server (its URL, its transport and its request headers). Each variable or header is a row holding its name,
 * how its value is kept (as written, as a `${VAR}` reference filled in from the session's environment, or as a secret in
 * the system's credential store) and the value; a secret the connector already keeps is never shown: it reads as set,
 * with Replace (a new value is typed in its place) and Clear (it is no longer set). A remote server over streamable HTTP
 * can sign in with OAuth, with an optional client id and its secret. Beside the working directory a note
 * names the agents that start a server in it, the others leaving the connector out of their sessions.
 *
 * A blank or ill-formed field says so under itself at submit; a refusal of the daemon is the error alert over the
 * dialog, which keeps what was typed. `onSaved` is given the new connector once created, or nothing once an edit is
 * saved.
 */
export function ConnectorEditorDialog({ subject, onSaved, onClose }: { subject: ConnectorEditorSubject; onSaved: (created: ExtensionPackage | undefined) => void; onClose: () => void }): React.ReactElement {
  const t = useT();
  const example = (value: string) => t("common.example", { example: value });
  const { request } = useDaemon();
  const editing = subject.kind === "edit" ? subject.connector : undefined;
  const [started] = useState<ConnectorDraft>(() => {
    if (subject.kind === "new" && subject.server) return draftOf(subject.name ?? "", undefined, subject.server);
    return { ...blankDraft(), name: subject.kind === "new" ? subject.name ?? "" : "" };
  });
  // Until the first edit the draft is the connector as the library holds it now; an edit keeps the revision it began
  // from, so a change made elsewhere meanwhile is told, never replaced unseen.
  const [edits, setEdits] = useState<{ draft: ConnectorDraft; revision: number | undefined }>();
  const [oauthTouched, setOauthTouched] = useState(false);
  const [refused, setRefused] = useState(false);
  const stored = editing?.connector ? draftOf(editing.name, editing.description, editing.connector) : undefined;
  const draft = edits?.draft ?? stored ?? started;
  const change = (changed: Partial<ConnectorDraft>) => setEdits((held) => ({ draft: { ...(held?.draft ?? draft), ...changed }, revision: held ? held.revision : editing?.connector_revision }));
  const { busy, run } = useDialogAction(undefined, t(editing ? "settings.extensions.connector.saveFailedTitle" : "settings.extensions.connector.createFailedTitle"));
  const { content, selectedTab, setSelectedTab, revealErrors } = useConnectorValidation();
  const { shown, attempt } = useSubmitValidation();
  // The connector changed elsewhere since the edits began, as the library says or the daemon refused the save for. While
  // the save is out the revision's move is this save's own broadcast, which may come before its reply.
  const changed = refused || (!busy && edits !== undefined && editing !== undefined && editing.connector_revision !== edits.revision);
  // Reload removes the button focus was on: focus goes to the name field.
  const nameBox = useRef<HTMLDivElement>(null);
  const handoffFrom = useHandoffAfterRemoval(() => nameBox.current?.querySelector("input"));
  const reload = () => {
    setEdits(undefined);
    setRefused(false);
  };
  const browse = useDirectoryBrowse(draft.cwd, (cwd) => change({ cwd }));

  const detect = !editing && draft.type === "remote" && draft.transport === "streamable_http" && !draft.oauth && !oauthTouched;
  const name = draft.name;
  const nameFault = nameProblem(name);
  const nameError = nameFault && t(`settings.extensions.connector.${nameFault}`);
  const commandError = draft.type === "local" && draft.command === "" ? t("settings.extensions.connector.commandRequired") : undefined;
  const urlError = draft.type === "remote" && !isConnectorUrl(draft.url) ? t("settings.extensions.connector.urlInvalid") : undefined;
  // The variables the connector as saved names that the environment does not set, not what is being typed.
  const missingVariables = editing?.connector_missing_variables ?? [];
  const entries = draft.type === "local" ? draft.env : draft.headers;
  const pattern = draft.type === "local" ? VARIABLE_NAME : HEADER_NAME;
  const entryErrors = entries.map((_, index) => {
    const problem = entryProblem(entries, index, pattern);
    if (problem === "nameInvalid") return t(draft.type === "local" ? "settings.extensions.connector.entry.variableInvalid" : "settings.extensions.connector.entry.headerInvalid");
    return problem && t(`settings.extensions.connector.entry.${problem}`);
  });

  const submit = () => {
    if (changed) return;
    if (!attempt(nameError, commandError, urlError, ...entryErrors)) {
      revealErrors(entryErrors.some(Boolean));
      return;
    }
    const server = serverInput(draft);
    const description = draft.description;
    const base = edits ? edits.revision : editing?.connector_revision;
    void run(async () => {
      if (editing) {
        const saved = await request({ type: "update_connector", extension: editing.id, name, description: description === "" ? null : description, server, ...(base !== undefined && { base_revision: base }) }).then(
          () => true,
          (error: unknown) => {
            // The edits stay when the connector changed meanwhile; the dialog says so and offers to reload them.
            if (!(error instanceof CodedError) || error.code !== "connector_changed") throw error;
            return false;
          },
        );
        if (saved) onSaved(undefined);
        else setRefused(true);
        return;
      }
      const reply = await request({ type: "create_connector", ...(detect && { detect_oauth: true }), name, ...(description !== "" && { description }), server });
      onSaved(reply.extension);
    });
  };

  const setEntries = (changed: EntryDraft[]) => change(draft.type === "local" ? { env: changed } : { headers: changed });

  return (
    <>
      <Dialog
        title={t(editing ? "settings.extensions.connector.editTitle" : "settings.extensions.connector.newTitle")}
        onClose={onClose}
        submitLabel={t(editing ? "common.save" : "settings.extensions.connector.create")}
        busy={busy}
        submitDisabled={changed}
        onSubmit={submit}
        size="lg"
      >
        <div ref={content} className="flex flex-col gap-4">
          {editing && <OverriddenAlert overriddenBy={editing.overridden_by} />}
          {subject.kind === "new" && subject.intro && <p className="text-sm">{subject.intro}</p>}
          <ChangedElsewhere changed={changed} text={t("settings.extensions.connector.changed")} reloadLabel={t("settings.extensions.connector.reload")} onReload={reload} handoffFrom={handoffFrom} />
          <div ref={nameBox} className="grid gap-4 tablet:grid-cols-2">
            <TextInput
              label={t("settings.extensions.connector.name")}
              value={draft.name}
              onChange={(value) => change({ name: value })}
              placeholder={t("settings.extensions.connector.namePlaceholder")}
              description={t("settings.extensions.connector.nameDescription")}
              errorMessage={shown(nameError)}
              ltrValue
              autoFocus
            />
            <OptionSelect<ConnectorDraft["type"]>
              label={t("settings.extensions.connector.type")}
              value={draft.type}
              onChange={(type) => change({ type })}
              options={[
                { value: "local", label: t("settings.extensions.connector.type.local") },
                { value: "remote", label: t("settings.extensions.connector.type.remote") },
              ]}
            />
          </div>
          <TextInput
            label={t("settings.extensions.connector.description")}
            value={draft.description}
            onChange={(value) => change({ description: value })}
            placeholder={t("settings.extensions.connector.descriptionPlaceholder")}
          />
          {draft.type === "local" ? (
            <>
              <TextInput
                label={t("settings.extensions.connector.command")}
                value={draft.command}
                onChange={(value) => change({ command: value })}
                placeholder={example("npx")}
                errorMessage={shown(commandError)}
                ltrValue
              />
              <TextAreaInput
                label={t("settings.extensions.connector.args")}
                value={draft.args}
                onChange={(value) => change({ args: value })}
                placeholder={example("-y")}
                description={t("settings.extensions.connector.argsDescription")}
                rows={3}
                code
              />
              <TextInput
                label={t("settings.extensions.connector.cwd")}
                value={draft.cwd}
                onChange={(value) => change({ cwd: value })}
                placeholder={t("settings.extensions.connector.cwdPlaceholder")}
                description={<CwdNote />}
                ltrValue
                trailing={browse.browseButton()}
              />
            </>
          ) : (
            <div className="grid gap-4 tablet:grid-cols-[2fr_1fr]">
              <TextInput
                label={t("settings.extensions.connector.url")}
                value={draft.url}
                onChange={(value) => change({ url: value })}
                placeholder={t("settings.extensions.connector.urlPlaceholder")}
                errorMessage={shown(urlError)}
                dir="ltr"
              />
              <OptionSelect<ConnectorTransport>
                label={t("settings.extensions.connector.transport")}
                value={draft.transport}
                onChange={(transport) => change({ transport })}
                options={[
                  { value: "streamable_http", label: t("settings.extensions.connector.transport.streamableHttp") },
                  { value: "sse", label: t("settings.extensions.connector.transport.sse") },
                ]}
              />
            </div>
          )}
          <ConnectorPanels
            local={draft.type === "local"}
            selectedTab={selectedTab}
            setSelectedTab={setSelectedTab}
            cards={entries.map((entry) => ({ entry, added: true, inherit: false }))}
            errors={entryErrors.map(shown)}
            oauth={<OAuthFields
              draft={draft}
              unavailable={draft.transport === "streamable_http" ? undefined : t("settings.extensions.connector.oauth.sseUnavailable")}
              autoDetect={detect && draft.headers.length === 0 && !/[?@]/u.test(draft.url) && !draft.url.includes("${") && /^(https:\/\/|http:\/\/(localhost|127(?:\.\d+){3}|\[::1\])(?=[:/]|$))/iu.test(draft.url)}
              onDescription="settings.extensions.connector.oauth.description.on"
              onChange={(patch) => {
                if (patch.oauth !== undefined) setOauthTouched(true);
                change(patch);
              }}
            />}
            note={missingVariables.length > 0 ? <p className="text-sm text-(--tint-warning-fg)"><MissingVariables pluginServer={false} names={missingVariables} /></p> : undefined}
            onChange={(key, card) => setEntries(entries.map((entry) => entry.key === key ? card.entry : entry))}
            onRemove={(key) => setEntries(entries.filter((entry) => entry.key !== key))}
            onAdd={(card) => setEntries([...entries, card.entry])}
          />
        </div>
      </Dialog>
      {browse.picker}
    </>
  );
}

/** The note beside the working directory: the agents that start a server in it, by name in the daemon's order, and that
 * the others leave the connector out. */
function CwdNote(): React.ReactElement {
  const t = useT();
  const language = useCurrentLanguage();
  const providers = useProviders();
  const starting = servedAgents(providers).filter((agent) => startsConnectorsInCwd(providers, agent));
  if (starting.length === 0) return <>{t("settings.extensions.connector.cwdNoteNone")}</>;
  return <>{t("settings.extensions.connector.cwdNote", { agents: joinValues(language, starting.map((agent) => providerLabel(t, providers, agent))) })}</>;
}

