import Network
import OctoboardClient
import SwiftUI

struct DirectNotices: ViewModifier {
  let model: AppModel
  @Environment(\.scenePhase) private var phase
  @Environment(\.localizer) private var l

  @Environment(\.sheets) private var sheets
  @Environment(\.toastPresentations) private var presentations
  @State private var window = PresentedOverWindow()
  @State private var presented: UUID?

  static func ready(sheet: Bool, hosts: Int, clear: Bool) -> Bool {
    !sheet && hosts <= 1 && clear
  }

  func body(content: Content) -> some View {
    let locked = model.appLock.isLocked
    let canPresent =
      phase == .active && !locked && model.deviceFailure == nil
      && model.devices.errors.current == nil && model.saved.prompts.isEmpty && !model.saved.presentingPromptSheet
    let cleanup = canPresent && model.saved.problem == nil ? model.saved.cleanupWarning : nil
    let notice = canPresent && cleanup == nil ? model.devices.pairings.first : nil
    let id = cleanup ?? notice?.id
    let title = l.app(cleanup == nil ? "direct.notice" : "direct.cleanup")
    content
      .background { PresentedOverWindow.Reader(window: window).accessibilityHidden(true) }
      .task(id: id) {
        presented = nil
        guard let id else { return }
        while !Task.isCancelled {
          do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
          guard Self.ready(sheet: sheets?.current != nil, hosts: presentations?.hosts.count ?? 0, clear: window.isClear)
          else { continue }
          presented = id
          do { try await Task.sleep(for: .seconds(1)) } catch { return }
          if window.showsAlert(titled: title) { return }
          presented = nil
        }
      }
      .task {
        let monitor = NWPathMonitor()
        let (paths, sink) = AsyncStream<NWPath>.makeStream(bufferingPolicy: .bufferingNewest(1))
        monitor.pathUpdateHandler = { sink.yield($0) }
        monitor.start(queue: DispatchQueue(label: "dev.octoboard.ios.direct.path"))
        defer { monitor.cancel() }
        var previous: NWPath?
        for await path in paths {
          defer { previous = path }
          guard let previous, previous != path, path.status == .satisfied else { continue }
          model.saved.directNetworkChanged()
        }
      }
      .onChange(of: locked || phase == .background, initial: true) { _, suspend in
        if suspend || phase == .active { model.saved.suspendDirect(suspend) }
      }
      .onChange(of: phase) { _, phase in
        if phase == .active && !locked { model.saved.suspendDirect(false) }
      }
      .background {
        if let id, presented == id {
          // Each queued notice gets its own presenter, even when two arrive together.
          Color.clear
            .lentAlert(title, isPresented: .constant(true), on: nil, watched: true) {
              LentDialog(
                message: notice.map {
                  l.app("direct.noticeBody", l.isolated($0.peer), l.isolated($0.computer))
                } ?? l.app("direct.cleanupBody"),
                subject: id.uuidString,
                buttons: [
                  .dismiss(l.shared("error.acknowledge"), role: nil) {
                    if cleanup != nil {
                      if model.saved.cleanupWarning == id { model.saved.cleanupWarning = nil }
                    } else {
                      model.devices.pairings.removeAll { $0.id == id }
                    }
                  }
                ])
            }
            .id(id)
        }
      }
  }
}
