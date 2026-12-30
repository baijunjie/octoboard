const quote = JSON.stringify;

function requireKeys(record, keys) {
  if (!record || Object.keys(record).some((key) => !keys.includes(key))) throw new Error("Unsupported Worker configuration");
}

// Support only the bindings whose semantics are implemented on both targets. New Wrangler features need an explicit mapping.
export function vpsConfig(config, deployment) {
  requireKeys(config, ["name", "main", "compatibility_date", "vars", "keep_vars", "workers_dev", "preview_urls", "observability", "migrations", "durable_objects", "ratelimits"]);
  requireKeys(deployment, ["environment"]);
  requireKeys(config.durable_objects, ["bindings"]);
  requireKeys(config.observability, ["enabled"]);
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(config.name ?? "") || !/^\d{4}-\d{2}-\d{2}$/.test(config.compatibility_date ?? "")
    || config.workers_dev !== false || config.preview_urls !== false || config.keep_vars !== true || config.observability.enabled !== false) {
    throw new Error("Unexpected service metadata or exposure");
  }
  if (!Array.isArray(deployment.environment) || !Array.isArray(config.migrations) || !Array.isArray(config.durable_objects.bindings)
    || !config.vars || typeof config.vars !== "object" || Array.isArray(config.vars)) throw new Error("Unsupported Worker configuration");
  const names = new Set(["VPS_RULES", "VPS_LIMITS"]);
  const bindings = [];
  const bind = (name, kind, value) => {
    if (!/^[A-Z][A-Z0-9_]*$/.test(name ?? "") || names.has(name) || typeof value !== "string") throw new Error("Invalid or duplicate binding");
    names.add(name);
    if (kind) bindings.push(`(name=${quote(name)}, ${kind}=${quote(value)})`);
  };
  for (const [name, value] of Object.entries(config.vars)) bind(name, "text", value);
  for (const name of deployment.environment) bind(name, "fromEnvironment", name);

  const namespaces = [];
  function namespace(className) {
    if (!/^[A-Z][A-Za-z0-9]*$/.test(className ?? "")) throw new Error("Invalid Durable Object class");
    namespaces.push(`(className=${quote(className)}, uniqueKey=${quote(config.name + "-" + className)}, enableSql=true)`);
  }
  const [migration] = config.migrations;
  requireKeys(migration, ["tag", "new_sqlite_classes"]);
  if (!Array.isArray(migration.new_sqlite_classes)) throw new Error("Unsupported storage migration");
  const classes = new Set(migration.new_sqlite_classes);
  if (config.migrations.length !== 1 || classes.size !== migration.new_sqlite_classes.length || !classes.size || classes.has("VpsLimits")) throw new Error("Unsupported storage migration");
  for (const object of config.durable_objects.bindings) {
    requireKeys(object, ["name", "class_name"]);
    if (!classes.delete(object.class_name)) throw new Error("Expected a SQLite Durable Object");
    namespace(object.class_name);
    bind(object.name, "durableObjectNamespace", object.class_name);
  }
  if (classes.size) throw new Error("Missing Durable Object binding");

  const rules = {};
  const ids = new Set();
  if (!Array.isArray(config.ratelimits) || !config.ratelimits.length) throw new Error("Missing rate limits");
  for (const rule of config.ratelimits) {
    requireKeys(rule, ["name", "namespace_id", "simple"]);
    requireKeys(rule.simple, ["limit", "period"]);
    const { period, limit } = rule.simple;
    if (!Number.isSafeInteger(limit) || limit <= 0 || ![10, 60].includes(period) || !/^\d+$/.test(rule.namespace_id) || ids.has(rule.namespace_id)) throw new Error("Invalid or shared rate limit");
    ids.add(rule.namespace_id);
    bind(rule.name, null, rule.name);
    bindings.push(`(name=${quote(rule.name)}, service=(name="app", entrypoint="VpsRateLimit", props=(json=${quote(quote({ name: rule.name }))})))`);
    rules[rule.name] = rule.simple;
  }
  namespace("VpsLimits");
  bindings.push('(name="VPS_LIMITS", durableObjectNamespace="VpsLimits")', `(name="VPS_RULES", json=${quote(quote(rules))})`);
  const modules = ["entry.mjs", "worker.mjs", "peer.mjs", "limits.mjs"].map((file) => `(name=${quote(file)}, esModule=embed ${quote(file)})`);
  return `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name="app", worker=(
      compatibilityDate=${quote(config.compatibility_date)},
      modules=[${modules.join(",\n        ")}],
      bindings=[${bindings.join(",\n        ")}],
      durableObjectNamespaces=[${namespaces.join(",\n        ")}],
      durableObjectStorage=(localDisk="storage")
    )),
    (name="storage", disk=(writable=true))
  ],
  sockets=[(name="https", service="app", https=(tlsOptions=(
    minVersion=tls1Dot2,
    keypair=(privateKey=embed "/key.pem", certificateChain=embed "/chain.pem")
  )))]
);
`;
}
