import { accountKey } from "../accounts/accountRecords";
import type { CallbackSignIn } from "../store/state";

/** The key a sign-in's callback forward is kept under in the store (`callbackForwards`). A module of its own, free of the
 * daemon client and the platform, so that gallery fixtures can name a sign-in's entry. */
export function callbackSignInKey(signIn: CallbackSignIn): string {
  return signIn.kind === "account_login" ? `account_login:${accountKey(signIn.agent, signIn.account)}` : `connector_sign_in:${signIn.key}`;
}
