import { Inbox, SearchX } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";

import { alertFailure } from "../../components/alerts/raiseError";
import { AFTER_FOCUS_MOVE_DELAY_MS, StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { FieldClearButton } from "../../components/controls/FieldClearButton";
import { ConfirmDialog } from "../../components/dialog/ConfirmDialog";
import { Dialog } from "../../components/dialog/Dialog";
import { useRefocusIfLost } from "../../components/dialog/dialogHooks";
import { useTrimmedField } from "../../components/form/useTrimmedField";
import { AgentIcon } from "../../components/icons/AgentIcon";
import { EmptyPanel } from "../../components/panel/EmptyPanel";
import { FadeOverflow } from "../../components/text/FadeOverflow";
import { InlineReference } from "../../i18n/InlineReference";
import { isolate } from "../../i18n/isolate";
import { Message, useT } from "../../i18n/react";
import { Button, SearchField } from "../../primitives";
import type { Session } from "../../protocol";
import { bindableOwners } from "../../sessions/order";
import { sessionAgentLabel, sessionDisplayTitle } from "../../sessions/sessionLabel";
import { isKnownSessionStatus } from "../../sessions/sessionStatus";
import { useAccountSwitchHeld, useDaemon, useDaemonStore, useHubSessions, useSession } from "../../store";

export function BindSessionDialog({ requested, onClose }: { requested: Session; onClose: () => void }): React.ReactElement | null {
  const t = useT();
  const { request } = useDaemon();
  const session = useSession(requested.id);
  const sessions = useHubSessions(requested.workspace_id);
  const switching = useAccountSwitchHeld(session);
  const providers = useDaemonStore((s) => s.providers);
  const accounts = useDaemonStore((s) => s.settings.accounts);
  const names = useDaemonStore((s) => s.settings.default_account_names);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const search = useTrimmedField(query, setQuery);
  const [selected, setSelected] = useState<string>();
  const [submitting, setSubmitting] = useState<Session>();
  const pending = useRef<Promise<void> | null>(null);
  // The store can publish the new binding before the request resolves.
  const closed = useRef(false);
  const close = () => {
    if (closed.current) return;
    closed.current = true;
    onClose();
  };
  const owners = session && !switching && session.status !== "starting" && isKnownSessionStatus(session.status) ? bindableOwners(sessions, session) : undefined;
  const owner = submitting ?? owners?.workspace.find((s) => s.id === selected) ?? owners?.project.find((s) => s.id === selected);
  const gone = !owners;
  useEffect(() => {
    if (gone) close();
    else if (selected !== undefined && !owner) setSelected(undefined);
  }, [gone, owner, selected]);
  useRefocusIfLost(() => input.current, [sessions, query]);
  if (!session || !owners) return null;

  const term = query.toLocaleLowerCase();
  const group = (heading: string, candidates: Session[]) => {
    const rows = candidates.map((candidate) => ({
      candidate, title: sessionDisplayTitle(t, candidate), agent: sessionAgentLabel(t, providers, candidate, accounts, names),
    })).filter(({ title, agent }) => [title, agent].some((value) => value.toLocaleLowerCase().includes(term)));
    if (!rows.length) return null;
    return (
      <section>
        <h3 className="px-2 pb-1 text-xs font-medium text-app-muted">{heading}</h3>
        {rows.map(({ candidate, title, agent }) => (
          <Button key={candidate.id} variant="ghost" className="h-auto w-full justify-start gap-2 rounded-lg px-2 py-1.5 font-normal"
            label={t("sidebar.session.bindOwnerName", { title: isolate(title), agent: isolate(agent) })} onPress={() => setSelected(candidate.id)}>
            <AgentIcon agent={candidate.agent} />
            <span className="min-w-0 flex-1 text-start">
              <FadeOverflow as="span" dir="auto" className="block" titleWhenClipped={title}>{title}</FadeOverflow>
              <FadeOverflow as="span" dir="auto" className="block text-xs text-app-muted" titleWhenClipped={agent}>{agent}</FadeOverflow>
            </span>
          </Button>
        ))}
      </section>
    );
  };
  const hubs = group(t("sidebar.session.bindHubSessions"), owners.workspace);
  const projects = group(t("sidebar.session.bindProjectSessions"), owners.project);
  const note = hubs || projects ? undefined : t(owners.workspace.length || owners.project.length ? "composer.mention.none" : "sidebar.session.bindNone");
  return (
    <>
      <Dialog title={t("dialog.bindSession.title")} onClose={close} footer={null}>
        <SearchField inputRef={input} autoFocus fullWidth variant="secondary" label={t("dialog.bindSession.search")} placeholder={t("common.search")} {...search} clearButton={<FieldClearButton />} />
        {hubs}
        {projects}
        {note && <EmptyPanel compact silent icon={term ? SearchX : Inbox} message={note} />}
        <StatusAnnouncer text={note} firstWriteDelayMs={AFTER_FOCUS_MOVE_DELAY_MS} />
      </Dialog>
      {owner && (
        <ConfirmDialog
          title={t("dialog.bindSession.title")}
          subject={<Message id="dialog.bindSession.subject" params={{
            title: <InlineReference dir="auto" wrap>{sessionDisplayTitle(t, session)}</InlineReference>,
            owner: <InlineReference dir="auto" wrap>{sessionDisplayTitle(t, owner)}</InlineReference>,
          }} />}
          message={t(owner.kind === "hub" ? "dialog.bindSession.hub" : "dialog.bindSession.project")}
          confirmLabel={t("dialog.bindSession.confirm")}
          errorTitle={t("sidebar.session.bindFailedTitle")}
          onCancel={() => setSelected(undefined)}
          onConfirm={() => {
            // A second submit can arrive before the dialog renders its busy state.
            if (pending.current) return pending.current;
            setSubmitting(owner);
            pending.current = request({ type: "bind_session", session: session.id, owner: owner.id })
              .then(close, alertFailure({ title: t("sidebar.session.bindFailedTitle"), session: session.id, keepTitle: true }))
              .finally(() => {
                pending.current = null;
                setSubmitting(undefined);
              });
            return pending.current;
          }}
        />
      )}
    </>
  );
}
