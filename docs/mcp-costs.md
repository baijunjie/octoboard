# MCP relay budgets

Start with the [TLS passthrough relay](mcp-relay.md) and TCP ingress on the VPS. Use DNS only.
Keep the signer separately administered. Leave [Direct](../apps/direct-worker/README.md) and
[Push](../apps/push-worker/README.md) where they are. This keeps MCP forwarding off the shared
Workers account. The agent's requests and responses cross the relay for the entire connection.

## Controls

| Boundary | Initial limit | When reached |
| --- | --- | --- |
| Device registration | 20 attempts per 10 seconds per source and separately per device label | HTTP 429 before registration. The edge buckets are local to each placement. |
| TCP ingress | 256 simultaneous connections and 128 starts per rolling second per process | Close excess sockets before opening WSS. |
| Relay | 2,048 sockets including control connections, eight streams per device | Refuse new streams. Pending registrations and streams have a 15-second deadline. |
| DATA bandwidth | 4 MiB per device and 16 MiB per live relay object per one-second window, both directions combined | Close the stream that would exceed the limit. |
| DATA per device | `RELAY_DEVICE_DAY_BYTES` = 100,000,000 per UTC day | Close the over-budget stream. Other devices retain their own allowances. |
| DATA across the service | `RELAY_MONTH_WARN_BYTES` = 3 TB, `RELAY_MONTH_MAX_BYTES` = 5 TB per UTC month, both legs | Emit one warning on crossing. Stop forwarding frames that would exceed the ceiling. |
| [Signer](mcp-signer.md) | 32 concurrent exchanges, 64 starts per rolling second | Refuse new channels. Existing TLS connections need no signer. |
| [Daemon](../apps/daemon/PROTOCOL.md#connecting-and-calling-tools) | Eight simultaneous requests and 60 per rolling minute per daemon | HTTP 429 after authorization, before dispatch to MCP. Slow down and stagger retries. |

Use positive decimal byte strings in the [shared configuration](../apps/mcp-relay/wrangler.jsonc).
The warning must be below the ceiling. Use identical values on both sites for a
[move](worker-builds.md#mcp-relay-handoff). The daily account charges upstream plus downstream.
The monthly estimate doubles that sum for the two relay legs. Quotas apply before forwarding each
complete frame. A lost response can still mean a successful write. Check its outcome before retrying.

The relay writes a device row and a total in the same transaction for each admitted DATA frame.
This preserves exact counters over hibernation and migration. A managed writer also checks ownership
in that transaction. Time cannot move the current window backwards. Old monthly rows are validated
and replaced on the first admitted frame of a new month. Idle tunnels need no periodic writes.
The shorter bandwidth windows reset on object eviction or a move. Daemon limits survive a tunnel
reconnect and reset on process restart. They cover all apps and include discovery and long waits.
The loopback listener has a separate path even when a third party forwards it.

Poll `metrics()` on the private `Relay` object binding for the current placement. It reports
`serving`, online `tunnels` and `streams`, UTC `month`, `upstream` and `downstream` DATA bytes,
two-leg `charged` bytes, `warning` and `remaining` bytes. Alarm on the warning flag and remaining
headroom. Do not enable request logging to collect it. The threshold also emits a fixed warning
on the crossing frame. Budget the monitoring RPC and its reads separately. Compare with the host's
actual interface and provider counters, including rejected traffic, control channels, TLS, headers,
heartbeats and unrelated services. These counters can differ substantially from DATA.

Use separate alarms for ingress connections and bytes, signer failures, Direct admission and Push
submissions. Limit public traffic at the host too. At a warning, pause enrollment and investigate the
growth. Stop ingress and close existing connections if the actual allowance is at risk. Never clear the ledger or switch origins to
recover. Quota becomes available in the next window. A placement change preserves the durable counts.

## Local measurements

One loopback comparison used workerd 1.20261001.1, Miniflare 5.20261001.0-alpha, a private CA,
two disposable daemons and a private test adapter for instrumentation. The VPS column used native
workerd. Hybrid used the same TCP ingress with a local Workers simulation. No request went to a hosted provider. These are samples from
debug binaries on a development machine, without WAN delay.

| Workload | VPS passthrough | Hybrid passthrough |
| --- | ---: | ---: |
| Two tunnels idle for 32 s, bytes through relay socket, both directions | 270 | 270 |
| First small call, ms | 45.7 | 34.0 |
| Next eight on one connection, median ms | 1.46 | 1.95 |
| Eight new connections, median ms | 13.30 | 18.86 |
| Twelve fresh connections across both devices, total ms | 60 | 70 |
| Peak observed relay runtime RSS, MiB, sampled around this run | 44 | 66 |
| Relay runtime CPU time through the final quota probe, seconds | 0.21 | 0.26 |

The burst completed about 200 and 171 new connections per second respectively over those short
intervals. Sustained rates must respect the rolling limits. The native signer used about 11 MiB RSS
and 0.06–0.07 CPU seconds. Its peak was 12 workers. Each secure run recorded 21 successful exchanges,
three deliberately cancelled channels, one idle certificate check and no refusals at the first
minute sample. The means including failures were 9.8 and 12.0 ms. A separate local certificate check
including process startup took 4.7–7.8 ms. The fixture process also ran the client, ingress, proxies
and instrumentation. Its largest sampled RSS was 172 MiB. Process totals include startup.

In a separate run eight 20,000-byte exchanges used a padded JSON request and a 148-byte response.
One connection needed one authenticated signing channel for eight calls. Fresh connections needed
eight. Each channel transferred about 4.32 kB over TLS including a 394-byte test chain. Actual
public chains and latency must be measured again.

| Eight exchanges | Admitted DATA bytes | DATA frames | Incoming object messages | Object upgrades |
| --- | ---: | ---: | ---: | ---: |
| VPS, reused | 165,206 | 26 | 54 | 1 |
| Hybrid, reused | 165,205 | 26 | 54 | 1 |
| Hybrid, fresh | 173,868 | 48 | 112 | 8 |

A revision wait on a quiet session timed out after 20 seconds with a 959-byte response body.
It used 1,645 DATA bytes. Ten polls spaced two seconds apart returned 9,600 bytes of bodies
and used 15,500 DATA bytes. The relay object was evicted and reloaded during the wait in
both passthrough runs. Polling kept the object resident for the sample. Residency alone cannot establish billed
active time. At 128 MB a continuously active object consumes about 2.5 GB-s per 20 seconds,
shared across simultaneous calls. Check hosted duration and hibernation separately. Twenty-four
continuous 20-second waits produce 103,680 HTTP requests per day. A reused passthrough stream
avoids a separate Worker request for each call.

With reduced thresholds of 2,100 daily and 3,000/8,000 monthly bytes the relay warned once at 3,780,
refused an additional stream's DATA on the first device, admitted the second and held at 7,482 when
the next frame would cross the monthly ceiling. A 23-attempt registration burst produced HTTP 429s.
A Direct signaling exchange and a simulated Push binding still worked. Separate clock-controlled
checks covered recovery and handoff. The first application constraint on small reused calls was the
61st request in one minute. A second daemon remained accessible.

In a separate two-device [relay handoff](worker-builds.md#mcp-relay-handoff) on loopback,
both clients kept their URLs and tokens. The two moves took 3.17 and 5.96 seconds from drain
until both devices reconnected. With traffic limits enabled, the times were 3.70 and 6.74 seconds.
Each measurement includes reconnect jitter. The local TCP route selector bypassed DNS convergence.
The daemon recorded each interrupted write once, even when the client received no response.

## Thirty-day operating estimate

At 1,000 devices making 200 calls a day with 20 kB combined per call, payload is 120 GB or 240 GB
over two legs. Scaling the measured VPS groups gives about 248 GB of charged DATA. The relay socket
saw about 257 GB extrapolated including outer framing on its two WSS connections. Keep local hops
separate from provider-billed traffic. Budget about 3.24 GB for 750,000 signing channels, or 25.9 GB
with six million new connections. At 200 bytes in one direction every 30 seconds, 1,000 online
devices add 17.28 GB that way. The idle sample included two devices and the bridge.
No idle DATA was charged.

Use the [Workers price list](https://developers.cloudflare.com/workers/platform/pricing/) and
[Durable Objects price list](https://developers.cloudflare.com/durable-objects/platform/pricing/).
The model below counts one object request per upgrade plus incoming messages divided by 20,
and two KV writes per DATA frame. Add registrations, retries, probes, ownership reads, alarm
invocations, alarm writes, rollover deletes, storage and any extra index or replacement charges.
A Worker request reaches the hybrid relay per new ingress connection. Include other applications on the same account.

| Placement | Monthly hosted Worker requests / object equivalents / KV writes for calls | Illustrative monthly charge |
| --- | --- | --- |
| VPS passthrough | 0 / 0 / 0 | USD 0 incremental forwarding within the existing VPS allowance |
| Hybrid, eight calls per connection | 0.75 M / 2.775 M / 39 M | USD 5.45 on Paid |
| Hybrid, fresh connections | 6 M / 10.2 M / 72 M | USD 31.50 on Paid |

The Paid examples assume another 0.3 M object equivalents and 3 M writes for Direct and Push,
all other dimensions within included usage, a USD 5 account minimum, USD 0.15 per additional
million object equivalents above 1 M and USD 1 per additional million writes above 50 M.
Round excess units up. These are planning examples before the extra items above. They exclude
signer hosting, any new domain or issuer fee and VPS overages. A separate signer may have a
recurring cost. Price and approve it before public rollout.

Even the reused hybrid example needs about 1.3 million KV writes per day. Free allows 100,000
SQLite writes per day shared across the account. Push's planning reserve is 61,250 and Direct's
remaining allocation is 38,750 including margin. The first obstacle to sharing that account is
storage writes. There is no reserved Free capacity for MCP forwarding. Account exhaustion can
interrupt unrelated services despite independent application limits.

A scripted Push send with a 100 ms provider delay occupied one object call for 101–103 ms for
both success and a network failure. A timeout took about 10 seconds. With transfer control active
the first send read five additional KV entries and subsequent attempts four, with no additional
KV writes. At 2,000 non-overlapping sends a day, allow about 25 GB-s at 100 ms or 2,500 GB-s
if all time out, plus about 8,000 control reads. Measure actual provider and shared-account usage.

Limit initial isolated trials to the measured two devices and six simultaneous fresh connections
each. Start with a two-vCPU, 1 GiB deployment envelope and verify under load before increasing it.
The observed host inventory of six vCPUs, 8 GB RAM and 20,000 GB monthly transfer is not a free
capacity measurement. Verify port ownership, existing load, transfer direction and reset dates,
CPU throttling, memory peaks, certificate sizes, signer isolation and headroom on that host before
enabling public access. The thousand-device example is a cost calculation only.
