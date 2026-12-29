import { startPolling } from "../components/hooks/usePoll";
import { raiseError } from "../components/alerts/raiseError";
import { t } from "../i18n/language";
import { appDataRecovery } from "../errors/errorRecovery";
import { CodedError } from "../errors/codedError";
import type { PlainMessageKey } from "../i18n/catalog";
import type { DirectClient, DirectDevice, DirectOperation, DirectResult } from "../protocol";
import type { Daemon } from "../store";

type Status = Extract<DirectResult, { kind: "status" }>;
type Invitation = Extract<DirectResult, { kind: "invitation" }>;
export const PAIRING_LIFETIME = 120_000;
export const POLL_INTERVAL = 500;
export const OFFICIAL_ORIGIN = "wss://direct.octoboard.dev";
type Pairing = Pick<Invitation, "pairing" | "expires_at"> & { deadline: number };
export interface Overview {
  status: Status;
  devices: DirectDevice[];
}
export type Change = "enable" | "disable" | DirectDevice;
export type Question =
  | { kind: "change"; change: Change; overview: Overview }
  | { kind: "rename"; device: DirectDevice; revision: string }
  | Invitation
  | { kind: "approve"; client: DirectClient };

interface View {
  overview?: Overview;
  question?: Question;
  busy?: boolean;
  loadError?: unknown;
  expired?: boolean;
  issuing?: boolean;
  retrying?: boolean;
}

function refusal(code: "direct_mismatch" | "direct_expired" | "direct_stale") {
  return new CodedError(t(`daemon.${code}`), code, {});
}

export function serviceProblem(status: Status): PlainMessageKey | undefined {
  switch (status.failure) {
    case "service_limited": return "settings.direct.limited";
    case "direct_offline": return "daemon.direct_offline";
    case "direct_incompatible": return "daemon.direct_incompatible";
    case "direct_key_unavailable": return "daemon.direct_key_unavailable";
    case null: break;
    default: return "settings.direct.fallback";
  }
  if (status.service === "offline" || (status.enabled && status.service === "off")) return "settings.direct.fallback";
  if (!["off", "connecting", "online"].includes(status.service)) return "settings.direct.fallback";
  return undefined;
}

export function validName(name: string): boolean {
  return typeof name === "string" && name.length > 0 && name.trim() === name && Array.from(name).length <= 64 &&
    new TextEncoder().encode(name).length <= 128 && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(name);
}

function sameImpact(before: Overview, after: Overview, change: Change): boolean {
  if (before.status.revision !== after.status.revision || before.status.enabled !== after.status.enabled || before.status.origin !== after.status.origin) return false;
  if (change === "enable") return true;
  const affected = (devices: DirectDevice[]) => devices.filter((d) => change === "disable" ? d.connected : d.device === change.device);
  const previous = affected(before.devices);
  const next = affected(after.devices);
  return previous.length === next.length && previous.every((d) => next.some((n) => n.device === d.device && n.name === d.name && n.connected === d.connected && n.current === d.current));
}

/** One mounted Direct panel owns one manager. A snapshot or disconnection ends that lifetime. The
 * public daemon store never holds an invitation, code, exchange, status, or request operation. */
export class DirectManager {
  private view: View = {};
  private listeners = new Set<() => void>();
  private active = false;
  private waitingForSnapshot = false;
  private read = 0;
  private action = 0;
  private pairing?: Pairing;
  private stopPolling?: () => void;
  private expiry?: ReturnType<typeof setTimeout>;
  private issueAfterEnable?: string;

  constructor(private daemon: Daemon, private readonly readOnly: boolean) {}

  snapshot = () => this.view;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private update(patch: View) {
    this.view = { ...this.view, ...patch };
    this.listeners.forEach((notify) => notify());
  }

  start = () => {
    this.active = true;
    if (this.daemon.store.getState().connectionState !== "open") this.waitingForSnapshot = true;
    const unsubscribe = this.daemon.store.subscribe((state, previous) => {
      const snapshot = state.snapshotEpoch !== previous.snapshotEpoch;
      if (state.connectionState !== "open") {
        if (previous.connectionState === "open") {
          this.waitingForSnapshot = true;
          this.reset(false);
        }
        return;
      }
      if (snapshot || state.host?.access_via !== previous.host?.access_via || state.host?.direct_access !== previous.host?.direct_access ||
          state.host?.direct_device_rename !== previous.host?.direct_device_rename) {
        this.reset();
        if (snapshot) this.waitingForSnapshot = false;
        void this.refresh();
      } else if (state.directEpoch !== previous.directEpoch || previous.connectionState !== "open") {
        void this.refresh();
      }
    });
    void this.refresh();
    return () => {
      unsubscribe();
      this.active = false;
      this.reset();
    };
  };

  private available() {
    const state = this.daemon.store.getState();
    return this.active && !this.waitingForSnapshot && state.connectionState === "open" && state.host?.direct_access === true;
  }

  private reset(cancel = true) {
    this.read++;
    this.action++;
    this.issueAfterEnable = undefined;
    this.endPairing(cancel);
    this.update({ overview: undefined, question: undefined, busy: false, retrying: false, loadError: undefined, expired: false, issuing: false });
  }

  private protectedChange(change: Change) {
    if (typeof change === "object") return this.view.overview?.devices.some((d) => d.device === change.device && d.current);
    return change === "disable" && this.daemon.store.getState().host?.access_via === "direct";
  }

  // Broken preconditions and malformed replies use the generic error text. Only daemon refusals carry a user-facing code.
  private async send<K extends DirectResult["kind"]>(operation: DirectOperation, expected: K) {
    if (!this.available() || (this.readOnly && operation.kind !== "status" && operation.kind !== "list")) throw new Error();
    const { result } = await this.daemon.request({ type: "direct", operation });
    if (result.kind !== expected) throw new Error();
    return result as Extract<DirectResult, { kind: K }>;
  }

  private async load(): Promise<Overview> {
    const [status, roster] = await Promise.all([this.send({ kind: "status" }, "status"), this.send({ kind: "list" }, "devices")]);
    if (status.revision !== roster.revision) throw refusal("direct_stale");
    if (!status.revision) throw new Error();
    return { status, devices: roster.devices };
  }

  refresh = async (clear = false) => {
    if (!this.available()) return;
    if (clear) this.update({ retrying: true });
    const serial = ++this.read;
    try {
      const overview = await this.load().catch((error: unknown) => {
        // An event can arrive between the two replies. Retry the read once, never a mutation.
        if (serial === this.read && error instanceof CodedError && error.code === "direct_stale") return this.load();
        throw error;
      });
      if (serial !== this.read || !this.available()) return;
      const { status } = overview;
      const { question, busy } = this.view;
      if (question?.kind === "change" && !busy && !sameImpact(question.overview, overview, question.change)) {
        this.update({ question: undefined });
        this.report(refusal("direct_stale"), question.change);
      }
      if (question?.kind === "rename" && !busy && (question.revision !== status.revision ||
          !overview.devices.some((d) => d.device === question.device.device && d.name === question.device.name))) {
        this.update({ question: undefined });
        this.report(refusal("direct_stale"), "rename");
      }
      const ready = status.enabled && status.service === "online" && status.failure === null;
      if (this.pairing && !ready) this.dismiss();
      this.update({ overview, retrying: false, loadError: undefined, ...(clear && { expired: false }) });
      if (this.issueAfterEnable !== undefined) {
        if (status.revision !== this.issueAfterEnable || !status.enabled || serviceProblem(status)) this.issueAfterEnable = undefined;
        else if (ready) {
          this.issueAfterEnable = undefined;
          await this.issue();
        }
      }
    } catch (error) {
      if (serial !== this.read || !this.available()) return;
      this.dismiss();
      this.update({ overview: undefined, retrying: false, loadError: error });
    }
  };

  ask(change: Change) {
    const { overview, busy } = this.view;
    if (this.readOnly || !overview || busy || !this.available() || this.protectedChange(change)) return;
    this.update({ question: { kind: "change", change, overview }, loadError: undefined, expired: false, issuing: false });
  }

  askRename(device: DirectDevice) {
    const { overview, busy, question } = this.view;
    if (this.readOnly || !overview || busy || question || !this.available() ||
        !this.daemon.store.getState().host?.direct_device_rename || !overview.devices.includes(device)) return;
    this.update({ question: { kind: "rename", device, revision: overview.status.revision } });
  }

  rename = async (name: string) => {
    const { question, busy } = this.view;
    if (question?.kind !== "rename" || busy || !validName(name)) return;
    const serial = ++this.action;
    this.update({ busy: true });
    try {
      await this.send({ kind: "rename", device: question.device.device, revision: question.revision, name }, "applied");
      if (serial !== this.action) return;
      this.update({ question: undefined, busy: false });
      await this.refresh();
    } catch (error) {
      if (serial !== this.action) return;
      if (error instanceof CodedError && ["direct_stale", "direct_unknown_device", "direct_forbidden", "direct_unavailable"].includes(error.code)) {
        this.failed(error, "rename");
      } else {
        this.update({ busy: false });
        this.report(error, "rename");
      }
    }
  };

  private report(error: unknown, operation: Change | "pair" | "approve" | "reject" | "cancel" | "rename") {
    const title = operation === "rename" ? "remoteDaemons.direct.renameFailed" as const : typeof operation === "object" ? "settings.direct.revokeFailed" as const : `settings.direct.${operation}Failed` as const;
    raiseError(error, { title: t(title), recovery: operation === "rename" ? appDataRecovery(error) : undefined });
  }

  private failed(error: unknown, operation: Change | "pair" | "approve" | "reject" | "rename" = "pair") {
    this.dismiss();
    if (error instanceof CodedError && error.code === "direct_expired") this.update({ expired: true });
    else this.report(error, operation);
    void this.refresh();
  }

  confirm = async () => {
    const { question, busy } = this.view;
    if (question?.kind !== "change" || busy) return;
    const { change, overview } = question;
    const serial = ++this.action;
    this.update({ busy: true });
    try {
      // Connectivity can change without a revision change. Never use a stale disconnection list.
      const latest = await this.load();
      if (serial !== this.action) return;
      if (this.protectedChange(change) || !sameImpact(overview, latest, change)) {
        this.update({ overview: latest, question: undefined, busy: false });
        this.report(refusal("direct_stale"), change);
        return;
      }
      const { revision, origin } = overview.status;
      const result = await this.send(typeof change === "object" ? { kind: "revoke", device: change.device, revision }
        : change === "enable" ? { kind: "enable", origin, revision } : { kind: "disable", revision }, "applied");
      if (serial !== this.action) return;
      if (change === "enable") this.issueAfterEnable = result.revision;
      this.update({ question: undefined, busy: false });
      await this.refresh();
    } catch (error) {
      if (serial === this.action) this.failed(error, change);
    }
  };

  issue = async () => {
    const { overview, busy, question } = this.view;
    if (this.readOnly || !overview || busy || question || !overview.status.enabled || overview.status.service !== "online" || overview.status.failure !== null) return;
    const serial = ++this.action;
    this.update({ busy: true, loadError: undefined, expired: false, issuing: true });
    // This watch outlives unmount, so a late private reply can be cancelled on the same connection only.
    let disconnected = false;
    const stop = this.daemon.store.subscribe((state) => { if (state.connectionState !== "open") disconnected = true; });
    try {
      const offer = await this.send({ kind: "issue", revision: overview.status.revision, detached: false }, "invitation");
      if (disconnected) return;
      const status = this.view.overview?.status;
      if (serial !== this.action || !status?.enabled || status.service !== "online" || status.failure !== null || !this.available()) {
        this.cancel(offer.pairing);
        if (serial === this.action) this.dismiss();
        return;
      }
      const token = { pairing: offer.pairing, expires_at: offer.expires_at, deadline: performance.now() + PAIRING_LIFETIME };
      this.pairing = token;
      if (!Number.isSafeInteger(offer.expires_at)) return this.failed(refusal("direct_expired"));
      if (!offer.uri.startsWith("octoboard+direct://v1/") || !offer.qr.length || offer.qr.some((row) => row.length !== offer.qr.length || !/^[01]+$/.test(row))) return this.failed(refusal("direct_mismatch"));
      this.update({ busy: false, issuing: false, question: { ...offer, expires_at: Date.now() + PAIRING_LIFETIME } });
      this.expiry = setTimeout(() => this.failed(refusal("direct_expired")), PAIRING_LIFETIME);
      this.stopPolling = startPolling(() => ({ pace: POLL_INTERVAL, run: () => this.check(token) }));
    } catch (error) {
      if (serial === this.action) this.failed(error);
    } finally {
      stop();
    }
  };

  private async check(token: Pairing) {
    if (this.pairing !== token) return;
    if (performance.now() >= token.deadline) return this.failed(refusal("direct_expired"));
    try {
      const result = await this.send({ kind: "pending", pairing: token.pairing }, "pending");
      if (this.pairing !== token || this.view.busy) return;
      if (performance.now() >= token.deadline) return this.failed(refusal("direct_expired"));
      const { client } = result;
      if (result.expires_at !== token.expires_at) return this.failed(refusal("direct_mismatch"));
      const previous = this.view.question;
      if (previous?.kind === "approve") {
        const old = previous.client;
        if (!client || old.device !== client.device || old.exchange !== client.exchange || old.code !== client.code || old.name !== client.name || old.kind !== client.kind) return this.failed(refusal("direct_mismatch"));
      } else if (client) {
        if (!validName(client.name) || !client.exchange || !client.device || typeof client.code !== "string" || !/^[0-9]{6}$/.test(client.code)) return this.failed(refusal("direct_mismatch"));
        this.update({ question: { kind: "approve", client } });
      }
    } catch (error) {
      if (this.pairing === token && !this.view.busy) this.failed(error);
    }
  }

  decide = async (kind: "approve" | "reject") => {
    const { question, busy } = this.view;
    const token = this.pairing;
    if (!token || busy || question?.kind !== "approve") return;
    if (performance.now() >= token.deadline) return this.failed(refusal("direct_expired"));
    const { device, exchange, code } = question.client;
    this.update({ busy: true });
    this.stopPolling?.();
    this.stopPolling = undefined;
    clearTimeout(this.expiry);
    const { store } = this.daemon;
    // The public event can precede the reply. Hold notices until we know whether this window won.
    const earlier = store.getState().directNotices;
    if (kind === "approve") store.setState({ directNoticeHeld: true });
    let applied = false;
    try {
      await this.send({ kind, pairing: token.pairing, device, exchange, code }, "applied");
      if (this.pairing !== token) return;
      applied = true;
    } catch (error) {
      if (this.pairing === token) this.failed(error, kind);
      return;
    } finally {
      if (kind === "approve") store.setState((state) => {
        const own = applied && state.directNotices.find((item) => item.device === device && !earlier.includes(item));
        return {
          directNoticeHeld: false,
          directNotices: own ? state.directNotices.filter((item) => item !== own) : state.directNotices,
          directNoticeSkip: applied && !own ? device : undefined,
        };
      });
    }
    this.endPairing(false);
    this.update({ busy: false, question: undefined });
    await this.refresh();
  };

  private cancel(pairing: string, report = false) {
    // Never retry a handle on another connection. The daemon also cancels on disconnect.
    const state = this.daemon.store.getState();
    if (!this.readOnly && state.connectionState === "open") {
      void this.daemon.request({ type: "direct", operation: { kind: "cancel", pairing } }).catch((error: unknown) => {
        if (report && this.available()) this.report(error, "cancel");
      });
    }
  }

  private endPairing(cancel: boolean, report = false) {
    this.stopPolling?.();
    this.stopPolling = undefined;
    clearTimeout(this.expiry);
    const token = this.pairing;
    this.pairing = undefined;
    if (token && cancel) this.cancel(token.pairing, report);
  }

  close = () => this.dismiss(true);

  dismiss = (report = false) => {
    this.action++;
    this.issueAfterEnable = undefined;
    this.endPairing(true, report);
    this.update({ busy: false, issuing: false, question: undefined });
  };
}
