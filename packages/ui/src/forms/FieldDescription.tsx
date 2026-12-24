import React from "react";

import { Description, OutsideFieldParts } from "../primitives";
import { usePageForm } from "./PageFormContext";

/** A field's description as an agent wrote it, for a control that draws the `Description` around it itself. */
export function FieldDescriptionText({ text }: { text: string }): React.ReactElement {
  const { renderDescription } = usePageForm();
  // An image in it is pressed for itself, not for the field.
  return <OutsideFieldParts>{renderDescription(text)}</OutsideFieldParts>;
}

/** A field's description as an agent wrote it, which describes the field it sits in, or, given an `id`, whatever points
 * to it. */
export function FieldDescription({ id, text }: { id?: string; text: string }): React.ReactElement {
  return <Description block id={id}><FieldDescriptionText text={text} /></Description>;
}
