// @vitest-environment jsdom
import { expect, it } from "vitest";

import type { PluginServer } from "../../protocol";
import { mountHost } from "../../test/mountHost";
import { urlVariablesMissing, VariableNames } from "./ServerAttention";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const server = (fields: Partial<PluginServer>): PluginServer => ({ name: "api", revision: 0, ...fields });

it("gives the variables of the URL that nothing gives a value yet, and none that only another place names or that have a value", () => {
  const named = [
    { name: "HOST", places: ["url" as const] },
    { name: "PATH_PART", places: ["args" as const, "url" as const] },
    { name: "KEY", places: ["headers" as const] },
    { name: "SET", places: ["url" as const] },
  ];
  expect(urlVariablesMissing(server({ named_variables: named, missing_variables: ["HOST", "KEY", "PATH_PART"] }))).toEqual(["HOST", "PATH_PART"]);
  expect(urlVariablesMissing(server({ named_variables: named }))).toEqual([]);
  expect(urlVariablesMissing(server({ missing_variables: ["HOST"] }))).toEqual([]);
});

it("names variables as references of their own", () => {
  const container = mountHost(<VariableNames names={["HOST", "KEY"]} />);
  expect([...container.querySelectorAll("[data-inline-reference]")].map((chip) => chip.textContent)).toEqual(["HOST", "KEY"]);
});
