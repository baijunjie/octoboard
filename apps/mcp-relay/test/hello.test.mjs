import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { test } from "node:test";
import { Hello, MAX_HELLO } from "../ingress/hello.mjs";
import { clientHello, record, labelA, zone } from "./relayTestSupport.mjs";

test("ClientHello can be split inside TLS headers, across TLS records and across TCP reads", () => {
  const hello = clientHello();
  const records = [
    record(hello.subarray(0, 1), 0x301),
    record(hello.subarray(1, 3)),
    record(hello.subarray(3, 22)),
    record(hello.subarray(22)),
  ];
  const payload = Buffer.concat([...records, Buffer.from([23, 3, 3, 0, 2, 0xab, 0xcd])]);
  const parsed = new Hello();
  for (const byte of payload.subarray(0, -12)) assert.equal(parsed.push(Buffer.of(byte), zone), undefined);
  const { label, bytes } = parsed.push(payload.subarray(-12), zone);
  assert.equal(label, labelA);
  assert.deepEqual(bytes, payload);
  assert.equal(parsed.remaining, MAX_HELLO - payload.length);
});

test("TLS ingress accepts one opaque SNI label in its own zone and requires TLS 1.3", () => {
  const host = labelA + "." + zone;
  for (const options of [
    { hosts: [] },
    { hosts: [host, host] },
    { hosts: [labelA + ".other.test"] },
    { hosts: ["prefix." + host] },
    { hosts: [host + "."] },
    { hosts: [host + ":443"] },
    { hosts: [host.toUpperCase()] },
    { hosts: [host.replace(".", "\x00.")] },
    { duplicateSni: true },
    { versions: [0x303] },
    { versions: [] },
    { versions: [0x304], duplicateVersion: true },
  ]) {
    assert.throws(() => new Hello().push(record(clientHello(options)), zone), /Invalid TLS ClientHello/, JSON.stringify(options));
  }
  assert.equal(new Hello().push(record(clientHello({ versions: [0x7a7a, 0x304, 0x303] })), zone).label, labelA);
});

test("bounds on TLS record sizes, fragmentation and handshake lengths fail closed", () => {
  const hello = clientHello();
  const truncatedExtension = Buffer.from(hello.subarray(0, -1));
  truncatedExtension.writeUIntBE(truncatedExtension.length - 4, 1, 3);
  const hugeHandshake = Buffer.from([1, 0xff, 0xff, 0xff, 1]);
  for (const bytes of [
    Buffer.from("CONNECT other.test:443 HTTP/1.1\r\n\r\n"),
    Buffer.from([23, 3, 3, 0, 1, 3]),
    Buffer.from([22, 3, 2, 0, 1, 3]),
    Buffer.from([22, 3, 3, 0, 0]),
    Buffer.from([22, 3, 3, 0xff, 0xff]),
    Buffer.alloc(MAX_HELLO + 1),
    record(hugeHandshake),
    record(Buffer.concat([Buffer.of(2), hello.subarray(1)])),
    record(truncatedExtension),
    Buffer.concat(Array.from(hello.subarray(0, 65), (byte) => record(Buffer.of(byte)))),
  ]) {
    assert.throws(() => new Hello().push(bytes, zone), /Invalid TLS ClientHello/);
  }
});
