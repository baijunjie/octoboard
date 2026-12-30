import assert from "node:assert/strict";
import { test } from "node:test";
import { deploy } from "../scripts/deploy.mjs";

const settings = {
  COOLIFY_ORIGIN: "https://deploy.example.test",
  COOLIFY_TOKEN: "disposable-deploy-token",
  COOLIFY_UUID: "disposable-relay-uuid",
};

test("the deploy token queues exactly one resource over HTTPS without following redirects", async (t) => {
  const send = t.mock.method(globalThis, "fetch", async () => Response.json({
    deployments: [{ resource_uuid: settings.COOLIFY_UUID, deployment_uuid: "disposable-deployment" }],
  }));
  await deploy(settings);
  assert.equal(send.mock.callCount(), 1);
  const [url, options] = send.mock.calls[0].arguments;
  assert.equal(url, settings.COOLIFY_ORIGIN + "/api/v1/deploy");
  assert.equal(options.redirect, "error");
  assert.equal(options.method, "POST");
  assert.equal(new Headers(options.headers).get("Authorization"), "Bearer " + settings.COOLIFY_TOKEN);
  assert.deepEqual(JSON.parse(options.body), { uuid: settings.COOLIFY_UUID });
});

test("unsafe deploy settings are rejected before sending a request", async (t) => {
  const send = t.mock.method(globalThis, "fetch", () => assert.fail("Invalid settings reached Coolify"));
  for (const override of [
    { COOLIFY_ORIGIN: "http://deploy.example.test" },
    { COOLIFY_ORIGIN: "https://admin@deploy.example.test" },
    { COOLIFY_ORIGIN: "https://deploy.example.test/projects" },
    { COOLIFY_TOKEN: "" },
    { COOLIFY_UUID: "relay,ingress" },
  ]) {
    await assert.rejects(deploy({ ...settings, ...override }), /Invalid Coolify deployment settings/);
  }
  assert.equal(send.mock.callCount(), 0);
});

test("an API refusal fails the deployment request even with a successful HTTP status", async (t) => {
  const send = t.mock.method(globalThis, "fetch");
  const cases = [
    [Response.redirect("https://another.example.test"), /Coolify returned HTTP 302/],
    [new Response(null, { status: 403 }), /Coolify returned HTTP 403/],
    [Response.json({ deployments: [] }), /Coolify did not confirm the requested deployment/],
    [Response.json({ deployments: [{ resource_uuid: settings.COOLIFY_UUID }] }), /Coolify did not confirm the requested deployment/],
    [Response.json({
      deployments: [{ resource_uuid: "another-disposable-resource", deployment_uuid: "disposable-deployment" }],
    }), /Coolify did not confirm the requested deployment/],
  ];
  for (const [response, error] of cases) {
    send.mock.mockImplementationOnce(async () => response);
    await assert.rejects(deploy(settings), error);
  }
});
