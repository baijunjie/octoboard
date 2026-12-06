import { Plus, Trash2 } from "lucide-react";
import React, { useId, useRef, useState } from "react";

import { servedAgents } from "../../agents/agents";
import { providerLabel, startsConnectorsInCwd } from "../../agents/providers";
import { FlatCard } from "../../components/card/FlatCard";
import { ChangedElsewhere } from "../../components/dialog/ChangedElsewhere";
import { Dialog } from "../../components/dialog/Dialog";
import { useDirectoryBrowse } from "../../components/dialog/DirectoryPicker";
import { useDialogAction, useSubmitValidation } from "../../components/dialog/dialogHooks";
import { OptionSelect } from "../../components/form/OptionSelect";
import { TextAreaInput } from "../../components/form/TextAreaInput";
import { TextInput } from "../../components/form/TextInput";
import { useHandoffAfterRemoval } from "../../components/focus/HandoffOnUnmount";
import { StatusBadge } from "../../components/status/StatusBadge";
import { CodedError } from "../../errors/codedError";
import type { PlainMessageKey } from "../../i18n/catalog";
import { InlineReference } from "../../i18n/InlineReference";
import { joinValues } from "../../i18n/joinPhrases";
import { Message, useCurrentLanguage, useT } from "../../i18n/react";
import type { ConnectorServer, ConnectorTransport, ExtensionPackage } from "../../protocol";
import { Button, Switch } from "../../primitives";
import { useDaemon, useProviders } from "../../store";
import {
  blankDraft,
  blankEntry,
  type ConnectorDraft,
  draftOf,
  entryProblem,
  type EntryDraft,
  HEADER_NAME,
  holdsStored,
  isConnectorUrl,
  nameProblem,
  serverInput,
  VALUE_KINDS,
  type ValueKind,
  VARIABLE_NAME,
} from "./connectorDraft";

/** What the editor starts from: a connector to edit, or a new one, blank or filled in (from an account's server). */
export type ConnectorEditorSubject =
  | { kind: "edit"; connector: ExtensionPackage }
  | { kind: "new"; name?: string; server?: ConnectorServer; intro?: React.ReactNode };

/**
 * Creates a connector, or edits one: its name, an optional description, and its MCP server, a local command (the command,
 * its arguments one to a line, an optional working directory, which Browse picks, and its environment variables) or a
 * remote server (its URL, its transport and its request headers). Each variable or header is a card holding its name,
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
  const [refused, setRefused] = useState(false);
  const stored = editing?.connector ? draftOf(editing.name, editing.description, editing.connector) : undefined;
  const draft = edits?.draft ?? stored ?? started;
  const change = (changed: Partial<ConnectorDraft>) => setEdits((held) => ({ draft: { ...(held?.draft ?? draft), ...changed }, revision: held ? held.revision : editing?.connector_revision }));
  const { busy, run } = useDialogAction(undefined, t(editing ? "settings.extensions.connector.saveFailedTitle" : "settings.extensions.connector.createFailedTitle"));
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

  const name = draft.name;
  const nameFault = nameProblem(name);
  const nameError = nameFault && t(`settings.extensions.connector.${nameFault}`);
  const commandError = draft.type === "local" && draft.command === "" ? t("settings.extensions.connector.commandRequired") : undefined;
  const urlError = draft.type === "remote" && !isConnectorUrl(draft.url) ? t("settings.extensions.connector.urlInvalid") : undefined;
  const entries = draft.type === "local" ? draft.env : draft.headers;
  const pattern = draft.type === "local" ? VARIABLE_NAME : HEADER_NAME;
  const entryErrors = entries.map((_, index) => {
    const problem = entryProblem(entries, index, pattern);
    if (problem === "nameInvalid") return t(draft.type === "local" ? "settings.extensions.connector.entry.variableInvalid" : "settings.extensions.connector.entry.headerInvalid");
    return problem && t(`settings.extensions.connector.entry.${problem}`);
  });

  const submit = () => {
    if (changed || !attempt(nameError, commandError, urlError, ...entryErrors)) return;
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
      const reply = await request({ type: "create_connector", name, ...(description !== "" && { description }), server });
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
        <div className="flex flex-col gap-4">
          {subject.kind === "new" && subject.intro && <p className="text-sm">{subject.intro}</p>}
          <ChangedElsewhere changed={changed} text={t("settings.extensions.connector.changed")} reloadLabel={t("settings.extensions.connector.reload")} onReload={reload} handoffFrom={handoffFrom} />
          <div ref={nameBox} className="grid gap-4 tablet:grid-cols-2">
            <TextInput
              label={t("settings.extensions.connector.name")}
              value={draft.name}
              onChange={(value) => change({ name: value })}
              placeholder={example("github")}
              description={t("settings.extensions.connector.nameDescription")}
              errorMessage={shown(nameError)}
              dir="ltr"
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
                dir="ltr"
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
                dir="ltr"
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
          {draft.type === "remote" && <OAuthFields draft={draft} onChange={change} />}
          <ConnectorEntries
            kind={draft.type === "local" ? "variable" : "header"}
            entries={entries}
            errors={entryErrors.map(shown)}
            onChange={setEntries}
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

type NumberedKey = "settings.extensions.connector.entry.variableTitle" | "settings.extensions.connector.entry.headerTitle" | "settings.extensions.connector.entry.removeVariable" | "settings.extensions.connector.entry.removeHeader";

/** `nameExample` and `valueExample` are literals shown as examples (`common.example`), not words. */
const ENTRY_COPY: Record<"variable" | "header", { heading: PlainMessageKey; title: NumberedKey; add: PlainMessageKey; remove: NumberedKey; empty: PlainMessageKey; nameExample: string; valueExample: string }> = {
  variable: {
    heading: "settings.extensions.connector.env",
    title: "settings.extensions.connector.entry.variableTitle",
    add: "settings.extensions.connector.entry.addVariable",
    remove: "settings.extensions.connector.entry.removeVariable",
    empty: "settings.extensions.connector.envEmpty",
    nameExample: "LOG_LEVEL",
    valueExample: "info",
  },
  header: {
    heading: "settings.extensions.connector.headers",
    title: "settings.extensions.connector.entry.headerTitle",
    add: "settings.extensions.connector.entry.addHeader",
    remove: "settings.extensions.connector.entry.removeHeader",
    empty: "settings.extensions.connector.headersEmpty",
    nameExample: "Accept",
    valueExample: "application/json",
  },
};

const KIND_LABEL: Record<ValueKind, PlainMessageKey> = {
  plain: "settings.extensions.connector.kind.plain",
  env: "settings.extensions.connector.kind.env",
  secret: "settings.extensions.connector.kind.secret",
};

/** The environment variables or request headers, each a card, with Add under them and what the kinds of value mean. When
 * a card is removed, focus on its Remove button moves to the Remove button of the card that took its place (the one before
 * it for the last), else to Add. */
function ConnectorEntries({ kind, entries, errors, onChange }: { kind: "variable" | "header"; entries: EntryDraft[]; errors: (string | undefined)[]; onChange: (entries: EntryDraft[]) => void }): React.ReactElement {
  const t = useT();
  const copy = ENTRY_COPY[kind];
  const headingId = useId();
  const removePrefix = `${useId()}-remove-`;
  const section = useRef<HTMLElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const removedAt = useRef(0);
  const handoffFrom = useHandoffAfterRemoval(() => {
    const buttons = section.current?.querySelectorAll<HTMLElement>(`[id^="${CSS.escape(removePrefix)}"]`) ?? [];
    return buttons[Math.min(removedAt.current, buttons.length - 1)] ?? addButton.current;
  });
  return (
    <section ref={section} aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 id={headingId} className="text-sm font-semibold text-foreground">{t(copy.heading)}</h3>
        <p className="text-sm text-app-muted">
          <Message id="settings.extensions.connector.kindsNote" params={{ reference: <InlineReference monospace>{"${VAR}"}</InlineReference> }} />
        </p>
      </div>
      {entries.length === 0 && <p className="text-sm text-app-muted">{t(copy.empty)}</p>}
      {entries.map((entry, index) => (
        <React.Fragment key={entry.key}>
          {handoffFrom(`#${CSS.escape(removePrefix + entry.key)}`)}
          <EntryCard
            title={t(copy.title, { number: index + 1 })}
            removeId={removePrefix + entry.key}
            removeLabel={t(copy.remove, { number: index + 1 })}
            nameExample={copy.nameExample}
            valueExample={copy.valueExample}
            entry={entry}
            error={errors[index]}
            onChange={(changed) => onChange(entries.map((held) => (held.key === entry.key ? { ...held, ...changed } : held)))}
            onRemove={() => {
              removedAt.current = index;
              onChange(entries.filter((held) => held.key !== entry.key));
            }}
          />
        </React.Fragment>
      ))}
      <div>
        <Button ref={addButton} size="sm" variant="secondary" onPress={() => onChange([...entries, blankEntry()])}>
          <Plus className="size-4" />
          {t(copy.add)}
        </Button>
      </div>
    </section>
  );
}

/** One variable or header: its name, how its value is kept, and the value. A secret the connector keeps reads as set,
 * with Replace and Clear; Replace gives a field for the new value, with Keep current to leave the stored one. */
function EntryCard({ title, removeId, removeLabel, nameExample, valueExample, entry, error, onChange, onRemove }: {
  title: string;
  removeId: string;
  removeLabel: string;
  nameExample: string;
  valueExample: string;
  entry: EntryDraft;
  error: string | undefined;
  onChange: (changed: Partial<EntryDraft>) => void;
  onRemove: () => void;
}): React.ReactElement {
  const t = useT();
  const example = (value: string) => t("common.example", { example: value });
  return (
    <FlatCard>
      <FlatCard.Header compact className="flex items-center justify-between gap-4">
        <FlatCard.Heading quiet>{title}</FlatCard.Heading>
        <Button id={removeId} iconOnly size="sm" variant="danger-soft" tooltip={removeLabel} label={removeLabel} onPress={onRemove}>
          <Trash2 className="size-4" />
        </Button>
      </FlatCard.Header>
      <div className="flex flex-col gap-4 p-4">
        <div className="grid gap-4 tablet:grid-cols-2">
          <TextInput label={t("settings.extensions.connector.entry.name")} value={entry.name} onChange={(name) => onChange({ name })} placeholder={example(nameExample)} errorMessage={error} dir="ltr" />
          <OptionSelect<ValueKind>
            label={t("settings.extensions.connector.entry.kind")}
            value={entry.kind}
            onChange={(kind) => onChange({ kind, text: kind === "secret" ? entry.text : "" })}
            options={VALUE_KINDS.map((value) => ({ value, label: t(KIND_LABEL[value]) }))}
          />
        </div>
        {entry.kind === "secret" ? (
          <SecretField
            label={t("settings.extensions.connector.entry.value")}
            valueLabel={t("settings.extensions.connector.secret.value")}
            newValueLabel={t("settings.extensions.connector.secret.newValue")}
            entry={entry}
            onChange={onChange}
          />
        ) : (
          <TextInput
            label={t("settings.extensions.connector.entry.value")}
            value={entry.text}
            onChange={(text) => onChange({ text })}
            placeholder={example(entry.kind === "env" ? "${API_TOKEN}" : valueExample)}
            dir="ltr"
          />
        )}
      </div>
    </FlatCard>
  );
}

/** A secret's value: one the connector keeps reads as set (under `label`), with Clear and Replace; Replace gives a field
 * for the new value (`newValueLabel`), with Keep current to leave the stored one. Without one kept (never stored, cleared,
 * or its entry renamed), a field for its value (`valueLabel`), which left blank makes a secret that is not set. Focus on a
 * button that goes moves to the field that takes its place (Clear, Replace) or to Replace (Keep current). */
function SecretField({ label, valueLabel, newValueLabel, entry, onChange }: {
  label: string;
  valueLabel: string;
  newValueLabel: string;
  entry: EntryDraft;
  onChange: (changed: Partial<EntryDraft>) => void;
}): React.ReactElement {
  const t = useT();
  const id = useId();
  const controlsId = `${id}-controls`;
  const keepId = `${id}-keep`;
  const replaceId = `${id}-replace`;
  const fieldBox = useRef<HTMLDivElement>(null);
  const handoffTo = useRef<"field" | "replace">("field");
  const handoffFrom = useHandoffAfterRemoval(() => (handoffTo.current === "replace" ? document.getElementById(replaceId) : fieldBox.current?.querySelector("input")));
  const held = holdsStored(entry);
  if (held && !entry.replacing) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-sm">
          {label}
          <StatusBadge variant="soft" color="success">{t("settings.extensions.connector.secret.set")}</StatusBadge>
        </span>
        {handoffFrom(`#${CSS.escape(controlsId)}`)}
        <span id={controlsId} className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            onPress={() => {
              handoffTo.current = "field";
              onChange({ stored: false, text: "" });
            }}
          >
            {t("settings.extensions.connector.secret.clear")}
          </Button>
          <Button
            id={replaceId}
            size="sm"
            variant="secondary"
            onPress={() => {
              handoffTo.current = "field";
              onChange({ replacing: true, text: "" });
            }}
          >
            {t("settings.extensions.connector.secret.replace")}
          </Button>
        </span>
      </div>
    );
  }
  return (
    <div ref={fieldBox}>
      {held && handoffFrom(`#${CSS.escape(keepId)}`)}
      <TextInput
        label={held ? newValueLabel : valueLabel}
        value={entry.text}
        onChange={(text) => onChange({ text })}
        placeholder={t(held ? "settings.extensions.connector.secret.keepsCurrent" : "settings.extensions.connector.secret.notSet")}
        type="password"
        dir="ltr"
        trailing={held ? (
          <Button
            id={keepId}
            variant="secondary"
            onPress={() => {
              handoffTo.current = "replace";
              onChange({ replacing: false, text: "" });
            }}
          >
            {t("settings.extensions.connector.secret.keep")}
          </Button>
        ) : undefined}
      />
    </div>
  );
}

/** Whether the remote server signs in with OAuth, on a switch with what that means in its state, unavailable over SSE;
 * while it is on, the optional client id its operator issued and, once one is given, that client's secret. */
function OAuthFields({ draft, onChange }: { draft: ConnectorDraft; onChange: (changed: Partial<ConnectorDraft>) => void }): React.ReactElement {
  const t = useT();
  const headingId = useId();
  const descriptionId = useId();
  const sse = draft.transport !== "streamable_http";
  const on = draft.oauth && !sse;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h3 id={headingId} className="text-sm font-semibold text-foreground">{t("settings.extensions.connector.oauth.title")}</h3>
          <p id={descriptionId} className="text-sm text-app-muted">{t(sse ? "settings.extensions.connector.oauth.sseUnavailable" : on ? "settings.extensions.connector.oauth.description.on" : "settings.extensions.connector.oauth.description.off")}</p>
        </div>
        <Switch
          label={t("settings.extensions.connector.oauth.title")}
          describedBy={descriptionId}
          selected={on}
          onSelectedChange={(oauth) => onChange({ oauth })}
          unavailable={sse ? t("settings.extensions.connector.oauth.sseUnavailable") : undefined}
        />
      </div>
      {on && (
        <>
          <TextInput
            label={t("settings.extensions.connector.oauth.clientId")}
            value={draft.clientId}
            onChange={(clientId) => onChange({ clientId })}
            placeholder={t("settings.extensions.connector.oauth.clientIdPlaceholder")}
            description={t("settings.extensions.connector.oauth.clientIdDescription")}
            dir="ltr"
          />
          {draft.clientId !== "" && (
            <SecretField
              label={t("settings.extensions.connector.oauth.clientSecret")}
              valueLabel={t("settings.extensions.connector.oauth.clientSecret")}
              newValueLabel={t("settings.extensions.connector.oauth.newClientSecret")}
              entry={draft.clientSecret}
              onChange={(changed) => onChange({ clientSecret: { ...draft.clientSecret, ...changed } })}
            />
          )}
        </>
      )}
    </section>
  );
}
