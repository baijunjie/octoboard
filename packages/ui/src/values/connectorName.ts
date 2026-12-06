/** The name of Octoboard's own MCP server, which no connector can be named (compared without regard to case): a launch
 * gives its sessions that server under it. */
export const RESERVED_CONNECTOR_NAME = "octoboard";

/** A connector's name: letters, digits, `-` and `_`, as every agent's configuration keys its MCP servers. */
export const CONNECTOR_NAME = /^[A-Za-z0-9_-]{1,64}$/u;
