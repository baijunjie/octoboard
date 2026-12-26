import Foundation
import OctoboardClient
import OctoboardProtocol
import Testing

@testable import OctoboardFeatures

/// A notice about a session with no place on screen of its own is a toast titled with where the session is, as the
/// desktop's `Toasts` titles it, in the language of the device it came from.
@MainActor
@Suite struct NoticeToastTests {
  private func store() throws -> DeviceStore {
    let store = DeviceStore()
    let snapshot = ProtocolFixtures.snapshot(
      workspaces: [ProtocolFixtures.workspace(id: "c1", name: "Work")],
      projects: [ProtocolFixtures.project(id: "p1", workspace: "c1", name: "api")],
      sessions: [
        ProtocolFixtures.session(id: "s1", workspace: "c1", project: "p1", title: "api"),
        ProtocolFixtures.session(id: "s2", workspace: "c1", title: "Notes"),
        ProtocolFixtures.session(id: "s3", workspace: "gone", title: "Orphan"),
        ProtocolFixtures.session(id: "s4", workspace: "c1", project: "missing", title: "Lost"),
      ])
    store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
    return store
  }

  @Test func theToastIsTitledWithWhereTheSessionIsAndCarriesTheNoticesWords() throws {
    let l = Localizer(language: "en")
    let store = try store()
    let notice = DaemonError(code: "message_held", message: "Held.")
    let toast = NoticeToast.make(notice, session: "s1", store: store, l: l)
    // A project's name stands alone, even where the session is titled after it.
    #expect(toast.title == "api")
    #expect(toast.message == l.message(notice))
    #expect(toast.kind == "message_held")
    #expect(toast.session == "s1")
    #expect(
      NoticeToast.make(notice, session: "s2", store: store, l: l).title
        == l.shared("session.location.hubSession", l.isolated("Work")))
    #expect(
      NoticeToast.make(notice, session: "s3", store: store, l: l).title
        == l.shared("session.location.ownHubSession"))
    #expect(
      NoticeToast.make(notice, session: "s4", store: store, l: l).title == l.shared("session.location.project"))
    // A session the device no longer holds leaves the toast untitled.
    #expect(NoticeToast.make(notice, session: "gone", store: store, l: l).title == nil)
  }

  @Test func aDevicesNoticeIsShownAsAToastWordedInTheAppsLanguage() throws {
    let model = AppModel(storage: MemoryStorage())
    model.clientSettings.settings.language = "ja"
    let client = model.devices.add(id: "d", name: "Mac", link: ScriptedLink(deviceID: "d"))
    let snapshot = ProtocolFixtures.snapshot(
      workspaces: [ProtocolFixtures.workspace(id: "c1", name: "Work")],
      sessions: [ProtocolFixtures.session(id: "s1", workspace: "c1", title: "Notes")],
      settings: ["interface_language": "en"])
    client.store.apply(try JSONDecoder().decode(ControlOutput.Event.self, from: Data(snapshot.utf8)))
    let notice = DaemonError(code: "message_held", message: "Held.")

    client.showNotice(notice, session: "s1")
    let ja = Localizer(language: "ja", host: client.store.host)
    #expect(model.devices.toasts.toasts.map(\.message) == [ja.message(notice)])
    #expect(model.devices.toasts.toasts.first?.session == "s1")
    #expect(
      model.devices.toasts.toasts.first?.title == ja.shared("session.location.hubSession", ja.isolated("Work")))
    // The same notice again replaces it rather than stacking a copy.
    client.showNotice(notice, session: "s1")
    #expect(model.devices.toasts.toasts.count == 1)
  }
}
