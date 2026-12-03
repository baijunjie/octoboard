import React from "react";

import { providerLabel } from "../agents/providers";
import { Message, useT } from "../i18n/react";
import type { Translate } from "../i18n/catalog";
import type { Console, ExtensionRule, ProviderInfo } from "../protocol";
import { kindWords, ruleWords } from "../settings/extensions/extensionWords";
import { usePackageRules } from "../settings/extensions/usePackageRules";
import { useDaemonStore, useProviders, type ExtensionRequest } from "../store";
import { recordReference, requesterOf } from "./sessionRequestReferences";

/** The rules of a package as a list, one rule a line as the Skills and plugins section words it (`ruleWords`), or, with
 * none, that the package reaches no session. */
function RuleList({ rules, consoles, providers, t }: { rules: readonly ExtensionRule[]; consoles: ReadonlyMap<string, Console>; providers: readonly ProviderInfo[]; t: Translate }): React.ReactElement {
  if (rules.length === 0) return <>{t("settings.extensions.rules.reachesNone")}</>;
  return <ul className="flex flex-col gap-0.5">{rules.map((rule, index) => <li key={index} dir="auto">{ruleWords(t, rule, consoles, providers)}</li>)}</ul>;
}

/** The current rules of the package a rules request replaces, read from the library as they stand now: the rules, else
 * that they are being read, or that they could not be. */
function CurrentRules({ extension, consoles, providers }: { extension: string; consoles: ReadonlyMap<string, Console>; providers: readonly ProviderInfo[] }): React.ReactElement {
  const t = useT();
  const held = usePackageRules(extension);
  if (held.status === "loading") return <span className="text-app-muted">{t("dialog.sessionRequest.extension.rulesLoading")}</span>;
  if (held.status === "failed") return <span className="text-app-muted">{t("dialog.sessionRequest.extension.rulesFailed")}</span>;
  return <RuleList rules={held.rules} consoles={consoles} providers={providers} t={t} />;
}

/** A path or source as the call gave it, which reads left to right in monospace and wraps anywhere. */
function Source({ children }: { children: string }): React.ReactElement {
  return <span dir="ltr" className="font-mono">{children}</span>;
}

/** What a request to change the extension library says: a sentence naming the requesting session (as the `start`
 * dialog names it) and what it asks — to add a marketplace, remove one, install one of its plugins, import a package,
 * or update, turn automatic updates or the package itself (or one skill of a plugin) on or off, delete or give new rules to a package — then, where there is more,
 * a line on what follows (a removed marketplace's packages stay without updates; turning automatic updates on or off),
 * and a key and value list: a marketplace's source and format, an import's folder or archive, a package's kind and
 * marketplace, the rules an install or an import gives the package (those the call gave, else the daemon's default, which it always tells), and for new rules
 * the package's current rules beside them, read from the library as they stand now. A change that reaches sessions ends
 * by saying it reaches only new and restarted ones. A package or marketplace the daemon names is shown by its name, else
 * its id; a source or path as the call gave it. Every value is plain text: references stand only in the sentence. */
export function ExtensionRequestMessage({ request }: { request: ExtensionRequest }): React.ReactElement {
  const t = useT();
  const requesting = useDaemonStore((s) => s.sessions.get(request.session));
  const consoles = useDaemonStore((s) => s.consoles);
  const projects = useDaemonStore((s) => s.projects);
  const providers = useProviders();
  const requester = requesterOf(t, request, requesting, consoles, projects);
  const rules = (list: readonly ExtensionRule[]) => <RuleList rules={list} consoles={consoles} providers={providers} t={t} />;

  let question: React.ReactNode;
  let note: string | undefined;
  let reaches = false;
  const rows: { label: string; value: React.ReactNode }[] = [];
  switch (request.action) {
    case "add_extension_marketplace":
      question = <Message id="dialog.sessionRequest.question.addMarketplace" params={{ requester }} />;
      rows.push({ label: t("settings.extensions.marketplace.add.sourceLabel"), value: <Source>{request.source}</Source> });
      rows.push({ label: t("settings.extensions.marketplace.add.formatLabel"), value: request.format ? providerLabel(t, providers, request.format) : t("settings.extensions.marketplace.format.detect") });
      break;
    case "remove_extension_marketplace":
      question = <Message id="dialog.sessionRequest.question.removeMarketplace" params={{ requester, marketplace: recordReference(request.marketplaceName, request.marketplace) }} />;
      note = t("settings.extensions.marketplace.remove.message");
      if (request.source) rows.push({ label: t("settings.extensions.marketplace.add.sourceLabel"), value: <Source>{request.source}</Source> });
      break;
    case "install_marketplace_plugin":
      question = <Message id="dialog.sessionRequest.question.installPlugin" params={{ requester, plugin: recordReference(request.name ?? request.plugin, request.plugin), marketplace: recordReference(request.marketplaceName, request.marketplace) }} />;
      rows.push({ label: t("dialog.sessionRequest.extension.rules"), value: rules(request.rules) });
      reaches = true;
      break;
    case "import_extension":
      question = <Message id="dialog.sessionRequest.question.importExtension" params={{ requester }} />;
      rows.push({ label: t("settings.extensions.import.pathLabel"), value: <Source>{request.source}</Source> });
      rows.push({ label: t("dialog.sessionRequest.extension.rules"), value: rules(request.rules) });
      reaches = true;
      break;
    default: {
      const name = recordReference(request.name, request.extension);
      if (request.action === "install_extension_update") {
        question = <Message id="dialog.sessionRequest.question.updateExtension" params={{ requester, name }} />;
        reaches = true;
      } else if (request.action === "delete_extension") {
        question = <Message id={request.packageKind ? `dialog.sessionRequest.question.deleteExtension.${request.packageKind}` : "dialog.sessionRequest.question.deleteExtension"} params={{ requester, name }} />;
        reaches = true;
      } else if (request.action === "set_extension_auto_update") {
        question = <Message id={request.autoUpdate ? "dialog.sessionRequest.question.enableAutoUpdate" : "dialog.sessionRequest.question.disableAutoUpdate"} params={{ requester, name }} />;
        note = t(request.autoUpdate ? "settings.extensions.autoUpdate.description.on" : "dialog.sessionRequest.extension.autoUpdateOffNote");
      } else if (request.action === "set_extension_enabled") {
        const state = request.enabled ? "enableExtension" : "disableExtension";
        question = request.skill !== undefined
          ? <Message id={`dialog.sessionRequest.question.${state}.pluginSkill`} params={{ requester, name: recordReference(request.skill, request.skill), plugin: name }} />
          : <Message id={request.packageKind ? `dialog.sessionRequest.question.${state}.${request.packageKind}` : `dialog.sessionRequest.question.${state}`} params={{ requester, name }} />;
        reaches = true;
      } else {
        question = <Message id={request.packageKind ? `dialog.sessionRequest.question.extensionRules.${request.packageKind}` : "dialog.sessionRequest.question.extensionRules"} params={{ requester, name }} />;
        reaches = true;
      }
      if (request.packageKind) rows.push({ label: t("dialog.sessionRequest.extension.kind"), value: kindWords(t, request.packageKind) });
      if (request.marketplaceName) rows.push({ label: t("dialog.sessionRequest.extension.marketplace"), value: <span dir="auto">{request.marketplaceName}</span> });
      if (request.action === "set_extension_rules") {
        rows.push({ label: t("dialog.sessionRequest.extension.currentRules"), value: <CurrentRules extension={request.extension} consoles={consoles} providers={providers} /> });
        rows.push({ label: t("dialog.sessionRequest.extension.newRules"), value: rules(request.rules) });
      }
    }
  }

  return (
    <div className="flex flex-col gap-3 [overflow-wrap:anywhere]">
      <p>{question}</p>
      {note && <p>{note}</p>}
      {rows.length > 0 && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
          {rows.map(({ label, value }) => (
            <React.Fragment key={label}>
              <dt className="text-app-muted">{label}</dt>
              <dd className="min-w-0">{value}</dd>
            </React.Fragment>
          ))}
        </dl>
      )}
      {reaches && <p className="text-app-muted">{t("settings.extensions.rules.reachNote")}</p>}
    </div>
  );
}
