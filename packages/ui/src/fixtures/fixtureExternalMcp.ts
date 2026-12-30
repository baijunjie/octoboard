import type { ExternalMcpToken, McpInternetState, McpInternetStatus, McpRelayDestination } from "../protocol";
import type { ReplyOf } from "../requests";
import type { FixtureContext, Handlers } from "./fixtureContext";
import type { FixtureError } from "./sampleFiles";

type RelayProfile = McpRelayDestination & { address: string };
type InstalledProfile = RelayProfile | "invalid_configuration";

interface RunningRelay {
  profile: RelayProfile;
  state: Exclude<McpInternetState, "setup_required" | "invalid_configuration">;
  signingFailed?: boolean;
}

interface ManagedRelayFixture {
  profile?: InstalledProfile;
  running?: RunningRelay;
  /** The installed profile the daemon sees on reload. */
  installed?: InstalledProfile;
}

export interface ExternalMcpFixture {
  enabled: boolean;
  /** App tokens, including any approved for internet access. */
  tokens: ExternalMcpToken[];
  relay?: ManagedRelayFixture;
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
  let loaded = fixture.relay?.profile;
  let running = fixture.relay?.running;
  let sequence = 0;
  const readProfile = () => {
    loaded = fixture.relay?.installed ?? loaded;
  };
  const relayStatus = (): McpInternetStatus => {
    const configured = typeof loaded === "object" ? loaded : undefined;
    const profile = running?.profile ?? configured;
    const state = running?.state ?? (profile ? "disabled" : loaded === "invalid_configuration" ? loaded : "setup_required");
    const replacement = running && configured && configured.audience !== running.profile.audience
      ? { relay: configured.relay, audience: configured.audience } : undefined;
    return {
      enabled: !!running,
      state,
      relay: profile?.relay ?? null,
      audience: profile?.audience ?? null,
      address: state === "online" ? profile?.address ?? null : null,
      tokens: tokens.filter(({ audience }) => audience !== undefined),
      ...(state === "online" ? { signing_failed: running?.signingFailed ?? false } : {}),
      ...(replacement ? { replacement } : {}),
      ...(running && !configured ? { profile_unavailable: true } : {}),
    };
  };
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
      internet: relayStatus(),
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
  const profileChanged = () =>
    fail({ code: "external_mcp_profile_changed", params: {}, message: "The internet access profile is unavailable or changed." });
  const requireProfile = (profile: InstalledProfile | undefined, audience: string): RelayProfile => {
    if (typeof profile !== "object" || profile.audience !== audience) {
      return profileChanged();
    }
    return profile;
  };
  const issueToken = (input: string, audience?: string) => {
    const name = tokenName(input);
    const id = `gallery-mcp-issued-${++sequence}`;
    tokens = [{ id, name, created_at: Date.now(), last_used_at: null, ...(audience !== undefined ? { audience } : {}) }, ...tokens];
    // Match the length of a credential without producing one the endpoint could accept.
    return { ...status(), secret: `obmcp_${id.padEnd(64, "-")}`, issued_token_id: id };
  };
  return {
    get_external_mcp: () => {
      if (fixture.readError) fail(fixture.readError);
      return status();
    },
    refresh_external_mcp_profiles: () => {
      readProfile();
      return status();
    },
    enable_managed_external_mcp: ({ audience }) => {
      readProfile();
      if (running) return profileChanged();
      const profile = requireProfile(loaded, audience);
      if (!enabled) {
        return fail({ code: "external_mcp_disabled", params: {}, message: "Enable MCP before enabling internet access." });
      }
      running = { profile, state: "online" };
      return status();
    },
    retry_external_mcp_internet: ({ audience }) => {
      if (!enabled || !running || running.profile.audience !== audience) return profileChanged();
      if (running.state !== "online") running = { ...running, state: "online" };
      return status();
    },
    disable_external_mcp_internet: () => {
      running = undefined;
      return status();
    },
    set_external_mcp: (request) => {
      enabled = request.enabled;
      if (!enabled) running = undefined;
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
    issue_external_mcp_token: ({ name }) => issueToken(name),
    issue_external_mcp_internet_token: ({ name, audience }) => {
      requireProfile(running?.profile ?? loaded, audience);
      return issueToken(name, audience);
    },
    set_external_mcp_token_internet: ({ token_id, audience, enabled: allow }) => {
      const token = tokens.find(({ id }) => id === token_id);
      if (!token) return profileChanged();
      const next = { ...token };
      if (allow) {
        if (token.audience !== undefined || !enabled || !running) return profileChanged();
        requireProfile(running.profile, audience);
        next.audience = audience;
      } else {
        if (token.audience !== audience) return profileChanged();
        delete next.audience;
      }
      tokens = tokens.map((entry) => entry.id === token_id ? next : entry);
      return status();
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
