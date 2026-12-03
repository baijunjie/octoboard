// @vitest-environment jsdom
import { expect, it } from "vitest";

import { mountHost } from "../../test/mountHost";
import { ListGroup, ListItem } from "./ListGroup";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("heads a group of rows with its title and how many it holds, and names the list by that heading", () => {
  const container = mountHost(
    <ListGroup title="Built in" count={2} motionKey="built-in">
      <ListItem motionKey="a">First</ListItem>
      <ListItem motionKey="b">Second</ListItem>
    </ListGroup>,
  );
  const heading = container.querySelector("h3")!;
  expect(heading.textContent).toBe("Built in2");
  const list = container.querySelector('[role="list"]')!;
  expect(list.getAttribute("aria-labelledby")).toBe(heading.id);
  expect(container.querySelector("section")!.getAttribute("aria-labelledby")).toBe(heading.id);
  expect([...list.querySelectorAll('[role="listitem"]')].map((row) => row.textContent)).toEqual(["First", "Second"]);
});

it("keeps a group of no rows as a list of none", () => {
  const container = mountHost(<ListGroup title="Imported" count={0} motionKey="imported">{null}</ListGroup>);
  expect(container.querySelector('[role="list"]')).not.toBeNull();
  expect(container.querySelector("h3")!.textContent).toBe("Imported0");
});
