// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { RightPane } from "./RightPane";
import type { PanelStack } from "./PanelStack";

type StackProps = React.ComponentProps<typeof PanelStack>;

const stacks = vi.hoisted(() => ({ props: [] as unknown[] }));
vi.mock("./PanelStack", () => ({
  PanelStack: (props: unknown) => {
    stacks.props.push(props);
    return null;
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(props: Partial<React.ComponentProps<typeof RightPane>> = {}) {
  stacks.props = [];
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() =>
    root.render(
      <RightPane
        owner={{ kind: "project", project: "p" }}
        project={undefined}
        layout={{ width: 400, keepMounted: true }}
        active
        selectedSessionId={undefined}
        focusTerminal={() => {}}
        peekKind={undefined}
        onViewFile={() => {}}
        onDismiss={() => {}}
        maximizeArea={{ current: null }}
        {...props}
      />,
    ),
  );
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  return stacks.props as StackProps[];
}

it("hands the flashes to the main stack only, not to the hover peek's stack beside a folded column", () => {
  const flashes = { files: 3 };
  const rendered = mount({
    flashes,
    float: { active: true, reveal: () => {}, keep: () => {}, leave: () => {} },
  });
  const main = rendered.filter((props) => !props.floatOnly);
  const peek = rendered.filter((props) => props.floatOnly);
  expect(main.length).toBeGreaterThan(0);
  expect(peek.length).toBeGreaterThan(0);
  for (const props of main) expect(props.flashes).toEqual(flashes);
  for (const props of peek) expect(props.flashes).toBeUndefined();
});

it("passes the retained column layout to the docked stack", () => {
  const rendered = mount({ layout: { width: 616, keepStacked: true } });
  expect(rendered.at(-1)?.keepStacked).toBe(true);
});
