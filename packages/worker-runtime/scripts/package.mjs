import { build } from "esbuild";
import { env } from "node:process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { vpsConfig } from "./config.mjs";
import { linuxBinary } from "./linux.mjs";

const root = dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const services = { relay: "../../apps/mcp-relay", direct: "../../apps/direct-worker", push: "../../apps/push-worker", fixture: "fixture" };

export async function packageService(service, output, arch, relaySettings) {
  if (!Object.hasOwn(services, service)) throw new Error("Choose a registered service");
  const source = resolve(root, services[service]);
  const config = JSON.parse(readFileSync(join(source, "wrangler.jsonc")));
  if (relaySettings) {
    if (service !== "relay") throw new Error("Relay settings require the relay service");
    const { origin, zone } = await import("../../../apps/mcp-relay/src/protocol.mjs");
    const { RELAY_ORIGIN, RELAY_ZONE } = relaySettings;
    if (!origin(RELAY_ORIGIN) || !zone(RELAY_ZONE)) throw new Error("Invalid public relay origin or zone");
    Object.assign(config.vars, { RELAY_ORIGIN, RELAY_ZONE });
  }
  const deployment = JSON.parse(readFileSync(join(source, "deployment/vps.json")));
  const capnp = vpsConfig(config, deployment);
  const result = await build({
    entryPoints: [join(source, config.main)], bundle: true, write: false, format: "esm", external: ["cloudflare:workers"],
  });
  if (!output) return;
  mkdirSync(output, { recursive: true });
  const directory = mkdtempSync(join(output, service + "-"));
  writeFileSync(join(directory, "worker.mjs"), result.outputFiles[0].contents);
  writeFileSync(join(directory, "wrangler.jsonc"), JSON.stringify({ ...config, main: "worker.mjs", no_bundle: true }, null, 2) + "\n");
  writeFileSync(join(directory, "service.capnp"), capnp);
  for (const name of ["entry.mjs", "peer.mjs", "limits.mjs"]) copyFileSync(join(root, "src", name), join(directory, name));
  copyFileSync(join(root, "Dockerfile"), join(directory, "Dockerfile"));
  copyFileSync(join(root, "Dockerfile.dockerignore"), join(directory, "Dockerfile.dockerignore"));
  if (arch) await linuxBinary(arch, directory);
  return directory;
}

if (import.meta.main) {
  const [service, arch, option, extra] = process.argv.slice(2);
  if (extra || (option && (option !== "--relay-settings" || !["amd64", "arm64"].includes(arch))) || (arch && !["arm64", "amd64", "--check"].includes(arch))) throw new Error("usage: package-service <service> [arm64|amd64|--check] [--relay-settings]");
  if (arch === "--check") await packageService(service);
  else console.log(await packageService(service, join(root, "dist"), arch, option ? env : undefined));
}
