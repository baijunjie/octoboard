import { env } from "node:process";

// Coolify acknowledges queueing a deployment. A 200 can still describe an error for a resource.
export async function deploy({ COOLIFY_ORIGIN: origin, COOLIFY_TOKEN: token, COOLIFY_UUID: uuid }) {
  if (!origin || new URL(origin).protocol !== "https:" || new URL(origin).origin !== origin
    || !/^[a-zA-Z0-9_-]+$/.test(uuid ?? "") || !token?.trim()) throw new Error("Invalid Coolify deployment settings");
  const response = await fetch(origin + "/api/v1/deploy", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ uuid }),
  });
  if (!response.ok) throw new Error("Coolify returned HTTP " + response.status);
  const { deployments } = await response.json();
  if (!Array.isArray(deployments) || deployments.length !== 1 || deployments[0]?.resource_uuid !== uuid
    || !deployments[0].deployment_uuid) throw new Error("Coolify did not confirm the requested deployment");
  console.log("Coolify accepted the deployment. Check the resource's deployment log for the rollout result.");
}

if (import.meta.main) await deploy(env);
