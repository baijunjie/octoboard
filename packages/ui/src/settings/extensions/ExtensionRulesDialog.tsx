import { Plus, Trash2 } from "lucide-react";
import React, { useId, useRef, useState } from "react";

import { listedAgents, servedAgents } from "../../agents/agents";
import { providerLabel } from "../../agents/providers";
import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { FlatCard } from "../../components/card/FlatCard";
import { Dialog } from "../../components/dialog/Dialog";
import { useDialogAction, useSubmitValidation } from "../../components/dialog/dialogHooks";
import { ChangedElsewhere } from "../../components/dialog/ChangedElsewhere";
import { useHandoffAfterRemoval } from "../../components/focus/HandoffOnUnmount";
import { LabelledGroup } from "../../components/form/LabelledGroup";
import { OptionSelect } from "../../components/form/OptionSelect";
import { MarkLineBox } from "../../components/status/MarkLineBox";
import type { CodedError } from "../../errors/codedError";
import { InlineReference } from "../../i18n/InlineReference";
import { Message, useT } from "../../i18n/react";
import type { Agent, ExtensionPackage, ExtensionRule, ExtensionSessionKinds } from "../../protocol";
import { Button, Checkbox, Spinner } from "../../primitives";
import { useDaemon, useDaemonStore, useProviders } from "../../store";
import { SESSION_KINDS, sessionKindWords } from "./extensionWords";
import { usePackageRules } from "./usePackageRules";

/** A rule as the dialog edits it. `key` names it for React (the rule's index among those the dialog opened with, then a
 * number the dialog counts up from past them); `chosenConsoles` is kept while `consoles` says every console, and
 * `chosen` while `agents` says every agent, so switching back and forth does not lose the choice. */
interface DraftRule {
  key: number;
  consoles: "every" | "chosen";
  chosenConsoles: string[];
  kinds: ExtensionSessionKinds;
  agents: "every" | "chosen";
  chosen: Agent[];
}

function draftOf(rule: ExtensionRule, key: number): DraftRule {
  const kinds: ExtensionSessionKinds = rule.session_kinds === "console" ? "console" : rule.session_kinds === "project" ? "project" : "both";
  return {
    key,
    consoles: rule.console_ids === undefined ? "every" : "chosen",
    chosenConsoles: [...(rule.console_ids ?? [])],
    kinds,
    agents: rule.agents === undefined ? "every" : "chosen",
    chosen: [...(rule.agents ?? [])],
  };
}

function ruleOf(draft: DraftRule): ExtensionRule {
  return {
    ...(draft.consoles === "chosen" && { console_ids: draft.chosenConsoles }),
    session_kinds: draft.kinds,
    ...(draft.agents === "chosen" && { agents: draft.chosen }),
  };
}

/** Edits a package's assignment rules: each matches sessions by console (every console, or those chosen), by kind (console
 * sessions, project sessions, or both) and by agent (every agent, or those chosen); a session is given the package when
 * any rule matches it, and with none the package reaches no session. Saving replaces the package's rules at once; what
 * it changes reaches new and restarted sessions only, which the dialog says. A rule naming no console or no agent is
 * held at the save with a message under its consoles or agents, and a rule naming a console that has gone keeps it,
 * offered as gone, until it is unticked. The rules are read
 * through `usePackageRules`: the dialog says while they are being read, or that they could not be (with Try again), and
 * Save waits until they are known, since saving over rules never read would replace them with none. Until the first
 * edit the dialog follows what the daemon broadcasts of them. Each edit keeps the revision the rules were at; Save sends
 * it as `base_revision`, so rules changed elsewhere meanwhile are never replaced unseen: the dialog keeps the edits, says
 * so, holds Save and offers Reload, which drops the edits for the current rules. The limit on rules is the daemon's
 * `max_rules`. */
export function ExtensionRulesDialog({ pkg, onClose }: { pkg: ExtensionPackage; onClose: () => void }): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const consoles = useDaemonStore((s) => s.consoles);
  const providers = useProviders();
  const added = useDaemonStore((s) => s.settings.added_agents);
  const held = usePackageRules(pkg.id);
  const known = held.status === "ready" ? held : undefined;
  // The drafts are the rules as held until the first edit, which starts from them and keeps the revision they were at.
  const [edited, setEdited] = useState<{ drafts: DraftRule[]; revision: number }>();
  const [refused, setRefused] = useState(false);
  const drafts = edited?.drafts ?? (known?.rules ?? []).map((rule, index) => draftOf(rule, index));
  const { busy, run } = useDialogAction(pkg.id, t("settings.extensions.rules.saveFailedTitle"));
  // The rules changed elsewhere since the edits began, as a broadcast says or the daemon refused the save for. While the
  // save is out the revision's move is this save's own broadcast, which may come before its reply; a change elsewhere
  // then is caught by the daemon's refusal.
  const changed = refused || (!busy && edited !== undefined && known !== undefined && known.revision !== edited.revision);
  const edit = (next: DraftRule[]) => known && setEdited({ drafts: next, revision: edited?.revision ?? known.revision });
  // Reload and a successful Try again remove the button focus was on: focus goes to the first rule's first field (its
  // console), or to Add rule when there are none (not to Remove, which a stray Enter would press).
  const listRef = useRef<HTMLDivElement>(null);
  const handoffFrom = useHandoffAfterRemoval(() => listRef.current?.querySelector<HTMLElement>("[data-first-field] button") ?? listRef.current?.querySelector<HTMLElement>("button"));
  const reload = () => {
    setEdited(undefined);
    setRefused(false);
  };
  const nextKey = useRef(0);
  const newKey = () => {
    nextKey.current = Math.max(nextKey.current, known?.rules.length ?? 0);
    return nextKey.current++;
  };
  const { shown, attempt } = useSubmitValidation();
  const listed = listedAgents(added, servedAgents(providers));
  const noAgentError = (draft: DraftRule) => (draft.agents === "chosen" && draft.chosen.length === 0 ? t("settings.extensions.rules.agentsRequired") : undefined);
  const noConsoleError = (draft: DraftRule) => (draft.consoles === "chosen" && draft.chosenConsoles.length === 0 ? t("settings.extensions.rules.consolesRequired") : undefined);

  const change = (key: number, part: Partial<DraftRule>) => edit(drafts.map((draft) => (draft.key === key ? { ...draft, ...part } : draft)));
  const submit = () => {
    if (known === undefined || changed) return;
    if (!attempt(...drafts.flatMap((draft) => [noConsoleError(draft), noAgentError(draft)]))) return;
    const body = { type: "set_extension_rules", extension: pkg.id, rules: drafts.map(ruleOf), base_revision: edited?.revision ?? known.revision } as const;
    void run(async () => {
      // The edits stay when the rules changed meanwhile; the dialog says so and offers to reload them.
      const saved = await request(body).then(
        () => true,
        (error: unknown) => {
          if ((error as Partial<CodedError>).code !== "extension_rules_changed") throw error;
          return false;
        },
      );
      if (!saved) {
        setRefused(true);
        return;
      }
      onClose();
    });
  };

  return (
    <Dialog title={t(pkg.kind === "plugin" ? "settings.extensions.rules.title.plugin" : pkg.kind === "connector" ? "settings.extensions.rules.title.connector" : "settings.extensions.rules.title.skill")} onClose={onClose} submitLabel={t("common.save")} submitDisabled={known === undefined || changed} busy={busy} onSubmit={submit} size="lg">
      <div className="flex flex-col gap-4">
        <p className="text-sm">
          <Message id="settings.extensions.rules.intro" params={{ name: <InlineReference dir="auto" wrap>{pkg.name}</InlineReference> }} />
        </p>
        <p className="text-sm text-app-muted">{t("settings.extensions.rules.reachNote")}</p>
        {/* A state inside the dialog's text, not a pane's: it starts where the text above does. */}
        {held.status === "loading" && (
          <div aria-hidden="true" className="flex items-start gap-2 text-sm text-app-muted">
            <MarkLineBox size="text-sm"><Spinner size="sm" /></MarkLineBox>
            {t("settings.extensions.rules.loading")}
          </div>
        )}
        <StatusAnnouncer text={held.status === "loading" ? t("settings.extensions.rules.loading") : undefined} />
        <StatusAnnouncer role="alert" text={held.status === "failed" && !held.retrying ? t("settings.extensions.rules.loadFailed") : undefined} />
        {held.status === "failed" && (
          <div data-rules-state className="flex items-center justify-between gap-4 text-sm">
            {handoffFrom("[data-rules-state]")}
            <p className="text-(--tint-danger-fg)">{t("settings.extensions.rules.loadFailed")}</p>
            <Button size="sm" variant="secondary" className="shrink-0" pending={held.retrying} onPress={held.retry}>{t("error.tryAgain")}</Button>
          </div>
        )}
        <ChangedElsewhere changed={changed} text={t("settings.extensions.rules.changed")} reloadLabel={t("settings.extensions.rules.reload")} onReload={reload} handoffFrom={handoffFrom} />
        {/* Takes no box of its own, so the column's gaps stay as they are. */}
        <div ref={listRef} className="contents">
          {known !== undefined && drafts.length === 0 && <p className="text-sm text-app-muted">{t("settings.extensions.rules.none")}</p>}
          {known !== undefined && drafts.map((draft, index) => (
            <RuleCard
              key={draft.key}
              number={index + 1}
              draft={draft}
              consoles={[
                ...[...consoles.values()].map((held) => ({ ids: [held.id], label: held.name })),
                // Every console the rule names that has gone, as one choice: they cannot be told apart.
                ...(draft.chosenConsoles.some((id) => !consoles.has(id)) ? [{ ids: draft.chosenConsoles.filter((id) => !consoles.has(id)), label: t("settings.extensions.rule.console.gone") }] : []),
              ]}
              consolesError={shown(noConsoleError(draft))}
              agents={[...listed, ...draft.chosen.filter((agent) => !listed.includes(agent))].map((agent) => ({ agent, label: providerLabel(t, providers, agent) }))}
              agentsError={shown(noAgentError(draft))}
              onChange={(changed) => change(draft.key, changed)}
              onRemove={() => edit(drafts.filter((other) => other.key !== draft.key))}
            />
          ))}
          {known !== undefined && (
            <div>
              <Button
                size="sm"
                variant="secondary"
                unavailable={drafts.length >= known.maxRules ? t("settings.extensions.rules.limit") : ""}
                onPress={() => edit([...drafts, { key: newKey(), consoles: "every", chosenConsoles: [], kinds: "both", agents: "every", chosen: [] }])}
              >
                <Plus className="size-4" />
                {t("settings.extensions.rules.add")}
              </Button>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/** One rule's card: its consoles, its sessions and its agents, with an icon-only Remove (a trash can, named for the rule)
 * in its header. Chosen consoles and chosen agents are each ticked in a group right under their choice, so Tab reaches
 * the group before the next field. A console choice may stand for several ids (the consoles that have gone). */
function RuleCard({ number, draft, consoles, consolesError, agents, agentsError, onChange, onRemove }: {
  number: number;
  draft: DraftRule;
  consoles: { ids: string[]; label: string }[];
  consolesError: string | undefined;
  agents: { agent: Agent; label: string }[];
  agentsError: string | undefined;
  onChange: (changed: Partial<DraftRule>) => void;
  onRemove: () => void;
}): React.ReactElement {
  const t = useT();
  const title = t("settings.extensions.rules.ruleTitle", { number });
  return (
    <FlatCard>
      <FlatCard.Header compact className="flex items-center justify-between gap-4">
        <FlatCard.Heading quiet>{title}</FlatCard.Heading>
        <Button iconOnly size="sm" variant="danger-soft" tooltip={t("settings.extensions.rules.removeLabel", { number })} label={t("settings.extensions.rules.removeLabel", { number })} onPress={onRemove}>
          <Trash2 className="size-4" />
        </Button>
      </FlatCard.Header>
      <div className="flex flex-col gap-4 p-4">
        <div className="grid items-start gap-4 tablet:grid-cols-2">
          <div className="flex flex-col gap-4">
            <div data-first-field={number === 1 ? "" : undefined}>
              <OptionSelect<"every" | "chosen">
                label={t("settings.extensions.rules.console")}
                value={draft.consoles}
                onChange={(value) => onChange({ consoles: value })}
                options={[
                  { value: "every", label: t("settings.extensions.rule.console.every") },
                  { value: "chosen", label: t("settings.extensions.rules.consoles.chosen") },
                ]}
              />
            </div>
            {draft.consoles === "chosen" && (
              <ChosenGroup
                label={t("settings.extensions.rules.consoles.chosenLabel")}
                error={consolesError}
                items={consoles.map(({ ids, label }) => ({ key: ids.join("\n"), label: <span dir="auto">{label}</span>, values: ids }))}
                selected={draft.chosenConsoles}
                onChange={(chosenConsoles) => onChange({ chosenConsoles })}
              />
            )}
          </div>
          <OptionSelect<ExtensionSessionKinds>
            label={t("settings.extensions.rules.sessions")}
            value={draft.kinds}
            onChange={(kinds) => onChange({ kinds })}
            options={SESSION_KINDS.map((kinds) => ({ value: kinds, label: sessionKindWords(t, kinds) }))}
          />
        </div>
        <OptionSelect<"every" | "chosen">
          label={t("settings.extensions.rules.agents")}
          value={draft.agents}
          onChange={(value) => onChange({ agents: value })}
          options={[
            { value: "every", label: t("settings.extensions.rule.agents.every") },
            { value: "chosen", label: t("settings.extensions.rules.agents.chosen") },
          ]}
        />
        {draft.agents === "chosen" && (
          <ChosenGroup
            label={t("settings.extensions.rules.agents.chosenLabel")}
            error={agentsError}
            items={agents.map(({ agent, label }) => ({ key: agent, label, values: [agent] }))}
            selected={draft.chosen}
            onChange={(chosen) => onChange({ chosen })}
          />
        )}
      </div>
    </FlatCard>
  );
}

/** A group of checkboxes ticking which of a rule's choices it names, with the message of a choice left empty under it.
 * Each checkbox stands for its `values` together: ticked while all of them are selected, and ticking or unticking it adds
 * or takes away all of them. */
function ChosenGroup<T extends string>({ label, error, items, selected, onChange }: {
  label: string;
  error: string | undefined;
  items: { key: string; label: React.ReactNode; values: T[] }[];
  selected: T[];
  onChange: (selected: T[]) => void;
}): React.ReactElement {
  const errorId = useId();
  return (
    <LabelledGroup label={label} errorMessage={error} errorId={errorId}>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        {items.map((item) => (
          <Checkbox
            key={item.key}
            variant="secondary"
            selected={item.values.every((value) => selected.includes(value))}
            describedBy={error ? errorId : undefined}
            onSelectedChange={(on) => onChange(on ? [...selected, ...item.values.filter((value) => !selected.includes(value))] : selected.filter((value) => !item.values.includes(value)))}
          >
            {item.label}
          </Checkbox>
        ))}
      </div>
    </LabelledGroup>
  );
}
