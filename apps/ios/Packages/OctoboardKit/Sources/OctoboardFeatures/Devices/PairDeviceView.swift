import OctoboardClient
import OctoboardTransport
import SwiftUI

struct DirectAttach: View {
  var changed = false
  let action: () -> Void
  @Environment(\.localizer) private var l
  var body: some View {
    Section {
      Button(l.app("direct.attach"), lucide: .scanQrCode) { action() }
    } header: {
      Text(verbatim: l.app("direct.method"))
    } footer: {
      SectionHint(l.app(changed ? "direct.unsaved" : "direct.keep"))
    }
  }
}

struct DirectSettingsButton: View {
  @Environment(\.localizer) private var l
  @Environment(\.openURL) private var openURL
  var body: some View {
    Button(l.app("direct.settings")) {
      if let settings = URL(string: UIApplication.openSettingsURLString) { openURL(settings) }
    }
  }
}

struct PairDeviceView: View {
  @State var model: DirectPairing
  let open: (Device) -> Void
  @Environment(\.localizer) private var l
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.scenePhase) private var phase
  @Environment(\.appLock) private var lock
  @ScaledMetric(relativeTo: .largeTitle) private var successSize: CGFloat = 64
  @ScaledMetric(relativeTo: .largeTitle) private var codeSize: CGFloat = 52
  var body: some View {
    ZStack {
      if model.scanning {
        ScanView(
          directOnly: model.existing != nil, onDirect: { model.inspect($0, at: .now) },
          openSSH: model.existing == nil ? { model.ssh(DeviceDraft()) } : nil,
          onDetails: { details in
            if model.existing == nil {
              model.ssh(DeviceDraft(details))
            } else {
              model.scanning = false; model.error = .invalid
            }
          },
          onManual: {
            model.scanning = false; model.pasting = true
          }, onCancel: { model.interrupt() })
      } else {
        NavigationStack {
          VStack(spacing: 0) {
            if let paired = model.paired {
              success(paired)
            } else {
              Form {
                if let pending = model.pending, let target = model.target {
                  waiting(pending.code, target: target)
                } else if model.work != nil {
                  HStack {
                    LoadingIndicator.inline(tint: .primary).accessibilityHidden(true)
                    Text(verbatim: progress).fixedSize(horizontal: false, vertical: true)
                  }
                } else if let target = model.target, model.invitation != nil {
                  review(target)
                } else if model.pasting {
                  paste
                } else {
                  choices
                }
              }
              .scrollEdgeFade()
            }
          }
          .navigationTitle(title)
          .navigationBarTitleDisplayModeInline()
          .toolbar {
            ToolbarItem(placement: .cancellationAction) {
              CloseButton(title: model.paired == nil ? l.shared("common.cancel") : nil) {
                model.interrupt()
              }
            }
            ToolbarItem(placement: .confirmationAction) {
              if model.invitation != nil {
                Button(l.app("direct.send"), action: model.request)
                  .spokenInFull(l.app("direct.request"), short: l.app("direct.send"))
              } else if model.pasting && model.work == nil {
                Button(l.app("devices.continue")) { model.inspect(model.text, at: model.pastedAt) }.disabled(
                  !model.acceptsPaste)
              }
            }
          }
        }
      }
    }
    .presentationDetents([.large])
    .onChange(of: announcement, initial: true) { _, message in
      if let message { AccessibilityNotification.Announcement(message).post() }
    }
    .interactiveDismissDisabled(model.requested)
    .onChange(of: model.pending?.code) { _, code in
      if let code {
        AccessibilityNotification.Announcement(
          l.app("direct.code") + " " + code.map(String.init).joined(separator: " ")
        ).post()
      }
    }
    .onChange(of: model.paired) { _, device in
      if device != nil { AccessibilityNotification.Announcement(l.app("direct.success")).post() }
    }
    .onDisappear { model.cancel() }
    .onChange(of: phase == .background || lock?.isLocked == true) { _, unavailable in
      if unavailable { model.interrupt(background: true) }
    }
    .alert(
      model.error.map { l.app("direct." + $0.messageKey) } ?? "",
      isPresented: Binding(get: { model.error != nil }, set: { if !$0 { model.error = nil } }), presenting: model.error
    ) { failure in
      if failure == .permission {
        DirectSettingsButton()
      } else if DirectPairing.rescan(failure) {
        Button(l.app("direct.rescan")) { model.scanning = true }
      }
      if let alternate = fallback(failure) {
        Button(l.app("direct.fallback")) {
          var draft = DeviceDraft(alternate)
          draft.fingerprint = ""
          model.ssh(draft)
        }
      }
      Button(failureDismissLabel(failure), role: offersMore(failure) ? .cancel : nil) { model.close() }
    } message: { failure in
      Text(verbatim: explanation(failure))
    }
    // Pairing is carried out on the device; an application may only close its failure.
    .lending(
      model.error.map { l.app("direct." + $0.messageKey) } ?? "",
      model.error.map { failure in
        LentDialog(buttons: [
          .dismiss(failureDismissLabel(failure)) {
            model.close()
            model.error = nil
          }
        ])
      }, to: nil
    )
    .lendingForm(model.scanning ? l.app("devices.scanQR") : title, on: nil)
  }

  /// Whether the failure's alert offers something besides closing.
  private func offersMore(_ failure: DirectFailure) -> Bool {
    failure == .permission || DirectPairing.rescan(failure) || fallback(failure) != nil
  }

  private func failureDismissLabel(_ failure: DirectFailure) -> String {
    l.shared(offersMore(failure) ? "common.cancel" : "error.acknowledge")
  }

  private func explanation(_ failure: DirectFailure) -> String {
    let body = l.app(
      "direct." + failure.messageKey + "Body",
      failure == .clock ? l.number(DirectInvitation.clockTolerance) : l.isolated(model.target?.name ?? ""))
    guard model.uncertain else { return body }
    let check = l.app("direct.uncertainBody")
    return failure == .cancelled ? check : body + "\n\n" + check
  }

  private func fallback(_ failure: DirectFailure) -> ConnectionDetails? {
    guard failure.offersSSH, model.replacing == nil, model.existing == nil else { return nil }
    return model.target?.ssh.flatMap(ConnectionDetails.init)
  }

  private var progress: String { l.app(model.requested ? "direct.sending" : "direct.checking") }
  private var announcement: String? {
    if model.pending != nil || model.paired != nil { return nil }
    if model.work != nil { return progress }
    if model.invalidPaste { return l.app("direct.invalid") }
    if let target = model.target, model.invitation != nil {
      return [l.app("direct.review"), target.name, l.app("direct.service"), target.origin].joined(separator: ", ")
    }
    return nil
  }
  private var title: String {
    if model.pasting { return l.app("devices.importFromLink") }
    if model.invitation != nil || model.requested || model.paired != nil { return l.app("direct.review") }
    return model.existing == nil ? l.shared("remoteDaemons.add") : l.app("direct.attach")
  }

  @ViewBuilder private var choices: some View {
    Section {
      Button(l.app("devices.scanQR"), lucide: .scanQrCode) { model.scanning = true }
      Button(l.app("devices.importFromLink"), lucide: .link) { model.pasting = true }
    } header: {
      Text(verbatim: l.app("direct.label"))
    } footer: {
      SectionHint(l.app("direct.guide"))
    }
    if model.existing == nil {
      Section {
        Button(l.app("direct.sshLink"), lucide: .squareTerminal) { model.ssh(DeviceDraft()) }
      } header: {
        Text(verbatim: l.app("direct.other"))
      } footer: {
        SectionHint(l.app("direct.legacy"))
      }
    }
  }

  private var paste: some View {
    Section {
      LinkInputRow(text: $model.text) {
        SecureField(
          l.shared("remoteDaemons.form.details"), text: $model.text,
          prompt: Text(verbatim: DirectInvitation.scheme + "…")
        )
        .plainTextInput()
        .fieldName(l.shared("remoteDaemons.form.details"))
      }
    } header: {
      Text(verbatim: l.shared("remoteDaemons.form.details"))
    } footer: {
      VStack(alignment: .leading, spacing: 6) {
        if model.invalidPaste { FormError(text: l.app("direct.invalid")) }
        SectionHint(l.app("direct.guide"))
      }
    }
  }

  @ViewBuilder private func review(_ target: DirectTarget) -> some View {
    if let replacing = model.replacing {
      Section {
        LabeledContent(l.app("direct.existing"), value: l.isolated(replacing.displayName))
        if replacing.direct?.origin != target.origin {
          Text(verbatim: l.app("direct.serviceChanged"))
        }
      } footer: {
        SectionHint(l.app("direct.replace"))
      }
    } else if let existing = model.existing {
      Section {
        LabeledContent(
          l.app("direct.existing"),
          value: l.isolated(existing.displayName) + " · " + l.isolated(existing.user + "@" + existing.host))
      } footer: {
        SectionHint(l.app("direct.check"))
      }
    }
    Section {
      LabeledContent(l.app("direct.target"), value: l.isolated(target.name))
      VStack(alignment: .leading, spacing: 6) {
        Text(verbatim: l.app("direct.service"))
        Text(verbatim: l.isolated(target.origin)).foregroundStyle(.secondary)
      }
    } footer: {
      SectionHint(l.app("direct.once"))
    }
    Section(l.app("direct.privacy")) {
      ForEach(["content", "data", "stun"], id: \.self) { key in
        Text(verbatim: l.app("direct." + key)).font(.subheadline)
      }
    }
  }

  private func waiting(_ code: String, target: DirectTarget) -> some View {
    Section {
      VStack(spacing: 14) {
        Text(verbatim: l.isolated(target.name)).font(.headline)
        Text(verbatim: l.app("direct.code")).font(.subheadline).foregroundStyle(.secondary)
        Text(verbatim: l.isolated(String(code.prefix(3)) + " " + String(code.suffix(3))))
          .font(.system(size: codeSize, weight: .bold).monospacedDigit())
          .lineLimit(1).minimumScaleFactor(0.35)
          .accessibilityLabel(Text(verbatim: code.map(String.init).joined(separator: " ")))
        HStack {
          LoadingIndicator.inline(tint: .primary).accessibilityHidden(true)
          Text(verbatim: l.app("direct.wait")).fixedSize(horizontal: false, vertical: true)
        }.font(.subheadline)
      }.multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.vertical)
    } footer: {
      SectionHint(l.app("direct.compare"))
    }
  }

  private func success(_ device: Device) -> some View {
    ScrollView {
      VStack(spacing: 28) {
        VStack(spacing: 16) {
          Image(systemName: "checkmark.circle.fill")
            .font(.system(size: successSize))
            .foregroundStyle(SemanticForeground.successMark.color)
            .accessibilityHidden(true)
          Text(verbatim: l.app("direct.success"))
            .font(.title.bold())
            .accessibilityAddTraits(.isHeader)
          VStack(spacing: 8) {
            Text(verbatim: l.isolated(device.displayName)).font(.headline)
            Text(verbatim: l.app("direct.saved")).font(.subheadline).foregroundStyle(.secondary)
          }
        }
        Button {
          open(device)
        } label: {
          Text(verbatim: l.app("direct.sessions"))
            .font(.headline)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(.primary)
        .controlSize(.large)
        .frame(maxWidth: 320)
      }
      .multilineTextAlignment(.center)
      .frame(maxWidth: 420)
      .padding(24)
      .frame(maxWidth: .infinity)
    }
    .scrollEdgeFade()
    .defaultScrollAnchor(.center, for: .alignment)
    .scrollBounceBehavior(.basedOnSize)
  }
}
