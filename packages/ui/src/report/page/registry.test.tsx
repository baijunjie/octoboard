// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import type { PageContent } from "../../protocol";
import { renderPage } from "./pageTestSupport";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Block = PageContent["body"][number];

const section = (heading: string, ...children: Block[]): Block => ({ type: "section", heading, children });
const columns = (...children: Block[]): Block => ({ type: "columns", children });
const tabs = (...children: Block[]): Block => ({ type: "tabs", tabs: [{ label: "Tab", children }] });

/** The text size each heading of `body` is drawn at, by the heading's text. */
async function headingSizes(body: Block[]): Promise<Record<string, string>> {
  const { host } = await renderPage({ body });
  return Object.fromEntries([...host.querySelectorAll("h1, h2, h3, h4, h5, h6")].map((heading) => [
    heading.textContent,
    [...heading.classList].filter((name) => /^text-(xs|sm|base|lg|xl|\dxl)$/.test(name)).join(" "),
  ]));
}

describe("the size of a section's heading", () => {
  it("is a step smaller for a section inside another, however deep, and back to full after it", async () => {
    expect(await headingSizes([
      section("Top", section("Inner", section("Deepest"))),
      section("Next"),
    ])).toEqual({ Top: "text-lg", Inner: "text-base", Deepest: "text-base", Next: "text-lg" });
  });

  it("does not count columns or tabs as a section around the sections they hold", async () => {
    expect(await headingSizes([columns(section("In columns")), tabs(section("In tabs"))]))
      .toEqual({ "In columns": "text-lg", "In tabs": "text-lg" });
  });

  it("counts a section around the columns or tabs that hold a section", async () => {
    expect(await headingSizes([section("Top", columns(section("In columns")), tabs(section("In tabs")))]))
      .toEqual({ Top: "text-lg", "In columns": "text-base", "In tabs": "text-base" });
  });
});

describe("the space above a section", () => {
  it("is extra above a section with a heading that follows something, and none above one without", async () => {
    const { host } = await renderPage({
      body: [section("Headed"), { type: "section", children: [] }, section("Also headed")],
    });
    expect([...host.querySelectorAll("section")].map((element) => element.classList.contains("not-first:mt-4")))
      .toEqual([true, false, true]);
    expect([...host.querySelectorAll("section")][1].className).not.toContain("mt-");
  });
});
