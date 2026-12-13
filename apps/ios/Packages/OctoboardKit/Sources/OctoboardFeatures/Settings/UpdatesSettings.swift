import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The daemon's own update ("Update settings" in `docs/product/update-settings.md`, "Server form updates" in
/// `docs/product/server-form-updates.md`), listed only where the daemon updates itself: the Version row with the one
/// button that moves the update on (Check for updates, then Download and install once a newer version is found, then
/// Restart now once it is installed) beside the release notes, the install command to copy where the daemon cannot
/// replace its own file, the automatic check and the channel. As a browser client of such a daemon does, a restart asks
/// the daemon what it would interrupt first, and the section follows it until the daemon that comes back greets. The
/// page-reload case of a browser has no counterpart here.
struct UpdatesSettings: View {
  let client: DeviceClient
  @State private var controller: DaemonUpdateController
  @State private var failure: DialogFailure?
  @Environment(\.localizer) private var l
  @Environment(\.appInfo) private var appInfo
  @Environment(\.openURL) private var openURL

  init(client: DeviceClient) {
    self.client = client
    _controller = State(initialValue: DaemonUpdateController.of(client))
  }

  var body: some View {
    if let state = controller.state {
      Section {
        versionRow(state)
      }
      .alert(
        l.shared("app.restart.title"),
        isPresented: Binding(get: { controller.prompt != nil }, set: { if !$0 { controller.prompt = nil } }),
        presenting: controller.prompt
      ) { _ in
        Button(role: .destructive) {
          Task { await controller.confirmRestart() }
        } label: {
          Text(verbatim: l.shared("common.restart"))
        }
        Button(role: .cancel) {
        } label: {
          Text(verbatim: l.shared("updates.notice.later"))
        }
      } message: { prompt in
        Text(verbatim: restartMessage(prompt))
      }
      .dialogFailure($failure)
      .onChange(of: controller.alert?.id) {
        guard let alert = controller.alert else { return }
        failure = failureOf(alert)
        controller.alert = nil
      }
      if let manual = state.manual, state.available != nil {
        Section {
          CopyBlock(text: manual.command, copyLabel: l.shared("updates.notice.copyCommand"))
        } header: {
          Text(verbatim: l.shared("settings.updates.manual.command"))
        }
      }
      Section {
        let settings = client.store.settings
        let autoCheck = settings?.daemonUpdateCheck ?? false
        SettingSwitchRow(
          id: "updates.autoCheck", label: l.shared("settings.updates.autoCheck.label"),
          description: l.shared(
            autoCheck
              ? "settings.updates.autoCheck.description.remote.on"
              : "settings.updates.autoCheck.description.remote.off"),
          isOn: autoCheck
        ) { value in
          client.write(
            ControlInput.RequestBody.UpdateSettings(daemonUpdateCheck: value), paths: ["daemon_update_check"], l)
        }
        SettingPickerRow(
          id: "updates.channel", label: l.shared("settings.updates.channel.label"),
          description: l.shared("settings.updates.channel.description"),
          options: [
            (ControlInput.DaemonUpdateChannel.stable, l.shared("settings.updates.channel.stable")),
            (.beta, l.shared("settings.updates.channel.beta")),
          ],
          selection: settings.flatMap {
            ControlInput.DaemonUpdateChannel(rawValue: $0.daemonUpdateChannel.rawValue).known
          }
        ) { channel in
          client.write(
            ControlInput.RequestBody.UpdateSettings(daemonUpdateChannel: channel), paths: ["daemon_update_channel"], l)
        }
      }
    }
  }

  // MARK: The Version row

  private func versionRow(_ state: DaemonUpdateState) -> some View {
    let line = state.lineKey
    return VStack(alignment: .leading, spacing: 10) {
      Text(verbatim: l.shared("settings.updates.status.label"))
      Text(verbatim: l.shared(line.key, arguments: line.arguments.map(l.isolated))).font(.footnote).foregroundStyle(
        .secondary)
      if state.phase == .downloading {
        if let fraction = state.progress?.fraction {
          ProgressView(value: fraction)
        } else {
          ProgressView()
        }
      }
      if let last = state.shownLastCheck {
        lastChecked(last.at)
      }
      if state.checkFailed {
        checkFailedNote
      }
      HStack {
        if let version = state.notesVersion,
          let url = DaemonUpdateState.releaseURL(version, repository: appInfo.repositoryURL)
        {
          Button {
            openURL(url)
          } label: {
            Text(verbatim: l.shared("settings.updates.notes")).touchTarget()
          }
          .buttonStyle(.bordered)
        }
        Spacer()
        actionButton(state)
      }
      .controlSize(.small)
      if state.action == .restart, state.restartBlocked {
        Text(verbatim: l.shared("updates.restartBlocked")).font(.footnote).foregroundStyle(.secondary)
      }
    }
    .id("updates.version")
  }

  @ViewBuilder
  private func actionButton(_ state: DaemonUpdateState) -> some View {
    let title =
      switch state.action {
      case .restart: l.shared("settings.updates.restart")
      case .install: l.shared("settings.updates.install")
      case .check: l.shared("settings.updates.check")
      }
    let prominent = state.action != .check
    let button = Button {
      Task {
        switch state.action {
        case .restart: await controller.restart()
        case .install: await controller.install()
        case .check: await controller.check()
        }
      }
    } label: {
      HStack(spacing: 6) {
        if state.actionPending { ProgressView().controlSize(.small) }
        Text(verbatim: title)
      }
      .touchTarget()
    }
    // Pending rather than disabled where a press has been taken, so that a second one does nothing.
    .disabled(state.actionPending || (state.action == .restart && state.restartBlocked))
    if prominent {
      button.buttonStyle(.borderedProminent)
    } else {
      button.buttonStyle(.bordered)
    }
  }

  /// When the last check ended: "just now" under a minute, otherwise how long ago, kept current as time passes.
  private func lastChecked(_ at: Int) -> some View {
    TimelineView(.periodic(from: .now, by: 30)) { context in
      let now = context.date.epochMilliseconds
      let date = Date(timeIntervalSince1970: Double(at) / 1_000)
      Text(
        verbatim: now - at < 60_000
          ? l.shared("settings.updates.lastCheckNow")
          : l.shared("settings.updates.lastCheck", Self.age(of: date, now: context.date, locale: l.locale))
      )
      .font(.footnote).foregroundStyle(.secondary)
    }
  }

  private static func age(of date: Date, now: Date, locale: Locale) -> String {
    let formatter = RelativeDateTimeFormatter()
    formatter.locale = locale
    formatter.unitsStyle = .full
    return formatter.localizedString(for: date, relativeTo: now)
  }

  /// The last check did not finish: it is not known whether a newer version exists, and pressing Check for updates
  /// tries again.
  private var checkFailedNote: some View {
    VStack(alignment: .leading, spacing: 2) {
      Label {
        Text(verbatim: l.shared("settings.updates.checkFailed.title")).fontWeight(.semibold)
      } icon: {
        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
      }
      Text(verbatim: l.shared("settings.updates.checkFailed.description"))
      Text(verbatim: l.shared("settings.updates.checkFailed.remedy", l.shared("settings.updates.check")))
    }
    .font(.footnote)
    .accessibilityElement(children: .combine)
  }

  // MARK: Words for what the controller reports

  /// What the restart would interrupt, as its confirmation says it: the sentence, the sessions named, what else may end
  /// and, where it can be said, that everything else keeps running.
  private func restartMessage(_ confirmation: RestartConfirmation) -> String {
    let message = confirmation.message
    var parts = [message.count.map { l.shared(message.key, $0) } ?? l.shared(message.key)]
    let named = confirmation.named
    if !named.sessions.isEmpty {
      var names = named.sessions.map { "• \($0.title)" }
      if named.more > 0 { names.append(l.shared("app.restart.interrupts.more", named.more)) }
      parts.append(names.joined(separator: "\n"))
    }
    if confirmation.unreachedTerminals > 0 && !message.unreachedInMessage {
      parts.append(l.shared("app.restart.interrupts.unreached"))
    }
    if confirmation.keepsRest { parts.append(l.shared("app.restart.interrupts.rest")) }
    return parts.joined(separator: "\n\n")
  }

  /// The error alert of what the user started: the sentence of the failure, its remedy and, behind them, the daemon's
  /// own text. A failure the daemon names by a code it has copy for (its own update) is worded by that code; the two
  /// that say the download itself was not what was published, or could not be put in place, have no remedy in a
  /// connection or a disk.
  private func failureOf(_ alert: DaemonUpdateController.Alert) -> DialogFailure {
    func title(_ action: DaemonUpdateController.Failure.Action) -> String {
      l.shared(action == .check ? "updates.error.check.title" : "updates.error.install.title")
    }
    switch alert.kind {
    case .refused(let action, let error):
      return DialogFailure(title: title(action), error: error)
    case .restartRefused(let error):
      // The remedy goes before the daemon's English text, which an alert says last.
      let remedy =
        error.code == "daemon_update_unavailable"
        ? [l.shared("exit.daemonRestartFailed.remedy", l.isolated("octoboardd restart"))] : []
      return DialogFailure(title: l.shared("exit.daemonRestartFailed.title"), error: error, extra: remedy)
    case .failed(let failure):
      let key =
        failure.reason == .gone
        ? "updates.error.install.gone" : failure.action == .check ? "updates.error.check" : "updates.error.install"
      let own = failure.code.flatMap { code in
        let error = DaemonError(code: code, message: failure.detail)
        return failure.action == .install && l.words(error) ? l.message(error) : nil
      }
      let message = own ?? (failure.action == .install && failure.reason != .gone ? nil : l.shared(key))
      let remedy =
        failure.code == "daemon_update_unverified" || failure.code == "daemon_update_replace_failed"
        ? nil : l.shared("\(key).remedy")
      let parts = [message, remedy, failure.detail.isEmpty ? nil : failure.detail].compactMap { $0 }
      return DialogFailure(title: title(failure.action), message: parts.joined(separator: "\n\n"))
    }
  }
}

extension ControlInput.DaemonUpdateChannel {
  /// The channel when this build knows it; a newer daemon's is shown as no choice and never written back.
  fileprivate var known: ControlInput.DaemonUpdateChannel? {
    if case .unrecognized = self { nil } else { self }
  }
}
