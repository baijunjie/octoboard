import { appConfig } from "../../appConfig";
import type { AvailableUpdate } from "../../platform";
import type { Step } from "../../fixtures/interact";
import { PROTOCOL_GENERATION, type DaemonUpdateAvailable, type DaemonUpdateCheck, type DaemonUpdateManual } from "../../protocol";
import type { Scenario } from "../scenario";
import { withCliStatus } from "../../fixtures/fixtureAgentClis";
import { FIXTURE_DAEMON_INSTALL_STARTED_AT, FIXTURE_DAEMON_VERSION, SAMPLE, agentCliStatusOf, agentCliUpdateOf, daemonUpdateOf, minutesAgo, sessionOf, shellTerminalOf, snapshotState } from "../../fixtures/builders";

import { daemonGreeted, daemonUpdateStatusUpdated } from "./liveChanges";

const GROUP = "Updates";

const { console: console_, web, sessions } = SAMPLE;

// What the update scenarios sit over. The first state has only idle sessions, which no restart is held up by unless
// the daemon lists them as interrupted; the restart states have a working session, a waiting one and a busy shell.
const idle = sessions.filter(({ status }) => status === "idle");
const busyShell = shellTerminalOf("sh-dev", web, "pnpm dev", 1, { busy: true });
const quiet = snapshotState({ consoles: [console_], projects: [web], sessions: idle });
const bothRunning = snapshotState({ consoles: [console_], projects: [web], sessions, shellTerminals: [busyShell] });
// A restart that cannot carry seven working sessions over, for the list that names four and gathers the rest.
const manySessions = ["Fix the summary layout", "Add idempotency keys", "Migrate the build to Vite", "Speed up the search index", "Rework the result ranking", "Document the export format", "Tidy the settings dialog"]
  .map((title, i) => sessionOf(`s-many-${i}`, console_.id, web.id, title, "working"));
// Two sessions, one working and one idle, for the restart whose answer could not be had: it names every running session.
const workingAndIdle = snapshotState({ consoles: [console_], projects: [web], sessions: sessions.filter(({ id }) => id === "s-web-1" || id === "s-web-2") });
const manyRunning = snapshotState({ consoles: [console_], projects: [web], sessions: manySessions });
const reconnecting = snapshotState({ consoles: [console_], projects: [web], sessions: idle, connectionState: "reconnecting" });

const newer: AvailableUpdate = { version: "0.2.0" };

// The daemon's own update, for a browser tab whose daemon updates itself: the same offer as the desktop updater's, as the
// daemon's status holds it.
const daemonOffer: DaemonUpdateAvailable = { version: newer.version, holder_floor: "0.1.0", channel: "stable" };
const foundOffer: DaemonUpdateCheck = { outcome: "available", at: minutesAgo(25), error: null, detail: null };
// Where a daemon that cannot write to its own folder would have put the new executable, and the command it hands over
// for installing by hand: the install script from the site the daemon was built with, told that folder.
const NOT_WRITABLE: DaemonUpdateManual = {
  reason: "not_writable",
  path: "/usr/local/bin/octoboardd",
  command: `curl --proto '=https' --tlsv1.2 -fsSL ${appConfig.websiteUrl}/install.sh | sh -s -- --bin-dir /usr/local/bin`,
};
const browserQuiet = (daemonUpdate: ReturnType<typeof daemonUpdateOf>) => snapshotState({ consoles: [console_], projects: [web], sessions: idle, daemonUpdate });
const daemonInstalled = daemonUpdateOf({ phase: "installed", installed: { version: "0.2.0", holder_floor: "0.1.0" }, last_check: foundOffer });
// An update installed and waiting for a restart while Claude Code's CLI is being updated, which the daemon would refuse the
// restart for: the window holds Restart now back. The other agents' CLIs are current, as in any scenario.
const restartBlockedByAgentUpdate = (): Scenario["state"] =>
  withCliStatus(browserQuiet(daemonInstalled), agentCliStatusOf("claude", { install_method: "npm", latest_version: "2.1.320", update: agentCliUpdateOf() }));
const REPLACE_FAILED = "rename /usr/local/bin/.octoboardd.update-4242 to /usr/local/bin/octoboardd: Permission denied (os error 13)";

const FAILED_CHECK = "error sending request for url (https://updates.octoboard.example/stable/latest.json): error trying to connect: dns error: failed to lookup address information";

/** Selects an idle session, so the notice sits under a terminal as it does in use. */
const openSession: Step = (ui) => ui.press(ui.session("Update the dependencies"));
/** Settings on its Updates section, where the version, the update controls, the automatic check and the channel are. */
const openSettings: Step = async (ui) => {
  await ui.press(ui.t("rail.settings"));
  await ui.press(ui.t("settings.section.updates"));
};
const downloadAndInstall: Step = (ui) => ui.press(ui.t("updates.notice.install"), "update");
const railDownloadAndInstall: Step = (ui) => ui.press(ui.t("updates.notice.install"), "rail");
const restartNow: Step = (ui) => ui.press(ui.t("updates.notice.restart"), "update");

export const updateScenarios: Scenario[] = [
  {
    id: "updates-notice-available",
    group: GROUP,
    category: "normal",
    title: "Update notice, a newer version found",
    description:
      "A strip along the bottom edge under the terminal, with What is new, Download and install and Later. An accent upgrade button with a circled upward arrow also sits directly above Settings in the rail. Choose Phone (390px) to see the notice wrap and the rail inside the sidebar drawer.",
    state: quiet,
    updater: { check: newer, checked: true },
    steps: [openSession],
  },
  {
    id: "updates-rail-available",
    group: GROUP,
    category: "normal",
    title: "Rail upgrade button after the notice is put off",
    description: "The bottom notice is hidden, but the accent upgrade button with a circled upward arrow remains directly above Settings. Its tooltip names version 0.2.0. Pressing it downloads and installs the update, then checks whether the sessions can be handed over before restarting.",
    state: quiet,
    updater: { check: newer, checked: true },
    steps: [openSession, (ui) => ui.press(ui.t("updates.notice.dismiss")), (ui) => ui.hoverTooltip(ui.t("updates.notice.install"), ui.t("updates.notice.install") + ui.t("updates.notice.available", { version: newer.version }))],
  },
  {
    id: "updates-notice-downloading-unknown-size",
    group: GROUP,
    category: "normal",
    title: "Update notice, downloading, size unknown",
    description: "The bottom strip has an indeterminate progress bar and no percentage or dismissal. Above Settings, the upgrade button holds an indeterminate download ring and takes no further presses.",
    state: quiet,
    updater: { check: newer, checked: true, install: { progress: { downloaded: 3_400_000 }, ends: "pending" } },
    steps: [openSession, railDownloadAndInstall],
  },
  {
    id: "updates-notice-downloading-percent",
    group: GROUP,
    category: "normal",
    title: "Update notice, downloading, with a percentage",
    description: "The bottom strip shows a download bar filled to 45%. Above Settings, the upgrade button shows the same progress as a circular ring; its tooltip names the version and percentage, and the pending button takes no further presses.",
    state: quiet,
    updater: { check: newer, checked: true, install: { progress: { downloaded: 18_555_000, total: 41_234_567 }, ends: "pending" } },
    steps: [openSession, railDownloadAndInstall],
  },
  {
    id: "updates-notice-installed",
    group: GROUP,
    category: "normal",
    title: "Update notice, installed, waiting for a restart",
    description: "An installed update the page did not start waits for a restart, with Restart now and Later in the bottom strip. The rail's entry is now a power icon with the installed version in its tooltip.",
    state: browserQuiet(daemonInstalled),
    steps: [openSession],
  },
  {
    id: "updates-rail-installed",
    group: GROUP,
    category: "normal",
    title: "Rail restart button after the installed notice is put off",
    description: "The installed update's bottom notice is hidden with Later. The rail still offers Restart now above Settings, with the installed version in its tooltip. Pressing it checks whether the sessions can be handed over before restarting.",
    state: browserQuiet(daemonInstalled),
    steps: [openSession, (ui) => ui.press(ui.t("updates.notice.later")), (ui) => ui.hoverTooltip(ui.t("updates.notice.restart"), ui.t("updates.notice.restart") + ui.t("updates.notice.installed", { version: newer.version }))],
  },
  {
    id: "updates-settings-idle",
    group: GROUP,
    category: "normal",
    title: "Updates section before any check, automatic checks off",
    description: "Settings opens on Updates, which sits directly above About. No check has run yet, and none will by itself: the Version row only says which version is in use, with the What is new link button (an external-link icon, opening the running version's release page) and Check for updates beside it. Under the sentence is an empty line, kept so the row does not change height once a check has ended. Below are the Check for updates automatically switch, off, whose description says that turning it on lets the application check in the background, and the Update channel row. Choose Phone (390px) to see the controls move beneath their descriptions, end-aligned.",
    state: quiet,
    preferences: { updateAutoCheck: false },
    updater: {},
    steps: [openSettings],
  },
  {
    id: "updates-settings-up-to-date",
    group: GROUP,
    category: "normal",
    title: "Updates section, up to date, automatic checks on, Stable channel",
    description: "The whole Updates section on the desktop application: the Version row saying this version is the latest on the channel, with \"Last checked just now\" under it and What is new and Check for updates beside it, the Check for updates automatically switch on, and the Update channel row with Stable chosen. Choose Phone (390px) to see the Update channel select stretch across the row beneath its description.",
    state: quiet,
    updater: { checked: true },
    steps: [openSettings],
  },
  {
    id: "updates-settings-checking",
    group: GROUP,
    category: "normal",
    title: "Updates section while a check runs, an earlier check on record",
    description: "The Version row says it is checking for updates and keeps \"Last checked 25 minutes ago\" under it, so the row is as tall as when no check runs; What is new stays beside Check for updates, which shows its pending spinner. The channel is Stable, the default.",
    state: browserQuiet(daemonUpdateOf({ phase: "checking", last_check: { outcome: "up_to_date", at: minutesAgo(25), error: null, detail: null } })),
    steps: [openSettings],
  },
  {
    id: "updates-settings-available",
    group: GROUP,
    category: "normal",
    title: "Updates section with a newer version, notice put off",
    description: "The notice was put off with its Later icon. The Version row names the available version and the running one. What is new opens the available version's release notes. Check for updates is still available alongside Download and install.",
    state: quiet,
    updater: { check: newer, checked: true },
    steps: [(ui) => ui.press(ui.t("updates.notice.dismiss")), openSettings],
  },
  {
    id: "updates-settings-downloading",
    group: GROUP,
    category: "normal",
    title: "Updates section while downloading",
    description: "The Version row says it is downloading the version, and under that sentence a progress bar named by it is filled to 45% with the percentage at its end, on the line that normally shows the last check's time. What is new opens that version's release notes. Check for updates is unavailable during the download, and Download and install shows its pending spinner. The update notice is still visible behind Settings.",
    state: quiet,
    updater: { check: newer, checked: true, install: { progress: { downloaded: 18_555_000, total: 41_234_567 }, ends: "pending" } },
    steps: [downloadAndInstall, openSettings],
  },
  {
    id: "updates-settings-downloading-unknown-size",
    group: GROUP,
    category: "normal",
    title: "Updates section while downloading, size unknown",
    description: "The progress bar under the Version row's sentence is indeterminate and has no percentage after it; the row is the same height as with a known size.",
    state: quiet,
    updater: { check: newer, checked: true, install: { progress: { downloaded: 3_400_000 }, ends: "pending" } },
    steps: [downloadAndInstall, openSettings],
  },
  {
    id: "updates-settings-installed",
    group: GROUP,
    category: "normal",
    title: "Updates section waiting for a restart",
    description: "The notice was hidden with Later; the Version row still says the version takes effect after a restart and offers What is new, for the installed version, and Restart now. The same row when the installed version is not known to this window names no version and has no What is new.",
    state: browserQuiet(daemonInstalled),
    steps: [(ui) => ui.press(ui.t("updates.notice.later")), openSettings],
  },
  {
    id: "updates-restart-sessions-and-terminals",
    group: GROUP,
    category: "normal",
    title: "Restart held up by sessions and a terminal",
    description: "The finished download opens a restart confirmation: two sessions cannot be carried over, and a terminal is busy. The dialog names the sessions, says what will be interrupted, and offers Restart and Later.",
    state: bothRunning,
    handover: { sessions: ["s-web-1", "s-web-2"], shellTerminals: [busyShell.id] },
    updater: { check: newer, checked: true },
    steps: [downloadAndInstall],
  },
  {
    id: "updates-restart-idle-session",
    group: GROUP,
    category: "normal",
    title: "Restart interrupting an idle session",
    description: "The confirmation opens although nothing is working: it says the restart interrupts the sessions below, names the one idle session and ends with \"Everything else keeps running.\". The working and waiting sessions are carried over and the busy terminal runs on, so none is named.",
    state: bothRunning,
    handover: { sessions: ["s-web-2"] },
    updater: { check: newer, checked: true },
    steps: [downloadAndInstall],
  },
  {
    id: "updates-restart-terminals-only",
    group: GROUP,
    category: "normal",
    title: "Restart held up by a terminal alone",
    description: "No session list: the message says some terminals are still running something and that restarting ends it, followed by \"Everything else keeps running.\". The working and waiting sessions are carried over, so none is named.",
    state: bothRunning,
    handover: { shellTerminals: [busyShell.id] },
    updater: { check: newer, checked: true },
    steps: [downloadAndInstall],
  },
  {
    id: "updates-restart-many-sessions",
    group: GROUP,
    category: "normal",
    title: "Restart interrupting seven sessions",
    description: "The list names four sessions and gathers the other three in its last row, \"and 3 more\", set level with the titles above it (past the status glyph and the agent icon); \"Everything else keeps running.\" follows below the list.",
    state: manyRunning,
    handover: { sessions: manySessions.map(({ id }) => id) },
    updater: { check: newer, checked: true },
    steps: [downloadAndInstall],
  },
  {
    id: "updates-daemon-settings",
    group: GROUP,
    category: "normal",
    title: "Updates section in a browser, up to date",
    description: "The Updates section where there is no desktop application and the daemon updates itself, the way a browser tab sees it: the Version row says this version, the daemon's, is the latest on the channel, \"Last checked 25 minutes ago\" under it and What is new and Check for updates beside it; the Check for updates automatically switch is on and the Update channel row has Stable chosen. It is the same section as the desktop application's, directly above About, and the rows keep working: the switch and the channel change at once.",
    state: browserQuiet(daemonUpdateOf({ last_check: { outcome: "up_to_date", at: minutesAgo(25), error: null, detail: null } })),
    steps: [openSettings],
  },
  {
    id: "updates-daemon-notice-not-writable",
    group: GROUP,
    category: "normal",
    title: "Update notice, the daemon cannot replace itself",
    description: "The rail entry opens Updates in Settings for the install command. The strip names the version and says the application cannot replace its own file and that the owner of that file's folder has to run the install command on the machine the application runs on. It has What is new, Copy install command and the Later icon, and no Download and install; Copy install command copies the command with the executable's folder after --bin-dir. Choose Phone (390px) to see the sentence and the three controls wrap.",
    state: browserQuiet(daemonUpdateOf({ available: daemonOffer, manual: NOT_WRITABLE, last_check: foundOffer })),
    steps: [openSession],
  },
  {
    id: "updates-daemon-settings-not-writable",
    group: GROUP,
    category: "normal",
    title: "Updates section, the daemon cannot replace itself",
    description: "The notice was put off with its Later icon. The Version row says the newer version is available but that the application cannot replace the executable at its path, with What is new beside it and no Download and install button, and Check for updates in its place. The row also says the owner of the executable's folder has to run the install command on that machine. Under the row, the Install command label and the command (ending in --bin-dir and the folder) in its own block, which carries a copy button; the command is long enough to wrap in a narrow window, and it wraps without being cut off.",
    state: browserQuiet(daemonUpdateOf({ available: daemonOffer, manual: NOT_WRITABLE, last_check: foundOffer })),
    steps: [(ui) => ui.press(ui.t("updates.notice.dismiss")), openSettings],
  },
  {
    id: "updates-daemon-reload",
    group: GROUP,
    category: "normal",
    title: "Reload bar, the daemon now runs another version",
    description: "The rail upgrade entry is absent. This page was loaded for the daemon's own version, which has since restarted into 0.2.0, as another tab's restart does: the strip along the bottom edge carries a refresh icon, the sentence that the application was updated to 0.2.0 and the page is to be reloaded, and Reload. It has no Later icon: the page is out of date until it is reloaded, and nothing reloads by itself.",
    state: browserQuiet(daemonUpdateOf()),
    steps: [
      openSession,
      daemonGreeted(PROTOCOL_GENERATION, "0.2.0"),
    ],
  },
  {
    id: "updates-daemon-updated-toast",
    group: GROUP,
    category: "normal",
    title: "Toast after the daemon updated itself",
    description: "The window opens on a daemon that started by replacing an earlier version with this page's own: a toast says the application was updated to this page's own version, with a What is new link to that version's release page. It is told once per browser for each version, and the toast goes by itself after a few seconds (open the scenario again to see it).",
    state: snapshotState({ consoles: [console_], projects: [web], sessions: idle, daemon: { version: FIXTURE_DAEMON_VERSION, generation: PROTOCOL_GENERATION }, daemonUpdate: daemonUpdateOf({ updated_from: "0.0.9" }) }),
  },
  {
    id: "updates-daemon-restart-confirmation",
    group: GROUP,
    category: "normal",
    title: "Restart into an installed update, in a browser",
    description: "Restart now of the notice, pressed in a browser tab where no desktop application owns the daemon, asks the same confirmation: it says the restart interrupts the sessions below, names two (one working, one idle) and ends with \"Everything else keeps running.\". The notice that offered the restart is under the dialog's veil.",
    state: snapshotState({
      consoles: [console_],
      projects: [web],
      sessions,
      daemonUpdate: daemonInstalled,
    }),
    handover: { sessions: ["s-web-1", "s-web-2"] },
    steps: [restartNow],
  },
  {
    id: "updates-daemon-notice-restart-blocked",
    group: GROUP,
    category: "normal",
    title: "Update notice, installed, restart held back by an agent's update",
    description: "An agent's CLI is being updated, so the strip says the version is installed and to restart when the agent update finishes. Restart now is faded, as an unavailable button is, and still legible on the accent strip; hovering it gives the reason alone as its tooltip, with no heading. The mouse rests on the rail's restart icon, faded the same way, whose tooltip is that same reason, not the longer installed message it carries while available. Later is as in the ordinary installed strip. Pressing either faded Restart now does nothing.",
    state: restartBlockedByAgentUpdate(),
    steps: [openSession, (ui) => ui.hoverTooltip(ui.t("updates.notice.restart"), ui.t("updates.restartBlocked"), "rail")],
  },
  {
    id: "updates-daemon-settings-restart-blocked",
    group: GROUP,
    category: "normal",
    title: "Updates section, installed, restart held back by an agent's update",
    description: "The notice was hidden with Later. The Version row says the version is installed and to restart when the agent update finishes, with What is new beside Restart now, which is faded as an unavailable button is: it is still focusable, takes no press, and its tooltip on hover or focus gives the reason.",
    state: restartBlockedByAgentUpdate(),
    steps: [(ui) => ui.press(ui.t("updates.notice.later")), openSettings],
  },
  {
    id: "updates-restart-uncertain",
    group: GROUP,
    category: "exceptional",
    title: "Restart, what the update keeps running could not be checked",
    description: "The answer is not known, so the message says it could not check which sessions keep running through the update and that the sessions below may be interrupted. Both running sessions are named, working and idle alike, then \"Terminals that cannot be reached right now may end too.\" for the terminals the daemon reported as unreachable; no \"Everything else keeps running.\" line follows.",
    state: workingAndIdle,
    handover: { known: false, sessions: ["s-web-1", "s-web-2"], unreachedShellTerminals: ["sh-unreached"] },
    updater: { check: newer, checked: true },
    steps: [downloadAndInstall],
  },
  {
    id: "updates-restart-unreached-terminals",
    group: GROUP,
    category: "exceptional",
    title: "Restart, terminals that cannot be reached",
    description: "The only reason to ask is terminals of a holder the daemon cannot reach right now: the message alone says they cannot be reached and that restarting may end what they run. No session is named and there is no \"Everything else keeps running.\" line, since nothing says what else is safe.",
    state: bothRunning,
    handover: { unreachedShellTerminals: ["sh-unreached"] },
    updater: { check: newer, checked: true },
    steps: [downloadAndInstall],
  },
  {
    id: "updates-restart-unnamed-and-unreached",
    group: GROUP,
    category: "exceptional",
    title: "Restart, sessions the window cannot name and unreachable terminals",
    description: "Under the message about the interrupted sessions, one named session and a row \"and 2 more\" for two sessions the window holds no title for, then the line \"Terminals that cannot be reached right now may end too.\". \"Everything else keeps running.\" is left out, as the unreached terminals leave that unsaid.",
    state: bothRunning,
    handover: { sessions: ["s-web-1"], unnamedSessions: ["s-unheard-1", "s-unheard-2"], unreachedShellTerminals: ["sh-unreached"] },
    updater: { check: newer, checked: true },
    steps: [downloadAndInstall],
  },
  {
    id: "updates-restart-unnamed-sessions-only",
    group: GROUP,
    category: "exceptional",
    title: "Restart, sessions the window cannot name at all",
    description: "No session list: the message itself states the count, \"Restarting interrupts 3 sessions. You can resume each one after the restart.\", followed by \"Everything else keeps running.\".",
    state: bothRunning,
    handover: { unnamedSessions: ["s-unheard-1", "s-unheard-2", "s-unheard-3"] },
    updater: { check: newer, checked: true },
    steps: [downloadAndInstall],
  },
  {
    id: "updates-notice-with-connection-banner",
    group: GROUP,
    category: "exceptional",
    title: "Update notice above the connection banner",
    description: "The update strip sits directly above the reconnecting banner, each in its own colour, and the terminal ends above both.",
    state: reconnecting,
    updater: { check: newer, checked: true },
    steps: [openSession],
  },
  {
    id: "updates-settings-check-failed",
    group: GROUP,
    category: "exceptional",
    title: "Updates section after a check that did not finish",
    description: "An automatic check failed with nothing raised over the window: the Version row's sentence is only the running version, \"Last checked just now\" is under it, and a warning triangle (named \"Last update check\") sits between What is new and Check for updates, beside the button it is about. Its popover is shown in the next scenario. The mark is announced when an automatic check fails while Settings is open, even after an earlier check was pressed, but not when the latest check was the one pressed in the row, as the error alert dialog does that.",
    state: quiet,
    updater: { check: { error: FAILED_CHECK }, checked: true },
    steps: [openSettings],
  },
  {
    id: "updates-settings-check-failed-details",
    group: GROUP,
    category: "exceptional",
    title: "Updates section, why the last check did not finish",
    description: "The mouse rests on the warning triangle between What is new and Check for updates: its popover opens above it with no click and no focus taken, with the title sentence, then \"It is not known whether a newer version exists.\", then \"Press Check for updates to try again.\" with the button's name as a chip and no button of its own.",
    state: quiet,
    updater: { check: { error: FAILED_CHECK }, checked: true },
    steps: [openSettings, (ui) => ui.hoverStatusMark(ui.t("settings.updates.checkFailed.mark"))],
  },
  {
    id: "updates-error-check",
    group: GROUP,
    category: "exceptional",
    title: "Alert, checking for updates failed",
    description: "Check for updates pressed in Settings > Updates failed: the alert stays until acknowledged, says the check failed and to check the connection, and keeps the updater's own text behind its disclosure. A download that fails part-way uses the same alert, pointing at the connection and the disk space.",
    state: quiet,
    updater: { check: { error: FAILED_CHECK } },
    steps: [openSettings, (ui) => ui.press(ui.t("settings.updates.check"))],
  },
  {
    id: "updates-error-install-gone",
    group: GROUP,
    category: "exceptional",
    title: "Alert, the update is no longer there to install",
    description:
      "Download and install was refused because the shell no longer holds the update: the alert says it is no longer available to install and advises checking for updates again, with no raw text behind a disclosure. The notice that offered it is gone from under the alert.",
    state: quiet,
    updater: { check: newer, checked: true, install: { ends: "gone" } },
    steps: [openSession, downloadAndInstall],
  },
  {
    id: "updates-daemon-error-install-failed",
    group: GROUP,
    category: "exceptional",
    title: "Alert, the daemon could not put the update in place",
    description: "Download and install was pressed and the daemon's download ended in failure: the alert stays until acknowledged, says the update could not be put in place and the installed daemon was not changed, and keeps the daemon's own text behind its disclosure. It gives no advice to check the connection or the disk, which would not help here. The notice that offered the update is back under it.",
    state: browserQuiet(daemonUpdateOf({ available: daemonOffer, last_check: foundOffer })),
    steps: [
      openSession,
      downloadAndInstall,
      daemonUpdateStatusUpdated(() =>
        daemonUpdateOf({
          available: daemonOffer,
          last_check: foundOffer,
          install: { state: "failed", started_at: FIXTURE_DAEMON_INSTALL_STARTED_AT, finished_at: Date.now(), error: "daemon_update_replace_failed", detail: REPLACE_FAILED },
        }),
      ),
    ],
  },
  {
    id: "updates-daemon-error-restart-blocked",
    group: GROUP,
    category: "exceptional",
    title: "Alert, restart refused while an agent is updated",
    description: "An agent's CLI began updating after Restart now was pressed, so the window could not have held the button back: nothing restarts, and an alert titled Cannot restart stays until acknowledged, saying that an agent is being updated, that restarting now could leave it partly updated, and to try again when the update finishes. It has no details disclosure. The notice that offered the restart is back under it.",
    state: browserQuiet(daemonInstalled),
    daemonRestartError: { code: "agent_update_running", params: {}, message: "an agent's CLI is being updated" },
    steps: [openSession, restartNow],
  },
];
