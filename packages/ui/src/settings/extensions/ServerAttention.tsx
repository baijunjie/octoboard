import React from "react";

import { InlineReference } from "../../i18n/InlineReference";
import { joinNodes } from "../../i18n/joinPhrases";
import { Message, useCurrentLanguage, useT } from "../../i18n/react";
import type { PluginServer } from "../../protocol";

/** Variable names as references of their own, joined as the language joins a list. */
export function VariableNames({ names }: { names: readonly string[] }): React.ReactElement {
  const language = useCurrentLanguage();
  return <>{joinNodes(language, [...names], (name, key) => <InlineReference key={key} monospace>{name}</InlineReference>)}</>;
}

/** The variables a server names that the environment does not set, by name in a sentence that says where a value is given
 * instead: a connector's, or a plugin server's, whose Configure is named as a control. */
export function MissingVariables({ pluginServer, names }: { pluginServer: boolean; names: readonly string[] }): React.ReactElement {
  const t = useT();
  const variables = <VariableNames names={names} />;
  return pluginServer
    ? <Message id="settings.extensions.pluginServer.missingVariables" params={{ variables, configureAction: <InlineReference>{t("settings.extensions.pluginServer.configure")}</InlineReference> }} />
    : <Message id="settings.extensions.connector.missingVariables" params={{ variables }} />;
}

/** The variables a plugin server's URL names that nothing gives a value yet, by name: those a sign-in waits for. */
export function urlVariablesMissing(server: PluginServer): string[] {
  const missing = server.missing_variables ?? [];
  return (server.named_variables ?? []).filter((variable) => variable.places.includes("url") && missing.includes(variable.name)).map((variable) => variable.name);
}

/** Why a plugin server cannot be signed in to: the variables its URL names have no value, so there is no address to sign in
 * to. */
export function UrlVariablesNote({ names }: { names: readonly string[] }): React.ReactElement {
  return <Message id="settings.extensions.pluginServer.signIn.needsVariables" params={{ variables: <VariableNames names={names} /> }} />;
}
