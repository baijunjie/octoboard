// @vitest-environment jsdom
import { isValidElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { sessionOf } from "../../fixtures/builders";
import { t } from "../../i18n/language";
import { sessionChoiceTitle, sessionDisplayTitle } from "../../sessions/sessionLabel";
import { mountHost } from "../../test/mountHost";
import { sessionItem } from "./sessionItem";

describe("sessionItem", () => {
  const session = sessionOf("s", "c", "p", "Build the page", "idle", { terminal_title: "Fixing the tests" });

  it("is labelled by the session's plain choice title, the text a menu filter matches", () => {
    expect(sessionItem(t, session, () => {}).label).toBe(sessionChoiceTitle(t, session));
    expect(sessionItem(t, session, () => {}).label).toContain("Build the page");
  });

  it("shows the session's display title as its content and its agent's mark as its icon", () => {
    const item = sessionItem(t, session, () => {});
    expect(isValidElement(item.icon)).toBe(true);
    const host = mountHost(<>{item.content}</>);
    expect(host.textContent).toBe(sessionDisplayTitle(t, session));
  });

  it("runs the handler it is given, once, when chosen", () => {
    const onClick = vi.fn();
    sessionItem(t, session, onClick).onClick();
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
