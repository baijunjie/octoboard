# MCP reverse tunnel

This package owns the Node TCP ingress and the Worker that routes client TLS streams to computers over WSS.
Cloudflare Workers and workerd run the same Worker behind the separate TCP ingress. The [ingress Dockerfile](ingress/Dockerfile) packages the Node process for the [independent Coolify deployment](../../packages/worker-runtime/coolify/ingress.yaml).

- [`src/edge.mjs`](src/edge.mjs) admits WebSocket connections from devices, the ingress and the verification bridge. It limits device registration by source and label.
- [`src/index.mjs`](src/index.mjs) owns registration and the hibernatable sockets. It checks stream ownership and keeps connection metadata and credits in WebSocket attachments. Payloads have no durable storage or offline queue.
- [`src/protocol.mjs`](src/protocol.mjs) owns the control frames and bounds shared by ingress and the Worker. Protocol tests use the Rust device's [case table](../../packages/mcp-device/testdata/relay_cases.json).

The device confirms readiness with `OPEN`. `CREDIT` advances a stream after its receiver drains data. The relay sends `CLOSE` before closing an ingress WebSocket so its caller can release the public connection without waiting for WebSocket teardown.

## Secure TLS passthrough

[`ingress/hello.mjs`](ingress/hello.mjs) extracts the hostname label from a fragmented ClientHello. [`ingress/server.mjs`](ingress/server.mjs) limits new TCP connections, opens a credentialed WSS connection for that label and forwards the original bytes to its configured upstream. The ingress and relay carry client TLS ciphertext, with the [device endpoint](../../packages/mcp-device/README.md) terminating TLS.

The [verification bridge](../mcp-authority/README.md#verification-bridge) verifies device possession and authorizes each stream before the relay sends `OPEN`. The relay ties its registrations to that bridge connection. Losing it closes the dependent tunnels and streams.

## State transfer and usage

[`src/usage.mjs`](src/usage.mjs) owns the bidirectional byte counters, UTC transfer limits and short bandwidth windows that the relay enforces before forwarding DATA. [`src/transfer.mjs`](src/transfer.mjs) adapts the durable counters to the [shared ownership controller](../../packages/worker-runtime/transfer/ownership.mjs) and checks that the two deployments have matching relay settings, including transfer budgets.

[`src/index.mjs`](src/index.mjs) exposes two methods over the private Durable Object binding.

- `Relay.transfer` moves ownership and counters after draining live streams and pending registrations.
- `Relay.metrics` reads the aggregate tunnel and stream counts, monthly transfer and budget status.

## Local checks

- `pnpm --filter @octoboard/mcp-relay test` runs the relay and TCP ingress suites with local fixtures.
- `pnpm --filter @octoboard/worker-runtime package-service relay` packages the Worker for Wrangler and workerd. Choose the Linux target when building a Docker image.
- `pnpm --filter @octoboard/mcp-relay ingress` runs the separate Node process. See `docs/mcp-relay.md` for its configuration and controlled setup.
