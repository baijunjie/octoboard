# Operating the MCP TLS signer

The signer is a separate process for controlled registrations. Its only network operation authorizes one TLS 1.3 server handshake. It has no HTTP listener, enrollment API or relay administration interface. Running it alone does not expose the daemon's MCP tools.

## Trust boundary

Keep the registry, the wildcard private key and the signing-channel private key on a dedicated host or protected service account. The forwarded connection and the connection to the signer have separate server identities. A computer receives the wildcard's public chain during the exchange. It proves possession of its own device key after the signer has validated the handshake transcript for its exact route. The signer sees handshake metadata including SNI. Application data and traffic keys stay at the HTTPS client and computer.

Keep the relay, its build environment and deployment credentials away from signer files, the issuer account and DNS administration. Possession of the wildcard key permits impersonation of every name it covers. An operator with registry write access can also reassign names. Protect backups and the previous key as carefully as the active one. Treat an issuer adapter running under the signer account as trusted code. Give the DNS provider credentials to an independent issuance service if the adapter only forwards a CSR.

## Private configuration

Build with `pnpm --filter @octoboard/mcp-authority build --release`. Use the resulting `target/release/octoboard-mcp-authority` binary. Choose a private local directory (mode 0700 and umask 077 on Unix) with a single owning service account. Restrict inherited ACLs on Windows. Use a fixed lower-case DNS suffix as `ZONE`, without the wildcard label. Use disposable test names and a local CA for rehearsal.

| File under `DIRECTORY` | Contents |
| --- | --- |
| `registry.sqlite` | Private device registry and durable revocations. Preserve its zone across restarts. |
| `channel.pem` | Certificate chain for the signer's own DNS name, leaf first, and its separate private key. |
| `issuer.pem` | PEM trust anchors for the public wildcard issuer. |
| `wildcard.pem` | Complete leaf-first PEM chain and matching ECDSA P-256 private key. The only subject alternative name must be `*.ZONE`. |
| `previous.pem` | Last still-valid bundle saved by the renewal script when replacing it. |

Run `octoboard-mcp-authority provision DIRECTORY ZONE` once for an empty registry. It refuses to replace an existing file. Use the [private operator interface](../apps/mcp-authority/README.md) for controlled enrollment. Never recreate a missing registry on restart. Bring back the latest authoritative state, including retired and revoked keys.

Run `octoboard-mcp-authority check DIRECTORY ZONE CANDIDATE` to check a proposed wildcard bundle against the local configuration. Start with `octoboard-mcp-authority serve DIRECTORY ZONE IP:PORT`. Configure the [device endpoint](../packages/mcp-device/README.md) with the signer's socket address, authenticated name and channel trust anchors independently of the relay. Keep channel and wildcard key pairs distinct. Monitor the channel certificate's validity separately and restart the service after changing channel credentials or trust roots.

The listener admits at most 32 simultaneous exchanges and 64 starts in a rolling second.
An excess connection closes before a worker starts. Alongside the certificate check every minute,
the service reports cumulative counts of completed exchanges (including failures), failures,
refusals and reload checks, current and peak workers, and mean exchange time in microseconds.
This includes setup, proof and network time. Monitor changes in failures and refusals separately.
An early disconnect can fail an exchange even when the certificate is healthy. See
[relay budgets](mcp-costs.md) for the cost of a new channel.

## Renewal and recovery

Use [renew.sh](../apps/mcp-authority/deployment/renew.sh) with OpenSSL 3 or later. The four arguments are the private directory, DNS suffix, an absolute path to an issuer adapter, and the path to the authority binary. The adapter reads the public PEM CSR on standard input. It must authorize that zone, perform issuance, return only the leaf-first PEM chain on standard output and exit nonzero on failure. Keep any provider diagnostics and credentials out of that stream. No public CA or DNS account is configured by this repository.

The script calls `renewal-status DIRECTORY ZONE` before generating a key. Missing credentials at initial issuance and a matching certificate chain with 30 days or less remaining return `due`. A longer-lived chain returns `current`. The earliest expiry in the supplied chain controls renewal. A configuration error stops the run. The 30-day window assumes a longer certificate lifetime. Check that assumption and issuer limits before enabling a timer with a short-lived CA.

On a Linux signer, install the [service](../apps/mcp-authority/deployment/octoboard-mcp-renew.service) and [timer](../apps/mcp-authority/deployment/octoboard-mcp-renew.timer) together. Supply the signer account, paths and environment file specified by the service. Set `DIRECTORY`, `ZONE` and `ISSUER_ADAPTER` there. Provision the registry, channel and roots first. Run the service manually once and check the resulting bundle before enabling the daily timer. Serialize manual runs with scheduled work. Alert on failed jobs, reload refusals and approaching expiry.

The signer checks for a replacement once a minute. A rejected candidate leaves the current in-memory pair active until it expires. A pending proof against an old chain cannot authorize the replacement. A signer outage stops new connections. Existing HTTP connections may continue. To roll back, check `previous.pem` again, copy it to an owner-only temporary file in the same directory and atomically rename the copy over `wildcard.pem`. Verify fresh connections on two distinct enrolled names after the reload. Never restore a compromised key or roll back the registry to restore a certificate.

## Local verification

Run `pnpm test:rust --locked -p octoboard-mcp-device -p octoboard-mcp-authority`. The tests use controlled identities and a test CA. The supported external profile is TLS 1.3 with X25519, TLS_AES_128_GCM_SHA256 and HTTP/1.1. An offer of HTTP/2 alone fails. Keep-alive can carry multiple requests on one signed connection. This profile excludes resumption, early data, certificate compression and a retry handshake.

For a process rehearsal, use a separate local CA, a disposable issuer adapter and loopback addresses. Confirm two ordinary clients validate both hostnames, route swaps fail, a held HTTP connection survives stopping the signer and a fresh connection requires it. Reject a mismatched renewal and verify a valid replacement without restarting the devices. Verify that removing one device's authority blocks fresh connections only for that device. This exercise does not establish public certificate trust, network reachability or production isolation.
