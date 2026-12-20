// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { act } from "react";
import { expect, it, onTestFinished } from "vitest";

import { Menu, MenuChoices, MenuItem, MenuItemCheck, MenuList, MenuPopover, MenuTrigger, Submenu, SubmenuIndicator } from "./Menu";
import { mount } from "./testSupport";

const items = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]')];
const itemOf = (root: ParentNode, name: string) => {
  const found = items(root).find((item) => item.textContent?.includes(name));
  expect(found).toBeDefined();
  return found!;
};
const indicatorsOf = (item: HTMLElement) => [...item.querySelectorAll<HTMLElement>('[data-slot="menu-item-indicator"]')];

/** Loads `Menu.css` beside a stand-in for HeroUI's own rules it overrides (the mark out of the row, the padded item), so
 * the cascade the real stylesheet settles is observable: the override has to win over rules of the same shape. */
function loadMenuCss(): void {
  const style = document.head.appendChild(document.createElement("style"));
  style.textContent = `.menu-item__indicator { position: absolute; translate: 0 -50%; }
.menu-item:has(.menu-item__indicator) { padding-inline-start: 1.75rem; }
${readFileSync(join(import.meta.dirname, "Menu.css"), "utf8")}`;
  onTestFinished(() => style.remove());
}

function open(children: React.ReactNode) {
  return mount(
    <Menu open onOpenChange={() => {}}>
      <MenuTrigger label="More">More</MenuTrigger>
      <MenuPopover><MenuList onAction={() => {}}>{children}</MenuList></MenuPopover>
    </Menu>,
  );
}

function choices(selected: string) {
  return (
    <>
      <MenuItem id="plain" textValue="Plain"><span>Plain</span></MenuItem>
      <MenuChoices selected={[selected]}>
        <MenuItem id="a" textValue="Alpha"><svg data-testid="icon-a" /><span>Alpha</span><MenuItemCheck /></MenuItem>
        <MenuItem id="b" textValue="Beta"><svg data-testid="icon-b" /><span>Beta</span><MenuItemCheck /></MenuItem>
      </MenuChoices>
    </>
  );
}

it("keeps one check mark after the icon and label of both selected and unselected choices", () => {
  open(choices("a"));
  for (const name of ["Alpha", "Beta"]) {
    const item = itemOf(document.body, name);
    expect(item.getAttribute("aria-checked")).toBe(name === "Alpha" ? "true" : "false");
    const checks = indicatorsOf(item);
    expect(checks).toHaveLength(1);
    expect(item.lastElementChild).toBe(checks[0]);
  }
});

it("keeps both check marks in flow and uses the popover's item padding over HeroUI's overrides", () => {
  loadMenuCss();
  open(choices("a"));
  for (const name of ["Alpha", "Beta"]) {
    const item = itemOf(document.body, name);
    const [check] = indicatorsOf(item);
    expect(check).toBeDefined();
    expect(getComputedStyle(check!).position).toBe("static");
    expect(item.closest(".dropdown__popover")).not.toBeNull();
    expect(getComputedStyle(item).paddingInlineStart).toBe("calc(var(--spacing) * 2.5)");
  }
});

it("gives a choice in a menu drawn in the page the padding of that menu's items, over HeroUI's mark padding", () => {
  loadMenuCss();
  mount(<MenuList label="Page menu" onAction={() => {}}>{choices("a")}</MenuList>);
  const item = itemOf(document.body, "Alpha");
  expect(item.closest(".dropdown__popover")).toBeNull();
  expect(getComputedStyle(item).paddingInlineStart).toBe("calc(var(--spacing) * 2)");
});

it("leaves the chevron of a submenu item where HeroUI puts it", () => {
  loadMenuCss();
  open(
    <Submenu>
      <MenuItem id="sub" textValue="Sub"><span>Sub</span><SubmenuIndicator /></MenuItem>
      <MenuPopover><MenuList onAction={() => {}}><MenuItem id="inner" textValue="Inner"><span>Inner</span></MenuItem></MenuList></MenuPopover>
    </Submenu>,
  );
  const item = itemOf(document.body, "Sub");
  const chevron = item.querySelector<HTMLElement>('[data-slot="submenu-indicator"]');
  expect(chevron).not.toBeNull();
  expect(chevron!.classList.contains("menu-item__indicator")).toBe(true);
  expect(getComputedStyle(chevron!).position).toBe("absolute");
  expect(indicatorsOf(item)).toHaveLength(0);
});

it("keeps a pending trigger named and busy under its spinner, without opening, and leaves idle triggers unmarked", () => {
  const opened: boolean[] = [];
  const menu = (pending: boolean) => (
    <Menu open={false} onOpenChange={(next) => opened.push(next)}>
      <MenuTrigger pending={pending}>Browse</MenuTrigger>
      <MenuPopover><MenuList onAction={() => {}}><MenuItem id="a" textValue="Alpha"><span>Alpha</span></MenuItem></MenuList></MenuPopover>
    </Menu>
  );
  const { container } = mount(menu(true));
  const trigger = container.querySelector("button")!;
  expect(trigger.getAttribute("aria-busy")).toBe("true");
  expect(document.getElementById(trigger.getAttribute("aria-labelledby")!.split(" ")[0]!)!.textContent).toBe("Browse");
  expect(trigger.querySelector("[data-slot=spinner]")!.parentElement!.getAttribute("aria-hidden")).toBe("true");
  expect(trigger.classList.contains("relative")).toBe(true);
  expect(trigger.classList.contains("app-button--pending")).toBe(true);
  act(() => trigger.click());
  expect(opened).not.toContain(true);

  const settled = mount(menu(false)).container.querySelector("button")!;
  expect(settled.hasAttribute("aria-busy")).toBe(false);
  expect(settled.querySelector("[data-slot=spinner]")).toBeNull();
  expect(settled.classList.contains("app-button--pending")).toBe(false);
});
