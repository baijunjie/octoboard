// How the Connectors tab and the session request dialog word a connector's server.
import type { ConnectorServer, PluginServer } from "../../protocol";
import { knownValues } from "../../values/knownValue";

const isKnownServerType = knownValues<ConnectorServer["type"]>({ local: true, remote: true });

/** Whether `server` is of a type this build knows how to show and edit; a newer daemon's other types are shown neutrally. */
export function isKnownServer(server: ConnectorServer): boolean {
  return isKnownServerType(server.type);
}

/** The command line a local server starts: the command with its arguments, each quoted where it is empty or holds a space
 * or a quote, so the line reads as the command it starts. */
export function commandLine(command: string, args: readonly string[]): string {
  return [command, ...args].map((part) => (part === "" || /[\s"'\\]/u.test(part) ? JSON.stringify(part) : part)).join(" ");
}

/** What a connector's server reaches, in one line: its command line, or the URL; nothing for a type this build does not
 * know. */
export function connectorTarget(server: ConnectorServer): string {
  if (server.type === "remote") return server.url;
  if (server.type === "local") return commandLine(server.command, server.args);
  return "";
}

/** Whether the server has a value of the secret kind that is not set (an environment variable, a header or an OAuth client
 * secret): a launch leaves such a connector out, so sessions do not get it. */
export function hasUnsetSecret(server: ConnectorServer): boolean {
  const unset = (value: { kind: string; set?: boolean } | undefined) => value?.kind === "secret" && value.set !== true;
  if (server.type === "local") return Object.values(server.env).some(unset);
  if (server.type === "remote") return Object.values(server.headers).some(unset) || unset(server.oauth?.client_secret);
  return false;
}

/** Whether a plugin's MCP server has a value of the secret kind that is not set (one given to a variable, an environment
 * variable or a header, or its OAuth client secret): a launch leaves such a server out, so sessions do not get it. */
export function pluginServerHasUnsetSecret(server: PluginServer): boolean {
  const unset = (value: { kind: string; set?: boolean } | undefined) => value?.kind === "secret" && value.set !== true;
  return [server.variables, server.env, server.headers].some((values) => Object.values(values ?? {}).some(unset)) || unset(server.oauth?.client_secret);
}

/** The definition of a plugin's MCP server where this build can show it; none for one that could not be read or is of a kind
 * a newer daemon sent. */
export function knownDefinition(server: PluginServer): ConnectorServer | undefined {
  return server.definition !== undefined && isKnownServer(server.definition) ? server.definition : undefined;
}
