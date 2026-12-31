// @vitest-environment jsdom
// A press on Submit while the patterns of the text fields are being tested: the tests run apart from the panel
// (`patternCheck.ts`), so each waits here until the test settles it.
import { messageText } from "../i18n/catalog";
import "../input/focusGuard";
import { act } from "react";
import { expect, it, vi } from "vitest";

import type { PatternResult } from "../forms/patternCheck";
import { click, type } from "../test/dom";
import { buttonNamed, fieldError, mount, settle } from "./questionsPanelTestSupport";

const checks: Array<(result: PatternResult) => void> = [];
vi.mock("../forms/patternCheck", () => ({
  checkPattern: () => new Promise<PatternResult>((resolve) => checks.push(resolve)),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const field = () => document.querySelector<HTMLInputElement>("[data-question-page] [data-page-field=e] input")!;
const submit = () => document.getElementById("questions-submit")!;
const resolve = (result: PatternResult) => act(async () => checks.shift()!(result));

async function pressed() {
  checks.length = 0;
  const panel = mount([{ title: "Form", fields: [{ type: "text", name: "e", label: "E", pattern: "\\d+" }] }]);
  await settle();
  type(field(), "12");
  await click(buttonNamed("Submit"));
  return panel;
}

it("disables the fields and shows Submit pending while the patterns are tested, then sends what they held", async () => {
  const panel = await pressed();
  expect(field().disabled).toBe(true);
  expect(submit().getAttribute("aria-busy")).toBe("true");
  await click(submit());
  expect(checks).toHaveLength(1);
  await resolve("match");
  expect(panel.submits()).toHaveLength(1);
  expect((panel.submits()[0] as { data: unknown }).data).toEqual({ e: "12" });
});

it("enables a form whose value did not match again, with the value kept and the error shown", async () => {
  const panel = await pressed();
  await resolve("mismatch");
  expect(panel.submits()).toHaveLength(0);
  expect(field().disabled).toBe(false);
  expect(field().value).toBe("12");
  expect(fieldError("e")).toBe(messageText("en", "report.invalid.pattern"));
});

it("says apart from a mismatch that a value could not be checked in time, and sends once a later test matches", async () => {
  const panel = await pressed();
  await resolve("unchecked");
  expect(panel.submits()).toHaveLength(0);
  expect(fieldError("e")).toContain("could not be checked");
  await click(buttonNamed("Submit"));
  await resolve("match");
  expect(panel.submits()).toHaveLength(1);
});

it("sends nothing when the panel is gone before the tests settle", async () => {
  const panel = await pressed();
  panel.close();
  await resolve("match");
  expect(panel.submits()).toHaveLength(0);
});

it("tests no pattern of an empty optional field", async () => {
  checks.length = 0;
  const panel = mount([{ title: "Form", fields: [{ type: "text", name: "e", label: "E", pattern: "\\d+" }] }]);
  await settle();
  await click(buttonNamed("Submit"));
  expect(checks).toHaveLength(0);
  expect(panel.submits()).toHaveLength(1);
});
