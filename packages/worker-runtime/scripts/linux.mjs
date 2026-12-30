import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

export async function linuxBinary(arch, directory) {
  if (!["arm64", "amd64"].includes(arch)) throw new Error("Select arm64 or amd64");
  const name = "workerd-linux-" + (arch === "amd64" ? "64" : arch);
  const { devDependencies: { workerd } } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
  const lock = parse(readFileSync(new URL("../../../pnpm-lock.yaml", import.meta.url), "utf8"));
  const { integrity } = lock.packages[`@cloudflare/${name}@${workerd}`].resolution;
  const response = await fetch(`https://registry.npmjs.org/@cloudflare/${name}/-/${name}-${workerd}.tgz`, { redirect: "error", signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error("Could not download pinned Linux workerd");
  const input = new Uint8Array(await response.arrayBuffer());
  if ("sha512-" + createHash("sha512").update(input).digest("base64") !== integrity) throw new Error("Linux workerd integrity mismatch");
  const binary = execFileSync("tar", ["-xzOf", "-", "package/bin/workerd"], { input, maxBuffer: 256 * 1024 * 1024 });
  writeFileSync(join(directory, "workerd"), binary, { mode: 0o555, flag: "wx" });
}
