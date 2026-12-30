// Checks that the composer's editor draws its caret beside everything it draws in place of text as it draws it beside
// plain text: as tall, and at the same height in its line. The editor draws its own caret (`drawSelection`), measured
// from what stands beside it, so a widget that is not text-tall (a list item's marker slot, as tall as the line) or that
// stands off its text (inline code's padded tint) gives a caret of its own height or in the wrong place unless it says
// where its edges are; each new widget has brought that back. Every case puts the caret beside a widget, after and
// before it, at a line's start, middle and end and on a line holding nothing else, with the caret's association to
// either side, and compares the drawn caret with one beside plain text. A paste also checks that the caret, resting
// after the space added behind a pasted image, follows as the image's chip widens when the saved path replaces its
// temporary name. The Questions card also checks that a press below a short answer reaches the editable region,
// places the caret at the end, and lets the user keep typing.
//
//   pnpm gallery:caret [--url <origin>]
//
// It loads the gallery's `composer-attachments-overflow` scenario (whose draft holds attachment chips) in Playwright's
// WebKit, the engine the desktop app runs in (`pnpm exec playwright install webkit`, run from this package, fetches it),
// and writes each case into the editor itself. A caret is drawn only on a line the selection touches, which shows its
// Markdown marks, so the lines rendered around the caret's line (a hidden fence or heading underline, a rule) are
// checked from the line beside them. It then checks the four-line answer in `questions-fields`. The page loads take
// a heavy-step slot of the machine-wide lock `pnpm verify` also takes (`scripts/verify/lock.mjs`).
//
// Exit status: 0 when all checks pass, 1 on a failed check, 2 when the check could not run, 128 plus the signal's
// number when interrupted.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { acquireSlot, describeWait } from "../../../scripts/verify/lock.mjs";
import { createRun, firstLine, launchWebkit, loadFrame, READ_TIMEOUT_MS, SetupError, startGalleryServer, within } from "./gallery-browser.mjs";

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMPOSER_SCENARIO = "composer-attachments-overflow";
const QUESTIONS_SCENARIO = "questions-fields";
/** How far a caret may be from the plain-text caret's top and height, in CSS pixels. */
const TOLERANCE = 0.5;

/**
 * The cases, each a draft with `|` where the caret goes. `@M` stands for a mention chip and `@A` for an attachment chip.
 * A case runs with the caret associated with the text before it and with the text after it, and is compared with the
 * caret beside plain text, or, marked `code`, inside inline code, with the caret between two of the code's letters. A
 * case beside inline code also says whether the caret is to be drawn inside its tint (`in`) or outside it (`out`).
 */
const CASES = [
  ["plain text, mid line", "plain te|xt"],
  ["empty line", "above\n|\nbelow"],
  // Chips, both kinds.
  ...["@M", "@A"].flatMap((chip) => [
    [`${chip} at line start, before`, `|${chip} text`],
    [`${chip} at line start, after`, `${chip}| text`],
    [`${chip} mid line, before`, `text |${chip} text`],
    [`${chip} mid line, after`, `text ${chip}| text`],
    [`${chip} at line end, before`, `text |${chip}`],
    [`${chip} at line end, after`, `text ${chip}|`],
    [`${chip} alone, before`, `|${chip}`],
    [`${chip} alone, after`, `${chip}|`],
    [`two ${chip} chips, between`, `${chip}|${chip}`],
  ]),
  // List marks: bullet, number, task boxes, nested, empty items, a chip first.
  ["bullet item, text start", "- |text"],
  ["bullet item, text end", "- text|"],
  ["empty bullet item", "- a\n- |"],
  ["empty bullet item, alone", "- |"],
  ["bullet item, chip first", "- |@M text"],
  ["bullet item, chip only", "- @M|"],
  ["numbered item, text start", "1. |text"],
  ["empty numbered item", "1. a\n2. |"],
  ["two-digit numbered item, text start", "10. |text"],
  ["task item, text start", "- [ ] |text"],
  ["empty task item", "- [ ] a\n- [ ] |"],
  ["done task item, text start", "- [x] |text"],
  ["done task item, chip first", "- [x] |@A text"],
  ["nested item, text start", "- a\n  - |text"],
  ["empty nested item", "- a\n  - |"],
  ["empty nested task item", "- a\n  - [ ] |"],
  // A list mark typed under a paragraph's line, drawn before Markdown takes it for an item.
  ["empty bullet under a paragraph", "intro\n- |"],
  ["empty numbered item under a paragraph", "intro\n1. |"],
  // Inline code: its edges outside and inside its tint, at a line's start, middle and end.
  ["inline code at line start, outside", "|`code` text", "text", "out"],
  ["inline code at line start, inside", "`|code` text", "code", "in"],
  ["inline code mid line, outside before", "text |`code` text", "text", "out"],
  ["inline code mid line, inside start", "text `|code` text", "code", "in"],
  ["inline code mid line, inside end", "text `code|` text", "code", "in"],
  ["inline code mid line, outside after", "text `code`| text", "text", "out"],
  ["inline code at line end, inside", "text `code|`", "code", "in"],
  ["inline code at line end, outside", "text `code`|", "text", "out"],
  ["inline code alone, outside after", "`code`|", "text", "out"],
  // Inline elements rendered on the caret's own line, the caret outside them (their marks hidden), and at their edge.
  ["bold rendered before the caret", "**bold** te|xt"],
  ["bold rendered, the caret a space after it", "**bold** |text"],
  ["inline code rendered, the caret a space after it", "`code` |text", "text", "out"],
  ["inline code rendered, the caret a space before it", "text| `code`", "text", "out"],
  ["link rendered before the caret", "[link](https://example.com) te|xt"],
  ["struck text at its closing edge", "~~gone~~|"],
  ["escape rendered before the caret", "\\*not italic* te|xt"],
  // Lines rendered beside the caret's: hidden fences, a hidden heading underline, a rule.
  ["line above a fenced block", "above|\n```\ncode\n```"],
  ["line below a fenced block", "```\ncode\n```\n|below"],
  ["line below a setext heading", "Title\n===\n|below"],
  ["line above a rule", "above|\n\n---"],
  ["line below a rule", "---\n\n|below"],
  ["rule line itself, start", "|---"],
  ["rule line itself, end", "---|"],
];

const USAGE = `Usage: pnpm gallery:caret [--url <origin>]

Checks in WebKit that the composer's caret beside every widget the editor draws is as tall as, and level with, the
caret beside plain text, and follows a pasted image chip as it widens. Also checks that the blank area below a
short answer in the Questions card takes focus and typing.

  --url <origin>  Use the gallery served at this origin (a running \`pnpm gallery\`) instead of starting a dev
                  server of this checkout.
  -h, --help      This text.`;

/** Runs in the page: writes each case into the editor and measures the caret it draws. */
async function measure({ cases, tolerance }) {
  const content = document.querySelector(".composer-editor .cm-content");
  // CodeMirror keeps its view on its content element's tile (`EditorView.findFromDOM`).
  const view = content?.cmTile?.root?.view;
  if (!view) return { setup: "the composer's editor is not on the page" };
  const { tokenMarker, TOKEN_MARKER } = await import("/src/composer/draftSegments.ts");
  const attachment = new RegExp(TOKEN_MARKER.source, "u").exec(view.state.doc.toString())?.[0];
  if (!attachment) return { setup: "the scenario's draft holds no attachment chip" };
  const mention = tokenMarker({ kind: "mention", mention: "file", label: "server.ts", content: "src/server.ts" });
  const Selection = view.state.selection.constructor;
  const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  view.focus();
  await frames();

  /** The drawn caret's top, from its line's top, and its height; or why there is none. */
  const caretAt = async (text, head, assoc) => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: Selection.cursor(head, assoc) });
    await frames();
    if (view.state.selection.main.head !== head) return { moved: view.state.selection.main.head };
    const cursor = document.querySelector(".cm-cursor-primary");
    if (!cursor) return { missing: true };
    const rect = cursor.getBoundingClientRect();
    const line = view.lineBlockAt(head);
    // The tint of the inline code nearest the caret, on its line.
    const tints = [...document.querySelectorAll(".md-inline-code")].map((tint) => tint.getBoundingClientRect()).filter((tint) => tint.bottom > rect.top && tint.top < rect.bottom);
    const tint = tints.sort((a, b) => Math.min(Math.abs(a.left - rect.left), Math.abs(a.right - rect.left)) - Math.min(Math.abs(b.left - rect.left), Math.abs(b.right - rect.left)))[0];
    return { top: rect.top - (line.top + view.documentTop), height: rect.height, inTint: tint ? rect.left > tint.left && rect.left < tint.right : null };
  };

  const pastedImageProblem = async () => {
    const prefix = "See ";
    await caretAt(prefix, prefix.length, -1);
    const { IMAGES } = await import("/src/fixtures/viewerImages.ts");
    const { mediaType, data } = IMAGES.before_png;
    const image = new File([Uint8Array.from(atob(data), (byte) => byte.charCodeAt(0))], "image.png", { type: mediaType });
    const clipboardData = new DataTransfer();
    clipboardData.items.add(image);

    // Hold the file read until the pending chip and its caret have been painted. The fixture daemon then saves it
    // through the normal paste path and gives it a longer name.
    const read = FileReader.prototype.readAsDataURL;
    const reading = new Promise((resolve) => {
      FileReader.prototype.readAsDataURL = function (blob) {
        if (blob.name !== image.name || blob.size !== image.size) return read.call(this, blob);
        FileReader.prototype.readAsDataURL = read;
        resolve(() => read.call(this, blob));
      };
    });
    content.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    const resumeRead = await reading;
    await frames();
    const chip = () => content.querySelector('[data-attachment-chip="image"]');
    const pending = chip()?.getBoundingClientRect();
    const end = view.state.doc.length;
    const atEnd = () => view.state.selection.main.empty && view.state.selection.main.head === end;
    const initiallyAtEnd = atEnd();
    const saved = new Promise((resolve) => {
      const observer = new MutationObserver(() => {
        if (!chip()?.textContent?.includes("paste-")) return;
        observer.disconnect();
        resolve();
      });
      observer.observe(content, { subtree: true, childList: true, characterData: true });
    });
    resumeRead();
    await saved;
    await frames();
    const savedChip = chip()?.getBoundingClientRect();
    const cursor = document.querySelector(".cm-cursor-primary")?.getBoundingClientRect();
    if (!pending || !savedChip || savedChip.width <= pending.width + tolerance) return "the pasted image chip did not widen after being saved";
    if (!initiallyAtEnd || !atEnd()) return "the selection was not collapsed after the pasted image";
    if (!cursor) return "no caret was drawn";
    if (!new RegExp(`(?:${TOKEN_MARKER.source}) $`, "u").test(view.state.doc.toString()))
      return "the draft does not end in the pasted image's chip and an added space";
    // The space's own text rect, measured apart from the editor's caret geometry.
    const { node, offset } = view.domAtPos(end, -1);
    if (node.nodeType !== Node.TEXT_NODE || node.data[offset - 1] !== " ") return "the space after the pasted image chip is not drawn as text";
    const range = document.createRange();
    range.setStart(node, offset - 1);
    range.setEnd(node, offset);
    const space = range.getBoundingClientRect();
    const x = (cursor.left + cursor.right) / 2;
    return Math.abs(x - space.right) > tolerance ? `caret at ${x.toFixed(1)}px, the added space's right edge at ${space.right.toFixed(1)}px` : null;
  };

  const references = { text: await caretAt("plain text", 5, 1), code: await caretAt("`code`", 3, 1) };
  if (references.text.height === undefined || references.code.height === undefined) return { setup: "no caret beside plain text or code" };
  const results = [];
  for (const [name, draft, compared = "text", tint] of cases) {
    const reference = references[compared];
    const marked = draft.replaceAll("@M", mention).replaceAll("@A", attachment);
    const head = marked.indexOf("|");
    const text = marked.replace("|", "");
    for (const assoc of [-1, 1]) {
      const caret = await caretAt(text, head, assoc);
      let problem = null;
      if (caret.moved !== undefined) problem = `the caret could not rest there (it went to ${caret.moved}, not ${head})`;
      else if (caret.missing) problem = "no caret was drawn";
      else if (Math.abs(caret.height - reference.height) > tolerance || Math.abs(caret.top - reference.top) > tolerance)
        problem = `caret ${caret.height.toFixed(1)}px tall at ${caret.top.toFixed(1)}px in its line, beside ${compared} ${reference.height.toFixed(1)}px at ${reference.top.toFixed(1)}px`;
      else if (tint && caret.inTint !== (tint === "in")) problem = `caret drawn ${caret.inTint ? "inside" : "outside"} the inline code's tint, not ${tint === "in" ? "inside" : "outside"} it`;
      results.push({ name: `${name} (associated ${assoc < 0 ? "before" : "after"})`, problem });
    }
  }
  results.push({ name: "pasted image chip widens after saving", problem: await pastedImageProblem() });
  return { results };
}

async function checkAnswerClicks(page) {
  const editor = page.getByRole("textbox", { name: "What changed?", exact: true });
  const otherField = page.getByRole("textbox", { name: "Version", exact: true });
  const results = [];
  for (const [name, before] of [["an empty answer", ""], ["a one-line answer", "a"]]) {
    await editor.fill(before);
    await otherField.focus();
    const { x, y, hitEditor, belowText } = await editor.evaluate((content) => {
      const frame = content.closest(".composer-editor").getBoundingClientRect();
      const x = frame.left + frame.width / 2;
      const y = frame.top + frame.height * 0.75;
      const lastLine = content.querySelector(".cm-line:last-child").getBoundingClientRect();
      return { x, y, hitEditor: content.contains(document.elementFromPoint(x, y)), belowText: y > lastLine.bottom };
    });
    if (!belowText) throw new SetupError(`The test point does not fall below the text for ${name}`);
    if ((await editor.textContent()) !== before) throw new SetupError(`Unexpected starting text for ${name}`);

    await page.mouse.click(x, y);
    const focused = await editor.evaluate((content) => content === document.activeElement);
    await page.keyboard.type("b");
    const after = await editor.textContent();
    const problem = !hitEditor ? "the blank area was outside the editable region"
      : !focused ? "clicking the blank area did not focus the editor"
        : after !== before + "b" ? "typing did not append to the answer"
          : null;
    results.push({ name: `click below ${name}`, problem });
  }
  return results;
}

function parse() {
  try {
    const { values } = parseArgs({ options: { url: { type: "string" }, help: { type: "boolean", short: "h" } } });
    if (values.help) {
      console.log(USAGE);
      process.exit(0);
    }
    return values;
  } catch (error) {
    throw new SetupError(`${firstLine(error)}\n\n${USAGE}`);
  }
}

const run = createRun();

async function main() {
  const options = parse();
  // Held until the browser and the server are closed, so the next holder does not start while they still run.
  let release = () => {};
  try {
    release = await acquireSlot(`${path.basename(path.resolve(packageDir, "../.."))}: gallery caret geometry`, {
      onWait: (holders, ahead) => console.error(`Waiting for a free heavy-step slot; ${describeWait(holders, ahead)}`),
    });
    const origin = options.url ?? (await startGalleryServer((server) => run.own("Vite server", server))).origin;
    const browser = run.own("WebKit", await launchWebkit());
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const open = async (scenario, settleMs) => {
      const url = `${origin}/gallery-frame.html?${new URLSearchParams({ scenario, lang: "en", theme: "light" })}`;
      const problems = await loadFrame(page, url, { readyTimeoutMs: 60_000, settleMs });
      if (problems.length > 0) throw new SetupError(`The ${scenario} scenario did not load cleanly:\n  ${problems.join("\n  ")}`);
    };
    await open(COMPOSER_SCENARIO, 150);
    const outcome = await within(READ_TIMEOUT_MS, page.evaluate(measure, { cases: CASES, tolerance: TOLERANCE }), "Measuring caret geometry");
    if (outcome.setup) throw new SetupError(`Could not measure: ${outcome.setup}`);
    const failed = outcome.results.filter((result) => result.problem);
    for (const result of failed) console.log(`FAIL  ${result.name}\n      ${result.problem}`);
    console.log(`${outcome.results.length} caret measurements: ${outcome.results.length - failed.length} passed, ${failed.length} failed`);
    await open(QUESTIONS_SCENARIO, 0);
    const answers = await checkAnswerClicks(page);
    const failedAnswers = answers.filter((result) => result.problem);
    for (const result of failedAnswers) console.log(`FAIL  ${result.name}\n      ${result.problem}`);
    console.log(`${answers.length} answer click checks: ${answers.length - failedAnswers.length} passed, ${failedAnswers.length} failed`);
    return failed.length > 0 || failedAnswers.length > 0 ? 1 : 0;
  } finally {
    await run.close();
    release();
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  // When interrupted, the handler is closing everything and exits with the signal's code.
  if (!run.interrupted) {
    if (error instanceof SetupError) console.error(error.message);
    else console.error(error);
    process.exitCode = 2;
  }
}

await run.finish();
