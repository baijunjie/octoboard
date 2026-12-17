import type { ComposerAttachment } from "./composerDrafts";

/**
 * Where a rich text draft is held, as far as the attachment pipeline (`attachments.ts`) needs of it: the session the
 * files are saved for, whether the draft still holds an attachment, and the changes it makes to the draft's attachments
 * and their tokens in its text. The composer's slot is a session's draft (`composerSlot`); the Questions panel's is one
 * written field of a question set.
 */
export interface DraftSlot {
  /** The session the files are saved for, and the failures are told for. */
  session: string;
  /** Whether the draft still holds the attachment `id`. */
  holds: (id: string) => boolean;
  /** Adds `attachments` to the draft, with no token in its text yet. */
  add: (attachments: readonly ComposerAttachment[]) => void;
  /** Adds `attachments` and places their tokens at the caret of the draft's editor where one is on screen, else at the
   * end of its text, one after another. */
  place: (attachments: readonly ComposerAttachment[]) => void;
  /** Changes the draft's attachments by `change`; the same draft where it leaves every list as it was. */
  change: (change: (list: readonly ComposerAttachment[]) => readonly ComposerAttachment[]) => void;
  /** Takes the attachments `ids` and their tokens out of the draft. */
  remove: (ids: ReadonlySet<string>) => void;
  /** Takes out those of the attachments `ids` that have no path yet (refused, cancelled or no longer wanted), with their
   * tokens. */
  removeWaiting: (ids: ReadonlySet<string>) => void;
}
