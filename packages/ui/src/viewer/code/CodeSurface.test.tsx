// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { BROWSER_HOST } from "../../test/hosts";
import { TestHost } from "../../test/TestHost";
import { testDaemon } from "../../test/testDaemon";
import { rightClick } from "../viewerTestSupport";
import { PlainText } from "./CodeSurface";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The surface's menu draws the selection it was opened on only for as long as the surface shows that text.
it("takes the drawn selection away when other text arrives under the open menu", async () => {
  // jsdom lays nothing out: the surface is given a box, and the text one inside it.
  const element = vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 200));
  const measured = vi.spyOn(Range.prototype, "getClientRects").mockImplementation(() => [new DOMRect(10, 10, 40, 12)] as unknown as DOMRectList);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    document.body.replaceChildren();
    element.mockRestore();
    measured.mockRestore();
  });
  const daemon = testDaemon();
  const show = (text: string) => act(async () => root.render(
    <TestHost daemon={daemon} platform={{ kind: "browser", host: BROWSER_HOST }}>
      <PlainText text={text} label="Code" theme="light" />
    </TestHost>,
  ));
  await show("first version");
  const pre = container.querySelector("pre")!;
  document.getSelection()!.selectAllChildren(pre);
  await rightClick(pre);
  expect(document.querySelector("[data-kept-selection]")).not.toBeNull();

  await show("second version");
  expect(document.querySelector("[data-kept-selection]")).toBeNull();
  expect(document.querySelector("[role=menu]")).not.toBeNull();
});
