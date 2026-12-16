// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { sessionOf, snapshotState } from "../fixtures/builders";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import type { ShownSegment } from "./draftSegments";
import { SegmentsText } from "./SegmentsText";

describe("a message's segments shown read-only", () => {
  it("shows its text as it is and each mention, image and file as its chip, in order", () => {
    const segments: ShownSegment[] = [
      { kind: "text", text: "see " },
      { kind: "mention", mention: "file", label: "app.ts", content: "src/app.ts" },
      { kind: "text", text: " and " },
      { kind: "image", path: "/run/s/pasted/shot.png" },
      { kind: "text", text: " then " },
      { kind: "file", path: "/run/s/attachments/notes.md" },
      { kind: "text", text: " by " },
      { kind: "mention", mention: "session", label: "Old", content: "s2" },
    ];
    const daemon = testDaemon({ state: snapshotState({ sessions: [sessionOf("s2", "c", "p", "Fix the build", "idle")] }) });
    const container = mountHost(<p><SegmentsText segments={segments} /></p>, { daemon });
    expect(container.textContent).toBe("see app.ts and /run/s/pasted/shot.png then /run/s/attachments/notes.md by Fix the build");
    const chips = [...container.querySelectorAll<HTMLElement>("[data-mention], [data-attachment-chip]")];
    expect(chips.map((chip) => chip.dataset.mention ?? `attachment:${chip.dataset.attachmentChip}`)).toEqual(["file", "attachment:image", "attachment:file", "session"]);
  });

  it("shows no chip for text alone", () => {
    const container = mountHost(<p><SegmentsText segments={[{ kind: "text", text: "plain" }]} /></p>);
    expect(container.textContent).toBe("plain");
    expect(container.querySelector("[data-mention], [data-attachment-chip]")).toBeNull();
  });
});
