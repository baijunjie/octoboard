import { request } from "node:https";
import { randomBytes } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519.js";
import { endpoint } from "../src/origin.mjs";
import { canonical, encode, utf8 } from "../src/wire.mjs";

function probe(url, authorization) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error("Direct TLS or upgrade check failed"));
    const req = request(url, {
      rejectUnauthorized: true, signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: authorization, Connection: "Upgrade", Upgrade: "websocket",
        "Sec-WebSocket-Key": randomBytes(16).toString("base64"), "Sec-WebSocket-Version": "13",
      },
    }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("error", fail);
      res.on("data", (chunk) => {
        body += chunk;
        if (body.length > 128) res.destroy(new Error("Oversized refusal"));
      });
      res.on("end", () => {
        try {
          const { v, error } = JSON.parse(body);
          if (v !== 1) return fail();
          resolve({ status: res.statusCode, error, retry: Number(res.headers["retry-after"] ?? 0) });
        } catch {
          fail();
        }
      });
    });
    req.on("error", fail);
    req.on("upgrade", (_, socket) => {
      socket.destroy();
      fail();
    });
    req.end();
  });
}

// A fresh client with no registered computer must never receive a socket.
export async function check(origin, mode, send = probe) {
  const url = endpoint(origin);
  const key = randomBytes(32);
  const unsigned = {
    v: 1, role: "client", mode: "reconnect", origin,
    room: encode(ed25519.getPublicKey(randomBytes(32))), client: encode(ed25519.getPublicKey(key)),
    nonce: encode(randomBytes(32)), expires_at: Date.now() + 30000,
  };
  const signature = encode(ed25519.sign(utf8("octoboard-direct/v1/admission\0" + canonical(unsigned)), key));
  const result = await send(url, "Direct " + encode(utf8(canonical({ ...unsigned, signature }))));
  if (mode === "off" ? result.status === 503 && result.error === "disabled" : result.status === 409 && result.error === "offline") return;
  if ([429, 503].includes(result.status)) {
    throw new Error("Unavailable. Retry after at least " + (result.retry || 60) + " seconds");
  }
  throw new Error("Unexpected Direct response");
}
