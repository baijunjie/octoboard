import OctoboardClient
import OctoboardProtocol
import OctoboardTransport
import SwiftUI

/// What adding a device offers, for the places that show the choices themselves (an empty state).
public struct DeviceAddActions {
  public var scan: () -> Void
  public var paste: () -> Void
  public var manual: () -> Void

  public init(scan: @escaping () -> Void, paste: @escaping () -> Void, manual: @escaping () -> Void) {
    self.scan = scan
    self.paste = paste
    self.manual = manual
  }
}

/// The three ways to add a device as buttons, the first one prominent.
public struct AddDeviceButtons: View {
  let actions: DeviceAddActions
  @Environment(\.localizer) private var l

  public init(actions: DeviceAddActions) {
    self.actions = actions
  }

  public var body: some View {
    VStack(spacing: 12) {
      Button(l.app("devices.scanQR"), systemImage: "qrcode.viewfinder", action: actions.scan)
        .buttonStyle(.borderedProminent)
      Button(l.app("devices.pasteDetails"), systemImage: "doc.on.clipboard", action: actions.paste)
      Button(l.app("devices.enterManually"), systemImage: "square.and.pencil", action: actions.manual)
    }
  }
}

/// The sheets that add or edit a device.
private enum DeviceSheet: Identifiable {
  case scan
  case paste
  case form(DeviceDraft)

  var id: String {
    switch self {
    case .scan: "scan"
    case .paste: "paste"
    case .form(let draft): "form-\(draft.base?.id.rawValue ?? "new")"
    }
  }
}

/// A row of the list: a saved device, or a connected one the list does not hold (the demonstration devices).
private struct DeviceRowItem: Identifiable {
  var id: String
  var device: Device?
  var client: DeviceClient?
  var name: String
  var account: String?
}

/// Every saved device with where its connection stands. Choosing a device connects it if needed and shows it; each row
/// also connects or disconnects, and swipes to edit or remove.
struct DeviceListView<Empty: View>: View {
  let model: AppModel
  let empty: (DeviceAddActions) -> Empty
  @Environment(\.localizer) private var l
  @State private var sheet: DeviceSheet?
  @State private var removal: Device?
  /// Whether the clean-up before uninstalling is shown.
  @State private var cleaningUp = false
  @State private var failure: FailureDetail?

  private struct FailureDetail {
    var message: FailureMessage
    var device: Device?
  }

  private var saved: SavedDevices { model.saved }

  private var rows: [DeviceRowItem] {
    let savedRows = saved.devices.map {
      DeviceRowItem(
        id: $0.id.rawValue, device: $0, client: saved.client(of: $0), name: $0.displayName,
        account: "\($0.user)@\($0.host)")
    }
    let known = Set(savedRows.map(\.id))
    let others = model.devices.devices.filter { !known.contains($0.id) }.map {
      DeviceRowItem(id: $0.id, device: nil, client: $0, name: $0.name, account: nil)
    }
    return savedRows + others
  }

  private var addActions: DeviceAddActions {
    DeviceAddActions(
      scan: { sheet = .scan }, paste: { sheet = .paste }, manual: { sheet = .form(DeviceDraft()) })
  }

  var body: some View {
    NavigationStack {
      List(rows) { row in
        rowView(row)
          .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if let device = row.device {
              Button(l.shared("common.remove"), systemImage: "trash", role: .destructive) { removal = device }
              Button(l.shared("common.edit"), systemImage: "pencil") { sheet = .form(DeviceDraft(device)) }
                .tint(.accentColor)
            }
          }
      }
      .overlay {
        if rows.isEmpty { empty(addActions) }
      }
      .navigationTitle(l.shared("remoteDevices.label"))
      .toolbar {
        ToolbarItem(placement: .topBarTrailingCompat) {
          Menu {
            Button(l.app("devices.scanQR"), systemImage: "qrcode.viewfinder") { sheet = .scan }
            Button(l.app("devices.pasteDetails"), systemImage: "doc.on.clipboard") { sheet = .paste }
            Button(l.app("devices.enterManually"), systemImage: "square.and.pencil") {
              sheet = .form(DeviceDraft())
            }
          } label: {
            Label(l.shared("remoteDaemons.add"), systemImage: "plus")
          }
        }
        // The app's own clean-up, reached without connecting to any daemon: only on the device the app is on can it
        // be deleted.
        #if canImport(UIKit)
          ToolbarItem(placement: .bottomBar) {
            Button(l.shared("settings.uninstall.row.label")) { cleaningUp = true }
          }
        #endif
      }
    }
    .sheet(item: $sheet) { current in sheetContent(current) }
    .sheet(isPresented: $cleaningUp) { UninstallCleanupScreen { cleaningUp = false } }
    .confirmationDialog(
      l.shared("remoteDaemons.removeTitle"),
      isPresented: Binding(get: { removal != nil }, set: { if !$0 { removal = nil } }),
      titleVisibility: .visible, presenting: removal
    ) { device in
      Button(l.shared("common.remove"), role: .destructive) { saved.remove(device) }
    } message: { device in
      Text(
        verbatim: [
          l.shared("remoteDaemons.removeSubject", l.isolated(device.displayName)),
          l.shared("remoteDaemons.removeMessage"),
        ].joined(separator: "\n")
          + (device.authentication == .deviceKey ? "\n" + l.app("devices.removeMessage.deviceKey") : ""))
    }
    .alert(
      keyNotice.map(keyNoticeTitle) ?? "",
      isPresented: Binding(
        get: { keyNotice != nil }, set: { if !$0, !saved.keyNotices.isEmpty { saved.keyNotices.removeFirst() } }),
      presenting: keyNotice
    ) { _ in
      Button(l.shared("error.acknowledge"), role: .cancel) {}
    } message: { notice in
      Text(verbatim: l.keyRemovalText(notice.outcome, device: notice.device))
    }
    .alert(
      failure?.message.title ?? "", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } }),
      presenting: failure
    ) { detail in
      if detail.message.offersPath, let device = detail.device {
        Button(l.app("devices.error.setPath")) { sheet = .form(DeviceDraft(device)) }
      }
      Button(l.shared("error.acknowledge"), role: .cancel) {}
    } message: { detail in
      Text(verbatim: detail.message.text)
    }
    .alert(
      problemTitle, isPresented: Binding(get: { saved.problem != nil }, set: { if !$0 { saved.problem = nil } }),
      presenting: saved.problem
    ) { _ in
      Button(l.shared("error.acknowledge"), role: .cancel) {}
    } message: { problem in
      Text(verbatim: problem.detail)
    }
  }

  /// The first of what taking keys back left behind.
  private var keyNotice: KeyRemovalNotice? { saved.keyNotices.first }

  private func keyNoticeTitle(_ notice: KeyRemovalNotice) -> String {
    switch notice.outcome.line {
    case .leftOnHost: l.app("devices.deviceKey.left.title")
    case .fileIncomplete: l.shared("remoteDaemons.deviceKey.incomplete.title")
    case .notInstalled, .removed: l.app("devices.deviceKey.privateKeyLeft.title")
    }
  }

  private var problemTitle: String {
    switch saved.problem?.kind {
    case .list: l.shared("remoteDaemons.listFailedTitle")
    case .save: l.shared("remoteDaemons.form.saveFailedTitle")
    case .remove: l.shared("remoteDaemons.removeFailedTitle")
    case nil: ""
    }
  }

  @ViewBuilder private func sheetContent(_ current: DeviceSheet) -> some View {
    switch current {
    case .scan:
      ScanView(
        onDetails: { sheet = .form(DeviceDraft($0)) }, onPaste: { sheet = .paste },
        onManual: { sheet = .form(DeviceDraft()) }, onCancel: { sheet = nil })
    case .paste:
      PasteView(onDetails: { sheet = .form(DeviceDraft($0)) }, onCancel: { sheet = nil })
    case .form(let draft):
      DeviceForm(
        draft: draft,
        onSave: {
          saved.save($0)
          sheet = nil
        }, onCancel: { sheet = nil })
    }
  }

  // MARK: - Rows

  private func rowView(_ row: DeviceRowItem) -> some View {
    let status = self.status(of: row)
    return HStack(spacing: 12) {
      Button {
        if let device = row.device {
          saved.connect(device, show: true)
        } else if row.client != nil {
          model.devices.selectedID = row.id
        }
      } label: {
        HStack(spacing: 12) {
          Image(systemName: "desktopcomputer")
            .font(.title3)
            .foregroundStyle(Color.accentColor)
            .frame(width: 32)
          VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: row.name).foregroundStyle(.primary)
            if let account = row.account {
              Text(verbatim: account).font(.footnote).foregroundStyle(.secondary)
            }
            Text(verbatim: status.text)
              .font(.caption)
              .foregroundStyle(status.failure == nil ? Color.secondary : Color.red)
          }
          Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      VStack(alignment: .trailing, spacing: 6) {
        connectButton(row)
        if let message = status.failure {
          Button {
            failure = FailureDetail(message: message, device: row.device)
          } label: {
            Text(verbatim: l.shared("error.details")).touchTarget()
          }
          .font(.caption)
          .buttonStyle(.plain)
          .foregroundStyle(Color.accentColor)
        }
      }
    }
  }

  @ViewBuilder private func connectButton(_ row: DeviceRowItem) -> some View {
    if row.client == nil, let device = row.device {
      rowButton(l.shared("remoteDaemons.connect")) { saved.connect(device, show: false) }
        .accessibilityLabel(l.shared("remoteDaemons.connectLabel", l.isolated(row.name)))
    } else if let client = row.client {
      if case .disconnected = client.state, let device = row.device {
        rowButton(l.shared("remoteDaemons.connect")) { saved.connect(device, show: false) }
          .accessibilityLabel(l.shared("remoteDaemons.connectLabel", l.isolated(row.name)))
      } else if client.state.offersRetry {
        // Waiting out the pause after a refusal: connecting now asks again, a password included.
        rowButton(l.shared("connection.retry")) { client.retry() }
      } else {
        rowButton(l.shared("statusItem.disconnect")) {
          if let device = row.device { saved.disconnect(device) } else { model.devices.remove(id: row.id) }
        }
      }
    }
  }

  /// A row's small bordered button, reached over 44 pt.
  private func rowButton(_ title: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(verbatim: title).touchTarget()
    }
    .buttonStyle(.bordered)
    .controlSize(.small)
  }

  /// What the row says about the connection, and the failure behind it when there is one.
  private func status(of row: DeviceRowItem) -> (text: String, failure: FailureMessage?) {
    guard let client = row.client else { return (l.app("devices.state.disconnected"), nil) }
    let address = row.device.map { "\($0.host):\($0.port)" } ?? row.name
    switch client.state {
    case .idle: return (l.app("devices.state.disconnected"), nil)
    case .connecting: return (l.app("device.state.connecting"), nil)
    case .connected:
      let version = client.daemon?.daemonVersion
      let connected = l.app("device.state.connected")
      return (version.map { "\(connected) · \(l.shared("settings.about.version", l.isolated($0)))" } ?? connected, nil)
    case .reconnecting(let problem):
      let message = problem.map { l.failureMessage($0, name: row.name, address: address) }
      // A refusal (a sign-in, host key or owner key refused) is retried only after a long wait, so the row names it
      // rather than saying it is reconnecting.
      if case .link(let failure)? = problem, failure.isRefusal, let message { return (message.title, message) }
      return (l.shared("connection.reconnecting"), message)
    case .disconnected(let problem):
      let message = l.failureMessage(problem, name: row.name, address: address)
      return (message.title, message)
    case .incompatible(let generation, let version):
      let message = l.mismatch(
        name: l.isolated(row.name), daemonVersion: version, daemonGeneration: generation,
        appGeneration: ProtocolGeneration.current)
      return (message.title, message)
    }
  }
}
