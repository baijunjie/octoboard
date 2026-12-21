import { Expand, FileImage } from "lucide-react";
import React, { useMemo, useRef, useState } from "react";

import { RowIconGroup } from "../../components/controls/RowControls";
import { useHostPathsOrEmpty } from "../../components/hooks/useHostPaths";
import { PlainMarkedPath } from "../../components/text/MarkedPath";
import { basename, display } from "../../format/hostPath";
import type { ImageOrigin } from "../../protocol";
import { isLaunchableName } from "../../launchable";
import { Dialog } from "../../components/dialog/Dialog";
import { useIsNarrow } from "../../components/hooks/breakpoint";
import { StatusBadge } from "../../components/status/StatusBadge";
import { FadeOverflow } from "../../components/text/FadeOverflow";
import { formatFileSize } from "../../format/fileSize";
import { useCurrentLanguage, useT } from "../../i18n/react";
import { Button, useFocusVisibleProps } from "../../primitives";
import { CopyPathButton, DetailItem, HostPathButtons, useOpenInDefaultApplication, ViewerDetails } from "../headerParts";
import type { Size } from "../image/zoom";
import { ImageSurface } from "../image/ImageSurface";
import { NavigationPager } from "../NavigationPager";
import { useNavigationFocus } from "../useNavigationFocus";
import { useMarkBesideLink } from "./linkMarks";

/** An image the dialog can show, with the text that names it. */
export interface EmbeddedImage {
  url: string;
  alt?: string;
  source?: ImageOrigin;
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
      resetKey={String(index)}
      fullScreen={narrow}
      headerLeading={navigation && (
        <NavigationPager navigation={navigation} previousLabel={t("viewer.image.previous")} nextLabel={t("viewer.image.next")} previousRef={previousRef} nextRef={nextRef} focusNavigation={focusNavigation} blurNavigation={blurNavigation} />
      )}
      footer={null}
      onClose={onClose}
    >
      {/* Keyed by the image, so zoom, pan and a decode failure start over as they do for each file in the file viewer. */}
      <Snapshot key={index} url={shownUrl} name={shownName} source={current?.source} />
    </Dialog>
  );
}

function SourceActions({ source, shownPath }: { source: ImageOrigin; shownPath: string }): React.ReactElement {
  const openDefault = useOpenInDefaultApplication({ linkHost: source });
  const { style } = useHostPathsOrEmpty();
  const launchable = source.launchable || isLaunchableName(basename(source.path, style), style === "windows");
  return (
    <RowIconGroup className="ms-auto -mt-0.5 h-8">
      <CopyPathButton text={shownPath} />
      <HostPathButtons linkHost={source} launchable={launchable} openDefault={openDefault} />
    </RowIconGroup>
  );
}

function Snapshot({ url, name, source }: { url: string; name: string; source?: ImageOrigin }): React.ReactElement {
  const paths = useHostPathsOrEmpty();
  const shownPath = source && display(source.path, paths);
  const language = useCurrentLanguage();
  const [size, setSize] = useState<Size>();
  const { format, bytes } = useMemo(() => snapshotDetails(url), [url]);
  return (
    <>
      <ViewerDetails>
        <div className="flex min-w-0 flex-wrap items-end gap-x-4">
          {shownPath && (
            <DetailItem className="my-1.5 min-w-0 max-tablet:basis-full">
              <PlainMarkedPath path={shownPath} icon={FileImage} />
            </DetailItem>
          )}
          <div className="flex min-w-0 flex-auto flex-wrap items-center gap-x-4 py-1.5">
            <DetailItem>
              {!source && <FileImage className="size-3.5 shrink-0" />}
              <FadeOverflow as="span" dir="ltr" className="min-w-0" titleWhenClipped={format}>{format}</FadeOverflow>
            </DetailItem>
            {size && <DetailItem><bdi dir="ltr">{size.width} × {size.height}</bdi></DetailItem>}
            {bytes !== undefined && <DetailItem><StatusBadge separated={false}>{formatFileSize(language, bytes)}</StatusBadge></DetailItem>}
          </div>
          {source && shownPath && <SourceActions source={source} shownPath={shownPath} />}
        </div>
      </ViewerDetails>
      <ImageSurface url={url} name={name} onNaturalSize={setSize} />
    </>
  );
}

function snapshotDetails(url: string) {
  const comma = url.indexOf(",");
  const format = /^data:image\/([a-z0-9.+-]+)/i.exec(url)?.[1].replace(/\+xml$/i, "").toUpperCase();
  if (comma < 0) return { format };
  const data = url.slice(comma + 1).split("#", 1)[0];
  if (!/;base64$/i.test(url.slice(0, comma))) {
    // Each percent escape represents one byte, including bytes that are not valid UTF-8.
    return { format, bytes: new TextEncoder().encode(data.replace(/%[0-9a-f]{2}/gi, "_")).length };
  }
  // Count the payload without allocating another decoded copy of a large attachment.
  const encoded = data.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))).replace(/[\t\n\f\r ]/g, "");
  const digits = encoded.replace(/={1,2}$/, "");
  if (/[^a-z0-9+/]/i.test(digits) || digits.length % 4 === 1 || (digits.length !== encoded.length && encoded.length % 4 !== 0)) return { format };
  return { format, bytes: Math.floor(digits.length * 3 / 4) };
}
