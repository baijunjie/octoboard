// The daemon's half of D10, against a released daemon that ignores the content an edit began from: what it answers a
// save and the mode's return with, also when another client changed the message meanwhile. This historical probe speaks the
// generation 8 wire format directly. The current app refuses it at the handshake (ConnectionAcceptanceUITests).
//
//   node apps/ios/scripts/acceptance/agents/released.mjs --daemon <octoboardd> --claude <claude> --root <new directory>
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { connect } from "./client.mjs";
import { startDaemon } from "./sandbox.mjs";

const { values } = parseArgs({
  options: { daemon: { type: "string" }, claude: { type: "string" }, root: { type: "string" } },
});
if (!values.daemon || !values.claude || !values.root) throw new Error("--daemon, --claude and --root are required");
if (existsSync(values.root)) throw new Error("--root names a directory that exists; give a new one");

const daemon = await startDaemon(values);
const app = await connect(daemon);
const other = await connect(daemon);
const report = { daemon: app.hello, isolation: daemon.refused, pass: false };
const say = (reply) => (reply.type === "error" ? `error ${reply.code}` : reply.type);
const content = (text) => ({ segments: [{ kind: "text", text }], command: false });
try {
  await app.ask("create_console", { name: "Acceptance", default_agent: "claude" });
  const upserted = (type) => app.until((all) => all.find((event) => event.type === type), type);
  const console_id = (await upserted("console_upserted")).console.id;
  await app.ask("add_project", { console_id, source: "local", path: join(daemon.home, "project"), name: "Sample" });
  const project_id = (await upserted("project_upserted")).project.id;
  const opened = await app.ask("open_session", { console_id, project_id, agent: "claude", model: "haiku" });
  if (opened.type === "error") throw new Error(`open_session refused: ${opened.code}`);
  const session = opened.session.id;
  // The folder's trust prompt stays up, so the daemon sends nothing by itself while the message is edited.
  await upserted("trust_prompt");
  const { segments } = content("original");
  const { message } = await app.ask("create_queued_message", { session, segments, mode: "when_idle" });
  const shows = (text, mode) =>
    Promise.all(
      [app, other].map((client) =>
        client.until(() => {
          const queued = client.queue(session).find((entry) => entry.id === message);
          return queued?.mode === mode && queued.segments[0].text === text;
        }, `${text}, ${mode}`),
      ),
    );
  await shows("original", "when_idle");

  const mode = (value, base) => app.ask("set_queued_message_mode", { session, message, mode: value, base: content(base) });
  const save = (text, base) =>
    app.ask("update_queued_message", { session, message, segments: content(text).segments, base: content(base) });
  report.hold = say(await mode("manual", "original"));
  await shows("original", "manual");
  report.save = say(await save("mine", "original"));
  await shows("mine", "manual");
  report.modeBack = say(await mode("when_idle", "mine"));
  await shows("mine", "when_idle");

  await mode("manual", "mine");
  await other.ask("update_queued_message", { session, message, segments: content("theirs").segments });
  await shows("theirs", "manual");
  report.staleSave = say(await save("late", "mine"));
  // Read once the broadcast behind the answer had time to come: whether the late save replaced the other client's.
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  report.queueAfterStaleSave = app.queue(session).find((entry) => entry.id === message)?.segments[0].text;
  report.pass = [report.hold, report.save, report.modeBack, report.staleSave].every((answer) => answer === "ack");
} catch (error) {
  report.failure = error.message;
} finally {
  await app.ask("shutdown").catch(() => {});
  report.stopped = await Promise.race([daemon.exited.then(() => true), new Promise((r) => setTimeout(r, 10_000, false))]);
  if (!report.stopped) process.kill(daemon.pid);
  console.log(JSON.stringify(report, null, 1));
  process.exit(report.pass ? 0 : 1);
}
