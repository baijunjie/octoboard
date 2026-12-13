import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The banner a session's standing notices are shown as (`docs/product/standing-session-notices.md`), at the top of its
/// view, the content below it moved down so that nothing of it is covered: a warning mark, the newest notice's summary
/// (on one line, or at the accessibility text sizes on up to three lines of a row that holds the warning mark, the
/// summary and × alone, Details on the row under it; on as many lines as it takes where there is no Details), Details
/// (All notices where there are several), which opens the list of them, newest first, each with its summary, its
/// remedy line, the failure it nests and that failure's details, and its own details, and the button that dismisses
/// the notice the banner shows, in this app only. A lone notice whose entry would only repeat the banner's line has no
/// Details. The banner goes with the last notice.
///
/// Assistive technology reads the summary where it stands, and hears each notice's whole message once as it arrives for
/// the session on screen (`StandingNoticeArrivals`): the notices the session already has when its view appears are read
/// with it, and an arrival while the view is out of reach (`reachable` false) is held until it is back. The dismiss
/// button is described by the summary, so a VoiceOver user who reaches it hears what it dismisses.
struct StandingNoticeBanner: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  /// Whether the session's view is in reach: no panel over it at narrow width, its process reachable.
  var reachable: Bool
  @Environment(\.localizer) private var l
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @State private var listShown = false

  var body: some View {
    let terminals = DeviceTerminals.of(client)
    let standing = terminals.standingNotices
    let notices = standing.shown(session)
    // Always there, so the observers see the first arrival as a change, not as their own appearance.
    VStack(spacing: 0) {
      if let newest = notices.last {
        banner(newest: newest, notices: notices, standing: standing)
      }
    }
    .onAppear { terminals.standingNoticeArrivals.appeared(session: session.id, shown: notices) }
    .onChange(of: ArrivalState(keys: keys(notices), reachable: reachable)) {
      announce(terminals.standingNoticeArrivals.arrival(session: session.id, shown: notices, reachable: reachable))
    }
  }

  private struct ArrivalState: Equatable {
    var keys: [StandingNoticeKey]
    var reachable: Bool
  }

  private func banner(
    newest: ControlOutput.StandingNotice, notices: [ControlOutput.StandingNotice], standing: StandingNotices
  ) -> some View {
    let words = StandingNoticeWords.of(l)
    let summary = StandingNoticeText.summary(newest, words)
    let listed = StandingNoticeText.offersList(
      notices, words, parts: parts, unworded: { l.unwordedText(StandingNoticeText.failure($0)) })
    let mark = Image(systemName: "exclamationmark.triangle.fill")
      // A font of its own, so that the mark grows with the text but no further.
      .font(.footnote)
      .foregroundStyle(.orange)
      .accessibilityHidden(true)
    let accessibilitySize = dynamicTypeSize.isAccessibilitySize
    let details = Button {
      listShown = true
    } label: {
      Text(verbatim: l.shared(notices.count > 1 ? "terminal.standingNotice.all" : "error.details"))
        .font(.footnote.weight(.medium))
        // On one line beside the summary; on a row of its own at the accessibility sizes, where it may wrap.
        .lineLimit(accessibilitySize ? 2 : 1)
        .fixedSize(horizontal: !accessibilitySize, vertical: true)
        .padding(.horizontal, 10)
        .padding(.vertical, 4)
        // A capsule beside the summary; a fixed radius at the accessibility sizes, where it may wrap, which a capsule
        // would make a blob.
        .background(
          Color.secondary.opacity(0.16),
          in: accessibilitySize ? AnyShape(RoundedRectangle(cornerRadius: 10)) : AnyShape(Capsule())
        )
        .frame(minWidth: 44, minHeight: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .popover(isPresented: $listShown) { list(notices, words: words) }
    let dismiss = Button {
      standing.dismiss(newest, of: session.id)
    } label: {
      Image(systemName: "xmark")
        .font(.footnote.weight(.semibold))
        .frame(minWidth: 44, minHeight: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .foregroundStyle(.secondary)
    .accessibilityLabel(Text(verbatim: l.shared("terminal.standingNotice.dismiss")))
    .accessibilityHint(Text(verbatim: summary))
    return Group {
      if accessibilitySize {
        // At the accessibility text sizes the controls would leave the summary no width on a narrow phone: the
        // summary takes a row of its own, over a few lines, with × at its end, and Details has the row under it.
        VStack(alignment: .leading, spacing: 0) {
          HStack(alignment: .firstTextBaseline, spacing: 6) {
            mark
            text(summary, lines: listed ? 3 : nil, notice: newest, words: words)
            dismiss
          }
          .padding(.top, 6)
          .padding(.bottom, listed ? 0 : 6)
          if listed {
            HStack(spacing: 0) {
              Spacer(minLength: 0)
              details
            }
            .padding(.trailing, 10)
            .padding(.bottom, 6)
          }
        }
      } else if listed {
        HStack(spacing: 6) {
          mark
          text(summary, lines: 1, notice: newest, words: words)
          details
          dismiss
        }
      } else {
        // With no Details the summary wraps over as many lines as it takes: the mark and × keep to its first line,
        // whose 44 pt × sets the row's top and, for one line, its height; wrapped lines keep clear of the border below.
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          mark
          text(summary, lines: nil, notice: newest, words: words)
            .padding(.bottom, 6)
          dismiss
        }
      }
    }
    .padding(.leading, 10)
    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 10))
    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.orange.opacity(0.45)))
    .padding(.horizontal, 10)
    .padding(.vertical, 6)
    .accessibilityElement(children: .contain)
  }

  /// The banner's summary, on at most `lines` lines (nil for as many as it takes: with no list to read it whole in,
  /// nothing of it is clipped); it keeps what the controls leave, the controls their own size.
  private func text(
    _ summary: String, lines: Int?, notice: ControlOutput.StandingNotice, words: StandingNoticeText.Words
  ) -> some View {
    Text(verbatim: summary)
      .font(.footnote)
      .lineLimit(lines)
      .truncationMode(.tail)
      .frame(maxWidth: .infinity, alignment: .leading)
      .layoutPriority(1)
      .environment(\.layoutDirection, direction(notice, words))
  }

  /// Every notice of the session, newest first: its summary, its remedy line, the failure it nests and that failure's
  /// details, then its own details.
  private func list(_ notices: [ControlOutput.StandingNotice], words: StandingNoticeText.Words) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        ForEach(Array(notices.reversed().enumerated()), id: \.offset) { _, notice in
          entry(notice, words: words)
        }
      }
      .padding()
    }
    .frame(minWidth: 260, idealWidth: 360, maxHeight: 420)
    .presentationCompactAdaptation(.popover)
    .accessibilityLabel(Text(verbatim: l.shared("terminal.standingNotice.list")))
  }

  @ViewBuilder
  private func entry(_ notice: ControlOutput.StandingNotice, words: StandingNoticeText.Words) -> some View {
    let worded = StandingNoticeText.isWorded(notice, words)
    VStack(alignment: .leading, spacing: 6) {
      // The summary leaves to the lines under it what they say (`richMessageCode`).
      Text(verbatim: StandingNoticeText.summary(notice, words))
        .font(.subheadline)
        .environment(\.layoutDirection, direction(notice, words))
      if worded {
        let shown = parts(notice)
        Group {
          if let remedy = shown.remedy { Text(verbatim: line(remedy)) }
          // With the cause the system's text names after a sentence that states only its cause, as everywhere the
          // desktop draws a failure's sentence (`DaemonErrorMessage`).
          if let nested = shown.nested { Text(verbatim: l.withSystemCause(l.summary(nested), of: nested)) }
          if let details = shown.nestedDetails { Text(verbatim: line(details)) }
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        // The daemon's English text and the notice's own details (the agent's output, a path), left to right in
        // their own direction, as a notice the app has no words for is.
        ForEach(Array(detailLines(notice).enumerated()), id: \.offset) { _, details in
          FailureDetailLine(details)
        }
      }
    }
    .fixedSize(horizontal: false, vertical: true)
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

  /// What `notice`'s entry in the list shows beside its summary and details.
  private func parts(_ notice: ControlOutput.StandingNotice) -> StandingNoticeParts {
    StandingNoticeParts(
      notice, record: { Localizer.daemonCodes[$0] }, os: l.hostOS, has: l.hasShared,
      sentenceArguments: l.sharedArgumentNames("daemon.\(notice.code)"))
  }

  /// A line in the shared table's words, its values shaped as the failure's sentence shapes them.
  private func line(_ line: StandingNoticeParts.Line) -> String {
    l.daemonLine(key: line.key, failure: line.failure)
  }

  /// A code with no words here is the daemon's English text, in that text's own direction.
  private func direction(_ notice: ControlOutput.StandingNotice, _ words: StandingNoticeText.Words) -> LayoutDirection {
    StandingNoticeText.isWorded(notice, words) ? l.layoutDirection : .leftToRight
  }

  private func keys(_ notices: [ControlOutput.StandingNotice]) -> [StandingNoticeKey] {
    notices.map { StandingNoticeKey(session: session.id, notice: $0) }
  }

  private func announce(_ notice: ControlOutput.StandingNotice?) {
    guard let notice else { return }
    AccessibilityNotification.Announcement(StandingNoticeText.sentence(notice, StandingNoticeWords.of(l))).post()
  }
}

/// The words `StandingNoticeText` looks things up with, in the interface's language.
enum StandingNoticeWords {
  static func of(_ l: Localizer) -> StandingNoticeText.Words {
    StandingNoticeText.Words(
      failure: { error in l.message(error) }, summary: { error in l.summary(error) },
      words: { error in l.words(error) })
  }
}
