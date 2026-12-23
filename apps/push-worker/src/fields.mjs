import { fromBase64Url } from "./encoding.mjs";

/** The kinds of event a daemon may announce. The alert's text is chosen from the kind alone. */
export const KINDS = ["waiting", "run_failed", "run_condition_not_met", "run_started"];

const text = (pattern) => (value) => typeof value === "string" && pattern.test(value);
const positive = (value) => Number.isSafeInteger(value) && value > 0;

export const FIELDS = {
  binding: text(/^[A-Za-z0-9_-]{16,64}$/),
  installation: (value) => fromBase64Url(value, 32) !== null,
  topic: text(/^[A-Za-z0-9.-]{1,155}$/),
  environment: (value) => value === "sandbox" || value === "production",
  // Apple calls the token's length variable, so only an outer bound is held.
  device_token: text(/^(?:[0-9a-f]{2}){16,100}$/),
  generation: positive,
  occurrence: text(/^[A-Za-z0-9_-]{16,64}$/),
  kind: (value) => KINDS.includes(value),
  expires_at: positive,
};

/** The body as an object holding exactly the fields `names`, each valid, or `null`. */
export function parseFields(body, names) {
  let value;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  if (Object.keys(value).length !== names.length) return null;
  return names.every((name) => Object.hasOwn(value, name) && FIELDS[name](value[name])) ? value : null;
}
