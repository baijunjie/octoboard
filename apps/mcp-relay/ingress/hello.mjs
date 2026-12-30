import { Buffer } from "node:buffer";
import { route } from "../src/protocol.mjs";

export const MAX_HELLO = 32 * 1024;

function requireField(value) {
  if (!value) throw new Error("Invalid TLS ClientHello");
}

class Fields {
  constructor(bytes) {
    this.bytes = bytes;
  }

  take(size) {
    requireField(this.bytes.length >= size);
    const value = this.bytes.subarray(0, size);
    this.bytes = this.bytes.subarray(size);
    return value;
  }

  number(width) {
    return this.take(width).readUIntBE(0, width);
  }

  list(width) {
    return this.take(this.number(width));
  }

  end() {
    requireField(!this.bytes.length);
  }
}

function serverName(hello, zone) {
  const fields = new Fields(hello);
  requireField(fields.number(2) === 0x303);
  fields.take(32);
  requireField(fields.list(1).length <= 32);
  const suites = fields.list(2);
  requireField(suites.length && suites.length % 2 === 0 && fields.list(1).equals(Buffer.of(0)));
  const extensions = new Fields(fields.list(2));
  fields.end();
  const seen = new Set();
  let host;
  let tls13 = false;
  while (extensions.bytes.length) {
    const kind = extensions.number(2);
    requireField(!seen.has(kind) && seen.size < 128);
    seen.add(kind);
    const body = new Fields(extensions.list(2));
    if (kind === 0) {
      const names = new Fields(body.list(2));
      body.end();
      requireField(names.number(1) === 0);
      host = names.list(2).toString("latin1");
      names.end();
    } else if (kind === 43) {
      const versions = new Fields(body.list(1));
      body.end();
      while (versions.bytes.length) {
        if (versions.number(2) === 0x304) tls13 = true;
      }
    }
  }
  requireField(tls13 && route(host, zone));
  return host.slice(0, 32);
}

// Keep the original records for forwarding. Parsing reads only the first
// handshake message, even when the final TCP read contains subsequent records.
export class Hello {
  #buffer = Buffer.alloc(MAX_HELLO);
  #size = 0;
  #offset = 0;
  #records = [];
  #payload = 0;
  #length;

  push(bytes, zone) {
    requireField(bytes.length <= this.remaining);
    this.#buffer.set(bytes, this.#size);
    this.#size += bytes.length;
    while (this.#size - this.#offset >= 5) {
      const header = new Fields(this.#buffer.subarray(this.#offset, this.#offset + 5));
      requireField(header.number(1) === 22 && [0x301, 0x303].includes(header.number(2)));
      const size = header.number(2);
      const end = this.#offset + 5 + size;
      requireField(size && size <= 16384 && end <= MAX_HELLO && this.#records.length < 64);
      if (end > this.#size) break;
      this.#records.push(this.#buffer.subarray(this.#offset + 5, end));
      this.#offset = end;
      this.#payload += size;
      if (!this.#length && this.#payload >= 4) {
        const prefix = Buffer.concat(this.#records, 4);
        this.#length = prefix.readUIntBE(1, 3) + 4;
        requireField(prefix[0] === 1 && this.#length <= MAX_HELLO);
      }
      if (this.#payload >= this.#length) {
        const label = serverName(Buffer.concat(this.#records, this.#length).subarray(4), zone);
        return { label, bytes: this.#buffer.subarray(0, this.#size) };
      }
    }
    requireField(this.remaining > 0);
  }

  get remaining() {
    return MAX_HELLO - this.#size;
  }
}
