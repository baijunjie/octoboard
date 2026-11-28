import OctoboardProtocol

/// The same names and reasons go to the popover and the arrival announcement. Diagnostics stay in the popover.
struct SkippedItems {
  struct Row {
    let name: String
    let kind: String?
    let reason: String
    let origin: Origin?
    let detail: String?
  }

  struct Origin {
    let lines: [String]
    let announcement: [String]

    init?(_ item: ControlOutput.SkippedItem, _ l: Localizer) {
      guard let source = Self.words(item.source, l) else { return nil }
      // Two standalone library entries can be turned off separately even when their source labels match.
      let standalone = item.source?.place == .library && (item.source?.plugin ?? "").isEmpty
      guard item.reason == .nameRepeated, let kept = Self.words(item.kept, l), kept != source || standalone else {
        lines = [l.shared("terminal.standingNotice.skipped.from", source)]
        announcement = []
        return
      }
      let guidance =
        item.kept?.place == .library ? [l.shared("terminal.standingNotice.skipped.nameRepeated.switch")] : []
      lines =
        [
          l.shared("terminal.standingNotice.skipped.inUse", kept),
          l.shared("terminal.standingNotice.skipped.leftOut", source),
        ] + guidance
      announcement = [l.shared("terminal.standingNotice.skipped.nameRepeated.spoken", kept, source)] + guidance
    }

    private static func words(_ source: ControlOutput.ItemSource?, _ l: Localizer) -> String? {
      guard let source else { return nil }
      let place: String
      switch source.place {
      case .library:
        place = l.shared("terminal.standingNotice.skipped.source.library")
      case .project, .user:
        let agent = l.isolated(source.agent ?? "")
        if (source.plugin ?? "").isEmpty {
          return l.shared("terminal.standingNotice.skipped.source.\(source.place.rawValue)", agent)
        }
        place = agent
      case .unrecognized:
        return nil
      }
      guard let plugin = source.plugin, !plugin.isEmpty else { return place }
      return l.shared("terminal.standingNotice.skipped.source.plugin", l.isolated(plugin), place)
    }
  }

  let rows: [Row]
  let more: String?

  init?(_ notice: ControlOutput.StandingNotice, _ l: Localizer) {
    guard let items = notice.skipped, !items.isEmpty else { return nil }
    rows = items.map { item in
      let kind: String? =
        switch item.kind {
        case .skill, .agent, .command: l.shared("settings.extensions.kind.\(item.kind.rawValue)")
        case .unrecognized: nil
        }
      let reason: String =
        switch item.reason {
        case .nameTaken: "nameTaken"
        case .nameRepeated: "nameRepeated"
        case .turnedOff: "turnedOff"
        case .notAccepted: "notAccepted"
        case .runsCommands: "runsCommands"
        case .ownHooks: "ownHooks"
        case .outsideProject: "outsideProject"
        case .nameUnusable: "nameUnusable"
        case .unreadable: "unreadable"
        case .notPrepared: "notPrepared"
        case .holdsNameTaken: "holdsNameTaken"
        case .noRoom: "noRoom"
        case .notConfirmed: "notConfirmed"
        case .unrecognized: "unknownReason"
        }
      let text = l.shared(
        "terminal.standingNotice.skipped.\(reason)",
        named: ["agent": notice.params["agent"] ?? "", "other": item.other ?? ""])
      return Row(name: item.name, kind: kind, reason: text, origin: Origin(item, l), detail: item.detail)
    }
    if let value = notice.params["more"], let count = Int(value), count > 0 {
      more = l.shared("terminal.standingNotice.skipped.more", named: ["count": value])
    } else {
      more = nil
    }
  }
}
