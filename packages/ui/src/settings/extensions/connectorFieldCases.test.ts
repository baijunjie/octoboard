import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { blankEntry, HEADER_NAME, entryProblem, isConnectorUrl, nameProblem, VARIABLE_NAME } from "./connectorDraft";

/** A case of `apps/daemon/testdata/connector_field_cases.json`, which the daemon's connector rules run too
 * (`apps/daemon/src/coordinator/extensions/connectors.rs`), as does the iOS app's connector editor
 * (`apps/ios/Packages/OctoboardKit/Tests/OctoboardClientTests/ConnectorFieldCasesTests.swift`). */
interface FieldCase {
  text: string;
  accepted: boolean;
}

const table = JSON.parse(
  readFileSync(new URL("../../../../../apps/daemon/testdata/connector_field_cases.json", pathToFileURL(`${import.meta.dirname}/`)), "utf8"),
) as { reserved: string; names: FieldCase[]; variable_names: FieldCase[]; header_names: FieldCase[]; urls: FieldCase[] };

const labelled = (cases: FieldCase[]) => cases.map((testCase) => [JSON.stringify(testCase.text), testCase] as const);

describe("the connector field rules shared with the daemon", () => {
  it("holds the reserved name the UI refuses", () => {
    expect(nameProblem(table.reserved)).toBe("nameReserved");
    expect(nameProblem(table.reserved.toUpperCase())).toBe("nameReserved");
  });

  it.each(labelled(table.names))("a connector's name %s", (_, { text, accepted }) => {
    expect(nameProblem(text) === undefined).toBe(accepted);
  });

  it.each(labelled(table.variable_names))("an environment variable's name %s", (_, { text, accepted }) => {
    expect(entryProblem([{ ...blankEntry(), name: text }], 0, VARIABLE_NAME) === undefined).toBe(accepted);
  });

  it.each(labelled(table.header_names))("a request header's name %s", (_, { text, accepted }) => {
    expect(entryProblem([{ ...blankEntry(), name: text }], 0, HEADER_NAME) === undefined).toBe(accepted);
  });

  it.each(labelled(table.urls))("a remote server's URL %s", (_, { text, accepted }) => {
    expect(isConnectorUrl(text)).toBe(accepted);
  });
});
