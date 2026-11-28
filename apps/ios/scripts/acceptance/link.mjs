// The link in front of the SSH server: a loopback TCP forward that can be taken down and brought back on the same
// port, and slowed to a rate and latency shared by every connection through it, as a phone's link is.
import net from "node:net";

const SLICE = 4 * 1024;
// How far ahead of the link's rate data is taken in before its sender is made to wait.
const AHEAD_MS = 200;

/** One direction of the link: when each piece of data leaves it. */
export class Lane {
  constructor() {
    this.bytes = 0;
    this.freeAt = 0;
    this.bytesPerSecond = Infinity;
    this.latencyMs = 0;
  }

  /** When `size` bytes handed over at `now` arrive, and how long their sender waits before the next. */
  take(size, now) {
    this.bytes += size;
    this.freeAt = Math.max(this.freeAt, now) + (size / this.bytesPerSecond) * 1000;
    return { arrivesAt: this.freeAt + this.latencyMs, waitMs: Math.max(0, this.freeAt - now - AHEAD_MS) };
  }
}

function pump(from, to, lane) {
  let pending = Promise.resolve();
  // What is on its way, in the order it was sent: one timer delivers it, since timers of their own can fire out of
  // turn and hand the bytes over in another order.
  const inFlight = [];
  let timer;
  let ended = false;
  const deliver = () => {
    timer = undefined;
    while (inFlight.length > 0 && inFlight[0].arrivesAt - performance.now() < 1) {
      const { slice } = inFlight.shift();
      if (!to.destroyed) to.write(slice);
    }
    if (inFlight.length > 0) timer = setTimeout(deliver, inFlight[0].arrivesAt - performance.now());
    else if (ended) to.end();
  };
  from.on("data", (data) => {
    from.pause();
    pending = pending.then(async () => {
      for (let start = 0; start < data.length; start += SLICE) {
        const slice = data.subarray(start, start + SLICE);
        const { arrivesAt, waitMs } = lane.take(slice.length, performance.now());
        inFlight.push({ slice, arrivesAt });
        if (!timer) deliver();
        if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
      if (to.writableNeedDrain) await new Promise((resolve) => to.once("drain", resolve).once("close", resolve));
      from.resume();
    });
  });
  from.on("end", () => {
    pending.then(() => {
      ended = true;
      if (!timer) deliver();
    });
  });
}

/** A forward from a loopback port to the port `target()` names. */
export class Link {
  constructor(target) {
    this.target = target;
    this.port = 0;
    this.up = new Lane();
    this.down = new Lane();
    this.sockets = new Set();
    this.opened = 0;
    this.closed = 0;
  }

  async open() {
    if (this.server) return;
    const server = net.createServer({ allowHalfOpen: true }, (client) => this.carry(client));
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen({ host: "127.0.0.1", port: this.port }, resolve);
    });
    this.port = server.address().port;
    this.server = server;
  }

  /** Takes the link down: every connection reset, nothing listening. */
  async close() {
    const server = this.server;
    this.server = undefined;
    for (const socket of this.sockets) socket.resetAndDestroy();
    if (server) await new Promise((resolve) => server.close(resolve));
  }

  /** The rate each way in kilobits per second, and the one-way latency; none given is as fast as the machine. */
  throttle({ downKbps, upKbps, latencyMs } = {}) {
    this.down.bytesPerSecond = downKbps ? downKbps * 125 : Infinity;
    this.up.bytesPerSecond = upKbps ? upKbps * 125 : Infinity;
    this.down.latencyMs = this.up.latencyMs = latencyMs ?? 0;
  }

  counts() {
    return { opened: this.opened, closed: this.closed, bytesUp: this.up.bytes, bytesDown: this.down.bytes };
  }

  carry(client) {
    const host = net.connect({ host: "127.0.0.1", port: this.target(), allowHalfOpen: true });
    this.opened += 1;
    for (const [socket, other] of [[client, host], [host, client]]) {
      socket.setNoDelay(true);
      this.sockets.add(socket);
      socket.on("error", () => other.destroy());
      socket.on("close", () => {
        this.sockets.delete(socket);
        if (socket === client) this.closed += 1;
        if (!other.destroyed && !socket.readableEnded) other.destroy();
      });
    }
    pump(client, host, this.up);
    pump(host, client, this.down);
  }
}
