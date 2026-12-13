import Foundation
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
  "devices.scanQR", "devices.pasteDetails", "devices.enterManually", "devices.continue", "devices.editTitle",
  "devices.state.disconnected", "devices.scan.unavailable.title", "devices.scan.unavailable.message",
  "devices.scan.hint", "devices.scan.invalid", "devices.error.hostKeyNotConfirmed.title",
  "devices.error.hostKeyNotConfirmed.body", "devices.error.authFailed.body",
  "devices.error.authFailed.keyboardInteractive", "devices.error.passwordNeeded.title",
  "devices.error.passwordNeeded.body", "devices.error.passwordSignInNotOffered.title",
  "devices.error.passwordSignInNotOffered.body", "devices.error.setPath", "devices.error.generations",
  "devices.error.keyRefused.title", "devices.error.keyRefused.body",
]

/// The shared strings the devices screens and the failure messages use.
private let sharedDeviceKeys = [
  "common.add", "common.cancel", "common.clear", "common.edit", "common.paste", "common.remove", "common.save",
  "error.details", "error.acknowledge", "statusItem.disconnect", "settings.about.version", "remoteDaemons.add",
  "remoteDaemons.connect", "remoteDaemons.connectLabel", "remoteDaemons.removeTitle", "remoteDaemons.removeSubject",
  "remoteDaemons.removeMessage", "remoteDaemons.listFailedTitle", "remoteDaemons.removeFailedTitle",
  "remoteDaemons.form.section.connection", "remoteDaemons.form.section.advanced", "remoteDaemons.form.name",
  "remoteDaemons.form.name.placeholder", "remoteDaemons.form.host", "remoteDaemons.form.host.required",
  "remoteDaemons.form.port", "remoteDaemons.form.port.invalid", "remoteDaemons.form.user",
  "remoteDaemons.form.user.required", "remoteDaemons.form.octoboardd", "remoteDaemons.form.octoboardd.placeholder",
  "remoteDaemons.form.octoboardd.description", "remoteDaemons.form.fingerprint",
  "remoteDaemons.form.fingerprint.none", "remoteDaemons.form.fingerprint.description",
  "remoteDaemons.form.saveFailedTitle", "remoteDaemons.form.details.description",
  "remoteDaemons.form.details.invalid", "remoteDaemons.secret.password.title", "remoteDaemons.secret.password.label",
  "remoteDaemons.secret.password.placeholder", "remoteDaemons.secret.subject", "remoteDaemons.secret.description",
  "remoteDaemons.secret.password.required", "remoteDaemons.hostKey.title", "remoteDaemons.hostKey.subject",
  "remoteDaemons.hostKey.compare", "remoteDaemons.noDaemon.title", "remoteDaemons.noDaemon.subject",
  "remoteDaemons.noDaemon.message", "remoteDaemons.noDaemon.confirm", "remoteDaemons.applicationNotRunning.title",
  "remoteDaemons.applicationNotRunning.subject", "remoteDaemons.applicationNotRunning.message",
  "remoteDaemons.notFound.title", "remoteDaemons.notFound.description", "remoteDaemons.notFound.tried",
  "remoteDaemons.mismatch.title", "remoteDaemons.mismatch.subject", "remoteDaemons.mismatch.older",
  "remoteDaemons.mismatch.newer", "remoteDaemons.error.failed.title", "remoteDaemons.error.hostKeyMismatch.title",
  "remoteDaemons.error.hostKeyMismatch.body", "remoteDaemons.error.hostKeyMismatch.remedy",
  "remoteDaemons.error.hostKeyMismatch.details", "remoteDaemons.error.unreachable.title",
  "remoteDaemons.error.unreachable.body", "remoteDaemons.error.authFailed.title",
  "remoteDaemons.error.noOwnerEndpoint.title", "remoteDaemons.error.noOwnerEndpoint.body",
  "remoteDaemons.error.endpointUnreachable.title", "remoteDaemons.error.endpointUnreachable.body",
  "remoteDaemons.error.startFailed.title", "remoteDaemons.error.startFailed.body",
]

@Suite struct LocalizationTests {
  @Test func theBundleIsLocalizedInEveryLanguage() {
    #expect(Set(languages).isSubset(of: Set(Bundle.main.localizations)))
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
  func everyDevicesStringIsTranslated(language: String) {
    for key in deviceKeys {
      let translated = text(key, table: "Localizable", language: language)
      #expect(translated != nil, "\(key) in \(language)")
      #expect(
        language == "en" || translated != text(key, table: "Localizable", language: "en"), "\(key) in \(language)")
    }
  }

  @Test(arguments: languages)
  func theSharedDevicesStringsAreThere(language: String) {
    for key in sharedDeviceKeys {
      #expect(text(key, table: "Shared", language: language) != nil, "\(key) in \(language)")
    }
  }

  @Test func theCameraUsageIsLocalized() {
    #expect(Bundle.main.object(forInfoDictionaryKey: "NSCameraUsageDescription") != nil)
    for language in languages {
      #expect(text("NSCameraUsageDescription", table: "InfoPlist", language: language) != nil, "\(language)")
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

  /// The Import sheet's short visible words lie inside its buttons' VoiceOver names, ignoring case as the language
  /// does ("Names, roles and states" in `docs/conventions/ui-accessibility.md`).
  @MainActor
  @Test(arguments: languages)
  func theImportSheetsShortWordsAreInTheirNames(language: String) {
    let l = Localizer(daemonLanguage: language)
    func contains(_ name: String, _ word: String) -> Bool {
      name.range(of: word, options: .caseInsensitive, locale: l.locale) != nil
    }
    let short = l.app("settings.extensions.import.submitShort")
    #expect(contains(l.shared("settings.extensions.import.submit"), short), "\(language)")
    for count in [1, 2, 5, 21] {
      #expect(contains(l.shared("settings.extensions.import.submitSkills", count), short), "\(count) in \(language)")
    }
    let add = l.shared("settings.extensions.marketplace.add.submit")
    #expect(contains(l.shared("settings.extensions.marketplace.add.title"), add), "\(language)")
  }

  @Test func theMessageTakesTheApplicationName() {
    let format = text("placeholder.message", table: "Localizable", language: "en") ?? ""
    #expect(String(format: format, AppIdentity.name).contains(AppIdentity.name))
    #expect(!AppIdentity.name.isEmpty)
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
    }
  }
}
