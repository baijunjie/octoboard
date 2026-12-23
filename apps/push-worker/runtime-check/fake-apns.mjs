// The only place an outbound request can end up. It answers for APNs' sandbox host from a script and records everything
// that arrives; the check drives it through `control.test`. Its answers are written from Apple's documentation.
const seen = [];
const script = [];

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.hostname === "control.test") {
      if (request.method === "POST") script.push(await request.json());
      return Response.json(seen);
    }
    seen.push({ url: request.url, headers: Object.fromEntries(request.headers), body: await request.text() });
    if (url.origin !== "https://api.sandbox.push.apple.com") return new Response("unexpected destination", { status: 500 });
    const { status = 200, reason, delay = 0, fromApns = true } = script.shift() ?? {};
    if (delay > 0) await scheduler.wait(delay);
    return new Response(reason ? JSON.stringify({ reason }) : null, { status, headers: fromApns ? { "apns-id": crypto.randomUUID() } : {} });
  },
};
