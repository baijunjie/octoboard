// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { errorAlerts } from "../components/alerts/errorAlerts";
import { LanguageProvider } from "../i18n/react";
import { reportUpdateFailure } from "./UpdatesProvider";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => vi.restoreAllMocks());

/** The alert `reportUpdateFailure` raises for `failure`, with its content drawn. */
function alertFor(failure: Parameters<typeof reportUpdateFailure>[0]) {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  reportUpdateFailure(failure);
  expect(report).toHaveBeenCalledOnce();
  const alert = report.mock.calls[0][0];
  const container = document.createElement("div");
  act(() => createRoot(container).render(<LanguageProvider>{alert.content}</LanguageProvider>));
  return { alert, container };
}

it("words a remote daemon's refusal to replace its executable for the daemon's computer, with the path as a chip, no remedy and no raw text", () => {
  const { alert, container } = alertFor({ action: "install", reason: "notWritable", detail: "", path: "/opt/octoboard/octoboardd" });
  expect(alert.title).toBe("Could not install the update");
  expect(alert.message).toContain("cannot replace");
  expect(alert.message).toContain("/opt/octoboard/octoboardd");
  expect(alert.message).toContain("update it on the daemon’s computer");
  expect(container.textContent).toContain("cannot replace");
  expect(container.textContent).toContain("/opt/octoboard/octoboardd");
  expect(container.querySelectorAll("p")).toHaveLength(1);
  expect(container.textContent).not.toContain("Check the internet connection");
  expect(alert.details).toBeNull();
});

it("words the refusal with no path when the daemon names none", () => {
  const { alert, container } = alertFor({ action: "install", reason: "notWritable", detail: "" });
  expect(alert.message).toBe("The user the daemon runs as cannot replace its own executable. The owner of its folder has to update it on the daemon’s computer.");
  expect(container.textContent).toBe(alert.message);
});
