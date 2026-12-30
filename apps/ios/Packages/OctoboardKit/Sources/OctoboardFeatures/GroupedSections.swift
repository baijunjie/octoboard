import SwiftUI

#if canImport(UIKit)
  import UIKit
#endif

/// A page of grouped sections that scrolls as a plain `ScrollView`, in place of a `Form`, for a form with many
/// sections. A `Form` with that many sections crashes UIKit's focus system on an iPad with a hardware keyboard while it
/// scrolls: the `UICollectionView` under it removes its section focus container guides around a moving pivot while a
/// focus search is still using them (`parentEnvironment != nil` in `_UIFocusContainerGuideFallbackItemsContainer`).
///
/// The sections are the `Section`s of `content`, drawn as the inset grouped style draws them: the header above, the
/// rows in a rounded group with a separator between, the footer below. A section marked `ungrouped()` draws its rows
/// on the page's background instead (a segmented control). Every row is laid out at once, so a row is always there to
/// be found or scrolled to by its `id`. A button, a `LabeledPicker` and a disclosure marked `groupedRowDisclosure()`
/// fill their row, at least as tall as a row is, and a button is highlighted while it is pressed.
struct GroupedSections<Content: View>: View {
  private let content: Content

  init(@ViewBuilder content: () -> Content) {
    self.content = content()
  }

  var body: some View {
    ScrollView {
      Group(sections: content) { sections in
        VStack(spacing: 0) {
          ForEach(sections) { GroupedSection(section: $0) }
        }
      }
      .padding(.bottom, 16)
      // On a wide screen the groups stay as wide as a form's, centred.
      .frame(maxWidth: 704)
      .frame(maxWidth: .infinity)
    }
    .scrollEdgeFade()
    .scrollDismissesKeyboard(.interactively)
    .groupedPageBackground()
    .environment(\.inGroupedSections, true)
    .buttonStyle(GroupedRowButtonStyle())
  }
}

extension View {
  func groupedPageBackground() -> some View {
    frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Color.groupedPage.ignoresSafeArea())
      .declaresPageBackground(.groupedPage)
  }

  /// Says which background the page draws, for an iPad column to carry on past the page (`continuesPageBackground`).
  /// Draws nothing itself. A page on the plain system background declares none.
  func declaresPageBackground(_ color: Color) -> some View {
    preference(key: PageBackground.self, value: color)
  }

  /// Keeps what the view declares from a column around it that carries on another page's background.
  func withholdsPageBackground(_ hidden: Bool = true) -> some View {
    transformPreference(PageBackground.self) { if hidden { $0 = nil } }
  }

  /// Draws the background the page inside declares behind it, on through the safe area, without moving the page.
  func continuesPageBackground() -> some View {
    backgroundPreferenceValue(PageBackground.self) { color in color?.ignoresSafeArea() }
  }
}

extension Color {
  static var groupedPage: Color {
    #if canImport(UIKit)
      Color(uiColor: .systemGroupedBackground)
    #else
      Color.gray.opacity(0.1)
    #endif
  }
}

private struct PageBackground: PreferenceKey {
  static var defaultValue: Color? { nil }

  static func reduce(value: inout Color?, nextValue: () -> Color?) {
    if let next = nextValue() { value = next }
  }
}

extension EnvironmentValues {
  /// Whether the view is drawn inside `GroupedSections`, which `LabeledPicker` and `groupedRowDisclosure()` read to
  /// draw as rows of its groups.
  @Entry var inGroupedSections = false

  /// Whether the view is the value a `LabeledPicker` shows beside its label, which is the chosen row without the notes
  /// the menu gives it.
  @Entry var showsPickerValue = false
}

extension ContainerValues {
  /// Whether a section is drawn without the rounded group (`View.ungrouped()`).
  @Entry fileprivate var ungrouped = false

  /// The row's own insets, in place of those a group gives its rows (`View.groupedRowInsets(_:)`).
  @Entry fileprivate var rowInsets: EdgeInsets?
}

extension View {
  /// Marks a `Section` of `GroupedSections` to draw its rows on the page's background, without the rounded group.
  func ungrouped() -> some View {
    containerValue(\.ungrouped, true)
  }

  /// Gives a row its own insets, the same in a `List` or `Form` as in `EmptyPanelList` and `GroupedSections`, which
  /// cannot read `listRowInsets`: SwiftUI has no public way to. A `LabeledPicker` in the row brings its own padding, as in
  /// a `Form`. A plain `Button` does not: in a group it always takes back the group's own insets.
  func groupedRowInsets(_ insets: EdgeInsets) -> some View {
    environment(\.inGroupedSections, false)
      .listRowInsets(insets)
      .containerValue(\.rowInsets, insets)
  }
}

private enum Metrics {
  static let rowHorizontal: CGFloat = 16
  static let rowVertical: CGFloat = 11
  static let rowInsets = EdgeInsets(
    top: rowVertical, leading: rowHorizontal, bottom: rowVertical, trailing: rowHorizontal)
  static var cornerRadius: CGFloat {
    if #available(iOS 26, *) { 26 } else { 10 }
  }
  /// A row's least height; a control in it is still at least `touchTargetSide`.
  static var rowMinHeight: CGFloat {
    if #available(iOS 26, *) { 52 } else { touchTargetSide }
  }
  /// How far a separator stops short of the group's trailing edge: from iOS 26 it is inset at both ends.
  static var separatorTrailing: CGFloat {
    if #available(iOS 26, *) { rowHorizontal } else { 0 }
  }
}

/// Short panels center the status below the actual controls and footer. The viewport is only a minimum
/// so a large title, translated description or warning can scroll along with the controls.
struct EmptyPanelList<Header: View, Status: View>: View {
  @ViewBuilder let header: Header
  @ViewBuilder let status: Status

  var body: some View {
    GeometryReader { viewport in
      ScrollView {
        VStack(spacing: 0) {
          Group(sections: header) { sections in
            ForEach(sections) { GroupedSection(section: $0, topSpacing: 12) }
          }
          .environment(\.inGroupedSections, true)
          .frame(maxWidth: 704)
          Spacer(minLength: 0)
          status
          Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, minHeight: viewport.size.height)
      }
      .scrollEdgeFade()
    }
    .groupedPageBackground()
  }
}

/// One section: its header, its rows in a rounded group, its footer.
private struct GroupedSection: View {
  let section: SectionConfiguration
  var topSpacing: CGFloat = 20

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if !section.header.isEmpty {
        header
      }
      let rows = section.content
      if !rows.isEmpty {
        if section.containerValues.ungrouped {
          VStack(spacing: 0) {
            ForEach(rows) { $0.frame(maxWidth: .infinity, alignment: .leading) }
          }
        } else {
          VStack(spacing: 0) {
            ForEach(rows) { row in
              row
                .padding(row.containerValues.rowInsets ?? Metrics.rowInsets)
                .frame(maxWidth: .infinity, minHeight: Metrics.rowMinHeight, alignment: .leading)
              if row.id != rows.last?.id {
                Divider().padding(.leading, Metrics.rowHorizontal).padding(.trailing, Metrics.separatorTrailing)
              }
            }
          }
          .background(Self.rowBackground)
          .clipShape(RoundedRectangle(cornerRadius: Metrics.cornerRadius, style: .continuous))
        }
      }
      if !section.footer.isEmpty {
        section.footer
          .font(.footnote)
          .foregroundStyle(.secondary)
          .padding(.horizontal, Metrics.rowHorizontal)
          .padding(.top, 8)
      }
    }
    .padding(.horizontal, 16)
    .padding(.top, topSpacing)
  }

  /// The header as the inset grouped style draws it: from iOS 26 in sentence case, semibold, before in capitals.
  @ViewBuilder private var header: some View {
    let text = section.header
      .groupHeading()
      .padding(.horizontal, Metrics.rowHorizontal)
      .padding(.bottom, 6)
    if #available(iOS 26, *) {
      text.font(.subheadline.weight(.semibold))
    } else {
      text.font(.footnote).textCase(.uppercase)
    }
  }

  private static var rowBackground: Color {
    #if canImport(UIKit)
      Color(uiColor: .secondarySystemGroupedBackground)
    #else
      Color.white
    #endif
  }
}

extension View {
  /// Takes the whole row of a `GroupedSections` group, at least 44 pt tall, drawing a highlight while `pressed`: the
  /// row's own padding is taken back, filled, and given back.
  /// A row that goes on below the view (`bleedsBottom` false) leaves its own bottom padding in place.
  fileprivate func fillingGroupedRow(pressed: Bool = false, bleedsBottom: Bool = true) -> some View {
    padding(.horizontal, Metrics.rowHorizontal)
      .padding(.vertical, Metrics.rowVertical)
      .frame(maxWidth: .infinity, minHeight: Metrics.rowMinHeight, alignment: .leading)
      .background(pressed ? Color.primary.opacity(0.1) : Color.clear)
      .contentShape(Rectangle())
      .padding(.horizontal, -Metrics.rowHorizontal)
      .padding(.top, -Metrics.rowVertical)
      .padding(.bottom, bleedsBottom ? -Metrics.rowVertical : 0)
  }
}

/// A button that is the whole row: across it, with the row's highlight while pressed. A button that is only part of a
/// row names `.borderless`.
private struct GroupedRowButtonStyle: ButtonStyle {
  /// False for the button over rows of the same group (a disclosure that is open).
  var bleedsBottom = true

  func makeBody(configuration: Configuration) -> some View {
    Fill(configuration: configuration, bleedsBottom: bleedsBottom)
  }

  private struct Fill: View {
    let configuration: ButtonStyleConfiguration
    let bleedsBottom: Bool
    @Environment(\.isEnabled) private var enabled

    var body: some View {
      configuration.label
        .foregroundStyle(configuration.role == .destructive ? Color.red : Color.accentColor)
        .opacity(enabled ? 1 : 0.4)
        .fillingGroupedRow(pressed: configuration.isPressed, bleedsBottom: bleedsBottom)
    }
  }
}

/// The button of a disclosure, with its label and the app's chevron: a row of its own, or a control inside
/// a row, 44 pt tall or, compact, as tall as its label with a tap area that goes past it.
private struct DisclosureToggle: View {
  let configuration: DisclosureGroupStyleConfiguration
  enum Placement: Equatable { case form, grouped, nested, compact(TouchReach) }
  let placement: Placement

  private var minimumHeight: CGFloat? {
    switch placement {
    case .form: Metrics.rowMinHeight
    case .nested: touchTargetSide
    case .grouped, .compact: nil
    }
  }

  var body: some View {
    let button = Button {
      withAnimation(motion()) { configuration.isExpanded.toggle() }
    } label: {
      let label = HStack {
        configuration.label
        Spacer(minLength: 8)
        DisclosureChevron(expanded: configuration.isExpanded)
      }
      .padding(.horizontal, placement == .form ? Metrics.rowHorizontal : 0)
      .padding(.vertical, placement == .form ? Metrics.rowVertical : 0)
      .frame(minHeight: minimumHeight)
      .contentShape(Rectangle())
      // The text colour itself: `.primary` would be the button's tint, the colour it is drawn in.
      .foregroundStyle(Color.primary)
      // The other placements have their 44 pt in the layout, from their least height or the row's.
      if case .compact(let reach) = placement { label.touchTarget(reach) } else { label }
    }
    if placement == .grouped {
      button.buttonStyle(GroupedRowButtonStyle(bleedsBottom: !configuration.isExpanded))
        .accessibilityExpanded(configuration.isExpanded)
    } else {
      button.buttonStyle(.plain).accessibilityExpanded(configuration.isExpanded)
    }
  }
}

/// Leave the expanded fields as individual Form rows, with their native separators and control styles.
private struct FormDisclosureStyle: DisclosureGroupStyle {
  func makeBody(configuration: Configuration) -> some View {
    Group {
      DisclosureToggle(configuration: configuration, placement: .form)
        .listRowInsets(EdgeInsets())
      if configuration.isExpanded { configuration.content }
    }
  }
}

/// A disclosure inside a row: its label in the text colour with the app's chevron, 44 pt tall, the content under it.
/// `compact` lays the button out as tall as its label, for one that is a line of small text among others, and says how
/// far its tap area goes over the lines around it, which it is in front of within its own content.
struct NestedDisclosureStyle: DisclosureGroupStyle {
  /// The space between a compact disclosure and the lines above and under it.
  static let compactSpacing: CGFloat = 4
  /// How far under its last line a row has nothing: its own padding.
  static let rowEnd: CGFloat = Metrics.rowVertical

  var compact: TouchReach?

  func makeBody(configuration: Configuration) -> some View {
    VStack(alignment: .leading, spacing: compact == nil ? 0 : Self.compactSpacing) {
      DisclosureToggle(configuration: configuration, placement: compact.map { .compact($0) } ?? .nested)
        .zIndex(1)
      if configuration.isExpanded { configuration.content }
    }
  }
}

/// A disclosure that is a row of its own, its content drawn as rows of the group under it, each under a separator.
private struct GroupedRowsDisclosureStyle: DisclosureGroupStyle {
  func makeBody(configuration: Configuration) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      DisclosureToggle(configuration: configuration, placement: .grouped)
      if configuration.isExpanded {
        // The group gives the last row its own bottom padding: it is taken back once, for all the rows.
        VStack(alignment: .leading, spacing: 0) {
          Group(subviews: configuration.content) { rows in
            ForEach(rows) { row in
              Divider().padding(.trailing, Metrics.separatorTrailing - Metrics.rowHorizontal)
              row
                .padding(.vertical, Metrics.rowVertical)
                .frame(maxWidth: .infinity, minHeight: Metrics.rowMinHeight, alignment: .leading)
            }
          }
        }
        .padding(.bottom, -Metrics.rowVertical)
      }
    }
  }
}

private struct GroupedRowDisclosure: ViewModifier {
  @Environment(\.inGroupedSections) private var grouped

  func body(content: Content) -> some View {
    if grouped {
      content.disclosureGroupStyle(GroupedRowsDisclosureStyle())
    } else {
      content.disclosureGroupStyle(FormDisclosureStyle())
    }
  }
}

extension View {
  /// Draw a disclosure and its expanded fields as peer rows in either a Form or GroupedSections.
  func groupedRowDisclosure() -> some View {
    modifier(GroupedRowDisclosure())
  }
}

private struct PickerDetail: Equatable {
  let name: String
  /// The line the menu shows under the option.
  let subtitle: String?
  /// What VoiceOver says in place of the subtitle.
  let spoken: String?
}

/// Between an option's name and its mark in the collapsed row of a `LabeledPicker`.
let pickerMarkSpacing: CGFloat = 8

extension ContainerValues {
  /// What the mark beside the option's name takes of the collapsed row, which is no part of the room its name has.
  @Entry fileprivate var pickerMarkWidth: CGFloat = 0
  @Entry fileprivate var pickerDetail: PickerDetail?
  @Entry fileprivate var pickerOptionDisabled = false
}

extension View {
  /// Marks an option as unavailable in a `LabeledPicker` menu.
  func pickerOptionDisabled(_ disabled: Bool) -> some View {
    containerValue(\.pickerOptionDisabled, disabled)
  }

  /// Tells the collapsed row how wide the mark beside the option's name is, nil for none.
  func pickerMark(width: CGFloat?) -> some View {
    containerValue(\.pickerMarkWidth, width.map { $0 + pickerMarkSpacing } ?? 0)
  }

  /// Keep the menu metadata on the tagged option so the menu can label its native action for VoiceOver, which says
  /// `spoken` where given, with or without a `detail` to show, in place of `detail`.
  func pickerDetail(name: String, detail: String?, spoken: String? = nil) -> some View {
    let subtitle = detail.flatMap { $0.isEmpty ? nil : $0 }
    let spoken = spoken.flatMap { $0.isEmpty ? nil : $0 }
    return containerValue(
      \.pickerDetail,
      subtitle == nil && spoken == nil ? nil : PickerDetail(name: name, subtitle: subtitle, spoken: spoken))
  }
}

/// The row normally shows only the name. An inherited setting can also show its resolved value there.
@MainActor
func pickerOption(name: String, detail: String?, value: String? = nil) -> some View {
  PickerTitle(name: name, value: value).pickerDetail(name: name, detail: detail)
}

private struct PickerTitle: View {
  let name: String
  let value: String?
  @Environment(\.showsPickerValue) private var isValue

  var body: some View {
    Text(verbatim: isValue ? value ?? name : name)
  }
}

extension View {
  func systemPickerTint() -> some View {
    #if canImport(UIKit)
      modifier(SystemPickerTint())
    #else
      tint(nil).accentColor(nil)
    #endif
  }
}

#if canImport(UIKit)
  private struct SystemPickerTint: ViewModifier {
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast

    func body(content: Content) -> some View {
      // A nil tint still inherits the sidebar's accent. Resolve UIKit's default without the view's tint trait.
      let traits = UITraitCollection {
        $0.userInterfaceStyle = scheme == .dark ? .dark : .light
        $0.accessibilityContrast = contrast == .increased ? .high : .normal
      }
      let systemTint = Color(uiColor: UIColor.tintColor.resolvedColor(with: traits))
      content.tint(systemTint).accentColor(systemTint)
    }
  }
#endif

struct PickerIndicator: View {
  var size: CGFloat = 16

  var body: some View {
    LucideIcon.chevronsUpDown.view(size: size)
      .foregroundStyle(Color.secondary)
      .accessibilityHidden(true)
  }
}

/// A full-width form row backed by a native single-selection menu. The picker owns its options and checkmarks.
/// The trigger reads the selected option from the same content, including tags supplied inside a ForEach.
struct LabeledPicker<Value: Hashable, Label: View, Content: View>: View {
  @Binding var selection: Value
  let wrapsSelection: Bool
  let lucide: LucideIcon?
  let help: FieldHelp?
  let content: Content
  let label: Label
  @Environment(\.inGroupedSections) private var grouped
  @Environment(\.isEnabled) private var enabled
  @Environment(\.localizer) private var l
  /// The least of a selection's name worth showing beside the title: a few letters on each side of the ellipsis.
  @ScaledMetric private var leastNameWidth: CGFloat = 56

  init(
    selection: Binding<Value>, wrapsSelection: Bool = false, lucide: LucideIcon? = nil, help: FieldHelp? = nil,
    @ViewBuilder content: () -> Content,
    @ViewBuilder label: () -> Label
  ) {
    _selection = selection
    self.wrapsSelection = wrapsSelection
    self.lucide = lucide
    self.help = help
    self.content = content()
    self.label = label()
  }

  var body: some View {
    // Told apart outside the menu: inside it, SwiftUI takes options with a detail or an optional tag for new ones each
    // time, and replaces an open menu.
    Group(subviews: content) { options in
      Menu {
        menuItems(options)
      } label: {
        if grouped {
          trigger.fillingGroupedRow()
        } else {
          // Keep the row's padding inside the menu label so its hit area includes the insets.
          trigger
            .padding(.horizontal, Metrics.rowHorizontal)
            .padding(.vertical, Metrics.rowVertical)
            .frame(minHeight: Metrics.rowMinHeight)
            .contentShape(Rectangle())
        }
      }
      .buttonStyle(.borderless)
      .menuIndicator(.hidden)
      .listRowInsets(grouped ? nil : EdgeInsets())
      .fieldHelp(help)
    }
  }

  /// The options, kept while they stay the same, so an open menu stays where it was scrolled to. A title is not among
  /// what they are compared by: a row is a view of its own, which SwiftUI follows wherever it is placed.
  private func menuItems(_ rows: SubviewsCollection) -> some View {
    SteadyMenuItems(shown: ShownOptions(selection: selection, rows: rows), actions: $selection) { latest in
      if rows.contains(where: { $0.containerValues.pickerOptionDisabled || $0.containerValues.pickerDetail != nil }) {
        // An inline Picker drops subtitles and disabled states. Native menu toggles support both and show
        // their checked state. Derive each toggle from the same selection so only one can be checked.
        ForEach(rows) { row in
          if let option = row.containerValues.tag(for: Value.self) {
            let disabled = row.containerValues.pickerOptionDisabled
            let detail = row.containerValues.pickerDetail
            Toggle(
              isOn: Binding(
                get: { latest.value.wrappedValue == option },
                set: { selected in if selected && !disabled { latest.value.wrappedValue = option } })
            ) {
              row
              if let subtitle = detail?.subtitle { Text(verbatim: subtitle) }
            }
            .toggleStyle(.automatic)
            .accessibilityLabel(
              Text(verbatim: detail.map { $0.name + "\n" + ($0.spoken ?? $0.subtitle ?? "") } ?? ""),
              isEnabled: detail != nil
            )
            .disabled(disabled)
            .menuActionDismissBehavior(.enabled)
          }
        }
      } else {
        Picker(
          selection: Binding(get: { latest.value.wrappedValue }, set: { latest.value.wrappedValue = $0 })
        ) {
          ForEach(rows) { $0 }
        } label: {
          label
        }
        .pickerStyle(.inline)
        .labelsHidden()
      }
    }
  }

  /// What decides the menu's options, apart from their titles.
  struct ShownOptions: Equatable {
    struct Option: Equatable {
      let id: Subview.ID
      let tag: Value?
      let disabled: Bool
      fileprivate let detail: PickerDetail?
    }

    let selection: Value
    let options: [Option]

    init(selection: Value, rows: SubviewsCollection) {
      self.selection = selection
      options = rows.map { row in
        let values = row.containerValues
        return Option(
          id: row.id, tag: values.tag(for: Value.self), disabled: values.pickerOptionDisabled,
          detail: values.pickerDetail)
      }
    }
  }

  private var trigger: some View {
    HStack(spacing: 12) {
      if let lucide {
        lucide.view().foregroundStyle(Color.primary).frame(width: 28).accessibilityHidden(true)
      }
      titleAndValue
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .opacity(enabled ? 1 : 0.5)
  }

  /// The title is never cut: a long selection is shortened beside it, or moves under it where too little of the
  /// selection would be left.
  private var titleAndValue: some View {
    Group(subviews: content) { rows in
      let chosen = rows.first { $0.containerValues.hasTag(selection) }
      // A selection that explains inheritance needs its full wording, including the source of the default.
      let minimum = wrapsSelection ? nil : leastNameWidth + (chosen?.containerValues.pickerMarkWidth ?? 0)
      FittingLabeledContent(leastContentWidth: minimum) { _ in
        Group {
          if let chosen { chosen } else { Text(verbatim: l.shared("report.selectPlaceholder")) }
        }
        // The menu label's tint would colour a hierarchical style.
        .foregroundStyle(Color.secondary)
        .lineLimit(wrapsSelection ? nil : 1)
        .truncationMode(.middle)
      } label: {
        HStack(spacing: 0) {
          label.foregroundStyle(Color.primary).multilineTextAlignment(.leading)
            .environment(\.showsPickerValue, false)
          if help != nil {
            FieldHelpSpace().frame(height: 1)
          }
        }
      } accessory: {
        PickerIndicator().fixedSize()
      }
    }
    // An option is resolved with the environment its content is read in, not with one set on it afterwards.
    .environment(\.showsPickerValue, true)
    .labelStyle(.titleAndIcon)
  }
}
