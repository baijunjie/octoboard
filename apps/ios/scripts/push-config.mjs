import { readFileSync } from "node:fs";
import { readEnvFile } from "../../../scripts/lib/env.mjs";

export function releasePushConfig() {
  const settings = readEnvFile(".env.production");
  const config = validatedPushConfig(settings);
  for (const key of ["OCTOBOARD_PUSH_ENABLED", "OCTOBOARD_PUSH_ORIGIN", "OCTOBOARD_APS_ENVIRONMENT"]) {
    requireMatch(key, settings[key], ".env.production");
  }
  requireMatch("OCTOBOARD_PUSH_TOPIC", config.topic, "iOS bundle ID");
  return config;
}

function requireMatch(key, expected, source) {
  const value = process.env[key];
  if (value && value !== expected) {
    throw new Error(`${key} mismatch: environment=${JSON.stringify(value)}, ${source}=${JSON.stringify(expected)}`);
  }
}

export function validatedPushConfig(env, checkOnly = false) {
  const project = readFileSync(new URL("../project.yml", import.meta.url), "utf8");
  const app = project.match(/^ {2}Octoboard:\r?\n((?: {4}.*\r?\n|\r?\n)+)/m)?.[1];
  const topic = app?.match(/^ +PRODUCT_BUNDLE_IDENTIFIER: ([\w.-]+)\s*$/m)?.[1];
  if (!topic || (env.OCTOBOARD_PUSH_TOPIC && env.OCTOBOARD_PUSH_TOPIC !== topic)) {
    throw new Error("Push topic must match the iOS app bundle ID");
  }
  const { OCTOBOARD_PUSH_ENABLED: enabled, OCTOBOARD_PUSH_ORIGIN: origin } = env;
  const environment = env.OCTOBOARD_APS_ENVIRONMENT || (checkOnly ? "production" : undefined);
  if (checkOnly && !origin && (enabled || "NO") === "NO") {
    if (environment !== "production" && environment !== "development") throw new Error("Invalid APNs environment");
    return { enabled: "NO", origin: "", environment, topic };
  }
  if (enabled !== "YES" || environment !== "production" || !origin) {
    throw new Error("Distribution requires push enabled, a push origin and production APNs");
  }
  checkPushOrigin(origin, checkOnly);
  return { enabled, origin, environment, topic };
}

// Distribution and its desktop companion must sign exactly the same canonical origin.
function checkPushOrigin(origin, checkOnly = false) {
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.origin !== origin || url.port === "0" ||
    url.hostname.length > 253 || !url.hostname.includes(".") ||
    !url.hostname.split(".").every((label) => label.length <= 63 && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label)) ||
    /(^|[.-])(localhost|sandbox|staging|test|development|invalid|local)([.-]|$)/.test(url.hostname) ||
    (!checkOnly && /(^|\.)example\.(org|net|com)$/.test(url.hostname)) || /^\d+$/.test(url.hostname.split(".").at(-1))) {
    throw new Error("Expected a canonical production HTTPS origin");
  }
}
