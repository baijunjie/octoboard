import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// A session as a focus mode lists it ("Session cards" in `docs/product/focus-mode.md`): the status glyph with the
/// status in words, the pin and lock marks, the action menu, the title, the agent's mark with the model line, and how
/// long ago it was created. Pressing the card selects the session. A session under a console session carries that
/// console session's colour dot before its title.
struct SessionCard: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  var nested = false
  /// The colour of the console session above the session, for a card that lists it among others.
  var aboveColour: ControlOutput.ConsoleSessionColour?
  /// A console session's own card in its focus mode: no Pin / Unpin in its menu, and it is never shown as pinned.
  var isOwnCard = false
  @Binding var navigation: NavigationState
  var onSelect: () -> Void = {}

  @Environment(\.localizer) private var l

  var body: some View {
    let statuses = client.store.statuses
    let status = statuses.shown(session)
    let selected = navigation.selectedSession == session.id
    // The card is a button; its menu sits over it as an element of its own, outside the button's label.
    Button {
      SessionSelection.select(session, client: client, navigation: $navigation, localizer: l)
      onSelect()
    } label: {
      card(status: status, selected: selected)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? .isSelected : [])
    .overlay(alignment: .topTrailing) {
      Menu {
        SessionMenu(client: client, session: session, navigation: $navigation, isOwnCard: isOwnCard)
      } label: {
        Image(systemName: "ellipsis.circle").frame(width: 32, height: 32).touchTarget()
      }
      .accessibilityLabel(l.shared("sidebar.session.actions", l.isolated(SessionFormat.title(session))))
    }
    .contextMenu { SessionMenu(client: client, session: session, navigation: $navigation, isOwnCard: isOwnCard) }
    .accessibilityElement(children: .contain)
    .padding(.leading, nested ? 16 : 0)
  }

  private func card(status: ShownStatus, selected: Bool) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 6) {
        if nested {
          Image(systemName: "arrow.turn.down.right").font(.caption2).foregroundStyle(.tertiary)
            .flipsForRightToLeftLayoutDirection(true)
        }
        StatusGlyph(status)
        Text(verbatim: l.shared(status.labelKey)).font(.caption).foregroundStyle(.secondary)
        Spacer(minLength: 4)
        if session.pinned && !isOwnCard { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.secondary) }
        if session.locked { Image(systemName: "lock.fill").font(.caption2).foregroundStyle(.secondary) }
        // The menu takes the trailing end of the first line; the card's own press is under it.
        Color.clear.frame(width: 32, height: 24)
      }
      HStack(spacing: 6) {
        if let aboveColour {
          Circle().fill(SessionFormat.colour(aboveColour)).frame(width: 8, height: 8).accessibilityHidden(true)
        }
        Text(verbatim: SessionFormat.title(session)).font(.body.weight(.medium)).lineLimit(1)
      }
      HStack(spacing: 6) {
        AgentMark(agent: session.agent, provider: client.store.provider(session.agent))
        if let line = SessionFormat.modelLine(session) {
          Text(verbatim: line).font(.caption).foregroundStyle(.secondary).lineLimit(1)
        }
        Spacer(minLength: 4)
        RelativeTime(milliseconds: session.startedAt).font(.caption2).foregroundStyle(.secondary)
      }
    }
    .padding(10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(.background.secondary, in: RoundedRectangle(cornerRadius: 10))
    .overlay {
      RoundedRectangle(cornerRadius: 10)
        .stroke(Color.accentColor, lineWidth: selected ? 2 : 0)
    }
    .contentShape(RoundedRectangle(cornerRadius: 10))
  }
}

/// How long ago something happened, in the interface's language, kept up with the clock; anything under a minute
/// reads as now.
struct RelativeTime: View {
  let milliseconds: Int
  @Environment(\.localizer) private var l

  var body: some View {
    TimelineView(.periodic(from: .now, by: 30)) { context in
      Text(verbatim: Self.text(milliseconds, now: context.date, l))
    }
  }

  static func text(_ milliseconds: Int, now: Date, _ l: Localizer) -> String {
    let date = Date(epochMilliseconds: milliseconds)
    let formatter = RelativeDateTimeFormatter()
    formatter.locale = l.locale
    formatter.unitsStyle = .short
    formatter.dateTimeStyle = .named
    // Under a minute reads as now (the formatter says "in 0 seconds" or "now" by language).
    return formatter.localizedString(for: abs(now.timeIntervalSince(date)) < 60 ? now : date, relativeTo: now)
  }
}
