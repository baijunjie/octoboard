import { expect, it } from "vitest";

import { hostCarriesPort, savedHost } from "./port";

it.each(["example.local:3369", "192.0.2.7:22", "name:", "[fe80::1]:22", " name:22 "])("takes %s as a host with a port", (host) => {
  expect(hostCarriesPort(host)).toBe(true);
});

it.each(["example.local", "192.0.2.7", "fe80::1", "::1", "2001:db8::8a2e:370:7334", "[fe80::1]", ""])("takes %s as a host alone", (host) => {
  expect(hostCarriesPort(host)).toBe(false);
});

it("saves a host trimmed, and a bracketed IPv6 address without its brackets", () => {
  expect(savedHost(" example.local ")).toBe("example.local");
  expect(savedHost("[fe80::1]")).toBe("fe80::1");
  expect(savedHost("fe80::1")).toBe("fe80::1");
});
