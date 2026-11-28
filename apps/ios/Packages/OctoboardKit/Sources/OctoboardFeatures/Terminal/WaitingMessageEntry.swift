import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// A message that waits on the session's input box, as an entry of the banner's list: who wrote it, the whole message
/// with its line breaks, its wait, and Send now, which ends that wait and those of the messages before it (`sendsOthers`
/// says there are any), as they are written in their order. The button is busy once the wait is ended, and is not
/// offered for a reason this build does not know.
struct WaitingMessageEntry: View {
  let client: DeviceClient
  let session: String
  let waiting: WaitingMessage
  let sendsOthers: Bool
  var focus: AccessibilityFocusState<StandingNoticeList.Focus?>.Binding
  /// Asked at each tap on Send now: whether it may be meant for this message.
  let takesTap: @MainActor () -> Bool
  let report: @MainActor (DaemonError) -> Void
  @Environment(\.localizer) private var l
  @State private var pending = false
  /// The space a line of text has above its letters, given to the capsule below it too, so that the divider under an
  /// entry looks midway between its Send now and the next entry's first line.
  @ScaledMetric(relativeTo: .subheadline) private var lineInset: CGFloat = 2

  private var wait: ControlOutput.BoxWait { waiting.wait }
  private var key: BannerItemKey { BannerItem.wait(waiting, sendsOthers: sendsOthers).key(in: session) }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      VStack(alignment: .leading, spacing: 6) {
        Label {
          Text(verbatim: sender)
        } icon: {
          senderIcon.view(size: 15)
        }
        .labelStyle(.compactInline)
        .font(.subheadline)
        text.multilineTextAlignment(.leading)
        Group {
          if let waitText { Text(verbatim: waitText) }
          if wait.endsNow, sendsOthers { Text(verbatim: l.shared("queue.wait.sendsBefore")) }
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
      }
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityElement(children: .combine)
      .accessibilityFocused(focus, equals: .entry(key))
      if wait.endsNow || wait.reason == .sending {
        let busy = pending || !wait.endsNow
        Button {
          if takesTap() { send() }
        } label: {
          NoticeActionLabel(text: l.shared("queue.sendNow"), busy: busy, inEntry: true)
        }
        .buttonStyle(.plain)
        .disabled(busy || !client.isConnected)
        // VoiceOver and the keyboard activate the button that has focus, which no entry moves under.
        .accessibilityAction { send() }
        .accessibilityFocused(focus, equals: .sendNow(key))
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.bottom, lineInset)
      }
    }
  }

  @ViewBuilder private var text: some View {
    switch waiting {
    case .queued(let message, _):
      let pieces = MessageSegments.shown(message, windows: client.store.hostPaths.windows)
      if !pieces.isEmpty {
        MessageSegments.text(pieces).font(message.command ? .callout.monospaced() : .callout)
      }
    case .held(let message):
      // Each line in its own direction.
      let lines = message.text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)
      Text(verbatim: lines.map { l.isolated(String($0)) }.joined(separator: "\n")).font(.callout)
    }
  }

  private var source: ControlOutput.HeldSource {
    if case .held(let message) = waiting { message.source } else { .user }
  }

  private var sender: String {
    switch source {
    case .user: return l.shared("queue.from.user")
    case .session(let source):
      guard let session = client.store.sessions[source.session] else { return l.shared("queue.from.session") }
      return l.shared("queue.from", l.isolated(SessionFormat.title(session)))
    case .octoboard: return l.shared("queue.from.app")
    // A kind a newer daemon added names no sender either.
    case .unknown, .unrecognized: return l.shared("queue.from.unknown")
    }
  }

  private var senderIcon: LucideIcon {
    switch source {
    case .user: .user
    case .session: .messageSquare
    case .octoboard: .appWindow
    case .unknown, .unrecognized: .circleQuestionMark
    }
  }

  /// What the message waits for, what to do about it and when it goes in at the latest; for one behind another, that
  /// alone. Nothing for one on its way in, for a reason a newer daemon added, or for one the message before which has
  /// just gone in, until delivery looks at the box again.
  private var waitText: String? {
    let reason: String
    switch wait.reason {
    case .behind: return wait.place > 0 ? l.shared("queue.wait.behind") : nil
    case .text: reason = "queue.wait.text"
    case .unreadable: reason = "queue.wait.unreadable"
    default: return nil
    }
    guard let sendsBy = client.store.sendsBy(waiting.id, in: session) else { return nil }
    // To the second, as the wait is half a minute.
    let time = sendsBy.formatted(Date.FormatStyle(date: .omitted, time: .standard, locale: l.locale))
    return l.shared(reason, l.isolated(time))
  }

  private func send() {
    guard !pending, wait.endsNow, client.isConnected else { return }
    pending = true
    let client = client
    let composer = DeviceTerminals.of(client).composer(session)
    let request: SessionComposer.Request = { body throws(RequestError) in try await client.request(body) }
    Task {
      let refusal =
        switch waiting {
        case .queued(let message, _): await composer.sendQueuedNow(message.id, request: request)
        case .held(let message): await composer.sendHeldNow(message.id, request: request)
        }
      if let refusal { report(refusal) }
      pending = false
    }
  }
}
