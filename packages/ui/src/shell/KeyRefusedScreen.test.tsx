// @vitest-environment jsdom
import { messageText } from "../i18n/catalog";
import { act } from "react";
import { beforeEach, expect, it } from "vitest";

import { partSelector } from "../primitives";
import { setLanguage, t } from "../i18n/language";
import { mountHost } from "../test/mountHost";
import { KeyRefusedScreen } from "./KeyRefusedScreen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => act(() => setLanguage("en")));

it("says the key changed, the way to a working address with the command as code, and offers only Report issue", async () => {
  const container = mountHost(<KeyRefusedScreen />);
  await act(async () => {});
  const panel = container.querySelector(partSelector.emptyState)!;
  expect(container.querySelector("h1")?.textContent).toBe(messageText("en", "connection.keyRefused.title"));
  const lines = [...panel.querySelectorAll("p")].map((line) => line.textContent);
  expect(lines.slice(0, 2)).toEqual([messageText("en", "connection.keyRefused.description"), "On the server, run octoboardd address and open the address it prints."]);
  expect(container.querySelector("code")?.textContent).toBe("octoboardd address");
  // Reloading meets the same refusal and nothing is retried, so there is no recovery button; Report issue stands alone.
  const row = panel.lastElementChild!;
  expect([...row.children].map((child) => child.textContent)).toEqual([t("error.issue.report")]);
  const report = new URL((row.firstElementChild as HTMLAnchorElement).href);
  expect(report.searchParams.get("title")).toBe(messageText("en", "connection.keyRefused.title"));
  expect(report.searchParams.get("body")).toContain("The daemon refused the key this page was opened with.");
  expect(report.searchParams.get("body")).toContain("Kind: known");
});

it("says the address does not open the daemon and carries no key, instead of that its key changed, on a page opened without one", async () => {
  const container = mountHost(<KeyRefusedScreen keyless />);
  await act(async () => {});
  expect(container.querySelector("h1")?.textContent).toBe(messageText("en", "connection.keyRefused.titleNoKey"));
  const lines = [...container.querySelectorAll(`${partSelector.emptyState} p`)].map((line) => line.textContent);
  expect(lines.slice(0, 2)).toEqual([messageText("en", "connection.keyRefused.descriptionNoKey"), "On the server, run octoboardd address and open the address it prints."]);
  expect(container.textContent).not.toContain("key has changed");
  const report = new URL((container.querySelector(partSelector.emptyState)!.lastElementChild!.firstElementChild as HTMLAnchorElement).href);
  expect(report.searchParams.get("title")).toBe(messageText("en", "connection.keyRefused.titleNoKey"));
  expect(report.searchParams.get("body")).toContain("The page was opened from the daemon's address with no key.");
});
