# Rendezvous

> Goal: Exchange bounded discovery records without a data relay or access to either identity secret.
> Completion criteria: Local workerd tests exercise enrollment, isolation, abuse limits, hibernation recovery and shutdown.

## Technical design

- [ ] Give signaling its own Worker, SQLite Durable Object namespace, credentials, deployment and emergency
      disable switch. Sharing push would save setup but couple availability, permissions and metadata. Separate
      Workers still share account quotas. No APNs secrets, push identifiers or global client bearer secret.
- [ ] Define short-lived scoped admission, authorized endpoint roles and isolated rooms. Accept only bounded
      authenticated control records. Peers verify their contents independently of service admission.
      Reject arbitrary payloads, cross-room delivery, replay and expired sockets. Limit registration, fan-out,
      message size, attempts and concurrent sockets. Bound unauthenticated work before allocating room state.
- [ ] Use hibernatable WSS for idle computers. Restore only minimal non-address attachment state on wake.
      Expire rooms and tokens. No persistent candidate history or address, body, token or QR logging in
      requests, tracing, errors or diagnostics. Account separately for infrastructure metadata.

## Implementation plan

- [ ] Support validated self-hosted secure origins pinned at pairing. Disallow silent redirects and silent
      fallback to the official service. Test invalid TLS, origin changes and private deployment isolation.
- [ ] Model Free usage from upgrades, reconnects, inbound messages, alarms, storage and active duration.
      One computer upgrade, ten phone upgrades and 21 inbound messages give 11 Worker requests and about
      12.05 DO request equivalents before extra work. Recheck current limits and shared push usage before launch.
      Test burst throttling, backoff with jitter, quota exhaustion and a shutdown that leaves SSH and push working.
- [ ] Deliver a local harness and a scoped deployment, rollback and deletion runbook. Verify Worker and namespace
      removal independently, including partial CLI failures. Require authorization for any live deployment.

## Notes for the developer

Service and operator tooling own this work. Reuse push deployment checks as patterns only.
See apps/push-worker/README.md and Cloudflare [pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
and [hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/).
