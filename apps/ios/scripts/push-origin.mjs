// Distribution and its desktop companion must sign exactly the same canonical origin.
export function checkPushOrigin(origin, checkOnly = false) {
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.origin !== origin || url.port === "0" ||
    url.hostname.length > 253 || !url.hostname.includes(".") ||
    !url.hostname.split(".").every((label) => label.length <= 63 && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label)) ||
    /(^|[.-])(localhost|sandbox|staging|test|development|invalid|local)([.-]|$)/.test(url.hostname) ||
    (!checkOnly && /(^|\.)example\.(org|net|com)$/.test(url.hostname)) || /^\d+$/.test(url.hostname.split(".").at(-1))) {
    throw new Error("Expected a canonical production HTTPS origin");
  }
}
