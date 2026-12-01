import { useState } from "react";

import type { PersistedPreference } from "../preferences/persistedPreference";

/**
 * Which of a file's two views is on screen, for a choice the header's toggle makes (a Markdown file's document or
 * source, an SVG's image or source): the user's last choice, kept in `preference`; or `atLine` when the file was
 * opened at a line, since only that view has lines, until the user chooses a view for this file. The choice is tied
 * to the file and the line it was asked for, so the same file opened at another line takes `atLine` again, without
 * the caller remounting what it draws. Choosing also stores the view in `preference`.
 */
export function useViewChoice<View>(
  preference: PersistedPreference<View>,
  resetKey: string,
  line: number | undefined,
  atLine: View,
): [View, (view: View) => void] {
  const preferred = preference.useValue();
  const askedFor = `${resetKey}\0${line}`;
  const [chosen, setChosen] = useState<{ askedFor: string; view: View }>();
  const view = chosen?.askedFor === askedFor ? chosen.view : line !== undefined ? atLine : preferred;
  const choose = (next: View) => {
    setChosen({ askedFor, view: next });
    preference.set(next);
  };
  return [view, choose];
}
