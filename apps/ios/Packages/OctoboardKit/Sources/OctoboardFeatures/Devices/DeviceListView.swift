import OctoboardClient
import OctoboardProtocol
import OctoboardTransport
import SwiftUI

/// Shortcuts for the empty state. The toolbar always offers every way to add a device.
public struct DeviceAddActions {
  public var scan: () -> Void
  public var importLink: (() -> Void)?

  public init(scan: @escaping () -> Void, importLink: (() -> Void)? = nil) {
    self.importLink = importLink
    self.scan = scan
  }
}

/// The sheets that add or edit a device.
private enum DeviceSheet: Identifiable {
  case scan
  case direct(Device?, scan: Bool = false, paste: Bool = false)
  case form(DeviceDraft)

  var isEditing: Bool {
    if case .form(let draft) = self { return draft.base != nil }
    return false
  }

  var id: String {
    switch self {
    case .direct: "direct"
    case .scan: "scan"
    case .form(let draft): "form-\(draft.base?.id.rawValue ?? "new")"
    }
  }
}

/// Present a failed edit on the sheet that holds the draft, so the user can retry it.
private struct StorageProblemAlert: ViewModifier {
  let saved: SavedDevices
  let active: Bool
  @Environment(\.localizer) private var l

  private var problemTitle: String {
    switch saved.problem?.kind {
    case .list: l.shared("remoteDaemons.listFailedTitle")
    case .save: l.shared("remoteDaemons.form.saveFailedTitle")
    case .remove: l.shared("remoteDaemons.removeFailedTitle")
    case nil: ""
    }
  }

  func body(content: Content) -> some View {
    content
      .lentAlert(
        problemTitle,
        isPresented: Binding(
          get: { active && saved.problem != nil }, set: { if active && !$0 { saved.problem = nil } }),
        on: nil, presenting: saved.problem, watched: true
      ) { problem in
        LentDialog(message: problem.detail, buttons: [.dismiss(l.shared("error.acknowledge"))])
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

private struct FailureInfoAnchor: PreferenceKey {
  static let defaultValue: Anchor<CGRect>? = nil

  static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
    value = nextValue() ?? value
  }
}

/// Browsing a device in the sidebar is independent of the device view open in Sessions.
struct DeviceListView<Empty: View>: View {
  let model: AppModel
  let empty: (DeviceAddActions) -> Empty
  @Environment(\.localizer) private var l
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Environment(\.homeWindowWidth) private var windowWidth
  @Environment(\.homeSidebar) private var homeSidebar
  @Environment(\.usesHomeColumns) private var usesHomeColumns
  @Environment(\.homePicker) private var homePicker
  @State private var selectedID: String?
  @State private var draft: DeviceDraft?
  @State private var leaving: UnsavedLeave?
  @State private var sheet: DeviceSheet?
  @State private var addedDevice: Device?
  @State private var accountTarget: AccountTarget?

  private struct AccountTarget: Hashable {
    let id: String
    let client: ObjectIdentifier
    let generation: Int
  }

  @State private var removal: Removal?
  @State private var failure: FailureDetail?
  /// The name of the device whose Settings was chosen: the alert says where its settings are changed. It asks nothing,
  /// so a connection under way goes on.
  @State private var settingsNote: String?

  /// The device a removal is asked about, and where it was asked. The question opens there, since the sidebar's rows
  /// are not on screen while the sidebar is hidden.
  private struct Removal {
    enum Origin { case row, detail }
    var id: String
    var origin: Origin
  }

  private struct FailureDetail {
    var retry: DeviceClient?
    var message: FailureMessage
    var device: Device?
  }

  private var saved: SavedDevices { model.saved }

  private func method(_ device: Device) -> String {
    guard device.direct != nil else { return "SSH · " + l.isolated(device.user + "@" + device.host) }
    guard device.hasSSH else { return l.app("direct.label") }
    guard let client = saved.client(of: device), case .connected = client.state else { return l.app("direct.both") }
    return l.app(client.link.usesDirect ? "direct.active" : "direct.sshActive")
  }

  private var rows: [DeviceRowItem] {
    let savedRows = saved.devices.map {
      DeviceRowItem(
        id: $0.id.rawValue, device: $0, client: saved.client(of: $0), name: $0.displayName,
        account: method($0))
    }
    let known = Set(savedRows.map(\.id))
    let others = model.devices.devices.filter { !known.contains($0.id) }.map {
      DeviceRowItem(id: $0.id, device: nil, client: $0, name: $0.name, account: nil)
    }
    return savedRows + others
  }

  private var addActions: DeviceAddActions {
    DeviceAddActions(
      scan: { sheet = saved.directClient == nil ? .scan : .direct(nil, scan: true) },
      importLink: saved.directClient == nil ? nil : { sheet = .direct(nil, paste: true) })
  }

  private var layout: some View {
    ZStack {
      if usesHomeColumns {
        HomeSplitView {
          let selectedID = selection.wrappedValue
          List(selection: selection) {
            ForEach(rows) { row in
              removable(row) {
                let status = self.status(of: row)
                HStack(spacing: 8) {
                  deviceInfo(row, status: status, showsFailure: false, onTap: { select(row.id) })
                    // One element over the row's information, named by the device, with its state, address and
                    // version as its value.
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(row.name)
                    .accessibilityValue(
                      l.phrases([status.text, row.account ?? "", versionLabel(status) ?? ""])
                    )
                    .accessibilityAddTraits(.isButton)
                    .accessibilityIdentifier("device-sidebar-" + row.id)
                  deviceMenu(row, place: .sidebar)
                }
                .tag(row.id)
              }
            }
          }
          .listStyle(.sidebar)
          .scrollEdgeFade()
          .homeSidebarTitle(l.devicesTitle)
          .toolbar {
            if !rows.isEmpty || homeSidebar?.binding.wrappedValue != .detailOnly { addButton }
          }
        } detail: {
          NavigationStack {
            let row = selected
            let title = row.map(detailTitle) ?? ""
            Group {
              if let row {
                detail(row, title: title).id(row.id).groupedPageBackground()
              } else {
                empty(addActions)
                  .toolbar {
                    if homeSidebar?.binding.wrappedValue == .detailOnly { addButton }
                  }
              }
            }
            .navigationDestination(item: $accountTarget, destination: accounts)
          }
          .confirmingUnsavedChanges(draft != nil, leaving: $leaving, showsBack: false)
        }
      } else {
        NavigationStack {
          Group {
            if rows.isEmpty {
              empty(addActions)
            } else {
              List(rows) { row in removable(row) { rowView(row) } }
                .scrollEdgeFade()
            }
          }
          .navigationTitle(l.devicesTitle.navigationTitle(width: windowWidth, size: dynamicTypeSize, large: true))
          .transparentNavigationBar()
          .navigationDestination(item: $accountTarget, destination: accounts)
          .toolbar { addButton }
        }
      }
    }
    .onChange(of: accountTarget.flatMap(accountClient) != nil) { _, available in
      if !available { accountTarget = nil }
    }
    .onChange(of: rows.map(\.id)) { _, ids in
      if let selectedID, !ids.contains(selectedID) {
        self.selectedID = nil
        draft = nil
      }
    }
    // A question the detail's menu asked goes with that detail, rather than returning when it is next shown.
    .onChange(of: usesHomeColumns ? selected?.id : nil) {
      if removal?.origin == .detail { removal = nil }
    }
    #if os(iOS)
      .homeTabBar(.devices, hidden: usesHomeColumns ? homePicker != nil : accountTarget != nil)
    #endif
    .lentAlert(
      l.app("devices.settings.title"),
      isPresented: Binding(get: { settingsNote != nil }, set: { if !$0 { settingsNote = nil } }),
      on: nil, presenting: settingsNote
    ) { name in
      LentDialog(message: settingsNoteText(name), buttons: [.dismiss(l.shared("error.acknowledge"))])
    }
  }

  private func settingsNoteText(_ name: String) -> String {
    l.sentences([
      l.app("devices.settings.notHere", l.isolated(name)), l.app("devices.settings.askAgent"),
      l.app("devices.settings.desktopOnly"),
    ])
  }

  private func finishAdding() {
    guard let addedDevice else { return }
    self.addedDevice = nil
    if usesHomeColumns && addedDevice.direct == nil {
      select(addedDevice.id.rawValue)
    } else {
      model.openDevice(addedDevice)
    }
  }

  var body: some View {
    layout
      .loadingToast(connectionLoadingMessage)
      .toastSheet(item: $sheet, onDismiss: finishAdding) { current in sheetContent(current) }
      .onChange(of: sheet?.id) { _, id in if id != nil { model.cancelDeviceOpen() } }
      .onChange(of: accountTarget) { _, target in if target != nil { model.cancelDeviceOpen() } }
      .onChange(of: saved.prompts.first?.id) { _, id in if id != nil { model.cancellation = nil } }
      .onChange(of: model.cancellation.map { isConnecting($0.client) }) { _, active in
        if active == false { model.cancellation = nil }
      }
      .lentAlert(
        l.app("devices.cancelConnection.title"),
        isPresented: Binding(
          get: { model.cancellation != nil }, set: { if !$0 { model.cancellation = nil } }),
        on: nil, presenting: model.cancellation
      ) { request in
        LentDialog(
          message: l.isolated(request.client.name),
          buttons: [
            LentButton(label: l.app("devices.cancelConnection"), role: .destructive, effect: .destroy) {
              model.confirmCancellation(request)
            },
            .dismiss(l.app("devices.continueConnection")),
          ])
      }
      .onChange(of: presentableFailure?.id, initial: true) { _, _ in
        guard let pending = presentableFailure else { return }
        model.deviceFailure = nil
        failure = FailureDetail(
          retry: pending.client, message: pending.message, device: saved.device(clientID: pending.client.id))
      }
      .lentAlert(
        keyNotice.map(keyNoticeTitle) ?? "",
        isPresented: Binding(
          get: { keyNotice != nil }, set: { if !$0, !saved.keyNotices.isEmpty { saved.keyNotices.removeFirst() } }),
        on: nil, presenting: keyNotice, watched: true
      ) { notice in
        LentDialog(
          message: l.keyRemovalText(notice.outcome, device: notice.device), subject: notice.id.uuidString,
          buttons: [.dismiss(l.shared("error.acknowledge"))])
      }
      .alert(
        failure?.message.title ?? "", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } }),
        presenting: failure
      ) { detail in
        let canRetryDirect = canRetryDirect(detail)
        if let error = detail.message.direct {
          if canRetryDirect, let device = detail.device {
            Button(l.app("direct.retry")) { model.openDevice(device) }
            if device.hasSSH {
              Button(l.app("direct.fallback")) {
                if let client = saved.switchToSSH(device) { model.openDevice(client) }
              }
            }
          } else if error == .permission {
            DirectSettingsButton()
          }
        } else if detail.message.offersPath, let device = detail.device {
          Button(l.app("devices.error.setPath")) {
            if usesHomeColumns { select(device.id.rawValue) } else { sheet = .form(DeviceDraft(device)) }
          }
        } else if let client = detail.retry {
          Button(l.shared("connection.retry")) { model.openDevice(client) }
        }
        Button(failureDismissLabel(detail), role: .cancel) {}
      } message: { detail in
        Text(verbatim: detail.message.text)
      }
      // What it offers besides closing retries or changes a connection, which only the device does.
      .lending(
        failure?.message.title ?? "",
        failure.map { detail in
          LentDialog(buttons: [.dismiss(failureDismissLabel(detail)) { failure = nil }])
        }, to: nil, watched: true
      )
      .modifier(StorageProblemAlert(saved: saved, active: sheet?.isEditing != true))
  }

  private func canRetryDirect(_ detail: FailureDetail) -> Bool {
    detail.message.direct?.offersSSH == true
      && detail.device.flatMap { saved.client(of: $0) }?.directFailure?.offersSSH == true
  }

  private func failureDismissLabel(_ detail: FailureDetail) -> String {
    l.shared(canRetryDirect(detail) || detail.message.direct == .permission ? "common.cancel" : "error.acknowledge")
  }

  @ToolbarContentBuilder private var addButton: some ToolbarContent {
    ToolbarItem(placement: .topBarTrailingCompat) {
      if saved.directClient != nil {
        Button(l.shared("remoteDaemons.add"), lucide: .plus) { sheet = .direct(nil) }
      } else {
        Menu {
          Button(l.app("devices.scanQR"), lucide: .scanQrCode) { sheet = .scan }
          Button(l.app("devices.enterManually"), lucide: .squarePen) {
            sheet = .form(DeviceDraft())
          }
        } label: {
          Label(l.shared("remoteDaemons.add"), lucide: .plus)
        }
      }
    }
  }

  private func accounts(_ target: AccountTarget) -> some View {
    Group {
      if let client = accountClient(target) {
        AccountAccessScreen(client: client) {
          accountTarget == target && accountClient(target) === client
        }
        .environment(\.localizer, l.withDevice(client))
      }
    }
    .navigationTitle(l.app("settings.accountsAccess.title"))
    .navigationBarTitleDisplayModeInline()
  }

  private var selected: DeviceRowItem? {
    let id = selectedID ?? model.opening?.id ?? model.devices.selectedID
    return rows.first { $0.id == id } ?? rows.first
  }

  private var selection: Binding<String?> {
    Binding(get: { selected?.id }, set: { if let id = $0 { select(id) } })
  }

  private func select(_ id: String) {
    guard selected?.id != id else { return }
    if draft == nil {
      showDetails(id)
    } else {
      leaving = UnsavedLeave { showDetails(id) }
    }
  }

  private func showDetails(_ id: String) {
    guard rows.contains(where: { $0.id == id }) else { return }
    model.alertRoute.abandon(unlessOn: id)
    model.cancelDeviceOpen()
    accountTarget = nil
    draft = nil
    selectedID = id
  }

  private func detailTitle(_ row: DeviceRowItem) -> String {
    if let client = row.client, model.opening === client, !client.store.hasSnapshot { return "" }
    return row.name
  }

  private func detail(_ row: DeviceRowItem, title: String) -> some View {
    Group {
      if let device = row.device, device.hasSSH || device.direct != nil {
        DeviceEditor(
          draft: Binding(
            get: {
              if let draft, draft.base?.id == device.id { return draft }
              return DeviceDraft(device)
            },
            set: {
              selectedID = row.id
              draft = $0.hasChanges ? $0 : nil
            }),
          onSave: { device, confirmed, _ in if saved.save(device, confirmed: confirmed) { draft = nil } },
          onCancel: { draft = nil }, inlineTitle: title
        ) {
          connection(row)
          if saved.directClient != nil, device.direct == nil {
            DirectAttach(changed: draft != nil) { sheet = .direct(device) }.disabled(draft != nil)
          }
        }
      } else {
        Form { connection(row) }
          .scrollEdgeFade()
          .navigationTitle(title)
          .navigationBarTitleDisplayModeInline()
      }
    }
    .toolbar {
      ToolbarItem(placement: .topBarTrailingCompat) {
        confirmingRemoval(of: row, from: .detail) { deviceMenu(row, place: .detail) }
      }
    }
  }

  /// The detail's connection section: one line with the state's badge, which the rows show only as their icon, at its
  /// start and what a tap does at its end, then a failure's reason. Connected, the whole line opens Sessions and ends in
  /// a disclosure chevron; otherwise its end is a button that connects, retries or cancels an attempt under way, and
  /// the badge does nothing. Both take a touch target's height, so the line keeps one height as the state changes.
  private func connection(_ row: DeviceRowItem) -> some View {
    let status = status(of: row)
    let ready = row.client?.isConnected == true && row.client?.snapshotConnection != nil
    let action =
      status.spinner
      ? l.app("devices.cancelConnection")
      : ready
        ? l.app("home.sessions")
        : status.failure == nil
          ? l.shared("remoteDaemons.connect") : l.shared("connection.retry")
    let identifier = (status.spinner ? "device-progress-" : "device-open-") + row.id
    return Section {
      Group {
        if ready {
          Button {
            open(row, status: status)
          } label: {
            statusLine(status, of: row.id) {
              HStack(spacing: 4) {
                Text(verbatim: action).foregroundStyle(Color.primary)
                Image(systemName: "chevron.forward")
                  .font(.footnote.weight(.semibold))
                  .foregroundStyle(Color.secondary)
              }
              .frame(minHeight: touchTargetSide)
            }
            .contentShape(Rectangle())
          }
          .accessibilityLabel(l.phrases([status.text, action]))
          .accessibilityIdentifier(identifier)
        } else {
          statusLine(status, of: row.id) {
            Button(action) { open(row, status: status) }
              // Borderless, so that only the button acts and not a tap anywhere in its row.
              .buttonStyle(.borderless)
              .frame(minHeight: touchTargetSide)
              .contentShape(Rectangle())
              .disabled(draft != nil && !status.spinner)
              .accessibilityIdentifier(identifier)
          }
        }
      }
      // The separator would start where the badge's text does; it starts at the row's edge, as the next one does.
      .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
      if let message = status.failure {
        Button {
          failure = FailureDetail(message: message, device: row.device)
        } label: {
          // The scaled glyph rather than the asset's fixed size, so it grows with the reason at larger text sizes.
          Label {
            Text(verbatim: message.title)
          } icon: {
            LucideIcon.info.view()
          }
          .foregroundStyle(SemanticForeground.dangerText.color)
        }
        .accessibilityHint(l.shared("error.details"))
      }
    }
  }

  /// The state's badge with `action` at the line's end, or under the badge, at the leading edge, where the two do not
  /// fit side by side (a long translation, the largest text sizes).
  private func statusLine<Action: View>(
    _ status: Status, of id: String, @ViewBuilder action: () -> Action
  ) -> some View {
    let badge = fittingBadge(status.text, tint: status.tint, size: .regular, spinner: status.spinner)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(status.text)
      .accessibilityIdentifier("device-status-" + id)
    let action = action()
    return ViewThatFits(in: .horizontal) {
      HStack(spacing: 8) {
        badge.fixedSize()
        Spacer(minLength: 12)
        action.fixedSize()
      }
      VStack(alignment: .leading, spacing: 4) {
        badge
        action
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  private var canShowConnectionFeedback: Bool {
    sheet == nil && failure == nil && model.cancellation == nil && saved.prompts.isEmpty
      && !saved.presentingPromptSheet && keyNotice == nil && saved.keyNotAddedNotices.isEmpty
      && saved.problem == nil && model.devices.errors.current == nil
  }

  private func retryingDirect(_ client: DeviceClient) -> Bool {
    if case .reconnecting(.link(.direct(_))?) = client.state { return true }
    return false
  }

  private var connectionLoadingMessage: String? {
    guard let client = model.opening, canShowConnectionFeedback else { return nil }
    if retryingDirect(client) {
      return l.isolated(client.name) + "\n" + l.shared("remoteDaemons.state.reconnecting")
    }
    return l.app("connection.connecting", l.isolated(client.name))
  }

  private var presentableFailure: AppModel.DeviceFailure? {
    guard canShowConnectionFeedback, let pending = model.deviceFailure,
      model.devices.devices.contains(where: { $0 === pending.client })
    else { return nil }
    return pending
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

  @ViewBuilder private func sheetContent(_ current: DeviceSheet) -> some View {
    switch current {
    case .direct(let device, let scan, let paste):
      if let client = saved.directClient {
        PairDeviceView(
          model: DirectPairing(
            saved: saved, client: client, existing: device,
            kind: UIDevice.current.userInterfaceIdiom == .pad ? .tablet : .phone,
            ssh: { sheet = .form($0) }, close: { sheet = nil }, scanning: scan, pasting: paste),
          open: {
            addedDevice = $0; sheet = nil
          })
      }
    case .scan:
      ScanView(
        onDetails: { sheet = .form(DeviceDraft($0)) },
        onManual: { sheet = .form(DeviceDraft()) }, onCancel: { sheet = nil }
      )
      .lendingForm(l.app("devices.scanQR"), on: nil)
    case .form(let draft):
      DeviceForm(
        attach: draft.base.flatMap { device in
          guard saved.directClient != nil, device.direct == nil else { return nil }
          return { sheet = .direct(device) }
        }, draft: draft,
        onSave: {
          let done = saved.save($0, confirmed: $1, borrowing: $2)
          if draft.base == nil, done { addedDevice = $0 }
          if done || (!current.isEditing && saved.problem != nil) { sheet = nil }
        }, onCancel: { sheet = nil }
      )
      .modifier(StorageProblemAlert(saved: saved, active: current.isEditing))
    }
  }

  // MARK: - Rows

  private func rowView(_ row: DeviceRowItem) -> some View {
    let status = self.status(of: row)
    return HStack(spacing: 0) {
      Button {
        open(row, status: status)
      } label: {
        deviceInfo(row, status: status, showsFailure: true, onTap: { open(row, status: status) })
          .padding(.trailing, 8)
          .frame(maxWidth: .infinity, minHeight: touchTargetSide, alignment: .leading)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(
        l.phrases([row.name, status.text, row.account ?? "", versionLabel(status) ?? "", status.failure?.title ?? ""])
      )
      .accessibilityHint(status.spinner ? l.app("devices.cancelConnection") : openHint(row))
      .overlayPreferenceValue(FailureInfoAnchor.self) { anchor in
        if let message = status.failure, let anchor {
          GeometryReader { proxy in
            let rect = proxy[anchor]
            Button {
              failure = FailureDetail(message: message, device: row.device)
            } label: {
              LucideIcon.info.view(size: 16).foregroundStyle(SemanticForeground.dangerText.color)
                .frame(width: touchTargetSide, height: touchTargetSide, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(l.shared("error.details"))
            .position(x: rect.midX, y: rect.midY)
          }
        }
      }
      deviceMenu(row, place: .row)
    }
  }

  private func removable<Content: View>(_ row: DeviceRowItem, @ViewBuilder content: () -> Content) -> some View {
    confirmingRemoval(of: row, from: .row) {
      content()
        .deleteSwipe(l.shared("common.remove"), available: row.device != nil) { askRemoval(of: row, from: .row) }
    }
  }

  private func askRemoval(of row: DeviceRowItem, from origin: Removal.Origin) {
    guard row.device != nil else { return }
    removal = Removal(id: row.id, origin: origin)
  }

  private func asksRemoval(of id: String, from origin: Removal.Origin) -> Bool {
    removal?.id == id && removal?.origin == origin
  }

  private func confirmingRemoval<Content: View>(
    of row: DeviceRowItem, from origin: Removal.Origin, @ViewBuilder content: () -> Content
  ) -> some View {
    content()
      .lentConfirmationDialog(
        l.shared("remoteDaemons.removeTitle"),
        isPresented: Binding(
          get: { asksRemoval(of: row.id, from: origin) },
          // A late dismissal from one row must not clear what another has asked since.
          set: { if !$0, asksRemoval(of: row.id, from: origin) { removal = nil } }),
        on: nil, presenting: removal.flatMap { saved.device(clientID: $0.id) }
      ) { device in
        LentDialog(
          message: l.sentences([
            l.shared("remoteDaemons.removeSubject", l.isolated(device.displayName)),
            l.shared("remoteDaemons.removeMessage"),
            device.direct != nil ? l.app("direct.remove") : "",
            device.mayHaveKeyLine ? l.shared("remoteDaemons.removeMessage.deviceKey") : "",
            device.mayHaveKeyLine && saved.sharesAccount(device) ? l.app("devices.borrow.othersKeep") : "",
          ]),
          subject: device.id.rawValue,
          buttons: [
            LentButton(label: l.shared("common.remove"), role: .destructive, effect: .destroy) {
              removal = nil
              saved.remove(device)
            },
            .dismiss(l.shared("common.cancel"), isDrawn: false) { removal = nil },
          ])
      }
  }

  private func accountClient(_ target: AccountTarget) -> DeviceClient? {
    guard let client = rows.first(where: { $0.id == target.id })?.client,
      ObjectIdentifier(client) == target.client, client.isConnected, client.snapshotConnection == target.generation
    else { return nil }
    return client
  }

  private func open(_ row: DeviceRowItem, status: Status) {
    if let client = row.client {
      if status.spinner {
        model.cancellation = AppModel.Cancellation(client: client)
      } else {
        model.openDevice(client)
      }
    } else if let device = row.device {
      model.openDevice(device)
    }
  }

  private func openHint(_ row: DeviceRowItem) -> String {
    guard let client = row.client, client.state != .idle else {
      return l.shared("remoteDaemons.connectLabel", l.isolated(row.name))
    }
    return client.state.offersRetry ? l.shared("connection.retry") : ""
  }

  private func versionLabel(_ status: Status) -> String? {
    status.version.map { l.shared("settings.about.version", l.isolated($0)) }
  }

  /// What a row shows of a device, in the compact list and the iPad sidebar alike: the state's icon, the name, the
  /// address on one line, the daemon version and, where no detail column shows it, the failure. At the largest text
  /// sizes the name has no room beside the icon, so the icon takes a line of its own above it, starting where the name
  /// does. `onTap` is what a tap on an address too long for its line does, since that line scrolls.
  private func deviceInfo(
    _ row: DeviceRowItem, status: Status, showsFailure: Bool, onTap: @escaping () -> Void
  ) -> some View {
    let stacked = dynamicTypeSize.isAccessibilitySize
    let layout =
      stacked
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
      : AnyLayout(HStackLayout(spacing: 12))
    return layout {
      // Stacked, the icon outgrows the 32 pt column, so it goes without one to start where the name starts.
      DeviceStatusGlyph(kind: status.glyph)
        .frame(width: stacked ? nil : 32)
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: row.name).foregroundStyle(Color.primary)
        if let account = row.account {
          if row.device?.direct != nil {
            Text(verbatim: account).font(.footnote).foregroundStyle(Color.secondary)
              .lineLimit(nil).fixedSize(horizontal: false, vertical: true)
          } else {
            SidebarText(account, onTap: onTap).font(.footnote).foregroundStyle(Color.secondary)
          }
        }
        if let version = status.version {
          fittingBadge(l.isolated("v" + version), style: .bordered)
        }
        if showsFailure, let message = status.failure {
          HStack(alignment: .firstLineCenter, spacing: 4) {
            Text(verbatim: message.title)
              .font(.caption)
              .foregroundStyle(SemanticForeground.dangerText.color)
              .fixedSize(horizontal: false, vertical: true)
              .firstLineCenterGuide()
            // Reserve the inline position while keeping Details outside the retry button's label.
            Color.clear.frame(width: touchTargetSide, height: 24)
              .anchorPreference(key: FailureInfoAnchor.self, value: .bounds) { $0 }
              .accessibilityHidden(true)
          }
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  /// Where a device's More menu is: a compact row, an iPad sidebar row, or the iPad detail's toolbar, which keeps it
  /// while the sidebar is hidden. Edit is the compact list's alone: in columns the detail edits the device in place.
  private enum MenuPlace { case row, sidebar, detail }

  private func deviceMenu(_ row: DeviceRowItem, place: MenuPlace) -> some View {
    Menu {
      if place == .row, let device = row.device, device.hasSSH || device.direct != nil {
        Button(l.shared("common.edit"), lucide: .pencil) { sheet = .form(DeviceDraft(device)) }
      }
      Button(l.app("settings.accountsAccess.title"), lucide: .accounts) {
        guard let client = row.client, client.isConnected, let generation = client.snapshotConnection else { return }
        let target = AccountTarget(id: row.id, client: ObjectIdentifier(client), generation: generation)
        if accountClient(target) != nil { accountTarget = target }
      }
      .disabled(row.client?.isConnected != true || row.client?.snapshotConnection == nil)
      // Only an explanation, so it is offered whether or not the device is connected.
      Button(l.shared("settings.title"), lucide: .settings) { settingsNote = row.name }
        .accessibilityIdentifier("device-settings")
      if let client = row.client, isConnecting(client) || canDisconnect(client.state) {
        Divider()
        Button(
          isConnecting(client) ? l.app("devices.cancelConnection") : l.shared("statusItem.disconnect"), lucide: .unplug
        ) {
          if isConnecting(client) {
            model.cancellation = AppModel.Cancellation(client: client)
          } else if let device = row.device {
            saved.disconnect(device)
          } else {
            model.devices.remove(id: row.id)
          }
        }
      }
      if row.device != nil {
        Divider()
        Button(role: .destructive) {
          askRemoval(of: row, from: place == .detail ? .detail : .row)
        } label: {
          Label(l.shared("common.remove"), lucide: .trash2)
        }
        .tint(.red)
      }
    } label: {
      if place == .detail { LucideIcon.ellipsisVertical.actionIcon() } else { ListActionIcon.more }
    }
    .buttonStyle(.borderless)
    .accessibilityLabel(l.shared("common.moreActions") + ", " + l.isolated(row.name))
    .accessibilityIdentifier((place == .sidebar ? "device-sidebar-actions-" : "device-actions-") + row.id)
  }

  private func isConnecting(_ client: DeviceClient) -> Bool {
    if model.opening === client { return true }
    switch client.state {
    case .connecting, .reconnecting: return true
    default: return false
    }
  }

  private func canDisconnect(_ state: ConnectionState) -> Bool {
    switch state {
    case .idle, .disconnected: false
    case .connected, .connecting, .reconnecting, .incompatible: true
    }
  }

  /// A single translated state or a development version can be wider than the available line.
  private func fittingBadge(
    _ text: String, tint: Color? = nil, style: SoftBadge.Style = .soft, size: SoftBadge.Size = .compact,
    spinner: Bool = false
  ) -> some View {
    ViewThatFits(in: .horizontal) {
      SoftBadge(text, tint: tint, style: style, size: size, spinner: spinner)
      Text(verbatim: text)
        .font(size.font)
        .foregroundStyle(tint ?? (style == .bordered ? Color.secondary : Color.primary))
        .fixedSize(horizontal: false, vertical: true)
    }
  }

  private struct Status {
    var text: String
    var tint: Color?
    var version: String?
    var failure: FailureMessage?
    var glyph: DeviceStatusGlyph.Kind = .idle
    var spinner: Bool { glyph == .busy }
  }

  private func status(of row: DeviceRowItem) -> Status {
    let idle = Status(text: l.shared("remoteDaemons.state.notConnected"))
    guard let client = row.client else { return idle }
    // Opening stays pending across Direct retries. Keep the failure visible during backoff.
    if model.opening === client, !retryingDirect(client) {
      return Status(text: l.shared("remoteDaemons.state.connecting"), tint: .blue, glyph: .busy)
    }
    func failed(_ message: FailureMessage) -> Status {
      Status(
        text: l.shared("settings.accounts.mcp.server.failedLabel"), tint: SemanticForeground.dangerText.color,
        failure: message, glyph: .failed)
    }
    let address = row.device.map { "\($0.host):\($0.port)" } ?? row.name
    switch client.state {
    case .idle: return idle
    case .connecting:
      return Status(text: l.shared("remoteDaemons.state.connecting"), tint: .blue, glyph: .busy)
    case .connected:
      let version = client.daemon?.daemonVersion.trimmingCharacters(in: .whitespacesAndNewlines)
      return Status(
        text: l.shared("remoteDaemons.state.connected"), tint: SemanticForeground.successText.color,
        version: version?.isEmpty == false ? version : nil, glyph: .connected)
    case .reconnecting(let problem):
      let message = problem.map { l.failureMessage($0, name: row.name, address: address) }
      // A refusal (a sign-in, host key or owner key refused) is retried only after a long wait, so the row names it
      // rather than saying it is reconnecting.
      if case .link(let failure)? = problem, failure.isRefusal, let message { return failed(message) }
      return Status(
        text: l.shared("remoteDaemons.state.reconnecting"), tint: .blue, failure: message, glyph: .busy)
    case .disconnected(let problem):
      let message = l.failureMessage(problem, name: row.name, address: address)
      return failed(message)
    case .incompatible(let generation, let version):
      let message = l.mismatch(
        name: l.isolated(row.name), daemonVersion: version, daemonGeneration: generation,
        appGeneration: ProtocolGeneration.current)
      return failed(message)
    }
  }
}
