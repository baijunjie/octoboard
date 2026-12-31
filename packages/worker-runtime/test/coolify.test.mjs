import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("each Coolify Worker recipe owns one service and passes that Worker's runtime settings", () => {
  const workerApps = { direct: "direct-worker", push: "push-worker", relay: "mcp-relay" };
  for (const [target, app] of Object.entries(workerApps)) {
    const recipe = parse(read("../coolify/" + target + ".yaml"));
    const binding = JSON.parse(read("../../../apps/" + app + "/deployment/vps.json"));
    assert.deepEqual(Object.keys(recipe.services), [target]);
    const service = recipe.services[target];
    assert.deepEqual(Object.keys(service.environment).sort(), [...binding.environment].sort(), target);
    assert.ok(service.volumes.includes(target + "-state:/state"), target);
    assert.ok(Object.hasOwn(recipe.volumes, target + "-state"), target);
  }
});

test("Coolify Workers omit transfer settings unless an operator supplies them", () => {
  for (const target of ["direct", "push", "relay"]) {
    const { services } = parse(read("../coolify/" + target + ".yaml"));
    assert.equal(services[target].environment.TRANSFER_SITE, null, target);
    assert.equal(services[target].environment.TRANSFER_KEY, null, target);
  }
});

test("Coolify keeps MCP device TLS traffic on the dedicated ingress", () => {
  const { services } = parse(read("../coolify/ingress.yaml"));
  assert.deepEqual(Object.keys(services), ["ingress"]);
  assert.equal(services.ingress.labels["traefik.tcp.routers.octoboard-mcp.tls.passthrough"], "true");
  assert.match(services.ingress.labels["traefik.tcp.routers.octoboard-mcp.rule"], /^HostSNIRegexp\(/);
  assert.equal(services.ingress.ports, undefined);
});

test("Coolify automatic deployment only accepts pushes to main", () => {
  const workflow = parse(read("../../../.github/workflows/coolify.yml"));
  assert.deepEqual(Object.keys(workflow.on), ["push"]);
  assert.deepEqual(workflow.on.push.branches, ["main"]);
});

test("Coolify mounts each service's credentials from its own fixed, read-only host directory", () => {
  for (const service of ["ingress", "relay", "direct", "push"]) {
    const { services } = parse(read("../coolify/" + service + ".yaml"));
    const mount = services[service].volumes.find((volume) => volume.target === "/run/credentials");
    assert.ok(mount, service);
    assert.equal(mount.type, "bind", service);
    assert.equal(mount.source, "/srv/octoboard/" + service + "/credentials", service);
    assert.equal(mount.read_only, true, service);
    assert.equal(mount.bind?.create_host_path, false, service);
  }
});
