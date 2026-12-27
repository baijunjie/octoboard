import { build } from "esbuild";
import { convertV4MiniflareOptions } from "miniflare";
import { readFileSync } from "node:fs";

const template = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));

export async function bundle(entry) {
  const result = await build({ entryPoints: [entry], bundle: true, write: false, format: "esm", external: ["cloudflare:workers"] });
  return result.outputFiles[0].text;
}

export function options(script, bindings, local) {
  const [object] = template.durable_objects.bindings;
  return convertV4MiniflareOptions({
    ...local, cf: false, logRequests: false,
    workers: [{
      name: "direct", modules: true, script, compatibilityDate: template.compatibility_date,
      bindings: { ...template.vars, ...bindings },
      durableObjects: { [object.name]: { className: object.class_name, useSQLite: true } },
      ratelimits: Object.fromEntries(template.ratelimits.map(({ name, ...limit }) => [name, limit])),
    }],
  });
}
