import { Image } from "lucide-react";
import React from "react";

import { FileTypeIcon } from "../components/icons/FileTypeIcon";
import { useHostPathsOrEmpty } from "../components/hooks/useHostPaths";
import { FadeOverflow } from "../components/text/FadeOverflow";
import { display } from "../format/hostPath";
import { isolate } from "../i18n/isolate";
import { useT } from "../i18n/react";
import { Chip, Spinner } from "../primitives";

/** The editor, queue and history show the host path once saved, keeping the file name in view when clipped. */
export function AttachmentChipView({ name, image, path, onOpen }: { name: string; image: boolean; path?: string; onOpen?: () => void }): React.ReactElement {
  const t = useT();
  const hostPaths = useHostPathsOrEmpty();
  const label = path === undefined ? name : display(path, hostPaths);
  const opens = onOpen !== undefined && path !== undefined;
  return (
    <Chip
      size="sm"
      color="accent"
      data-marquee-scope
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
      <FadeOverflow as="span" dir={path === undefined ? "auto" : "ltr"} clip={path === undefined ? "end" : "start"} title={label} className="block min-w-0">{label}</FadeOverflow>
    </Chip>
  );
}
