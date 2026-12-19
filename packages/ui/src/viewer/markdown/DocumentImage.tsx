import React, { useEffect, useState } from "react";

import { useT } from "../../i18n/react";
import { useDaemon } from "../../store";
import { RENDER_BUDGETS } from "../code/budgets";
import { bodyFromFileContent } from "../content";
import { readDocumentImage } from "./documentImageReads";
import { SpotNotice } from "../notices";
import { EmbeddedImagePreview, type EmbeddedImage } from "./EmbeddedImagePreview";
import { isDataImage, resolveProjectAddress } from "./projectAddress";

type Read = { path: string; url?: string; failed?: boolean; tooLarge?: boolean };

/**
 * An image the document names. A path that resolves to a project file is read, in the
 * window's lane for document images, never the viewer's slot, so it does not cancel the document's
 * own read; the read is let go of when the image goes, with its document or its path. The bytes
 * are shown as a `data:` URL the way a file opened as an image is, which does not run a script or
 * fetch anything further. HTTP(S) images load directly in the browser, with no referrer, and
 * never through the daemon. Other addresses stay their description and are never requested. With `dataOnly`
 * (an untrusted document) the only image drawn is one whose address is a `data:` one, and no project file is
 * read nor web address loaded.
 *
 * While the read is out, the description is what is shown, so there is no empty gap. A read that
 * fails, or a file that is not an image, says so once it has failed. One past the byte cap, or a
 * document past its count of images, stays the description.
 */
export function DocumentImage({
  src,
  alt,
  width,
  height,
  documentPath,
  project,
  overBudget,
  dataOnly = false,
  images,
  index,
}: {
  src?: string;
  alt?: string;
  width?: number | string;
  height?: number | string;
  documentPath: string;
  project?: string;
  overBudget: boolean;
  dataOnly?: boolean;
  /** The document's embedded images, which the preview dialog steps through, and this image's place among them. */
  images?: readonly EmbeddedImage[];
  index?: number;
}): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const address = resolveProjectAddress(documentPath, src);
  const path = !dataOnly && address.kind === "file" ? address.path : undefined;
  const remote = !dataOnly && address.kind === "external" && /^https?:/.test(address.href) ? address.href : undefined;
  const inline = dataOnly && isDataImage(src) ? src : undefined;
  const [read, setRead] = useState<Read>();
  const [failedRemote, setFailedRemote] = useState<string>();
  useEffect(() => {
    if (!project || !path || overBudget) return;
    let live = true;
    const reading = new AbortController();
    void readDocumentImage(request, project, path, reading.signal)
      .then((reply) => {
        if (!live || reply.path !== path) return;
        if (reply.file.size > RENDER_BUDGETS.documentImageBytes) {
          setRead({ path, tooLarge: true });
          return;
        }
        const body = bodyFromFileContent(path, reply.file);
        setRead(body.kind === "image" ? { path, url: body.url } : { path, failed: true });
      })
      .catch(() => {
        if (live) setRead({ path, failed: true });
      });
    return () => {
      live = false;
      reading.abort();
    };
  }, [project, path, overBudget, request]);

  const current = read?.path === path ? read : undefined;
  const remoteFailed = !!remote && failedRemote === remote;
  const url = !overBudget ? inline ?? current?.url ?? (remoteFailed ? undefined : remote) : undefined;
  if (url) {
    const image = (
      <img
        src={url}
        alt={alt ?? ""}
        width={width}
        height={height}
        referrerPolicy="no-referrer"
        loading="lazy"
        decoding="async"
        onError={() => remote ? setFailedRemote(remote) : current && setRead({ path: current.path, failed: true })}
        className="max-w-full h-auto"
      />
    );
    return inline ? <EmbeddedImagePreview key={inline} url={inline} alt={alt} images={images} index={index}>{image}</EmbeddedImagePreview> : image;
  }

  const description = alt ? <span>{alt}</span> : null;
  // The count is known as the document is drawn, so that notice is part of the content. A read
  // that fails, or a file that turns out larger than the cap, arrives later and is announced.
  if (overBudget) {
    return (
      <>
        {description}
        <SpotNotice>{t("viewer.markdown.imageLarge")}</SpotNotice>
      </>
    );
  }
  if (!remoteFailed && !current?.failed && !current?.tooLarge) return <>{description}</>;
  const sentence = current?.tooLarge ? t("viewer.markdown.imageTooLarge") : t("viewer.markdown.imageFailed");
  return (
    <>
      {description}
      <SpotNotice tone={current?.tooLarge ? "explained" : "failed"} speak>
        {sentence}
      </SpotNotice>
    </>
  );
}
