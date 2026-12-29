import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The banner of the items to note in a session (`docs/product/standing-session-notices.md`), at the top of its view, the
/// content below it moved down so that nothing of it is covered: waiting messages, composer warnings and standing
/// notices (`BannerItem`). It has a warning mark; a lone item's summary (on one line, or at the accessibility text sizes on
/// up to three lines of a row that holds the warning mark, the summary and × alone, Details on the row under it; on as
/// many lines as it takes where there is no Details), or how many items there are where there are several; Details (All
/// where there are several), which opens the list of them under the banner (`StandingNoticeList`); and the button that
/// dismisses every item the banner stands for, in this app only. A lone notice can omit Details when its whole text
/// fits in the banner. The banner goes with the last item.
///
/// Assistive technology reads the summary where it stands, and hears each item once as it arrives for the session on
/// screen (`StandingNoticeArrivals`), a notice by its whole message: the items the session already has when its view
/// appears are read with it, and an arrival while the view is out of reach (`reachable` false) is held until it is back.
/// The dismiss button is described by the banner's line, so a VoiceOver user who reaches it hears what it dismisses.
struct StandingNoticeBanner: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  /// Whether the session's view is in reach: no panel over it at narrow width, its process reachable.
  var reachable: Bool
  @Environment(\.localizer) private var localizer
  private var l: Localizer { localizer.forSession(session) }
  @State private var listShown = false
  /// Where Details is in the banner, which the list points at.
  @State private var detailsFrame = CGRect.zero
  @State private var bannerHeight: CGFloat = 0

  var body: some View {
    let terminals = DeviceTerminals.of(client)
    let standing = terminals.standingNotices
    let composer = terminals.inputComposer(session.id)
    let items = standing.shown(
      session, waiting: client.store.waitingMessages(session.id), waitsTold: client.store.heldMessages != nil,
      composer: composer)
    let words = StandingNoticeWords.of(l)
    let listed = StandingNoticeText.offersList(
      items, words, parts: { StandingNoticeWords.parts($0, l) },
      unworded: { l.unwordedText(StandingNoticeText.failure($0)) })
    // Always there, so the observers see the first arrival as a change, not as their own appearance.
    VStack(spacing: 0) {
      if let first = items.first {
        banner(first, items: items, listed: listed, words: words, standing: standing)
      }
    }
    .coordinateSpace(.named(Self.space))
    .onGeometryChange(for: CGFloat.self) {
      $0.size.height
    } action: {
      bannerHeight = $0
    }
    // On the view that stays, not on Details, which another arrangement of the banner makes anew, closing a list
    // presented from it. It opens under the banner, its arrow up at Details, and is as high as the room there lets it
    // be; at a side of Details it would cover the banner. iOS 18.0 takes no `arrowEdge` and picks the side itself.
    .popover(
      isPresented: $listShown,
      attachmentAnchor: .rect(.rect(listAnchor)), arrowEdge: .top
    ) {
      StandingNoticeList(client: client, session: session.id, items: listed ? items : []).environment(\.localizer, l)
    }
    // A list that went with its items does not come back by itself with the next one.
    .onChange(of: listed) { _, listed in if !listed { listShown = false } }
    .onAppear { terminals.standingNoticeArrivals.appeared(session: session.id, shown: items) }
    .onChange(of: ArrivalState(keys: items.map { $0.key(in: session.id) }, reachable: reachable)) {
      announce(terminals.standingNoticeArrivals.arrival(session: session.id, shown: items, reachable: reachable))
    }
  }

  private static let space = "standingNoticeBanner"

  /// Details, down to the banner's lower edge.
  private var listAnchor: CGRect {
    var anchor = detailsFrame
    anchor.size.height = max(anchor.height, bannerHeight - anchor.minY)
    return anchor
  }

  private struct ArrivalState: Equatable {
    var keys: [BannerItemKey]
    var reachable: Bool
  }

  private func banner(
    _ first: BannerItem, items: [BannerItem], listed: Bool, words: StandingNoticeText.Words, standing: StandingNotices
  ) -> some View {
    let several = items.count > 1
    let line: (summary: String, direction: LayoutDirection) =
      if several {
        (l.shared("terminal.standingNotice.count", items.count), l.layoutDirection)
      } else {
        switch first {
        case .wait: (l.shared("queue.wait.announced"), l.layoutDirection)
        case .notice(let notice): (StandingNoticeText.summary(notice, words), StandingNoticeWords.direction(notice, l))
        }
      }
    let details = Button {
      listShown = true
    } label: {
      NoticeActionLabel(text: l.shared(several ? "terminal.standingNotice.all" : "error.details"))
    }
    .buttonStyle(.plain)
    .onGeometryChange(for: CGRect.self) {
      $0.frame(in: .named(Self.space))
    } action: {
      detailsFrame = $0
    }
    return SessionWarning(
      summary: line.summary, direction: line.direction,
      details: listed ? details : nil,
      dismissLabel: l.shared(several ? "terminal.standingNotice.dismissAll" : "terminal.standingNotice.dismiss")
    ) {
      standing.dismiss(items, of: session.id, composer: DeviceTerminals.of(client).inputComposer(session.id))
    }
    .padding(.vertical, 6)
  }

  private func announce(_ news: StandingNoticeArrivals.News?) {
    guard let news else { return }
    let sentences = [
      news.waits ? l.shared("queue.wait.announced") : nil,
      news.notice.map { StandingNoticeWords.announcement($0, l) },
    ].compactMap { $0 }
    AccessibilityNotification.Announcement(sentences.joined(separator: l.shared("common.sentenceSeparator"))).post()
  }
}

/// The label of a button of the banner or of its list: its words in a capsule inside a 44 pt target. In the banner the
/// target takes its place in the layout, the capsule at its trailing edge; in the list (`inEntry`) only the capsule does,
/// so the space around it is the entries' own, and the target reaches past it into that space.
struct NoticeActionLabel: View {
  let text: String
  var busy = false
  var inEntry = false
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    if inEntry {
      capsule.touchTarget()
    } else {
      capsule
        .frame(minWidth: touchTargetSide, minHeight: touchTargetSide, alignment: .trailing)
        .contentShape(Rectangle())
    }
  }

  private var capsule: some View {
    let accessibilitySize = dynamicTypeSize.isAccessibilitySize
    return Text(verbatim: text)
      .font(.footnote.weight(.medium))
      // On one line beside the summary; on a row of its own at the accessibility sizes, where it may wrap.
      .lineLimit(accessibilitySize ? 2 : 1)
      .fixedSize(horizontal: !accessibilitySize, vertical: true)
      .pendingLabel(busy, plain: true)
      .padding(.horizontal, 10)
      .padding(.vertical, 4)
      // A capsule beside the summary; a fixed radius at the accessibility sizes, where it may wrap, which a capsule
      // would make a blob.
      .background(
        Color.secondary.opacity(0.16),
        in: accessibilitySize ? AnyShape(RoundedRectangle(cornerRadius: 10)) : AnyShape(Capsule())
      )
  }
}

/// The words `StandingNoticeText` looks things up with, in the interface's language.
enum StandingNoticeWords {
  static func announcement(_ notice: ControlOutput.StandingNotice, _ l: Localizer) -> String {
    let words = of(l)
    let sentence = StandingNoticeText.sentence(notice, words)
    guard StandingNoticeText.isWorded(notice, words), let skipped = SkippedItems(notice, l) else { return sentence }
    var lines = [sentence]
    for row in skipped.rows {
      lines.append(l.shared("terminal.standingNotice.skipped.spoken", l.isolated(row.name), row.reason))
      if let origin = row.origin { lines.append(contentsOf: origin.announcement) }
    }
    if let more = skipped.more { lines.append(more) }
    return lines.joined(separator: l.shared("common.sentenceSeparator"))
  }

  static func of(_ l: Localizer) -> StandingNoticeText.Words {
    StandingNoticeText.Words(
      failure: { error in l.message(error) }, summary: { error in l.summary(error) },
      words: { error in l.words(error) })
  }

  /// What `notice`'s entry in the list shows beside its summary and details.
  static func parts(_ notice: ControlOutput.StandingNotice, _ l: Localizer) -> StandingNoticeParts {
    StandingNoticeParts(
      notice, record: { Localizer.daemonCodes[$0] }, os: l.hostOS, has: l.hasShared,
      sentenceArguments: l.sharedArgumentNames("daemon.\(notice.code)"))
  }

  /// A code with no words here is the daemon's English text, in that text's own direction.
  static func direction(_ notice: ControlOutput.StandingNotice, _ l: Localizer) -> LayoutDirection {
    StandingNoticeText.isWorded(notice, of(l)) ? l.layoutDirection : .leftToRight
  }
}
