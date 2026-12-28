// Public deterministic test inputs. No credentials or network access are needed.
import { Buffer } from "node:buffer";
import { argv } from "node:process";
import { createHash, createHmac, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { writeFileSync } from "node:fs";

const enc = (bytes) => bytes.toString("base64url");
const dec = (text) => Buffer.from(text, "base64url");
const sha = (...parts) => createHash("sha256").update(Buffer.concat(parts)).digest();
const sample = (label) => sha(Buffer.from("fixture/" + label));
const key = (label) => createPrivateKey({
  format: "der", type: "pkcs8",
  key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), sample(label)]),
});
const pub = (label) => createPublicKey(key(label)).export({ format: "jwk" }).x;
const signature = (label, data) => enc(sign(null, data, key(label)));

// The fixture vocabulary contains only ASCII property names and safe integers.
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((name) => [name, sorted(value[name])]));
}
const json = (value) => Buffer.from(JSON.stringify(sorted(value)));
const frame = (purpose, value) => Buffer.concat([Buffer.from("octoboard-direct/v1/" + purpose + "\0"), json(value)]);
const signed = (purpose, label, value) => ({ ...value, signature: signature(label, frame(purpose, value)) });
const issued = 1800000000000;
const origin = "wss://direct.example.org";
const secret = sample("invitation secret");
const invitation = signed("invitation", "computer", {
  v: 1, name: "Studio", computer: pub("computer"), origin, room: pub("pair computer"),
  admission_seed: enc(sample("pair client")), secret: enc(secret), issued_at: issued, expires_at: issued + 120000, ssh: null,
});

function binaryOffer(offer) {
  const parts = [offer.identity, offer.challenge, offer.fingerprint].map(dec);
  for (const family of [4, 6]) {
    const candidate = offer.candidates.find(({ ip }) => dec(ip).length === (family === 4 ? 4 : 16));
    if (!candidate) {
      parts.push(Buffer.from([0]));
      continue;
    }
    const port = Buffer.alloc(2);
    port.writeUInt16BE(candidate.port);
    parts.push(Buffer.from([family]), dec(candidate.ip), port);
  }
  return Buffer.concat(parts);
}

const device = enc(sha(frame("device", pub("client"))));
const roles = ["computer", "client"];

function attempt(mode, now) {
  const pair = mode === "pair";
  const room = pub(mode + " computer");
  const client = pub(mode + " client");
  const admission = roles.map((role) => signed("admission", mode + " " + role, {
    v: 1, role, mode, room, origin, client, nonce: enc(sample(mode + " nonce " + role)), expires_at: now + 30000,
  }));
  const context = {
    v: 1, mode, room, origin, deadline: now + 12000, attempt: admission[1].nonce,
    invitation: pair ? enc(sha(json(invitation))) : null,
  };
  const binding = sha(frame("binding", context));
  const signal = (role, body) => signed("signal", mode + " " + role, { context, role, body });
  const offers = roles.map((role, i) => {
    const candidates = [{ ip: enc(Buffer.from([192, 0, 2, i + 1])), port: 41000 + i }];
    if (pair) candidates.push({ ip: enc(Buffer.from("20010db800000000000000000000000" + (i + 1), "hex")), port: 42000 + i });
    const body = {
      kind: "offer", max_version: 1, identity: pub(role), challenge: enc(sample(mode + " challenge " + role)),
      fingerprint: enc(sample(mode + " certificate " + role)), candidates,
    };
    const bytes = frame("offer", { context, role, body });
    return signal(role, {
      ...body, signature: signature(role, bytes),
      mac: pair ? enc(createHmac("sha256", secret).update(bytes).digest()) : null,
    });
  });
  const transcript = Buffer.concat([
    Buffer.from("Octoboard Direct v1 introduction\0"), binding, ...offers.map(({ body }) => binaryOffer(body)),
  ]);
  const hash = sha(transcript);
  const exchange = enc(hash);
  const message = (kind, index) => sha(Buffer.from("Octoboard Direct v1 " + (kind === 0 ? "proof" : "probe") + "\0"), Buffer.from([index]), hash);
  const proofs = roles.map((role, i) => signal(role, {
    kind: "proof", exchange, signature: signature(role, message(0, i)),
  }));
  const probes = roles.map((role, i) => enc(Buffer.concat([Buffer.from([0]), sign(null, message(1, i), key(role))])));
  const Nc = enc(sample("client comparison nonce"));
  const Ns = enc(sample("computer comparison nonce"));
  const codeInput = frame("code", { exchange, Nc, Ns });
  const code = (createHmac("sha256", secret).update(codeInput).digest().readUInt32BE() % 1000000)
    .toString().padStart(6, "0");
  const signals = [offers[1], offers[0], proofs[1], proofs[0]];
  const peer = (body) => ({ v: 1, exchange, body });
  return {
    now, admission, signals,
    binding: enc(binding), transcript: enc(transcript), exchange, probes,
    signed_bytes: {
      admission: admission.map(({ signature: _, ...record }) => enc(frame("admission", record))),
      signal: signals.map(({ signature: _, ...record }) => enc(frame("signal", record))),
      offer: offers.map(({ role, body: { signature: _, mac: _mac, ...body } }) => enc(frame("offer", { context, role, body }))),
      proof: roles.map((_, i) => enc(message(0, i))),
      probe: roles.map((_, i) => enc(message(1, i))),
    },
    peer: pair
      ? [peer({ kind: "enroll", commitment: enc(sha(dec(Nc))), profile: { name: "Blue client", kind: "computer" }, client: pub("reconnect client") }),
        peer({ kind: "challenge", Ns }), peer({ kind: "reveal", Nc }), peer({ kind: "committed" }),
        peer({ kind: "approved", device, room: pub("reconnect computer") })]
      : [peer({ kind: "resume", device }), peer({ kind: "ready", device })],
    code_input: pair ? enc(codeInput) : null, code: pair ? code : null,
  };
}

function versionChanges(reconnect) {
  const higher = (original) => {
    const { context, role, body: { signature: _, mac: _mac, ...body } } = original;
    body.max_version = 2;
    return signed("signal", "reconnect " + role, {
      context, role, body: { ...body, signature: signature(role, frame("offer", { context, role, body })), mac: null },
    });
  };
  const state = (computer_max, client_max) => {
    const grant = {
      origin, computer: pub("computer"), device, room: reconnect.admission[0].room,
      version: 1, computer_max, client_max,
    };
    return { grant, grant_hash: enc(sha(frame("grant", grant))) };
  };
  const [client, computer] = reconnect.signals;
  return [
    { saved: state(1, 1), signal: higher(client), expected: "accept", after: state(1, 2) },
    { saved: state(1, 2), signal: client, expected: "incompatible", after: state(1, 2) },
    { saved: state(1, 1), signal: higher(computer), expected: "accept", after: state(2, 1) },
  ];
}

// Authenticate even the hostile records with the corresponding test admission
// key. The receiving endpoint must independently check the inner evidence.
function innerRefusals(pair, reconnect, role) {
  const index = roles.indexOf(role);
  const [offer, proof] = pair.signals.filter((signal) => signal.role === role);
  const resign = (original, change) => {
    const { signature: _, ...record } = structuredClone(original);
    change(record);
    return signed("signal", "pair " + role, record);
  };
  return [
    ["identity", resign(offer, (m) => { m.body.signature = proof.body.signature; })],
    ["mac", resign(offer, (m) => { m.body.mac = enc(sample("unrelated")); })],
    ["role", resign(proof, (m) => { m.body.signature = signature(role, dec(pair.signed_bytes.proof[1 - index])); })],
    ["kind", resign(proof, (m) => { m.body.signature = signature(role, dec(pair.signed_bytes.probe[index])); })],
    ["exchange", resign(proof, (m) => { m.body.exchange = reconnect.exchange; })],
  ].map(([reason, signal]) => ({ reason, signal, expected: "invalid" })).concat([
    { reason: "pin", signal: reconnect.signals[1 - index], pinned: pub("different " + role), expected: "mismatch" },
  ]);
}

function negativeCases(pair, reconnect) {
  const bad = enc(sample("unrelated"));
  const [enroll, challenge, reveal] = pair.peer;
  const encoding = json(invitation).toString();
  const invalidKey = (hex) => enc(Buffer.from(hex, "hex"));
  return {
    remote_time: [
      { record: "invitation", at: invitation.issued_at - 30000, expected: "current" },
      { record: "invitation", at: invitation.issued_at - 30001, expected: "future" },
      { record: "invitation", at: invitation.expires_at + 29999, expected: "current" },
      { record: "invitation", at: invitation.expires_at + 30000, expected: "expired" },
      { record: "attempt", at: pair.now - 30000, expected: "current" },
      { record: "attempt", at: pair.now + 30000, expected: "current" },
      { record: "attempt", at: pair.now + 42000, expected: "expired" },
    ],
    reconnect_refusals: [
      { reason: "downgrade", saved_client_max: 2, signal: reconnect.signals[0], expected: "incompatible" },
      { reason: "different_grant", authenticated_device: device,
        peer: { ...reconnect.peer[0], body: { kind: "resume", device: bad } }, expected: "invalid" },
    ],
    version_changes: versionChanges(reconnect),
    invalid_keys: [
      { reason: "zero", key: enc(Buffer.alloc(32)) },
      { reason: "identity", key: invalidKey("01" + "00".repeat(31)) },
      { reason: "order_2", key: invalidKey("ec" + "ff".repeat(30) + "7f") },
      { reason: "order_8", key: invalidKey("c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a") },
      { reason: "mixed_order", key: invalidKey("95" + "99".repeat(31)) },
      { reason: "noncanonical", key: invalidKey("ed" + "ff".repeat(30) + "7f") },
    ],
    malformed: [
      { reason: "duplicate", text: '{"v":1,' + encoding.slice(1) },
      { reason: "padding", text: encoding.replace(invitation.room, invitation.room + "=") },
      { reason: "trailing bits", text: encoding.replace(invitation.room, invitation.room.slice(0, -1) + "B") },
    ],
    inner_refusals: [...innerRefusals(pair, reconnect, "client"), ...innerRefusals(pair, reconnect, "computer")],
    peer_refusals: [
      { reason: "order", records: [enroll, reveal] },
      { reason: "repeat", records: [enroll, challenge, challenge] },
      { reason: "commitment", records: [enroll, challenge, { ...reveal, body: { kind: "reveal", Nc: bad } }] },
    ],
    worker_refusals: [
      { reason: "disabled", at: pair.now, http: 503, error: "disabled" },
      { reason: "version", at: pair.now, http: 400, error: "incompatible" },
      { reason: "expired", at: pair.admission[1].expires_at + 30000, http: 401, error: "expired" },
      { reason: "spent_nonce", at: pair.now, http: 409, error: "replay" },
      { reason: "cross_room", at: pair.now, registered: reconnect.admission[0].room, http: 403, error: "invalid" },
      { reason: "occupied", at: pair.now, http: 409, error: "busy" },
      { reason: "offline", at: pair.now, http: 409, error: "offline" },
      { reason: "rate", at: pair.now, http: 429, error: "limited" },
    ],
  };
}

// The schema, Worker and Rust tests all read these wire cases.
function lanCases() {
  const nonce = (marker) => enc(Buffer.concat([Buffer.from(marker), Buffer.alloc(24, 0xff)]));
  const marked = nonce("OB-LAN01");
  const sealed = enc(Buffer.alloc(22, 0xa5));
  return [
    ["computer proof", 3, marked, sealed, true],
    ["client offer", 0, marked, sealed, false],
    ["computer offer", 1, marked, sealed, false],
    ["client proof", 2, marked, sealed, false],
    ["unmarked attempt", 3, nonce("OB-LAN00"), sealed, false],
    ["short ciphertext", 3, marked, enc(Buffer.alloc(21)), false],
    ["long ciphertext", 3, marked, enc(Buffer.alloc(23)), false],
    ["noncanonical ciphertext", 3, marked, sealed.slice(0, -1) + "B", false],
  ].map(([name, phase, attempt, lan, valid]) => ({ name, phase, attempt, lan, valid }));
}

export function vectors() {
  const pair = attempt("pair", issued + 1000);
  const reconnect = attempt("reconnect", issued + 150000);
  const { signature: _, ...unsigned } = invitation;
  const withSsh = { ...unsigned, name: "Büro 東京", ssh: "octoboard+ssh://me@server.example:22?name=B%C3%BCro" };
  const alternative = signed("invitation", "computer", withSsh);
  return {
    ssh: { invitation: alternative, signed_bytes: enc(frame("invitation", withSsh)), uri: "octoboard+direct://v1/" + enc(json(alternative)) },
    v: 1, invitation, pairing: enc(sample("management handle")), uri: "octoboard+direct://v1/" + enc(json(invitation)),
    invitation_signed_bytes: enc(frame("invitation", unsigned)),
    pair, reconnect,
    lan_cases: lanCases(),
    ...negativeCases(pair, reconnect),
    management_refusals: [
      ["consumed", "direct_replay"], ["withdrawn", "direct_cancelled"], ["expired", "direct_expired"],
      ["disabled", "direct_disabled"], ["disconnected", "direct_cancelled"], ["deadline", "direct_expired"],
    ].map(([state, code]) => ({ state, code })),
    refusals: [
      { scenario: "cancel", action: "cancel", at: pair.now + 5000, expected: "cancelled" },
      { scenario: "reject", action: "reject", at: pair.now + 5000, expected: "rejected" },
      { scenario: "expired", action: "approve", at: invitation.expires_at, expected: "expired" },
      { scenario: "second decision", action: "approve", consumed: true, at: pair.now + 6000, expected: "replay" },
      { scenario: "revoked before dispatch", action: "resume", revoked: true, at: reconnect.now + 2000, expected: "revoked" },
    ].map((entry) => ({
      ...entry, peer: { v: 1, exchange: entry.action === "resume" ? reconnect.exchange : pair.exchange, body: { kind: "close", code: entry.expected } },
    })),
    substitutions: [
      ["role", "computer"], ["context.origin", "wss://other.example.org"], ["context.room", reconnect.admission[0].room],
      ["context.deadline", pair.now + 13000], ["context.attempt", reconnect.admission[1].nonce],
      ["body.max_version", 2], ["body.identity", pub("different client")], ["body.fingerprint", reconnect.signals[0].body.fingerprint],
      ["body.candidates.0.port", 41012], ["body.challenge", pair.signals[1].body.challenge],
      ["body.mac", enc(sample("incorrect secret"))],
    ].map(([field, value]) => ({ field, value, expected: "invalid" })),
  };
}

if (argv.includes("--write")) {
  writeFileSync(new URL("vectors.json", import.meta.url), JSON.stringify(vectors(), null, 2) + "\n");
}
