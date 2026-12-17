import React, { useState } from "react";

import { ChangeAnnouncer } from "../components/announce/ChangeAnnouncer";
import { useT } from "../i18n/react";
import { useAnswersSent } from "./answersSent";

/**
 * Speaks what happens to the selected session's questions, for as long as the window lives, whether or not the Questions
 * panel is shown (it is mounted with the window's layout, outside the panel). `session` and `set` are the selected
 * session and the id of its pending set. A set that arrives while the session is selected is announced as the agent
 * asking, and a set whose id changes to another as the questions being replaced; selecting a session that already has a
 * set says nothing, as the composer says a wait only when it begins. Each is spoken once the window is attended, after the
 * focus move the arrival may cause (`ChangeAnnouncer`). The answers being sent is said from the request's outcome
 * (`noteAnswersSent`), since the panel is gone by then.
 */
export function QuestionsAnnouncer({ session, set }: { session: string | undefined; set: string | undefined }): React.ReactElement {
  const t = useT();
  const sent = useAnswersSent();
  const [baseline] = useState(sent);
  const [seen, setSeen] = useState({ session, set });
  const [heard, setHeard] = useState<{ count: number; text: "asked" | "replaced" }>({ count: 0, text: "asked" });
  if (seen.session !== session || seen.set !== set) {
    setSeen({ session, set });
    if (seen.session === session && set !== undefined) {
      setHeard({ count: heard.count + 1, text: seen.set === undefined ? "asked" : "replaced" });
    }
  }
  return (
    <>
      <ChangeAnnouncer count={heard.count} text={heard.text === "asked" ? t("questions.asked") : t("questions.replaced")} />
      <ChangeAnnouncer count={sent - baseline} text={t("questions.answersSent")} />
    </>
  );
}
