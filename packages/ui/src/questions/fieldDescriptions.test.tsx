// @vitest-environment jsdom
// The descriptions of fields as Markdown with blocks of its own, in the form that both the Questions card and a stored page give.
import { act } from "react";
import { beforeAll, expect, it, vi } from "vitest";

import { stubWindow } from "../appTestSupport";
import { FieldView } from "../forms/fields";
import type { InputComponent } from "../forms/formModel";
import { PageFormContext, type PageFormState } from "../forms/PageFormContext";
import { ThemeProvider } from "../preferences/theme";
import { mountHost } from "../test/mountHost";
import { DescriptionDocument } from "../viewer/markdown/DescriptionDocument";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The renderer loads lazily; loaded here, it is there at the first look.
beforeAll(async () => void (await import("../viewer/markdown/MarkdownDocument")));

const TABLE = "a\n\n| b | c |\n|---|---|\n| **d** | [e](https://example.com) |";
const options = [{ value: "x", label: "X" }, { value: "y", label: "Y" }];
const FIELDS: InputComponent[] = [
  { type: "text", name: "text", label: "Text" },
  { type: "date", name: "date", label: "Date" },
  { type: "time", name: "time", label: "Time" },
  { type: "select", name: "select", label: "Select", options },
  { type: "radio", name: "radio", label: "Radio", options },
  { type: "checkboxes", name: "checkboxes", label: "Checkboxes", options },
  { type: "toggle", name: "toggle", label: "Toggle" },
  { type: "slider", name: "slider", label: "Slider", min: 0, max: 1 },
];

async function draw(state: Partial<PageFormState> = {}) {
  stubWindow();
  const form: PageFormState = { values: {}, issues: new Map(), isShown: () => true, setValue: () => {}, checkPattern: () => {}, locked: false, disabled: false, submission: null, answerNames: new Set(), renderDescription: (text) => <DescriptionDocument text={text} />, ...state };
  const host = mountHost(
    <ThemeProvider>
      <PageFormContext.Provider value={form}>
        {FIELDS.map((component) => <FieldView key={component.name} component={{ ...component, description: `${TABLE}\n\n![f](data:image/png;base64,AAAA)` }} />)}
      </PageFormContext.Provider>
    </ThemeProvider>,
  );
  await act(async () => {});
  return { host, field: (name: string) => host.querySelector<HTMLElement>(`[data-page-field="${name}"]`)! };
}

it("draws a field's table in no element that may hold only text, and describes the control with it", async () => {
  const { host, field } = await draw();
  expect(host.querySelectorAll("table")).toHaveLength(FIELDS.length);
  expect(host.querySelector(":is(p, span, label) :is(table, div, p)")).toBeNull();
  // The text sets its own direction, which `auto` around it would not look into.
  for (const document of host.querySelectorAll(".report-markdown")) expect(document.closest('[dir="auto"]')).toBeNull();
  for (const { name } of FIELDS) {
    const ids = [...field(name).querySelectorAll("[aria-describedby]")].flatMap((element) => element.getAttribute("aria-describedby")!.split(" "));
    expect(ids.some((id) => document.getElementById(id)?.querySelector("td") !== null && document.getElementById(id) !== null), name).toBe(true);
  }
});

it.each(["date", "select", "radio"])("opens an image in a %s field's description, which is no part of the control", async (name) => {
  const { field } = await draw();
  await act(async () => field(name).querySelector<HTMLButtonElement>('button[aria-label="f"]')!.click());
  expect(document.querySelector('[role="dialog"] img')).not.toBeNull();
});

it("keeps the arrow keys pressed in a radio group's description from moving its choice", async () => {
  const setValue = vi.fn();
  const { field } = await draw({ setValue, values: { radio: "x" } });
  const press = (target: Element) => act(() => void target.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })));
  press(field("radio").querySelector("a")!);
  expect(setValue).not.toHaveBeenCalled();
  const input = field("radio").querySelector<HTMLInputElement>('input[value="x"]')!;
  input.focus();
  press(input);
  expect(setValue).toHaveBeenCalledWith("radio", "y");
});
