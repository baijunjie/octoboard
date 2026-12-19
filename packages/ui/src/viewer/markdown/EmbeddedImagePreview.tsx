import { Expand } from "lucide-react";
import React, { useMemo, useRef, useState } from "react";

import { Dialog } from "../../components/dialog/Dialog";
import { useIsNarrow } from "../../components/hooks/breakpoint";
import { useT } from "../../i18n/react";
import { Button, useFocusVisibleProps } from "../../primitives";
import { ImageSurface } from "../image/ImageSurface";
import { NavigationPager } from "../NavigationPager";
import { useNavigationFocus } from "../useNavigationFocus";
import { useMarkBesideLink } from "./linkMarks";

/** An image the dialog can show, with the text that names it. */
export interface EmbeddedImage {
  url: string;
  alt?: string;
}

/** What an image is called: its description, or the generic name when it has none. */
function imageName(alt: string | undefined, generic: string): string {
  return alt?.trim() || generic;
}

/** Opens the embedded bytes themselves. A thumbnail that is already a link keeps that action and
 * gets a separate preview button beside the link, outside the anchor. With `images` (the list this
 * image is one of) and `index` (its place in it), the dialog moves between the images the way the
 * file viewer moves between files; `url` and `alt` stay the image this trigger draws. */
export function EmbeddedImagePreview({ url, alt, images, index, children }: {
  url: string;
  alt?: string;
  images?: readonly EmbeddedImage[];
  index?: number;
  children: React.ReactElement;
}): React.ReactElement {
  const t = useT();
  const name = imageName(alt, t("composer.image"));
  const linkedTrigger = useMemo(() => <PreviewButton url={url} name={name} images={images} index={index} />, [url, name, images, index]);
  const linked = useMarkBesideLink(linkedTrigger);
  return linked ? children : <PreviewButton url={url} name={name} images={images} index={index}>{children}</PreviewButton>;
}

function PreviewButton({ url, name, images, index, children }: {
  url: string;
  name: string;
  images?: readonly EmbeddedImage[];
  index?: number;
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
      {open && <ImageDialog url={url} name={name} images={images} index={index} onClose={() => setOpen(false)} />}
    </>
  );
}

function ImageDialog({ url, name, images, index: start = 0, onClose }: {
  url: string;
  name: string;
  images?: readonly EmbeddedImage[];
  index?: number;
  onClose: () => void;
}): React.ReactElement {
  const t = useT();
  const narrow = useIsNarrow();
  const [index, setIndex] = useState(start);
  const current = images?.[index];
  const shownUrl = current?.url ?? url;
  const shownName = current ? imageName(current.alt, t("composer.image")) : name;
  // A missing end disables its button and its key, as in the file viewer; nothing wraps around.
  const navigation = images && images.length > 1
    ? {
      onPrevious: index > 0 ? () => setIndex(index - 1) : undefined,
      onNext: index < images.length - 1 ? () => setIndex(index + 1) : undefined,
    }
    : undefined;
  const { previousRef, nextRef, headerRef, focusNavigation, blurNavigation } = useNavigationFocus({ navigation, subjectKey: String(index) });
  return (
    <Dialog
      title={<span ref={headerRef}>{shownName}</span>}
      size="viewer"
      fullScreen={narrow}
      headerLeading={navigation && (
        <NavigationPager navigation={navigation} previousLabel={t("viewer.image.previous")} nextLabel={t("viewer.image.next")} previousRef={previousRef} nextRef={nextRef} focusNavigation={focusNavigation} blurNavigation={blurNavigation} />
      )}
      footer={null}
      onClose={onClose}
    >
      {/* Keyed by the image, so zoom, pan and a decode failure start over as they do for each file in the file viewer. */}
      <ImageSurface key={index} url={shownUrl} name={shownName} />
    </Dialog>
  );
}
