// What the fixture daemon answers for the sessions: opening, resuming, archiving and deleting them, handing one off,
// switching its account or model, and the small changes to one (pin, lock, colour, title).
import { applyCompatibility } from "../agents/launchCompatibility";
import { walkComponents } from "../report/page/formModel";
import { sameValue } from "../values/sameValue";
import { isAgentAdded, isAgentUnavailable, projectSessionAgent } from "../agents/agents";
import { servedLabel } from "./fixtureProviders";
import { type Agent, type ConsoleSessionColour, type Session, type SessionRecordPresence, type StandingNotice, type SubmittedValue } from "../protocol";
import { CONSOLE_SESSION_COLOURS } from "../sessions/sessionColours";
import { sessionTitleParts } from "../sessions/sessionLabel";
import { sessionIsBusy, sessionStopsAHandoff } from "../sessions/sessionStatus";
import { applyDaemonEvent } from "../store";
import type { AccountGuards } from "./fixtureAccounts";
import type { ProcessLedger } from "./fixtureProcesses";
import { withStatus } from "./builders";
import { IMAGES } from "./viewerImages";
import { HOME, neverReplied, type FixtureContext, type Handler, type Handlers } from "./fixtureContext";

/** How long a tree's top process must have run before an archive's inspection lists it: what started a moment ago is
 * a command still finishing (the daemon's `ASK_AFTER`, repeated here as the fixture stands on the daemon's side). */
const PROCESS_ASK_AFTER_MS = 30_000;

/** The refusal to open a session, or hand one off, on an agent the user has not added. */
const agentNotAdded = (agent: Agent) => ({
  code: "agent_not_added",
  params: { agent: servedLabel(agent) },
  message: `${servedLabel(agent)} is not added. Add it in Settings → Agent accounts to open a session with it.`,
});

/** The replies about sessions. */
export function createSessionReplies({ scenario, store, fail, refuseLocked, savedFiles }: FixtureContext, guards: AccountGuards, ledger: ProcessLedger): Handlers {
  const { launchAccount, refuseIfSharingChanges, refuseIfDisabled, refuseIfNotSignedIn, signInUnconfirmed } = guards;
  const { treesOfSession, oldestFirst, keepTrees, refuseUnkeepable, unprobed, endSessions } = ledger;
  let openedSessionCount = 0;
  let pastedImageCount = 0;
  // The names the open attachment uploads were started with, for the path their save answers.
  const attachmentUploads = new Map<string, string>();
  let startedAttachmentUploads = 0;
  // The parts of each upload asked for so far, for a scenario that holds an upload part-way (`attachmentUpload`).
  const partsAnswered = new Map<string, number>();
  // The daemon remembers its ordinal counter independently of session history. Seed it from
  // fixture ordinals once, so renaming or deleting a session never reuses an ordinal.
  const initial = store.getState();
  const nextConsoleOrdinals = new Map([...initial.consoles.keys()].map((id) => {
    const sessions = [...initial.sessions.values()].filter((session) => session.console_id === id && session.kind === "console");
    return [id, Math.max(0, ...sessions.map((session, index) => session.ordinal ?? index + 1)) + 1];
  }));

  /** A console session's colour as the daemon assigns one: the first of the palette that no session of
   * the console that is not archived wears (an interrupted one still holds its colour), else the first. */
  const freshColour = (consoleId: string): ConsoleSessionColour => {
    const used = new Set([...store.getState().sessions.values()].filter((session) => session.console_id === consoleId && session.kind === "console" && session.status !== "archived").map((session) => session.colour));
    return CONSOLE_SESSION_COLOURS.find((colour) => !used.has(colour)) ?? CONSOLE_SESSION_COLOURS[0];
  };
  const recordsPresence = (ids: string[]): SessionRecordPresence => {
    let presence: SessionRecordPresence = "absent";
    for (const id of ids) {
      const item = store.getState().sessions.has(id) ? scenario.sessionRecords?.[id] ?? "unknown" : "unknown";
      if (item === "present") return "present";
      if (item === "unknown") presence = "unknown";
    }
    return presence;
  };

  /** An archive of a session and the sessions bound to it; `opening` is the one an `open_session_in_app` makes first. */
  const archive = (body: Parameters<NonNullable<Handlers["archive_session"]>>[0], opening: boolean): ReturnType<Handler<"archive_session">> => {
    const current = store.getState();
    const session = current.sessions.get(body.session);
    if (!session) return fail({ code: "unknown_session", params: { session: body.session }, message: "Unknown session" });
    // Match coordinator::bindings::team over the valid fixture hierarchy: owners reach two
    // levels.
    const childrenOf = (owner: Session) => [...current.sessions.values()].filter((child) => child.bound_to === owner.id);
    const direct = childrenOf(session);
    const team = [...direct.flatMap(childrenOf), ...direct];
    // An open refuses a lock before anything is kept or ended, and has no archive error of its own to stage.
    if (opening) refuseLocked([session, ...team]);
    // A tree that cannot be kept refuses the archive before anything is kept or ended.
    refuseUnkeepable(body.keep_process_ids ?? []);
    // The trees the user chose to keep are theirs before anything else happens, so a refusal leaves them kept.
    keepTrees(body.keep_process_ids ?? []);
    if (!opening && scenario.sessionArchiveError) return fail(scenario.sessionArchiveError);
    if (!opening) refuseLocked([session, ...team]);
    const descendants = team.filter((child) => child.status !== "archived");
    const sessions = new Map(current.sessions);
    const ended_at = Date.now();
    for (const record of [...descendants, session]) sessions.set(record.id, withStatus(record, "archived", { ended_at }));
    store.setState({ sessions });
    // The processes of the sessions archived end with them.
    const ended = new Set([...descendants, session].map((record) => record.id));
    endSessions(ended);
    return { type: "ack", id: null };
  };

  const handlers: Handlers = {
    archive_session: (body) => archive(body, false),
    resume_session: (body) => {
      if (scenario.sessionResumes?.[body.session] === "pending") return neverReplied();
      const current = store.getState();
      const session = current.sessions.get(body.session);
      if (!session) return fail({ code: "unknown_session", params: { session: body.session }, message: `unknown session ${body.session}` });
      if (session.status !== "archived" && session.status !== "interrupted") return fail({ code: "session_already_running", params: { session: body.session }, message: "this session is not interrupted or archived" });
      refuseIfSharingChanges(session.account_id);
      // Reopening a child brings back archived owners, while siblings stay archived.
      const sessions = new Map(current.sessions);
      const reopen = (record: Session) => sessions.set(record.id, withStatus(record, "idle", { ended_at: null }));
      reopen(session);
      let owner = session.bound_to;
      while (owner) {
        const record = sessions.get(owner);
        if (!record || record.status !== "archived") break;
        reopen(record);
        owner = record.bound_to;
      }
      store.setState({ sessions });
      return { type: "ack", id: null };
    },
    switch_session_account: (body) => {
      const current = store.getState();
      const session = current.sessions.get(body.session);
      if (!session) return fail({ code: "unknown_session", params: { session: body.session }, message: `unknown session ${body.session}` });
      if (session.status === "archived") return fail({ code: "session_archived", params: { session: body.session }, message: "An archived session cannot switch accounts" });
      const account = body.account === null ? undefined : current.settings.accounts.find((account) => account.id === body.account && account.agent === session.agent);
      if (body.account !== null && !account) return fail({ code: "unknown_account", params: { account: body.account }, message: `unknown account ${body.account}` });
      if ((session.account_id ?? null) === body.account) return fail({ code: "session_already_on_account", params: { session: body.session }, message: "this session is on that account already" });
      refuseIfSharingChanges(session.account_id);
      refuseIfSharingChanges(account?.id);
      refuseIfDisabled(session.agent, account);
      refuseIfNotSignedIn(session.agent, account);
      // The daemon broadcasts the session as switching while the switch holds its claim, and the
      // session as it is once the switch ends.
      const { switching_account: _, ...resting } = session;
      applyDaemonEvent(store, { type: "session_upserted", session: { ...resting, switching_account: true } });
      const reply = scenario.sessionAccountSwitches?.[body.session];
      if (reply === "pending") return neverReplied();
      if (reply) {
        // A relaunch under the new account that ended at once leaves the session interrupted on the account it had;
        // any other refusal leaves it as it was.
        const interrupted = reply.code === "switch_did_not_come_up";
        applyDaemonEvent(store, { type: "session_upserted", session: interrupted ? withStatus(resting, "interrupted") : resting });
        return fail(reply);
      }
      applyDaemonEvent(store, { type: "session_upserted", session: { ...resting, account_id: account?.id ?? null, config_dir: account?.config_dir ?? null } });
      return { type: "ack", id: null };
    },
    set_session_model: (body) => {
      const current = store.getState();
      const session = current.sessions.get(body.session);
      if (!session) return fail({ code: "unknown_session", params: { session: body.session }, message: `unknown session ${body.session}` });
      if (body.model === undefined && body.effort === undefined && body.compatibility === undefined) return fail({ code: "field_required", params: { field: "model" }, message: "model is required" });
      if (session.status === "archived") return fail({ code: "session_archived", params: { session: body.session }, message: "An archived session cannot change its model" });
      if (session.status === "starting" || session.switching_account) return fail({ code: "session_already_starting", params: { session: body.session }, message: "this session is already being started" });
      refuseIfSharingChanges(session.account_id);
      // A value left out keeps what the session has; a blank one leaves the choice to the agent.
      const chosen = (value: string | null | undefined, kept: string | null | undefined) => (value === undefined ? kept : value?.trim() || null);
      const [model, effort] = [chosen(body.model, session.model), chosen(body.effort, session.effort)];
      const compatibility = applyCompatibility(session.compatibility, body.compatibility);
      // Values the session already holds are `unchanged` with nothing touched, except that `reapply` carries on: a session
      // with a process is restarted all the same, for a process whose agent was switched to other values from inside, and
      // one with none has the values recorded.
      const holds = model === session.model && effort === session.effort && sameValue(compatibility, session.compatibility);
      if (holds && !body.reapply) return { type: "session_model_set", id: null, session: session.id, outcome: "unchanged" };
      // The model and effort the records showed are forgotten once the process is down, or when there is none.
      const { observed_model: _model, observed_effort: _effort, ...forgotten } = session;
      if (session.status === "interrupted") {
        applyDaemonEvent(store, { type: "session_upserted", session: { ...forgotten, model, effort, compatibility } });
        return { type: "session_model_set", id: null, session: session.id, outcome: "recorded" };
      }
      // The daemon shows the session starting from the moment the restart is decided.
      const reply = scenario.sessionModelChanges?.[body.session];
      if (reply === "pending") {
        applyDaemonEvent(store, { type: "session_upserted", session: withStatus(forgotten, "starting") });
        return neverReplied();
      }
      if (reply) {
        // Only a relaunch that ended at once leaves the process down; a process that did not stop is as it was.
        const interrupted = reply.code === "model_change_did_not_come_up";
        applyDaemonEvent(store, { type: "session_upserted", session: interrupted ? withStatus(forgotten, "interrupted") : session });
        return fail(reply);
      }
      applyDaemonEvent(store, { type: "session_upserted", session: withStatus(forgotten, "idle", { model, effort, compatibility }) });
      return { type: "session_model_set", id: null, session: session.id, outcome: "restarted", continued: true };
    },
    handoff_session: (body) => {
      const current = store.getState();
      const session = current.sessions.get(body.session);
      if (!session) return fail({ code: "unknown_session", params: { session: body.session }, message: `unknown session ${body.session}` });
      // A refusal the scenario stages: one the window could not have seen coming.
      const staged = scenario.sessionHandoffs?.[body.session];
      if (staged === "pending") return neverReplied();
      if (staged) return fail(staged);
      if (session.status === "archived") return fail({ code: "session_archived", params: { session: session.id }, message: "An archived session cannot be handed off" });
      // As the daemon's `refuse_unless_it_can_be_handed_off`: a session still starting or at its turn is not handed off;
      // work left running in the background or a session at work under it does not stop it.
      if (session.status === "starting" || sessionStopsAHandoff(session)) return fail({ code: "session_working", params: { session: session.id }, message: "The session is in the middle of a turn" });
      refuseLocked([session]);
      refuseIfSharingChanges(session.account_id);
      if (body.agent === session.agent) return fail({ code: "handoff_to_same_agent", params: { session: session.id, agent: servedLabel(session.agent) }, message: "The session already runs on that agent" });
      if (isAgentUnavailable(current.agentAvailability, body.agent)) return fail({ code: "agent_not_available", params: { agent: servedLabel(body.agent) }, message: `${servedLabel(body.agent)} is not available` });
      if (!isAgentAdded(current.settings.added_agents, body.agent)) return fail(agentNotAdded(body.agent));
      if (body.account != null && !current.settings.accounts.some((account) => account.id === body.account && account.agent === body.agent)) return fail({ code: "unknown_account", params: { account: body.account }, message: `unknown account ${body.account}` });
      const owner = current.consoles.get(session.console_id);
      if (!owner) return fail({ code: "unknown_console", params: { console: session.console_id }, message: `unknown console ${session.console_id}` });
      const project = session.project_id ? current.projects.get(session.project_id) : undefined;
      const account = launchAccount(owner, project, body.agent, body.account);
      refuseIfDisabled(body.agent, account);
      refuseIfNotSignedIn(body.agent, account);
      refuseIfSharingChanges(account?.id);
      const ordinal = nextConsoleOrdinals.get(owner.id) ?? 1;
      if (!project) nextConsoleOrdinals.set(owner.id, ordinal + 1);
      // The receiving session takes the original's place; the original is archived and what it
      // owned is bound to the new one.
      const defaultTitle = session.default_title ?? session.title;
      const received: Session = {
        id: `s-gallery-opened-${++openedSessionCount}`,
        agent: body.agent,
        console_id: session.console_id,
        project_id: session.project_id,
        host_id: session.host_id,
        kind: session.kind,
        origin: session.origin,
        title: sessionTitleParts(session).slice(0, -1).join("｜") || defaultTitle,
        default_title: defaultTitle,
        status: "working",
        has_conversation: false,
        role: session.role,
        pinned: session.pinned,
        locked: false,
        send_mode: "now",
        started_at: Date.now(),
        status_changed_at: Date.now(),
        agent_session_id: null,
        bound_to: project ? session.bound_to : null,
        ordinal: project ? null : ordinal,
        colour: project ? null : freshColour(owner.id),
        account_id: account?.id ?? null,
        config_dir: account?.config_dir ?? null,
        ended_at: null,
        ...(body.model !== undefined && { model: body.model }),
        ...(body.effort !== undefined && { effort: body.effort }),
        compatibility: applyCompatibility({}, body.compatibility),
      };
      const sessions = new Map(current.sessions);
      for (const owned of current.sessions.values()) if (owned.bound_to === session.id) sessions.set(owned.id, { ...owned, bound_to: received.id });
      sessions.set(session.id, withStatus(session, "archived", { ended_at: Date.now() }));
      sessions.set(received.id, received);
      store.setState({ sessions });
      return { type: "session_opened", id: null, session: received };
    },
    release_session: (body) => {
      const session = store.getState().sessions.get(body.session);
      if (!session) return fail({ code: "unknown_session", params: { session: body.session }, message: `unknown session ${body.session}` });
      if (scenario.sessionReleaseError) {
        const movedTo = scenario.sessionReleaseMovedTo;
        if (movedTo) {
          // As the daemon's transfer: a coordinator stays one under a console session, and is a worker under any other owner.
          const stays = session.role === "coordinator" && store.getState().sessions.get(movedTo)?.kind === "console";
          store.setState((state) => ({ sessions: new Map(state.sessions).set(session.id, { ...session, bound_to: movedTo, role: stays ? "coordinator" : "worker" }) }));
        }
        return fail(scenario.sessionReleaseError);
      }
      // Refused with the daemon's codes and English messages.
      if (session.kind === "console") return fail({ code: "console_session_never_bound", params: { session: session.id }, message: `\`${session.id}\` is a console session, which is never bound, so it has no owner to be released from` });
      if (!session.bound_to) return fail({ code: "session_not_bound", params: { session: session.id }, message: `\`${session.id}\` is not bound to any owner, so there is nothing to release` });
      // Whatever the session owns stays bound to it, and so do its branches; only its own binding goes.
      store.setState((state) => ({ sessions: new Map(state.sessions).set(session.id, { ...session, bound_to: null, role: "coordinator" }) }));
      return { type: "ack", id: null };
    },
    bind_session: (body) => {
      const { sessions } = store.getState();
      const session = sessions.get(body.session);
      if (!session) return fail({ code: "unknown_session", params: { session: body.session }, message: `unknown session ${body.session}` });
      // Refused with the daemon's codes and English messages, in the order it checks them.
      if (session.kind === "console") return fail({ code: "console_session_never_bound", params: { session: session.id }, message: `\`${session.id}\` is a console session, and a console session cannot be bound to another session` });
      if (session.status === "archived") return fail({ code: "session_archived", params: { session: session.id }, message: `\`${session.id}\` is archived, so it cannot be bound to an owner` });
      if (session.bound_to) return fail({ code: "session_already_bound", params: { session: session.id }, message: `\`${session.id}\` is already bound to \`${session.bound_to}\`: only an unbound session can be bound to an owner` });
      const owner = sessions.get(body.owner);
      if (!owner) return fail({ code: "unknown_session", params: { session: body.owner }, message: `unknown session ${body.owner}` });
      // As the daemon's `label`: a session's id and its one-line title.
      const label = (named: Session) => `\`${named.id}\` ("${named.title.split(/\s+/).filter(Boolean).join(" ")}")`;
      const cannotOwn = (reason: string) => fail({ code: "owner_cannot_own", params: { session: session.id, owner: owner.id }, message: reason });
      if (owner.id === session.id) return cannotOwn(`${label(session)} cannot be its own owner`);
      if (owner.console_id !== session.console_id) return cannotOwn(`${label(owner)} belongs to another console, and an owner must be in the console of the session it owns`);
      if (owner.kind === "project") {
        if (owner.project_id !== session.project_id) return cannotOwn(`${label(owner)} is a session of another project, and a project session owns only sessions of its own project`);
        if (owner.role === "worker") return cannotOwn(`${label(owner)} reports to a session and cannot own sessions of its own: orchestration is at most two levels deep`);
        const owned = [...sessions.values()].filter((other) => other.bound_to === session.id);
        if (owned.length > 0) return cannotOwn(`${label(session)} has sessions of its own (${owned.map((other) => `\`${other.id}\``).join(", ")}), and a session bound to a project session cannot own any: only a console session can own it`);
      }
      if (owner.status === "interrupted" || owner.status === "archived" || owner.status === "starting") return cannotOwn(`${label(owner)} is not running`);
      // Under a console session it stays the coordinator it is; under a project session it becomes a worker.
      store.setState((state) => ({ sessions: new Map(state.sessions).set(session.id, { ...session, bound_to: owner.id, role: owner.kind === "console" ? session.role : "worker" }) }));
      return { type: "ack", id: null };
    },
    set_session_pinned: (body) => {
      const session = store.getState().sessions.get(body.session);
      if (!session) return fail({ code: "unknown_session", params: { session: body.session }, message: `unknown session ${body.session}` });
      const updated = { ...session, pinned: body.pinned };
      store.setState((state) => ({ sessions: new Map(state.sessions).set(body.session, updated) }));
      return { type: "ack", id: null };
    },
    open_session_in_app: (body) => {
      const session = store.getState().sessions.get(body.session);
      if (!session) return fail({ code: "unknown_session", params: { session: body.session }, message: `unknown session ${body.session}` });
      // A refusal the scenario stages: one the window could not have seen coming.
      if (scenario.sessionAppOpenError) return fail(scenario.sessionAppOpenError);
      // As the daemon: a session being started or switched is refused, and so is one at work, and one with no conversation
      // to open. The window blocks a session at work and one with no conversation before asking. An archived session is
      // opened as it is; any other is archived first, with the sessions bound to it and keeping the trees named, as a
      // user's archive does it.
      if (session.status === "starting" || session.switching_account) return fail({ code: "session_already_starting", params: { session: body.session }, message: "this session is already being started" });
      if (sessionIsBusy(session)) return fail({ code: "session_working", params: { session: body.session }, message: "this session is still working" });
      if (!session.has_conversation || !session.agent_session_id) return fail({ code: "native_app_unavailable", params: { detail: "the session has no conversation yet" }, message: "The application could not be opened: the session has no conversation yet" });
      if (session.status === "archived") return { type: "ack", id: null };
      return archive({ type: "archive_session", session: body.session, ...(body.keep_process_ids ? { keep_process_ids: body.keep_process_ids } : {}) }, true);
    },
    probe_native_apps: (body) => ({ type: "native_apps", id: null, agents: scenario.nativeApps ?? [], sessions_seen: (body.sessions ?? []).filter((id) => !scenario.nativeAppsUnseen?.includes(id)), sessions_unseen: (body.sessions ?? []).filter((id) => scenario.nativeAppsUnseen?.includes(id)) }),
    set_session_locked: (body) => {
      const session = store.getState().sessions.get(body.session);
      if (!session) return fail({ code: "unknown_session", params: { session: body.session }, message: `unknown session ${body.session}` });
      if (body.locked && session.status === "archived") return fail({ code: "session_archived", params: { session: body.session }, message: "An archived session cannot be locked" });
      store.setState((state) => ({ sessions: new Map(state.sessions).set(body.session, { ...session, locked: body.locked }) }));
      return { type: "ack", id: null };
    },
    set_session_colour: (body) => {
      const session = store.getState().sessions.get(body.session);
      if (!session) return fail({ code: "unknown_session", params: { session: body.session }, message: `unknown session ${body.session}` });
      const updated = { ...session, colour: body.colour };
      store.setState((state) => ({ sessions: new Map(state.sessions).set(body.session, updated) }));
      return { type: "ack", id: null };
    },
    save_pasted_image: (body) => {
      const session = store.getState().sessions.get(body.session);
      if (!session) return fail({ code: "unknown_session", params: { session: body.session }, message: `unknown session ${body.session}` });
      if (scenario.pastedImageSave === "pending") return neverReplied();
      // Where the daemon writes it (the session's scratch directory). A path link to it reads the sample picture, as the
      // pasted bytes of a scenario are no image.
      const path = `${HOME}/.octoboard/run/${session.id}/pasted/paste-${Date.now()}-${++pastedImageCount}.png`;
      savedFiles.set(path, { image: { mediaType: "image/png", data: IMAGES.before_png.data } });
      return { type: "pasted_image_saved", id: null, path };
    },
    create_attachment_upload: (body) => {
      if (!store.getState().sessions.has(body.session)) return fail({ code: "unknown_session", params: { session: body.session }, message: `unknown session ${body.session}` });
      const upload = `attachment-upload-${++startedAttachmentUploads}`;
      attachmentUploads.set(upload, body.name);
      return { type: "attachment_upload_created", id: null, upload };
    },
    write_attachment_part: (body) => {
      const answered = (partsAnswered.get(body.upload) ?? 0) + 1;
      partsAnswered.set(body.upload, answered);
      return scenario.attachmentUpload && answered > scenario.attachmentUpload.answeredParts ? neverReplied() : { type: "ack", id: null };
    },
    save_attachment: (body) => {
      const name = attachmentUploads.get(body.upload);
      if (name === undefined) return fail({ code: "upload_unavailable", params: {}, message: `no upload ${body.upload}` });
      attachmentUploads.delete(body.upload);
      // Where the daemon writes it (the session's scratch directory). A path link to it reads a line of text, as the
      // dropped bytes of a scenario are no document.
      const path = `${HOME}/.octoboard/run/${body.session}/attachments/${name}`;
      savedFiles.set(path, { text: `${name}\n` });
      return { type: "attachment_saved", id: null, path };
    },
    delete_attachment_upload: (body) => {
      attachmentUploads.delete(body.upload);
      return { type: "ack", id: null };
    },
    locate_conversation_to_resume: () => {
      const located = scenario.conversationLocation ?? { kind: "not_found" as const };
      if (located === "pending") return neverReplied();
      if ("code" in located) return fail(located);
      return { type: "conversation_located", id: null, location: located };
    },
    open_session: (body) => {
      if (scenario.sessionOpenError) return fail(scenario.sessionOpenError);
      const current = store.getState();
      const owner = current.consoles.get(body.console_id);
      if (!owner) return fail({ code: "unknown_console", params: { console: body.console_id }, message: `unknown console ${body.console_id}` });
      const project = body.project_id ? current.projects.get(body.project_id) : undefined;
      if (body.project_id && !project) return fail({ code: "unknown_project", params: { project: body.project_id }, message: `unknown project ${body.project_id}` });
      const agent = body.agent ?? (project ? project.default_agent ?? projectSessionAgent(owner) : owner.default_agent);
      if (!isAgentAdded(current.settings.added_agents, agent)) return fail(agentNotAdded(agent));
      const account = launchAccount(owner, project, agent, body.account);
      refuseIfSharingChanges(account?.id);
      refuseIfDisabled(agent, account);
      // A new session may be opened on an account whose quota is used up, and the user's own on one last read as logged
      // out, which the session is told of instead.
      const unconfirmed = signInUnconfirmed(agent, account);
      // A conversation to resume that no account holds opens all the same, on the agent's own resume, and the session is
      // told (`conversation_record_not_found`).
      const resumeId = body.resume_agent_session_id?.trim() || undefined;
      const located = scenario.conversationLocation ?? { kind: "not_found" as const };
      const notFound: StandingNotice | undefined = resumeId && typeof located === "object" && "kind" in located && located.kind === "not_found" ? {
        code: "conversation_record_not_found",
        params: { agent: servedLabel(agent) },
        message: `The app could not find this conversation's record, so it asked ${servedLabel(agent)} to resume the conversation anyway. What ${servedLabel(agent)} finds is shown in the conversation view.`,
        at: Date.now(),
      } : undefined;
      const standing = [unconfirmed, notFound].filter((notice): notice is StandingNotice => notice !== undefined);
      const ordinal = nextConsoleOrdinals.get(owner.id) ?? 1;
      if (!project) nextConsoleOrdinals.set(owner.id, ordinal + 1);
      const defaultTitle = (body.default_title?.trim() || undefined) ?? project?.name ?? owner.name;
      const session: Session = {
        id: `s-gallery-opened-${++openedSessionCount}`,
        agent,
        console_id: owner.id,
        project_id: project?.id ?? null,
        host_id: project?.host_id ?? "local",
        kind: project ? "project" : "console",
        role: project && body.bound_to ? "worker" : "coordinator",
        origin: "user",
        title: body.title?.trim() || defaultTitle,
        default_title: defaultTitle,
        status: body.task == null ? "idle" : "working",
        has_conversation: resumeId !== undefined,
        pinned: false,
        locked: false,
        send_mode: "now",
        started_at: Date.now(),
        status_changed_at: Date.now(),
        agent_session_id: resumeId ?? null,
        bound_to: project ? body.bound_to ?? null : null,
        ordinal: project ? null : ordinal,
        colour: project ? null : freshColour(owner.id),
        account_id: account?.id ?? null,
        config_dir: account?.config_dir ?? null,
        ended_at: null,
        ...(body.model !== undefined && { model: body.model }),
        ...(body.effort !== undefined && { effort: body.effort }),
        compatibility: applyCompatibility({}, body.compatibility),
        ...(standing.length > 0 && { standing_notices: standing }),
      };
      store.setState({ sessions: new Map(current.sessions).set(session.id, session) });
      return { type: "session_opened", id: null, session };
    },
    rename_session: (body) => {
      const current = store.getState().sessions.get(body.session);
      if (!current) return fail({ code: "unknown_session", params: { session: body.session }, message: `unknown session ${body.session}` });
      const title = body.title.trim();
      if (!title) return fail({ code: "field_required", params: { field: "title" }, message: "title is required" });
      store.setState((state) => ({ sessions: new Map(state.sessions).set(current.id, { ...current, title, default_title: current.default_title ?? current.title }) }));
      return { type: "ack", id: null };
    },
    read_session_history: (body) => {
      if (!store.getState().sessions.has(body.session)) return fail({ code: "unknown_session", params: { session: body.session }, message: `unknown session ${body.session}` });
      const history = scenario.sessionHistory?.[body.session] ?? [];
      if (history === "pending") return neverReplied();
      if (history === "unavailable") return { type: "session_history", id: null, session: body.session, messages: [], unavailable: true };
      if (!Array.isArray(history)) return fail(history);
      return { type: "session_history", id: null, session: body.session, messages: history };
    },
    inspect_session_records: (body) => {
      return { type: "session_records_inspected", id: null, presence: recordsPresence(body.sessions) };
    },
    inspect_session_branches: (body) => {
      if (scenario.sessionBranches === "pending") return neverReplied();
      if (scenario.sessionBranches && !Array.isArray(scenario.sessionBranches)) return fail(scenario.sessionBranches);
      const sessions = store.getState().sessions;
      const asked = new Set(body.sessions.filter((id) => sessions.has(id)));
      const items = (scenario.sessionBranches ?? []).filter((item) => item.session !== null && asked.has(item.session));
      if (!body.processes) return { type: "session_branches_inspected", id: null, items };
      const oldest = Date.now() - PROCESS_ASK_AFTER_MS;
      const processes = oldestFirst([...asked].flatMap(treesOfSession)).filter((tree) => tree.started_at <= oldest).map(unprobed);
      return { type: "session_branches_inspected", id: null, items, ...(processes.length > 0 ? { processes } : {}) };
    },
    delete_session: (body) => {
      const all = [...store.getState().sessions.values()];
      const session = store.getState().sessions.get(body.session);
      if (!session) return fail({ code: "unknown_session", params: { session: body.session }, message: "Unknown session" });
      refuseLocked([session]);
      // As `delete_session_if_unused` of `store/sessions.rs`, repeated here and not taken from the sidebar's
      // `isUnusedSession`: no conversation, nothing bound to it, and either no owner or opened by
      // the user (one an agent started was dispatched by its owner, which expects it to exist,
      // so it is archived instead).
      const unused = !session.has_conversation && !all.some((s) => s.bound_to === session.id)
        && (!session.bound_to || session.origin === "user");
      if (session.status === "starting" || (body.only_if_unused && !unused)
        || (session.status !== "archived" && !unused)) {
        return fail({ code: "session_not_deletable", params: { session: session.id }, message: "Session is no longer unused or is still starting" });
      }
      const doomed = new Set([session.id]);
      const visit = (owner: string) => {
        for (const child of all.filter((s) => s.bound_to === owner && s.status === "archived")) {
          if (doomed.has(child.id)) continue;
          doomed.add(child.id);
          visit(child.id);
        }
      };
      if (session.status === "archived") visit(session.id);
      refuseLocked(all.filter((record) => doomed.has(record.id)));
      store.setState((state) => ({
        sessions: new Map([...state.sessions].filter(([id]) => !doomed.has(id))),
        pages: new Map([...state.pages].filter(([id]) => !doomed.has(id))),
      }));
      return { type: "ack", id: null };
    },
    delete_archived_sessions: (body) => {
      // What the sessions' deletion comes to, written to the store directly (the reducer that
      // answers `session_deleted` by dropping the session and its pages is not reachable from
      // here) by the time the request is answered, as the daemon's deletes are, so the archive
      // view a scenario has open empties as it would.
      const all = Array.from(store.getState().sessions.values());
      const doomed = new Set<string>();
      // As `delete_archived_group` of `coordinator/lifecycle.rs`: an archived session goes, and
      // with it the archived sessions bound to it, each with its own; one that is not archived
      // stays and keeps what is bound to it. The daemon's own rule is repeated here and not
      // taken from the sidebar's `boundArchivedSessions`, so that a change to what the sidebar
      // lists does not change what a deletion removes.
      const deleteGroup = (session: Session) => {
        if (doomed.has(session.id) || session.status !== "archived") return;
        doomed.add(session.id);
        all.filter((s) => s.bound_to === session.id).forEach(deleteGroup);
      };
      // The scope is the project's, the console session's, or with neither the console's
      // console sessions.
      all
        .filter(
          (s) =>
            s.console_id === body.console &&
            (body.project !== undefined
              ? s.project_id === body.project
              : body.console_session !== undefined
                ? s.bound_to === body.console_session
                : s.kind === "console"),
        )
        .forEach(deleteGroup);
      refuseLocked(all.filter((record) => doomed.has(record.id)));
      store.setState((state) => ({
        sessions: new Map(Array.from(state.sessions).filter(([id]) => !doomed.has(id))),
        pages: new Map(Array.from(state.pages).filter(([id]) => !doomed.has(id))),
      }));
      return { type: "ack", id: null };
    },
    list_pages: (body) => {
      const refused = scenario.pageListErrors?.[body.session];
      if (refused) return fail(refused);
      // As the real client's reply reaches the reducer, so a console session with no fixture
      // pages ends up listed as empty rather than not listed yet.
      const pages = store.getState().pages.get(body.session) ?? [];
      store.setState((state) =>
        state.pages.has(body.session)
          ? state
          : { pages: new Map(state.pages).set(body.session, pages) },
      );
      return { type: "page_list", id: null, session_id: body.session, pages };
    },
    submit_page: (body) => {
      // The daemon's own order: find the page, check it is its session's newest, has a form and is not yet submitted,
      // mark it and tell every window, and only then deliver. Each mark and each clear raises the page's revision.
      const found = [...store.getState().pages].find(([, pages]) => pages.some((page) => page.id === body.page));
      if (!found) return fail({ code: "unknown_page", params: { page: body.page }, message: `unknown page ${body.page}` });
      const [sessionId, pages] = found;
      const page = pages[pages.length - 1];
      if (page.id !== body.page || (page.content_revision ?? 0) !== (body.content_revision ?? 0)) {
        return fail({ code: "page_not_current", params: {}, message: "this page is no longer current; its form can no longer be submitted" });
      }
      if (page.submission !== null) return fail({ code: "page_already_submitted", params: {}, message: "This page was already submitted" });
      if (![...walkComponents(page.content.body)].some(({ type }) => type === "submit" || type === "choices")) {
        return fail({ code: "unreadable_request", params: {}, message: "this page has no form: it has no `submit` or `choices`" });
      }
      const marked = page.submission_revision + 1;
      applyDaemonEvent(store, { type: "page_submission", session_id: sessionId, page: body.page, submission: body.data as Record<string, SubmittedValue>, submission_revision: marked });
      const outcome = scenario.pageSubmit;
      if (outcome === "pending") return neverReplied();
      if (outcome !== undefined && !outcome.delivered) applyDaemonEvent(store, { type: "page_submission", session_id: sessionId, page: body.page, submission: null, submission_revision: marked + 1 });
      if (outcome !== undefined) return fail(outcome.error);
      return { type: "ack", id: null };
    },
    answer_session_request: (body) => {
      if (scenario.sessionRequestAnswerError) return fail(scenario.sessionRequestAnswerError);
      if (!store.getState().sessionRequests.some((request) => request.requestId === body.request_id)) {
        return fail({ code: "session_request_answered", params: {}, message: "this is not a waiting session request: it was answered already" });
      }
      // The request stops waiting, as the daemon broadcasts it, so its dialog moves on. What approving would then do
      // (starting, switching or handing off a session, answered with `session_opened` rather than this ack) is left
      // out, and so is lowering the requesting session's raised hand, whose earlier status the fixture does not keep.
      applyDaemonEvent(store, { type: "session_request_closed", request_id: body.request_id, reason: body.approve ? "approved" : "refused" });
      return { type: "ack", id: null };
    },
    confirm_trust: (body) => {
      if (body.trust_parent_dir === true && scenario.trustParentDirError) return fail(scenario.trustParentDirError);
      return { type: "ack", id: null };
    },
  };
  return handlers;
}
