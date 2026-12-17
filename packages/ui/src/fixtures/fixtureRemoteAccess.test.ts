// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { parseConnectionDetails } from "../remoteDaemons/connectionDetails";
import { remoteAccessOf, snapshotState } from "./builders";
import { QR_ROWS_A, QR_ROWS_B } from "./connectionQr";
import { createFixtureDaemon } from "./fixtureDaemon";

const held = { text: "octoboard+ssh://dev@mac.local:22?fingerprint=SHA256:abc&name=Studio%20Mac", qr: QR_ROWS_A };
const make = (connection: typeof held | null = held) => createFixtureDaemon({ state: snapshotState({ remoteAccess: remoteAccessOf({ connection }) }) });

describe("the fixture daemon's connection details", () => {
  it("names the host and the SSH port asked for in the details it holds, and keeps the rest of them", async () => {
    const reply = await make().request({ type: "connection_details", host: "192.168.1.20", ssh_port: 2222 });
    expect(parseConnectionDetails(reply.connection.text)).toEqual({ host: "192.168.1.20", port: 2222, user: "dev", fingerprint: "SHA256:abc", name: "Studio Mac" });
  });

  it("gives the default SSH port when none is asked for, and an IPv6 address in brackets", async () => {
    const reply = await make().request({ type: "connection_details", host: "fd7a:115c:a1e0::1" });
    expect(reply.connection.text).toContain("@[fd7a:115c:a1e0::1]:22?");
    expect(parseConnectionDetails(reply.connection.text)?.host).toBe("fd7a:115c:a1e0::1");
  });

  it("answers with details of its own when the state holds none", async () => {
    const reply = await make(null).request({ type: "connection_details", host: "lab.local" });
    expect(parseConnectionDetails(reply.connection.text)?.host).toBe("lab.local");
  });

  it("changes the QR code with the text, which is a mock's way of drawing a code it does not encode", async () => {
    const daemon = make();
    const codes = await Promise.all(["a.local", "bb.local"].map(async (host) => (await daemon.request({ type: "connection_details", host })).connection.qr));
    expect(codes).toContainEqual(QR_ROWS_A);
    expect(codes).toContainEqual(QR_ROWS_B);
  });

  it("refuses the hosts a scenario says it cannot make the details at, whatever their case, and answers the others", async () => {
    const daemon = createFixtureDaemon({
      state: snapshotState({ remoteAccess: remoteAccessOf({ connection: held }) }),
      connectionDetailsErrors: { "Lab.Local": { code: "internal_error", params: {}, message: "no details" } },
    });
    await expect(daemon.request({ type: "connection_details", host: "lab.local" })).rejects.toThrow("no details");
    await expect(daemon.request({ type: "connection_details", host: "other.local" })).resolves.toMatchObject({ type: "connection_details" });
  });
});
