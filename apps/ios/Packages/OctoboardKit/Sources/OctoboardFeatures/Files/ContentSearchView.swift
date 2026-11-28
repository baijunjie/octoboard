import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// Find in files ("The modal" in `docs/product/finding-in-files.md`), pushed onto the panel's stack: the query with its
/// options, the file mask, the count and the matching lines. A result opens its file at the line.
struct ContentSearchView: View {
  let client: DeviceClient
  @Bindable var model: ContentSearchModel
  var directory: String?
  var open: (FileTarget) -> Void
  @Environment(\.localizer) private var l

  var body: some View {
    VStack(spacing: 0) {
      fields
      Divider()
      results
    }
    .navigationTitle(l.shared("contentSearch.title"))
    .navigationBarTitleDisplayModeInline()
    .onAppear {
      model.open(directory: directory)
      model.changed(immediately: true)
    }
  }

  private var fields: some View {
    VStack(alignment: .leading, spacing: 8) {
      if let directory {
        Label {
          Text(verbatim: l.shared("contentSearch.scope", l.isolated(FilePaths.displayed(directory))))
        } icon: {
          LucideIcon.folder.view(size: 15)
        }
        .labelStyle(.compactInline)
        .font(.footnote).foregroundStyle(.secondary).lineLimit(1)
      }
      HStack(spacing: 6) {
        TextField(l.shared("contentSearch.query"), text: $model.query.query)
          .fieldName(l.shared("contentSearch.query"))
          .plainTextInput()
          .submitLabel(.search)
          .onSubmit { model.changed(immediately: true) }
          .onChange(of: model.query.query) { model.changed() }
          .padding(8)
          .background(.fill.tertiary, in: RoundedRectangle(cornerRadius: 8))
        toggle(.caseSensitive, label: "viewer.find.matchCase", isOn: $model.query.matchCase)
        toggle(.wholeWord, label: "viewer.find.wholeWord", isOn: $model.query.wholeWord)
        toggle(.regex, label: "viewer.find.regex", isOn: $model.query.regex)
      }
      HStack(spacing: 6) {
        TextField(
          l.shared("contentSearch.fileMask.placeholder", l.isolated("*.ts, !*.test.ts")), text: $model.query.fileMask
        )
        .plainTextInput()
        .environment(\.layoutDirection, model.query.fileMask.isEmpty ? l.layoutDirection : .leftToRight)
        .onChange(of: model.query.fileMask) { model.changed() }
        .fieldName(l.shared("contentSearch.fileMask"))
        .accessibilityHint(l.shared("contentSearch.fileMask.help"))
        .padding(8)
        .background(.fill.tertiary, in: RoundedRectangle(cornerRadius: 8))
        Button {
          model.query.includeIgnored.toggle()
          model.changed(immediately: true)
        } label: {
          (model.query.includeIgnored ? LucideIcon.fileSearch : .fileX).actionIcon()
            .frame(width: 32, height: 32)
            .touchTarget()
        }
        .accessibilityLabel(
          l.shared(model.query.includeIgnored ? "browser.filter.excludeIgnored" : "browser.filter.includeIgnored"))
      }
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
  }

  private func toggle(_ icon: LucideIcon, label: String, isOn: Binding<Bool>) -> some View {
    Toggle(isOn: isOn) {
      icon.view()
        .frame(minWidth: 22)
        .touchTarget()
    }
    .toggleStyle(.button)
    .onChange(of: isOn.wrappedValue) { model.changed(immediately: true) }
    .accessibilityLabel(l.shared(label))
  }

  @ViewBuilder
  private var results: some View {
    let state = model.results
    if model.query.isEmpty {
      EmptyStateView(
        lucide: .search, title: Text(verbatim: l.shared("contentSearch.query")),
        message: Text(verbatim: l.emptyMessage("search.prompt")))
    } else if case .failed(let failure) = state.phase {
      FailureView(title: l.shared("contentSearch.error"), failure: failure) { model.changed(immediately: true) }
    } else {
      VStack(spacing: 0) {
        countLine(state)
        if state.matches.isEmpty {
          emptyState(state)
        } else {
          List(state.matches.indices, id: \.self) { index in
            let match = state.matches[index]
            Button {
              open(FileTarget(project: model.project, path: match.path, line: match.line))
            } label: {
              ResultRow(match: match)
            }
            .buttonStyle(.plain)
            .listRowInsets(EdgeInsets(top: 4, leading: 10, bottom: 4, trailing: 10))
          }
          .scrollEdgeFade()
          .listStyle(.plain)
        }
      }
    }
  }

  private func countLine(_ state: ContentSearchResults) -> some View {
    HStack(spacing: 8) {
      if !(state.isRunning && state.matchCount == 0) {
        let found = l.shared(
          "contentSearch.count", state.matchCount, l.shared("contentSearch.files", state.fileCount))
        Text(verbatim: state.isIncomplete ? l.shared("contentSearch.countIncomplete", found) : found)
          .font(.footnote).foregroundStyle(.secondary)
      }
      if let key = state.incompleteKey {
        WarningMark(title: l.shared("contentSearch.partial"), message: l.shared(key))
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 6)
    .frame(minHeight: 32)
  }

  @ViewBuilder
  private func emptyState(_ state: ContentSearchResults) -> some View {
    if state.isRunning {
      Color.clear.loadingToast(l.shared("contentSearch.searching"))
    } else {
      ContentUnavailableView {
        Label {
          Text(verbatim: l.shared("contentSearch.noMatch"))
        } icon: {
          LucideIcon.searchX.view(size: 48)
        }
      } description: {
        Text(
          verbatim: state.isIncomplete
            ? l.shared("contentSearch.noMatch.incomplete.description") : l.emptyMessage("search.noMatch"))
      }
    }
  }
}

/// A matching line: the line with every match marked, then its file's name, line number and folder.
private struct ResultRow: View {
  var match: ControlOutput.ContentMatch
  @Environment(\.localizer) private var l

  var body: some View {
    let line = ContentMatchLine(match)
    let path = FilePaths.displayed(match.path)
    VStack(alignment: .leading, spacing: 2) {
      Text(Self.highlighted(line))
        .font(.system(.footnote, design: .monospaced))
        .lineLimit(2)
        .environment(\.layoutDirection, .leftToRight)
        .frame(maxWidth: .infinity, alignment: .leading)
      HStack(spacing: 4) {
        Text(verbatim: "\(FilePaths.baseName(path)):\(match.line)").font(.caption.weight(.medium))
        let folder = FilePaths.parent(path)
        if !folder.isEmpty {
          Text(verbatim: folder).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.head)
        }
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(l.shared("contentSearch.result", l.isolated(line.text), l.isolated(path), String(match.line)))
  }

  /// The line with the leading and trailing ellipsis of a clipped line and every match marked: a fill, the text
  /// colour of its own and an underline.
  static func highlighted(_ line: ContentMatchLine) -> AttributedString {
    var result = AttributedString(line.clippedStart ? "\u{2026}" : "")
    let text = line.text
    var cursor = 0
    let utf16 = text.utf16
    func slice(_ from: Int, _ to: Int) -> String {
      let start = String.Index(utf16Offset: from, in: text)
      let end = String.Index(utf16Offset: min(to, utf16.count), in: text)
      return String(text[start..<end])
    }
    for range in line.ranges where range.lowerBound >= cursor && range.lowerBound < utf16.count {
      result += AttributedString(slice(cursor, range.lowerBound))
      var mark = AttributedString(slice(range.lowerBound, range.upperBound))
      mark.backgroundColor = .yellow.opacity(0.4)
      mark.underlineStyle = .single
      result += mark
      cursor = min(range.upperBound, utf16.count)
    }
    result += AttributedString(slice(cursor, utf16.count))
    if line.clippedEnd { result += AttributedString("\u{2026}") }
    return result
  }
}
