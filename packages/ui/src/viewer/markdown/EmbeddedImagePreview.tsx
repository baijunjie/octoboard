import { Expand } from "lucide-react";
import React, { useMemo, useRef, useState } from "react";

import { Dialog } from "../../components/dialog/Dialog";
import { useIsNarrow } from "../../components/hooks/breakpoint";
import { useT } from "../../i18n/react";
import { Button, useFocusVisibleProps } from "../../primitives";
import { ImageSurface } from "../image/ImageSurface";
import { useMarkBesideLink } from "./linkMarks";

/** Opens the embedded bytes themselves. A thumbnail that is already a link keeps that action and
 * gets a separate preview button beside the link, outside the anchor. */
export function EmbeddedImagePreview({ url, alt, children }: {
  url: string;
  alt?: string;
  children: React.ReactElement;
}): React.ReactElement {
  const t = useT();
  const name = alt?.trim() || t("composer.image");
  const linkedTrigger = useMemo(() => <PreviewButton url={url} name={name} />, [url, name]);
  const linked = useMarkBesideLink(linkedTrigger);
  return linked ? children : <PreviewButton url={url} name={name}>{children}</PreviewButton>;
}

function PreviewButton({ url, name, children }: {
  url: string;
  name: string;
  children?: React.ReactElement;
}): React.ReactElement {
  const t = useT();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const focus = useFocusVisibleProps();
  const showImage = t("viewer.image.showImage");
  function openImage(): void {
    // WebKit can leave pointer focus on the document. Give the dialog an opener to restore.
    trigger.current?.focus({ preventScroll: true });
    setOpen(true);
  }
  return (
    <>
      {children ? (
        <button type="button" ref={trigger} aria-haspopup="dialog" aria-label={name} {...focus}
          className="inline-grid min-h-6 min-w-6 max-w-full cursor-zoom-in place-items-center rounded-sm align-middle outline-none ui-keyboard-focus:ring-2 ui-keyboard-focus:ring-focus"
          onClick={openImage}
        >
          {children}
        </button>
      ) : (
        <Button iconOnly size="xs" variant="ghost" ref={trigger} label={showImage} tooltip={showImage} onPress={openImage}>
          <Expand className="size-4" />
        </Button>
      )}
      {open && <ImageDialog url={url} name={name} onClose={() => setOpen(false)} />}
    </>
  );
}

function ImageDialog({ url, name, onClose }: {
  url: string;
  name: string;
  onClose: () => void;
}): React.ReactElement {
  const narrow = useIsNarrow();
  return (
    <Dialog title={name} size="viewer" fullScreen={narrow} footer={null} onClose={onClose}>
      <ImageSurface url={url} name={name} />
    </Dialog>
  );
}
