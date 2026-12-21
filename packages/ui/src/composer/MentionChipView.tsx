import { Folder, MessageSquare } from "lucide-react";
import React from "react";

import { FileTypeIcon } from "../components/icons/FileTypeIcon";
import { FadeOverflow } from "../components/text/FadeOverflow";
import { useT } from "../i18n/react";
import { Chip } from "../primitives";
import { sessionChoiceTitle } from "../sessions/sessionLabel";
import { useDaemonStoreOrEmpty } from "../store";
import { unquotedPath } from "../terminal/pastedPath";
import type { MentionChip } from "./draftSegments";

/**
 * A mention shown as a chip, in the composer's editor, a queued message and the history: its glyph and its short name
 * (a file's or directory's name; a session's title as it now reads, or as it read when picked for a session no longer
 * known), at a capped width, clipped by `FadeOverflow`, whose tooltip always gives the full text (the path; the
 * session's full title), since the chip shows less than it stands for.
 */
export function MentionChipView({ chip }: { chip: MentionChip }): React.ReactElement {
  const t = useT();
  const session = useDaemonStoreOrEmpty((state) => (chip.mention === "session" ? state.sessions.get(chip.content) : undefined));
  const label = session ? sessionChoiceTitle(t, session) : chip.label;
  const path = chip.mention === "session" ? undefined : unquotedPath(chip.content);
  return (
    // In the accent, drawn from the shared tints as an accent `InlineReference` is, and set 2px off what stands beside it.
    <Chip size="sm" color="accent" data-marquee-scope data-mention={chip.mention} className="mx-0.5 inline-flex max-w-48 items-center gap-1 align-middle [--chip-bg:var(--tint-accent-bg)] [--chip-fg:var(--tint-accent-fg)]">
      {chip.mention === "session" ? (
        <MessageSquare className="size-3.5 shrink-0" />
      ) : chip.mention === "directory" ? (
        <Folder className="size-3.5 shrink-0" />
      ) : (
        <FileTypeIcon path={chip.label} className="size-3.5 shrink-0" />
      )}
      <FadeOverflow as="span" dir={path === undefined ? "auto" : "ltr"} title={path ?? label} className="block min-w-0">{label}</FadeOverflow>
    </Chip>
  );
}
