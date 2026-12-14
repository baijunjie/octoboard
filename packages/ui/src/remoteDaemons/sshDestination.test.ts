import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

import { DEFAULT_KEY_FILE, DEFAULT_SSH_PORT, hostAndPort, hostCarriesPort, savedHost, userAtHost } from "./sshDestination";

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

it("names a destination by what the entry holds, leaving out a user or a port it leaves to the SSH config", () => {
  expect(userAtHost({ user: "me", host: "box" })).toBe("me@box");
  expect(userAtHost({ user: "", host: "box" })).toBe("box");
  expect(hostAndPort({ host: "box", port: 2222 })).toBe("box:2222");
  expect(hostAndPort({ host: "box", port: null })).toBe("box");
});

// The shell takes a blank port and key path as these, so the placeholders the form shows are the shell's: read from its
// source, since the UI cannot import it.
const shellSource = (file: string) => readFileSync(fileURLToPath(new URL(`../../../../apps/desktop/src-tauri/src/remote/${file}`, import.meta.url)), "utf8");

it("shows the default port and key file the shell uses for what is left blank", () => {
  expect(Number(/^pub const DEFAULT_PORT: u16 = (\d+);$/m.exec(shellSource("ssh_config.rs"))?.[1])).toBe(DEFAULT_SSH_PORT);
  expect(/^pub const DEFAULT_KEY_FILE: &str = "([^"]+)";$/m.exec(shellSource("ssh.rs"))?.[1]).toBe(DEFAULT_KEY_FILE);
});
