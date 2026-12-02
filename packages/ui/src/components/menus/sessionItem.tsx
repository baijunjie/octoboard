import { isolate } from "../../i18n/isolate";
import type { Translate } from "../../i18n/catalog";
import type { Session } from "../../protocol";
import { sessionChoiceTitle, sessionDisplayTitle } from "../../sessions/sessionLabel";
import { AgentIcon } from "../icons/AgentIcon";
import { FadeOverflow } from "../text/FadeOverflow";
import type { ActionMenuItem } from "./menuEntries";

/** A menu item naming `session` by its title, which fades where it is clipped, with its agent's mark. */
export function sessionItem(t: Translate, session: Session, onClick: () => void): ActionMenuItem {
  return {
    label: sessionChoiceTitle(t, session),
    content: <FadeOverflow as="span" dir="auto" className="block" titleWhenClipped={sessionDisplayTitle(t, session)}>{sessionDisplayTitle(t, session)}</FadeOverflow>,
    icon: <AgentIcon agent={session.agent} />,
    onClick,
  };
}

/** `sessionItem` named for assistive technology by the title, then the agent with its account (`agent`), which tells
 * apart two sessions sharing a title, as the agent's mark does only to the eye. */
export function sessionChoiceItem(t: Translate, session: Session, agent: string, onClick: () => void): ActionMenuItem {
  return {
    ...sessionItem(t, session, onClick),
    ariaLabel: t("sidebar.session.bindOwnerName", { title: isolate(sessionDisplayTitle(t, session)), agent: isolate(agent) }),
  };
}
