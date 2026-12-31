// @vitest-environment jsdom
import { messageText } from "../../i18n/catalog";
import { act } from "react";
import { expect, it, onTestFinished, vi } from "vitest";

import { fieldVariantSelector, partSelector } from "../../primitives";
import { accessibleName, framesAsTimers, settleFrames } from "../../components/dialog/dialogTestSupport";
import type { PageContent } from "../../protocol";
import { fakeTimersKeepingFrames } from "../../test/clock";
import { BROWSER_HOST } from "../../test/hosts";
import { click, segmentOf, typeSegment } from "../../test/dom";
import { LAZY_IMPORT_TIMEOUT_MS, settleLazyImport } from "../../test/lazyImport";
import { testDaemon } from "../../test/testDaemon";
import { load, stubScrollerLayout } from "../../viewer/image/zoomTestSupport";
import { renderPage } from "./pageTestSupport";

vi.mock("../../preferences/theme", () => ({ useOctoboardTheme: () => ({ resolved: "light" }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const render = renderPage;

const button = (host: ParentNode, name: string) => [...host.querySelectorAll("button")].find((candidate) => candidate.textContent === name)!;
const field = (host: ParentNode, label: string) => [...host.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")].find((el) => el.labels?.[0]?.textContent === label)!;
const checkbox = (host: ParentNode, label: string) => [...host.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].find((el) => el.closest("label")?.textContent === label)!;
/** Waits for the Markdown renderer, which loads on first use, to have drawn what `selector` names. */
const markdownDrawn = (host: ParentNode, selector: string) => vi.waitFor(async () => {
  await settleLazyImport();
  expect(host.querySelector(selector)).not.toBeNull();
}, { timeout: LAZY_IMPORT_TIMEOUT_MS });
/** The page's headings in order, as `<level> <text>`. */
const outline = (host: ParentNode) => [...host.querySelectorAll("h1, h2, h3, h4, h5, h6")].map((heading) => `${heading.tagName.toLowerCase()} ${heading.textContent}`);
/** Waits for the page's headings to be exactly `expected`. A Markdown heading comes in only when the lazily loaded renderer has
 * drawn, and a callout's or section's heading is there from the first render, so a wait on "some heading of this level" ends
 * before the Markdown ones are drawn. */
const outlineIs = (host: ParentNode, expected: string[]) => vi.waitFor(async () => {
  await settleLazyImport();
  expect(outline(host)).toEqual(expected);
}, { timeout: LAZY_IMPORT_TIMEOUT_MS });
const slot = (host: ParentNode, name: string) => host.querySelector<HTMLElement>(`[data-page-field="${name}"]`)!;

const EVERY_KIND: PageContent = {
  title: "Release survey",
  body: [
    { type: "markdown", text: "Some **bold** words" },
    {
      type: "section", heading: "Details", children: [
        { type: "text", name: "name", label: "Name", placeholder: "Ada", description: "Your full name" },
        { type: "textarea", name: "story", label: "Story", rows: 3 },
        { type: "number", name: "count", label: "Count" },
        { type: "date", name: "day", label: "Day" },
        { type: "time", name: "at", label: "At" },
        { type: "datetime", name: "when", label: "When" },
        { type: "radio", name: "size", label: "Size", options: [{ value: "s", label: "Small" }, { value: "l", label: "Large" }], default: "s" },
        { type: "select", name: "color", label: "Color", options: [{ value: "r", label: "Red" }, { value: "g" }] },
        { type: "checkboxes", name: "tags", label: "Tags", options: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }], default: ["b"] },
        { type: "toggle", name: "urgent", label: "Urgent", description: "Jump the queue" },
        { type: "slider", name: "level", label: "Level", min: 0, max: 10, step: 2, default: 4 },
      ],
    },
    { type: "choices", name: "verdict", label: "Verdict", options: [{ value: "yes", label: "Yes" }, { value: "no" }] },
    { type: "submit" },
  ],
};

it("draws a stored date and time in the application's own segments, read-only, the day with its calendar button", async () => {
  const { host } = await render(EVERY_KIND, { submission: { day: "2027-01-09", at: "07:45", when: "2027-01-09T07:45" } });
  expect(slot(host, "day").querySelectorAll("[role=spinbutton]")).toHaveLength(3);
  expect(slot(host, "at").querySelectorAll("[role=spinbutton]")).toHaveLength(3);
  expect(slot(host, "when").querySelectorAll("[role=spinbutton]")).toHaveLength(6);
  expect(slot(host, "day").querySelector("button")).not.toBeNull();
  expect(slot(host, "at").querySelector("button")).toBeNull();
  expect(slot(host, "day").textContent).not.toContain("mm");
});

it("draws every kind of component with the application's own controls, read-only, with no submitter and no light surface of its own", async () => {
  const { host } = await render(EVERY_KIND);
  await markdownDrawn(host, "strong");
  expect(host.querySelector("h3")?.textContent).toBe("Release survey");
  expect(host.querySelector("h4")?.textContent).toBe("Details");
  expect(host.querySelector("strong")?.textContent).toBe("bold");
  // A stored page's fields are values to read, with no prompt to fill them in.
  expect(field(host, "Name").placeholder).toBe("");
  expect(host.textContent).toContain("Your full name");
  expect(field(host, "Story").tagName).toBe("TEXTAREA");
  expect((field(host, "Story") as HTMLTextAreaElement).rows).toBe(3);
  expect(field(host, "Count").getAttribute("inputmode")).toBe("decimal");
  // The date and time fields are the application's own segments, never the browser's picker.
  // (React Aria keeps an inert, hidden input of the field's type for form validation: out of every form and out of the tab order.)
  for (const hidden of host.querySelectorAll<HTMLInputElement>("input[type=date], input[type=time], input[type=datetime-local]")) {
    expect(hidden.tabIndex).toBe(-1);
    expect(hidden.getAttribute("form")).toBe("");
  }
  // An empty date or time shows nothing, not its segments' placeholders: a stored page has no prompt to fill it in.
  for (const [name, label] of [["day", "Day"], ["at", "At"], ["when", "When"]]) {
    expect(slot(host, name).querySelectorAll("[role=spinbutton]"), name).toHaveLength(0);
    expect(slot(host, name).textContent, name).toBe(label);
    expect(field(host, label).value, name).toBe("");
    expect(field(host, label).readOnly, name).toBe(true);
  }
  expect(host.querySelector('[role="radiogroup"]')?.textContent).toContain("Small");
  expect((host.querySelector('input[type=radio][value="s"]') as HTMLInputElement).checked).toBe(true);
  // The page's select is locked and keeps its label (its strength is `Select`'s, tested there).
  expect(host.querySelector<HTMLButtonElement>('[data-page-field="color"] button')?.disabled).toBe(true);
  expect(host.querySelector(`[data-page-field="color"] ${partSelector.fieldLabel}`)?.textContent).toBe("Color");
  // An unanswered select shows no "Choose an option" prompt on a stored page.
  expect(host.querySelector('[data-page-field="color"] button')).not.toBeNull();
  expect(host.querySelector('[data-page-field="color"] button')?.textContent).not.toContain(messageText("en", "report.selectPlaceholder"));
  expect(host.querySelector('[data-page-field=tags] [role="group"]')?.textContent).toContain("Alpha");
  expect(checkbox(host, "Beta").checked).toBe(true);
  expect(checkbox(host, "Alpha").checked).toBe(false);
  expect(host.querySelector('[role="switch"]')?.getAttribute("aria-label")).toBe("Urgent");
  expect(host.querySelector('[role="slider"], input[type=range]')).not.toBeNull();
  expect(field(host, "Name").readOnly).toBe(true);
  expect(field(host, "Story").readOnly).toBe(true);
  // A page that was never submitted draws no submitter: there is nothing to press.
  expect(host.querySelector("form")).toBeNull();
  expect(host.textContent).not.toContain("Verdict");
  for (const name of ["Submit", "Yes", "no"]) expect(button(host, name)).toBeUndefined();
  // The surface is the panel's, in both appearances: nothing here paints its own.
  expect(host.querySelector(".bg-white, [style*=background]")).toBeNull();
});

it("describes recommended radio and checkbox options without preselecting them", async () => {
  const options = [
    { value: "night", label: "Nightly", description: "Runs outside working hours.", recommended: true },
    { value: "manual", label: "Manual", description: "Start each backup yourself." },
  ];
  const { host } = await render({
    body: [
      { type: "radio", name: "schedule", label: "Backup", required: true, options },
      { type: "textarea", name: "schedule_note", label: "Extra instructions" },
      { type: "checkboxes", name: "checks", label: "Verify", required: true, options },
      { type: "textarea", name: "checks_note", label: "Verification notes" },
      { type: "submit" },
    ],
  });
  for (const name of ["schedule", "checks"]) {
    const inputs = slot(host, name).querySelectorAll<HTMLInputElement>("input[type=radio], input[type=checkbox]");
    expect([...inputs].map((input) => input.checked)).toEqual([false, false]);
    const recommended = inputs[0]!.closest("label")!;
    expect(recommended.textContent).toContain("Nightly");
    expect(document.getElementById(inputs[0]!.getAttribute("aria-describedby")!)?.textContent).toBe("Runs outside working hours.");
    expect(recommended.querySelector(partSelector.chip)?.textContent).toBe("Recommended");
    const manual = inputs[1]!.closest("label")!;
    expect(document.getElementById(inputs[1]!.getAttribute("aria-describedby")!)?.textContent).toBe("Start each backup yourself.");
    expect(manual.querySelector(partSelector.chip)).toBeNull();
  }
});

it("runs the recommended badge on from the option's label, with its Markdown drawn and its name unchanged", async () => {
  const options = [
    { value: "night", label: "Back up **nightly**", recommended: true },
    { value: "manual", label: "Manual" },
  ];
  const { host } = await render({
    body: [
      { type: "radio", name: "schedule", label: "Backup", options },
      { type: "checkboxes", name: "checks", label: "Verify", options },
    ],
  });
  for (const name of ["schedule", "checks"]) {
    const option = slot(host, name).querySelector("input[type=radio], input[type=checkbox]")!.closest("label")!;
    const badge = option.querySelector(partSelector.chip)!;
    const title = option.querySelector("strong")!.parentElement!;
    expect(title.textContent).toBe("Back up nightly");
    expect(title.classList).toContain("select-text");
    // One line of text holds both: a flex row would keep the badge off the label's last line.
    expect(badge.parentElement).toBe(title.parentElement);
    expect(badge.parentElement!.className).toBe("block");
    expect(badge.classList).toContain("inline-block");
    expect(option.textContent).toBe("Back up nightly , Recommended");
  }
});

function questionFields(kind: "radio" | "checkboxes", name: string, label: string, description?: string): PageContent["body"] {
  return [
    {
      type: kind, name, label, description, required: true,
      options: [
        { value: "night", label: "Nightly", description: "Runs outside working hours.", recommended: true },
        { value: "manual", label: "Manual", description: "Start each backup yourself." },
        { value: "__other__", other: true },
      ],
    },
    { type: "textarea", name: `${name}_note`, label: "Optional note", rows: 2 },
    {
      type: "textarea", name: `${name}_answer`, label, rows: 2, required: true,
      visible_when: { field: name, equals: "__other__" },
    },
  ];
}

async function renderQuestion(kind: "radio" | "checkboxes", description?: string) {
  const { host } = await render({
    body: [...questionFields(kind, "backup", "When should backups run?", description), { type: "submit" }],
  });
  const options = slot(host, "backup").querySelectorAll<HTMLInputElement>("input[type=radio], input[type=checkbox]");
  expect(options).toHaveLength(3);
  return { host, night: options[0]!, other: options[2]! };
}

it.each([
  ["radio", "radiogroup"],
  ["checkboxes", "group"],
] as const)("places the %s question description between its title and options", async (kind, role) => {
  const questionDescription = "Choose when backups should start.";
  const { host, night, other } = await renderQuestion(kind, questionDescription);
  const group = slot(host, "backup").querySelector(`[role="${role}"]`)!;
  const title = document.getElementById(group.getAttribute("aria-labelledby")!)!;
  const description = document.getElementById(group.getAttribute("aria-describedby")!)!;
  const firstOption = night.closest("label")!;
  const optionDescriptions = night.getAttribute("aria-describedby")!.split(/\s+/).map((id) => document.getElementById(id)?.textContent);

  expect(title.textContent).toBe("When should backups run?");
  expect(description.textContent).toBe(questionDescription);
  expect(title.compareDocumentPosition(description) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(description.compareDocumentPosition(firstOption) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(optionDescriptions).toContain("Runs outside working hours.");
  expect(other.closest("label")!.textContent).toBe("Other");
});

it("shows a component only while its visible_when holds for the values shown", async () => {
  const content: PageContent = {
    body: [
      { type: "radio", name: "kind", label: "Kind", options: [{ value: "bug" }, { value: "idea" }] },
      { type: "text", name: "steps", label: "Steps", visible_when: { field: "kind", equals: "bug" } },
      { type: "submit" },
    ],
  };
  const { host, rerender } = await render(content);
  expect(field(host, "Steps")).toBeUndefined();
  await rerender({ submission: { kind: "bug", steps: "open the app" } });
  expect(field(host, "Steps").value).toBe("open the app");
  await rerender({ submission: { kind: "idea" } });
  expect(field(host, "Steps")).toBeUndefined();
});

it("shows what a stored submission holds, read-only, with the pressed submitter marked and none pressable", async () => {
  const { host } = await render(
    {
      body: [
        { type: "text", name: "name", label: "Name", default: "Default" },
        { type: "checkboxes", name: "tags", label: "Tags", options: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }], default: ["a"] },
        { type: "choices", name: "verdict", options: [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }] },
        { type: "submit" },
      ],
    },
    { submission: { name: "Ada", tags: ["b"], verdict: "no" } },
  );
  expect(field(host, "Name").value).toBe("Ada");
  expect(field(host, "Name").readOnly).toBe(true);
  expect(checkbox(host, "Beta").checked).toBe(true);
  expect(checkbox(host, "Alpha").checked).toBe(false);
  expect(button(host, "No").getAttribute("aria-current")).toBe("true");
  for (const name of ["Yes", "No", "Submit"]) expect(button(host, name).disabled).toBe(true);
});

it("shows a page that was never submitted read-only, its fields holding their defaults, and draws none of its submitters", async () => {
  const { host } = await render({
    body: [
      { type: "text", name: "name", label: "Name", default: "Ada" },
      { type: "submit" },
      { type: "choices", name: "verdict", label: "Verdict", options: [{ value: "yes", label: "Yes" }] },
    ],
  });
  expect(field(host, "Name").value).toBe("Ada");
  expect(field(host, "Name").readOnly).toBe(true);
  expect(host.querySelectorAll("button")).toHaveLength(0);
  expect(host.textContent).not.toContain("Verdict");
});

it("draws a locked text field, textarea and select as a value to read: a plain border and no fill", async () => {
  const { host } = await render({
    body: [
      { type: "text", name: "t", label: "T" },
      { type: "textarea", name: "a", label: "A" },
      { type: "select", name: "s", label: "S", options: [{ value: "x" }] },
    ],
  });
  for (const control of [field(host, "T"), field(host, "A"), host.querySelector("[data-page-field=s] button")!]) {
    expect(control.className).toContain("border-separator");
    expect(control.className).toContain("bg-transparent");
  }
});

it("keeps a locked page's choice and text fields read-only, never disabled, as the Questions card draws its own while sending", async () => {
  const { host } = await render({
    body: [
      ...questionFields("radio", "backup", "When should backups run?"),
      ...questionFields("checkboxes", "verify", "When should verification run?"),
      { type: "textarea", name: "free", label: "Free text" },
    ],
  });
  const controls = [...host.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input[type=radio], input[type=checkbox], textarea")];
  expect(controls.length).toBeGreaterThan(3);
  expect(controls.some((control) => control.disabled)).toBe(false);
  expect(host.querySelectorAll("[data-disabled]")).toHaveLength(0);
  expect(field(host, "Free text").readOnly).toBe(true);
});

const WHEN: PageContent["body"] = [
  { type: "date", name: "day", label: "Day", default: "2026-11-20" },
  { type: "time", name: "at", label: "At", default: "07:05" },
  { type: "datetime", name: "when", label: "When", default: "2026-11-20T21:30" },
  { type: "submit" },
];
const segmentTexts = (scope: ParentNode) => [...scope.querySelectorAll("[role=spinbutton]")].map((segment) => segment.textContent).join(" ");

it("reads a date, a time and a date and time as YYYY-MM-DD, HH:MM and YYYY-MM-DDTHH:MM, from the page's defaults and from what was submitted", async () => {
  const { host, rerender } = await render({ body: WHEN });
  expect(segmentTexts(slot(host, "day"))).toBe("11 20 2026");
  expect(segmentTexts(slot(host, "at"))).toBe("7 05 AM");
  expect(segmentTexts(slot(host, "when"))).toBe("11 20 2026 9 30 PM");
  await rerender({ submission: { day: "2026-11-03", at: "11:05", when: "2026-12-20T21:30" } });
  expect(segmentTexts(slot(host, "day"))).toBe("11 3 2026");
  expect(segmentTexts(slot(host, "at"))).toBe("11 05 AM");
  expect(segmentTexts(slot(host, "when"))).toBe("12 20 2026 9 30 PM");
});

it("shows a date and time field's description and label", async () => {
  const { host } = await render({ body: [{ type: "datetime", name: "when", label: "When", description: "Local time", default: "2026-11-20T21:30" }, { type: "submit" }] });
  expect(host.textContent).toContain("Local time");
  expect(slot(host, "when").querySelector(partSelector.fieldLabel)?.textContent).toBe("When");
});

it("draws a locked date, time and date and time field as a value to read, with no edit and no calendar", async () => {
  const { host } = await render({ body: WHEN });
  for (const name of ["day", "at", "when"]) {
    const group = slot(host, name).querySelector(`${partSelector.dateInputGroup}, [role=group]`)!;
    expect(group.className).toContain("border-separator");
    expect(group.className).toContain("bg-transparent");
    expect(slot(host, name).querySelector("[role=spinbutton]")?.getAttribute("aria-readonly")).toBe("true");
  }
  expect(slot(host, "day").querySelector("button")?.disabled).toBe(true);
  typeSegment(segmentOf(slot(host, "at"), "hour"), "11");
  expect(segmentTexts(slot(host, "at"))).toBe("7 05 AM");
});

const MARKDOWN_PAGE = (text: string): PageContent => ({ body: [{ type: "markdown", text }] });
const dot = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

it("does not render raw HTML in a Markdown block: it is shown as the text it was written as", async () => {
  const { host } = await render(MARKDOWN_PAGE('**Before** <img src="https://tracker.example/p.png" onerror="alert(1)"> <script>alert(2)</script> <b>bold</b> after\n\n<div>block</div>'));
  await markdownDrawn(host, "strong");
  expect(host.querySelector("img, script, b, [data-markdown-document] div, [onerror]")).toBeNull();
  expect(host.textContent).toContain('Before <img src="https://tracker.example/p.png" onerror="alert(1)"> <script>alert(2)</script> <b>bold</b> after');
  expect(host.textContent).toContain("<div>block</div>");
});

it("draws a Markdown image only from a data: address, so nothing else is ever requested", async () => {
  const { host } = await render(MARKDOWN_PAGE(`[shot]: ${dot}\n\n![stored image][shot]\n\n![inline dot](${dot})\n\n![generic data](data:application/octet-stream;base64,AA==)\n\n![remote pic](https://tracker.example/p.png)\n\n![relative pic](docs/p.png)\n\n![scheme-less](//tracker.example/p.png)\n\n![js](javascript:alert(1))`));
  await markdownDrawn(host, "img");
  const images = [...host.querySelectorAll("img")];
  expect(images.map((image) => [image.alt, image.getAttribute("src")])).toEqual([["stored image", dot], ["inline dot", dot]]);
  expect([...host.querySelectorAll("button")].map((trigger) => trigger.querySelector("img")?.alt)).toEqual(["stored image", "inline dot"]);
  for (const alt of ["generic data", "remote pic", "relative pic", "scheme-less", "js"]) expect(host.textContent).toContain(alt);
  expect(host.innerHTML).not.toContain("tracker.example");
});

it("opens each stored snapshot in the zoomable viewer and keeps a linked thumbnail's navigation separate", async () => {
  stubScrollerLayout();
  framesAsTimers("keyboard");
  vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} }));
  document.documentElement.style.setProperty("--breakpoint-tablet", "768px");
  onTestFinished(() => { document.documentElement.style.removeProperty("--breakpoint-tablet"); });
  const request = vi.fn().mockRejectedValue(new Error("unexpected daemon read"));
  const fetch = vi.fn().mockRejectedValue(new Error("unexpected network read"));
  vi.stubGlobal("fetch", fetch);
  const open = vi.fn().mockResolvedValue(undefined);
  const gif = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
  const href = "https://example.com/details";
  const { host } = await render(MARKDOWN_PAGE(`[first]: ${dot}\n\n![Overview][first]\n\n[![](${gif})](${href})`), {
    daemon: testDaemon({ request }), platform: { kind: "browser", host: BROWSER_HOST, links: { open } },
  });
  await markdownDrawn(host, "img");
  fakeTimersKeepingFrames();
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Overview"]')!;
  expect(trigger.tabIndex).toBe(0);
  act(() => trigger.focus());
  // jsdom dispatches the key but leaves its native default action (Enter clicks a focused button) to the test.
  act(() => {
    if (trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))) trigger.click();
  });
  await settleFrames();
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(accessibleName(dialog)).toBe("Overview");
  expect(dialog.contains(document.activeElement)).toBe(true);
  const image = dialog.querySelector("img")!;
  expect(image.getAttribute("src")).toBe(dot);
  load(image, 2000, 1000);
  await click(dialog.querySelector('button[aria-label="Actual size"]'));
  expect(image.style.width).toBe("2000px");
  act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
  await settleFrames();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);

  const linkedImage = host.querySelector("a img")!;
  expect(linkedImage.closest("a")?.getAttribute("href")).toBe(href);
  expect(linkedImage.closest("a")?.textContent).toBe(href);
  await click(linkedImage);
  expect(open).toHaveBeenCalledExactlyOnceWith(href);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  const preview = host.querySelector<HTMLButtonElement>('button[aria-label="Show image"]')!;
  expect(preview).not.toBeNull();
  expect(preview.closest("a")).toBeNull();
  await click(preview);
  const detail = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(accessibleName(detail)).toBe("Image");
  expect(detail.querySelector("img")?.getAttribute("src")).toBe(gif);
  await settleFrames();
  await click(detail.querySelector('button[aria-label="Close"]'));
  await settleFrames();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(preview);
  expect(open).toHaveBeenCalledTimes(1);
  expect(request).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("opens an absolute web link in the system browser and draws a relative, project or heading link as plain text", async () => {
  const open = vi.fn().mockResolvedValue(undefined);
  const { host } = await render(MARKDOWN_PAGE("[docs](https://example.com/docs) and [local](src/main.rs) and [up](../secret) and [mail](mailto:a@example.com) and [jump](#top)"), {
    platform: { kind: "browser", host: BROWSER_HOST, links: { open } },
  });
  await markdownDrawn(host, "a");
  const anchors = [...host.querySelectorAll("a")];
  expect(anchors.map((anchor) => anchor.textContent)).toEqual(["docs", "mail"]);
  expect(host.textContent).toContain("local");
  expect(host.textContent).toContain("up");
  expect(host.textContent).toContain("jump");
  await click(anchors[0]);
  expect(open).toHaveBeenCalledExactlyOnceWith("https://example.com/docs");
});

it("draws its fields in HeroUI's default field variant, as controls on the pane's own background", async () => {
  const { host } = await render({
    body: [
      { type: "text", name: "a", label: "A" },
      { type: "textarea", name: "b", label: "B" },
      { type: "number", name: "c", label: "C" },
      { type: "select", name: "d", label: "D", options: [{ value: "x" }] },
    ],
  });
  for (const selector of (["input", "textarea", "select"] as const).map((control) => fieldVariantSelector("primary", control))) expect(host.querySelector(selector)).not.toBeNull();
  expect(host.querySelector(fieldVariantSelector("secondary"))).toBeNull();
});

it("marks a required text field, textarea and radio group as required for assistive technology, with no mark drawn", async () => {
  const { host } = await render({
    body: [
      { type: "text", name: "a", label: "A", required: true },
      { type: "textarea", name: "b", label: "B", required: true },
      { type: "number", name: "c", label: "C" },
      { type: "radio", name: "d", label: "D", required: true, options: [{ value: "x" }] },
      { type: "date", name: "e", label: "E", required: true },
      { type: "time", name: "f", label: "F", required: true },
      { type: "datetime", name: "g", label: "G", required: true },
      { type: "date", name: "h", label: "H", required: true },
    ],
  }, { submission: { e: "2027-01-09", f: "07:45", g: "2027-01-09T07:45" } });
  for (const name of ["e", "f", "g"]) expect(slot(host, name).querySelector("[role=spinbutton]")?.getAttribute("aria-required")).toBe("true");
  // An empty one is drawn as an empty locked text field, required as one.
  expect(field(host, "H").getAttribute("aria-required")).toBe("true");
  expect(field(host, "A").getAttribute("aria-required")).toBe("true");
  expect(field(host, "B").getAttribute("aria-required")).toBe("true");
  expect(field(host, "C").hasAttribute("aria-required")).toBe(false);
  expect(host.querySelector('[role="radiogroup"]')?.getAttribute("aria-required")).toBe("true");
  expect(host.textContent).not.toContain("*");
  // HeroUI draws an asterisk after the label of a field marked `data-required`, which an `aria-required` alone avoids.
  expect(host.querySelector(`${partSelector.textField}[data-required="true"]`)).toBeNull();
});

it("gives what is drawn for a person's text the direction of that text", async () => {
  const { host } = await render({
    title: "T",
    body: [
      { type: "text", name: "a", label: "A", description: "D" },
      { type: "textarea", name: "b", label: "B" },
      { type: "radio", name: "r", label: "R", options: [{ value: "x", label: "X" }] },
      { type: "toggle", name: "t", label: "T2" },
      { type: "choices", name: "c", options: [{ value: "y" }] },
    ],
  }, { submission: { c: "y" } });
  expect(field(host, "A").getAttribute("dir")).toBe("auto");
  expect(field(host, "B").getAttribute("dir")).toBe("auto");
  for (const label of ["A", "B", "R", "X", "T2"]) {
    const element = [...host.querySelectorAll("label, span")].reverse().find((candidate) => candidate.textContent === label)!;
    expect(element.getAttribute("dir") ?? element.closest("[dir]")?.getAttribute("dir")).toBe("auto");
  }
  expect(host.querySelector("h3")?.getAttribute("dir")).toBe("auto");
  expect(button(host, "y").querySelector("[dir=auto]")).not.toBeNull();
});

it("keeps the outline in order: the title is an h3, a section's heading an h4, a callout's title one below its context", async () => {
  const { host } = await render({
    title: "Page",
    body: [
      { type: "callout", title: "Top", text: "# From Markdown" },
      { type: "section", heading: "Part", children: [{ type: "callout", title: "Inner", text: "x" }, { type: "markdown", text: "# In section" }] },
      { type: "section", children: [{ type: "markdown", text: "# Without heading" }] },
    ],
  });
  await outlineIs(host, ["h3 Page", "h4 Top", "h5 From Markdown", "h4 Part", "h5 Inner", "h5 In section", "h4 Without heading"]);
});

it("leaves no wrapper for a column whose content is hidden, and the columns left share the width", async () => {
  const { host, rerender } = await render({
    body: [
      { type: "toggle", name: "more", label: "More" },
      { type: "columns", children: [{ type: "text", name: "a", label: "A" }, { type: "text", name: "b", label: "B", visible_when: { field: "more", equals: true } }] },
    ],
  });
  const grid = host.querySelector("[data-page-field=a]")!.parentElement!.parentElement!;
  expect(grid.children).toHaveLength(1);
  expect(grid.className).not.toContain("grid-cols-2");
  await rerender({ submission: { more: true } });
  expect(grid.children).toHaveLength(2);
});

it("shows block and inline raw HTML of a Markdown block as text, around the Markdown it has between the tags, and leaves code as it was", async () => {
  const { host } = await render(MARKDOWN_PAGE("Before <details><summary>Sum</summary>inner **bold**</details> after `<b>code</b>`\n\n```html\n<p>fence</p>\n```"));
  await markdownDrawn(host, "strong");
  expect(host.querySelector("details, summary, p > b, [data-markdown-document] p > p")).toBeNull();
  expect(host.textContent).toContain("<details><summary>Sum</summary>inner ");
  expect(host.querySelector("strong")?.textContent).toBe("bold");
  expect(host.textContent).toContain("</details> after ");
  expect(host.querySelector("code")?.textContent).toBe("<b>code</b>");
  // The fence is plain text in a `pre` until the highlighter has drawn it, and then it is the highlighter's own element, with
  // its text in a shadow root that jsdom leaves empty: a `pre` is not there to find once it has drawn, and when it draws
  // depends on the load. So the block is only looked for as a code block, and what it holds is checked wherever it can be read.
  expect(host.querySelector("pre, diffs-container")).not.toBeNull();
  for (const fence of host.querySelectorAll("pre")) expect(fence.textContent).toContain("<p>fence</p>");
  expect([...host.querySelectorAll("p")].some((paragraph) => paragraph.textContent === "fence")).toBe(false);
});

it("draws a link to a heading of a Markdown block as plain text that is not a link", async () => {
  const { host } = await render(MARKDOWN_PAGE("# Top\n\nBack to [the top](#top) or [elsewhere](#nowhere)."));
  await markdownDrawn(host, "h3");
  expect(host.querySelector("a")).toBeNull();
  expect(host.textContent).toContain("Back to the top or elsewhere.");
});

it("starts an untitled page's headings under the panel's own: a section's heading, a callout's title and a Markdown heading are an h3, one below the panel's h2", async () => {
  const { host } = await render({
    body: [
      { type: "callout", title: "Top", text: "# From Markdown" },
      { type: "section", heading: "Part", children: [{ type: "callout", title: "Inner", text: "x" }, { type: "markdown", text: "# In section" }] },
      { type: "section", children: [{ type: "markdown", text: "# Without heading" }] },
    ],
  });
  await outlineIs(host, ["h3 Top", "h4 From Markdown", "h3 Part", "h4 Inner", "h4 In section", "h3 Without heading"]);
});

it("draws the headings of a stored field's description one level below the section it sits in", async () => {
  const { host } = await render({ title: "Release", body: [{ type: "section", heading: "Outer", children: [{ type: "section", heading: "Inner", children: [{ type: "text", name: "name", label: "Name", description: "# Rules" }] }] }] });
  await outlineIs(host, ["h3 Release", "h4 Outer", "h5 Inner", "h6 Rules"]);
});
