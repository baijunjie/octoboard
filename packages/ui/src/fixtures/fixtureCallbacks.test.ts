import { expect, it } from "vitest";

import { refusedCallbackAddress } from "./fixtureCallbacks";

const CALLBACK = { scheme: "http", host: "127.0.0.1", port: 1455, path: "/auth/callback" };

it("requests an http loopback address at the callback's port and path, on any loopback host, spaces around it ignored", () => {
  expect(refusedCallbackAddress("http://127.0.0.1:1455/auth/callback?code=a&state=b", CALLBACK)).toBeUndefined();
  expect(refusedCallbackAddress("  http://localhost:1455/auth/callback?code=a  ", CALLBACK)).toBeUndefined();
  expect(refusedCallbackAddress("http://[::1]:1455/auth/callback", CALLBACK)).toBeUndefined();
});

it("refuses what is not an http loopback address as not a callback", () => {
  for (const address of ["not an address", "https://127.0.0.1:1455/auth/callback", "http://example.com:1455/auth/callback", "http://user@127.0.0.1:1455/auth/callback"]) {
    expect(refusedCallbackAddress(address, CALLBACK)?.code).toBe("sign_in_callback_not_loopback");
  }
});

it("refuses another port or path, or any address for a sign-in with no callback, as a mismatch", () => {
  expect(refusedCallbackAddress("http://127.0.0.1:1456/auth/callback", CALLBACK)?.code).toBe("sign_in_callback_mismatch");
  expect(refusedCallbackAddress("http://127.0.0.1:1455/other", CALLBACK)?.code).toBe("sign_in_callback_mismatch");
  expect(refusedCallbackAddress("http://127.0.0.1:1455/auth/callback", undefined)?.code).toBe("sign_in_callback_mismatch");
});
