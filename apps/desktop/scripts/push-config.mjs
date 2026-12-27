import { releasePushConfig, validatedPushConfig } from "../../ios/scripts/push-config.mjs";

export function pushConfig() {
  const env = process.env;
  const release = env.OCTOBOARD_RELEASE_PUSH;
  if (release && release !== "1") throw new Error("OCTOBOARD_RELEASE_PUSH must be 1 or empty");
  if (!release && !env.OCTOBOARD_PUSH_ENABLED && !env.OCTOBOARD_PUSH_ORIGIN && !env.OCTOBOARD_APS_ENVIRONMENT && !env.OCTOBOARD_PUSH_TOPIC) return "";
  const { origin, topic, environment } = release ? releasePushConfig() : validatedPushConfig(env);
  return JSON.stringify({ origin, topic, environment });
}
