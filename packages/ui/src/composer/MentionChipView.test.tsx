// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { sessionOf, snapshotState } from "../fixtures/builders";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import type { MentionChip } from "./draftSegments";
import { MentionChipView } from "./MentionChipView";

// What the chip hands the clipped-text rule is what is asserted: the rule's own look is tested with it.
vi.mock("../components/text/FadeOverflow", () => ({
  FadeOverflow: ({ title, children }: { title?: string; children: React.ReactNode }) => <span data-clip="" data-title={title}>{children}</span>,
}));

const chipOf = (mention: MentionChip["mention"], label: string, content: string): MentionChip => ({ kind: "mention", mention, label, content });

function show(chip: MentionChip, sessions = [sessionOf("s2", "c", "p", "Current title", "idle")]) {
  const daemon = testDaemon({ state: snapshotState({ sessions }) });
  const container = mountHost(<MentionChipView chip={chip} />, { daemon });
  const clipped = () => container.querySelector<HTMLElement>("[data-clip]")!;
  return { container, daemon, clipped, chip: () => container.querySelector<HTMLElement>("[data-mention]")! };
}

describe("a mention's chip", () => {
  it("is an accent chip drawn from the shared accent tints, its glyph in its text colour, set off by a margin", () => {
    const { chip } = show(chipOf("directory", "src", "src"));
    expect(chip().className).toMatch(/\bchip--accent\b/u);
    expect(chip().className).toContain("[--chip-bg:var(--tint-accent-bg)]");
    expect(chip().className).toContain("[--chip-fg:var(--tint-accent-fg)]");
    expect(chip().className).toMatch(/\bmx-0\.5\b/u);
    expect(chip().querySelector("svg")!.getAttribute("class")).not.toContain("text-app-muted");
  });

  it("shows a file by its name, with its full path in the tooltip", () => {
    const { chip, clipped } = show(chipOf("file", "app.ts", "src/deep/app.ts"));
    expect(chip().dataset.mention).toBe("file");
    expect(chip().querySelector("svg")!.closest("[data-marquee-scope]")).toBe(chip());
    expect(clipped().closest("[data-marquee-scope]")).toBe(chip());
    expect(clipped().textContent).toBe("app.ts");
    expect(clipped().dataset.title).toBe("src/deep/app.ts");
  });

  it("gives the tooltip of a path sent quoted without its quotes", () => {
    const { clipped } = show(chipOf("directory", "my docs", "'src/my docs'"));
    expect(clipped().textContent).toBe("my docs");
    expect(clipped().dataset.title).toBe("src/my docs");
  });

  it("shows a session by its title as it now reads, with the full title in the tooltip", () => {
    const { chip, clipped } = show(chipOf("session", "Old title", "s2"));
    expect(chip().dataset.mention).toBe("session");
    expect(clipped().textContent).toBe("Current title");
    expect(clipped().dataset.title).toBe("Current title");
  });

  it("follows a session's title as it changes", () => {
    const { daemon, clipped } = show(chipOf("session", "Old title", "s2"));
    act(() => daemon.store.setState({ sessions: new Map([["s2", sessionOf("s2", "c", "p", "Renamed", "idle")]]) }));
    expect(clipped().textContent).toBe("Renamed");
  });

  it("keeps the title it was picked with for a session no longer known", () => {
    const { clipped } = show(chipOf("session", "Old title", "gone"), []);
    expect(clipped().textContent).toBe("Old title");
    expect(clipped().dataset.title).toBe("Old title");
  });
});
