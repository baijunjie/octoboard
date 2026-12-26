import { readFileSync } from "node:fs";
import { checkPushOrigin } from "../../ios/scripts/push-origin.mjs";

const inputs = ["OCTOBOARD_PUSH_ORIGIN", "IOS_PRODUCTION_PUSH_ORIGIN", "OCTOBOARD_PUSH_TOPIC", "OCTOBOARD_APS_ENVIRONMENT", "OCTOBOARD_PUSH_ENABLED"];

// Use the same deployment and independent approval as the TestFlight archive. Empty repository
// variables arrive as empty strings, including on the reusable Windows workflow.
export function pushConfig(env) {
  if (inputs.every((name) => !env[name])) return "";
  const { OCTOBOARD_PUSH_ORIGIN: origin, OCTOBOARD_PUSH_TOPIC: topic, OCTOBOARD_APS_ENVIRONMENT: environment } = env;
  const project = readFileSync(new URL("../../ios/project.yml", import.meta.url), "utf8");
  const bundle = project.match(/^ +PRODUCT_BUNDLE_IDENTIFIER: (\S+)\s*$/m)?.[1];
  if (!topic || topic !== bundle || environment !== "production" || env.OCTOBOARD_PUSH_ENABLED !== "YES"
    || !origin || origin !== env.IOS_PRODUCTION_PUSH_ORIGIN || !URL.canParse(origin)) {
    throw new Error("Incomplete desktop push settings or mismatch with TestFlight");
  }
  checkPushOrigin(origin);
  return JSON.stringify({ origin, topic, environment });
}
