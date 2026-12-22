import React, { useMemo, useSyncExternalStore } from "react";

import { LocaleProvider, type PrimitiveLabels, PrimitiveLabelsProvider } from "../primitives";
import { InlineReference } from "./InlineReference";

import { globalParam, isReferenceParam, messageText, type MessageArgs, type MessageKey, splitPlaceholders, translatorFor, type Translate } from "./catalog";
import { currentLanguage, subscribeLanguage } from "./language";
import type { Language } from "./languages";
import { currentDaemonHost, type DaemonHost, subscribeDaemonHost } from "./platformTerms";

/** The language the UI renders, re-rendering the caller when it changes. */
export function useCurrentLanguage(): Language {
  return useSyncExternalStore(subscribeLanguage, currentLanguage);
}

/** The daemon host the daemon's words come from (`announceDaemonHost`), re-rendering the caller when it changes. */
function useDaemonHost(): DaemonHost | undefined {
  return useSyncExternalStore(subscribeDaemonHost, currentDaemonHost);
}

/** The message lookup bound to the current language; the caller re-renders when it changes, or when the daemon host
 * its words come from does. */
export function useT(): Translate {
  const language = useCurrentLanguage();
  const daemonHost = useDaemonHost();
  return useMemo(() => translatorFor(language, daemonHost), [language, daemonHost]);
}

/**
 * A message whose placeholders are filled with React nodes, for text that carries markup (a
 * `<code>` span, a bold name) in the middle of a sentence, so the translation decides where the
 * markup goes.
 *
 * Whitespace that stands alone between two placeholders ("{a} {b}") is not rendered as a text node
 * of its own: VoiceOver drops a whitespace-only node and runs the two sides together. It is moved
 * to the front of the text that follows when that is a string or another message's text; before any
 * other element it stays a node of its own.
 */
export function Message<K extends MessageKey>({
  id,
  params,
  lead,
  literal,
}: {
  id: K;
  /** Text to put before this message's own, set when a parent hands its separator down. */
  lead?: string;
  /** What each run of the message's own text is rendered as, for a layout that sizes the runs apart from the
   * values put into them (a line whose text gives way in pieces); the run as a text node when not given. */
  literal?: (text: string) => React.ReactNode;
} & (MessageArgs<K> extends []
  ? { params?: never }
  : { params: MessageArgs<K, React.ReactNode>[0] })): React.ReactElement {
  const language = useCurrentLanguage();
  const daemonHost = useDaemonHost();
  const values = params as Record<string, React.ReactNode> | undefined;
  const parts = splitPlaceholders(messageText(language, id, values));
  const nodes: React.ReactNode[] = [];
  let carry = lead ?? "";
  parts.forEach((part, index) => {
    if (index % 2 === 0) {
      if (index > 0 && index < parts.length - 1 && part !== "" && part.trim() === "") carry += part;
      else if (part !== "") {
        nodes.push(literal ? <React.Fragment key={index}>{literal(carry + part)}</React.Fragment> : carry + part);
        carry = "";
      }
      return;
    }
    nodes.push(<React.Fragment key={index}>{withLead(fill(values?.[part] ?? richGlobalParam(part, language, daemonHost), part, language), carry)}</React.Fragment>);
    carry = "";
  });
  if (carry) nodes.push(literal ? <React.Fragment key="end">{literal(carry)}</React.Fragment> : carry);
  return <>{nodes}</>;
}

/** `node` with `lead` in front of its first text, in the same text node when it can be reached: a string,
 * or a nested `Message`. Any other element keeps `lead` as a text node of its own. */
function withLead(node: React.ReactNode, lead: string): React.ReactNode {
  if (!lead) return node;
  if (typeof node === "string") return lead + node;
  if (React.isValidElement<{ lead?: string }>(node) && node.type === Message) {
    return React.cloneElement(node, { lead: lead + (node.props.lead ?? "") });
  }
  return <>{lead}{node}</>;
}

function richGlobalParam(name: string, language: Language, daemonHost: DaemonHost | undefined): React.ReactNode {
  const value = globalParam(name, language, daemonHost);
  if (value === undefined || !isReferenceParam(name)) return value;
  return <InlineReference dir="auto" wrap>{value}</InlineReference>;
}

function fill(value: React.ReactNode, name: string, language: Language): React.ReactNode {
  if (typeof value === "number") return value.toLocaleString(language);
  return value ?? `{${name}}`;
}

/** Hands the current language to react-aria and HeroUI, for their own built-in strings and
 * formatting. */
export function LanguageProvider({ children }: { children: React.ReactNode }): React.ReactElement {
  const language = useCurrentLanguage();
  const labels = usePrimitiveLabelsFor(language);
  return (
    <LocaleProvider locale={language}>
      <PrimitiveLabelsProvider labels={labels}>{children}</PrimitiveLabelsProvider>
    </LocaleProvider>
  );
}

/** The names of the controls the wrapper layer's components render themselves, in `language`. */
function usePrimitiveLabelsFor(language: Language): PrimitiveLabels {
  return useMemo(() => {
    const t = translatorFor(language);
    return { scrollTabs: { up: t("tabs.scroll.up"), down: t("tabs.scroll.down"), left: t("tabs.scroll.left"), right: t("tabs.scroll.right") }, tooltip: t("hint.name"), calendar: { open: t("calendar.open"), previous: t("calendar.previous"), next: t("calendar.next") }, suggestions: t("list.suggestions") };
  }, [language]);
}
