// The app's changes to a host's authorized keys, run as a POSIX host runs them, several at once: each home is a
// temporary folder and each key made up. The scripts are the acceptance host's copies, which
// `AuthorizedKeysLockTests` holds to the ones the app sends.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const source = path.join(path.dirname(fileURLToPath(import.meta.url)), "acceptance/ssh-host/src");
const shells = ["/bin/sh", "/bin/dash"].filter((shell) => fs.existsSync(shell));
const lineOf = (key) => `ssh-ed25519 ${key} made up`;

function home(t, lines) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "octoboard-authorized-keys-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  if (lines) {
    fs.mkdirSync(path.join(directory, ".ssh"));
    fs.writeFileSync(path.join(directory, ".ssh/authorized_keys"), lines.map((line) => `${line}\n`).join(""));
  }
  return directory;
}

const listed = (directory) =>
  fs.readFileSync(path.join(directory, ".ssh/authorized_keys"), "utf8").split("\n").filter(Boolean).sort();

const lockOf = (directory) => path.join(directory, ".ssh/authorized_keys.octoboard-lock");

/** Runs a change for `key` in the home `directory` once; `bin` is looked in before (or, with `only`, instead of) PATH. */
function attempt(name, key, directory, { shell = "/bin/sh", bin, only = false, started } = {}) {
  const script = fs.readFileSync(path.join(source, `${name}-key.sh`), "utf8");
  const text = script.replaceAll("{body}", key).replaceAll("{line}", lineOf(key));
  const PATH = [bin, only ? undefined : "/usr/bin:/bin"].filter(Boolean).join(":");
  const child = spawn(shell, ["-c", text], { env: { HOME: directory, TMPDIR: directory, PATH }, detached: true });
  started?.(child);
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (data) => (stdout += data));
  child.stderr.on("data", (data) => (stderr += data));
  return new Promise((resolve) => child.on("close", (status) => resolve({ status, stdout, stderr })));
}

const keptOut = (run) => run.status === 5 && run.stdout === "file-locked";

/** Makes a change as the app does: again while another one keeps it out. */
async function change(...given) {
  for (let tries = 0; ; tries += 1) {
    const run = await attempt(...given);
    if (!keptOut(run) || tries === 100) return run;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** A folder whose `tail` says it was reached and then waits: a removal is held between reading the file and writing it. */
function slowTail(directory) {
  const bin = path.join(directory, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "tail"), "#!/bin/sh\n: > \"$HOME/rewriting\"\nsleep 1.5\nexec /usr/bin/tail \"$@\"\n", { mode: 0o755 });
  return bin;
}

/** A folder with the few programs a change needs, and `more`, for a PATH that has no others. */
function fewTools(directory, ...more) {
  const bin = path.join(directory, "bin");
  fs.mkdirSync(bin);
  for (const tool of ["mkdir", "rmdir", "grep", "tail", "head", "mktemp", "cp", "mv", "rm", "cat", "wc", ...more]) {
    const found = ["/bin", "/usr/bin"].map((folder) => path.join(folder, tool)).find((file) => fs.existsSync(file));
    fs.symlinkSync(found, path.join(bin, tool));
  }
  return bin;
}

async function until(file) {
  for (let tries = 0; !fs.existsSync(file); tries += 1) {
    assert.ok(tries < 500, `${file} never appeared`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// Each has a home of its own, so they run side by side.
describe("changes to the authorized keys", { concurrency: true }, () => {
  for (const shell of shells) {
    test(`a line added while another device's is taken out stays (${shell})`, async (t) => {
      const directory = home(t, ["# kept", lineOf("AAAA")]);
      const removal = change("remove", "AAAA", directory, { shell, bin: slowTail(directory) });
      await until(path.join(directory, "rewriting"));
      const addition = await change("add", "BBBB", directory, { shell });
      assert.deepEqual([addition.status, (await removal).status], [0, 0]);
      assert.deepEqual(listed(directory), ["# kept", lineOf("BBBB")]);
    });

    test(`a line taken out does not come back with another removal (${shell})`, async (t) => {
      const directory = home(t, ["# kept", lineOf("AAAA"), lineOf("BBBB")]);
      const slow = change("remove", "BBBB", directory, { shell, bin: slowTail(directory) });
      await until(path.join(directory, "rewriting"));
      const other = await change("remove", "AAAA", directory, { shell });
      assert.deepEqual([other.status, (await slow).status], [0, 0]);
      assert.deepEqual(listed(directory), ["# kept"]);
    });

    test(`the same line added several times at once is there once (${shell})`, async (t) => {
      const directory = home(t);
      const runs = await Promise.all(Array.from({ length: 4 }, () => change("add", "BBBB", directory, { shell })));
      assert.deepEqual(runs.map((run) => run.status), Array(4).fill(0));
      assert.deepEqual(listed(directory), [lineOf("BBBB")]);
      // The lock leaves nothing behind.
      assert.deepEqual(fs.readdirSync(path.join(directory, ".ssh")), ["authorized_keys"]);
    });
  }

  test("each of two devices' lines goes without the other's, and without the user's own", async (t) => {
    const own = ["# written by hand", "command=\"uptime\" ssh-ed25519 OWNKEY laptop", "", "ssh-rsa OTHER work"];
    const directory = home(t, [...own, lineOf("AAAA")]);
    const file = path.join(directory, ".ssh/authorized_keys");
    const contents = (...keys) => [...own, ...keys.map(lineOf)].map((line) => `${line}\n`).join("");
    assert.equal((await change("add", "BBBB", directory)).status, 0);
    assert.equal(fs.readFileSync(file, "utf8"), contents("AAAA", "BBBB"));
    assert.equal((await change("remove", "AAAA", directory)).status, 0);
    assert.equal(fs.readFileSync(file, "utf8"), contents("BBBB"));
    assert.equal((await change("add", "AAAA", directory)).status, 0);
    assert.equal((await change("remove", "BBBB", directory)).status, 0);
    assert.equal(fs.readFileSync(file, "utf8"), contents("AAAA"));
    // Taking out one that is gone leaves the rest as it is.
    assert.equal((await change("remove", "BBBB", directory)).status, 3);
    assert.equal(fs.readFileSync(file, "utf8"), contents("AAAA"));
  });

  test("a change kept out by another writes nothing and leaves the lock to its owner", async (t) => {
    const directory = home(t, [lineOf("AAAA")]);
    fs.mkdirSync(path.join(lockOf(directory), "1; rm -rf $HOME"), { recursive: true });
    for (const [name, key] of [["add", "BBBB"], ["remove", "AAAA"]]) {
      const run = await attempt(name, key, directory);
      assert.deepEqual([run.status, run.stdout, run.stderr], [5, "file-locked", ""]);
    }
    assert.deepEqual(listed(directory), [lineOf("AAAA")]);
    assert.deepEqual(fs.readdirSync(lockOf(directory)), ["1; rm -rf $HOME"]);
  });

  test("the lock holds although another program puts a new file in the old one's place", async (t) => {
    const directory = home(t, ["# kept", lineOf("AAAA")]);
    const removal = change("remove", "AAAA", directory, { bin: slowTail(directory) });
    await until(path.join(directory, "rewriting"));
    const file = path.join(directory, ".ssh/authorized_keys");
    fs.copyFileSync(file, `${file}.new`);
    fs.renameSync(`${file}.new`, file);
    assert.ok(keptOut(await attempt("add", "BBBB", directory)));
    assert.equal((await removal).status, 0);
    assert.equal((await attempt("add", "BBBB", directory)).status, 0);
    assert.deepEqual(listed(directory), ["# kept", lineOf("BBBB")]);
  });

  for (const signal of ["SIGHUP", "SIGTERM"]) {
    test(`a change that has begun ends as it should on ${signal}, and lets go`, async (t) => {
      const directory = home(t, ["# kept", lineOf("AAAA")]);
      let child;
      const options = { bin: slowTail(directory), started: (process) => (child = process) };
      const removal = attempt("remove", "AAAA", directory, options);
      await until(path.join(directory, "rewriting"));
      process.kill(-child.pid, signal);
      assert.equal((await removal).status, 0);
      assert.deepEqual(listed(directory), ["# kept"]);
      assert.ok(!fs.existsSync(lockOf(directory)));
    });
  }

  test("a change that is killed leaves its lock, which nothing takes away", async (t) => {
    const directory = home(t, ["# kept", lineOf("AAAA")]);
    let child;
    const removal = attempt("remove", "AAAA", directory, { bin: slowTail(directory), started: (process) => (child = process) });
    await until(path.join(directory, "rewriting"));
    process.kill(-child.pid, "SIGKILL");
    await removal;
    const left = fs.readdirSync(lockOf(directory));
    assert.equal(left.length, 1);
    assert.ok(keptOut(await attempt("add", "BBBB", directory)));
    assert.deepEqual(fs.readdirSync(lockOf(directory)), left);
    assert.deepEqual(listed(directory), ["# kept", lineOf("AAAA")]);
  });

  test("a change whose script fails lets go", async (t) => {
    const directory = home(t, [lineOf("AAAA")]);
    const bin = path.join(directory, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "mktemp"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    assert.equal((await attempt("remove", "AAAA", directory, { bin })).status, 1);
    assert.ok(!fs.existsSync(lockOf(directory)));
    assert.deepEqual(listed(directory), [lineOf("AAAA")]);
  });

  test("a lock that cannot be made is an error of its own, and changes nothing", async (t) => {
    const directory = home(t, [lineOf("AAAA")]);
    for (const [name, key] of [["add", "BBBB"], ["remove", "AAAA"]]) {
      fs.chmodSync(path.join(directory, ".ssh"), 0o500);
      const run = await attempt(name, key, directory);
      fs.chmodSync(path.join(directory, ".ssh"), 0o700);
      assert.deepEqual([run.status, run.stdout], [1, ""]);
      assert.match(run.stderr, /authorized_keys\.octoboard-lock could not be made: /);
    }
    assert.deepEqual(listed(directory), [lineOf("AAAA")]);
  });

  // `cp` is where the removal has read the file: what it writes right after is another program's change.
  const appended = `/bin/cp "$@" && echo '${lineOf("CCCC")}' >> "$1"`;
  const sameLength = `/bin/cp "$@" && printf '%s\\n' '# KEPT' '${lineOf("AAAA")}' > "$1"`;
  for (const shell of shells) {
    for (const compare of ["cmp", "od"]) {
      test(`what a program without the lock wrote meanwhile stays, seen by ${compare} (${shell})`, async (t) => {
        const cases = [
          [appended, ["# kept", lineOf("AAAA"), lineOf("CCCC")]],
          [sameLength, ["# KEPT", lineOf("AAAA")]],
        ];
        for (const [meanwhile, lines] of cases) {
          const directory = home(t, ["# kept", lineOf("AAAA")]);
          const bin = fewTools(directory, compare);
          fs.rmSync(path.join(bin, "cp"));
          fs.writeFileSync(path.join(bin, "cp"), `#!/bin/sh\n${meanwhile}\n`, { mode: 0o755 });
          const run = await attempt("remove", "AAAA", directory, { shell, bin, only: true });
          assert.deepEqual([run.status, run.stdout], [1, ""]);
          assert.match(run.stderr, /was changed by another program meanwhile: nothing was written to it/);
          assert.deepEqual(listed(directory), [...lines].sort());
          assert.deepEqual(fs.readdirSync(directory).sort(), [".ssh", "bin"]);
          assert.ok(!fs.existsSync(lockOf(directory)));
          // Asked for again, with nobody else writing, it takes out its own line alone.
          assert.equal((await attempt("remove", "AAAA", directory, { shell })).status, 0);
          assert.deepEqual(listed(directory), lines.filter((line) => line !== lineOf("AAAA")).sort());
        }
      });
    }
  }

  test("a removal that cannot compare the file with its copy writes nothing", async (t) => {
    const directory = home(t, ["# kept", lineOf("AAAA")]);
    const run = await attempt("remove", "AAAA", directory, { bin: fewTools(directory), only: true });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /could not be compared with its copy: nothing was written to it/);
    assert.deepEqual(listed(directory), ["# kept", lineOf("AAAA")]);
    assert.ok(!fs.existsSync(lockOf(directory)));
  });

  test("a host without flock, Perl, lockf or cmp keeps its changes apart all the same", async (t) => {
    const directory = home(t, [lineOf("AAAA")]);
    const only = { bin: fewTools(directory, "od"), only: true };
    const runs = await Promise.all([change("add", "BBBB", directory, only), change("remove", "AAAA", directory, only)]);
    assert.deepEqual(runs.map((run) => run.status), [0, 0], runs.map((run) => run.stderr).join());
    assert.deepEqual(listed(directory), [lineOf("BBBB")]);
  });

  test("a removal finds no line where there is no folder for keys, and makes none", async (t) => {
    const directory = home(t);
    assert.equal((await change("remove", "AAAA", directory)).status, 3);
    assert.deepEqual(fs.readdirSync(directory), []);
  });
});
