import { expect, it } from "vitest";

import { remoteAccessOf } from "../fixtures/builders";
import type { RemoteAccess } from "../protocol";
import { anyServing, offersConnectionHosts, remoteIsAlwaysOn, servedConnection } from "./accessState";

const DETAILS = { text: "octoboard+ssh://me@host:22", qr: ["1"] };
/** A daemon that predates `remote_setting`, which omits it. */
const older = (parts: Partial<RemoteAccess>): RemoteAccess => {
  const { remote_setting: _omitted, ...rest } = remoteAccessOf(parts);
  return rest as RemoteAccess;
};

it("gives the connection details while remote access serves", () => {
  expect(servedConnection(remoteAccessOf({ state: "serving", connection: DETAILS }))).toEqual(DETAILS);
  expect(servedConnection(remoteAccessOf({ state: "off", connection: DETAILS }))).toBeNull();
  expect(servedConnection(remoteAccessOf({ state: "serving" }))).toBeNull();
  expect(servedConnection(null)).toBeNull();
});

it("gives the connection details of a daemon where remote access is no setting whatever its state says, as the server form's owner socket always serves", () => {
  expect(servedConnection(remoteAccessOf({ remote_setting: false, state: "off", connection: DETAILS }))).toEqual(DETAILS);
  expect(servedConnection(remoteAccessOf({ remote_setting: false, state: "off", connection: null }))).toBeNull();
  // A daemon that predates the field is read as one where it is a setting, off.
  expect(servedConnection(older({ state: "off", connection: DETAILS }))).toBeNull();
});

it("tells a daemon whose remote access is always on from one where it is a setting, one with no details, and an older one", () => {
  expect(remoteIsAlwaysOn(remoteAccessOf({ remote_setting: false, connection: DETAILS }))).toBe(true);
  expect(remoteIsAlwaysOn(remoteAccessOf({ remote_setting: false, connection: null }))).toBe(false);
  expect(remoteIsAlwaysOn(remoteAccessOf({ remote_setting: true, state: "serving", connection: DETAILS }))).toBe(false);
  expect(remoteIsAlwaysOn(older({ connection: DETAILS }))).toBe(false);
  expect(remoteIsAlwaysOn(null)).toBe(false);
});

it("says a daemon gives the connection details at a host of the client's choosing when it sends remote_setting, whichever way", () => {
  expect(offersConnectionHosts(remoteAccessOf({ remote_setting: true }))).toBe(true);
  expect(offersConnectionHosts(remoteAccessOf({ remote_setting: false }))).toBe(true);
  expect(offersConnectionHosts(older({}))).toBe(false);
  expect(offersConnectionHosts(null)).toBe(false);
});

it.each([
  { name: "a server with an owner socket", access: remoteAccessOf({ remote_setting: false, connection: DETAILS }), holdsKey: true },
  { name: "a server without a connection", access: remoteAccessOf({ remote_setting: false }), holdsKey: false },
  { name: "remote access serving", access: remoteAccessOf({ state: "serving" }), holdsKey: true },
  { name: "browser access serving", access: remoteAccessOf({ browser_state: "serving" }), holdsKey: true },
  { name: "both ways disabled on a desktop", access: remoteAccessOf(), holdsKey: false },
  { name: "a daemon with no access information", access: null, holdsKey: false },
])("tells whether $name has any connection that uses the owner key", ({ access, holdsKey }) => {
  expect(anyServing(access)).toBe(holdsKey);
});
