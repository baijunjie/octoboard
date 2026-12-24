import React from "react";

import { FadeOverflow } from "../components/text/FadeOverflow";
import { withoutMarks } from "../format/textMarkdown";
import type { QuestionImage } from "../protocol";
import { EmbeddedImagePreview } from "../viewer/markdown/EmbeddedImagePreview";
import { isDataImage } from "../viewer/markdown/projectAddress";

/** The images a question shows, a wrapping row of thumbnails. Each is the embedded-image trigger the Report panel's
 * Markdown uses (`EmbeddedImagePreview`): pressing it opens the image in the image dialog with the file viewer's zoom
 * and pan, and its previous / next buttons and Left / Right keys step through the question's embedded images. The
 * image's `description` is its accessible name and its caption. Only an embedded `data:` image is drawn, which carries its own bytes; any other address draws the description alone, and nothing is ever fetched. The row sits
 * inside a radio group, whose arrow keys move its choice wherever they are pressed, so they stop here. */
export function QuestionImages({ images: given }: { images: readonly QuestionImage[] }): React.ReactElement | null {
  if (given.length === 0) return null;
  // An accessible name, a tooltip and a caption cut to one line: the text without its marks.
  const images = given.map((image) => ({ ...image, description: withoutMarks(image.description) }));
  // Only an embedded image is drawn, so only those are in the dialog's sequence, in the question's order.
  const embedded = images.filter((image) => isDataImage(image.url)).map((image) => ({ url: image.url, alt: image.description, source: image.source }));
  return (
    <ul
      className="flex flex-wrap gap-3 py-1"
      onKeyDown={(event) => {
        if (event.key.startsWith("Arrow")) event.stopPropagation();
      }}
    >
      {images.map((image, index) => (
        <li key={index} className="flex w-40 min-w-0 flex-col items-start gap-1">
          {isDataImage(image.url) && (
            <EmbeddedImagePreview url={image.url} alt={image.description} images={embedded} index={images.slice(0, index).filter((earlier) => isDataImage(earlier.url)).length}>
              {/* Every tile is the same 4:3 box, the image contained in it, so a row of images lines up; the whole box is
                  the press target, and the dark gray ground (the same in both themes, as a picture's own backdrop) and the hairline make the letterboxing read as intended. */}
              <span className="block aspect-4/3 w-40 overflow-hidden rounded-md bg-neutral-800 ring-1 ring-inset ring-black/10 dark:ring-white/10">
                <img src={image.url} alt="" className="size-full object-contain" />
              </span>
            </EmbeddedImagePreview>
          )}
          {/* One line, faded where it is cut and, then, with the full text in a tooltip anchored on the caption's own box. */}
          {image.description !== "" && (
            <div className="w-full min-w-0">
              <FadeOverflow as="span" dir="auto" titleWhenClipped={image.description} className="block w-full text-xs text-app-muted">{image.description}</FadeOverflow>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
