// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished } from "vitest";

import { InlineReference } from "./InlineReference";
import { format, globalParam, messageText, splitPlaceholders } from "./catalog";
import { currentLanguage, setLanguage } from "./language";
import { Message } from "./react";
import { announceHost } from "./platformTerms";
import { MAC_HOST } from "../test/hosts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const bare = (text: string) => text.replace(/[\u2068\u2069]/g, "");

it.each(["en", "zh-CN", "ar"] as const)("keeps fixed product references rich and their plain companion usable (%s)", (language) => {
  const before = currentLanguage();
  setLanguage(language);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); setLanguage(before); });
  for (const [id, expected] of [
    ["provider.grok.dirHint", ["Grok"]],
    ["provider.codex.login_busy.summary", ["Codex"]],
    ["provider.claude.setting.approval_mode.choice.auto.summary", ["Claude"]],
    ["settings.permissions.lead", ["Octoboard", "macOS"]],
    ["settings.cloneDir.description.gitUrl", ["Git"]],
    ["git.unavailable", ["Git"]],
    ["git.notARepository", ["Git"]],
    ["settings.permissions.screenRecording.refused", ["macOS", globalParam("systemSettings", language)]],
    ["settings.permissions.accessibility.refused", ["Octoboard", globalParam("systemSettings", language)]],
  ] as const) {
    act(() => root.render(<Message id={id} />));
    expect(container.textContent).toBe(bare(format(language, id)));
    expect([...container.querySelectorAll("[data-inline-reference]")].map((chip) => chip.textContent).sort()).toEqual([...expected].sort());
    for (const chip of container.querySelectorAll("[data-inline-reference]")) {
      expect(chip.getAttribute("dir")).toBe("auto");
      expect(chip.getAttribute("data-size")).toBe("xs");
      expect(chip.querySelector("code")).toBeNull();
      expect(chip.textContent).not.toMatch(/[\u2066-\u2069]/);
    }
    expect(format(language, id)).not.toMatch(/\{\w+\}|<[^>]+>/);
  }
  for (const id of ["branchCleanup.consequence.force", "dialog.sessionBranches.force"] as const) {
    for (const count of [1, 3]) {
      act(() => root.render(<Message id={id} params={{ count }} />));
      expect([...container.querySelectorAll("[data-inline-reference]")].map((chip) => chip.textContent)).toEqual(["Git"]);
      expect(container.textContent).toBe(bare(format(language, id, { count })));
    }
  }
  act(() => root.render(<Message id="startup.noAddress.shell" params={{ port: <InlineReference monospace wrap>?port=</InlineReference>, key: <InlineReference monospace wrap>?key=</InlineReference> }} />));
  expect([...container.querySelectorAll("[data-inline-reference]")].map((chip) => chip.textContent)).toEqual(["Tauri", "?port=", "?key="]);
  const name = "مراجعة/中文/Work";
  act(() => root.render(<Message id="dialog.session.ownerFixed" params={{ name: <InlineReference dir="auto" wrap>{name}</InlineReference> }} />));
  expect(container.querySelector("[data-inline-reference]")?.textContent).toBe(name);
  expect(container.textContent).toBe(bare(format(language, "dialog.session.ownerFixed", { name })));
  // A caller can supply its own product-name presentation instead of a referenced product chip.
  act(() => root.render(<Message id="menu.quit" params={{ appName: globalParam("appName") } as never} />));
  expect(container.querySelector("[data-inline-reference]")).toBeNull();
});

/** Every text node under `root`. */
function textNodes(root: Node): Text[] {
  const found: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) found.push(node as Text);
  return found;
}

it.each(["en", "zh-CN"] as const)("joins two sentences without a whitespace-only text node (%s)", (language) => {
  const before = currentLanguage();
  setLanguage(language);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); setLanguage(before); });
  const cause = <Message id="daemon.sharing.reason.busy" />;
  const fix = <Message id="daemon.sharing.fix.other" />;
  act(() => root.render(<Message id="daemon.sharing.withFix" params={{ cause, fix }} />));
  expect(container.textContent).toBe(format(language, "daemon.sharing.withFix", { cause: format(language, "daemon.sharing.reason.busy"), fix: format(language, "daemon.sharing.fix.other") }));
  expect(textNodes(container).filter((node) => node.data.trim() === "")).toEqual([]);
  // A separator before an element that is not a message cannot be merged, but the text stays the same.
  act(() => root.render(<Message id="daemon.sharing.withFix" params={{ cause, fix: <b>fixed</b> }} />));
  expect(container.textContent).toBe(`${format(language, "daemon.sharing.reason.busy")}${language === "en" ? " " : ""}fixed`);
});

it("sets a settings app asked for in a grammatical form as a chip, as the plain one is", () => {
  const before = currentLanguage();
  setLanguage("ru");
  announceHost(MAC_HOST);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); setLanguage(before); });
  act(() => root.render(<Message id="settings.notifications.managedBySystem" />));
  // Russian asks for `{systemSettingsIn}`, the prepositional form of the macOS name.
  expect([...container.querySelectorAll("[data-inline-reference]")].map((chip) => chip.textContent)).toEqual([globalParam("osName", "ru"), globalParam("systemSettingsIn", "ru")]);
  expect(container.textContent).toBe(bare(format("ru", "settings.notifications.managedBySystem")));
});

it("lets a wrapping chip break after either path separator", () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); });
  for (const [path, parts] of [
    ["C:\\Users\\dev\\project", ["C:\\", "Users\\", "dev\\", "project"]],
    ["/Users/dev/project", ["/", "Users/", "dev/", "project"]],
  ] as const) {
    act(() => root.render(<InlineReference monospace wrap>{path}</InlineReference>));
    const code = container.querySelector("code")!;
    expect(code.textContent).toBe(path);
    expect(code.querySelectorAll("wbr")).toHaveLength(parts.length - 1);
    expect([...code.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent)).toEqual(parts);
  }
});

it("renders each run of the message's own text through `literal` when given, the values put into it untouched", () => {
  const before = currentLanguage();
  setLanguage("zh-CN");
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => { act(() => root.unmount()); container.remove(); setLanguage(before); });
  const model = <InlineReference monospace>Gemini</InlineReference>;
  act(() => root.render(<Message id="quota.window.fiveHourModel" params={{ model }} literal={(text) => <b>{text}</b>} />));
  expect([...container.querySelectorAll("b")].map((run) => run.textContent)).toEqual(splitPlaceholders(messageText("zh-CN", "quota.window.fiveHourModel")).filter((text, index) => index % 2 === 0 && text !== ""));
  expect(container.querySelector("b [data-inline-reference]")).toBeNull();
  expect(container.textContent).toBe(bare(format("zh-CN", "quota.window.fiveHourModel", { model: "Gemini" })));
});
