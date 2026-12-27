# The push service in the Workers runtime itself, cut off from every network. No socket is declared, so nothing listens,
# and `internet`, which workerd would otherwise define as the public network, is the scripted APNs: no service here is
# a network. Run through `run.mjs`, which also has the system deny network access to the process.

using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "check", worker = .check),
    (name = "internet", worker = .apns),
    (name = "limiter", worker = .limiter),
    # workerd offers the SQL API only for storage on disk. `run.mjs` names the directory and removes it.
    (name = "state", disk = (writable = true)),
  ],
);

const compatibilityDate :Text = "2026-09-21";

const check :Workerd.Worker = (
  modules = [
    (name = "runtime-check/check.mjs", esModule = embed "check.mjs"),
    (name = "src/index.mjs", esModule = embed "../src/index.mjs"),
    (name = "src/apns.mjs", esModule = embed "../src/apns.mjs"),
    (name = "src/config.mjs", esModule = embed "../src/config.mjs"),
    (name = "src/device-token.mjs", esModule = embed "../src/device-token.mjs"),
    (name = "src/encoding.mjs", esModule = embed "../src/encoding.mjs"),
    (name = "src/fields.mjs", esModule = embed "../src/fields.mjs"),
    (name = "src/limits.mjs", esModule = embed "../src/limits.mjs"),
    (name = "src/request.mjs", esModule = embed "../src/request.mjs"),
    (name = "src/service.mjs", esModule = embed "../src/service.mjs"),
    (name = "src/state.mjs", esModule = embed "../src/state.mjs"),
  ],
  compatibilityDate = .compatibilityDate,
  globalOutbound = "internet",
  bindings = [
    (name = "APNS", service = "internet"),
    (name = "RATE_LIMITER", service = "limiter"),
    (name = "PUSH_STATE", durableObjectNamespace = "ProbedState"),
    (name = "PUSH_MODE", text = "on"),
    (name = "REGISTRATION", text = "on"),
    (name = "BLOCKED_KEYS", text = ""),
    (name = "PUSH_ORIGIN", text = "https://push.example.test"),
    (name = "APNS_ENVIRONMENT", text = "sandbox"),
    (name = "APNS_TOPIC", text = "dev.example.octoboard"),
    (name = "APNS_TEAM_ID", text = "FAKETEAM01"),
    (name = "APNS_KEY_ID", text = "FAKEKEY001"),
    # Made for the run by `run.mjs`.
    (name = "APNS_KEY", fromEnvironment = "CHECK_APNS_KEY"),
    (name = "APNS_PUBLIC_KEY", fromEnvironment = "CHECK_APNS_PUBLIC_KEY"),
    (name = "TOKEN_KEY", fromEnvironment = "CHECK_TOKEN_KEY"),
    (name = "DAEMON_ADMISSION", text = "open"),
    (name = "CHECK_COUNT", fromEnvironment = "CHECK_COUNT"),
    (name = "CHECK_PUBLIC_KEY", fromEnvironment = "CHECK_DAEMON_KEY"),
    (name = "DAEMON_PRIVATE_KEY", fromEnvironment = "CHECK_DAEMON_PRIVATE_KEY"),
  ],
  durableObjectNamespaces = [(className = "ProbedState", uniqueKey = "octoboard-push-runtime-check", enableSql = true)],
  durableObjectStorage = (localDisk = "state"),
);

const apns :Workerd.Worker = (
  modules = [(name = "fake-apns.mjs", esModule = embed "fake-apns.mjs")],
  compatibilityDate = .compatibilityDate,
  globalOutbound = "internet",
);

const limiter :Workerd.Worker = (
  modules = [(name = "limiter.mjs", esModule = embed "limiter.mjs")],
  compatibilityDate = .compatibilityDate,
  globalOutbound = "internet",
);
