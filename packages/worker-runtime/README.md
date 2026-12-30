# Portable Worker runtime

Direct, Push and the MCP relay each own their handler, Durable Object classes and public `wrangler.jsonc`. The packager reads that config and `deployment/vps.json`, which lists the environment bindings for that service. Each run bundles one app and gives both deployment targets the same `worker.mjs`.

- [`scripts/package.mjs`](scripts/package.mjs) selects the service, bundles its code and writes the two deployment configurations.
- [`scripts/config.mjs`](scripts/config.mjs) maps public bindings to workerd and declares the SQLite namespaces, HTTPS socket and rate limit bindings.
- [`scripts/linux.mjs`](scripts/linux.mjs) checks the Linux workerd archive against the workspace lockfile before extracting the executable.
- [`src/entry.mjs`](src/entry.mjs) wraps the handler on the VPS and exposes the RPC entry point for the rate limit bindings. [`src/peer.mjs`](src/peer.mjs) takes the client address from the workerd socket. [`src/limits.mjs`](src/limits.mjs) owns the SQLite counters and expiry alarms for those bindings.
- [`Dockerfile`](Dockerfile) builds from a prebuilt package or a Git checkout and runs workerd with mounted state and TLS files. [`fixture/`](fixture/) supplies a disposable Worker for comparing the two targets.

## Commands

- `pnpm --filter @octoboard/worker-runtime package-service <service> [arm64|amd64|--check]` builds one portable package or validates it in memory. Use `direct`, `push`, `relay` or `fixture` as the service. The `relay` package contains the Worker. Run the [TCP ingress](../../apps/mcp-relay/README.md#secure-tls-passthrough) as a separate process.
- `pnpm --filter @octoboard/worker-runtime test` runs the packager, ingress and native workerd tests offline.

See `docs/worker-builds.md`, “Portable service packages”, for operator instructions.

## Coolify deployment

- [`coolify/`](coolify/) holds one Compose recipe per independently deployed resource. Direct, Push and the MCP relay build workerd images. The TCP ingress uses its own [Node image](../../apps/mcp-relay/ingress/Dockerfile).
- [`scripts/affected.mjs`](scripts/affected.mjs) selects enabled targets from the full push diff, looking at the dependency snapshots that each target uses.
- [`scripts/deploy.mjs`](scripts/deploy.mjs) requests a deployment for one Coolify resource after its build passes in the [GitHub Actions workflow](../../.github/workflows/coolify.yml).

See `docs/worker-builds.md`, “Deploy changes from main with Coolify”, for operator instructions.

## State transfer

- [`transfer/ownership.mjs`](transfer/ownership.mjs) owns the durable writer role and the state transfer controller. The ownership record shares the service's Durable Object storage and stays outside the exported records.
- [`transfer/envelope.mjs`](transfer/envelope.mjs) protects transfer packets and scopes them to the service, deployment, schema, direction and operation.
- [`transfer/service.mjs`](transfer/service.mjs) binds the controller to a service's private transfer settings and dispatches the supported commands for Durable Object RPC. After provisioning, the stored ownership record keeps its authority if the transfer bindings disappear.
- [`fixture/ledger.mjs`](fixture/ledger.mjs) supplies the synthetic storage adapter for the offline [workerd transfer tests](test/transfer-native.test.mjs).

The service adapter declares every section it needs to transfer and implements synchronous `read`, `valid`, `restore` and `settled` methods. Keep section keys, rows and row fields in a stable order so the controller can compare the restored snapshot to the original before committing. Validate row shapes, uniqueness and cross-section invariants together. The service decides when in-flight work has settled and which mutations can continue during drain. An optional synchronous `finalize` settles the source records in the freeze transaction before export. An optional asynchronous `verify` checks a received snapshot before writes begin. The controller rechecks the ticket and ownership phase in the import transaction after verification.

Guard every service mutation, including alarm and completion writes, with `Ownership.write`. Call it after asynchronous work so it checks the current role and applies the synchronous mutation in the same storage transaction.

The fixture exercises the controller without a public route. The [Direct rendezvous adapter](../../apps/direct-worker/src/transfer.mjs), the [Push adapter](../../apps/push-worker/src/transfer.mjs) and the [MCP relay adapter](../../apps/mcp-relay/src/transfer.mjs) connect the controller to live service state through their private object bindings. See `docs/worker-builds.md`, “State transfer”, for the operator flow.
