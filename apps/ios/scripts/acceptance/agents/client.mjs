// A second protocol client: the control socket with its requests and events, and a terminal socket.
import { stripVTControlCharacters } from "node:util";

export async function connect({ port, key }) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/control?key=${key}`);
  const events = [];
  const replies = new Map();
  const waiting = new Set();
  let count = 0;
  socket.onmessage = ({ data }) => {
    const event = JSON.parse(data);
    if (event.id && replies.has(event.id)) {
      replies.get(event.id)(event);
      replies.delete(event.id);
      return;
    }
    events.push(event);
    for (const check of waiting) check();
  };
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error("the control socket was refused"));
  });
  const client = {
    events,
    close: () => socket.close(),
    /** The reply, an `error` one included. */
    ask(type, fields = {}, wait = 20_000) {
      const id = `r${++count}`;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${type}: no reply`)), wait);
        replies.set(id, (reply) => {
          clearTimeout(timer);
          resolve(reply);
        });
        socket.send(JSON.stringify({ type, id, ...fields }));
      });
    },
    /** The first value `find` gives for the events so far, or for those still to come. */
    until(find, what, wait = 20_000) {
      return new Promise((resolve, reject) => {
        const check = () => {
          const found = find(events);
          if (!found) return;
          clearTimeout(timer);
          waiting.delete(check);
          resolve(found);
        };
        const timer = setTimeout(() => {
          waiting.delete(check);
          reject(new Error(`timed out waiting for ${what}`));
        }, wait);
        waiting.add(check);
        check();
      });
    },
    session(id) {
      const latest = events.findLast((event) => event.type === "session_upserted" && event.session.id === id);
      return latest?.session ?? client.snapshot.sessions.find((session) => session.id === id);
    },
    queue(id) {
      const latest = events.findLast((event) => event.type === "session_message_queue" && event.session === id);
      return latest?.messages ?? [];
    },
  };
  client.hello = await client.until((all) => all.find((event) => event.type === "hello"), "hello");
  client.snapshot = await client.until((all) => all.find((event) => event.type === "snapshot"), "snapshot");
  return client;
}

export async function attach({ port, key }, session, history = 1000) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/term/${session}?history=${history}&key=${key}`);
  socket.binaryType = "arraybuffer";
  const terminal = { output: "", frames: [], send: (bytes) => socket.send(bytes), close: () => socket.close() };
  const decoder = new TextDecoder();
  await new Promise((resolve, reject) => {
    socket.onmessage = ({ data }) => {
      if (typeof data === "string") terminal.frames.push(JSON.parse(data));
      else {
        terminal.output += decoder.decode(data, { stream: true });
        resolve();
      }
    };
    socket.onclose = () => reject(new Error("the terminal closed before its paint"));
  });
  return terminal;
}

/** What the terminal shows as words, whatever moves the cursor between them. */
export const words = (output) => stripVTControlCharacters(output).replace(/\s/g, "");
