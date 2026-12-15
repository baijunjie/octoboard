import { Plus, X } from "lucide-react";
import React, { useId, useRef } from "react";

import { FieldRow } from "../../components/form/FieldRow";
import { OptionSelect } from "../../components/form/OptionSelect";
import { TextInput } from "../../components/form/TextInput";
import { useHandoffAfterRemoval } from "../../components/focus/HandoffOnUnmount";
import { StatusBadge } from "../../components/status/StatusBadge";
import type { PlainMessageKey, Translate } from "../../i18n/catalog";
import { isolate } from "../../i18n/isolate";
import { useT } from "../../i18n/react";
import { Button } from "../../primitives";
import type { ConnectorValue, PluginServer, PluginServerPlace } from "../../protocol";
import { knownValues } from "../../values/knownValue";
import { blankEntry, type EntryDraft, type ValueKind } from "./connectorDraft";
import { ENTRY_COPY, EntryValue, KIND_LABEL } from "./connectorFields";
import { MarkedReferences } from "./pluginServerDefinition";
import { type PluginCard, placesOf } from "./pluginServerDraft";

// The rows of the plugin server editor's panels: one row for each variable the plugin names, and for each environment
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
  return !card.inherit && card.entry.kind === "secret" && !card.entry.stored && card.entry.text === "";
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
  return <>{known.map((place) => <StatusBadge key={place}>{t(PLACE_WORDS[place])}</StatusBadge>)}</>;
}

/** One row of the editor: the name, kind select, value control, and any tags, remove action or hint. */
function ValueRow({ name, nameField, groupLabel, tags, remove, kind, value, hint }: {
  /** The fixed name of a row the plugin declares; a row the user added has `nameField` instead, an editable one, and the
   * `groupLabel` that names the row. */
  name?: string;
  nameField?: React.ReactNode;
  groupLabel?: string;
  tags?: React.ReactNode;
  remove?: { id: string; label: string; onPress: () => void };
  kind: React.ReactNode;
  value: React.ReactNode;
  hint?: React.ReactNode;
}): React.ReactElement {
  const nameId = useId();
  const removeButton = remove && (
    <Button id={remove.id} iconOnly size={nameField ? undefined : "xs"} variant="ghost" tooltip={remove.label} label={remove.label} onPress={remove.onPress}>
      <X className="size-4" />
    </Button>
  );
  return (
    <div role="group" aria-labelledby={groupLabel === undefined ? nameId : undefined} aria-label={groupLabel} className="hairline-t flex flex-col gap-1 pt-2 first:border-t-0 first:pt-0">
      {nameField ? (
        <div className="flex min-w-0 flex-col gap-(--field-row-gap)">
          <FieldRow align="start" className="flex-wrap">
            <div className="w-full min-w-0 tablet:flex-[1_1_6rem]">{nameField}</div>
            <FieldRow className="w-full tablet:w-auto tablet:shrink-0">
              <div className="min-w-0 flex-1 tablet:w-48 tablet:flex-none">{kind}</div>
              {removeButton}
            </FieldRow>
          </FieldRow>
          {value}
        </div>
      ) : (
        // Give the value its own line when it cannot fit its controls beside the name and kind.
        <div className="flex flex-wrap items-start gap-(--field-row-gap)">
          <div className="flex min-w-0 flex-[1_1_6rem] flex-wrap items-center gap-1.5 pt-1.5">
            <span id={nameId} dir="ltr" className="font-mono text-sm font-medium [overflow-wrap:anywhere]">{name}</span>
            {tags}
            {removeButton}
          </div>
          <div className="w-full tablet:w-48 tablet:shrink-0">{kind}</div>
          <div className="min-w-0 flex-[2_1_16rem]">{value}</div>
        </div>
      )}
      {hint}
    </div>
  );
}

/** A function, not a component, called by the rows: it holds no hook. A row's kind select (`inherit` first, as
 * `inheritLabel` words it) and its value control: nothing but `inheritValue` while the row is left to what gives it its
 * value, else the field of the kind (a secret's Set, Clear and Replace, or text). Both name themselves by `name`, or by
 * the row's own group where it has none yet (a row the user has not named). */
function kindAndValue({ t, name, card, kinds, inheritLabel, inheritValue, valueExample, onChange }: {
  t: Translate;
  /** The row's name; absent for a row the user added and has not named, whose controls the row's group names. */
  name: string | undefined;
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
        hideLabel
        label={name === undefined ? t("settings.extensions.connector.entry.kind") : t("settings.extensions.pluginServer.variable.kindLabel", { name: isolate(name) })}
        value={inherit ? "inherit" : entry.kind}
        onChange={(kind) => onChange(withKind(card, kind))}
        options={inheritLabel === undefined ? kinds.map((value) => ({ value, label: t(KIND_LABEL[value]) })) : kindOptions(kinds, inheritLabel, t)}
      />
    ),
    value: inherit ? inheritValue : <EntryValue entry={entry} valueExample={valueExample} names={{ name }} onChange={(changed: Partial<EntryDraft>) => onChange({ ...card, entry: { ...entry, ...changed } })} />,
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
  // Where the removed row stood among the rows that have a Remove button, the only ones whose buttons the handoff counts.
  const removedAt = useRef(0);
  const handoffFrom = useHandoffAfterRemoval(() => {
    const buttons = section.current?.querySelectorAll<HTMLElement>(`[id^="${CSS.escape(removePrefix)}"]`) ?? [];
    return buttons[Math.min(removedAt.current, buttons.length - 1)] ?? section.current?.querySelector<HTMLElement>("select, button");
  });
  return (
    <section ref={section} aria-label={t("settings.extensions.pluginServer.variables")} className="flex flex-col gap-2">
      {cards.map((card) => {
        const name = card.entry.name;
        const places = placesOf(server, name);
        const gone = places.length === 0;
        const removable = cards.filter((held) => placesOf(server, held.entry.name).length === 0);
        const onCommandLine = card.entry.kind === "secret" && !card.inherit && places.some((place) => place === "command" || place === "args" || place === "url");
        const notSet = !gone && card.inherit && missing.includes(name);
        const parts = kindAndValue({
          t,
          name,
          card,
          kinds: ["plain", "secret"],
          inheritLabel: t("settings.extensions.pluginServer.kind.environment"),
          inheritValue: <p className="pt-1.5 text-sm text-app-muted">{t("settings.extensions.pluginServer.variable.readFromShell")}</p>,
          valueExample: "info",
          onChange: (next) => onChange(name, next),
        });
        return (
          <React.Fragment key={card.entry.key}>
            {gone && handoffFrom(`#${CSS.escape(removePrefix + card.entry.key)}`)}
            <ValueRow
              name={name}
              tags={gone ? undefined : <PlaceTags places={places} />}
              remove={gone ? { id: removePrefix + card.entry.key, label: t("settings.extensions.pluginServer.variable.removeLabel", { name: isolate(name) }), onPress: () => { removedAt.current = removable.indexOf(card); onRemove(name); } } : undefined}
              kind={parts.kind}
              value={parts.value}
              hint={
                gone ? <p className="text-xs text-app-muted">{t("settings.extensions.pluginServer.variable.gone")}</p>
                  : notSet ? <p className="text-xs text-(--tint-warning-fg)">{t("settings.extensions.pluginServer.variable.notSet")}</p>
                    : onCommandLine ? <p className="text-xs text-app-muted">{t("settings.extensions.pluginServer.variable.secretOnCommandLine")}</p> : undefined
              }
            />
          </React.Fragment>
        );
      })}
    </section>
  );
}

/** The environment variables or request headers: a note, a card for each the plugin declares (its own value kept, or replaced)
 * and for each the user added (a name of their own, with Remove), and Add under them. When a card is removed, focus on its
 * Remove button moves to that of the card that took its place (the one before it for the last), else to Add. */
export function PluginEntries({ local, cards, plugins, errors, onChange, onRemove, onAdd }: {
  local: boolean;
  cards: PluginCard[];
  /** The plugin's own values, by name. */
  plugins: Record<string, ConnectorValue>;
  errors: (string | undefined)[];
  onChange: (key: string, card: PluginCard) => void;
  onRemove: (key: string) => void;
  onAdd: (card: PluginCard) => void;
}): React.ReactElement {
  const t = useT();
  const copy = ENTRY_COPY[local ? "variable" : "header"];
  const removePrefix = `${useId()}-remove-`;
  const section = useRef<HTMLElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const removedAt = useRef(0);
  const handoffFrom = useHandoffAfterRemoval(() => {
    const buttons = section.current?.querySelectorAll<HTMLElement>(`[id^="${CSS.escape(removePrefix)}"]`) ?? [];
    return buttons[Math.min(removedAt.current, buttons.length - 1)] ?? addButton.current;
  });
  return (
    <section ref={section} aria-label={t(local ? "settings.extensions.pluginServer.tab.env" : "settings.extensions.pluginServer.tab.headers")} className="flex flex-col gap-2">
      {cards.length === 0 && <p className="text-sm text-app-muted">{t(local ? copy.empty : "settings.extensions.pluginServer.headersEmpty")}</p>}
      {cards.map((card) => {
        if (card.added) return null;
        const { entry } = card;
        const update = (next: PluginCard) => onChange(entry.key, next);
        const own = plugins[entry.name];
        const parts = kindAndValue({
          t,
          name: entry.name,
          card,
          kinds: ["plain", "env", "secret"],
          inheritLabel: t("settings.extensions.pluginServer.kind.plugin"),
          inheritValue: own && own.kind !== "secret" ? <PluginValue text={own.text} /> : undefined,
          valueExample: copy.valueExample,
          onChange: update,
        });
        return <ValueRow key={entry.key} name={entry.name} kind={parts.kind} value={parts.value} />;
      })}
      {cards.some((card) => card.added) && (
        <h4 className="pt-1 text-xs font-semibold text-app-muted">{t("settings.extensions.pluginServer.added")}</h4>
      )}
      {cards.map((card, index) => {
        if (!card.added) return null;
        const { entry } = card;
        const update = (next: PluginCard) => onChange(entry.key, next);
        const unnamed = entry.name === "";
        const parts = kindAndValue({
          t,
          name: unnamed ? undefined : entry.name,
          card,
          kinds: ["plain", "env", "secret"],
          inheritLabel: undefined,
          inheritValue: undefined,
          valueExample: copy.valueExample,
          onChange: update,
        });
        return (
          <React.Fragment key={entry.key}>
            {handoffFrom(`#${CSS.escape(removePrefix + entry.key)}`)}
            <ValueRow
              groupLabel={unnamed ? t("settings.extensions.pluginServer.added.unnamed") : entry.name}
              nameField={
                <TextInput
                  label={t("settings.extensions.pluginServer.added.nameLabel")}
                  hideLabel
                  value={entry.name}
                  onChange={(name) => update({ ...card, entry: { ...entry, name } })}
                  placeholder={t("common.example", { example: copy.nameExample })}
                  errorMessage={errors[index]}
                  ltrValue
                />
              }
              remove={{
                id: removePrefix + entry.key,
                label: unnamed ? t("settings.extensions.pluginServer.added.removeUnnamed") : t("settings.extensions.pluginServer.added.remove", { name: isolate(entry.name) }),
                onPress: () => {
                  removedAt.current = cards.filter((held) => held.added).indexOf(card);
                  onRemove(entry.key);
                },
              }}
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

/** What the plugin itself gives an entry, shown read only. */
function PluginValue({ text }: { text: string }): React.ReactElement {
  const t = useT();
  return (
    <p className="pt-1.5 text-sm">
      <span className="text-app-muted">{t("settings.extensions.pluginServer.entry.pluginValue")}</span>
      {" "}
      <span dir="ltr" className="font-mono [overflow-wrap:anywhere]"><MarkedReferences text={text} /></span>
    </p>
  );
}
