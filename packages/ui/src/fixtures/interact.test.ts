// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { settle } from "./clockTestSupport";
import { fakeTimers } from "../test/clock";
import { createUi, stuckExit, type Matcher } from "./interact";
import { format } from "../i18n/catalog";
import { isolate } from "../i18n/isolate";
import { IS_MAC, MAC_HOST, WINDOWS_HOST } from "../test/hosts";

beforeEach(() => fakeTimers());
afterEach(() => {
  document.body.replaceChildren();
  document.body.removeAttribute("data-sidebar-dockable");
});

function exiting(text: string): HTMLElement {
  const element = document.createElement("div");
  element.dataset.exiting = "true";
  element.textContent = text;
  document.body.append(element);
  return element;
}

it.each(["input", "textarea"])("focus and type replace a labelled %s and emit its input event", async (tag) => {
  document.body.innerHTML = `<label for="description">Description</label><${tag} id="description"></${tag}>`;
  const field = document.getElementById("description") as HTMLInputElement | HTMLTextAreaElement;
  const seen: string[] = [];
  field.addEventListener("input", () => seen.push(field.value));
  const ui = createUi(document, "en");
  await ui.focus("Description");
  const done = ui.type("Project notes\nwith another line");
  await settle(done);
  expect(document.activeElement).toBe(field);
  expect(seen).toEqual([tag === "textarea" ? "Project notes\nwith another line" : "Project noteswith another line"]);
});

it("focus finds a field by the accessible name of a label whose visible text is shorter", async () => {
  document.body.innerHTML =
    '<label for="dir"><span aria-hidden="true">Directory</span><span class="sr-only">Directory for Notes</span></label><input id="dir">';
  const ui = createUi(document, "en");
  await ui.focus("Directory for Notes");
  expect(document.activeElement).toBe(document.getElementById("dir"));
});

it("pressTab presses the tab of a name a checkbox before it shares", async () => {
  document.body.innerHTML = '<label><input type="checkbox" id="box"> Agent accounts</label><div role="tablist"><button role="tab" id="tab">Agent accounts</button></div>';
  const box = document.getElementById("box") as HTMLInputElement;
  const tab = document.getElementById("tab") as HTMLElement;
  const pressed: string[] = [];
  box.addEventListener("click", () => pressed.push("box"));
  tab.addEventListener("click", () => pressed.push("tab"));
  const ui = createUi(document, "en");
  const done = ui.pressTab("Agent accounts");
  await settle(done);
  expect(pressed).toEqual(["tab"]);
});

it("stuckExit names what is still closing once the wait is spent", async () => {
  exiting("General Appearance");
  const result = stuckExit(document);
  expect(await settle(result)).toBe("<div> beginning “General Appearance”");
});

it("stuckExit reports nothing for an exit that ends within the wait", async () => {
  const element = exiting("General");
  const result = stuckExit(document);
  await vi.advanceTimersToNextTimerAsync();
  element.remove();
  expect(await settle(result)).toBeUndefined();
});

it("tabToRegion sends Tab before it focuses the region its dialog's title names", async () => {
  document.body.innerHTML = "<h2 id=\"title\">Import configuration</h2><div role=\"region\" tabindex=\"0\" aria-labelledby=\"title\"></div>";
  const region = document.querySelector<HTMLElement>("[role=region]")!;
  const seen: string[] = [];
  document.addEventListener("keydown", (event) => seen.push(`${event.key}:${document.activeElement === region}`), { once: true });
  const done = createUi(document, "en").tabToRegion("Import configuration");
  await settle(done);
  expect(seen).toEqual(["Tab:false"]);
  expect(document.activeElement).toBe(region);
});

it("tabToRegion fails where no region has the name, as in a window tall enough for the dialog", async () => {
  document.body.innerHTML = "<h2 id=\"title\">Import configuration</h2><div tabindex=\"-1\" aria-labelledby=\"title\"></div>";
  const done = expect(createUi(document, "en").tabToRegion("Import configuration")).rejects.toThrow(/No scroll region/);
  await settle(done);
});

it("scrollPanel scrolls the scroller inside the tab panel its tab names", async () => {
  document.body.innerHTML = "<div role=\"tab\" id=\"tab\">Agent accounts</div><div role=\"tabpanel\" aria-labelledby=\"tab\"><div id=\"scroller\" style=\"overflow-y:auto\"></div></div>";
  const scroller = document.getElementById("scroller")!;
  Object.defineProperty(scroller, "scrollHeight", { value: 900 });
  Object.defineProperty(scroller, "clientHeight", { value: 400 });
  const scrolled: ScrollToOptions[] = [];
  scroller.scrollTo = ((options: ScrollToOptions) => { scrolled.push(options); }) as typeof scroller.scrollTo;
  const done = createUi(document, "en").scrollPanel("Agent accounts", 420);
  await settle(done);
  expect(scrolled).toEqual([{ top: 420, behavior: "instant" }]);
});

it("scrollPanel fails where no panel of that name has a vertical scroller", async () => {
  document.body.innerHTML = "<div role=\"tab\" id=\"tab\">Agent accounts</div><div role=\"tabpanel\" aria-labelledby=\"tab\"><div></div></div>";
  const done = expect(createUi(document, "en").scrollPanel("Agent accounts", 420)).rejects.toThrow(/No tab panel named/);
  await settle(done);
});

it("scrollRegion scrolls the scroll region its title names, without moving focus", async () => {
  document.body.innerHTML = "<h2 id=\"title\">Weekly review</h2><div role=\"region\" tabindex=\"0\" aria-labelledby=\"title\"></div>";
  const region = document.querySelector<HTMLElement>("[role=region]")!;
  const scrolled: ScrollToOptions[] = [];
  region.scrollTo = ((options: ScrollToOptions) => { scrolled.push(options); }) as typeof region.scrollTo;
  const done = createUi(document, "en").scrollRegion("Weekly review", 100_000);
  await settle(done);
  expect(scrolled).toEqual([{ top: 100_000, behavior: "instant" }]);
  expect(document.activeElement).not.toBe(region);
});

it("scrollRegion fails where no region has the name", async () => {
  document.body.innerHTML = "<h2 id=\"title\">Weekly review</h2><div tabindex=\"-1\" aria-labelledby=\"title\"></div>";
  const done = expect(createUi(document, "en").scrollRegion("Weekly review", 100)).rejects.toThrow(/No scroll region named/);
  await settle(done);
});

it("press takes the control inside a band of the same name, not the band", async () => {
  document.body.innerHTML = "<div role=\"row\" id=\"band\"><button id=\"fold\">Staged15</button></div>";
  const pressed: string[] = [];
  document.addEventListener("click", (event) => pressed.push((event.target as Element).id));
  const done = createUi(document, "en").press("Staged15");
  await settle(done);
  expect(pressed).toEqual(["fold"]);
});

it("press clicks a labelled select trigger by its full displayed value", async () => {
  document.body.innerHTML = `
    <label id="account-label" for="account">Switch to</label>
    <button id="account" data-slot="select-trigger" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="account-value account-label">
      <span id="account-value" data-slot="select-value">Work</span>
    </button>`;
  const pressed = vi.fn();
  document.getElementById("account")!.addEventListener("click", pressed);
  const ui = createUi(document, "en");
  await settle(expect(ui.press("Wor")).rejects.toThrow(/Nothing to press matching Wor$/));
  expect(pressed).not.toHaveBeenCalled();
  await settle(ui.press("Work"));
  expect(pressed).toHaveBeenCalledOnce();
});

it("press uses the whole name of an ordinary button with multiple labels", async () => {
  document.body.innerHTML = `
    <button aria-labelledby="edit-settings mcp-settings">
      <span id="edit-settings">Edit</span><span id="mcp-settings" hidden>MCP settings</span>
    </button>`;
  const pressed = vi.fn();
  document.querySelector("button")!.addEventListener("click", pressed);
  const ui = createUi(document, "en");
  await settle(expect(ui.press("Edit")).rejects.toThrow(/Nothing to press matching Edit/));
  expect(pressed).not.toHaveBeenCalled();
  await settle(ui.press("Edit MCP settings"));
  expect(pressed).toHaveBeenCalledOnce();
});

it.each([
  ["update", "notice"],
  ["rail", "rail"],
  [undefined, "rail"],
] as const)("press disambiguates the duplicated update action in %s, leaving an unscoped press unchanged", async (region, expected) => {
  document.body.innerHTML = '<nav data-region="rail"><button id="rail">Update</button></nav><div data-region="update"><button id="notice">Update</button></div>';
  const pressed: string[] = [];
  for (const button of document.querySelectorAll("button")) button.addEventListener("click", () => pressed.push(button.id));
  await settle(createUi(document, "en").press("Update", region));
  expect(pressed).toEqual([expected]);
});

it("a scoped press never falls back to an identically named action outside its region", async () => {
  document.body.innerHTML = '<nav data-region="rail"><button>Update</button></nav><div data-region="update"></div>';
  const pressed = vi.fn();
  document.querySelector("button")!.addEventListener("click", pressed);
  const rejected = expect(createUi(document, "en").press("Update", "update")).rejects.toThrow(/Nothing to press matching Update in update/);
  await settle(rejected);
  expect(pressed).not.toHaveBeenCalled();
});

it("press names a menu item by its label without its keyboard hint", async () => {
  document.body.innerHTML = '<div role="menuitem"><span><label data-slot="label"><span>Archive</span></label></span><kbd slot="keyboard">⇧⌘A</kbd></div>';
  const item = document.querySelector<HTMLElement>('[role="menuitem"]')!;
  const pressed = vi.fn();
  item.addEventListener("click", pressed);
  const done = createUi(document, "en").press("Archive");
  await settle(done);
  expect(pressed).toHaveBeenCalledOnce();
});

it.each(["menuitem", "menuitemradio"])("pressMenuItem presses a %s by its label, not the control of the same name before it", async (role) => {
  document.body.innerHTML = `<button id="rail">Settings</button><div role="menu"><div role="${role}" id="item"><span><label data-slot="label"><span>Settings</span></label></span><kbd slot="keyboard">⌘,</kbd></div></div>`;
  const pressed: string[] = [];
  document.addEventListener("click", (event) => pressed.push((event.target as Element).id));
  const done = createUi(document, "en").pressMenuItem("Settings");
  await settle(done);
  expect(pressed).toEqual(["item"]);
});

it.each([
  ["button", '<button id="other">Read-only</button>'],
  ["tab", '<button role="tab" id="other">Read-only</button>'],
  ["radio", '<label><input type="radio" id="other"> Read-only</label>'],
])("pressMenuItem does not press a %s of the item's name outside a menu", async (_kind, markup) => {
  document.body.innerHTML = markup;
  const pressed = vi.fn();
  document.addEventListener("click", pressed);
  const rejected = expect(createUi(document, "en").pressMenuItem("Read-only")).rejects.toThrow(/No menu item matching Read-only/);
  await settle(rejected);
  expect(pressed).not.toHaveBeenCalled();
});

it("pressEach presses every control of that name once, in document order", async () => {
  document.body.innerHTML = "<button id=\"a\">Details</button><button id=\"b\">Details</button><button id=\"c\">Other</button>";
  const pressed: string[] = [];
  document.addEventListener("click", (event) => pressed.push((event.target as Element).id));
  const done = createUi(document, "en").pressEach("Details");
  await settle(done);
  expect(pressed).toEqual(["a", "b"]);
});

it("focusControl focuses an unavailable control (aria-disabled), and presses none", async () => {
  document.body.innerHTML = '<button id="keep" aria-disabled="true">Keep</button><button id="off" disabled>Off</button>';
  const ui = createUi(document, "en");
  const focused = ui.focusControl("Keep");
  await settle(focused);
  expect(document.activeElement?.id).toBe("keep");
  const refused = expect(ui.focusControl("Off")).rejects.toThrow(/Nothing to focus matching Off/);
  await settle(refused);
});

it("press does not reach an unavailable control, which only focusing and hovering do", async () => {
  document.body.innerHTML = '<button id="keep" aria-disabled="true">Keep</button>';
  const pressed = vi.fn();
  document.addEventListener("click", pressed);
  const refused = expect(createUi(document, "en").press("Keep")).rejects.toThrow(/Nothing to press matching Keep/);
  await settle(refused);
  expect(pressed).not.toHaveBeenCalled();
});

it("focusControl does not reach an unavailable control inert in its subtree", async () => {
  document.body.innerHTML = '<div inert><button id="keep" aria-disabled="true">Keep</button></div>';
  const refused = expect(createUi(document, "en").focusControl("Keep")).rejects.toThrow(/Nothing to focus matching Keep/);
  await settle(refused);
});

it("changeRow names a change row by its file and status in the window's language, whatever follows", () => {
  const english = createUi(document, "en").changeRow("new-name.ts", "renamed");
  const chinese = createUi(document, "zh-CN").changeRow("new-name.ts", "renamed");
  const translatedFrom = format("zh-CN", "git.row.detail", {
    name: "new-name.ts", status: format("zh-CN", "git.status.renamed"),
    detail: format("zh-CN", "git.row.from", { path: "src/old-name.ts" }),
  });
  const translatedSelected = format("zh-CN", "git.row.selected", { name: "new-name.ts", status: format("zh-CN", "git.status.renamed") });
  const translatedFromSelected = format("zh-CN", "git.row.detail.selected", {
    name: "new-name.ts", status: format("zh-CN", "git.status.renamed"),
    detail: format("zh-CN", "git.row.from", { path: "src/old-name.ts" }),
  });
  const matches = (matcher: Matcher, name: string) => (typeof matcher === "string" ? matcher === name : matcher(name));
  expect(matches(english, "new-name.ts, renamed, from src/old-name.ts")).toBe(true);
  expect(matches(english, "new-name.ts, renamed")).toBe(true);
  expect(matches(english, "new-name.ts, renamed, selected")).toBe(true);
  expect(matches(english, "new-name.ts, renamed, from src/old-name.ts, selected")).toBe(true);
  expect(matches(english, "new-name.ts, modified")).toBe(false);
  expect(matches(english, translatedFrom)).toBe(false);
  expect(matches(chinese, translatedFrom)).toBe(true);
  expect(matches(chinese, translatedSelected)).toBe(true);
  expect(matches(chinese, translatedFromSelected)).toBe(true);
  expect(matches(chinese, "new-name.ts, renamed, from src/old-name.ts")).toBe(false);
});

it.each(["session", "change", "actions"] as const)("press finds an Arabic %s with an isolated LTR name", async (kind) => {
  const ui = createUi(document, "ar");
  const name = kind === "change" ? "new-name.ts" : "Rework the result ranking";
  const label = (value: string): string => kind === "session"
    ? format("ar", "sidebar.session.ariaLabel", { title: isolate(value), agent: isolate("Codex"), status: format("ar", "session.status.idle") })
    : kind === "change"
      ? format("ar", "git.row.detail.selected", {
        name: isolate(value), status: format("ar", "git.status.renamed"),
        detail: format("ar", "git.row.from", { path: isolate("src/old-name.ts") }),
      })
      : format("ar", "sidebar.session.actions", { title: isolate(value) });
  const targetLabel = label(name);
  expect(targetLabel).toContain("\u2068");
  expect(targetLabel).toContain("\u2069");
  const pressed: string[] = [];
  for (const value of [`${name} 2`, name]) {
    const button = document.createElement("button");
    button.setAttribute("aria-label", label(value));
    button.addEventListener("click", () => pressed.push(value));
    document.body.append(button);
  }
  const matcher = kind === "session" ? ui.session(name) : kind === "change" ? ui.changeRow(name, "renamed") : ui.t("sidebar.session.actions", { title: isolate(name) });
  const done = ui.press(matcher).then(() => undefined, (error: unknown) => error);
  expect(await settle(done)).toBeUndefined();
  expect(pressed).toEqual([name]);
});

it("a matcher from the helpers says what it looks for when a step fails", () => {
  const ui = createUi(document, "en");
  expect(String(ui.changeRow("new-name.ts", "renamed"))).toBe("changeRow(new-name.ts, renamed)");
  expect(String(ui.session("Hub"))).toBe("session(Hub)");
});

it("floatPane moves the pointer from the toggle onto the pane that floats in, so the pane stays up", async () => {
  document.body.innerHTML = "<button aria-label=\"Show files panel\"></button><div data-pane=\"aside\"><p>card</p></div>";
  const pane = document.querySelector<HTMLElement>("[data-pane]")!;
  // jsdom loads no styles, so the pane is as shown as the app's classes would make it.
  pane.style.position = "fixed";
  pane.style.visibility = "visible";
  pane.style.opacity = "1";
  const seen: string[] = [];
  document.addEventListener("pointerover", (event) => seen.push(`over:${(event.target as HTMLElement).tagName}`));
  document.addEventListener("pointerout", (event) => seen.push(`out:${(event.target as HTMLElement).tagName}`));
  const done = createUi(document, "en").floatPane("Show files panel");
  await settle(done);
  expect(seen).toEqual(["over:BUTTON", "out:BUTTON", "over:DIV"]);
});

it("floatPane fails where the toggle floats in no pane, as one whose pane is docked", async () => {
  document.body.innerHTML = "<button aria-label=\"Hide files panel\"></button><div data-pane=\"aside\"></div>";
  const done = expect(createUi(document, "en").floatPane("Hide files panel")).rejects.toThrow(/floated in no pane/);
  await settle(done);
});

it.each([390, 768])("floatPane opens its mobile card at %ipx without looking for the absent group trigger", async (width) => {
  windowOfWidth(width);
  document.body.innerHTML = '<button aria-label="Show report panel"></button>';
  const pressed = vi.fn();
  document.querySelector("button")!.addEventListener("click", pressed);
  const done = createUi(document, "en").floatPane("Dock panels", "report");
  await settle(done);
  expect(pressed).toHaveBeenCalledOnce();
});

it("pressInPanel presses the control of the panel it names and leaves the same name in another untouched", async () => {
  document.body.innerHTML = "<section id=\"panel-files\"><button>Close panel</button></section><section id=\"panel-terminal\"><button>Close panel</button></section>";
  const pressed: string[] = [];
  for (const section of document.querySelectorAll("section")) section.querySelector("button")!.addEventListener("click", () => pressed.push(section.id));
  const done = createUi(document, "en").pressInPanel("terminal", "Close panel");
  await settle(done);
  expect(pressed).toEqual(["panel-terminal"]);
});

it("pressInPanel clicks the panel's labelled select trigger by its displayed value", async () => {
  document.body.innerHTML = `
    <button id="session">Serve the preview</button>
    <section id="panel-processes">
      <label id="filter-label" for="filter">Filter by session</label>
      <button id="filter" data-slot="select-trigger" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="filter-value filter-label">
        <span id="filter-value" data-slot="select-value">Serve the preview</span>
      </button>
    </section>`;
  const pressed: string[] = [];
  for (const button of document.querySelectorAll("button")) button.addEventListener("click", () => pressed.push(button.id));
  await settle(createUi(document, "en").pressInPanel("processes", "Serve the preview"));
  expect(pressed).toEqual(["filter"]);
});

it("pressInDiff presses the named control inside the diff renderer's shadow root", async () => {
  document.body.innerHTML = "<button aria-label=\"Show unmodified lines above\"></button><div id=\"diff\"></div>";
  const root = document.getElementById("diff")!.attachShadow({ mode: "open" });
  root.innerHTML = "<div data-expand-button data-expand-up aria-label=\"Show unmodified lines above\"></div>";
  const pressed: string[] = [];
  document.querySelector("button")!.addEventListener("click", () => pressed.push("outside"));
  root.querySelector("div")!.addEventListener("click", () => pressed.push("diff"));
  const done = createUi(document, "en").pressInDiff("Show unmodified lines above");
  await settle(done);
  expect(pressed).toEqual(["diff"]);
});

it("pressWithModifier presses with the platform's shortcut modifier down and press without it", async () => {
  document.body.innerHTML = "<button>New session</button>";
  const seen: { meta: boolean; ctrl: boolean }[] = [];
  document.querySelector("button")!.addEventListener("click", (event) => seen.push({ meta: event.metaKey, ctrl: event.ctrlKey }));
  const ui = createUi(document, "en");
  const modified = ui.pressWithModifier("New session");
  await settle(modified);
  const plain = ui.press("New session");
  await settle(plain);
  expect(seen).toEqual([IS_MAC ? { meta: true, ctrl: false } : { meta: false, ctrl: true }, { meta: false, ctrl: false }]);
});

it("press finds a switch by the text beside it that labels it, past a label holding only the control", async () => {
  document.body.innerHTML = "<div><label><input type=\"checkbox\" role=\"switch\" aria-labelledby=\"words\"></label><span id=\"words\">Show agent replies</span></div>";
  const control = document.querySelector("input") as HTMLInputElement;
  const ui = createUi(document, "en");
  const pressed = ui.press("Show agent replies");
  await settle(pressed);
  expect(control.checked).toBe(true);
});

it("chord presses a portable binding with this platform's modifiers on the focused control", async () => {
  document.body.innerHTML = "<button id=\"target\"></button>";
  document.getElementById("target")!.focus();
  const seen: string[] = [];
  document.addEventListener("keydown", (event) => seen.push([event.code, event.key, event.metaKey, event.ctrlKey, event.shiftKey].join(":")));
  const done = createUi(document, "en").chord({ code: "KeyF", primary: true, shift: true });
  await settle(done);
  expect(seen).toEqual([`KeyF:F:${IS_MAC}:${!IS_MAC}:true`]);
});

it.each([[WINDOWS_HOST, false], [MAC_HOST, true]])("chord presses the modifiers of the host it is given, not the browser's (%#)", async (host, apple) => {
  document.body.innerHTML = "<button id=\"target\"></button>";
  document.getElementById("target")!.focus();
  const seen: string[] = [];
  document.addEventListener("keydown", (event) => seen.push([event.code, event.metaKey, event.ctrlKey, event.shiftKey].join(":")));
  const done = createUi(document, "en", undefined, host).chord({ code: "KeyF", primary: true, shift: true });
  await settle(done);
  expect(seen).toEqual([`KeyF:${apple}:${!apple}:true`]);
});

// The sidebar's drawer, a panel's toggle and the breakpoints they hang on, below: the stylesheet declares the
// breakpoints and the window's width decides which side of them a media query falls.
const SHOW_SESSIONS = format("en", "titleBar.sidebar.show");
const HIDE_SESSIONS = format("en", "titleBar.sidebar.hide");

function windowOfWidth(width: number): void {
  document.documentElement.style.setProperty("--breakpoint-tablet", "768px");
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: width <= Number(/width <= ([\d.]+)px/.exec(query)![1]) }));
}
afterEach(() => vi.unstubAllGlobals());

/** A sidebar toggle and a drawer, closed (inert) until the toggle is pressed, holding a session row named Hub. */
function drawerWithToggle(): { toggle: HTMLButtonElement; hub: HTMLButtonElement; drawer: HTMLElement } {
  document.body.innerHTML = `<button id="toggle" aria-label="${SHOW_SESSIONS}"></button><nav data-region="sidebar" inert><button id="hub">Hub</button></nav>`;
  const toggle = document.getElementById("toggle") as HTMLButtonElement;
  const drawer = document.querySelector("nav") as HTMLElement;
  toggle.addEventListener("click", () => {
    const open = toggle.getAttribute("aria-label") === HIDE_SESSIONS;
    toggle.setAttribute("aria-label", open ? SHOW_SESSIONS : HIDE_SESSIONS);
    drawer.toggleAttribute("inert", open);
  });
  return { toggle, hub: document.getElementById("hub") as HTMLButtonElement, drawer };
}

it("press opens the sidebar's drawer first for a control that is only inside it, at the tablet boundary", async () => {
  windowOfWidth(768);
  const { hub, drawer } = drawerWithToggle();
  const pressed = vi.fn();
  hub.addEventListener("click", pressed);
  const done = createUi(document, "en").press("Hub");
  await settle(done);
  expect(drawer.hasAttribute("inert")).toBe(false);
  expect(pressed).toHaveBeenCalledOnce();
});

it.each([false, true])("a rail-scoped press opens its closed drawer despite a visible notice, with delayed settling: %s", async (delaySettling) => {
  windowOfWidth(420);
  const { toggle, drawer } = drawerWithToggle();
  document.body.insertAdjacentHTML("beforeend", '<nav data-region="rail" inert><button id="rail-update">Update</button></nav><div data-region="update"><button id="notice-update">Update</button></div>');
  const rail = document.querySelector<HTMLElement>('[data-region="rail"]')!;
  toggle.addEventListener("click", () => rail.toggleAttribute("inert", drawer.hasAttribute("inert")));
  const pressed: string[] = [];
  document.getElementById("rail-update")!.addEventListener("click", () => pressed.push("rail"));
  document.getElementById("notice-update")!.addEventListener("click", () => pressed.push("notice"));
  const pressedInRail = createUi(document, "en").press("Update", "rail");
  if (delaySettling) await vi.advanceTimersToNextTimerAsync();
  await settle(pressedInRail);
  expect(drawer.hasAttribute("inert")).toBe(false);
  expect(rail.hasAttribute("inert")).toBe(false);
  expect(pressed).toEqual(["rail"]);
});

it("an update-scoped press leaves the closed rail drawer alone when the notice already offers the action", async () => {
  windowOfWidth(420);
  const { toggle, drawer } = drawerWithToggle();
  document.body.insertAdjacentHTML("beforeend", '<nav data-region="rail" inert><button id="rail-update">Update</button></nav><div data-region="update"><button id="notice-update">Update</button></div>');
  const pressed = vi.fn();
  document.getElementById("notice-update")!.addEventListener("click", pressed);
  await settle(createUi(document, "en").press("Update", "update"));
  expect(pressed).toHaveBeenCalledOnce();
  expect(toggle.getAttribute("aria-label")).toBe(SHOW_SESSIONS);
  expect(drawer.hasAttribute("inert")).toBe(true);
});

it("press leaves the drawer alone in a docked window and fails for a control inert in it", async () => {
  windowOfWidth(1440);
  const { toggle } = drawerWithToggle();
  const done = expect(createUi(document, "en").press("Hub")).rejects.toThrow(/Nothing to press matching Hub/);
  await settle(done);
  expect(toggle.getAttribute("aria-label")).toBe(SHOW_SESSIONS);
});

it("press follows a floating sidebar's layout marker even in a wide window", async () => {
  windowOfWidth(1440);
  const { hub, drawer } = drawerWithToggle();
  document.body.setAttribute("data-sidebar-dockable", "false");
  const pressed = vi.fn();
  hub.addEventListener("click", pressed);
  const done = createUi(document, "en").press("Hub");
  await settle(done);
  expect(drawer.hasAttribute("inert")).toBe(false);
  expect(pressed).toHaveBeenCalledOnce();
  document.body.removeAttribute("data-sidebar-dockable");
});

it("closeDrawer leaves a sidebar docked by the actual layout alone independently of the viewport breakpoint", async () => {
  windowOfWidth(1168);
  const { toggle } = drawerWithToggle();
  document.body.setAttribute("data-sidebar-dockable", "true");
  toggle.setAttribute("aria-label", HIDE_SESSIONS);
  const clicked = vi.fn();
  toggle.addEventListener("click", clicked);
  const done = createUi(document, "en").closeDrawer();
  await settle(done);
  expect(clicked).not.toHaveBeenCalled();
  expect(toggle.getAttribute("aria-label")).toBe(HIDE_SESSIONS);
  document.body.removeAttribute("data-sidebar-dockable");
});

it("press does not open the drawer for a control that only takes a moment to appear outside it", async () => {
  windowOfWidth(420);
  const { toggle } = drawerWithToggle();
  const pressed: string[] = [];
  document.addEventListener("click", (event) => pressed.push((event.target as Element).id));
  setTimeout(() => document.body.insertAdjacentHTML("beforeend", '<button id="late">Hub</button>'), 100);
  const done = createUi(document, "en").press("Hub");
  await settle(done);
  expect(toggle.getAttribute("aria-label")).toBe(SHOW_SESSIONS);
  expect(pressed).toEqual(["late"]);
});

it.each([
  ["Show", "titleBar.files.show", true],
  ["Hide", "titleBar.files.hide", false],
] as const)("showPanel presses a %s toggle only when it is the one that brings the panel in", async (_word, key, pressesIt) => {
  document.body.innerHTML = `<button aria-label="${format("en", key)}"></button><div data-pane="aside"></div>`;
  const pressed = vi.fn();
  document.addEventListener("click", pressed);
  const done = createUi(document, "en").showPanel("files");
  await settle(done);
  expect(pressed).toHaveBeenCalledTimes(pressesIt ? 1 : 0);
});

it("showPanel presses the toggle as a mouse does, so the card's first focus is not keyboard-visible", async () => {
  document.body.innerHTML = `<button aria-label="${format("en", "titleBar.report.show")}"></button>`;
  const events: string[] = [];
  let click: MouseEvent | undefined;
  const button = document.querySelector("button")!;
  for (const type of ["pointerdown", "pointerup", "pointerout"]) button.addEventListener(type, (event) => events.push(`${type}:${(event as PointerEvent).pointerType}`));
  button.addEventListener("click", (event) => (click = event as MouseEvent));
  await settle(createUi(document, "en").showPanel("report"));
  // The pointer leaves the toggle afterwards, so it does not stay hovered.
  expect(events).toEqual(["pointerdown:mouse", "pointerup:mouse", "pointerout:mouse"]);
  // A click with no detail is what react-aria reads as a virtual press.
  expect(click?.detail).toBe(1);
});

it("showPanel focuses the toggle and sends the mouse events of a press, as a click does", async () => {
  document.body.innerHTML = `<button aria-label="${format("en", "titleBar.report.show")}"></button>`;
  const button = document.querySelector("button")!;
  const seen: string[] = [];
  for (const type of ["mousedown", "mouseup", "click"]) button.addEventListener(type, (event) => seen.push(`${type}:${(event as MouseEvent).detail}`));
  await settle(createUi(document, "en").showPanel("report"));
  expect(seen).toEqual(["mousedown:1", "mouseup:1", "click:1"]);
  expect(document.activeElement).toBe(button);
});

it("showPanel reveals an open floating group without closing its panel", async () => {
  document.body.innerHTML = '<button aria-label="Hide files panel"></button>';
  const pressed = vi.fn();
  document.addEventListener("click", pressed);
  document.querySelector("button")!.addEventListener("pointerover", () => {
    document.body.insertAdjacentHTML("beforeend", '<div data-pane="aside" style="position:fixed;visibility:visible;opacity:1"><div data-panel-card></div></div>');
  });
  const done = createUi(document, "en").showPanel("files");
  await settle(done);
  expect(pressed).not.toHaveBeenCalled();
  expect(document.querySelector("[data-panel-card]")).not.toBeNull();
});

it("showPanel waits for a toggle that is drawn late and fails where there is none", async () => {
  document.body.innerHTML = "";
  setTimeout(() => document.body.insertAdjacentHTML("beforeend", `<button aria-label="${format("en", "titleBar.report.show")}"></button>`), 1000);
  const pressed = vi.fn();
  document.addEventListener("click", pressed);
  const late = createUi(document, "en").showPanel("report");
  await settle(late);
  expect(pressed).toHaveBeenCalledOnce();
  document.body.innerHTML = "";
  const none = expect(createUi(document, "en").showPanel("terminal")).rejects.toThrow(/Nothing is named Show terminal panel or Hide terminal panel/);
  await settle(none);
});

it.each([
  [420, true],
  [768, true],
  [769, false],
  [1440, false],
])("closeDrawer closes the drawer when it is open in a window of %i px and does nothing docked", async (width, closes) => {
  windowOfWidth(width);
  const { toggle } = drawerWithToggle();
  if (width <= 768) toggle.click();
  else toggle.setAttribute("aria-label", HIDE_SESSIONS);
  const done = createUi(document, "en").closeDrawer();
  await settle(done);
  expect(toggle.getAttribute("aria-label")).toBe(closes ? SHOW_SESSIONS : HIDE_SESSIONS);
});

it.each([true, false])("closeDrawer uses Escape for a medium sidebar only while expanded=%s", async (expanded) => {
  windowOfWidth(800);
  document.body.setAttribute("data-sidebar-dockable", "false");
  document.body.innerHTML = `<button aria-label="${SHOW_SESSIONS}" aria-expanded="${expanded}"></button>`;
  const toggle = document.querySelector("button")!;
  const clicked = vi.fn();
  const escaped = vi.fn();
  toggle.addEventListener("click", clicked);
  toggle.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      escaped();
      toggle.setAttribute("aria-expanded", "false");
    }
  });
  const done = createUi(document, "en").closeDrawer();
  await settle(done);
  expect(clicked).not.toHaveBeenCalled();
  expect(escaped).toHaveBeenCalledTimes(expanded ? 1 : 0);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
});

it("hoverTerminalUrl puts the pointer on the first row of a link that wraps in a narrow terminal", async () => {
  document.body.innerHTML = '<div data-region="terminal"><div class="xterm"><div class="xterm-screen"></div></div></div>';
  const xterm = document.querySelector(".xterm") as HTMLElement & { octoboardTerminalText?: unknown };
  const rows = ["xxxxabcdef", "gh        ", "          "];
  xterm.octoboardTerminalText = { cols: () => 10, rows: () => 3, row: (y: number) => rows[y] };
  const screen = document.querySelector(".xterm-screen") as HTMLElement;
  screen.getBoundingClientRect = () => ({ x: 0, y: 0, width: 100, height: 30, top: 0, left: 0, right: 100, bottom: 30, toJSON: () => ({}) });
  const moves: [number, number][] = [];
  screen.addEventListener("mousemove", (event) => {
    moves.push([(event as MouseEvent).clientX, (event as MouseEvent).clientY]);
    xterm.classList.add("xterm-cursor-pointer");
  });
  const done = createUi(document, "en").hoverTerminalUrl("abcdefgh");
  await settle(done);
  // Cell 4 of row 0 starts it and six cells of the row hold it: the middle is cell 7, in the row's own height.
  expect(moves[0]).toEqual([70, 5]);
});

it("contextMenuRegion raises a context menu on the region its label names", async () => {
  document.body.innerHTML = "<div role=\"region\" tabindex=\"0\" aria-label=\"src/a.ts\"></div>";
  const region = document.querySelector<HTMLElement>("[role=region]")!;
  const seen: MouseEvent[] = [];
  region.addEventListener("contextmenu", (event) => seen.push(event));
  await settle(createUi(document, "en").contextMenuRegion("src/a.ts"));
  expect(seen).toHaveLength(1);
  expect(seen[0].button).toBe(2);
});

it("codeDrawn waits for the renderer to draw into the frame the name finds", async () => {
  document.body.innerHTML = "<div role=\"region\" tabindex=\"0\" aria-label=\"src/a.ts\"><div id=\"host\"></div></div>";
  const root = document.getElementById("host")!.attachShadow({ mode: "open" });
  let done = false;
  const waiting = createUi(document, "en").codeDrawn("src/a.ts").then(() => { done = true; });
  await vi.advanceTimersByTimeAsync(500);
  expect(done).toBe(false);
  root.innerHTML = "<div data-content>code</div>";
  await settle(waiting);
  expect(done).toBe(true);
});

it("waitForText waits until the page holds the text, isolates aside, and fails when it never does", async () => {
  document.body.innerHTML = "<p></p>";
  let done = false;
  const waiting = createUi(document, "en").waitForText("3 matches in a.ts").then(() => { done = true; });
  await vi.advanceTimersByTimeAsync(500);
  expect(done).toBe(false);
  document.querySelector("p")!.textContent = "3 matches in \u2068a.ts\u2069";
  await settle(waiting);
  expect(done).toBe(true);
  await expect(settle(createUi(document, "en").waitForText("never"))).rejects.toThrow(/never showed "never"/);
});

it("waitUntil waits until the condition holds of the page, and says what never came", async () => {
  document.body.innerHTML = "";
  let done = false;
  const waiting = createUi(document, "en").waitUntil((doc) => doc.querySelector("p") !== null, "a paragraph").then(() => { done = true; });
  await vi.advanceTimersByTimeAsync(500);
  expect(done).toBe(false);
  document.body.innerHTML = "<p></p>";
  await settle(waiting);
  expect(done).toBe(true);
  await expect(settle(createUi(document, "en").waitUntil(() => false, "nothing"))).rejects.toThrow(/Never came: nothing/);
});

it("codeDrawn fails on a frame that holds plain text", async () => {
  document.body.innerHTML = "<div role=\"region\" tabindex=\"0\" aria-label=\"src/a.ts\">plain</div>";
  await expect(settle(createUi(document, "en").codeDrawn("src/a.ts"))).rejects.toThrow(/never drew its code/);
});

// A mouse press is the whole of a real one, so react-aria sees a pointer interaction: no keyboard focus ring is drawn
// by the focus a step moves, a press opens a popover as a click does, and a rail popover stays open under the hover.
const MOUSE_PRESS = ["pointerover", "pointermove", "pointerdown", "mousedown", "pointerup", "mouseup", "click"];

/** The events of a press on `element`, whose box is 100 by 40 at (10, 20): its centre is (60, 40). */
function recordPress(element: HTMLElement, types = MOUSE_PRESS) {
  element.getBoundingClientRect = () => new DOMRect(10, 20, 100, 40);
  const seen: { type: string; detail: number; x: number; y: number; pointerType?: string }[] = [];
  for (const type of types) {
    element.addEventListener(type, (event) => {
      const { detail, clientX, clientY } = event as MouseEvent;
      seen.push({ type, detail, x: clientX, y: clientY, pointerType: (event as PointerEvent).pointerType });
    });
  }
  return seen;
}

it("a mouse press sends the pointer events of a hover, the press and its mouse events in a browser's order, each mouse event with detail 1", async () => {
  document.body.innerHTML = "<button>Save</button>";
  const seen = recordPress(document.querySelector("button")!);
  await settle(createUi(document, "en", undefined, undefined, { input: "mouse" }).press("Save"));
  expect(seen.map(({ type }) => type)).toEqual(MOUSE_PRESS);
  for (const event of seen) {
    if (event.type.startsWith("pointer")) expect(event.pointerType, event.type).toBe("mouse");
    else expect(event.detail, event.type).toBe(1);
  }
});

it("every event of a mouse press carries the element's centre as its coordinates", async () => {
  document.body.innerHTML = "<button>Save</button>";
  const seen = recordPress(document.querySelector("button")!);
  await settle(createUi(document, "en", undefined, undefined, { input: "mouse" }).press("Save"));
  expect(seen.map(({ type, x, y }) => [type, x, y])).toEqual(MOUSE_PRESS.map((type) => [type, 60, 40]));
});

it("a touch press carries the element's centre too", async () => {
  document.body.innerHTML = "<button>Save</button>";
  const seen = recordPress(document.querySelector("button")!, ["pointerdown", "pointerup", "click"]);
  // Nothing here opens a popover, so the step fails once the press is over.
  await settle(expect(createUi(document, "en").touchPress("Save")).rejects.toThrow(/opened no popover/));
  expect(seen.map(({ type, x, y }) => [type, x, y])).toEqual(["pointerdown", "pointerup", "click"].map((type) => [type, 60, 40]));
  expect(seen.filter(({ type }) => type !== "click").every(({ pointerType }) => pointerType === "touch")).toBe(true);
});

it.each([
  ["the control itself, when it takes focus", '<input id="before"><button id="target">Save</button>', "target", false],
  ["the nearest focusable ancestor of a control that does not", '<input id="before"><div id="card" tabindex="-1"><span role="button" id="target">Save</span></div>', "card", false],
  ["nothing, when no ancestor takes focus", '<input id="before"><span role="button" id="target">Save</span>', "before", false],
  ["nothing, when the mousedown is cancelled", '<input id="before"><button id="target">Save</button>', "before", true],
])("a mouse press focuses %s", async (_what, html, focused, prevent) => {
  document.body.innerHTML = html;
  document.getElementById("before")!.focus();
  if (prevent) document.getElementById("target")!.addEventListener("mousedown", (event) => event.preventDefault());
  await settle(createUi(document, "en", undefined, undefined, { input: "mouse" }).press("Save"));
  expect(document.activeElement?.id).toBe(focused);
});

it.each([
  ["by default", undefined],
  ["when asked for as virtual", { input: "virtual" as const }],
])("a press stays a bare click, with no pointer events and no focus change, %s", async (_when, options) => {
  document.body.innerHTML = '<input id="before"><button id="target">Save</button>';
  document.getElementById("before")!.focus();
  const seen = recordPress(document.getElementById("target")!);
  await settle(createUi(document, "en", undefined, undefined, options).press("Save"));
  expect(seen.map(({ type, detail }) => [type, detail])).toEqual([["click", 0]]);
  expect(document.activeElement?.id).toBe("before");
});
