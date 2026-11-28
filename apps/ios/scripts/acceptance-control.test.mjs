import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// The UI tests' side of the scratch host's control socket (`UITests/AcceptanceControl.swift`), built for the Mac by
// itself and held against a stand-in for the host, so that no simulator, host or daemon runs.

const client = fileURLToPath(new URL("../UITests/AcceptanceControl.swift", import.meta.url));
const skip = spawnSync("xcrun", ["--find", "swiftc"]).status !== 0 && "needs Xcode's Swift compiler";
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let dir;

before(() => {
  if (skip) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "obctl-"));
  const main = path.join(dir, "main.swift");
  fs.writeFileSync(
    main,
    `import Foundation
let words = Array(CommandLine.arguments.dropFirst(3))
do {
  let reply = try AcceptanceControl.ask(words, at: CommandLine.arguments[1], limit: Double(CommandLine.arguments[2])!)
  print(reply.failed.map { "failed: \\($0)" } ?? "said: \\(reply.said ?? "")")
} catch {
  print("threw: \\(error)")
}
`,
  );
  const built = spawnSync("xcrun", ["swiftc", "-swift-version", "6", "-o", path.join(dir, "ask"), main, client], {
    encoding: "utf8",
  });
  assert.equal(built.status, 0, built.stderr);
});

after(() => dir && fs.rmSync(dir, { recursive: true, force: true }));

/** Gives `ssh up` to a host that answers with `answer(connection)`; returns what came of it and what the host was sent. */
async function ask(answer, limit = 10) {
  const socket = path.join(dir, "control.sock");
  const sent = [];
  const connections = [];
  const server = net.createServer({ allowHalfOpen: true }, (connection) => {
    connections.push(connection);
    connection.on("error", () => {});
    createInterface({ input: connection }).on("line", (line) => {
      sent.push(JSON.parse(line));
      answer(connection);
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  try {
    // Ended by a signal, and so failing, if it waits on past its own limit.
    const { stdout } = await promisify(execFile)(path.join(dir, "ask"), [socket, String(limit), "ssh", "up"], {
      timeout: 20_000,
    });
    return { came: stdout.trim(), sent };
  } finally {
    for (const connection of connections) connection.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
}

const once = [["ssh", "up"]];

test("takes a reply that comes in pieces", { skip }, async () => {
  const reply = Buffer.from(`${JSON.stringify({ said: "up é 再び" })}\n`);
  const { came, sent } = await ask(async (connection) => {
    // The second piece starts inside a character.
    for (const piece of [reply.subarray(0, 13), reply.subarray(13, -1), reply.subarray(-1)]) {
      connection.write(piece);
      await pause(50);
    }
  });
  assert.equal(came, "said: up é 再び");
  assert.deepEqual(sent, once);
});

test("returns at the end of the line while the connection stays open", { skip }, async () => {
  const { came, sent } = await ask((connection) => connection.write('{"said":"up"}\n'));
  assert.equal(came, "said: up");
  assert.deepEqual(sent, once);
});

test("tells what the host says failed", { skip }, async () => {
  const { came, sent } = await ask((connection) => connection.end('{"failed":"no such command"}\n'));
  assert.equal(came, "failed: no such command");
  assert.deepEqual(sent, once);
});

test("throws when the host hangs up before the line is whole", { skip }, async () => {
  for (const part of ["", '{"said":"up"}']) {
    const { came, sent } = await ask((connection) => connection.end(part));
    assert.equal(came, "threw: The scratch host hung up before it answered ssh up");
    assert.deepEqual(sent, once);
  }
});

test("throws at its limit when no whole reply comes, without asking again", { skip }, async () => {
  for (const part of ["", '{"said":']) {
    const { came, sent } = await ask((connection) => part && connection.write(part), 0.5);
    assert.equal(came, "threw: The scratch host did not answer ssh up in 0.5 s");
    assert.deepEqual(sent, once);
  }
});
