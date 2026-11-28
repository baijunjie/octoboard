import OctoboardClient
import OctoboardProtocol
import OctoboardTransport
import SwiftUI

/// A device with no state to show yet: connecting to it, or the reason it could not be reached, with Try again.
struct ConnectionView: View {
  let client: DeviceClient
  var onShowDevices: () -> Void
  @Environment(\.localizer) private var l
  @Environment(\.savedDevices) private var saved

  var body: some View {
    NavigationStack {
      Group {
        if case .disconnected(let failure) = client.state {
          ContentUnavailableView {
            Label(l.shared("connection.disconnected"), systemImage: "bolt.horizontal.circle")
          } description: {
            Text(verbatim: l.reason(failure, name: client.name, address: address))
          } actions: {
            Button(l.shared("connection.retry")) { client.retry() }
              .buttonStyle(.borderedProminent)
              .controlSize(.large)
          }
        } else {
          VStack(spacing: 16) {
            ProgressView()
              .controlSize(.large)
            Text(verbatim: l.app("connection.connecting", l.isolated(client.name)))
              .font(.headline)
            if case .reconnecting(let problem?) = client.state {
              Text(verbatim: l.reason(problem, name: client.name, address: address))
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            }
            if client.state.offersRetry {
              Button(l.shared("connection.retry")) { client.retry() }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
            }
          }
          .padding()
        }
      }
      .toolbar { DevicesButton(action: onShowDevices) }
      .navigationTitle(client.name)
      .navigationBarTitleDisplayModeInline()
    }
  }

  private var address: String { saved?.address(clientID: client.id) ?? client.name }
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
      ContentUnavailableView {
        Label(l.shared("connection.incompatible.title"), systemImage: "exclamationmark.triangle")
      } description: {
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
      }
      .toolbar { DevicesButton(action: onShowDevices) }
      .navigationTitle(client.name)
      .navigationBarTitleDisplayModeInline()
    }
  }
}

/// The banner over the main screen while the connection is being restored (the state last received stays on screen
/// until the fresh snapshot replaces it), or once it was lost, with Try again.
struct ConnectionBanner: View {
  let client: DeviceClient
  @Environment(\.localizer) private var l
  @Environment(\.savedDevices) private var saved

  private var address: String { saved?.address(clientID: client.id) ?? client.name }

  var body: some View {
    switch client.state {
    case .reconnecting(let problem):
      banner(
        l.shared("connection.reconnecting"),
        detail: problem.map { l.reason($0, name: client.name, address: address) } ?? "",
        retry: client.state.offersRetry)
    case .disconnected(let failure):
      banner(
        l.shared("connection.disconnected"), detail: l.reason(failure, name: client.name, address: address),
        retry: client.state.offersRetry)
    default:
      EmptyView()
    }
  }

  private func banner(_ title: String, detail: String, retry: Bool) -> some View {
    HStack(spacing: 10) {
      if retry {
        Image(systemName: "bolt.horizontal.circle.fill").foregroundStyle(.orange)
      } else {
        ProgressView()
      }
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: title).font(.subheadline.weight(.semibold))
        if !detail.isEmpty {
          // The whole reason, never cut: it is what says what to do.
          Text(verbatim: detail).font(.caption).foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      Spacer(minLength: 0)
      if retry {
        Button {
          client.retry()
        } label: {
          Text(verbatim: l.shared("connection.retry")).touchTarget()
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
      }
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 8)
    .background(.bar)
    .overlay(alignment: .bottom) { Divider() }
    .accessibilityElement(children: .combine)
  }
}

/// The way back to the device list.
struct DevicesButton: ToolbarContent {
  var action: () -> Void
  @Environment(\.localizer) private var l

  var body: some ToolbarContent {
    ToolbarItem(placement: .topBarLeadingCompat) {
      Button(action: action) {
        Label(l.shared("remoteDevices.label"), systemImage: "chevron.backward")
      }
    }
  }
}
