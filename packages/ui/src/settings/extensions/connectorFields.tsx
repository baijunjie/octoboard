import { X } from "lucide-react";
import React, { useId, useRef } from "react";

import { TextInput } from "../../components/form/TextInput";
import { useHandoffAfterRemoval } from "../../components/focus/HandoffOnUnmount";
import { StatusBadge } from "../../components/status/StatusBadge";
import type { PlainMessageKey } from "../../i18n/catalog";
import { InlineReference } from "../../i18n/InlineReference";
import { Message, useT } from "../../i18n/react";
import { HelpTip } from "../../components/hint/HelpTip";
import { Button, Switch } from "../../primitives";
import { type EntryDraft, holdsStored, type OAuthDraft, VALUE_KINDS, type ValueKind } from "./connectorDraft";

/** `nameExample`, `valueExample` and `referenceExample` (a value written as a variable reference) are literals shown as
 * examples, not words. */
export const ENTRY_COPY: Record<"variable" | "header", { nameExample: string; valueExample: string; referenceExample: string }> = {
  variable: {
    nameExample: "LOG_LEVEL",
    valueExample: "info",
    referenceExample: "${LOG_LEVEL}",
  },
  header: {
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

/** The shared help for values, with an optional explanation of the source they inherit from. */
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
    <p className="text-app-muted">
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
export function EntryValue({ entry, valueExample, onChange }: {
  entry: EntryDraft;
  valueExample: string;
  onChange: (changed: Partial<EntryDraft>) => void;
}): React.ReactElement {
  const t = useT();
  if (entry.kind === "secret") {
    return (
      <SecretField
        label={t("settings.extensions.connector.entry.value")}
        valueLabel={t("settings.extensions.connector.secret.value")}
        newValueLabel={t("settings.extensions.connector.secret.newValue")}
        entry={entry}
        onChange={onChange}
      />
    );
  }
  return (
    <TextInput
      label={t("settings.extensions.connector.entry.value")}
      value={entry.text}
      onChange={(text) => onChange({ text })}
      placeholder={t("common.example", { example: entry.kind === "env" ? "${API_TOKEN}" : valueExample })}
      ltrValue
    />
  );
}

/** A secret's value: one the connector keeps reads as set (under `label`), with Clear and Replace; Replace gives a field
 * for the new value (`newValueLabel`), with an icon-only Cancel replacing (X) to leave the stored one. Without one kept (never stored, cleared,
 * or its entry renamed), a field for its value (`valueLabel`), which left blank makes a secret that is not set. Focus on a
 * button that goes moves to the field that takes its place (Clear, Replace) or to Replace (Cancel replacing). */
export function SecretField({ label, valueLabel, newValueLabel, entry, onChange }: {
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
        ltrValue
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
export function OAuthFields({ draft, unavailable, onDescription, autoDetect, help, notice, onChange }: {
  draft: OAuthDraft;
  unavailable: string | undefined;
  onDescription: PlainMessageKey;
  autoDetect?: boolean;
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
              <p>{t(on ? onDescription : autoDetect ? "settings.extensions.connector.oauth.description.auto" : "settings.extensions.connector.oauth.description.off")}</p>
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
            ltrValue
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
