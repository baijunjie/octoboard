import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The list of a session's banner: every item, a line between one and the next, in the banner's order. A waiting message
/// is a `WaitingMessageEntry`; a notice's entry is its summary, its remedy line, the failure it nests, its further
/// explanation and that failure's details, then its own details and any items left out.
///
/// VoiceOver focus in the entry of an item that leaves goes to the text of the one now in its place, never to its Send
/// now, where a repeated activation would send it; and that Send now takes no tap that goes on from those on the one
/// before (`SettledPress`).
struct StandingNoticeList: View {
  enum Focus: Hashable {
    /// The entry's text.
    case entry(BannerItemKey)
    case sendNow(BannerItemKey)

    var key: BannerItemKey {
      switch self {
      case .entry(let key), .sendNow(let key): key
      }
    }
  }

  private struct Row: Identifiable {
    let id: BannerItemKey
    let item: BannerItem
  }

  let client: DeviceClient
  let session: String
  /// The banner's items; empty once it offers no list of them, as the list closes.
  let items: [BannerItem]
  @Environment(\.localizer) private var l
  @AccessibilityFocusState private var focus: Focus?
  /// The item whose entry VoiceOver focus is in, or went with.
  @State private var focused: BannerItemKey?
  @State private var press = SettledPress()
  @State private var presence = SheetPresence()
  @State private var failure: DialogFailure?
  /// The items last shown, which stay in the list while it closes.
  @State private var kept: [BannerItem] = []

  /// The space on either side of a line between two entries, and under the last one: room for the 44 pt target of a
  /// Send now, which reaches some 10 pt past its capsule, to stay clear of the line and of the list's end.
  private static let entrySpacing: CGFloat = 10

  var body: some View {
    let rows = items.isEmpty ? kept : items
    let keys = items.map { $0.key(in: session) }
    ScrollView {
      VStack(alignment: .leading, spacing: Self.entrySpacing) {
        ForEach(rows.map { Row(id: $0.key(in: session), item: $0) }) { row in
          VStack(alignment: .leading, spacing: Self.entrySpacing) {
            if row.id != rows.first?.key(in: session) { Divider() }
            switch row.item {
            case .wait(let waiting, let sendsOthers):
              WaitingMessageEntry(
                client: client, session: session, waiting: waiting, sendsOthers: sendsOthers, focus: $focus,
                takesTap: press.takesTap, report: report)
            case .notice(let notice): entry(notice)
            }
          }
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding([.horizontal, .top])
      .padding(.bottom, Self.entrySpacing)
      .accessibilityElement(children: .contain)
      .accessibilityLabel(Text(verbatim: l.shared("terminal.standingNotice.list")))
    }
    .disabled(items.isEmpty)
    // A popover starts from the system's direction, not from that of the app's language.
    .environment(\.layoutDirection, l.layoutDirection)
    .scrollEdgeFade()
    .modifier(NoticeListSize())
    .popoverContent()
    .sheetFailures($failure, presence: presence)
    .onChange(of: items, initial: true) { _, items in if !items.isEmpty { kept = items } }
    .onChange(of: focus) { _, now in
      if let now { focused = now.key } else if let last = focused, keys.contains(last) { focused = nil }
    }
    .onChange(of: keys) { old, new in
      press.changed(from: old, to: new)
      guard let gone = focused, !new.contains(gone) else { return }
      focused = nil
      if let next = BannerItemKey.inPlace(of: gone, from: old, to: new) { focus = .entry(next) }
    }
  }

  /// In the list while it is up; as the app's alert once it closed.
  private func report(_ error: DaemonError) {
    presence.raise(
      RequestError.daemon(error), title: l.shared("composer.sendFailedTitle"), client: client, l
    ) { failure = $0 }
  }

  @ViewBuilder
  private func entry(_ notice: ControlOutput.StandingNotice) -> some View {
    let key = Focus.entry(BannerItem.notice(notice).key(in: session))
    let words = StandingNoticeWords.of(l)
    let worded = StandingNoticeText.isWorded(notice, words)
    let skipped = worded ? SkippedItems(notice, l) : nil
    VStack(alignment: .leading, spacing: 6) {
      // The summary leaves to the lines under it what they say (`richMessageCode`).
      Text(verbatim: StandingNoticeText.summary(notice, words))
        .font(.subheadline)
        .environment(\.layoutDirection, StandingNoticeWords.direction(notice, l))
        .entryFocus($focus, skipped == nil ? nil : key)
      if worded {
        let shown = StandingNoticeWords.parts(notice, l)
        Group {
          if let remedy = shown.remedy { Text(verbatim: line(remedy)) }
          // With the cause the system's text names after a sentence that states only its cause, as everywhere the
          // desktop draws a failure's sentence (`DaemonErrorMessage`).
          if let nested = shown.nested { Text(verbatim: l.withSystemCause(l.summary(nested), of: nested)) }
          if let details = shown.ownDetails { Text(verbatim: line(details)) }
          if let details = shown.nestedDetails { Text(verbatim: line(details)) }
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        // The daemon's English text and the notice's own details (the agent's output, a path), left to right in
        // their own direction, as a notice the app has no words for is.
        ForEach(Array(detailLines(notice).enumerated()), id: \.offset) { _, details in
          FailureDetailLine(details)
        }
        if let skipped {
          ForEach(Array(skipped.rows.enumerated()), id: \.offset) { _, row in
            skippedRow(row)
          }
          if let more = skipped.more {
            Text(verbatim: more).font(.footnote).foregroundStyle(.secondary)
          }
        }
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .accessibilityElement(children: skipped == nil ? .combine : .contain)
    // On the element VoiceOver reads: the whole entry, or its first text where its rows are read one by one.
    .entryFocus($focus, skipped == nil ? key : nil)
  }

  private func skippedRow(_ row: SkippedItems.Row) -> some View {
    VStack(alignment: .leading, spacing: 3) {
      BadgedTitle(title: row.name, badge: row.kind)
      Text(verbatim: row.reason).foregroundStyle(.secondary)
      if let origin = row.origin {
        ForEach(Array(origin.lines.enumerated()), id: \.offset) { _, line in
          Text(verbatim: line).foregroundStyle(.secondary)
        }
      }
      FailureDetailLine(row.detail)
    }
    .font(.footnote)
    .accessibilityElement(children: .combine)
  }

  /// The diagnostic lines of `notice`'s entry: the daemon's English text of a failure it nests that the app has no
  /// words for, which its sentence says by a generic reason (`Localizer.unwordedText`), then its own details, each
  /// said once.
  private func detailLines(_ notice: ControlOutput.StandingNotice) -> [String] {
    let lines = [l.unwordedText(StandingNoticeText.failure(notice)), StandingNoticeText.details(notice)].compactMap {
      $0
    }
    return lines.reduce(into: []) { kept, line in if !kept.contains(line) { kept.append(line) } }
  }

  /// A line in the shared table's words, its values shaped as the failure's sentence shapes them.
  private func line(_ line: StandingNoticeParts.Line) -> String {
    l.daemonLine(key: line.key, failure: line.failure)
  }
}

extension View {
  /// VoiceOver focus on this element is `key`, where one is given.
  @ViewBuilder
  fileprivate func entryFocus(
    _ focus: AccessibilityFocusState<StandingNoticeList.Focus?>.Binding, _ key: StandingNoticeList.Focus?
  ) -> some View {
    if let key { accessibilityFocused(focus, equals: key) } else { self }
  }
}

/// The size the list of notices asks of its popover: the height of its content, up to a bound past which it scrolls.
///
/// A popover takes its height from the content laid out at the ideal width, and may then be given less width than that
/// (beside Details on an iPhone), where the text wraps over more lines. So the height asked for follows the content as
/// laid out at the width the popover has, from its first layout on.
private struct NoticeListSize: ViewModifier {
  private static let maxHeight: CGFloat = 420
  @State private var contentHeight: CGFloat?

  func body(content: Content) -> some View {
    content
      .scrollBounceBehavior(.basedOnSize)
      .onScrollGeometryChange(for: CGFloat.self) {
        $0.contentSize.height.rounded(.up)
      } action: { _, height in
        if height > 0 { contentHeight = height }
      }
      .frame(
        minWidth: 260, idealWidth: 360, idealHeight: contentHeight.map { min($0, Self.maxHeight) },
        maxHeight: Self.maxHeight)
  }
}
