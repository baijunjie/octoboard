import type { LoopbackCallback } from "../protocol";
import type { FixtureError } from "./sampleFiles";

/** What a staged `submit_*_callback` answers: `ack` with the sign-in left waiting, `"pending"` for a request never
 * answered, or a refusal as the daemon words one. */
export type CallbackAnswer = "ack" | "pending" | FixtureError;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Why the daemon refuses `address` pasted for a sign-in waiting at `callback` (`undefined` for a sign-in with none), as
 * "Pasted callback addresses" in `apps/daemon/PROTOCOL.md` has it, or `undefined` where it requests it. */
export function refusedCallbackAddress(address: string, callback: LoopbackCallback | undefined): FixtureError | undefined {
  let url: URL | undefined;
  try {
    url = new URL(address.trim());
  } catch {
    url = undefined;
  }
  if (!url || url.protocol !== "http:" || !LOOPBACK_HOSTS.has(url.hostname) || url.username || url.password) {
    return { code: "sign_in_callback_not_loopback", params: {}, message: "the address is not an http address on a loopback host" };
  }
  if (!callback || Number(url.port || 80) !== callback.port || url.pathname !== callback.path) {
    return { code: "sign_in_callback_mismatch", params: {}, message: "the address is not that of the sign-in's callback" };
  }
  return undefined;
}
