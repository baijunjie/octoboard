import Foundation
import OctoboardClient
import OctoboardProtocol
import Testing

@testable import OctoboardFeatures

@MainActor
@Suite struct AppLanguageTests {
  @Test func oneLanguageFollowsTheAppAcrossDevicesWithoutChangingTheirState() throws {
    let storage = MemoryStorage()
    let model = AppModel(storage: storage)
    #expect(model.localizer.language == Localizer.system.language)
    let first = try addDevice("first", language: "ja", to: model)
    let second = try addDevice("second", language: "en", to: model)
    defer {
      model.devices.remove(id: first.id)
      model.devices.remove(id: second.id)
    }
    model.activateWorkspace(first)
    var firstNavigation = NavigationState()
    firstNavigation.consoleID = "dev"
    firstNavigation.detailSession = "session"
    model.navigation[first.id] = firstNavigation
    let navigation = model.navigation
    model.homeTab = .settings

    model.clientSettings.settings.language = "de"
    for device in [first, second] {
      let l = model.localizer.withDevice(device)
      #expect(l.app("home.devices") == "Geräte")
      #expect(l.locale.identifier == "de")
      #expect(l.number(1234) == "1.234")
      #expect(l.host == device.store.host)
    }
    #expect(model.homeTab == .settings)
    #expect(model.devices.selected === first)
    #expect(model.navigation == navigation)
    #expect(first.store.settings?.interfaceLanguage == "ja")
    #expect(second.store.settings?.interfaceLanguage == "en")

    let reopened = AppModel(storage: storage)
    #expect(reopened.localizer.language == "de")
    model.clientSettings.settings.language = "ar"
    #expect(model.localizer.layoutDirection == .rightToLeft)
    model.clientSettings.settings.language = nil
    #expect(model.localizer.language == Localizer.system.language)
  }

  @Test(arguments: ClientSettings.languages.map(\.tag))
  func everyLanguageIsAvailableWithOrWithoutADevice(tag: String) throws {
    let model = AppModel(storage: MemoryStorage())
    model.clientSettings.settings.language = tag
    let language = Localizer.appleLocalization(tag)
    #expect(model.localizer.language == language)
    let device = try addDevice("device", language: "en", to: model)
    defer { model.devices.remove(id: device.id) }
    #expect(model.localizer.withDevice(device).language == language)
    #expect(model.localizer.withDevice(device).host == device.store.host)
  }

  private func addDevice(_ id: String, language: String, to model: AppModel) throws -> DeviceClient {
    let device = model.devices.add(id: id, name: id, link: ScriptedLink(deviceID: id))
    let snapshot = ProtocolFixtures.snapshot(settings: ["interface_language": language])
    device.store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
    return device
  }
}
