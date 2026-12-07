// What the plugin server editor edits, and how it turns into the values `update_plugin_server` takes.
import type { ConnectorOAuthInput, ConnectorValue, ConnectorValueInput, PluginServer } from "../../protocol";
import { blankEntry, entryOf, type EntryDraft, entryProblem, HEADER_NAME, oauthInput, type OAuthDraft, valueOf, VARIABLE_NAME } from "./connectorDraft";
import { knownDefinition } from "./connectorWords";

/** One variable, or one environment variable or header, as the editor holds it: its entry and whether it is left to what the
 * plugin and the environment give (`inherit`: no value of the user's own). */
export interface PluginCard {
  entry: EntryDraft;
  /** No value of the user's own: a variable's comes from the environment, an entry's is the plugin's own. */
  inherit: boolean;
  /** An environment variable or header of the user's own, not one the plugin declares (always `false` for a variable). */
  added: boolean;
}

export interface PluginServerDraft extends OAuthDraft {
  /** The variables the plugin names, then those given a value that it no longer names. */
  variables: PluginCard[];
  /** The environment variables of a local server, or the request headers of a remote one: those the plugin declares, then
   * the user's own. */
  entries: PluginCard[];
}

/** Whether the server is a local one, its entries then environment variables, else a remote one's request headers. */
export function isLocalServer(server: PluginServer): boolean {
  return knownDefinition(server)?.type === "local";
}

/** The values the plugin declares for its environment variables or headers, by name; none for a server this build cannot
 * show. */
export function declaredEntries(server: PluginServer): Record<string, ConnectorValue> {
  const definition = knownDefinition(server);
  if (definition?.type === "local") return definition.env;
  if (definition?.type === "remote") return definition.headers;
  return {};
}

/** The places the plugin's definition names the variable `name` in, in the order of the protocol; none once it names it no
 * more. */
export function placesOf(server: PluginServer, name: string): readonly string[] {
  return server.named_variables?.find((variable) => variable.name === name)?.places ?? [];
}

const scopeOf = (server: PluginServer) => (isLocalServer(server) ? "env" : "header");

function inheritedCard(name: string, scope: "env" | "header" | "variable"): PluginCard {
  return { entry: { ...blankEntry(), key: `${scope}:${name}`, name }, inherit: true, added: false };
}

function givenCard(name: string, value: ConnectorValue, scope: "env" | "header" | "variable", added: boolean): PluginCard {
  return { entry: entryOf(name, value, scope), inherit: false, added };
}

/** The draft of `server` as the library holds it now. */
export function pluginDraftOf(server: PluginServer): PluginServerDraft {
  const givenVariables = server.variables ?? {};
  const named = (server.named_variables ?? []).map((variable) => variable.name);
  const variables = [
    ...named.map((name) => (name in givenVariables ? givenCard(name, givenVariables[name]!, "variable", false) : inheritedCard(name, "variable"))),
    ...Object.entries(givenVariables).filter(([name]) => !named.includes(name)).map(([name, value]) => givenCard(name, value, "variable", false)),
  ];
  const scope = scopeOf(server);
  const declared = Object.keys(declaredEntries(server));
  const givenEntries = (isLocalServer(server) ? server.env : server.headers) ?? {};
  const entries = [
    ...declared.map((name) => (name in givenEntries ? givenCard(name, givenEntries[name]!, scope, false) : inheritedCard(name, scope))),
    ...Object.entries(givenEntries).filter(([name]) => !declared.includes(name)).map(([name, value]) => givenCard(name, value, scope, true)),
  ];
  const oauth = server.oauth;
  return {
    variables,
    entries,
    oauth: oauth !== undefined,
    clientId: oauth?.client_id ?? "",
    clientSecret: { ...blankEntry(), kind: "secret", stored: oauth?.client_secret?.kind === "secret" && oauth.client_secret.set },
  };
}

/** `draft`, edits that began from an earlier listing, as `server` as the library lists it now shapes it: a variable the
 * plugin now names (an update brought it) has a card, one it no longer names keeps its card only while it holds a value,
 * and so for an environment variable or header, which becomes the user's own where the plugin stops declaring it with a
 * value given. The edits themselves are kept. */
export function reconcile(draft: PluginServerDraft, server: PluginServer): PluginServerDraft {
  const named = (server.named_variables ?? []).map((variable) => variable.name);
  const variables = [
    ...draft.variables.filter((card) => named.includes(card.entry.name) || !card.inherit),
    ...named.filter((name) => !draft.variables.some((card) => card.entry.name === name)).map((name) => inheritedCard(name, "variable")),
  ];
  const scope = scopeOf(server);
  const declared = Object.keys(declaredEntries(server));
  const entries = [
    ...draft.entries.flatMap((card): PluginCard[] => {
      if (card.added || declared.includes(card.entry.name)) return [card];
      return card.inherit ? [] : [{ ...card, added: true }];
    }),
    ...declared.filter((name) => !draft.entries.some((card) => !card.added && card.entry.name === name)).map((name) => inheritedCard(name, scope)),
  ];
  return { ...draft, variables, entries };
}

/** The cards of `draft.entries` in the order the editor shows them: those the plugin declares, in its order, then the user's
 * own in theirs. */
export function orderedEntries(draft: PluginServerDraft, server: PluginServer): PluginCard[] {
  const declared = Object.keys(declaredEntries(server));
  const plugins = draft.entries.filter((card) => !card.added).sort((a, b) => declared.indexOf(a.entry.name) - declared.indexOf(b.entry.name));
  return [...plugins, ...draft.entries.filter((card) => card.added)];
}

/** What is wrong with the name of each of `cards` (the user's own entries are the only ones whose names are typed), as
 * `entryProblem` says it, over every entry the server would have. */
export function entryProblems(cards: readonly PluginCard[], server: PluginServer): ReturnType<typeof entryProblem>[] {
  const entries = cards.map((card) => card.entry);
  const pattern = isLocalServer(server) ? VARIABLE_NAME : HEADER_NAME;
  return cards.map((card, index) => (card.added ? entryProblem(entries, index, pattern) : undefined));
}

/** Why Octoboard cannot sign in to the server, if it cannot: it is over SSE, or at an `http` address other than a loopback
 * one where the URL names no variable (a variable may fill in anything, which the daemon judges at the sign-in). */
export function oauthUnavailable(server: PluginServer): "sse" | "insecure" | undefined {
  const definition = knownDefinition(server);
  if (definition?.type !== "remote") return undefined;
  if (definition.transport !== "streamable_http") return "sse";
  if (urlNamesVariable(server)) return undefined;
  try {
    const url = new URL(definition.url);
    if (url.protocol === "https:") return undefined;
    return url.protocol === "http:" && /^(localhost|127(\.\d+){3}|\[::1\])$/iu.test(url.hostname) ? undefined : "insecure";
  } catch {
    return "insecure";
  }
}

/** Whether the URL of the server names a variable. */
export function urlNamesVariable(server: PluginServer): boolean {
  return (server.named_variables ?? []).some((variable) => variable.places.includes("url"));
}

function valuesOf(cards: readonly PluginCard[]): Record<string, ConnectorValueInput> {
  return Object.fromEntries(cards.filter((card) => !card.inherit).map((card) => [card.entry.name, valueOf(card.entry)]));
}

/** The fields `update_plugin_server` takes for `draft`: every value the user gave, each map whole (an empty one takes every
 * value back), and for a remote server the sign-in, `null` where it is off. */
export function pluginServerFields(draft: PluginServerDraft, server: PluginServer): {
  variables: Record<string, ConnectorValueInput>;
  env?: Record<string, ConnectorValueInput>;
  headers?: Record<string, ConnectorValueInput>;
  oauth?: ConnectorOAuthInput | null;
} {
  const entries = valuesOf(draft.entries);
  const variables = valuesOf(draft.variables);
  if (isLocalServer(server)) return { variables, env: entries };
  return { variables, headers: entries, oauth: draft.oauth && oauthUnavailable(server) === undefined ? oauthInput(draft) : null };
}
