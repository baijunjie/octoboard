// A workerd socket supplies the peer including its ephemeral port. Forwarded headers are controlled by the client.
export function peerAddress(peer) {
  if (typeof peer !== "string") return null;
  const match = /^(\[[a-fA-F0-9:.]+\]|\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(peer);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 65535) return null;
  try {
    const host = new URL("https://" + match[1]).hostname;
    if (!host.startsWith("[")) return host === match[1] ? host : null;
    const address = host.slice(1, -1);
    const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(address);
    if (!mapped) return address;
    return mapped.slice(1).flatMap((word) => [parseInt(word, 16) >> 8, parseInt(word, 16) & 255]).join(".");
  } catch {
    return null;
  }
}

export function fromSocket(request) {
  const peer = peerAddress(request.cf?.clientIp);
  if (!peer) return null;
  const clean = new Request(request);
  for (const name of ["forwarded", "x-forwarded-for", "x-real-ip", "x-forwarded-proto", "cf-connecting-ipv6", "true-client-ip"]) {
    clean.headers.delete(name);
  }
  clean.headers.set("cf-connecting-ip", peer);
  return clean;
}
