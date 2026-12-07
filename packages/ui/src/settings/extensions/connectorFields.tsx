import { Plus, Trash2, X } from "lucide-react";
import React, { useId, useRef } from "react";

import { FlatCard } from "../../components/card/FlatCard";
import { OptionSelect } from "../../components/form/OptionSelect";
import { TextInput } from "../../components/form/TextInput";
import { useHandoffAfterRemoval } from "../../components/focus/HandoffOnUnmount";
import { StatusBadge } from "../../components/status/StatusBadge";
import type { PlainMessageKey } from "../../i18n/catalog";
import { InlineReference } from "../../i18n/InlineReference";
import { isolate } from "../../i18n/isolate";
import { Message, useT } from "../../i18n/react";
import { HelpTip } from "../../components/hint/HelpTip";
import { Button, Switch } from "../../primitives";
import { blankEntry, type EntryDraft, holdsStored, type OAuthDraft, VALUE_KINDS, type ValueKind } from "./connectorDraft";

// The fields the connector editor and the plugin server editor share: a list of environment variables or request headers
// as cards, one entry's value kept as plain text, a variable reference or a secret, and the OAuth switch with its client.

type NumberedKey = "settings.extensions.connector.entry.variableTitle" | "settings.extensions.connector.entry.headerTitle" | "settings.extensions.connector.entry.removeVariable" | "settings.extensions.connector.entry.removeHeader";

/** `nameExample`, `valueExample` and `referenceExample` (a value written as a variable reference) are literals shown as
 * examples, not words. */
export const ENTRY_COPY: Record<"variable" | "header", { heading: PlainMessageKey; title: NumberedKey; add: PlainMessageKey; remove: NumberedKey; empty: PlainMessageKey; nameExample: string; valueExample: string; referenceExample: string }> = {
  variable: {
    heading: "settings.extensions.connector.env",
    title: "settings.extensions.connector.entry.variableTitle",
    add: "settings.extensions.connector.entry.addVariable",
    remove: "settings.extensions.connector.entry.removeVariable",
    empty: "settings.extensions.connector.envEmpty",
    nameExample: "LOG_LEVEL",
    valueExample: "info",
    referenceExample: "${LOG_LEVEL}",
  },
  header: {
    heading: "settings.extensions.connector.headers",
    title: "settings.extensions.connector.entry.headerTitle",
    add: "settings.extensions.connector.entry.addHeader",
    remove: "settings.extensions.connector.entry.removeHeader",
    empty: "settings.extensions.connector.headersEmpty",
    nameExample: "Accept",
    valueExample: "application/json",
    referenceExample: "Bearer ${API_TOKEN}",
  },
};

export const KIND_LABEL: Record<ValueKind, PlainMessageKey> = {
  plain: "settings.extensions.connector.kind.plain",
  env: "settings.extensions.connector.kind.env",
  secret: "settings.extensions.connector.kind.secret",
};

/** The environment variables or request headers, each a card, with Add under them and what the kinds of value mean; `note` is
 * a line above the cards. When
 * a card is removed, focus on its Remove button moves to the Remove button of the card that took its place (the one before
 * it for the last), else to Add. */
export function ConnectorEntries({ kind, entries, errors, note, onChange }: { kind: "variable" | "header"; entries: EntryDraft[]; errors: (string | undefined)[]; note?: React.ReactNode; onChange: (entries: EntryDraft[]) => void }): React.ReactElement {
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
      <div className="flex items-center gap-1">
        <h3 id={headingId} className="text-sm font-semibold text-foreground">{t(copy.heading)}</h3>
        <ValuesHelp kind={kind} />
      </div>
      {note}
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

/** The frame of one card of entries: `title`, with a Remove button where `remove` is given, over its fields (`children`). */
function EntryCardFrame({ title, remove, children }: { title: React.ReactNode; remove?: { id: string; label: string; onPress: () => void }; children: React.ReactNode }): React.ReactElement {
  return (
    <FlatCard>
      <FlatCard.Header compact className="flex items-center justify-between gap-4">
        <FlatCard.Heading quiet>{title}</FlatCard.Heading>
        {remove && (
          <Button id={remove.id} iconOnly size="sm" variant="danger-soft" tooltip={remove.label} label={remove.label} onPress={remove.onPress}>
            <Trash2 className="size-4" />
          </Button>
        )}
      </FlatCard.Header>
      <div className="flex flex-col gap-4 p-4">{children}</div>
    </FlatCard>
  );
}

/** The "?" beside a section of values: what the kinds of value mean, with the examples of the section's own entries
 * (`kind`: environment variables or request headers), then, for headers, that a value is sent as typed. */
function ValuesHelp({ kind }: { kind: "variable" | "header" }): React.ReactElement {
  const t = useT();
  return (
    <HelpTip label={t("settings.extensions.connector.valuesHelpLabel")}>
      <ValuesHelpBody kind={kind} />
    </HelpTip>
  );
}

/** What the "?" of a section of values says (see `ValuesHelp`), for a "?" that sits elsewhere: `before` is more text for
 * the top of the explanation, `kinds` the kinds of value that are explained (a Variables row has no variable reference). */
export function ValuesHelpBody({ kind, before, kinds = VALUE_KINDS }: { kind: "variable" | "header"; before?: React.ReactNode; kinds?: readonly ValueKind[] }): React.ReactElement {
  const t = useT();
  const copy = ENTRY_COPY[kind];
  return (
    <div className="flex max-w-80 flex-col gap-2">
      {before}
      {kind === "header" && (
        <p>
          <Message
            id="settings.extensions.connector.headersNote"
            params={{ example: <InlineReference monospace>{"Bearer <token>"}</InlineReference>, header: <InlineReference monospace>Authorization</InlineReference> }}
          />
        </p>
      )}
      {kinds.map((value) => (
        <div key={value}>
          <p className="font-medium">{t(KIND_LABEL[value])}</p>
          <KindNote kind={value} referenceExample={copy.referenceExample} />
        </div>
      ))}
    </div>
  );
}

/** The line that says when to pick the kind of value `kind`; `referenceExample` is a literal shown as the example of a
 * reference. */
function KindNote({ kind, referenceExample }: { kind: ValueKind; referenceExample: string }): React.ReactElement {
  const t = useT();
  return (
    <p className="text-sm text-app-muted">
      {kind === "env" ? (
        <Message
          id="settings.extensions.connector.kind.env.description"
          params={{
            reference: <InlineReference monospace>{"${NAME}"}</InlineReference>,
            example: <InlineReference monospace>{referenceExample}</InlineReference>,
          }}
        />
      ) : (
        t(`settings.extensions.connector.kind.${kind}.description`)
      )}
    </p>
  );
}

/** The value of an entry: a secret's field (see `SecretField`), else a text field for the plain text or the reference, with
 * `valueExample` as the plain text's example. */
export function EntryValue({ entry, valueExample, names, onChange }: {
  entry: EntryDraft;
  valueExample: string;
  /** For a row that shows no label of its own: the fields draw none, and are named for the entry they belong to (`name`: the
   * value, a secret's value and its replacement), or by the row's group where it has no name yet. Without it the fields
   * carry their own visible labels. */
  names?: { name: string | undefined };
  onChange: (changed: Partial<EntryDraft>) => void;
}): React.ReactElement {
  const t = useT();
  const compact = names !== undefined;
  const named = names?.name === undefined ? undefined : isolate(names.name);
  const valueLabel = named ? t("settings.extensions.pluginServer.variable.valueLabel", { name: named }) : t("settings.extensions.connector.entry.value");
  if (entry.kind === "secret") {
    return (
      <SecretField
        label={valueLabel}
        valueLabel={named ? t("settings.extensions.pluginServer.variable.secretValueLabel", { name: named }) : t("settings.extensions.connector.secret.value")}
        newValueLabel={named ? t("settings.extensions.pluginServer.variable.secretNewValueLabel", { name: named }) : t("settings.extensions.connector.secret.newValue")}
        compact={compact}
        entry={entry}
        onChange={onChange}
      />
    );
  }
  return (
    <TextInput
      label={valueLabel}
      labelContent={compact ? <span /> : undefined}
      value={entry.text}
      onChange={(text) => onChange({ text })}
      placeholder={t("common.example", { example: entry.kind === "env" ? "${API_TOKEN}" : valueExample })}
      dir="ltr"
    />
  );
}

/** One variable or header: its name, how its value is kept, and the value. A secret the connector keeps reads as set,
 * with Replace and Clear; Replace gives a field for the new value, with Cancel replacing to leave the stored one. */
export function EntryCard({ title, removeId, removeLabel, nameExample, valueExample, entry, error, onChange, onRemove }: {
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
    <EntryCardFrame title={title} remove={{ id: removeId, label: removeLabel, onPress: onRemove }}>
      <div className="grid gap-4 tablet:grid-cols-2">
        <TextInput label={t("settings.extensions.connector.entry.name")} value={entry.name} onChange={(name) => onChange({ name })} placeholder={example(nameExample)} errorMessage={error} dir="ltr" />
        <OptionSelect<ValueKind>
          label={t("settings.extensions.connector.entry.kind")}
          value={entry.kind}
          onChange={(kind) => onChange({ kind, text: kind === "secret" ? entry.text : "" })}
          options={VALUE_KINDS.map((value) => ({ value, label: t(KIND_LABEL[value]) }))}
        />
      </div>
      <EntryValue entry={entry} valueExample={valueExample} onChange={onChange} />
    </EntryCardFrame>
  );
}

/** A secret's value: one the connector keeps reads as set (under `label`), with Clear and Replace; Replace gives a field
 * for the new value (`newValueLabel`), with an icon-only Cancel replacing (X) to leave the stored one. Without one kept (never stored, cleared,
 * or its entry renamed), a field for its value (`valueLabel`), which left blank makes a secret that is not set. Focus on a
 * button that goes moves to the field that takes its place (Clear, Replace) or to Replace (Cancel replacing). */
export function SecretField({ label, valueLabel, newValueLabel, compact = false, entry, onChange }: {
  label: string;
  valueLabel: string;
  newValueLabel: string;
  /** For a row that names its fields by what is around them: no label is drawn, the labels only name the controls. */
  compact?: boolean;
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
          {compact ? <span className="sr-only">{label}</span> : label}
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
        labelContent={compact ? <span /> : undefined}
        value={entry.text}
        onChange={(text) => onChange({ text })}
        placeholder={t(held ? "settings.extensions.connector.secret.keepsCurrent" : "settings.extensions.connector.secret.notSet")}
        type="password"
        dir="ltr"
        trailing={held ? (
          <Button
            id={keepId}
            iconOnly
            variant="secondary"
            label={t("settings.extensions.connector.secret.keep")}
            tooltip={t("settings.extensions.connector.secret.keep")}
            onPress={() => {
              handoffTo.current = "replace";
              onChange({ replacing: false, text: "" });
            }}
          >
            <X className="size-4" />
          </Button>
        ) : undefined}
      />
    </div>
  );
}

/** Whether the remote server signs in with OAuth, on a switch beside its title and a "?" that says what each state means;
 * while it is on, the optional client id its operator issued and, once one is given, that client's secret. The switch is
 * unavailable with `unavailable` as the reason (an SSE server, say), said once, in the line under it; `onDescription` words what turning it
 * on does. `help` is more for the "?" and `notice` a short line that stands under the title where something blocks the
 * sign-in. */
export function OAuthFields({ draft, unavailable, onDescription, help, notice, onChange }: {
  draft: OAuthDraft;
  unavailable: string | undefined;
  onDescription: PlainMessageKey;
  help?: React.ReactNode;
  notice?: React.ReactNode;
  onChange: (changed: Partial<OAuthDraft>) => void;
}): React.ReactElement {
  const t = useT();
  const headingId = useId();
  const descriptionId = useId();
  const available = unavailable === undefined;
  const on = draft.oauth && available;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-1">
          <h3 id={headingId} className="text-sm font-semibold text-foreground">{t("settings.extensions.connector.oauth.title")}</h3>
          <HelpTip label={t("settings.extensions.connector.oauth.helpLabel")}>
            <div className="flex max-w-80 flex-col gap-2">
              <p>{t(on ? onDescription : "settings.extensions.connector.oauth.description.off")}</p>
              {available && (
                <p>
                  <Message
                    id="settings.extensions.connector.oauth.tokenNote"
                    params={{ header: <InlineReference monospace>Authorization</InlineReference>, secret: <InlineReference>{t(KIND_LABEL.secret)}</InlineReference> }}
                  />
                </p>
              )}
              {help}
              {on && <p>{t("settings.extensions.connector.oauth.clientIdDescription")}</p>}
            </div>
          </HelpTip>
        </div>
        <Switch
          label={t("settings.extensions.connector.oauth.title")}
          describedBy={available ? undefined : descriptionId}
          selected={on}
          onSelectedChange={(oauth) => onChange({ oauth })}
          // Approved exception (the user's decision): the reason stands once, in the line under the switch, which is an
          // actionable state, and not again as the switch's own tooltip or in the "?"; `true` is unavailable with no reason.
          unavailable={available ? undefined : true}
        />
      </div>
      {!available && <p id={descriptionId} className="text-sm text-app-muted">{unavailable}</p>}
      {available && notice && <div className="flex flex-col gap-1 text-sm text-app-muted">{notice}</div>}
      {on && (
        <>
          <TextInput
            label={t("settings.extensions.connector.oauth.clientId")}
            value={draft.clientId}
            onChange={(clientId) => onChange({ clientId })}
            placeholder={t("settings.extensions.connector.oauth.clientIdPlaceholder")}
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
