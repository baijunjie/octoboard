// @vitest-environment jsdom
import { expect, it, vi } from "vitest";

import { withoutIsolates } from "../../test/dom";
import { mountHost } from "../../test/mountHost";
import { ConnectorPanels } from "./ConnectorPanels";
import { entryOf } from "./connectorDraft";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const remote = {
  local: false,
  cards: [],
  errors: [],
  selectedTab: undefined,
  setSelectedTab: vi.fn(),
  onAdd: vi.fn(),
  onRemove: vi.fn(),
  onChange: vi.fn(),
  oauth: <p>OAuth</p>,
};

it("falls back to Headers when an updated definition no longer has the Plugin variables panel it opened on", () => {
  const root = mountHost(<ConnectorPanels {...remote} variables={{ panel: <p>TOKEN</p>, help: null, attention: false }} />);
  const selected = () => root.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
  expect(selected()).toBe("Plugin variables");
  root.render(<ConnectorPanels {...remote} />);
  expect(selected()).toBe("Headers");
  expect(root.querySelector('[role="tabpanel"]:not([inert])')?.textContent).toContain("Add header");
});

it("explains where the server receives its environment variables or request headers", () => {
  const root = mountHost(<ConnectorPanels {...remote} local />);
  const environment = "These variables are passed to the local MCP server when it starts.";
  const headers = "These headers are sent with requests to the remote MCP server.";
  expect(root.textContent).toContain(environment);
  expect(root.textContent).not.toContain(headers);
  root.render(<ConnectorPanels {...remote} />);
  expect(root.querySelector('[role="tabpanel"]:not([inert])')?.textContent).toContain(headers);
  expect(root.textContent).not.toContain(environment);
});

it("marks a renamed secret as needing attention because its saved value belongs to the old name", () => {
  const entry = entryOf("Authorization", { kind: "secret", set: true }, "header");
  const panels = (name: string) => <ConnectorPanels {...remote} cards={[{ entry: { ...entry, name }, added: true, inherit: false }]} />;
  const root = mountHost(panels("Authorization"));
  const headers = () => root.querySelector('[role="tab"]')!;
  expect(headers().textContent).toBe("Headers");
  expect(headers().getAttribute("aria-label")).toBeNull();
  root.render(panels("X-Auth"));
  expect(withoutIsolates(headers().getAttribute("aria-label"))).toBe("Headers, needs attention");
});
