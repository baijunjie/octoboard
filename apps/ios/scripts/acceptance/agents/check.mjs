// The daemon's half of the `[agents]` checks that no model turn is needed for, with a real Claude Code process, a
// client that acts and a second one that reads. A pass here ticks no item of the plan: each still needs a signed-in
// agent, and most the app in the Simulator.
//
//   node apps/ios/scripts/acceptance/agents/check.mjs --daemon <octoboardd> --claude <claude> --root <new directory>
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { attach, connect, words } from "./client.mjs";
import { startDaemon } from "./sandbox.mjs";

const { values } = parseArgs({
  options: { daemon: { type: "string" }, claude: { type: "string" }, root: { type: "string" } },
});
if (!values.daemon || !values.claude || !values.root) throw new Error("--daemon, --claude and --root are required");
if (existsSync(values.root)) throw new Error("--root names a directory that exists; give a new one");

const results = [];
async function check(item, what, run) {
  try {
    const seen = await run();
    results.push({ item, what, pass: true, seen });
  } catch (error) {
    results.push({ item, what, pass: false, seen: error.message });
  }
}
function expect(condition, message) {
  if (!condition) throw new Error(message);
}
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const text = (value) => [{ kind: "text", text: value }];

const daemon = await startDaemon(values);
const app = await connect(daemon);
const other = await connect(daemon);
const ok = async (type, fields) => {
  const reply = await app.ask(type, fields);
  expect(reply.type !== "error", `${type} refused: ${reply.code}`);
  return reply;
};
const refusal = async (client, type, fields) => {
  const reply = await client.ask(type, fields);
  expect(reply.type === "error", `${type} was not refused`);
  return reply.code;
};
/** Both clients hold `id` in a state `test` accepts. */
const both = (id, test, what) =>
  Promise.all([app, other].map((client) => client.until(() => client.session(id) && test(client.session(id)), what)));
const queues = (id, test, what) =>
  Promise.all([app, other].map((client) => client.until(() => test(client.queue(id)), what)));

try {
  const project = join(daemon.home, "project");
  mkdirSync(join(project, ".claude/skills/accept-me"), { recursive: true });
  writeFileSync(
    join(project, ".claude/skills/accept-me/SKILL.md"),
    "---\nname: accept-me\ndescription: Acceptance skill\n---\nReply OK.\n",
  );
  await ok("create_workspace", { name: "Acceptance", default_agent: "claude" });
  const upserted = (type) => app.until((all) => all.find((event) => event.type === type), type);
  const workspace_id = (await upserted("workspace_upserted")).workspace.id;
  await ok("add_project", { workspace_id, source: "local", path: project, name: "Sample" });
  const project_id = (await upserted("project_upserted")).project.id;
  const open = async (fields = {}) =>
    (await ok("open_session", { workspace_id, project_id, agent: "claude", model: "haiku", effort: "low", ...fields }))
      .session.id;

  const first = await open({ title: "First" });
  await check("E3", "a real folder trust prompt reaches both clients and is answered by request", async () => {
    const asked = (client) =>
      client.until((all) => all.find((event) => event.type === "trust_prompt" && event.session === first), "trust");
    const [mine, theirs] = await Promise.all([asked(app), asked(other)]);
    expect(same(mine, theirs), "the clients were told different prompts");
    await ok("confirm_trust", { session: first, remember: true });
    await both(first, (session) => session.status === "idle", "idle after the trust");
    return "waiting_user, then idle";
  });
  const second = await open({ title: "Second" });
  await both(second, (session) => session.status === "idle", "the second session idle");

  await check("E1", "the session records its agent, model and effort, the same for both clients", async () => {
    const [mine, theirs] = [app.session(first), other.session(first)];
    expect(same(mine, theirs), "the records differ");
    expect(mine.agent === "claude" && mine.model === "haiku" && mine.effort === "low", "not what was asked for");
    return `${mine.agent}, ${mine.model}, ${mine.effort}`;
  });

  await check("C1", "two terminals attached to one session are painted alike and pasted non-ASCII text arrives", async () => {
    const [left, right] = await Promise.all([attach(daemon, second), attach(daemon, second)]);
    try {
      expect(words(left.output) === words(right.output), "the paints differ");
      left.send(new TextEncoder().encode("\x1b[200~验收 café 日本語\x1b[201~"));
      const deadline = Date.now() + 10_000;
      const shown = () => [left, right].every((terminal) => words(terminal.output).includes("验收café日本語"));
      while (!shown() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
      expect(shown(), "the text did not show in both terminals");
      const again = await attach(daemon, second);
      const times = words(again.output).split("验收café日本語").length - 1;
      again.close();
      expect(times === 1, `the text shows ${times} times after a reconnect`);
      left.send(new Uint8Array([0x15]));
      return "shown in both, once after a reconnect";
    } finally {
      left.close();
      right.close();
    }
  });

  await check("D5", "the session's skills are listed under the agent's prefix, and again on a new connection", async () => {
    const provider = app.snapshot.providers.find((entry) => entry.id === "claude");
    const listed = async (client) => (await client.ask("list_session_skills", { session: first })).skills;
    const third = await connect(daemon);
    const [mine, theirs] = [await listed(app), await listed(third)];
    third.close();
    expect(mine.some((skill) => skill.name === "accept-me"), "the project's skill is not listed");
    expect(same(mine, theirs), "a new connection was given another list");
    return `prefix ${provider.capabilities.skill_mention.prefix}, ${mine.length} skill(s)`;
  });

  const add = async (segments, session = first) =>
    (await ok("create_queued_message", { session, segments, mode: "manual" })).message;
  const held = (client, message, session = first) => client.queue(session).find((entry) => entry.id === message);
  await check("D1", "queued segments keep their order; edit, reorder, mode and withdraw reach both clients", async () => {
    const segments = [
      { kind: "text", text: "Read " },
      { kind: "mention", mention: "file", label: "SKILL.md", content: ".claude/skills/accept-me/SKILL.md" },
      { kind: "text", text: " then 日本語" },
    ];
    const one = await add(segments);
    const two = await add(text("two"));
    await queues(first, (queue) => queue.length === 2, "two messages");
    expect(same(held(other, one).segments, segments), "the segments changed");
    await ok("move_queued_message", { session: first, message: two, position: 0 });
    await queues(first, (queue) => queue[0].id === two, "the new order");
    const edited = [...segments].reverse();
    await ok("update_queued_message", { session: first, message: one, segments: edited, base: { segments, command: false } });
    await queues(first, (queue) => same(queue.find((entry) => entry.id === one).segments, edited), "the edit");
    for (const message of [one, two]) await ok("withdraw_queued_message", { session: first, message });
    await queues(first, (queue) => queue.length === 0, "an empty queue");
    return "order kept, edited, moved, withdrawn";
  });

  await check("D8", "a save from content another client changed is refused; a change of mode alone is not", async () => {
    const message = await add(text("original"));
    const base = { segments: text("original"), command: false };
    expect((await other.ask("set_queued_message_mode", { session: first, message, mode: "manual" })).type === "ack", "mode");
    await ok("update_queued_message", { session: first, message, segments: text("mine"), base });
    const theirs = { session: first, message, segments: text("theirs") };
    expect((await other.ask("update_queued_message", theirs)).type === "ack", "the second client's change");
    const stale = { session: first, message, base: { segments: text("mine"), command: false } };
    const save = await refusal(app, "update_queued_message", { ...stale, segments: text("late") });
    const mode = await refusal(app, "set_queued_message_mode", { ...stale, mode: "when_idle" });
    expect(save === "write_conflict" && mode === "write_conflict", `refused with ${save} and ${mode}`);
    await queues(first, (queue) => same(queue[0]?.segments, text("theirs")), "the second client's content");
    expect(held(app, message).mode === "manual", "the message did not stay manual");
    await ok("withdraw_queued_message", { session: first, message });
    return "write_conflict twice, still manual";
  });

  await check("D11", "a transfer puts the message last in the other session's queue; an archived target refuses", async () => {
    const waiting = await add(text("already there"), second);
    const message = await add(text("moving"));
    const moved = (await ok("transfer_queued_message", { session: first, message, to: second })).message;
    await queues(second, (queue) => same(queue.map((entry) => entry.id), [waiting, moved]), "the target's queue");
    await queues(first, (queue) => queue.length === 0, "the source's queue");
    const gone = await open({ title: "Gone" });
    await both(gone, (session) => session.status === "idle", "the target idle");
    await ok("archive_session", { session: gone });
    await both(gone, (session) => session.status === "archived", "the target archived");
    const code = await refusal(app, "transfer_queued_message", { session: second, message: moved, to: gone });
    expect(held(app, moved, second), "a refused transfer lost the message");
    return `last in the queue; archived target: ${code}`;
  });

  await check("E2", "rename, pin, lock, change of model and parent, archive and delete reach both clients", async () => {
    const child = await open({ title: "Child" });
    await both(child, (session) => session.status === "idle", "the child idle");
    await ok("set_session_model", { session: child, effort: "medium" });
    await both(child, (session) => session.effort === "medium" && session.status === "idle", "the new effort");
    await ok("rename_session", { session: child, title: "Renamed 名前" });
    await ok("set_session_pinned", { session: child, pinned: true });
    await ok("set_session_locked", { session: child, locked: true });
    await both(child, (session) => session.pinned && session.locked && session.title.includes("Renamed 名前"), "the changes");
    const locked = await refusal(app, "archive_session", { session: child });
    await ok("set_session_locked", { session: child, locked: false });
    await ok("bind_session", { session: child, owner: first });
    await both(child, (session) => session.bound_to === first, "the parent");
    await ok("release_session", { session: child });
    await both(child, (session) => session.bound_to === null, "no parent");
    await ok("archive_session", { session: child });
    await both(child, (session) => session.status === "archived", "archived");
    await ok("delete_session", { session: child });
    const deleted = (all) => all.some((event) => event.type === "session_deleted" && event.session === child);
    await Promise.all([app, other].map((client) => client.until(deleted, "the deletion")));
    return `archiving while locked: ${locked}`;
  });

  await check("G3", "turning an account off and on reaches both clients", async () => {
    const turned = async (disabled) => {
      const from = [app.events.length, other.events.length];
      await ok("set_account_disabled", { agent: "claude", account: null, disabled });
      const updates = await Promise.all(
        [app, other].map((client, index) =>
          client.until((all) => all.slice(from[index]).find((event) => event.type === "settings_updated"), "settings"),
        ),
      );
      expect(same(updates[0], updates[1]), "the clients were told different settings");
      return JSON.stringify(updates[0].settings);
    };
    expect((await turned(true)) !== (await turned(false)), "the settings did not change");
    return "both told of each change";
  });

  const entries = (session) =>
    app.events
      .filter((event) => /^session_conversation_(changed|replaced)$/.test(event.type) && event.session === session)
      .flatMap((event) => event.appended ?? event.entries);
  let followedSession;
  await check("H1", "a followed session sends the typed message as an entry, and no other connection gets it", async () => {
    const followed = await open({ title: "Followed" });
    followedSession = followed;
    await both(followed, (session) => session.status === "idle", "the followed session idle");
    const start = await ok("subscribe_session_conversation", { session: followed });
    expect(start.entries.length === 0, "the conversation is not empty");
    // A send is refused, the message kept, while a session just started may still show its trust prompt.
    const message = await add(text("Acceptance entry 一"), followed);
    const deadline = Date.now() + 20_000;
    let sent = await app.ask("send_queued_message", { session: followed, message });
    while (sent.code === "session_trust_pending" && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      sent = await app.ask("send_queued_message", { session: followed, message });
    }
    expect(sent.type === "ack", `the send was refused: ${sent.code}`);
    const typed = (entry) => entry.kind === "user" && entry.text === "Acceptance entry 一";
    const user = await app.until(() => entries(followed).find(typed), "the user entry").catch((error) => {
      const { status, agent_session_id } = app.session(followed);
      const held = { status, agent_session_id, entries: entries(followed), queue: app.queue(followed) };
      const notices = app.events.filter((event) => event.type === "session_notice" && event.session === followed);
      throw new Error(`${error.message}: ${JSON.stringify({ ...held, notices })}`);
    });
    expect(!other.events.some((event) => event.type.startsWith("session_conversation_")), "another connection got entries");
    return `seq ${user.seq}, turn ${user.turn}; no model answered`;
  });

  await check("C4", "Stop interrupts a turn that is waiting on its provider", async () => {
    const running = app.session(followedSession);
    expect(running.status === "working", `the session is ${running.status}`);
    const stopped = await ok("interrupt_session", { session: followedSession });
    await both(followedSession, (session) => session.status === "idle", "idle after the interrupt");
    return `interrupted: ${stopped.interrupted}`;
  });

  await check("E9", "a scheduled task run now opens a session and is in the run history of both clients", async () => {
    const schedule = { kind: "once", run_at: Date.now() + 86_400_000 };
    const launch = { agent: "claude", model: "haiku", effort: "low", compatibility: {} };
    const asked = { workspace_id, project_id, launch, prompt: "Acceptance task", schedule, enabled: false };
    const task = (await ok("create_scheduled_task", asked)).task.id;
    await ok("run_scheduled_task", { task });
    const added = (all) => all.find((event) => event.type === "scheduled_task_run_added" && event.run.task_id === task);
    const [mine, theirs] = await Promise.all([app, other].map((client) => client.until(added, "the run")));
    expect(same(mine.run, theirs.run), "the clients were told different runs");
    const { runs } = await other.ask("list_scheduled_task_runs", { task });
    expect(runs.length === 1, `${runs.length} runs in the history`);
    return `${mine.run.trigger}, ${JSON.stringify(mine.run.outcome).replace(/[0-9a-f-]{36}/g, "<session>")}`;
  });

  await check("H1", "what Octoboard wrote into a session is told apart from what the user typed", async () => {
    // The bind in the E2 check told `first` of its new child.
    const start = await ok("subscribe_session_conversation", { session: first });
    const written = await app.until(
      () => [...start.entries, ...entries(first)].find((entry) => entry.kind === "octoboard"),
      "an entry Octoboard wrote",
    );
    return `seq ${written.seq}, kind ${written.kind}`;
  });
} finally {
  await app.ask("shutdown").catch(() => {});
  const ended = await Promise.race([daemon.exited.then(() => true), new Promise((r) => setTimeout(r, 10_000, false))]);
  if (!ended) process.kill(daemon.pid);
  console.log(JSON.stringify({ daemon: app.hello, isolation: daemon.refused, stopped: ended, results }, null, 1));
  process.exit(results.length && results.every((result) => result.pass) ? 0 : 1);
}
