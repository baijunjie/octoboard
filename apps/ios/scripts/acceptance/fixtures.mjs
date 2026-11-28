#!/usr/bin/env node
// The files the acceptance UI tests (`UITests/Acceptance*.swift`) work on, made under the scratch home of a daemon that
// was set up for them: repositories with every kind of change the change viewer words, files of the kinds the file
// viewer shows, and, with `--codex`, a copy of the real Codex CLI that has no account.
//
//   node scripts/acceptance/fixtures.mjs <connection.json> [--codex <path to the codex executable>]
//
// The connection file is the one the scratch host writes; only its `home` is read. The home must be a temporary
// directory that is not this user's own, and nothing outside it is written. Nothing is ever replaced or removed: a home
// that already holds `projects/` is refused, and a fresh run takes a fresh home. Run it before the daemon first starts,
// so the daemon's first look at the installed agents finds the copied CLI.
import { spawnSync } from "node:child_process";
import { chmodSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

/** The size of the untracked binary file, whose stand-in in the change viewer names it. */
export const BINARY_SIZE = 1500;
/** The size of `large.txt` and `renamed-large.txt`, over the 4 MiB the daemon delivers of a file (`MAX_FILE_BYTES`). */
export const LARGE_SIZE = 4_200_000;
const LARGE = `${"x".repeat(99)}\n`.repeat(LARGE_SIZE / 100);

/** `home` resolved, or a throw when it is not a scratch directory apart from the user's own home `own`. */
export function scratchHome(home, { own = homedir(), roots = ["/private/tmp", tmpdir()] } = {}) {
  if (typeof home !== "string" || !path.isAbsolute(home)) throw new Error("The connection file names no home.");
  const real = realpathSync(home);
  const within = (root) => {
    const relative = path.relative(realpathSync(root), real);
    return relative !== "" && relative.split(path.sep)[0] !== ".." && !path.isAbsolute(relative);
  };
  if (real === realpathSync(own) || !roots.some((root) => existsSync(root) && within(root))) {
    throw new Error(`${real} is not a scratch home: use a directory under the system's temporary directory.`);
  }
  return real;
}

/** An RGB PNG of `width` by `height` pixels, coloured by `pixel(x, y)`. */
export function png(width, height, pixel) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const framed = Buffer.alloc(body.length + 8);
    framed.writeUInt32BE(data.length, 0);
    body.copy(framed, 4);
    framed.writeUInt32BE(crc32(body), body.length + 4);
    return framed;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rows.set(pixel(x, y), y * (width * 3 + 1) + 1 + x * 3);
  }
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/** A one-page PDF saying `text`, with a correct cross-reference table. */
export function pdf(text) {
  const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = out.length;
    out += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const start = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  return Buffer.from(`${out}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`, "latin1");
}

const svg = (fill) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80" width="120" height="80">\n  <circle cx="60" cy="40" r="30" fill="${fill}"/>\n</svg>\n`;
const guide = (title) => `# ${title}\n\nA paragraph of the document.\n\n![A badge](badge.png)\n\nSee [the notes](notes.md).\n`;
const NOTES = "# Notes\n\nReached through a link.\n";

class Repository {
  constructor(home, dir) {
    this.home = home;
    this.dir = path.join(home, "projects", dir);
    mkdirSync(this.dir, { recursive: true });
    this.git("init", "--quiet", "--initial-branch=main");
  }

  /** Runs git in an environment of the scratch home's, so no configuration, credential or hook of the user's applies. */
  tryGit(...args) {
    const env = { HOME: this.home, PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", LANG: "en_US.UTF-8" };
    return spawnSync("git", args, { cwd: this.dir, env, encoding: "utf8" });
  }

  git(...args) {
    const { status, stdout, stderr } = this.tryGit(...args);
    if (status !== 0) throw new Error(`git ${args.join(" ")} failed in ${this.dir}: ${stderr || stdout}`);
    return stdout;
  }

  write(files) {
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(this.dir, name);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
    return this;
  }

  commit(message, files = {}) {
    this.write(files).git("add", "--all");
    this.git("commit", "--quiet", "--message", message);
    return this;
  }
}

/** `library`: the files the Files panel, the viewer, the `@` picker and the attachments are checked with. */
function library(home, images) {
  new Repository(home, "library").commit("Start", {
    ".gitignore": "build/\n",
    "README.md": "# Library\n\nStart with [the guide](docs/guide.md).\n",
    "docs/guide.md": guide("Guide"),
    "docs/notes.md": NOTES,
    "docs/badge.png": images.badge,
    "images/gradient.png": images.gradient,
    "images/circle.svg": svg("teal"),
    "images/square.svg":
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">\n  <!-- needle-in-svg -->\n  <rect width="10" height="10" fill="navy"/>\n</svg>\n',
    "images/broken.svg": '<svg xmlns="http://www.w3.org/2000/svg"><circle\n',
    "src/app/main.swift": 'import Foundation\n\n// needle-in-swift\nlet greeting = "Hello"\nprint(greeting)\n',
    "src/app/deeply/nested/Leaf.swift": "struct Leaf {}\n",
    "attachments/report.pdf": pdf("Acceptance report"),
    "attachments/server.log": Array.from({ length: 400 }, (_, line) => `line ${line + 1} of the log\n`).join(""),
    "attachments/Sample.swift": "func sample() -> Int { 42 }\n",
  }).write({ "build/output.txt": "ignored\n" });
}

/** A repository whose `main` tracks a bare one under `projects/remotes`. */
function tracked(home, dir, files) {
  const repository = new Repository(home, dir).commit("Start", files);
  const remote = path.join(home, "projects", "remotes", `${dir}.git`);
  repository.git("clone", "--quiet", "--bare", repository.dir, remote);
  repository.git("remote", "add", "origin", remote);
  repository.git("fetch", "--quiet", "origin");
  repository.git("branch", "--quiet", "--set-upstream-to=origin/main", "main");
  return repository;
}

/** `behind` has one commit to pull; `ahead` one to push, a branch to switch to and an edit to restore. */
function remotes(home) {
  const behind = tracked(home, "behind", { "shared.txt": "one\n" });
  // The remote's `main` moves on by a commit made on a side branch, so the checked-out `main` stays where it was.
  behind.git("switch", "--quiet", "--create", "elsewhere");
  behind.commit("From another clone", { "shared.txt": "one\ntwo\n" });
  behind.git("push", "--quiet", "origin", "elsewhere:main");
  behind.git("switch", "--quiet", "main");

  const ahead = tracked(home, "ahead", { "shared.txt": "one\n", "edited.txt": "committed\n", "large.txt": LARGE });
  ahead.git("branch", "feature/switch-target");
  ahead.commit("Not pushed yet", { "local.txt": "local\n" });
}

/** `branches`: `main` checked out, and `topic` two commits ahead of it, to be compared by the branch selector. */
function branches(home) {
  const repository = new Repository(home, "branches").commit("Start", { "shared.txt": "one\n" });
  repository.git("switch", "--quiet", "--create", "topic");
  repository.commit("Edit the shared file", { "shared.txt": "one\ntwo\n" });
  repository.commit("Add two files", { "added.txt": "added\n", "notes/topic.md": "# Topic\n" });
  repository.git("switch", "--quiet", "main");
}

/** `mono`, whose project is `mono/app`: untracked files, renames across the project's boundary and renames without
 * edits: a text file, an image, an SVG, a document, one of a symbolic link, whose content cannot be read as a file's, and one of a file too large for the
 * daemon to deliver whole. */
function boundary(home, images) {
  const mono = new Repository(home, "mono").write({
    "app/source.txt": Array.from({ length: 40 }, (_, line) => `line ${line + 1}\n`).join(""),
    "app/unchanged.txt": "An unchanged file that is renamed.\nIts second line.\n",
    "app/unchanged.png": images.gradient,
    "app/unchanged.svg": svg("olive"),
    "app/unchanged.md": guide("Renamed"),
    "app/large.txt": LARGE,
    "app/edited.txt": "before\n",
    "app/badge.png": images.badge,
    "app/notes.md": NOTES,
    "app/leaving.md": guide("Leaving"),
    "app/leaving.svg": svg("maroon"),
    "shared/arriving.svg": svg("purple"),
    "shared/arriving.md": guide("Arriving"),
  });
  symlinkSync("source.txt", path.join(mono.dir, "app/link"));
  mono.commit("Start");
  for (const [from, to] of [
    ["shared/arriving.svg", "app/arrived.svg"],
    ["shared/arriving.md", "app/arrived.md"],
    ["app/leaving.md", "shared/left.md"],
    ["app/leaving.svg", "shared/left.svg"],
    ["app/unchanged.txt", "app/renamed.txt"],
    ["app/unchanged.png", "app/renamed.png"],
    ["app/unchanged.svg", "app/renamed.svg"],
    ["app/unchanged.md", "app/renamed.md"],
    ["app/large.txt", "app/renamed-large.txt"],
    ["app/link", "app/renamed-link"],
  ]) {
    // `git mv` does not make the directory it moves into, and the last file moved out takes it away.
    mkdirSync(path.dirname(path.join(mono.dir, to)), { recursive: true });
    mono.git("mv", from, to);
  }
  mono.write({
    "app/edited.txt": "after\n",
    "app/untracked.svg": svg("orange"),
    "app/untracked.md": guide("Untracked"),
    "app/untracked.bin": Buffer.from(Array.from({ length: BINARY_SIZE }, (_, index) => (index * 7) % 256)),
  });
}

/** `conflict`: a merge stopped at an SVG and a Markdown file both sides edited. */
function conflict(home) {
  const repository = new Repository(home, "conflict").commit("Start", { "logo.svg": svg("red"), "guide.md": "# Guide\n\nbase\n" });
  repository.git("switch", "--quiet", "--create", "theirs");
  repository.commit("Theirs", { "logo.svg": svg("green"), "guide.md": "# Guide\n\ntheirs\n" });
  repository.git("switch", "--quiet", "main");
  repository.commit("Ours", { "logo.svg": svg("blue"), "guide.md": "# Guide\n\nours\n" });
  if (repository.tryGit("merge", "--quiet", "theirs").status === 0) throw new Error("The merge was expected to stop at conflicts.");
}

/** Makes every fixture under `home`, which must hold none yet. */
export function makeFixtures(home) {
  const projects = path.join(home, "projects");
  if (existsSync(projects)) throw new Error(`${projects} exists already: use a fresh scratch home.`);
  const fresh = { flag: "wx" };
  writeFileSync(path.join(home, ".gitconfig"), "[user]\n\tname = Acceptance\n\temail = acceptance@example.invalid\n[commit]\n\tgpgSign = false\n", fresh);
  // The daemon takes its environment from a login shell, and macOS's path_helper reorders an inherited PATH.
  writeFileSync(path.join(home, ".zshrc"), `export PATH="${home}/bin:/usr/bin:/bin:/usr/sbin:/sbin"\n`, fresh);
  const images = {
    gradient: png(1200, 800, (x, y) => [(x * 255) / 1200, (y * 255) / 800, 128]),
    badge: png(64, 64, (x, y) => (((x >> 3) + (y >> 3)) % 2 ? [220, 60, 60] : [250, 250, 250])),
  };
  for (const make of [library, remotes, branches, boundary, conflict]) make(home, images);
  mkdirSync(path.join(projects, "added-later"));
}

/** Copies the Codex CLI into the home, which must hold none yet, with a placeholder where its API key goes, so that it
 * opens at its composer rather than at its login screen. The placeholder signs nothing in. `library`, whose sessions the
 * tests open, is trusted in advance, so that they start at the composer too. `.codex-signed-out` is the directory of an
 * account that never signed in. A `qwen` that only fails stands for a second installed agent, so that the pickers have
 * another one to pick; no test opens a session with it. */
export function installCodex(home, executable) {
  const target = path.join(home, "bin", "codex");
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(realpathSync(executable), target, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
  chmodSync(target, 0o755);
  writeFileSync(path.join(home, "bin", "qwen"), "#!/bin/sh\nexit 1\n", { mode: 0o755, flag: "wx" });
  mkdirSync(path.join(home, ".codex"), { recursive: true, mode: 0o700 });
  const auth = { auth_mode: "apikey", OPENAI_API_KEY: "sk-acceptance-not-a-key" };
  writeFileSync(path.join(home, ".codex", "auth.json"), JSON.stringify(auth), { mode: 0o600, flag: "wx" });
  const trusted = `[projects.${JSON.stringify(path.join(home, "projects", "library"))}]\ntrust_level = "trusted"\n`;
  writeFileSync(path.join(home, ".codex", "config.toml"), trusted, { mode: 0o600, flag: "wx" });
  mkdirSync(path.join(home, ".codex-signed-out"), { mode: 0o700 });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  try {
    const [connection, option, codex, ...rest] = process.argv.slice(2);
    if (!connection || rest.length || (option && (option !== "--codex" || !codex))) {
      throw new Error("Usage: node scripts/acceptance/fixtures.mjs <connection.json> [--codex <path>]");
    }
    const home = scratchHome(JSON.parse(readFileSync(connection, "utf8")).home);
    makeFixtures(home);
    if (codex) installCodex(home, codex);
    console.log(`Fixtures are ready under ${home}.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
