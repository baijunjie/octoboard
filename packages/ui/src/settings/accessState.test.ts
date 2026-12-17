import { expect, it } from "vitest";

import { remoteAccessOf } from "../fixtures/builders";
import type { RemoteAccess } from "../protocol";
import { offersConnectionHosts, remoteIsAlwaysOn, servedConnection } from "./accessState";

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
