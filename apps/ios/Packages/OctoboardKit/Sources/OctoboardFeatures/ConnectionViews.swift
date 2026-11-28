import OctoboardClient
import OctoboardProtocol
import OctoboardTransport
import SwiftUI

/// Sessions can be selected before the first snapshot, for example by a notification.
struct ConnectionView: View {
  let client: DeviceClient
  let isActive: Bool
  var onShowDevices: () -> Void
  @Environment(\.localizer) private var l
  @Environment(\.savedDevices) private var saved

  var body: some View {
    NavigationStack {
      ZStack {
        if let failure = retryProblem {
          EmptyStateView(lucide: .unplug, title: Text(verbatim: l.app("connection.remoteDisconnected"))) {
            Text(verbatim: reason(failure))
          } actions: {
            Button(l.shared("connection.retry")) { client.retry() }
              .buttonStyle(.primary)
              .controlSize(.large)
          }
        } else if client.state == .idle {
          ConnectDeviceEmptyState(onShowDevices: onShowDevices)
        } else {
          Color.clear
        }
      }
      .navigationTitle(title)
      .navigationBarTitleDisplayModeInline()
    }
    .preference(key: LoadingRequest.self, value: loading)
  }

  private var title: String { retryProblem == nil ? "" : client.name }

  private var retryProblem: ConnectionProblem? {
    guard client.state.offersRetry else { return nil }
    switch client.state {
    case .disconnected(let problem), .reconnecting(let problem?): return problem
    default: return nil
    }
  }

  private var loading: LoadingRequest? {
    guard isActive, client.state != .idle, retryProblem == nil else { return nil }
    var detail: String?
    if case .reconnecting(let problem?) = client.state { detail = reason(problem) }
    return LoadingRequest(message: l.app("connection.connecting", l.isolated(client.name)), detail: detail)
  }

  private func reason(_ problem: ConnectionProblem) -> String {
    l.reason(problem, name: client.name, address: saved?.address(clientID: client.id) ?? client.name)
  }
}

/// A daemon of another protocol generation: the app does not go on with it, and says both versions.
struct IncompatibleView: View {
  let client: DeviceClient
  var generation: Int
  var version: String
  var onShowDevices: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    NavigationStack {
      EmptyStateView(lucide: .circleAlert, title: Text(verbatim: l.shared("connection.incompatible.title"))) {
        VStack(spacing: 8) {
          Text(verbatim: l.app("connection.incompatible.body"))
          Text(
            verbatim: l.app(
              "connection.incompatible.versions", l.number(ProtocolGeneration.current), l.number(generation),
              l.isolated(version))
          )
          .font(.footnote)
          .foregroundStyle(.secondary)
        }
      } actions: {
        EmptyView()
      }
      .toolbar { DevicesButton(action: onShowDevices) }
      .navigationTitle(client.name)
      .navigationBarTitleDisplayModeInline()
    }
  }
}

/// Only failures with an immediate recovery action take space above the workspace.
struct ConnectionBanner: View {
  let client: DeviceClient
  @Environment(\.localizer) private var l
  @Environment(\.savedDevices) private var saved

  var body: some View {
    if client.state.offersRetry {
      switch client.state {
      case .reconnecting(let problem?), .disconnected(let problem):
        banner(problem)
      default:
        EmptyView()
      }
    }
  }

  private func banner(_ problem: ConnectionProblem) -> some View {
    let address = saved?.address(clientID: client.id) ?? client.name
    let detail = l.reason(problem, name: client.name, address: address)
    return HStack(spacing: 10) {
      LucideIcon.unplug.view().foregroundStyle(SemanticForeground.warningMark.color)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: l.app("connection.remoteDisconnected")).font(.subheadline.weight(.semibold))
        if !detail.isEmpty {
          // The whole reason, never cut: it is what says what to do.
          Text(verbatim: detail).font(.caption).foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      Spacer(minLength: 0)
      Button {
        client.retry()
      } label: {
        Text(verbatim: l.shared("connection.retry")).touchTarget()
      }
      .buttonStyle(.bordered)
      .controlSize(.small)
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 8)
    .background(.bar)
    .overlay(alignment: .bottom) { Divider() }
    .accessibilityElement(children: .contain)
  }
}

/// The way back to the device list.
struct DevicesButton: ToolbarContent {
  var action: () -> Void
  @Environment(\.localizer) private var l

  var body: some ToolbarContent {
    ToolbarItem(placement: .topBarLeadingCompat) {
      BackButton(title: l.shared("remoteDevices.label"), action: action)
    }
  }
}
