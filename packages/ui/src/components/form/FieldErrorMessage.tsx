import React from "react";

import { CodeToneContext } from "../../i18n/codeTone";
import { FieldError } from "../../primitives";

/** The message under a field that says what is wrong with it, for a field to hold: `children` is the message
 * while the field is invalid and nothing otherwise, and `FieldError` renders nothing while the field is valid. The alert
 * is on an element of its own because react-aria drops a `role` given to the error itself: the message appears on a
 * submit that gives the user no other feedback, so it has to be announced as a dialog-wide failure is. The error is
 * danger-toned text, so a literal inside it is too, as in a danger alert. With an `id`, a field that is not drawn by
 * the browser's own control names the message as its description. */
export function FieldErrorMessage({ id, children }: { id?: string; children: React.ReactNode }): React.ReactElement {
  return (
    <FieldError>
      <CodeToneContext.Provider value="danger">
        <span role="alert" {...(id !== undefined && { id })}>{children}</span>
      </CodeToneContext.Provider>
    </FieldError>
  );
}

/** Whether `errorMessage`, the prop a field takes for what is wrong with it, says anything: a field is invalid while
 * it does. */
export function hasErrorMessage(errorMessage: React.ReactNode): boolean {
  return errorMessage !== undefined && errorMessage !== null && errorMessage !== false && errorMessage !== "";
}
