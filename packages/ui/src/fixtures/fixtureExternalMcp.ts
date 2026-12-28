import type { ExternalMcpToken } from "../protocol";
import type { ReplyOf } from "../requests";
import type { FixtureContext, Handlers } from "./fixtureContext";
import type { FixtureError } from "./sampleFiles";

export interface ExternalMcpFixture {
  enabled: boolean;
  tokens: ExternalMcpToken[];
  /** The chosen port could not be bound. The daemon keeps the setting on and reports no address. */
  portUnavailable?: boolean;
  /** The read failure that keeps the inline alert visible through remounts and retries. */
  readError?: FixtureError;
}

const PORT = 49237;
const ADDRESS = `http://127.0.0.1:${PORT}/mcp`;

export function createExternalMcpReplies({ scenario, fail }: FixtureContext): Handlers {
  const fixture = scenario.externalMcp;
  if (!fixture) return {};
  let { enabled, tokens } = fixture;
  let sequence = 0;
  const status = (): ReplyOf<"get_external_mcp"> => {
    const unavailable = enabled && fixture.portUnavailable;
    return {
      type: "external_mcp_status",
      id: null,
      enabled,
      address: enabled && !unavailable ? ADDRESS : null,
      ...(unavailable ? { unavailable_port: PORT } : {}),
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
