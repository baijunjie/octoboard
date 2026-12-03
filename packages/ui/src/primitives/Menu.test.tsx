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

it("draws the check mark after its icon and label, as the last child of the item's row", () => {
  open(choices("a"));
  for (const name of ["Alpha", "Beta"]) {
    const item = itemOf(document.body, name);
    const [check] = indicatorsOf(item);
    expect(check).toBeDefined();
    expect(item.lastElementChild).toBe(check);
  }
});

it("takes the check mark into the row's flow, over HeroUI's absolute placement", () => {
  loadMenuCss();
  open(choices("a"));
  for (const name of ["Alpha", "Beta"]) {
    const [check] = indicatorsOf(itemOf(document.body, name));
    expect(check).toBeDefined();
    expect(getComputedStyle(check!).position).toBe("static");
  }
});

it("keeps the check mark's box on a choice that is not the chosen one", () => {
  open(choices("a"));
  const chosen = itemOf(document.body, "Alpha");
  const other = itemOf(document.body, "Beta");
  expect(chosen.getAttribute("aria-checked")).toBe("true");
  expect(other.getAttribute("aria-checked")).toBe("false");
  expect(indicatorsOf(other)).toHaveLength(1);
  expect(indicatorsOf(chosen)).toHaveLength(1);
});

it("gives a choice in a dropdown's popover the padding of that popover's items, over HeroUI's mark padding", () => {
  loadMenuCss();
  open(choices("a"));
  const popover = itemOf(document.body, "Alpha").closest(".dropdown__popover");
  expect(popover).not.toBeNull();
  expect(getComputedStyle(itemOf(document.body, "Alpha")).paddingInlineStart).toBe("calc(var(--spacing) * 2.5)");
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

it("names a pending trigger by its hidden content, reports it busy and does not open it", () => {
  const opened: boolean[] = [];
  const { container } = mount(
    <Menu open={false} onOpenChange={(next) => opened.push(next)}>
      <MenuTrigger pending>Browse</MenuTrigger>
      <MenuPopover><MenuList onAction={() => {}}><MenuItem id="a" textValue="Alpha"><span>Alpha</span></MenuItem></MenuList></MenuPopover>
    </Menu>,
  );
  const trigger = container.querySelector("button")!;
  expect(trigger.getAttribute("aria-busy")).toBe("true");
  expect(document.getElementById(trigger.getAttribute("aria-labelledby")!.split(" ")[0]!)!.textContent).toBe("Browse");
  expect(trigger.querySelector("[data-slot=spinner]")!.parentElement!.getAttribute("aria-hidden")).toBe("true");
  act(() => trigger.click());
  expect(opened).not.toContain(true);
});

it("positions a pending trigger so its spinner covers the content, and gives one that is not pending neither spinner nor busy mark", () => {
  const pending = mount(
    <Menu open={false} onOpenChange={() => {}}>
      <MenuTrigger pending>Browse</MenuTrigger>
      <MenuPopover><MenuList onAction={() => {}}><MenuItem id="a" textValue="Alpha"><span>Alpha</span></MenuItem></MenuList></MenuPopover>
    </Menu>,
  );
  const trigger = pending.container.querySelector("button")!;
  expect(trigger.classList.contains("relative")).toBe(true);
  expect(trigger.classList.contains("app-button--pending")).toBe(true);

  const idle = mount(
    <Menu open={false} onOpenChange={() => {}}>
      <MenuTrigger pending={false}>Browse</MenuTrigger>
      <MenuPopover><MenuList onAction={() => {}}><MenuItem id="a" textValue="Alpha"><span>Alpha</span></MenuItem></MenuList></MenuPopover>
    </Menu>,
  );
  const settled = idle.container.querySelector("button")!;
  expect(settled.hasAttribute("aria-busy")).toBe(false);
  expect(settled.querySelector("[data-slot=spinner]")).toBeNull();
  expect(settled.classList.contains("app-button--pending")).toBe(false);
});
