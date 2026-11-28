import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { iconDrawings, iconNames, iconSource, license } from "./lucide.mjs";

test("independent icon lists produce a stable union and Swift cases", (t) => {
  const directory = pathToFileURL(mkdtempSync(path.join(tmpdir(), "lucide-")) + path.sep);
  t.after(() => rmSync(directory, { recursive: true }));
  writeFileSync(new URL("one.json", directory), '["refresh-cw","copy"]');
  writeFileSync(new URL("two.json", directory), '["copy","trash-2"]');
  const names = iconNames(directory);
  assert.deepEqual(names, ["copy", "refresh-cw", "trash-2"]);
  assert.match(iconSource(names), /case `refreshCw` = "refresh-cw"/);
  assert.match(iconSource(names), /case `trash2` = "trash-2"/);
  writeFileSync(new URL("two.json", directory), '["../copy"]');
  assert.throws(() => iconNames(directory), /Invalid Lucide name in two.json/);
});

test("the desktop renders every requested action as a menu-sized template", async () => {
  const names = iconNames();
  const drawings = await iconDrawings(names);
  assert.deepEqual(Object.keys(drawings), names);
  assert.match(drawings["message-circle-text"], /M 8 10 h 8 M 8 14 h 5/);
  for (const svg of Object.values(drawings)) {
    assert.match(svg, /width="20" height="20" viewBox="0 0 24 24"/);
    assert.match(svg, /stroke="#000000"/);
    assert.doesNotMatch(svg, /currentColor|class=|aria-/);
  }
  await assert.rejects(iconDrawings(["missing-icon-name"]), /Unknown Lucide icon/);
  assert.match(readFileSync(license, "utf8"), /Lucide Icons and Contributors[\s\S]*Cole Bemis/);
});
