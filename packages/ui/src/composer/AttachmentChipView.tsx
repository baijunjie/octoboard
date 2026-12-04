import { Image } from "lucide-react";
import React from "react";

import { FileTypeIcon } from "../components/icons/FileTypeIcon";
import { useHostPathsOrEmpty } from "../components/hooks/useHostPaths";
import { FadeOverflow } from "../components/text/FadeOverflow";
import { display } from "../format/hostPath";
import { isolate } from "../i18n/isolate";
import { useT } from "../i18n/react";
import { Chip, Spinner } from "../primitives";

/**
 * An image or a file placed in a message, shown as a chip where it stands among the text, in the composer's editor, a
 * queued message and the history: its glyph (a spinner while it is still being sent to the daemon) and its name, at a
 * capped width, clipped by `FadeOverflow`, whose tooltip gives its path as the window shows the daemon's paths
 * (`display`). In the accent, as a mention's chip is
 * (`MentionChipView`), its glyph and spinner in the chip's text colour. With `onOpen`, a press opens it in the file
 * viewer.
 */
export function AttachmentChipView({ name, image, path, onOpen }: { name: string; image: boolean; path?: string; onOpen?: () => void }): React.ReactElement {
  const t = useT();
  const hostPaths = useHostPathsOrEmpty();
  const opens = onOpen !== undefined && path !== undefined;
  return (
    <Chip
      size="sm"
      color="accent"
      data-attachment-chip={image ? "image" : "file"}
      className={`mx-0.5 inline-flex max-w-48 items-center gap-1 align-middle [--chip-bg:var(--tint-accent-bg)] [--chip-fg:var(--tint-accent-fg)] ${opens ? "cursor-pointer" : ""}`}
      onClick={opens ? (event: React.MouseEvent) => {
        event.preventDefault();
        onOpen();
      } : undefined}
    >
      {path === undefined ? (
        <Spinner size="xs" color="current" label={t("composer.attaching", { name: isolate(name) })} />
      ) : image ? (
        <Image className="size-3.5 shrink-0" />
      ) : (
        <FileTypeIcon path={name} className="size-3.5 shrink-0" />
      )}
      {/* A file name and its path read left to right once it is held, as a mention of a file does (`MentionChipView`), so
          the path tooltip is laid out left to right in a right-to-left window too. */}
      <FadeOverflow as="span" dir={path === undefined ? "auto" : "ltr"} title={path === undefined ? name : display(path, hostPaths)} className="block min-w-0">{name}</FadeOverflow>
    </Chip>
  );
}
