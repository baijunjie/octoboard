import { Plus, X } from "lucide-react";
import React, { useId, useRef } from "react";

import { FlushDisclosureContent } from "../../components/disclosure/FlushDisclosureContent";
import { QuietDisclosureTrigger } from "../../components/disclosure/QuietDisclosure";
import { FieldRow } from "../../components/form/FieldRow";
import { OptionSelect } from "../../components/form/OptionSelect";
import { TextInput } from "../../components/form/TextInput";
import { handFocusOff } from "../../components/focus/handFocusOff";
import { useHandoffAfterRemoval } from "../../components/focus/HandoffOnUnmount";
import { StatusBadge } from "../../components/status/StatusBadge";
import type { PlainMessageKey, Translate } from "../../i18n/catalog";
import { InlineReference } from "../../i18n/InlineReference";
import { isolate } from "../../i18n/isolate";
import { Message, useT } from "../../i18n/react";
import { Button, Disclosure, DisclosureHeading } from "../../primitives";
import type { ConnectorValue, PluginServer, PluginServerPlace } from "../../protocol";
import { knownValues } from "../../values/knownValue";
import { blankEntry, holdsStored, type EntryDraft, VALUE_KINDS, type ValueKind } from "./connectorDraft";
import { ENTRY_COPY, EntryValue, KIND_LABEL } from "./connectorFields";
import { type PluginCard, placesOf } from "./pluginServerDraft";

// The rows of the connector editors: one row for each variable the plugin names, and for each environment
// variable or header the plugin declares or the user adds.

const isKnownPlace = knownValues<PluginServerPlace>({ command: true, args: true, url: true, env: true, headers: true });

const PLACE_WORDS: Record<PluginServerPlace, PlainMessageKey> = {
  command: "settings.extensions.pluginServer.place.command",
  args: "settings.extensions.pluginServer.place.args",
  url: "settings.extensions.pluginServer.place.url",
  env: "settings.extensions.pluginServer.place.env",
  headers: "settings.extensions.pluginServer.place.headers",
};

/** How a card's value is kept: the choice a card adds to the entry's kinds, which takes the value back. */
type CardKind = ValueKind | "inherit";

/** Whether a card keeps a secret that has no value: neither a stored one nor one typed. */
export function secretUnset(card: PluginCard): boolean {
  return !card.inherit && card.entry.kind === "secret" && !holdsStored(card.entry) && card.entry.text === "";
}

/** The kinds a card's value can be kept as, `inherit` first: what it says in `inheritLabel`. */
function kindOptions(kinds: readonly ValueKind[], inheritLabel: string, t: Translate): { value: CardKind; label: string }[] {
  return [{ value: "inherit", label: inheritLabel }, ...kinds.map((value) => ({ value, label: t(KIND_LABEL[value]) }))];
}

/** `card` with its value kept as `kind`: back to what the plugin and the environment give for `inherit`, else as that kind,
 * its text cleared unless it is a secret's. */
function withKind(card: PluginCard, kind: CardKind): PluginCard {
  if (kind === "inherit") return { ...card, inherit: true };
  return { ...card, inherit: false, entry: { ...card.entry, kind, text: kind === "secret" ? card.entry.text : "" } };
}

/** The places a variable is named in, as small tags: Command, Argument, URL, Environment variable, Header. Places this build
 * does not know are left out. */
function PlaceTags({ places }: { places: readonly string[] }): React.ReactElement | null {
  const t = useT();
  const known = places.filter((place) => isKnownPlace(place));
  if (known.length === 0) return null;
  return <span className="flex min-w-0 flex-wrap gap-1">{known.map((place) => <StatusBadge key={place} overflow="wrap">{t(PLACE_WORDS[place])}</StatusBadge>)}</span>;
}

/** One row of the editor: the name, kind select, value control, and any tags, remove action or hint. */
function ValueRow({ nameField, groupLabel, remove, kind, value, hint }: {
  nameField: React.ReactNode;
  groupLabel: string;
  remove?: { id: string; label: string; onPress: () => void };
  kind: React.ReactNode;
  value: React.ReactNode;
  hint?: React.ReactNode;
}): React.ReactElement {
  return (
    <div role="group" aria-label={groupLabel} className="hairline-t flex min-w-0 flex-col gap-3 pt-4 first:border-t-0 first:pt-0">
      <FieldRow align="start" className="flex-wrap">
        <div className="w-full min-w-0 tablet:flex-[1_1_6rem]">
          {nameField}
        </div>
        <FieldRow className="w-full tablet:w-auto tablet:shrink-0">
          <div className="min-w-0 flex-1 tablet:w-48 tablet:flex-none">{kind}</div>
          <div className="w-9 shrink-0 self-end">
            {remove && (
              <Button id={remove.id} iconOnly variant="ghost" tooltip={remove.label} label={remove.label} onPress={remove.onPress}>
                <X className="size-4" />
              </Button>
            )}
          </div>
        </FieldRow>
      </FieldRow>
      {value}
      {hint}
    </div>
  );
}

/** An inherited value comes from the shell for a plugin variable and from the plugin for an entry. */
function kindAndValue({ t, card, kinds, inheritLabel, inheritValue, valueExample, onChange }: {
  t: Translate;
  card: PluginCard;
  kinds: readonly ValueKind[];
  /** Absent for a row with nothing to inherit from (one the user added): its kind select then has no such option. */
  inheritLabel: string | undefined;
  inheritValue: React.ReactNode;
  valueExample: string;
  onChange: (card: PluginCard) => void;
}): { kind: React.ReactElement; value: React.ReactNode } {
  const { entry, inherit } = card;
  return {
    kind: (
      <OptionSelect<CardKind>
        label={t("settings.extensions.connector.entry.kind")}
        value={inherit ? "inherit" : entry.kind}
        onChange={(kind) => onChange(withKind(card, kind))}
        options={inheritLabel === undefined ? kinds.map((value) => ({ value, label: t(KIND_LABEL[value]) })) : kindOptions(kinds, inheritLabel, t)}
      />
    ),
    value: inherit ? inheritValue : <EntryValue entry={entry} valueExample={valueExample} onChange={(changed: Partial<EntryDraft>) => onChange({ ...card, entry: { ...entry, ...changed } })} />,
  };
}

/** The Variables section: a line saying what they are, and a row for each variable the plugin names and each one given a
 * value that the plugin no longer names (with Remove). When a row is removed, focus on its button moves to the next row's. */
export function VariablesSection({ server, cards, missing, onChange, onRemove }: {
  server: PluginServer;
  cards: PluginCard[];
  missing: readonly string[];
  onChange: (name: string, card: PluginCard) => void;
  onRemove: (name: string) => void;
}): React.ReactElement {
  const t = useT();
  const removePrefix = `${useId()}-remove-`;
  const section = useRef<HTMLElement>(null);
  const active = cards.filter((card) => placesOf(server, card.entry.name).length > 0);
  const unused = cards.filter((card) => placesOf(server, card.entry.name).length === 0);
  // Where the removed row stood among the rows that have a Remove button, the only ones whose buttons the handoff counts.
  const removedAt = useRef(0);
  const handoffFrom = useHandoffAfterRemoval(() => {
    const buttons = section.current?.querySelectorAll<HTMLElement>(`[id^="${CSS.escape(removePrefix)}"]`) ?? [];
    return buttons[Math.min(removedAt.current, buttons.length - 1)] ?? section.current?.querySelector<HTMLElement>("button[aria-haspopup]");
  });
  const renderVariable = (card: PluginCard) => {
    const name = card.entry.name;
    const places = placesOf(server, name);
    const gone = places.length === 0;
    const onCommandLine = card.entry.kind === "secret" && !card.inherit && places.some((place) => place === "command" || place === "args" || place === "url");
    const notSet = !gone && card.inherit && missing.includes(name);
    const parts = kindAndValue({
      t,
      card,
      kinds: ["plain", "secret"],
      inheritLabel: gone ? undefined : t("settings.extensions.pluginServer.kind.environment"),
      inheritValue: null,
      valueExample: "info",
      onChange: (next) => onChange(name, next),
    });
    return (
      <React.Fragment key={card.entry.key}>
        {gone && handoffFrom(`#${CSS.escape(removePrefix + card.entry.key)}`)}
        <ValueRow
          groupLabel={name}
          nameField={
            <TextInput
              label={t("settings.extensions.pluginServer.variable.name")}
              labelHelp={gone ? undefined : <PlaceTags places={places} />}
              value={name}
              isReadOnly
              readOnlyReason={t("settings.extensions.pluginServer.fixedName")}
              onChange={() => {}}
              ltrValue
            />
          }
          remove={gone ? { id: removePrefix + card.entry.key, label: t("settings.extensions.pluginServer.variable.removeLabel", { name: isolate(name) }), onPress: () => {
            // Removing the last variable also unmounts its tab and the handoff inside it.
            if (cards.length === 1) handFocusOff(section.current, section.current?.closest('[role="dialog"]')?.querySelector('button[type="submit"]'), true);
            removedAt.current = unused.indexOf(card);
            onRemove(name);
          } } : undefined}
          kind={parts.kind}
          value={parts.value}
          hint={
            notSet ? <p className="text-xs text-(--tint-warning-fg)">{t("settings.extensions.pluginServer.variable.notSet")}</p>
              : onCommandLine ? <p className="text-xs text-app-muted">{t("settings.extensions.pluginServer.variable.secretOnCommandLine")}</p> : undefined
          }
        />
      </React.Fragment>
    );
  };
  return (
    <section ref={section} aria-label={t("settings.extensions.pluginServer.tab.variables")} className="flex flex-col gap-4">
      {active.length > 0 && (
        <p className="text-sm text-app-muted">
          <Message id="settings.extensions.pluginServer.variablesIntro" params={{ example: <InlineReference monospace>{"${NAME}"}</InlineReference> }} />
        </p>
      )}
      {active.map(renderVariable)}
      {unused.length > 0 && (
        <div data-unused-variables="">
          <Disclosure>
            <DisclosureHeading>
              <QuietDisclosureTrigger>{t("settings.extensions.pluginServer.unused")}</QuietDisclosureTrigger>
            </DisclosureHeading>
            <FlushDisclosureContent className="flex flex-col gap-4">
              <p className="text-sm text-app-muted">{t("settings.extensions.pluginServer.unusedNote")}</p>
              {unused.map(renderVariable)}
            </FlushDisclosureContent>
          </Disclosure>
        </div>
      )}
    </section>
  );
}

/** The environment variables or request headers: a row for each the plugin declares (its own value kept, or replaced)
 * and for each the user added (a name of their own, with Remove), and Add under them. When a row is removed, focus on its
 * Remove button moves to that of the card that took its place (the one before it for the last), else to Add. */
export function ConnectorEntries({ local, cards, plugins, errors, onChange, onRemove, onAdd }: {
  local: boolean;
  cards: PluginCard[];
  /** The plugin's own values, by name. */
  plugins?: Record<string, ConnectorValue>;
  errors: (string | undefined)[];
  onChange: (key: string, card: PluginCard) => void;
  onRemove: (key: string) => void;
  onAdd: (card: PluginCard) => void;
}): React.ReactElement {
  const t = useT();
  const copy = ENTRY_COPY[local ? "variable" : "header"];
  const firstAdded = cards.findIndex((card) => card.added);
  const removePrefix = `${useId()}-remove-`;
  const section = useRef<HTMLElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const removedAt = useRef(0);
  const handoffFrom = useHandoffAfterRemoval(() => {
    const buttons = section.current?.querySelectorAll<HTMLElement>(`[id^="${CSS.escape(removePrefix)}"]`) ?? [];
    return buttons[Math.min(removedAt.current, buttons.length - 1)] ?? addButton.current;
  });
  return (
    <section ref={section} aria-label={t(local ? "settings.extensions.pluginServer.tab.env" : "settings.extensions.pluginServer.tab.headers")} className="flex flex-col gap-4">
      {cards.length === 0 && <p className="text-sm text-app-muted">{t(local ? "settings.extensions.connector.envEmpty" : "settings.extensions.pluginServer.headersEmpty")}</p>}
      {cards.map((card, index) => {
        const { entry, added } = card;
        const update = (next: PluginCard) => onChange(entry.key, next);
        const unnamed = entry.name === "";
        const own = added ? undefined : plugins?.[entry.name];
        const parts = kindAndValue({
          t,
          card,
          kinds: VALUE_KINDS,
          inheritLabel: added ? undefined : t("settings.extensions.pluginServer.kind.plugin"),
          inheritValue: own && own.kind !== "secret" ? (
            <TextInput label={t("settings.extensions.connector.entry.value")} isReadOnly readOnlyReason={t("settings.extensions.pluginServer.inheritedValue")} value={own.text} onChange={() => {}} ltrValue />
          ) : undefined,
          valueExample: copy.valueExample,
          onChange: update,
        });
        return (
          <React.Fragment key={entry.key}>
            {plugins && index === firstAdded && (
              <h4 className="pt-1 text-xs font-semibold text-app-muted">{t("settings.extensions.pluginServer.added")}</h4>
            )}
            {added && handoffFrom(`#${CSS.escape(removePrefix + entry.key)}`)}
            <ValueRow
              groupLabel={unnamed ? t("settings.extensions.pluginServer.added.unnamed") : entry.name}
              nameField={
                <TextInput
                  label={t(local ? "settings.extensions.connector.entry.envName" : "settings.extensions.connector.entry.headerName")}
                  isReadOnly={!added}
                  readOnlyReason={t("settings.extensions.pluginServer.fixedName")}
                  value={entry.name}
                  onChange={(name) => update({ ...card, entry: { ...entry, name } })}
                  placeholder={added ? t("common.example", { example: copy.nameExample }) : undefined}
                  errorMessage={errors[index]}
                  ltrValue
                />
              }
              remove={added ? {
                id: removePrefix + entry.key,
                label: unnamed ? t("settings.extensions.pluginServer.added.removeUnnamed") : t("settings.extensions.pluginServer.added.remove", { name: isolate(entry.name) }),
                onPress: () => {
                  removedAt.current = index - firstAdded;
                  onRemove(entry.key);
                },
              } : undefined}
              kind={parts.kind}
              value={parts.value}
            />
          </React.Fragment>
        );
      })}
      <div>
        <Button ref={addButton} size="sm" variant="secondary" onPress={() => onAdd({ entry: blankEntry(), inherit: false, added: true })}>
          <Plus className="size-4" />
          {t(local ? "settings.extensions.pluginServer.added.addVariable" : "settings.extensions.pluginServer.added.addHeader")}
        </Button>
      </div>
    </section>
  );
}
