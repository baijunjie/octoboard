// @vitest-environment jsdom
import { expect, it } from "vitest";

import { ComboBox, ComboBoxInputGroup, ComboBoxPopover, ComboBoxTrigger } from "./ComboBox";
import { Label } from "./Field";
import { fieldVariantSelector } from "./parts";
import { mount } from "./testSupport";
import { Input } from "./TextField";

it("names the variant class of one field control", () => {
  expect(fieldVariantSelector("primary", "searchField")).toBe(".search-field--primary");
  expect(fieldVariantSelector("secondary", "textarea")).toBe(".textarea--secondary");
});

it("names the variant class of every field control, and no other component's", () => {
  const selector = fieldVariantSelector("secondary");
  expect(selector.split(", ")).toEqual(
    expect.arrayContaining([".input--secondary", ".textarea--secondary", ".select--secondary", ".search-field--secondary", ".input-group--secondary"]),
  );
  expect(selector).not.toContain("button--");
});

it("finds a combo box's variant on its input, the one element of it that draws a variant class", () => {
  const { container } = mount(
    <ComboBox variant="secondary" inputValue="" onInputChange={() => {}} onPick={() => {}} items={[{ id: "one" }]}>
      <Label>Suggest</Label>
      <ComboBoxInputGroup>
        <Input aria-label="Suggest" />
        <ComboBoxTrigger label="Suggestions" />
      </ComboBoxInputGroup>
      <ComboBoxPopover>{null}</ComboBoxPopover>
    </ComboBox>,
  );
  expect([...container.innerHTML.matchAll(/[\w-]+--(?:primary|secondary)/g)].map((match) => match[0])).toEqual(["input--secondary"]);
  expect(container.querySelectorAll(fieldVariantSelector("secondary"))).toHaveLength(1);
  expect(container.querySelector(fieldVariantSelector("secondary", "input"))?.tagName).toBe("INPUT");
});
