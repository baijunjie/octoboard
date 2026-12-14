import type { KeyOf, MessageKey } from "../i18n/catalog";

/** The lines of the menu bar icon's menu that the macOS menu words differently from the Windows flyout and the Linux
 * popup, by the message each replaces: the macOS menu takes Apple's Title Case, and names this computer and the
 * browser in Apple's words. A variant has the placeholders and plural categories of the message it replaces
 * (`catalog.test.ts` checks). */
export const MACOS_MENU_KEYS = {
  "statusItem.open": "statusItem.macos.open",
  "statusItem.restart": "menu.restart",
  "statusItem.quit": "statusItem.macos.quit",
  "statusItem.disconnect": "statusItem.macos.disconnect",
  "statusItem.thisPc": "statusItem.thisMac",
  "remoteDaemons.browser.open": "statusItem.macos.openInBrowser",
  "session.status.waitingUser": "statusItem.macos.status.waitingUser",
  "session.status.paused": "statusItem.macos.status.paused",
  "session.status.done": "statusItem.macos.status.done",
  "session.status.idle": "statusItem.macos.status.idle",
  "updates.notice.downloading": "statusItem.macos.downloading",
  "statusItem.updateAvailable": "statusItem.macos.updateAvailable",
  "settings.updates.check": "statusItem.macos.updatesCheck",
  "statusItem.updatesCheckVersion": "statusItem.macos.updatesCheckVersion",
  "statusItem.more": "statusItem.macos.more",
  "statusItem.noListedSessions": "statusItem.macos.noListedSessions",
  "statusItem.quota": "statusItem.macos.quota",
  "statusItem.quota.notLoggedIn": "statusItem.macos.quota.notLoggedIn",
  "statusItem.quota.stale": "statusItem.macos.quota.stale",
  "statusItem.quota.detail": "statusItem.macos.quota.detail",
  "statusItem.quota.detailNoReset": "statusItem.macos.quota.detailNoReset",
  "quota.loading": "statusItem.macos.quota.loading",
  "quota.unavailable": "statusItem.macos.quota.unavailable",
  "quota.usedUp": "statusItem.macos.quota.usedUp",
  "quota.updatedNow": "statusItem.macos.quota.updatedNow",
  "quota.resetsIn": "statusItem.macos.quota.resetsIn",
  "quota.resetsNow": "statusItem.macos.quota.resetsNow",
  "quota.window.weeklyAll": "statusItem.macos.quota.window.weeklyAll",
  "quota.window.weeklyModel": "statusItem.macos.quota.window.weeklyModel",
  "quota.window.sessionModel": "statusItem.macos.quota.window.sessionModel",
  "quota.window.monthlyModel": "statusItem.macos.quota.window.monthlyModel",
  "accountChoice.disabled.reason": "statusItem.macos.quota.disabled",
} as const satisfies Partial<Record<MessageKey, MessageKey>>;

/** The message a menu line is worded with: the macOS variant of `key` on macOS, `key` itself elsewhere. A variant has
 * the placeholders of the message it replaces (`catalog.test.ts` checks), so it is typed as the same message. */
export function menuKey<K extends MessageKey>(macos: boolean, key: K): K {
  return macos && key in MACOS_MENU_KEYS ? MACOS_MENU_KEYS[key as keyof typeof MACOS_MENU_KEYS] as K : key;
}

/** `menuKey` as a function for the shared formatters, which take the surface's choice of message in. */
export const menuKeyOf = (macos: boolean): KeyOf => (key) => menuKey(macos, key);
