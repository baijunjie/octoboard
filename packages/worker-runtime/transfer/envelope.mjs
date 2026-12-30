const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const protocol = "octoboard-transfer-v1";
const ivSize = 12;

export function requireTransfer(condition) {
  if (!condition) throw new Error("State transfer refused");
}

function json(_name, value) {
  const valid = value === null || typeof value === "string" || typeof value === "boolean" || Number.isSafeInteger(value)
    || Array.isArray(value) || (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype);
  requireTransfer(valid);
  return value;
}

// The same transport can carry both directions. A packet is only valid for its original recipient and operation.
export class TransferChannel {
  #secret;
  #scope;
  #out;
  #in;

  constructor({ service, deployment, schema, site, peer, secret }) {
    requireTransfer([service, deployment, site, peer].every((x) => typeof x === "string" && x.length > 0 && x.length <= 128));
    requireTransfer(site !== peer && Number.isSafeInteger(schema) && schema > 0);
    requireTransfer(secret instanceof Uint8Array && secret.length === 32);
    this.#secret = secret.slice();
    this.#scope = [protocol, service, deployment, schema];
    this.#out = [site, peer];
    this.#in = [peer, site];
  }

  get identity() {
    return JSON.stringify([...this.#scope, ...this.#out]);
  }

  #parameters(iv, route, kind) {
    const additionalData = encoder.encode(JSON.stringify([...this.#scope, ...route, kind]));
    return { name: "AES-GCM", iv, additionalData };
  }

  async seal(kind, message) {
    try {
      const key = await crypto.subtle.importKey("raw", this.#secret, "AES-GCM", false, ["encrypt"]);
      const iv = crypto.getRandomValues(new Uint8Array(ivSize));
      const bytes = encoder.encode(JSON.stringify(message, json));
      const sealed = await crypto.subtle.encrypt(this.#parameters(iv, this.#out, kind), key, bytes);
      const packet = new Uint8Array(ivSize + sealed.byteLength);
      packet.set(iv);
      packet.set(new Uint8Array(sealed), ivSize);
      return packet;
    } catch {
      throw new Error("State transfer refused");
    }
  }

  async open(kind, packet) {
    try {
      requireTransfer(packet instanceof Uint8Array && packet.length > ivSize + 16);
      const key = await crypto.subtle.importKey("raw", this.#secret, "AES-GCM", false, ["decrypt"]);
      const iv = packet.subarray(0, ivSize);
      const body = await crypto.subtle.decrypt(this.#parameters(iv, this.#in, kind), key, packet.subarray(ivSize));
      const message = JSON.parse(decoder.decode(body), json);
      requireTransfer(Number.isSafeInteger(message.epoch) && message.epoch > 0 && typeof message.id === "string" && message.id.length === 36);
      return message;
    } catch {
      throw new Error("State transfer refused");
    }
  }
}
