// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { snapshotState } from "../fixtures/builders";
import { isolate } from "../i18n/isolate";
import { t } from "../i18n/language";
import { click } from "../test/dom";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { AttachmentChipView } from "./AttachmentChipView";

// What the chip hands the clipped-text rule is what is asserted: the rule's own look is tested with it.
vi.mock("../components/text/FadeOverflow", () => ({
  FadeOverflow: ({ title, dir, children }: { title?: string; dir?: string; children: React.ReactNode }) => <span data-clip="" data-title={title} data-dir={dir}>{children}</span>,
}));

function show(props: Parameters<typeof AttachmentChipView>[0]) {
  const container = mountHost(<AttachmentChipView {...props} />);
  return { container, chip: () => container.querySelector<HTMLElement>("[data-attachment-chip]")!, clipped: () => container.querySelector<HTMLElement>("[data-clip]")! };
}

describe("an attachment's chip", () => {
  it("shows a spinner named for the attachment while it is still being sent, with its name for the tooltip", () => {
    const { container, clipped } = show({ name: "shot.png", image: true });
    expect(container.querySelector(`[aria-label="${t("composer.attaching", { name: isolate("shot.png") })}"]`)).not.toBeNull();
    expect(clipped().textContent).toBe("shot.png");
    expect(clipped().dataset.title).toBe("shot.png");
  });

  it("shows its glyph, not the spinner, once it has its path, the path in the tooltip", () => {
    const { container, chip, clipped } = show({ name: "shot.png", image: true, path: "/run/s/pasted/shot.png" });
    expect(chip().dataset.attachmentChip).toBe("image");
    expect(container.querySelector(`[aria-label="${t("composer.attaching", { name: isolate("shot.png") })}"]`)).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
    expect(clipped().dataset.title).toBe("/run/s/pasted/shot.png");
  });

  it("gives its path in the tooltip as the window shows the daemon's paths, the home directory as ~", () => {
    const daemon = testDaemon({ state: snapshotState({ homeDir: "/Users/dev" }) });
    const container = mountHost(<AttachmentChipView name="shot.png" image path="/Users/dev/.octoboard/run/s/pasted/shot.png" />, { daemon });
    expect(container.querySelector<HTMLElement>("[data-clip]")!.dataset.title).toBe("~/.octoboard/run/s/pasted/shot.png");
  });

  it("takes a mention chip's accent look and margin, its glyph and spinner in the chip's text colour", () => {
    const { container, chip } = show({ name: "notes.md", image: false, path: "/run/notes.md" });
    expect(chip().className).toMatch(/\bchip--accent\b/u);
    expect(chip().className).toContain("[--chip-bg:var(--tint-accent-bg)]");
    expect(chip().className).toContain("[--chip-fg:var(--tint-accent-fg)]");
    expect(chip().className).toMatch(/\bmx-0\.5\b/u);
    expect(container.querySelector("svg")!.getAttribute("class")).not.toContain("text-app-muted");
    const sending = show({ name: "shot.png", image: true }).container.querySelector(`[aria-label="${t("composer.attaching", { name: isolate("shot.png") })}"]`)!;
    expect(sending.getAttribute("class")).not.toContain("text-app-muted");
  });

  // An `ltr` label draws its plain-text tooltip left to right too (`FadeOverflow`), so the path is not scrambled in a
  // right-to-left window.
  it("reads its name and path left to right once it has its path, as a file mention does, and its name by its own text before", () => {
    expect(show({ name: "تقرير.pdf", image: false, path: "/run/تقرير.pdf" }).clipped().dataset.dir).toBe("ltr");
    expect(show({ name: "تقرير.pdf", image: false }).clipped().dataset.dir).toBe("auto");
  });

  it("marks a file apart from an image", () => {
    expect(show({ name: "notes.md", image: false, path: "/run/notes.md" }).chip().dataset.attachmentChip).toBe("file");
  });

  it("opens when pressed, once it has its path and is given a way to open", async () => {
    const onOpen = vi.fn();
    const { chip } = show({ name: "a.txt", image: false, path: "/run/a.txt", onOpen });
    expect(chip().className).toContain("cursor-pointer");
    await click(chip());
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("opens nothing while its file is still being sent", async () => {
    const onOpen = vi.fn();
    const { chip } = show({ name: "a.txt", image: false, onOpen });
    expect(chip().className).not.toContain("cursor-pointer");
    await click(chip());
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("is not pressable where it is given no way to open", () => {
    expect(show({ name: "a.txt", image: false, path: "/run/a.txt" }).chip().className).not.toContain("cursor-pointer");
  });
});
