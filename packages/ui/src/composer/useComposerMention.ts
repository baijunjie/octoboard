import { useId, useState, type RefObject } from "react";

import { useLatest, useStableHandler } from "../components/hooks/useLatest";
import { isImeKey } from "../input/imeKey";
import type { Session, SkillMention } from "../protocol";
import type { ComposerEditorHandle } from "./editor/ComposerEditor";
import { useMentionOptions, type MentionOption, type MentionSource } from "./MentionPicker";
import { applyMention, mentionAt, skillMentionAt, type MentionToken } from "./mentions";

/** Where `token`'s `@` (or skill prefix) is, and what follows it; none for no mention. Kept outside the hook, whose
 * compiler cannot lower optional chaining in a logical test. */
const startOf = (token: MentionToken | undefined): number | undefined => token?.start;
const queryOf = (token: MentionToken | undefined): string | undefined => token?.query;

/** The skill prefix of `token`; none for no mention or an `@` mention. */
const prefixOf = (token: MentionToken | undefined): string | undefined => token?.skillPrefix;

/** Whether two mentions (or none) are the same. */
function sameMention(a: MentionToken | undefined, b: MentionToken | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.start === b.start && a.end === b.end && a.query === b.query && a.skillPrefix === b.skillPrefix;
}

export interface ComposerMention {
  /** Whether the picker shows: a mention (`@` or skill) is being typed, Escape has not closed it, and nothing is being
   * sent. */
  pickerOpen: boolean;
  /** The id the picker's list takes, which the editor names while the picker shows. */
  listId: string;
  options: readonly MentionOption[];
  /** What stands behind the options, which sets the picker's notes: the skills' state for a skill mention, the files'
   * for an `@` mention. */
  source: MentionSource;
  /** The option the keys or the pointer have moved to. */
  activeIndex: number;
  setActive: (index: number) => void;
  /** Reads the mention at the caret again: called as the editor's text or selection changes, or focus comes or goes. */
  sync: () => void;
  /** Takes a key pressed in the field while the picker shows: the arrow keys move through its options, Enter and Tab
   * pick the one moved to, Escape closes it; a key an input method is composing with is the method's. Returns whether
   * it took the key, which the caller then keeps from doing anything else. Stable, for a listener set up once. */
  onKey: (event: KeyboardEvent) => boolean;
  /** Puts the option at `index` in place of the mention being typed: a directory keeps the picker open on its entries,
   * anything else closes it. Stable. */
  pick: (index: number) => void;
  /** Forgets the mention, as focus leaves the field. Stable. */
  close: () => void;
}

/**
 * The mention being typed in `session`'s composer and its picker: the `@` mention, or the agent's skill mention where it
 * names skills (`skillMention`), at the caret of the editor behind `fieldRef`, the one Escape closed (by where its `@` or
 * prefix is, until another is begun), the options offered for it and the one moved to. A picked option goes through
 * `apply`, with the text as it then reads and where the caret goes.
 */
export function useComposerMention({ session, skillMention, fieldRef, sending, apply }: {
  session: Session;
  /** How the session's agent names a skill; none for an agent with no skills to offer. */
  skillMention: SkillMention | undefined;
  fieldRef: RefObject<ComposerEditorHandle | null>;
  sending: boolean;
  apply: (text: string, caret: number) => void;
}): ComposerMention {
  const [mention, setMention] = useState<MentionToken>();
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [activeOption, setActiveOption] = useState(0);
  const pickerOpen = mention !== undefined && mention.start !== dismissed && !sending;
  const { options, source } = useMentionOptions(session, mention, pickerOpen);
  const activeIndex = Math.min(activeOption, Math.max(0, options.length - 1));
  const listId = useId();
  const latest = useLatest({ mention, pickerOpen, options, activeIndex });

  const pick = useStableHandler((index: number) => {
    const { options: offered, mention: token } = latest.current;
    const option = offered[index];
    const field = fieldRef.current;
    if (!option || !token || !field) return;
    const applied = applyMention(field.value(), token, option.inserted);
    apply(applied.text, applied.caret);
    // A directory picked goes on as the mention of its entries; anything else ends the mention.
    const next = option.inserted.endsWith("/") ? mentionAt(applied.text, applied.caret) : undefined;
    setMention(next);
    setActiveOption(0);
  });

  const sync = () => {
    const field = fieldRef.current;
    if (!field) return;
    const { from: caret, to } = field.selection();
    const text = field.value();
    const typing = field.hasFocus() && caret === to;
    const next = typing ? ((skillMention && skillMentionAt(text, caret, skillMention)) || mentionAt(text, caret)) : undefined;
    const current = latest.current.mention;
    if (queryOf(next) !== queryOf(current)) setActiveOption(0);
    if (!sameMention(next, current)) setMention(next);
    // A picker Escape closed stays closed only while its mention is being typed.
    if (startOf(next) !== startOf(current) || prefixOf(next) !== prefixOf(current)) setDismissed(null);
  };

  const onKey = useStableHandler((event: KeyboardEvent): boolean => {
    const { pickerOpen: open, options: offered, activeIndex: index, mention: token } = latest.current;
    if (!open || !token || isImeKey(event) || event.altKey || event.ctrlKey || event.metaKey) return false;
    const count = offered.length;
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && count > 0) {
      setActiveOption((index + (event.key === "ArrowDown" ? 1 : count - 1)) % count);
      return true;
    }
    if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey && count > 0) {
      pick(index);
      return true;
    }
    if (event.key === "Escape") {
      event.stopPropagation();
      setDismissed(token.start);
      return true;
    }
    return false;
  });

  const close = useStableHandler(() => setMention(undefined));

  return { pickerOpen, listId, options, source, activeIndex, setActive: setActiveOption, sync: useStableHandler(sync), onKey, pick, close };
}
