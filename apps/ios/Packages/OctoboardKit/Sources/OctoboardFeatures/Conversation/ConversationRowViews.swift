import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// One row of the conversation list.
struct ConversationRowView: View {
  let row: ConversationRow
  @Binding var expanded: Set<String>

  var body: some View {
    switch row.content {
    case .user(let text):
      UserBubble(text: text)
    case .octoboard(let text):
      OctoboardMessage(text: text)
    case .assistant(let text):
      AssistantText(text: text, pending: row.isPending)
    case .toolCall(let card):
      ToolCallCardView(
        card: card,
        isExpanded: Binding(
          get: { expanded.contains(row.id) },
          set: { open in
            if open { expanded.insert(row.id) } else { expanded.remove(row.id) }
          }))
    case .todos(let items):
      TodoListCard(items: items)
    case .compaction(let summary):
      CompactionMark(summary: summary)
    }
  }
}

/// What the user typed, in a bubble at the trailing side.
private struct UserBubble: View {
  let text: String
  @Environment(\.localizer) private var l

  var body: some View {
    HStack {
      Spacer(minLength: 48)
      Text(verbatim: text)
        .textSelection(.enabled)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Color.accentColor.opacity(0.16), in: RoundedRectangle(cornerRadius: 16))
    }
    // Who said it as the name and what they said as the value: two parts VoiceOver reads in turn, no sentence built.
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: l.shared("history.speaker.user")))
    .accessibilityValue(Text(verbatim: text))
  }
}

/// A message Octoboard wrote into the session, set apart from what the user typed and folded to a few lines.
private struct OctoboardMessage: View {
  let text: String
  @State private var open = false
  @Environment(\.localizer) private var l
  @Environment(\.appInfo) private var info
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  /// The app's name, from the application configuration: the environment's, else the bundle's display name.
  private var appName: String {
    info.name.isEmpty ? (Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? "") : info.name
  }

  /// Whether the message is long enough to be folded: more than six lines, or more text than six lines hold.
  private var isLong: Bool {
    text.count > 360 || text.split(separator: "\n", omittingEmptySubsequences: false).count > 6
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Label {
        Text(verbatim: l.app("conversation.octoboardMessage", l.isolated(appName)))
      } icon: {
        Image(systemName: "envelope")
      }
      .font(.caption.weight(.semibold))
      .foregroundStyle(.secondary)
      Text(verbatim: text)
        .font(.callout)
        .lineLimit(open ? nil : 6)
        .textSelection(.enabled)
      if isLong {
        Button {
          withAnimation(reduceMotion ? nil : .snappy) { open.toggle() }
        } label: {
          Text(verbatim: l.app(open ? "conversation.showLess" : "conversation.showMore")).font(.caption).touchTarget()
        }
        .buttonStyle(.borderless)
      }
    }
    .padding(10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
    .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Color.secondary.opacity(0.2)))
  }
}

/// Text the agent wrote, rendered as Markdown; a pending one grows as the agent writes it.
private struct AssistantText: View {
  let text: String
  let pending: Bool
  @Environment(\.openURL) private var openURL

  var body: some View {
    MarkdownView(
      text, lazy: false,
      onOpenLink: { url in
        // Only a web address leaves the app; a relative link names something on the daemon's machine.
        if let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" { openURL(url) }
      }
    )
    .opacity(pending ? 0.85 : 1)
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// A tool call as a card: what it does and how it stands, opening to its change, input and output.
struct ToolCallCardView: View {
  let card: ToolCallCard
  @Binding var isExpanded: Bool
  @Environment(\.localizer) private var l
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button {
        withAnimation(reduceMotion ? nil : .snappy) { isExpanded.toggle() }
      } label: {
        header
      }
      .buttonStyle(.plain)
      .accessibilityExpanded(isExpanded)
      if isExpanded {
        Divider()
        ToolCallDetailView(call: card.call).padding(10)
      }
    }
    .background(Color.secondary.opacity(0.06), in: RoundedRectangle(cornerRadius: 10))
    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.secondary.opacity(0.18)))
  }

  private var header: some View {
    HStack(spacing: 8) {
      Image(systemName: Self.symbol(card.call.category))
        .foregroundStyle(.secondary)
        .frame(width: 18)
      VStack(alignment: .leading, spacing: 1) {
        Text(verbatim: card.headline)
          .font(.callout.monospaced())
          .lineLimit(isExpanded ? 4 : 1)
          .truncationMode(.middle)
        if card.headline != card.call.name {
          Text(verbatim: card.call.name).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
        }
      }
      Spacer(minLength: 4)
      statusMark
      DisclosureChevron(expanded: isExpanded, font: .caption2.weight(.semibold))
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    .contentShape(Rectangle())
    .accessibilityElement(children: .combine)
  }

  @ViewBuilder private var statusMark: some View {
    switch card.status {
    case .running:
      ProgressView().controlSize(.small)
        .accessibilityLabel(Text(verbatim: l.app("conversation.tool.running")))
    case .completed:
      Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
        .accessibilityLabel(Text(verbatim: l.app("conversation.tool.completed")))
    case .failed:
      Image(systemName: "xmark.circle.fill").foregroundStyle(.red)
        .accessibilityLabel(Text(verbatim: l.app("conversation.tool.failed")))
    case .declined:
      Image(systemName: "hand.raised.fill").foregroundStyle(.orange)
        .accessibilityLabel(Text(verbatim: l.app("conversation.tool.declined")))
    }
  }

  /// The symbol of a call's category; one this build does not know reads as other.
  static func symbol(_ category: ControlOutput.ToolCategory) -> String {
    switch category {
    case .command: "terminal"
    case .fileEdit: "pencil"
    case .fileRead: "doc.text"
    case .search: "magnifyingglass"
    case .web: "globe"
    case .mcp: "puzzlepiece.extension"
    case .subagent: "person.2"
    default: "wrench.and.screwdriver"
    }
  }
}

/// An opened tool call: the files it changed and its change as a diff, its input, and once it ended its output.
private struct ToolCallDetailView: View {
  let call: ControlOutput.ConversationBody.ToolCall
  @Environment(\.localizer) private var l
  @State private var patch: String??

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      if !call.paths.isEmpty {
        section(l.app("conversation.tool.changedFiles")) {
          ForEach(call.paths, id: \.self) { path in
            Text(verbatim: WirePath.displayed(path)).font(.caption.monospaced()).lineLimit(2).truncationMode(.middle)
              // The path keeps its own order; its line stands at the interface's start.
              .environment(\.layoutDirection, .leftToRight)
              .frame(maxWidth: .infinity, alignment: .leading)
          }
        }
      }
      if case .some(.some(let patch)) = patch {
        DiffView(patch: patch, wrap: true)
          .frame(maxWidth: .infinity, minHeight: 60, maxHeight: 320)
          .clipShape(RoundedRectangle(cornerRadius: 6))
        if ToolCallDetail.isPatchTruncated(call) {
          Text(verbatim: l.app("conversation.tool.truncated")).font(.caption2).foregroundStyle(.tertiary)
        }
      }
      let fields = ToolCallDetail.fields(of: call.input)
      if !fields.isEmpty {
        section(l.app("conversation.tool.input"), truncated: call.inputTruncated == true) {
          ForEach(Array(fields.enumerated()), id: \.offset) { _, field in
            fieldView(field)
          }
        }
      }
      if let output = call.output {
        section(l.app("conversation.tool.output"), truncated: call.outputTruncated == true) {
          if let code = call.exitCode {
            Text(verbatim: l.app("conversation.tool.exitCode", l.number(code)))
              .font(.caption)
              .foregroundStyle(code == 0 ? Color.secondary : Color.red)
          }
          if !output.isEmpty { block(output, maxHeight: 260) }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .task(id: call) {
      // Reading a patch out of a long input or output is kept off the main actor.
      let call = call
      patch = .some(await Task.detached { ToolCallDetail.patch(of: call) }.value)
    }
  }

  private func section(
    _ title: String, truncated: Bool = false, @ViewBuilder content: () -> some View
  ) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 6) {
        Text(verbatim: title).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
        if truncated {
          Text(verbatim: l.app("conversation.tool.truncated")).font(.caption2).foregroundStyle(.tertiary)
        }
      }
      content()
    }
  }

  @ViewBuilder private func fieldView(_ field: ToolCallDetail.Field) -> some View {
    if field.isBlock {
      VStack(alignment: .leading, spacing: 2) {
        if !field.key.isEmpty { Text(verbatim: field.key).font(.caption2).foregroundStyle(.secondary) }
        block(field.value, maxHeight: 200)
      }
    } else {
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        if !field.key.isEmpty { Text(verbatim: field.key).font(.caption2).foregroundStyle(.secondary) }
        Text(verbatim: field.value).font(.caption.monospaced()).textSelection(.enabled)
          .environment(\.layoutDirection, .leftToRight)
      }
    }
  }

  private func block(_ text: String, maxHeight: CGFloat) -> some View {
    ScrollView {
      Text(verbatim: text)
        .font(.caption.monospaced())
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(6)
    }
    .frame(maxHeight: maxHeight)
    .fixedSize(horizontal: false, vertical: true)
    .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 6))
    // A tool's input and output are code and logs, kept in their own order under a right-to-left interface.
    .environment(\.layoutDirection, .leftToRight)
  }
}

/// The agent's todo list as it stood at this point.
private struct TodoListCard: View {
  let items: [ControlOutput.TodoItem]
  @Environment(\.localizer) private var l

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Label(l.app("conversation.todos"), systemImage: "checklist")
        .font(.caption.weight(.semibold))
        .foregroundStyle(.secondary)
      ForEach(Array(items.enumerated()), id: \.offset) { _, item in
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Image(systemName: Self.symbol(item.status)).foregroundStyle(Self.tint(item.status))
          Text(verbatim: item.text)
            .font(.callout)
            .strikethrough(item.status == "completed" || item.status == "cancelled")
            .foregroundStyle(item.status == "cancelled" ? .secondary : .primary)
        }
        .accessibilityElement(children: .combine)
        .accessibilityValue(Text(verbatim: l.app(Self.statusKey(item.status))))
      }
    }
    .padding(10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Color.secondary.opacity(0.06), in: RoundedRectangle(cornerRadius: 10))
  }

  /// The words VoiceOver says for the agent's own status; one this build does not know reads as pending, as it shows.
  static func statusKey(_ status: String) -> String {
    switch status {
    case "completed": "conversation.todo.completed"
    case "in_progress": "conversation.todo.inProgress"
    case "cancelled": "conversation.todo.cancelled"
    default: "conversation.todo.pending"
    }
  }

  /// The agent's own status words; one this build does not know shows as pending.
  static func symbol(_ status: String) -> String {
    switch status {
    case "completed": "checkmark.circle.fill"
    case "in_progress": "circle.lefthalf.filled"
    case "cancelled": "xmark.circle"
    default: "circle"
    }
  }

  static func tint(_ status: String) -> Color {
    switch status {
    case "completed": .green
    case "in_progress": .accentColor
    default: .secondary
    }
  }
}

/// Where the agent compacted its context, with the summary it wrote folded under it.
private struct CompactionMark: View {
  let summary: String?
  @State private var open = false
  @Environment(\.localizer) private var l
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let hasSummary = !(summary?.isEmpty ?? true)
    VStack(spacing: 6) {
      HStack(spacing: 8) {
        line
        Button {
          withAnimation(reduceMotion ? nil : .snappy) { open.toggle() }
        } label: {
          Label(l.app("conversation.compacted"), systemImage: "arrow.down.right.and.arrow.up.left")
            .font(.caption)
            .touchTarget()
        }
        .buttonStyle(.borderless)
        .disabled(!hasSummary)
        .accessibilityExpanded(open && hasSummary)
        line
      }
      if open, let summary, !summary.isEmpty {
        MarkdownView(summary, lazy: false).font(.callout).foregroundStyle(.secondary)
      }
    }
  }

  private var line: some View {
    Rectangle().fill(Color.secondary.opacity(0.3)).frame(height: 1)
  }
}
