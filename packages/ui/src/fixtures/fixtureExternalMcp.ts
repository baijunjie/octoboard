import type { ExternalMcpToken } from "../protocol";
import type { ReplyOf } from "../requests";
import type { FixtureContext, Handlers } from "./fixtureContext";
import type { FixtureError } from "./sampleFiles";

export interface ExternalMcpFixture {
  enabled: boolean;
  tokens: ExternalMcpToken[];
  /** The saved port, or null before the daemon assigns one. */
  configuredPort: number | null;
  /** Another program holds the initially configured port. */
  portUnavailable?: boolean;
  /** The read failure that keeps the inline alert visible through remounts and retries. */
  readError?: FixtureError;
}

const ASSIGNED_PORT = 49237;

export function createExternalMcpReplies({ scenario, fail }: FixtureContext): Handlers {
  const fixture = scenario.externalMcp;
  if (!fixture) return {};
  let { enabled, tokens, configuredPort } = fixture;
  const occupiedPort = fixture.portUnavailable ? fixture.configuredPort : null;
  let sequence = 0;
  const status = (): ReplyOf<"get_external_mcp"> => {
    const available = enabled && configuredPort !== null && configuredPort !== occupiedPort;
    return {
      type: "external_mcp_status",
      id: null,
      enabled,
      address: available ? `http://127.0.0.1:${configuredPort}/mcp` : null,
      ...(configuredPort !== null ? { configured_port: configuredPort } : {}),
      ...(enabled && configuredPort !== null && !available ? { unavailable_port: configuredPort } : {}),
      tokens,
    };
  };
  const tokenName = (input: string) => {
    const name = input.trim();
    if (!name) {
      fail({ code: "field_required", params: { field: "name" }, message: "`name` is required" });
    }
    if (Array.from(name).length > 100) {
      fail({ code: "field_too_long", params: { field: "name", limit: "100" }, message: "`name` must be at most 100 characters" });
    }
    return name;
  };
  return {
    get_external_mcp: () => {
      if (fixture.readError) fail(fixture.readError);
      return status();
    },
    set_external_mcp: (request) => {
      enabled = request.enabled;
      if (enabled && configuredPort === null) configuredPort = ASSIGNED_PORT;
      return status();
    },
    set_external_mcp_port: ({ port }) => {
      if (port === occupiedPort) {
        fail({ code: "external_mcp_port_unavailable", params: {}, message: "The local MCP port is unavailable." });
      }
      configuredPort = port;
      return status();
    },
    issue_external_mcp_token: ({ name: input }) => {
      const name = tokenName(input);
      const id = `gallery-mcp-issued-${++sequence}`;
      tokens = [{ id, name, created_at: Date.now(), last_used_at: null }, ...tokens];
      // Match the length of the credential without producing a value the endpoint could accept.
      return { ...status(), secret: `obmcp_${id.padEnd(64, "-")}` };
    },
    rename_external_mcp_token: ({ token_id, name: input }) => {
      const name = tokenName(input);
      if (!tokens.some(({ id }) => id === token_id)) {
        fail({ code: "external_mcp_token_revoked", params: {}, message: "This token has been revoked." });
      }
      tokens = tokens.map((token) => token.id === token_id ? { ...token, name } : token);
      return status();
    },
    revoke_external_mcp_token: ({ token_id }) => {
      tokens = tokens.filter(({ id }) => id !== token_id);
      return status();
    },
  };
}
