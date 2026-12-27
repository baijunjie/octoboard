export function validOrigin(origin) {
  if (typeof origin !== "string" || origin.length > 267) return false;
  const match = /^wss:\/\/([a-z0-9.-]{1,253})(?::([1-9][0-9]{0,4}))?$/.exec(origin);
  if (!match || match[2] === "443" || Number(match[2]) > 65535) return false;
  const labels = match[1].split(".");
  if (labels.length < 2 || labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return false;
  try {
    const url = new URL(origin);
    return url.origin === origin && !/^\d+$/.test(labels.at(-1));
  } catch {
    return false;
  }
}

export function endpoint(origin) {
  if (!validOrigin(origin)) throw new Error("Invalid Direct origin");
  return "https://" + origin.slice(6) + "/v1";
}
