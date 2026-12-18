// @vitest-environment jsdom
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { setInteractionModality } from "react-aria";
import { getInteractionModality } from "react-aria/private/interactions/useFocusVisible";
import { expect, it, onTestFinished, vi } from "vitest";

import { InlineReference } from "../../i18n/InlineReference";
import { Tooltip, partSelector } from "../../primitives";

import { currentLanguage, setLanguage } from "../../i18n/language";
import { fakeTimers, runOutTimers } from "../../test/clock";

import { enter, leave, mountForTooltip, openTooltip, tooltipsCooledDown } from "../hint/tooltipTestSupport";
import { expectIndependentMarquees, stubMarquee } from "../motion/marqueeTestSupport";

import { OptionSelect } from "./OptionSelect";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("keeps native option text raw when visible labels need a directed presentation", async () => {
  const label = "Task 中文｜مراجعة Work";
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(<OptionSelect label="Owner" value="owner" onChange={() => {}} options={[
    { value: "owner", label, labelContent: <><bdi>Task 中文</bdi>｜<bdi>مراجعة Work</bdi></> },
  ]} />));
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  expect(container.querySelector('option[value="owner"]')?.textContent).toBe(label);
  expect(container.querySelector('option[value="owner"]')?.textContent).not.toMatch(/[\u2066-\u2069]/);
  expect(container.querySelector("button")?.textContent).toBe(label);
  expect(container.querySelectorAll("button bdi")).toHaveLength(2);
});

it("keeps badge text in native choices without changing raw selected keys or rich display", () => {
  const key = "model/中文-مراجعة";
  const label = "Model 中文 / مراجعة";
  const badge = "Not in the list";
  const changed = vi.fn();
  function Field() {
    const [value, setValue] = useState("listed");
    return <OptionSelect label="Model" value={value} onChange={(next) => { changed(next); setValue(next); }} options={[
      { value: "listed", label: "Listed" },
      { value: key, label, badge, labelContent: <InlineReference dir="auto" wrap>{label}</InlineReference> },
    ]} />;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  act(() => root.render(<Field />));
  const select = container.querySelector("select")!;
  const native = [...select.options].find((option) => option.value === key)!;
  expect(native.textContent).toBe(`${label}, ${badge}`);
  expect(native.outerHTML).not.toMatch(/[\u2066-\u2069]/);
  act(() => {
    select.value = key;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(changed).toHaveBeenCalledExactlyOnceWith(key);
  expect(select.value).toBe(key);
  const trigger = container.querySelector("button")!;
  expect(trigger.querySelector("[data-inline-reference]")?.textContent).toBe(label);
  expect(trigger.textContent).toContain(`${label}, ${badge}`);
});

it("does not focus the trigger when the mark that holds focus goes in the render that disables it", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  const render = (marked: boolean, locked: boolean) => act(async () => root.render(
    <OptionSelect label="Model" value="a" onChange={() => {}} options={[{ value: "a", label: "A" }]} isDisabled={locked}
      mark={marked ? (markId) => <button type="button" data-status-mark-id={markId}>Why</button> : undefined} />,
  ));
  await render(true, false);
  const trigger = container.querySelector<HTMLButtonElement>(partSelector.selectTrigger)!;
  const focusMark = () => act(() => container.querySelector<HTMLButtonElement>("[data-status-mark-id]")!.focus());
  focusMark();
  await render(false, true);
  expect(trigger.disabled).toBe(true);
  expect(document.activeElement).not.toBe(trigger);
  expect(document.activeElement).toBe(document.body);
  // Enabled, the trigger is handed focus.
  await render(true, false);
  focusMark();
  await render(false, false);
  expect(document.activeElement).toBe(trigger);
});

it("turns the focus ring on only when it hands focus to the trigger, not when the whole field goes with the mark", async () => {
  const modality = getInteractionModality();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
    act(() => Reflect.apply(setInteractionModality, undefined, [modality]));
  });
  // The last input was a key, whose ring the handoff follows; each mark is focused after the modality is put back to
  // the pointer's.
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  const render = (shown: boolean, marked: boolean) => act(async () => root.render(shown ? (
    <OptionSelect label="Model" value="a" onChange={() => {}} options={[{ value: "a", label: "A" }]}
      mark={marked ? (markId) => <button type="button" data-status-mark-id={markId}>Why</button> : undefined} />
  ) : null));
  const focusMarkAfterPointer = () => act(() => {
    setInteractionModality("pointer");
    container.querySelector<HTMLButtonElement>("[data-status-mark-id]")!.focus();
  });
  // The mark goes on its own: focus moves to the trigger, with the ring.
  await render(true, true);
  focusMarkAfterPointer();
  await render(true, false);
  expect(document.activeElement).toBe(container.querySelector(partSelector.selectTrigger));
  expect(getInteractionModality()).toBe("keyboard");
  // The field goes with it, as when its dialog closes: nothing is moved, and the modality is left as it was.
  await render(true, true);
  focusMarkAfterPointer();
  await render(false, false);
  expect(document.activeElement).toBe(document.body);
  expect(getInteractionModality()).toBe("pointer");
});

it("puts a label mark beside the label, keeps it out of the field's name, and hands focus to the trigger when it goes", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  const render = (marked: boolean) => act(async () => root.render(
    <OptionSelect label="Model" value="a" onChange={() => {}} options={[{ value: "a", label: "A" }]}
      labelMark={marked ? (markId) => <button type="button" data-status-mark-id={markId}>Why</button> : undefined} />,
  ));
  await render(true);
  const trigger = container.querySelector<HTMLButtonElement>(partSelector.selectTrigger)!;
  const label = container.querySelector<HTMLElement>(partSelector.fieldLabel)!;
  const mark = container.querySelector<HTMLButtonElement>("[data-status-mark-id]")!;
  expect(label.contains(mark)).toBe(false);
  expect(label.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(document.getElementById(trigger.getAttribute("aria-labelledby")!.split(" ").at(-1)!)).toBe(label);
  act(() => mark.focus());
  await render(false);
  expect(document.activeElement).toBe(trigger);
});

it("marks the select invalid and describes it by its error, which stands under it as an alert", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  const render = (errorMessage?: string) => act(() => root.render(
    <OptionSelect label="Account" value="a" onChange={() => {}} options={[{ value: "a", label: "Work" }]} errorMessage={errorMessage} />,
  ));
  render();
  const trigger = () => container.querySelector<HTMLElement>(partSelector.selectTrigger)!;
  expect(trigger().getAttribute("aria-invalid")).not.toBe("true");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  render("Account Work is disabled.");
  const alert = container.querySelector('[role="alert"]');
  expect(alert?.textContent).toBe("Account Work is disabled.");
  expect(trigger().getAttribute("aria-describedby")?.split(" ")).toContain(alert!.closest(partSelector.fieldError)!.id);
  render();
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("dims a disabled option's name by colour and its icon by fade, and announces it, whether or not it gives a reason", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  const icon = <svg data-testid="icon" />;
  act(() => root.render(<OptionSelect label="Account" value="a" onChange={() => {}} options={[
    { value: "a", label: "Free", icon },
    { value: "b", label: "Busy", icon, isDisabled: true },
    { value: "c", label: "Used up", icon, isDisabled: true, detail: "Limit reached", reason: { state: "Limit reached" } },
  ]} />));
  await act(async () => container.querySelector<HTMLElement>(partSelector.selectTrigger)!.click());
  const option = (name: string) => [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent?.startsWith(name))!;
  expect(option("Free").getAttribute("aria-disabled")).toBeNull();
  expect(option("Free").querySelector('[class*="text-app-muted"]')).toBeNull();
  expect(option("Free").querySelector('[class*="opacity-(--disabled-opacity)"]')).toBeNull();
  for (const name of ["Busy", "Used up"]) {
    expect(option(name).getAttribute("aria-disabled")).toBe("true");
    // The icon fades; the name takes the muted colour and is never faded by opacity.
    expect(option(name).querySelector('[class*="opacity-(--disabled-opacity)"]')?.querySelector("svg")).not.toBeNull();
    const nameBox = [...option(name).querySelectorAll<HTMLElement>('[class*="text-app-muted"]')].find((el) => el.textContent?.startsWith(name))!;
    expect(nameBox.className).not.toContain("opacity-");
    expect(option(name).className).not.toContain("opacity-100");
  }
  expect(option("Busy").textContent).toBe("Busy");
});

it("names an option by its label and badge alone, describes it by its detail, and draws label and badge in one row", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  act(() => root.render(<OptionSelect label="Model" value="a" onChange={() => {}} options={[
    { value: "a", label: "Opus", detail: "Opus 5.5", reason: { state: "Opus 5.5" } },
    { value: "b", label: "Fable", badge: "Unavailable", detail: "Fable 5.1", reason: { state: "Fable 5.1" } },
  ]} />));
  await act(async () => container.querySelector<HTMLElement>(partSelector.selectTrigger)!.click());
  const option = (name: string) => [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent?.startsWith(name))!;
  const text = (item: HTMLElement, attribute: string) =>
    (item.getAttribute(attribute) ?? "").split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
  expect(text(option("Opus"), "aria-labelledby")).toBe("Opus");
  expect(text(option("Opus"), "aria-describedby")).toBe("Opus 5.5");
  // The badge is part of the name, not of the description.
  expect(text(option("Fable"), "aria-labelledby")).toContain("Unavailable");
  expect(text(option("Fable"), "aria-labelledby")).not.toContain("5.1");
  expect(text(option("Fable"), "aria-describedby")).toBe("Fable 5.1");
  // One row holds the label and the badge, with the version line below it.
  const name = document.getElementById(option("Fable").getAttribute("aria-labelledby")!.split(" ")[0]!)!;
  expect(name.textContent).toContain("Fable");
  expect(name.textContent).toContain("Unavailable");
  expect(name.parentElement!.className).toContain("flex-col");
});

it("keeps aria-disabled in step with an option that becomes disabled and enabled again", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  const render = (isDisabled: boolean) => act(() => root.render(<OptionSelect label="Account" value="a" onChange={() => {}} options={[
    { value: "a", label: "Free" },
    { value: "b", label: "Busy", isDisabled },
  ]} />));
  render(false);
  await act(async () => container.querySelector<HTMLElement>(partSelector.selectTrigger)!.click());
  const busy = () => [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent?.startsWith("Busy"))!;
  expect(busy().getAttribute("aria-disabled")).toBeNull();
  render(true);
  expect(busy().getAttribute("aria-disabled")).toBe("true");
  render(false);
  expect(busy().getAttribute("aria-disabled")).toBeNull();
});

it("closes only an option's tooltip on Escape, leaving the list open with focus where it was, and the next Escape closes the list", async () => {
  /** A label whose tooltip shows as the list opens, as a clipped one's does under the pointer. */
  function Hovered() {
    const anchor = useRef<HTMLSpanElement>(null);
    return (
      <>
        <span ref={anchor}>Long</span>
        <Tooltip trigger="anchored" content="The whole Long" anchor={anchor} hovered immediate />
      </>
    );
  }
  // react-aria hands focus to the option a frame after the list opens; the fake clock runs that frame out.
  fakeTimers();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  act(() => root.render(<OptionSelect label="Branch" value="a" onChange={() => {}} options={[
    { value: "a", label: "Short" },
    { value: "b", label: "Long", labelContent: <Hovered /> },
  ]} />));
  await act(async () => container.querySelector<HTMLElement>(partSelector.selectTrigger)!.click());
  runOutTimers();
  const tooltip = () => document.querySelector('[role="tooltip"]');
  const escape = () => act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
  const focused = document.activeElement;
  expect(focused?.getAttribute("role")).toBe("option");
  expect(tooltip()?.textContent).toBe("The whole Long");

  await escape();
  expect(tooltip()).toBeNull();
  expect(document.querySelector('[role="listbox"]')).not.toBeNull();
  expect(document.activeElement).toBe(focused);

  await escape();
  expect(document.querySelector('[role="listbox"]')).toBeNull();
});


it("replaces an empty select's placeholder and badge with localized loading text and restores both when ready", () => {
  const language = currentLanguage();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); act(() => setLanguage(language)); });
  act(() => setLanguage("zh-CN"));
  const render = (isLoading: boolean) => act(() => root.render(
    <OptionSelect label="Model" value={null} onChange={() => {}} options={[]} placeholder="Same as console" placeholderBadge="Inherited model" isLoading={isLoading} />,
  ));
  render(true);
  const trigger = container.querySelector<HTMLButtonElement>(partSelector.selectTrigger)!;
  expect(trigger.textContent).toBe("加载中…");
  expect(trigger.disabled).toBe(true);
  expect(trigger.getAttribute("aria-busy")).toBe("true");
  expect(trigger.querySelector(partSelector.spinner)).not.toBeNull();
  expect(trigger.querySelector(partSelector.selectIndicator)).toBeNull();
  expect(container.querySelector(partSelector.fieldDescription)).toBeNull();
  render(false);
  expect(trigger.textContent).toContain("Same as console");
  expect(trigger.textContent).toContain("Inherited model");
  expect(trigger.disabled).toBe(false);
  expect(trigger.hasAttribute("aria-busy")).toBe(false);
  expect(trigger.querySelector(partSelector.spinner)).toBeNull();
  expect(trigger.querySelector(partSelector.selectIndicator)).not.toBeNull();
});

it("preserves a stored choice while loading and blocks the clear button and clearing keys", () => {
  const changed = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  const render = (isLoading: boolean) => act(() => root.render(
    <OptionSelect label="Model" value="saved" onChange={changed} options={[{ value: "saved", label: "Saved model" }]} placeholder="Agent default" isLoading={isLoading} />,
  ));
  render(true);
  const trigger = container.querySelector<HTMLButtonElement>(partSelector.selectTrigger)!;
  const clear = [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) => button !== trigger)!;
  expect(trigger.textContent).toBe("Saved model");
  expect(trigger.disabled).toBe(true);
  expect(clear.disabled).toBe(true);
  act(() => {
    clear.click();
    for (const key of ["Backspace", "Delete"]) trigger.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  expect(changed).not.toHaveBeenCalled();
  expect(container.querySelector<HTMLSelectElement>("select")!.value).toBe("saved");
  render(false);
  expect(trigger.textContent).toBe("Saved model");
  expect(trigger.disabled).toBe(false);
  expect(clear.disabled).toBe(false);
});

it.each([[undefined, "secondary"], ["secondary", "secondary"], ["primary", "primary"]] as const)("draws the select as variant %s: %s", (variant, drawn) => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  act(() => root.render(<OptionSelect label="Owner" variant={variant} value="a" onChange={() => {}} options={[{ value: "a", label: "A" }]} />));
  const select = container.querySelector(partSelector.select)!;
  expect(select.classList.contains(`select--${drawn}`)).toBe(true);
  expect(select.classList.contains(`select--${drawn === "primary" ? "secondary" : "primary"}`)).toBe(false);
});

it("draws a locked, disabled select as a value to read, and an unlocked disabled one as a control", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  const render = (locked: boolean) => act(() => root.render(<OptionSelect label="Owner" isDisabled locked={locked} value="a" onChange={() => {}} options={[{ value: "a", label: "A" }]} />));
  render(false);
  const trigger = container.querySelector<HTMLButtonElement>(partSelector.selectTrigger)!;
  expect(trigger.disabled).toBe(true);
  expect(trigger.classList.contains("bg-transparent")).toBe(false);
  render(true);
  expect(trigger.disabled).toBe(true);
  expect(trigger.textContent).toBe("A");
  for (const name of ["border", "border-separator", "bg-transparent", "shadow-none"]) expect(trigger.classList.contains(name)).toBe(true);
});

it("gives the label and the description of a select the direction of their text when asked", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  const render = (textDir?: "auto") => act(() => root.render(<OptionSelect label="Owner" description="Who" textDir={textDir} value="a" onChange={() => {}} options={[{ value: "a", label: "A" }]} />));
  render();
  expect(container.querySelector(partSelector.fieldLabel)!.hasAttribute("dir")).toBe(false);
  render("auto");
  expect(container.querySelector(partSelector.fieldLabel)!.getAttribute("dir")).toBe("auto");
  expect(container.querySelector(partSelector.fieldDescription)!.getAttribute("dir")).toBe("auto");
});

it.each([false, true])("keeps list metadata out of native option text and the selected value (virtualized: %s)", async (virtualized) => {
  const changed = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  function Field() {
    const [value, setValue] = useState("main");
    return <OptionSelect label="Branch" virtualized={virtualized} value={value} onChange={(next) => { changed(next); setValue(next); }} options={[
      { value: "main", label: "main", endContent: <span>abc1234</span> },
      { value: "topic", label: "مراجعة/topic", labelDir: "ltr", labelClip: "start", endContent: <span>def5678</span> },
    ]} />;
  }
  act(() => root.render(<Field />));
  const trigger = container.querySelector<HTMLButtonElement>(partSelector.selectTrigger)!;
  expect(trigger.textContent).toBe("main");
  expect(container.querySelector('option[value="topic"]')?.textContent).toBe("مراجعة/topic");
  await act(async () => trigger.click());
  const topic = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent?.includes("مراجعة/topic"))!;
  expect(topic.textContent).toContain("def5678");
  expect(topic.querySelector('[dir="ltr"]')?.textContent).toBe("مراجعة/topic");
  await act(async () => topic.click());
  expect(changed).toHaveBeenCalledExactlyOnceWith("topic");
  expect(trigger.textContent).toBe("مراجعة/topic");
  expect(container.querySelector<HTMLSelectElement>("select")?.value).toBe("topic");
});

it.each([false, true])("updates open options when their metadata changes (virtualized: %s)", async (virtualized) => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  const render = (commit: string) => act(() => root.render(
    <OptionSelect label="Branch" virtualized={virtualized} value="main" onChange={() => {}} options={[
      { value: "main", label: "main", endContent: <span>{commit}</span> },
    ]} />,
  ));
  render("abc1234");
  await act(async () => container.querySelector<HTMLButtonElement>(partSelector.selectTrigger)!.click());
  expect(document.querySelector('[role="option"]')?.textContent).toContain("abc1234");
  render("def5678");
  expect(document.querySelector('[role="option"]')?.textContent).toContain("def5678");
  expect(document.querySelector('[role="option"]')?.textContent).not.toContain("abc1234");
});

it("shows a held value outside the choices and keeps the beside label associated with the trigger", async () => {
  const changed = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  act(() => root.render(<OptionSelect label="Branch" besideLabel value="gone" valueContent={<span>gone (no longer exists)</span>} onChange={changed} options={[
    { value: "main", label: "main" },
  ]} />));
  const trigger = container.querySelector<HTMLButtonElement>(partSelector.selectTrigger)!;
  const label = container.querySelector<HTMLElement>(partSelector.fieldLabel)!;
  expect(trigger.textContent).toBe("gone (no longer exists)");
  expect(trigger.getAttribute("aria-labelledby")?.split(" ")).toContain(label.id);
  expect(label.textContent).toBe("Branch");
  expect(container.querySelectorAll("button")).toHaveLength(1);
  await act(async () => trigger.click());
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  expect(options.map((option) => option.textContent)).toEqual(["main"]);
  await act(async () => options[0]!.click());
  expect(changed).toHaveBeenCalledExactlyOnceWith("main");
});

it("keeps multiline reason options outside the fixed-height virtualized layout", async () => {
  onTestFinished(() => { vi.restoreAllMocks(); });
  for (const property of ["clientWidth", "clientHeight", "offsetWidth", "offsetHeight"] as const) {
    vi.spyOn(HTMLElement.prototype, property, "get").mockReturnValue(300);
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  const options = [
    ...Array.from({ length: 30 }, (_, index) => ({ value: String(index), label: `Model ${index}` })),
    { value: "unavailable", label: "Unavailable", detail: "Quota exhausted", reason: { state: "Quota exhausted" } },
  ];
  act(() => root.render(<OptionSelect label="Model" virtualized value="0" onChange={() => {}} options={options} />));
  await act(async () => container.querySelector<HTMLButtonElement>(partSelector.selectTrigger)!.click());
  const choices = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  expect(choices).toHaveLength(options.length);
  expect(choices.at(-1)?.textContent).toContain("Quota exhausted");
});


it("keeps a technical option's plain-label tooltip left to right and in the label's font", async () => {
  await tooltipsCooledDown();
  stubMarquee();
  const name = "مراجعة/a-long-branch-name";
  const container = mountForTooltip(<OptionSelect label="Branch" value="topic" onChange={() => {}} options={[
    { value: "topic", label: name, labelDir: "ltr", labelClip: "start", endContent: <span>abc1234</span> },
  ]} />);
  act(() => container.querySelector<HTMLButtonElement>(partSelector.selectTrigger)!.click());
  runOutTimers();
  const label = document.querySelector<HTMLElement>('[role="option"] [dir="ltr"]')!;
  label.style.fontFamily = "monospace";
  enter(label);
  runOutTimers();
  expect(openTooltip()?.textContent).toBe(name);
  const value = openTooltip()?.querySelector<HTMLElement>('[dir="ltr"]');
  expect(value?.textContent).toBe(name);
  expect(value?.style.fontFamily).toBe("monospace");
  leave(label);
  runOutTimers();
});

it("does not start a clipped option's marquee when hovering its metadata or surrounding row", () => {
  stubMarquee();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  act(() => root.render(<OptionSelect label="Branch" value="topic" onChange={() => {}} options={[
    { value: "topic", label: "feature/a-long-branch-name", labelDir: "ltr", labelClip: "start", endContent: <span data-testid="commit">abc1234</span> },
  ]} />));
  act(() => container.querySelector<HTMLButtonElement>(partSelector.selectTrigger)!.click());
  runOutTimers();
  const row = document.querySelector<HTMLElement>('[role="option"]')!;
  const label = row.querySelector<HTMLElement>('[dir="ltr"]')!;
  const metadata = row.querySelector<HTMLElement>('[data-testid="commit"]')!;
  expectIndependentMarquees([label], [metadata, row]);
});

it("draws a ghost select as a trigger with no fill at rest, only as wide as its value", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(<OptionSelect ghost label="Mode" value="a" onChange={() => {}} options={[{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }]} />));
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  const trigger = container.querySelector<HTMLElement>(partSelector.selectTrigger)!;
  expect(trigger.className).toContain("bg-transparent");
  expect(trigger.className).toContain("w-auto");
  expect(trigger.className).not.toContain("w-full");
  expect(trigger.textContent).toBe("Alpha");
});

it("sizes a ghost select's popover to its options, never narrower than the trigger and capped at the viewport", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  act(() => root.render(<OptionSelect ghost label="Mode" value="a" onChange={() => {}} options={[{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }]} />));
  await act(async () => container.querySelector<HTMLElement>(partSelector.selectTrigger)!.click());
  const popover = document.querySelector('[role="listbox"]')!.closest<HTMLElement>(partSelector.selectPopover)!;
  const classes = popover.className.split(" ");
  expect(classes).toContain("w-max");
  expect(classes).toContain("min-w-(--trigger-width)");
  expect(classes).toContain("max-w-[min(20rem,calc(100vw-2rem))]");
  expect(classes).not.toContain("w-(--trigger-width)");
});

it("keeps a plain select's popover as wide as its trigger", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  act(() => root.render(<OptionSelect label="Mode" value="a" onChange={() => {}} options={[{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }]} />));
  await act(async () => container.querySelector<HTMLElement>(partSelector.selectTrigger)!.click());
  const popover = document.querySelector('[role="listbox"]')!.closest<HTMLElement>(partSelector.selectPopover)!;
  const classes = popover.className.split(" ");
  expect(classes).toContain("w-(--trigger-width)");
  expect(classes).not.toContain("w-max");
});

it("draws a ghost select without the fixed width of an inline one, and an inline select keeps it", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  const options = [{ value: "a", label: "Alpha" }];
  act(() => root.render(<><OptionSelect ghost label="Ghost" value="a" onChange={() => {}} options={options} /><OptionSelect inline label="Inline" value="a" onChange={() => {}} options={options} /></>));
  const [ghost, inline] = [...container.querySelectorAll<HTMLElement>(partSelector.select)];
  expect(ghost!.className).toContain("w-auto");
  expect(ghost!.className).not.toContain("w-48");
  expect(inline!.className).toContain("w-48");
  // A ghost select is inline, so its label is the accessible name, not a visible one.
  expect(container.textContent).not.toContain("Ghost");
});

it("draws no clear button on a locked select holding a value, which offers no clear action, and keeps it on an unlocked one", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  const render = (locked: boolean) => act(() => root.render(
    <OptionSelect label="Region" value="eu" onChange={() => {}} options={[{ value: "eu", label: "Europe" }]} placeholder="" isDisabled={locked} locked={locked} />,
  ));
  const buttons = () => container.querySelectorAll("button");
  render(true);
  expect(container.querySelector(partSelector.selectTrigger)!.textContent).toBe("Europe");
  expect(buttons()).toHaveLength(1);
  render(false);
  expect(buttons()).toHaveLength(2);
});
