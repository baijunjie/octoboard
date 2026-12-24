// @vitest-environment jsdom
import { expect, it } from "vitest";

import { mountHost } from "../../test/mountHost";
import { InlineMarkdown, TextMarkdown } from "./TextMarkdown";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LINK = "see [docs](https://example.com/)";

it("opens a link only where the place allows one", () => {
  const host = mountHost(<InlineMarkdown text={LINK} links />);
  expect(host.querySelector("a")?.getAttribute("href")).toBe("https://example.com/");
  host.render(<InlineMarkdown text={LINK} />);
  expect(host.querySelector("a")).toBeNull();
  expect(host.textContent).toBe("see docs");
  host.render(<TextMarkdown text={LINK} links pressable />);
  expect(host.querySelector("a")).toBeNull();
});

it("draws no element for HTML, an image or a script's address", () => {
  const written = "<img src=x onerror=alert(1)> ![a](https://example.com/a.png)";
  const host = mountHost(<TextMarkdown text={`${written} [b](javascript:alert(1))`} links />);
  expect(host.querySelector("img, a, script")).toBeNull();
  expect(host.textContent).toBe(`${written} b`);
});

it("draws a list with its roles and numbers, in elements a paragraph may hold", () => {
  const host = mountHost(<p><TextMarkdown text={"a:\n\n3. b\n   - c\n4. d"} /></p>);
  expect([...host.querySelectorAll("[role=list]")].map((list) => list.querySelectorAll(":scope > [role=listitem]").length)).toEqual([2, 1]);
  expect(host.textContent).toBe("a:3. b• c4. d");
  expect([...host.querySelectorAll("p *")].every((element) => element.tagName === "SPAN")).toBe(true);
  // A bullet says nothing the role does not; a number does.
  expect([...host.querySelectorAll("[aria-hidden=true]")].map((mark) => mark.textContent)).toEqual(["• "]);
});

it("gives a list in a pressable place no roles, and its bullets to a screen reader", () => {
  const host = mountHost(<TextMarkdown text={"- a\n- b"} pressable />);
  expect(host.querySelector("[role], [aria-hidden]")).toBeNull();
  expect(host.textContent).toBe("• a• b");
});
