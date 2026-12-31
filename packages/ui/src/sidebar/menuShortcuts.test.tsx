// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { Copy } from "lucide-react";

import type { ActionMenuItem } from "../components/menus/menuEntries";
import { ActionMenu } from "../components/menus/ActionMenu";
import { workspaceOf, gitStatusOf, projectOf } from "../fixtures/builders";
import { translatorFor } from "../i18n/catalog";
import { partSelector } from "../primitives";
import { mountHost } from "../test/mountHost";
import { workspaceMenu, projectMenu } from "./menus";
import type { SidebarHandlers } from "./types";

const t = translatorFor("en");
const workspace = workspaceOf("workspace", "Main");
const project = projectOf("project", workspace.id, "Website");

function mountMenus() {
  const handlers = { onOpenDialog: vi.fn(), onSetPinned: vi.fn(), onFocus: vi.fn(), onSelectSession: vi.fn(), onOpenArchive: vi.fn(), onOpenProjectDirectory: vi.fn(), onOpenSystemTerminal: vi.fn() } as unknown as SidebarHandlers;
  const host = mountHost(<>
    <ActionMenu label="Project actions" items={() => projectMenu(t, handlers, project, [], { gitStatus: gitStatusOf(project.id), memory: true })} />
    <ActionMenu label="Workspace actions" items={() => workspaceMenu(t, workspace, handlers, [], { memory: true })} />
  </>);
  const open = async (label: string) => {
    await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click());
    return document.querySelector<HTMLElement>("[role=menu]")!;
  };
  const key = (target: Element, key: string) => act(() => target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
  return { handlers, open, key };
}

const item = (menu: HTMLElement, label: string) => [...menu.querySelectorAll<HTMLElement>("[role=menuitem]")].find((entry) => entry.querySelector(partSelector.itemLabel)?.textContent === label)!;

it.each([
  ["Pin", "P"], ["Focus mode", "F"], ["Rename", "R"], ["Project settings", "E"], ["Memory", "M"], ["Remove project", "D"],
])("takes the project's %s action with %s only in its open menu", async (label, letter) => {
  const { handlers, open, key } = mountMenus();
  key(document.body, letter.toLowerCase());
  for (const handler of [handlers.onOpenDialog, handlers.onSetPinned, handlers.onFocus]) expect(handler).not.toHaveBeenCalled();
  const menu = await open("Project actions");
  expect(item(menu, label).querySelector("kbd")?.textContent).toBe(letter);
  expect(item(menu, label).getAttribute("aria-keyshortcuts")).toBe(letter);
  for (const label of ["View archive", "Open in", "Open panel", "Git"]) {
    expect(item(menu, label).querySelector("kbd")).toBeNull();
    expect(item(menu, label).getAttribute("aria-keyshortcuts")).toBeNull();
  }
  key(menu, letter.toLowerCase());
  if (letter === "P") expect(handlers.onSetPinned).toHaveBeenCalledExactlyOnceWith({ project }, true);
  else if (letter === "F") expect(handlers.onFocus).toHaveBeenCalledExactlyOnceWith({ project });
  else expect(handlers.onOpenDialog).toHaveBeenCalledExactlyOnceWith({ kind: letter === "R" ? "rename-project" : letter === "E" ? "edit-project" : letter === "M" ? "project-memory" : "delete-project", project });
  expect(document.querySelector("[role=menu]")).toBeNull();
});

describe("workspace menu letters", () => {
  it.each([["Add project", "A", "new-project"], ["Workspace settings", "E", "edit-workspace"], ["Memory", "M", "workspace-memory"], ["Delete workspace", "D", "delete-workspace"]])("takes %s with %s", async (label, letter, kind) => {
    const { handlers, open, key } = mountMenus();
    const menu = await open("Workspace actions");
    expect(item(menu, label).querySelector("kbd")?.textContent).toBe(letter);
    expect(item(menu, "View archive").querySelector("kbd")).toBeNull();
    expect(item(menu, "View archive").getAttribute("aria-keyshortcuts")).toBeNull();
    key(menu, letter.toLowerCase());
    expect(handlers.onOpenDialog).toHaveBeenCalledExactlyOnceWith({ kind, workspace });
    expect(document.querySelector("[role=menu]")).toBeNull();
  });

  it("leaves closed menus alone and reuses E for the menu that is open", async () => {
    const { handlers, open, key } = mountMenus();
    key(await open("Project actions"), "e");
    expect(handlers.onOpenDialog).toHaveBeenCalledExactlyOnceWith({ kind: "edit-project", project });
    key(document.body, "e");
    expect(handlers.onOpenDialog).toHaveBeenCalledTimes(1);
    key(await open("Workspace actions"), "e");
    expect(handlers.onOpenDialog).toHaveBeenLastCalledWith({ kind: "edit-workspace", workspace });
    expect(handlers.onOpenDialog).toHaveBeenCalledTimes(2);
  });
});


it("keeps the project's copy group available while resolving its absolute path, then enables its letter", async () => {
  let resolve!: (item: ActionMenuItem) => void;
  const onCopyProjectName = vi.fn();
  const onCopyAbsolute = vi.fn();
  const onLoadProjectCopyPathItem = vi.fn(() => new Promise<ActionMenuItem>((done) => { resolve = done; }));
  const handlers = { onCopyProjectName, onLoadProjectCopyPathItem } as unknown as SidebarHandlers;
  const host = mountHost(<ActionMenu label="Project actions" items={() => projectMenu(t, handlers, project, [])} />);
  expect(onLoadProjectCopyPathItem).not.toHaveBeenCalled();
  await act(async () => host.querySelector("button")!.click());
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
  const absolute = item(menu, "Copy absolute path");
  expect(absolute.getAttribute("aria-disabled")).toBe("true");
  expect(item(menu, t("sidebar.project.copyName")).getAttribute("aria-disabled")).not.toBe("true");
  const children = [...menu.children];
  const nameIndex = children.indexOf(item(menu, "Copy project name"));
  expect(children[nameIndex - 1].getAttribute("role")).toBe("separator");
  expect(children[nameIndex + 2].getAttribute("role")).toBe("separator");
  await act(async () => resolve({ label: "Copy absolute path", icon: Copy, onClick: onCopyAbsolute }));
  expect(absolute.getAttribute("aria-disabled")).not.toBe("true");
  expect(absolute.getAttribute("aria-keyshortcuts")).toBe("A");
  act(() => menu.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true })));
  expect(onCopyAbsolute).toHaveBeenCalledOnce();
  expect(onCopyProjectName).not.toHaveBeenCalled();
  expect(onLoadProjectCopyPathItem).toHaveBeenCalledExactlyOnceWith(project);
});
