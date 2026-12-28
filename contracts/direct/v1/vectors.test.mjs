import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import { createHash, createHmac, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import { vectors } from "./vectors.mjs";

const read = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url)));
const fixture = read("vectors.json");
const schema = read("wire.schema.json");
const valid = new Ajv2020({ strictTypes: false }).compile(schema);
const bytes = (text) => Buffer.from(text, "base64url");
const sha = (data) => createHash("sha256").update(data).digest();
const accepts = (key, data, signature) => verify(null, data,
  createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: key } }), bytes(signature));

test("the signed fixtures are reproducible and each record matches the closed v1 schema", () => {
  assert.deepEqual(fixture, vectors());
  const { invitation, pair, reconnect, refusals } = fixture;
  for (const value of [
    invitation, ...[pair, reconnect].flatMap((item) => [...item.admission, ...item.signals, ...item.peer]),
    ...refusals.map(({ peer }) => peer), { v: 1, error: "limited" },
  ]) {
    assert.ok(valid(value), JSON.stringify(valid.errors));
    assert.equal(valid({ ...value, payload: "forbidden" }), false);
  }
  assert.deepEqual(JSON.parse(bytes(fixture.uri.split("/").at(-1))), invitation);
  assert.ok(accepts(invitation.computer, bytes(fixture.invitation_signed_bytes), invitation.signature));
  assert.equal(pair.peer.at(-1).body.room, reconnect.admission[0].room);
  assert.equal(pair.peer[0].body.client, reconnect.admission[0].client);
  assert.equal(pair.peer.at(-1).body.device, reconnect.peer[0].body.device);
});

test("both roles prove the same exchange with independent admission, identity and probe signatures", () => {
  for (const attempt of [fixture.pair, fixture.reconnect]) {
    assert.deepEqual(sha(bytes(attempt.transcript)), bytes(attempt.exchange));
    for (const [index, role] of ["computer", "client"].entries()) {
      const { signed_bytes: inputs, probes, signals, admission } = attempt;
      const record = admission[index];
      const key = index === 0 ? record.room : record.client;
      assert.ok(accepts(key, bytes(inputs.admission[index]), record.signature));
      const [offer, proof] = signals.filter((signal) => signal.role === role);
      for (const signal of [offer, proof]) {
        assert.ok(accepts(key, bytes(inputs.signal[signals.indexOf(signal)]), signal.signature));
        assert.equal(signal.context.room, record.room);
        assert.equal(signal.context.attempt, admission[1].nonce);
        assert.ok(!JSON.stringify(signal).includes(fixture.invitation.secret));
        assert.ok(!JSON.stringify(signal).includes(fixture.invitation.admission_seed));
      }
      const { identity, signature, mac } = offer.body;
      assert.ok(accepts(identity, bytes(inputs.offer[index]), signature));
      if (attempt === fixture.pair) {
        assert.equal(createHmac("sha256", bytes(fixture.invitation.secret)).update(bytes(inputs.offer[index])).digest("base64url"), mac);
      } else {
        assert.equal(mac, null);
      }
      const message = (kind) => sha(Buffer.concat([
        Buffer.from(kind === 0 ? "Octoboard Direct v1 proof\0" : "Octoboard Direct v1 probe\0"),
        Buffer.from([index]), bytes(attempt.exchange),
      ]));
      assert.deepEqual(message(0), bytes(inputs.proof[index]));
      assert.deepEqual(message(1), bytes(inputs.probe[index]));
      assert.equal(proof.body.exchange, attempt.exchange);
      assert.ok(accepts(identity, message(0), proof.body.signature));
      assert.equal(accepts(identity, message(1), proof.body.signature), false);
      assert.ok(accepts(identity, message(1), bytes(probes[index]).subarray(1).toString("base64url")));
      assert.equal(accepts(identity, message(0), signals[2 + index].body.signature), false);
    }
  }
});

function canonicalFrame(purpose, record) {
  const canonical = JSON.stringify(record, (_, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  });
  return Buffer.from("octoboard-direct/v1/" + purpose + "\0" + canonical);
}

function authenticated({ signature, ...record }, key) {
  return accepts(key, canonicalFrame("signal", record), signature);
}

test("v1 peers remember higher signed maxima and reject a later decrease", () => {
  const { reconnect, version_changes: changes } = fixture;
  assert.deepEqual(changes.map(({ signal, expected }) => [signal.role, expected]), [
    ["client", "accept"], ["client", "incompatible"], ["computer", "accept"],
  ]);
  assert.deepEqual(changes[0].after, changes[1].saved);
  for (const { saved, signal, expected, after } of changes) {
    const { context, role, body: { signature, mac, ...body } } = signal;
    assert.ok(valid(signal));
    const maximum = role === "computer" ? "computer_max" : "client_max";
    const admissionKey = role === "computer" ? reconnect.admission[0].room : reconnect.admission[1].client;
    assert.equal(mac, null);
    assert.equal(body.identity, role === "computer" ? saved.grant.computer : reconnect.signals[0].body.identity);
    assert.ok(authenticated(signal, admissionKey));
    assert.ok(accepts(body.identity, canonicalFrame("offer", { context, role, body }), signature));
    for (const { grant, grant_hash } of [saved, after]) {
      assert.deepEqual(sha(canonicalFrame("grant", grant)), bytes(grant_hash));
    }
    if (expected === "accept") {
      assert.equal(saved.grant[maximum], 1);
      assert.equal(body.max_version, 2);
      assert.deepEqual(after.grant, { ...saved.grant, [maximum]: 2, version: Math.min(1, body.max_version) });
      assert.notEqual(saved.grant_hash, after.grant_hash);
    } else {
      assert.ok(body.max_version < saved.grant[maximum]);
      assert.deepEqual(after, saved);
    }
  }
});

test("both endpoints reject invalid inner evidence despite valid admission signatures", () => {
  const { pair } = fixture;
  for (const role of ["computer", "client"]) {
    const entries = fixture.inner_refusals.filter(({ signal }) => signal.role === role);
    assert.deepEqual(entries.map(({ reason }) => reason), ["identity", "mac", "role", "kind", "exchange", "pin"]);
  }
  for (const { reason, signal, pinned } of fixture.inner_refusals) {
    const attempt = reason === "pin" ? fixture.reconnect : pair;
    const index = signal.role === "computer" ? 0 : 1;
    const admission = attempt.admission[index];
    assert.ok(valid(signal), reason);
    assert.ok(authenticated(signal, index === 0 ? admission.room : admission.client), reason);
    const { body } = signal;
    const offer = attempt.signals[1 - index].body;
    const identity = offer.identity;
    switch (reason) {
      case "pin":
        assert.notEqual(pinned, body.identity);
        assert.ok(accepts(body.identity, bytes(attempt.signed_bytes.offer[index]), body.signature));
        break;
      case "identity":
        assert.equal(accepts(identity, bytes(pair.signed_bytes.offer[index]), body.signature), false);
        break;
      case "mac":
        assert.notEqual(body.mac, offer.mac);
        assert.ok(accepts(identity, bytes(pair.signed_bytes.offer[index]), body.signature));
        break;
      case "exchange":
        assert.notEqual(body.exchange, pair.exchange);
        break;
      case "role":
      case "kind":
        assert.equal(accepts(identity, bytes(pair.signed_bytes.proof[index]), body.signature), false);
        assert.ok(accepts(identity, bytes(reason === "role" ? pair.signed_bytes.proof[1 - index] : pair.signed_bytes.probe[index]), body.signature));
        break;
      default: assert.fail(reason);
    }
  }
});

test("a substituted offer cannot reuse its admission signature", () => {
  const original = fixture.pair.signals[0];
  const key = fixture.pair.admission[1].client;
  assert.ok(authenticated(original, key));
  for (const { field, value } of fixture.substitutions) {
    const copy = structuredClone(original);
    const path = field.split(".");
    const property = path.pop();
    path.reduce((object, part) => object[part], copy)[property] = value;
    assert.equal(authenticated(copy, key), false, field);
  }
});

test("the sealed LAN endpoint is optional and restricted to a computer proof for a marked attempt", () => {
  const { signals } = fixture.pair;
  for (const { name, phase, attempt, lan, valid: expected } of fixture.lan_cases) {
    const signal = signals[phase];
    const marked = { ...signal, context: { ...signal.context, attempt } };
    assert.equal(valid({ ...marked, body: { ...signal.body, lan } }), expected, name);
    if (expected) {
      assert.ok(valid(marked), JSON.stringify(valid.errors));
      assert.equal(valid({ ...marked, body: { ...signal.body, lan: null } }), false, "null ciphertext");
    }
  }
});

test("profiles accept only bounded display data and offers cannot carry application bytes", () => {
  const enrollment = structuredClone(fixture.pair.peer[0]);
  for (const kind of ["phone", "tablet", "computer", "unknown"]) {
    enrollment.body.profile.kind = kind;
    assert.ok(valid(enrollment));
  }
  for (const kind of ["owner", "Phone", "computer ", "", null]) {
    enrollment.body.profile.kind = kind;
    assert.equal(valid(enrollment), false);
  }
  enrollment.body.profile.kind = "unknown";
  for (const name of ["", "x".repeat(65), "x\ny"]) {
    enrollment.body.profile.name = name;
    assert.equal(valid(enrollment), false);
  }
  const offer = structuredClone(fixture.pair.signals[0]);
  offer.body.payload = "data";
  assert.equal(valid(offer), false);
  delete offer.body.payload;
  offer.body.candidates.push(fixture.reconnect.signals[1].body.candidates[0]);
  assert.equal(valid(offer), false);
});

test("daemon examples validate against the generated control protocol", () => {
  const output = JSON.parse(readFileSync(new URL("../../protocol/control-output.schema.json", import.meta.url)));
  const oneOf = output.$defs.Event.oneOf.filter((event) => event.properties.type.const.startsWith("direct_") || event.properties.type.const === "error");
  const validate = new Ajv2020({ strictTypes: false, validateFormats: false }).compile({ $defs: output.$defs, oneOf });
  const { refusals, ...examples } = read("management.json");
  assert.deepEqual(refusals, fixture.management_refusals);
  for (const example of Object.values(examples)) {
    assert.ok(validate(example), JSON.stringify(validate.errors));
  }
  assert.equal(examples.roster_full.code, "direct_limit");
  assert.equal(examples.service_limited.result.failure, "service_limited");
  const invalid = structuredClone(examples.service_limited);
  invalid.result.failure = examples.roster_full.code;
  assert.equal(validate(invalid), false);
  assert.equal(examples.invitation.result.uri, fixture.uri);
  assert.equal(examples.invitation.result.pairing, fixture.pairing);
});

test("only an ordered reveal of the committed comparison nonce can produce a code", () => {
  const { pair, peer_refusals: refusals } = fixture;
  function check(records) {
    const [enroll, challenge, reveal] = records.map((record) => record.body);
    if (challenge.kind !== "challenge" || reveal?.kind !== "reveal") return false;
    return sha(bytes(reveal.Nc)).equals(bytes(enroll.commitment));
  }
  assert.ok(check(pair.peer));
  assert.deepEqual(pair.peer.map(({ body }) => body.kind), ["enroll", "challenge", "reveal", "committed", "approved"]);
  const input = Buffer.from("octoboard-direct/v1/code\0" + JSON.stringify({
    Nc: pair.peer[2].body.Nc, Ns: pair.peer[1].body.Ns, exchange: pair.exchange,
  }));
  assert.deepEqual(input, bytes(pair.code_input));
  const value = createHmac("sha256", bytes(fixture.invitation.secret)).update(input).digest().readUInt32BE();
  assert.equal(pair.code, String(value % 1000000).padStart(6, "0"));
  for (const { reason, records } of refusals) {
    assert.ok(records.every((record) => valid(record)), reason);
    assert.equal(check(records), false, reason);
  }
});

test("the signed SSH invitation preserves UTF-8 and raw malformed inputs fail before admission", () => {
  const { invitation, signed_bytes: input, uri } = fixture.ssh;
  assert.ok(valid(invitation));
  assert.match(invitation.ssh, /^octoboard\+ssh:\/\//);
  assert.ok(bytes(input).includes(Buffer.from("Büro 東京")));
  assert.deepEqual(JSON.parse(bytes(uri.split("/").at(-1))), invitation);
  assert.ok(accepts(invitation.computer, bytes(input), invitation.signature));
  for (const { reason, text } of fixture.malformed) {
    const parsed = JSON.parse(text);
    if (reason === "duplicate") assert.notEqual(JSON.stringify(parsed), text);
    else assert.equal(valid(parsed), false, reason);
  }
  assert.deepEqual(fixture.invalid_keys.map(({ reason }) => reason),
    ["zero", "identity", "order_2", "order_8", "mixed_order", "noncanonical"]);
  for (const { key } of fixture.invalid_keys) {
    assert.equal(bytes(key).length, 32);
    assert.equal(accepts(key, bytes(input), invitation.signature), false);
  }
});

test("worker refusals bind the admitted room and keep replay state through clock skew", () => {
  const admission = fixture.pair.admission[1];
  for (const entry of fixture.worker_refusals) {
    assert.ok(valid({ v: 1, error: entry.error }));
    if (entry.reason === "expired") assert.equal(entry.at, admission.expires_at + 30000);
    if (entry.reason === "spent_nonce") assert.equal(entry.error, "replay");
    if (entry.reason === "cross_room") assert.notEqual(entry.registered, admission.room);
  }
});

test("remote time bounds allow skew without extending local limits or trusting a different grant", () => {
  const { invitation, pair, reconnect } = fixture;
  for (const { record, at, expected } of fixture.remote_time) {
    const start = record === "invitation" ? invitation.issued_at : pair.now;
    const end = record === "invitation" ? invitation.expires_at : pair.signals[0].context.deadline;
    assert.equal(at < start - 30000 ? "future" : at >= end + 30000 ? "expired" : "current", expected);
  }
  assert.equal(pair.signals[0].context.deadline - pair.now, 12000);
  assert.equal(invitation.expires_at - invitation.issued_at, 120000);
  const [downgrade, other] = fixture.reconnect_refusals;
  assert.deepEqual(downgrade.signal, reconnect.signals[0]);
  assert.ok(downgrade.signal.body.max_version < downgrade.saved_client_max);
  assert.ok(valid(other.peer));
  assert.equal(other.authenticated_device, reconnect.peer[0].body.device);
  assert.notEqual(other.peer.body.device, other.authenticated_device);
});
