import OctoboardClient
import OctoboardTransport
import SwiftUI

/// Clean up before uninstalling ("Clean up before uninstalling" in `docs/product/remote-devices-in-the-ios-app.md`),
/// following the desktop application's main window (`docs/product/clean-up-before-uninstalling.md`), for what this app
/// adds outside itself: its own key on the hosts of the saved devices, and the private keys its keychain holds. It is
/// the app's, done on the device the app is on, so it is reached from the Remote devices list without connecting to any daemon; a daemon's Settings only say where
/// it is (`UninstallCleanupElsewhere`). The row says how many items are in effect, read each time it is shown and after
/// every clean-up; Remove all asks first, reading again, lists the items behind a disclosure, and asks for the word for
/// "remove" to be typed; the result then takes the confirmation's place.
struct UninstallCleanupScreen: View {
  var onClose: () -> Void
  @Environment(\.localizer) private var l
  @Environment(\.savedDevices) private var saved
  /// What is in effect; nil until the first read has answered.
  @State private var listing: DeviceKeyCleanup.Listing?
  @State private var confirming = false

  var body: some View {
    NavigationStack {
      Form { UninstallCleanupRow(listing: listing) { confirming = true } }
        .onAppear(perform: read)
        // On the form, not on its row: a sheet presented from a row inside a form does not show.
        .sheet(isPresented: $confirming, onDismiss: read) {
          UninstallCleanupFlow(isPresented: $confirming)
        }
        .navigationTitle(Text(verbatim: l.shared("settings.uninstall.row.label")))
        .navigationBarTitleDisplayModeInline()
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button(l.shared("common.close"), action: onClose)
          }
        }
    }
  }

  private func read() {
    listing = saved?.keysInEffect() ?? DeviceKeyCleanup.Listing(items: [])
  }
}

/// The row in a daemon's Settings › Cleanup: where the clean-up is done, as the desktop's remote window says it, with
/// no action, since a daemon's Settings cannot remove the app.
struct UninstallCleanupElsewhere: View {
  @Environment(\.localizer) private var l

  var body: some View {
    Section {
      VStack(alignment: .leading, spacing: 4) {
        Text(verbatim: l.shared("settings.uninstall.row.label"))
        Text(verbatim: l.app("settings.uninstall.elsewhere.app")).font(.footnote).foregroundStyle(.secondary)
      }
      .accessibilityElement(children: .combine)
    }
    .id("cleanup.uninstall")
  }
}

/// The row: what it does, how many items are in effect, and Remove all.
private struct UninstallCleanupRow: View {
  /// What is in effect; nil until the first read has answered.
  var listing: DeviceKeyCleanup.Listing?
  var removeAll: () -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    Section {
      VStack(alignment: .leading, spacing: 4) {
        Text(verbatim: l.shared("settings.uninstall.row.description")).font(.footnote).foregroundStyle(.secondary)
        if let status { Text(verbatim: status).font(.footnote) }
      }
      .accessibilityElement(children: .combine)
      // Nothing to remove is what the status says, so the button gives no reason of its own.
      Button(role: .destructive, action: removeAll) {
        Text(verbatim: l.shared("settings.uninstall.clear.action"))
      }
      .disabled(listing?.isEmpty ?? true)
    }
  }

  private var status: String? {
    guard let listing else { return nil }
    if !listing.unreadable.isEmpty { return l.shared("settings.uninstall.row.unread") }
    if listing.items.isEmpty { return l.shared("settings.uninstall.row.nothing") }
    return l.shared("settings.uninstall.row.count", listing.items.count)
  }
}

/// Remove all: its confirmation, read afresh as it opens, then the result in its place.
private struct UninstallCleanupFlow: View {
  @Binding var isPresented: Bool
  @Environment(\.savedDevices) private var saved
  @State private var listing: DeviceKeyCleanup.Listing?
  @State private var results: [DeviceKeyCleanup.Result]?

  var body: some View {
    // A container that is always there, so its `onAppear` runs before anything is read: modifiers on a `Group` go to
    // its children, and with none it would run nothing.
    ZStack {
      if let results {
        UninstallResult(results: results) { isPresented = false }
      } else if let listing {
        UninstallConfirmation(listing: listing, isPresented: $isPresented, read: read) {
          results = await saved?.removeAllKeys(listing) ?? []
        }
      } else {
        ProgressView()
      }
    }
    .onAppear {
      read()
      // Everything answered in full and nothing is left: it closes without removing anything.
      if listing?.isEmpty == true { isPresented = false }
    }
  }

  private func read() {
    listing = saved?.keysInEffect() ?? DeviceKeyCleanup.Listing(items: [])
  }
}

/// The confirmation: the sentence, the alert for what could not be read with Try again, the count of what will be
/// removed opening its list, what is kept, and the word to type.
private struct UninstallConfirmation: View {
  var listing: DeviceKeyCleanup.Listing
  @Binding var isPresented: Bool
  var read: () -> Void
  var onConfirm: () async -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    let count = listing.items.count
    ConfirmSheet(
      title: l.shared("settings.uninstall.confirm.title"), subject: l.shared("settings.uninstall.confirm.summary"),
      confirmLabel: l.shared("settings.uninstall.clear.action"), destructive: true,
      typeToConfirm: l.shared("dialog.typeToConfirm.remove"), holding: DeviceKeyCleanup.targets(listing).isEmpty,
      isPresented: $isPresented
    ) {
      if !listing.unreadable.isEmpty {
        Section {
          Label {
            Text(verbatim: l.app("settings.uninstall.readFailed.title")).font(.subheadline.weight(.semibold))
          } icon: {
            Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red)
          }
          let action = l.isolated(l.shared("settings.uninstall.clear.action"))
          if count > 0 {
            Text(verbatim: l.shared("settings.uninstall.readFailed.body", action)).font(.footnote)
          } else if !DeviceKeyCleanup.targets(listing).isEmpty {
            // Nothing is listed, but the devices that could not be read are tried all the same.
            Text(verbatim: l.app("settings.uninstall.readFailed.unlisted", action)).font(.footnote)
          }
          DetailsDisclosure(text: listing.unreadable.map(\.detail).joined(separator: "\n"))
          Button(l.shared("error.tryAgain"), action: read)
        }
      }
      if count > 0 {
        Section {
          DisclosureGroup {
            ForEach(listing.items) { item in CleanupItemLine(item: item) }
          } label: {
            Text(verbatim: l.shared("settings.uninstall.confirm.items", count))
          }
        } footer: {
          // Nothing is lost: each key is only turned off, and turning it on again adds it back.
          Text(verbatim: l.sentences([l.shared("settings.uninstall.confirm.kept"), l.turnBackOn]))
        }
      }
    } onConfirm: {
      await onConfirm()
      // The result takes the confirmation's place.
      return false
    }
  }
}

/// One item as it is listed, the same wherever it is: its kind, whom the key signs in as in secondary text, and Private
/// key only for a private key left alone.
private struct CleanupItemLine: View {
  var item: DeviceKeyCleanup.Item
  @Environment(\.localizer) private var l

  var body: some View {
    HStack(spacing: 8) {
      VStack(alignment: .leading, spacing: 2) {
        Text(verbatim: l.app("devices.deviceKey.label"))
        if let device = item.device {
          Text(verbatim: "\(device.user)@\(device.host)")
            .font(.footnote)
            .foregroundStyle(.secondary)
            .environment(\.layoutDirection, .leftToRight)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
      }
      Spacer(minLength: 4)
      if item.kind == .privateKeyOnly { SoftBadge(l.shared("settings.uninstall.item.deviceKey.privateOnly")) }
    }
    .accessibilityElement(children: .combine)
  }
}

/// What the clean-up came to: a summary marked by its outcome, each item not removed with what stays of it and why,
/// and the items removed, each line marked removed or not, the mark read first.
private struct UninstallResult: View {
  var results: [DeviceKeyCleanup.Result]
  var onClose: () -> Void
  @Environment(\.localizer) private var l
  /// VoiceOver lands on the summary as the result takes the confirmation's place.
  @AccessibilityFocusState private var summaryFocused: Bool

  var body: some View {
    let left = results.filter { !$0.removed }
    let removed = results.filter(\.removed)
    NavigationStack {
      Form {
        Section {
          Label {
            Text(verbatim: summary(left: left.count, removed: removed.count))
          } icon: {
            mark(removed: left.isEmpty)
          }
          .accessibilityElement(children: .combine)
          .accessibilityFocused($summaryFocused)
          .onAppear { DispatchQueue.main.async { summaryFocused = true } }
        } footer: {
          Text(verbatim: l.turnBackOn)
        }
        if !left.isEmpty {
          Section(l.shared("settings.uninstall.result.left")) {
            ForEach(left, id: \.item.id) { result in
              VStack(alignment: .leading, spacing: 6) {
                Label {
                  CleanupItemLine(item: result.item)
                } icon: {
                  mark(removed: false)
                }
                .accessibilityElement(children: .combine)
                Text(verbatim: l.sentences(reasons(result.outcome))).font(.footnote)
                DetailsDisclosure(text: l.keyRemovalText(result.outcome, device: result.item.device))
              }
            }
          }
        }
        if !removed.isEmpty {
          Section {
            DisclosureGroup {
              ForEach(removed, id: \.item.id) { result in
                Label {
                  CleanupItemLine(item: result.item)
                } icon: {
                  mark(removed: true)
                }
                .accessibilityElement(children: .combine)
              }
            } label: {
              Text(verbatim: l.shared("settings.uninstall.result.removed", removed.count))
            }
          }
        }
      }
      .navigationTitle(Text(verbatim: l.shared("settings.uninstall.result.title")))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(l.shared("common.close"), action: onClose)
        }
      }
    }
  }

  /// The mark of an outcome, named for VoiceOver, which reads it before the line.
  private func mark(removed: Bool) -> some View {
    Image(systemName: removed ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
      .foregroundStyle(removed ? Color.green : Color.orange)
      .accessibilityLabel(
        Text(verbatim: l.shared(removed ? "settings.uninstall.result.cleared" : "settings.uninstall.result.left")))
  }

  private func summary(left: Int, removed: Int) -> String {
    if left == 0 { return l.shared("settings.uninstall.done.all") }
    if removed == 0 { return l.shared("settings.uninstall.done.left", left) }
    return l.shared("settings.uninstall.done.mixed", values: ["count": left, "removed": l.number(removed)])
  }

  /// One sentence for each part that stays, as the desktop's result words a key not removed.
  private func reasons(_ outcome: DeviceKeyRemoval.Outcome) -> [String] {
    var sentences: [String] = []
    switch outcome.line {
    case .leftOnHost: sentences.append(l.shared("settings.uninstall.result.reason.keyLine"))
    case .fileIncomplete: sentences.append(l.shared("settings.uninstall.result.reason.fileIncomplete"))
    case .removed where outcome.privateKeyLeft != nil:
      sentences.append(l.shared("settings.uninstall.result.deviceKey.lineRemoved"))
    case .removed, .notInstalled: break
    }
    if outcome.privateKeyKept { sentences.append(l.app("devices.deviceKey.privateKeyKept")) }
    if outcome.privateKeyLeft != nil { sentences.append(l.app("settings.uninstall.reason.privateKey")) }
    return sentences
  }
}

extension Localizer {
  /// That the saved devices stay and a key is added again by turning its switch on, naming the switch.
  fileprivate var turnBackOn: String {
    app("settings.uninstall.turnBackOn", isolated(app("devices.deviceKey.label")))
  }
}
