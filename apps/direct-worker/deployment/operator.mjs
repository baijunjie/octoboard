import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { validOrigin } from "../src/origin.mjs";
import { check } from "./check.mjs";

const name = "octoboard-direct";
const className = "Rendezvous";

async function list(get, path) {
  const rows = [];
  for (let page = 1; page <= 1000; page++) {
    const result = await get(path + "?page=" + page);
    const info = result.result_info;
    if (!result.success || !Array.isArray(result.result) || result.result.some((row) => !row.id)) break;
    rows.push(...result.result);
    if (!info && path === "scripts") return rows;
    if (info?.page !== page || !Number.isSafeInteger(info.total_count)) break;
    if (rows.length === info.total_count) return rows;
    if (!result.result.length || rows.length > info.total_count) break;
  }
  throw new Error("Incomplete resource list");
}

export async function inventory(get, namespace) {
  const ids = [];
  const [worker, object] = await Promise.allSettled([
    list(get, "scripts").then((rows) => rows.some((row) => row.id === name)),
    list(get, "durable_objects/namespaces").then((rows) => {
      const matches = rows.filter((row) => row.id === namespace || row.script === name);
      ids.push(...matches.map((row) => row.id));
      if (matches.length === 0) return false;
      if (matches.length === 1 && matches[0].script === name && matches[0].class === className && (!namespace || matches[0].id === namespace)) return true;
      throw new Error("Unexpected namespace");
    }),
  ]);
  const state = (result) => result.status === "rejected" ? "unknown" : result.value ? "present" : "absent";
  return { worker: state(worker), namespace: state(object), ...(!namespace && { ids }) };
}

function expect(state, expected) {
  if (state.worker !== expected || state.namespace !== expected) {
    throw new Error("Worker " + state.worker + ", namespace " + state.namespace + ". Stop and inspect both resources.");
  }
}

export async function remove(run, inspect) {
  expect(await inspect(), "present");
  let ok;
  try {
    ok = run();
  } finally {
    expect(await inspect(), "absent");
  }
  if (!ok) throw new Error("CLI failed. Worker and namespace both absent. Check the domain separately.");
}

export function requireTerminal(input, output) {
  if (!input.isTTY || !output.isTTY) throw new Error("Mutations require terminal input and output");
}

export function requireOff(result, origin) {
  const bindings = result?.bindings;
  const value = (key) => bindings?.find((binding) => binding.name === key && binding.type === "plain_text")?.text;
  if (value("DIRECT_ORIGIN") !== origin || value("DIRECT_MODE") !== "off") throw new Error("Unverified shutdown or origin");
}

export function requireDeletion(action, settings) {
  if (!["delete", "delete-offline"].includes(action)) throw new Error("Invalid action");
  if (settings.name !== name || "account_id" in settings) throw new Error("Unexpected Direct configuration");
}

async function main([action, mode]) {
  const settings = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
  const origin = settings.vars.DIRECT_ORIGIN;
  if (!validOrigin(origin)) throw new Error("Invalid origin");
  if (action === "check") {
    if (!["off", "drain", "on"].includes(mode)) throw new Error("Supply the expected mode");
    return check(origin, mode);
  }
  const { DIRECT_ACCOUNT: account, DIRECT_CF_TOKEN: token, DIRECT_NAMESPACE: namespace, DIRECT_CONFIRM: confirm } = process.env;
  if (!/^[a-f0-9]{32}$/.test(account) || !token) throw new Error("Missing Direct account or credentials");
  const get = async (path) => {
    const res = await fetch("https://api.cloudflare.com/client/v4/accounts/" + account + "/workers/" + path, {
      redirect: "error", headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error("Inventory failed");
    return res.json();
  };
  const inspect = () => inventory(get, namespace);
  if (action !== "inspect" && !/^[a-f0-9]{32}$/.test(namespace)) throw new Error("Missing recorded namespace ID");
  if (action === "inspect") {
    const state = await inspect();
    console.log(state);
    if (state.worker !== state.namespace || state.worker === "unknown") process.exitCode = 1;
    return;
  }
  requireTerminal(process.stdin, process.stdout);
  requireDeletion(action, settings);
  if (confirm !== [action, account, origin, "off"].join("/")) throw new Error("Direct target confirmation missing");
  expect(await inspect(), "present");
  const current = await get("scripts/" + name + "/settings");
  if (!current.success) throw new Error("Cannot verify Worker settings");
  requireOff(current.result, origin);
  if (action === "delete") await check(origin, "off");
  const run = () => {
    const dir = mkdtempSync(join(tmpdir(), "direct-"));
    try {
      const file = join(dir, "wrangler.json");
      writeFileSync(file, JSON.stringify({ name, account_id: account }));
      const env = { PATH: process.env.PATH, HOME: dir, WRANGLER_SEND_METRICS: "false" };
      const version = spawnSync("wrangler", ["--version"], { cwd: dir, env, encoding: "utf8" });
      if (version.status !== 0 || version.stdout.trim() !== "4.137.0") throw new Error("Require Wrangler 4.137.0");
      return spawnSync("wrangler", ["delete", "--config", file], {
        cwd: dir, stdio: "inherit",
        env: { ...env, CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token },
      }).status === 0;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  return remove(run, inspect);
}

if (import.meta.main) {
  await main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
