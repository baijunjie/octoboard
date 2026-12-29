import Foundation
import OctoboardClient
import Testing
import UIKit

@testable import Octoboard
@testable import OctoboardFeatures

/// The languages the desktop window offers, by Apple's localization identifier.
private let languages = [
  "ar", "de", "en", "es", "fr", "hi", "id", "it", "ja", "ko", "pt", "ru", "th", "tr", "vi", "zh-Hans", "zh-Hant",
]

private let missing = "\u{0}missing"

/// The text of `key` in the table `table` of the localization `language`, or nil when that localization lacks it.
private func text(_ key: String, table: String, language: String) -> String? {
  guard let path = Bundle.main.path(forResource: language, ofType: "lproj"), let bundle = Bundle(path: path) else {
    return nil
  }
  let value = bundle.localizedString(forKey: key, value: missing, table: table)
  return value == missing ? nil : value
}

/// Every key of the app's own table, read from its English localization.
private func appKeys() -> [String]? {
  guard
    let path = Bundle.main.path(forResource: "Localizable", ofType: "strings", inDirectory: nil, forLocalization: "en"),
    let table = NSDictionary(contentsOfFile: path) as? [String: Any]
  else { return nil }
  return Array(table.keys)
}

/// The app-only strings of the devices screens, which each language words itself.
private let deviceKeys = [
  "devices.scanQR", "devices.importFromLink", "devices.enterManually", "devices.continue", "devices.editTitle",
  "devices.hostKey.notPinned", "devices.hostKey.pinDescription", "devices.hostKey.more.clear",
  "devices.cancelConnection", "devices.cancelConnection.title",
  "devices.continueConnection", "connection.remoteDisconnected",
  "devices.scan.unavailable.title", "devices.scan.unavailable.message",
  "devices.scan.hint", "devices.scan.invalid", "devices.error.hostKeyNotConfirmed.title",
  "devices.error.hostKeyNotConfirmed.body", "devices.error.authFailed.body",
  "devices.error.authFailed.keyboardInteractive", "devices.error.passwordNeeded.title",
  "devices.error.passwordNeeded.body", "devices.error.passwordSignInNotOffered.title",
  "devices.error.passwordSignInNotOffered.body", "devices.error.setPath", "devices.error.generations",
  "devices.error.keyRefused.title", "devices.error.keyRefused.body",
  "devices.borrow.option", "devices.borrow.source", "devices.borrow.source.required", "devices.borrow.description",
  "devices.borrow.pending", "devices.borrow.otherUser", "devices.borrow.otherHostKey", "devices.borrow.othersKeep",
  "devices.borrow.offer.subject", "devices.borrow.offer.later", "devices.borrow.notAdded.title",
  "devices.borrow.notAdded.body", "devices.borrow.notAdded.lineMayRemain", "devices.borrow.error.next",
  "devices.borrow.error.otherHost.title", "devices.borrow.error.otherHost.body", "devices.borrow.error.refused.body",
  "devices.borrow.error.unavailable.title", "devices.borrow.error.unavailable.body",
  "devices.deviceKey.notAdded.title", "devices.deviceKey.notAdded.next", "devices.keyFile.locked.body",
  "devices.keyFile.locked.leftover", "devices.settings.title", "devices.settings.notHere", "devices.settings.askAgent",
  "devices.settings.desktopOnly",
]

/// The shared strings the devices screens and the failure messages use.
private let sharedDeviceKeys = [
  "common.add", "common.cancel", "common.clear", "common.edit", "common.paste", "common.remove", "common.save",
  "error.details", "error.acknowledge", "statusItem.disconnect", "settings.about.version", "remoteDaemons.add",
  "remoteDaemons.connect", "remoteDaemons.connectLabel", "remoteDaemons.state.connected",
  "remoteDaemons.state.connecting", "remoteDaemons.state.notConnected", "remoteDaemons.removeTitle",
  "remoteDaemons.removeSubject", "settings.title", "settings.section.agentPermissions", "settings.section.accounts",
  "settings.section.trustedFolders",
  "remoteDaemons.removeMessage", "remoteDaemons.removeMessage.deviceKey", "remoteDaemons.listFailedTitle",
  "remoteDaemons.removeFailedTitle",
  "remoteDaemons.form.section.connection", "remoteDaemons.form.section.advanced", "remoteDaemons.form.name",
  "remoteDaemons.form.name.placeholder", "remoteDaemons.form.host", "remoteDaemons.form.host.required",
  "remoteDaemons.form.port", "remoteDaemons.form.port.invalid", "remoteDaemons.form.user",
  "report.invalid.required", "remoteDaemons.form.octoboardd", "remoteDaemons.form.octoboardd.placeholder",
  "remoteDaemons.form.octoboardd.description", "remoteDaemons.form.fingerprint",
  "remoteDaemons.form.fingerprint.description",
  "remoteDaemons.form.saveFailedTitle", "remoteDaemons.form.details.description",
  "remoteDaemons.form.details.invalid", "remoteDaemons.secret.password.title", "remoteDaemons.secret.password.label",
  "remoteDaemons.secret.password.placeholder", "remoteDaemons.secret.passphrase.placeholder",
  "remoteDaemons.secret.subject", "remoteDaemons.secret.description", "remoteDaemons.secret.password.required",
  "remoteDaemons.hostKey.title", "remoteDaemons.hostKey.subject",
  "remoteDaemons.hostKey.matchOnly", "remoteDaemons.hostKey.more.compare", "remoteDaemons.hostKey.more.pin",
  "remoteDaemons.prompt.learnMore", "remoteDaemons.deviceKey.offer.title", "remoteDaemons.noDaemon.title",
  "remoteDaemons.noDaemon.subject",
  "remoteDaemons.noDaemon.message", "remoteDaemons.noDaemon.confirm", "remoteDaemons.applicationNotRunning.title",
  "remoteDaemons.applicationNotRunning.subject", "remoteDaemons.applicationNotRunning.message",
  "remoteDaemons.notFound.title", "remoteDaemons.notFound.description", "remoteDaemons.notFound.tried",
  "remoteDaemons.mismatch.title", "remoteDaemons.mismatch.subject", "remoteDaemons.mismatch.older",
  "remoteDaemons.mismatch.newer", "remoteDaemons.error.failed.title", "remoteDaemons.error.hostKeyMismatch.title",
  "remoteDaemons.error.hostKeyMismatch.body", "remoteDaemons.error.hostKeyMismatch.remedy",
  "remoteDaemons.error.hostKeyMismatch.details", "remoteDaemons.error.unreachable.title",
  "remoteDaemons.error.unreachable.body", "remoteDaemons.error.authFailed.title",
  "remoteDaemons.error.authFailed.body.keyText",
  "remoteDaemons.error.noOwnerEndpoint.title", "remoteDaemons.error.noOwnerEndpoint.body",
  "remoteDaemons.error.endpointUnreachable.title", "remoteDaemons.error.endpointUnreachable.body",
  "remoteDaemons.error.startFailed.title", "remoteDaemons.error.startFailed.body",
]

@Suite struct LocalizationTests {
  @Test(arguments: languages)
  func sharedInputPromptsAreBundled(language: String) {
    for key in [
      "composer.placeholder", "dialog.session.prefixPlaceholder", "dialog.workspace.namePlaceholder",
      "dialog.project.namePlaceholder",
      "shellTerminal.renameDialog.namePlaceholder",
      "scheduledTasks.form.prompt.placeholder",
      "memory.field.summaryPlaceholder", "memory.field.contentPlaceholder", "memory.project.field.contentPlaceholder",
    ] {
      #expect(text(key, table: "Shared", language: language) != nil, "\(key) in \(language)")
    }
  }

  @Test func theBundleIsLocalizedInEveryLanguage() {
    #expect(Set(languages).isSubset(of: Set(Bundle.main.localizations)))
  }

  @Test func theLanguagePickerOffersEveryAppLocalization() {
    #expect(Set(ClientSettings.languages.map { Localizer.appleLocalization($0.tag) }) == Set(languages))
  }

  @Test(arguments: languages)
  func everyAppStringIsTranslated(language: String) throws {
    let keys = try #require(appKeys())
    #expect(keys.contains("placeholder.message"))
    for key in keys {
      #expect(text(key, table: "Localizable", language: language) != nil, "\(key) in \(language)")
    }
    let english = text("placeholder.message", table: "Localizable", language: "en")
    #expect(english != text("placeholder.message", table: "Localizable", language: language) || language == "en")
  }

  @Test(arguments: languages)
  func theSessionsTabUsesTheSharedSessionsWording(language: String) throws {
    let shared = try #require(text("sidebar.sessions", table: "Shared", language: language))
    #expect(text("home.sessions", table: "Localizable", language: language) == shared)
    let l = Localizer(language: language)
    #expect(l.sessionsTabTitle(split: true, waitingCount: 0) == shared)
    #expect(l.sessionsTabTitle(split: true, waitingCount: 1) == "\(shared) 👋")
    #expect(l.sessionsTabTitle(split: true, waitingCount: 3) == "\(shared) 👋")
    #expect(l.sessionsTabTitle(split: false, waitingCount: 3) == shared)
    let status = l.shared("session.status.waitingUser")
    let spoken = l.app("home.sessions.waiting", shared, status, l.number(3))
    #expect(spoken.contains(shared) && spoken.contains(status) && spoken.contains(l.number(3)))
    if language == "zh-Hans" { #expect(spoken == "会话，3 个会话等你回应") }
  }

  @Test(arguments: ["zh-Hans", "zh-Hant"])
  func theChineseSessionViewHasTheSameNameThroughoutTheApp(language: String) throws {
    let name = language == "zh-Hans" ? "会话视窗" : "工作階段視窗"
    let label = try #require(text("settings.conversationFontSize.label", table: "Localizable", language: language))
    #expect(label.contains(name))
    for key in ["terminal.loading", "history.unavailable.remedy", "daemon.trust_answer_failed.recovery"] {
      let translation = try #require(text(key, table: "Shared", language: language))
      #expect(translation.contains(name), "\(key) in \(language)")
    }
  }

  @Test(arguments: languages)
  func everyDevicesStringIsTranslated(language: String) {
    for key in deviceKeys {
      let translated = text(key, table: "Localizable", language: language)
      #expect(translated != nil, "\(key) in \(language)")
      #expect(
        language == "en" || translated != text(key, table: "Localizable", language: "en"), "\(key) in \(language)")
    }
  }

  @Test(arguments: languages)
  func theDesktopOnlySettingsNoticeNeedsNoList(language: String) throws {
    let key = "devices.settings.desktopOnly"
    let notice = try #require(text(key, table: "Localizable", language: language))
    #expect(!notice.isEmpty)
    #expect(!notice.contains("%@"))
    #expect(!notice.contains("%1$@"))
  }

  @Test(arguments: languages)
  func theSharedDevicesStringsAreThere(language: String) {
    for key in sharedDeviceKeys {
      #expect(text(key, table: "Shared", language: language) != nil, "\(key) in \(language)")
    }
  }

  @Test(arguments: ["NSCameraUsageDescription", "NSFaceIDUsageDescription", "NSLocalNetworkUsageDescription"])
  func thePurposeStringIsLocalized(key: String) {
    #expect(Bundle.main.object(forInfoDictionaryKey: key) != nil)
    for language in languages {
      #expect(text(key, table: "InfoPlist", language: language) != nil, "\(language)")
    }
  }

  @Test(arguments: languages)
  func theSharedStringsTheAppUsesAreThere(language: String) {
    for key in ["session.status.waitingUser", "titleBar.files.show", "connection.reconnecting", "error.title"] {
      #expect(text(key, table: "Shared", language: language) != nil, "\(key) in \(language)")
    }
  }

  @Test(arguments: languages)
  func everyAgentHasItsSharedLabel(language: String) {
    for id in GeneratedBrand.agentMarkIDs {
      #expect(text("provider.\(id).label", table: "Shared", language: language) != nil, "\(id) in \(language)")
    }
  }
}

@Suite struct BrandTests {
  @Test func theAccentColourIsInTheAssetCatalog() {
    #expect(UIColor(named: "AccentColor") != nil)
  }

  @Test func everyAgentMarkIsInTheAssetCatalog() {
    #expect(!GeneratedBrand.agentMarkIDs.isEmpty)
    for id in GeneratedBrand.agentMarkIDs {
      #expect(UIImage(named: "AgentMark/\(id)") != nil, "\(id)")
      for style in [UIUserInterfaceStyle.light, .dark] {
        let traits = UITraitCollection(userInterfaceStyle: style)
        let menu = UIImage(named: "AgentMenuMark/\(id)", in: .main, compatibleWith: traits)
        #expect(menu?.size == CGSize(width: 16, height: 16), "\(id)")
        #expect(menu?.renderingMode == .alwaysOriginal, "\(id)")
      }
    }
  }

  @Test func everyAgentColourIsInTheAssetCatalogForBothAppearances() throws {
    #expect(!GeneratedBrand.agentColourIDs.isEmpty)
    #expect(Set(GeneratedBrand.agentColourIDs).isSubset(of: GeneratedBrand.agentMarkIDs))
    for id in GeneratedBrand.agentColourIDs {
      let colour = try #require(UIColor(named: "AgentColour/\(id)"), "\(id)")
      // Every provider module with a colour declares another one for the dark appearance.
      let light = colour.resolvedColor(with: UITraitCollection(userInterfaceStyle: .light))
      let dark = colour.resolvedColor(with: UITraitCollection(userInterfaceStyle: .dark))
      #expect(light != dark, "\(id)")
    }
  }
}
