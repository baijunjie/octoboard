import OctoboardClient
import SwiftUI

/// A `git diff` patch as rows: a header per file (its path, the added and removed counts, git's own header lines such
/// as a mode change or `Binary files … differ`), and a row per line with its unified line
/// number, a tint for an added or a removed line, and the code coloured for the file's language (`CodeLanguage`). It
/// is drawn after GitHub's diff, as the desktop window's is (`DiffTints`): a changed line's number cell and its changed
/// words (`WordDiff`) take a deeper fill of the line's hue, no rule parts the numbers from the code, and the runs of
/// unchanged lines left out are blue bars.
///
/// A hunk is coloured when it comes into view, as two texts, the old side (context and removed lines) and the new side
/// (context and added lines), so a construct that spans lines is read in its own file's order. A patch past
/// `CodeHighlighter.sizeLimit` (1 MiB) is shown uncoloured, and so is a single hunk past 256 KiB.
///
/// The runs of unchanged lines the patch leaves out stand as separator rows saying how many lines they hold. Given
/// `DiffSeparators` with a `reveal` action, the rows offer to show 20 more lines at either end of the run or the whole
/// run; without it (a patch that cannot be expanded, such as a report's) they only count.
public struct DiffView: View {
  private enum Source {
    case parsed(UnifiedPatch)
    case text(String)
  }

  private let source: Source
  public var wrap: Bool
  private let separators: DiffSeparators?
  /// A change viewer already shows the file path and listing counts above a single-file patch.
  private let hasFileSummary: Bool

  /// The patch of a text source once read.
  @State private var parsed: UnifiedPatch?
  @State private var widestRow: CGFloat = 0
  @State private var widestColumn: CGFloat = 0

  private let prefersSplit: Bool
  @State private var scroll = DiffScroll()

  private var patch: UnifiedPatch? {
    if case .parsed(let patch) = source { patch } else { parsed }
  }

  /// A patch already read, with the controls of its separators where it can be expanded.
  public init(
    _ patch: UnifiedPatch, wrap: Bool = false, separators: DiffSeparators? = nil, hasFileSummary: Bool = false,
    split: Bool = false
  ) {
    source = .parsed(patch)
    self.wrap = wrap
    self.hasFileSummary = hasFileSummary
    prefersSplit = split
    self.separators = separators
  }

  /// The text of a patch, read off the main actor.
  public init(patch text: String, wrap: Bool = false, hasFileSummary: Bool = false, split: Bool = false) {
    source = .text(text)
    self.wrap = wrap
    self.hasFileSummary = hasFileSummary
    prefersSplit = split
    separators = nil
    _parsed = State(initialValue: text.utf8.count < 100_000 ? UnifiedPatch(parsing: text) : nil)
  }

  public var body: some View {
    Group {
      if let patch {
        let offersLayout = hasFileSummary && patch.hasBothSides
        let split = offersLayout && prefersSplit
        content(patch, split: split)
          .id(split)
          .preference(key: ChangeViewActions.self, value: offersLayout ? .twoSides : .text)
      } else {
        LoadingIndicator().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .task(id: textKey) {
      guard case .text(let text) = source else { return }
      let result = await Task.detached { UnifiedPatch(parsing: text) }.value
      if !Task.isCancelled { parsed = result }
    }
  }

  private var textKey: String {
    if case .text(let text) = source { text } else { "" }
  }

  private var patchSize: Int {
    switch source {
    case .parsed(let patch): patch.sections.reduce(0) { $0 + $1.hunks.reduce(0) { $0 + $1.lines.count * 60 } }
    case .text(let text): text.utf8.count
    }
  }

  private func content(_ patch: UnifiedPatch, split: Bool) -> some View {
    let colour = patchSize <= CodeHighlighter.sizeLimit
    let axes: Axis.Set = wrap ? .vertical : [.horizontal, .vertical]
    return GeometryReader { geometry in
      let half = geometry.size.width / 2
      let column =
        split
        ? DiffColumn(width: half, contentWidth: wrap ? half : max(half, widestColumn), scroll: wrap ? nil : scroll)
        : nil
      ScrollView(axes) {
        LazyVStack(alignment: .leading, spacing: 0) {
          ForEach(Array(patch.sections.enumerated()), id: \.offset) { _, section in
            let gutter = DiffGutter(section)
            let showSummary = !hasFileSummary || patch.sections.count > 1
            let metadata = section.header.filter { line in
              if line.hasPrefix("index ") { return false }
              return showSummary || !(line.hasPrefix("rename from ") || line.hasPrefix("rename to "))
            }
            if showSummary || !metadata.isEmpty {
              DiffSectionHeader(section: section, wrap: wrap, showSummary: showSummary, metadata: metadata)
            }
            ForEach(rows(of: section, in: patch)) { row in
              switch row.kind {
              case .separator(let separator):
                DiffSeparatorRow(separator: separator, controls: separators, wrap: wrap || split, gutter: gutter)
                  .frame(width: split ? geometry.size.width : nil, alignment: .leading)
                  .modifier(DiffOffset(scroll: column?.scroll))
              case .hunk(let hunk):
                DiffHunkView(
                  hunk: hunk, language: colour ? CodeLanguage.forFileName(section.path) : nil, wrap: wrap,
                  column: column, gutter: gutter)
              }
            }
          }
        }
        // A lazy stack's first child cannot predict how wide the lines in later hunks will be.
        // Keep the widest measured row even after it scrolls out of the lazy stack.
        .containerRelativeFrame(.horizontal, alignment: .leading) { viewport, _ in
          wrap ? viewport : max(viewport, split ? widestColumn + half : widestRow)
        }
        .onPreferenceChange(DiffRowWidth.self) { [widest = split ? $widestColumn : $widestRow] width in
          if width > widest.wrappedValue { widest.wrappedValue = width }
        }
        .textSelection(.enabled)
        #if os(iOS)
          .background { CodeScrollBoundary() }
        #endif
      }
      .onScrollGeometryChange(for: CGFloat.self) { scroll in
        split && !wrap ? max(0, scroll.contentOffset.x) : 0
      } action: { _, value in
        scroll.offset = value
      }
      .scrollEdgeFade(axes)
      // A patch shorter or narrower than the view starts at its top leading corner, not in the middle.
      .defaultScrollAnchor(.topLeading)
      // Code keeps its own order under a right-to-left interface: lines start at the left, numbers before code.
      .environment(\.layoutDirection, .leftToRight)
    }
  }
}

private struct DiffRowWidth: PreferenceKey {
  static let defaultValue: CGFloat = 0

  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
    value = max(value, nextValue())
  }
}

extension View {
  /// Measure only the intrinsic content, before stretching the row's fill across the shared scroll area.
  fileprivate func diffRow(wrap: Bool) -> some View {
    fixedSize(horizontal: !wrap, vertical: false)
      .background {
        if !wrap {
          GeometryReader { geometry in
            Color.clear.preference(key: DiffRowWidth.self, value: geometry.size.width)
          }
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// The separators of a diff that can be expanded: the runs before each hunk and after the last one, as
/// `DiffExpansion` counts them, and what a press on one does.
public struct DiffSeparators {
  /// The run before each hunk of the patch.
  public var before: [DiffExpansion.Separator]
  /// The run after the last hunk, nil where the file ends with it or the diff offers no expansion.
  public var trailing: DiffExpansion.Separator?
  /// Reveals part of a run by the control used; nil for a diff that offers no expansion, whose separators only count.
  public var reveal: ((Int, DiffExpansion.Control) -> Void)?
  /// The run whose expansion is reading the lines, and the run whose read failed.
  public var loadingRun: Int?
  public var failedRun: Int?
  /// Whether a read is out, which every control waits for.
  public var isBusy: Bool

  public init(
    before: [DiffExpansion.Separator], trailing: DiffExpansion.Separator? = nil,
    reveal: ((Int, DiffExpansion.Control) -> Void)? = nil, loadingRun: Int? = nil, failedRun: Int? = nil,
    isBusy: Bool = false
  ) {
    self.before = before
    self.trailing = trailing
    self.reveal = reveal
    self.loadingRun = loadingRun
    self.failedRun = failedRun
    self.isBusy = isBusy
  }
}

/// A row of a diff under a file's header: a separator or a hunk.
private struct DiffBlock: Identifiable {
  enum Kind {
    case separator(DiffExpansion.Separator)
    case hunk(UnifiedPatch.Hunk)
  }

  var id: Int
  var kind: Kind
}

extension DiffView {
  /// The separators and hunks of `section` in order: the runs before each hunk (the given ones for the one section of
  /// an expandable patch, else what the patch alone says) and the run after the last.
  fileprivate func rows(of section: UnifiedPatch.Section, in patch: UnifiedPatch) -> [DiffBlock] {
    let before: [DiffExpansion.Separator]
    if let separators, patch.sections.count == 1 {
      before = separators.before
    } else {
      before = DiffExpansion.hiddenBefore(section).enumerated().map { DiffExpansion.Separator(run: $0, hidden: $1) }
    }
    var blocks: [DiffBlock] = []
    for (index, hunk) in section.hunks.enumerated() {
      if index < before.count, before[index].hidden != 0 {
        blocks.append(DiffBlock(id: blocks.count, kind: .separator(before[index])))
      }
      blocks.append(DiffBlock(id: blocks.count, kind: .hunk(hunk)))
    }
    if let trailing = separators?.trailing, patch.sections.count == 1 {
      blocks.append(DiffBlock(id: blocks.count, kind: .separator(trailing)))
    }
    return blocks
  }
}

/// One number column per file. Its widest line number and the minimum touch target both set its width.
private struct DiffGutter {
  private let sample: String

  init(_ section: UnifiedPatch.Section) {
    let last = section.hunks.reduce(1) { highest, hunk in
      max(highest, hunk.oldStart + hunk.oldCount - 1, hunk.newStart + hunk.newCount - 1)
    }
    sample = String(repeating: "8", count: String(last).count)
  }

  func cell<Content: View>(alignment: Alignment, @ViewBuilder content: () -> Content) -> some View {
    ZStack(alignment: alignment) {
      Text(verbatim: sample)
        .font(.system(.footnote, design: .monospaced))
        .padding(.horizontal, 10)
        .hidden()
      content()
    }
    .frame(minWidth: touchTargetSide, alignment: alignment)
    .fixedSize(horizontal: true, vertical: false)
  }
}

/// A run of unchanged lines the diff leaves out: how many lines it holds, and where it can be expanded the controls
/// that show 20 more lines above or below the separator, and its text, which shows the whole run.
private struct DiffSeparatorRow: View {
  var separator: DiffExpansion.Separator
  var controls: DiffSeparators?
  var wrap: Bool
  var gutter: DiffGutter
  @Environment(\.localizer) private var l
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    let tints = DiffTints.of(scheme).separator
    if separator.hidden != 0 {
      HStack(spacing: 0) {
        if let reveal = controls?.reveal {
          VStack(spacing: 0) {
            ForEach(separator.controls, id: \.self) { control in
              Button {
                reveal(separator.run, control)
              } label: {
                gutter.cell(alignment: .center) {
                  symbol(control).view(size: 18)
                }
                .frame(minHeight: touchTargetSide)
                .contentShape(Rectangle())
              }
              .buttonStyle(DiffSeparatorControlStyle(tints: tints))
              .accessibilityLabel(Text(verbatim: name(control)))
            }
          }
          Button {
            reveal(separator.run, .run)
          } label: {
            text.padding(.horizontal, 10).frame(minHeight: 32).touchTarget()
          }
          .buttonStyle(.plain)
          .accessibilityLabel(Text(verbatim: wholeRunName))
        } else {
          text.padding(.horizontal, 10).frame(minHeight: 32)
        }
        Spacer(minLength: 0)
      }
      .disabled(controls?.isBusy ?? false)
      .font(.footnote)
      .foregroundStyle(tints.text)
      .diffRow(wrap: wrap)
      .background(tints.bar)
    }
  }

  @ViewBuilder
  private var text: some View {
    if controls?.loadingRun == separator.run {
      // The row's text starts where it stood, so what is on its way is said there rather than in the row's middle.
      HStack(spacing: 6) {
        LoadingIndicator.inline(size: 16, relativeTo: .footnote, tint: DiffTints.of(scheme).separator.text)
        Text(verbatim: l.shared("viewer.expand.loading"))
      }
      .accessibilityAddTraits(.updatesFrequently)
    } else if controls?.failedRun == separator.run {
      Text(verbatim: l.shared("error.tryAgain"))
    } else if let hidden = separator.hidden {
      Text(verbatim: l.shared("viewer.expand.unmodified", hidden))
    } else {
      Text(verbatim: l.shared("viewer.expand.unknown"))
    }
  }

  private func symbol(_ control: DiffExpansion.Control) -> LucideIcon {
    switch control {
    case .top:
      separator.controls.count == 1 && separator.run != 0 && !separator.isLast ? .chevronsUpDown : .chevronDown
    case .bottom: .chevronUp
    case .run: .chevronsUpDown
    }
  }

  private func name(_ control: DiffExpansion.Control) -> String {
    switch control {
    case .top:
      l.shared(separator.isLast || separator.controls.count > 1 ? "viewer.expand.below" : "viewer.expand.between")
    case .bottom:
      l.shared(separator.run == 0 || separator.controls.count > 1 ? "viewer.expand.above" : "viewer.expand.between")
    case .run: wholeRunName
    }
  }

  /// The name of the text as a control: what it offers, with the count it shows.
  private var wholeRunName: String {
    if controls?.failedRun == separator.run {
      l.shared("error.tryAgain")
    } else if let hidden = separator.hidden {
      l.shared("viewer.expand.hiddenAll", hidden)
    } else {
      l.shared("viewer.expand.between")
    }
  }
}

private struct DiffSectionHeader: View {
  var section: UnifiedPatch.Section
  var wrap: Bool
  var showSummary: Bool
  var metadata: [String]

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      if showSummary {
        HStack(alignment: .firstTextBaseline) {
          PathText(section.path).font(.subheadline.weight(.semibold)).groupHeading()
          Spacer(minLength: 8)
          if !section.hunks.isEmpty {
            Text(verbatim: "+\(section.additions)").foregroundStyle(SemanticForeground.successText.color)
            Text(verbatim: "\u{2212}\(section.deletions)").foregroundStyle(SemanticForeground.dangerText.color)
          }
        }
        .font(.footnote.monospacedDigit())
      }
      ForEach(Array(metadata.enumerated()), id: \.offset) { _, line in
        Text(verbatim: line).font(.system(.caption2, design: .monospaced)).foregroundStyle(.secondary)
      }
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    .diffRow(wrap: wrap)
    .background(.bar)
  }
}

extension UnifiedPatch {
  var hasBothSides: Bool {
    sections.contains { $0.hunks.contains { $0.oldCount > 0 } }
      && sections.contains { $0.hunks.contains { $0.newCount > 0 } }
  }
}

/// Pair replacements within a run. Context starts a new run, and a missing newline belongs to its side.
struct DiffPair: Identifiable, Equatable {
  var old: Int?
  var new: Int?
  var id: Int { old ?? new ?? 0 }

  static func rows(_ lines: [UnifiedPatch.Line]) -> [Self] {
    var result: [Self] = []
    var nextRemoval = 0
    var nextAddition = 0
    var previous = UnifiedPatch.LineKind.context
    for (index, line) in lines.enumerated() {
      if line.kind != .noNewlineMarker { previous = line.kind }
      switch previous {
      case .removed:
        if nextRemoval < result.count {
          result[nextRemoval].old = index
        } else {
          result.append(Self(old: index))
        }
        nextRemoval += 1
      case .added:
        if nextAddition < result.count {
          result[nextAddition].new = index
        } else {
          result.append(Self(new: index))
        }
        nextAddition += 1
      case .context, .noNewlineMarker:
        result.append(Self(old: index, new: index))
        nextRemoval = result.count
        nextAddition = result.count
      }
    }
    return result
  }
}

/// Both columns share the outer scroll view. Clip each half before moving the pair back into the viewport.
private struct DiffColumn {
  let width: CGFloat
  let contentWidth: CGFloat
  let scroll: DiffScroll?
}

/// Only offset modifiers track horizontal movement, so scrolling does not pair the whole hunk again.
@Observable private final class DiffScroll {
  var offset: CGFloat = 0
}

private struct DiffOffset: ViewModifier {
  let scroll: DiffScroll?
  var direction: CGFloat = 1

  func body(content: Content) -> some View {
    content.offset(x: direction * (scroll?.offset ?? 0))
  }
}

private struct DiffHunkView: View {
  var hunk: UnifiedPatch.Hunk
  var language: CodeLanguage?
  var wrap: Bool

  var column: DiffColumn?
  var gutter: DiffGutter

  /// The coloured text of each line of the hunk, in the order of `hunk.lines`, once the highlighter has run.
  @State private var colored: [Int: AttributedString] = [:]
  /// The changed words of each changed line (`WordDiff`), by the line's index.
  @State private var changedWords: [Int: [Range<Int>]] = [:]
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    LazyVStack(alignment: .leading, spacing: 0) {
      if let column {
        ForEach(DiffPair.rows(hunk.lines)) { pair in
          HStack(alignment: .top, spacing: 0) {
            cell(pair.old, old: true, column: column)
            cell(pair.new, old: false, column: column)
          }
          .overlay { Rectangle().fill(.quaternary).frame(width: 1) }
          .modifier(DiffOffset(scroll: column.scroll))
        }
      } else {
        ForEach(hunk.lines.indices, id: \.self) { index in
          row(index, old: false)
        }
      }
    }
    .task(id: ColorKey(language: language, dark: scheme == .dark, lines: hunk.lines)) {
      let lines = hunk.lines
      colored = [:]
      changedWords = [:]
      let words = await Task.detached(priority: .userInitiated) { () -> [Int: [Range<Int>]]? in
        guard lines.reduce(0, { $0 + $1.text.utf8.count }) <= 256 << 10 else { return nil }
        return WordDiff.changes(in: lines)
      }.value
      guard let words, !Task.isCancelled else { return }
      changedWords = words
      guard let language else { return }
      let dark = scheme == .dark
      let result = await Task.detached(priority: .userInitiated) {
        Self.colour(lines, language: language, dark: dark)
      }.value
      if !Task.isCancelled { colored = result }
    }
  }

  private func cell(_ index: Int?, old: Bool, column: DiffColumn) -> some View {
    Group {
      if let index {
        row(index, old: old)
          .frame(width: column.contentWidth, alignment: .leading)
          .modifier(DiffOffset(scroll: column.scroll, direction: -1))
      } else {
        Color.clear.frame(height: 0)
      }
    }
    .frame(width: column.width, alignment: .leading)
    .clipped()
  }

  private func row(_ index: Int, old: Bool) -> some View {
    let line = hunk.lines[index]
    return DiffRow(
      line: line, gutter: gutter, text: colored[index] ?? AttributedString(line.text),
      changedWords: changedWords[index] ?? [], wrap: wrap, old: old)
  }

  private struct ColorKey: Equatable {
    var language: CodeLanguage?
    var dark: Bool
    var lines: [UnifiedPatch.Line]
  }

  /// Each code line coloured by its side: removed lines from the old text, the others from the new text.
  private nonisolated static func colour(_ lines: [UnifiedPatch.Line], language: CodeLanguage, dark: Bool) -> [Int:
    AttributedString]
  {
    var oldIndices: [Int] = []
    var newIndices: [Int] = []
    var oldText = ""
    var newText = ""
    for (index, line) in lines.enumerated() {
      switch line.kind {
      case .removed:
        oldIndices.append(index)
        oldText += line.text + "\n"
      case .added:
        newIndices.append(index)
        newText += line.text + "\n"
      case .context:
        oldIndices.append(index)
        newIndices.append(index)
        oldText += line.text + "\n"
        newText += line.text + "\n"
      case .noNewlineMarker:
        break
      }
    }
    var result: [Int: AttributedString] = [:]
    let newLines = CodeHighlighter.lines(
      of: CodeHighlighter.shared.highlight(newText, language: language, dark: dark))
    for (offset, index) in newIndices.enumerated() where offset < newLines.count {
      result[index] = newLines[offset]
    }
    let oldLines = CodeHighlighter.lines(
      of: CodeHighlighter.shared.highlight(oldText, language: language, dark: dark))
    for (offset, index) in oldIndices.enumerated()
    where offset < oldLines.count && lines[index].kind == .removed {
      result[index] = oldLines[offset]
    }
    return result
  }
}

/// Use the old number in the left column and for removals in a unified diff.
private struct DiffRow: View {
  var line: UnifiedPatch.Line
  var gutter: DiffGutter
  var text: AttributedString
  /// The changed words of the line, as character offsets into its text.
  var changedWords: [Range<Int>]
  var wrap: Bool
  var old: Bool
  @Environment(\.localizer) private var l
  @Environment(\.colorScheme) private var scheme

  @ScaledMetric(relativeTo: .footnote) private var codeSize = 13.0
  private var tints: DiffTints.Change? {
    switch line.kind {
    case .added: DiffTints.of(scheme).addition
    case .removed: DiffTints.of(scheme).deletion
    default: nil
    }
  }

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 0) {
      if line.kind == .noNewlineMarker {
        Text(verbatim: line.text).font(.system(.caption, design: .monospaced).italic()).foregroundStyle(.secondary)
          .padding(.leading, 10)
      } else {
        number(old ? line.oldNumber : line.newNumber ?? line.oldNumber)
          .background(tints?.number ?? .clear)
        Text(verbatim: marker).foregroundStyle(.secondary).frame(width: 14).padding(.leading, 8)
        code
      }
    }
    .font(.system(.footnote, design: .monospaced))
    .padding(.trailing, 10)
    .diffRow(wrap: wrap)
    .background(tints?.line ?? .clear)
    .accessibilityElement(children: .combine)
    .accessibilityValue(accessibilityKind)
  }

  @ViewBuilder
  private var code: some View {
    let marked = DiffTints.marking(text, words: changedWords, fill: tints?.word, dark: scheme == .dark)
    ViewerFragment(text: marked, size: codeSize, wrap: wrap)
  }

  private func number(_ value: Int?) -> some View {
    gutter.cell(alignment: .trailing) {
      Text(verbatim: value.map(String.init) ?? "")
        .foregroundStyle(tints == nil ? HierarchicalShapeStyle.tertiary : .primary)
        .padding(.trailing, 10)
    }
    .accessibilityHidden(true)
  }

  private var marker: String {
    switch line.kind {
    case .added: "+"
    case .removed: "\u{2212}"
    default: " "
    }
  }

  private var accessibilityKind: String {
    switch line.kind {
    case .added: l.app("diff.line.added")
    case .removed: l.app("diff.line.removed")
    default: ""
    }
  }
}

/// A diff's fills, the desktop window's (`DIFF_TINTS` in `packages/ui/src/viewer/code/codeTheme.ts`), which are
/// GitHub's in each appearance: a pale line, a clearly deeper fill for its line number's cell and for a changed word,
/// and blue bars for the runs of unchanged lines left out, their controls a deeper blue and a deep blue with a white
/// glyph while pressed. They stand in place of the app's own tints by the user's choice, who asked for GitHub's look,
/// as on the desktop.
struct DiffTints {
  struct Change {
    var line: Color
    var number: Color
    var word: Color
  }

  struct Separator {
    var bar: Color
    var control: Color
    var controlActive: Color
    var onControlActive: Color
    var text: Color
  }

  var addition: Change
  var deletion: Change
  var separator: Separator

  // `light`, `dark` and the changed word's ink are generated from the desktop's `codeTheme.ts`
  // (`CodeTheme.generated.swift`).

  static func of(_ scheme: ColorScheme) -> DiffTints { scheme == .dark ? dark : light }

  /// How much of a token's own colour its text keeps on a changed word's fill, the rest being black in the light
  /// appearance and white in the dark one (`CHANGED_WORD_INK`): the fill is deep enough to take the palette's greyest
  /// tokens under 4.5:1 as they are.
  static func changedWordInk(dark: Bool) -> Double { dark ? changedWordInkDark : changedWordInkLight }

  static func hex(_ value: UInt32) -> Color {
    Color(
      .sRGB, red: Double((value >> 16) & 0xff) / 255, green: Double((value >> 8) & 0xff) / 255,
      blue: Double(value & 0xff) / 255)
  }

  /// `text` with its changed words (character offsets) on `fill`, each coloured token drawn nearer the foreground.
  static func marking(_ text: AttributedString, words: [Range<Int>], fill: Color?, dark: Bool) -> AttributedString {
    guard let fill, !words.isEmpty else { return text }
    var marked = text
    let count = marked.characters.count
    let ink = dark ? Color.white : Color.black
    for word in words where word.lowerBound < count {
      let start = marked.characters.index(marked.startIndex, offsetBy: word.lowerBound)
      let end = marked.characters.index(marked.startIndex, offsetBy: min(word.upperBound, count))
      marked[start..<end].backgroundColor = fill
      for run in marked[start..<end].runs {
        guard let colour = run.foregroundColor else { continue }
        marked[run.range].foregroundColor = colour.mix(with: ink, by: 1 - changedWordInk(dark: dark), in: .device)
      }
    }
    return marked
  }
}

/// An expanding control on a bar of collapsed lines: a deeper blue than the bar at rest, a deep blue with a white glyph
/// while pressed. One that waits on a read keeps the resting fill.
private struct DiffSeparatorControlStyle: ButtonStyle {
  var tints: DiffTints.Separator
  @Environment(\.isEnabled) private var enabled

  func makeBody(configuration: Configuration) -> some View {
    let active = configuration.isPressed && enabled
    configuration.label
      .foregroundStyle(active ? tints.onControlActive : tints.text)
      // A control that waits on a read dims its glyph, so it does not look pressable.
      .opacity(enabled ? 1 : 0.4)
      .background(active ? tints.controlActive : tints.control)
  }
}
