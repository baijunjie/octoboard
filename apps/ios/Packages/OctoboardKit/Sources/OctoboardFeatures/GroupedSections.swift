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
    .scrollDismissesKeyboard(.interactively)
    .background(Self.pageBackground.ignoresSafeArea())
    .environment(\.inGroupedSections, true)
    .buttonStyle(GroupedRowButtonStyle())
    .disclosureGroupStyle(NestedDisclosureStyle())
  }

  private static var pageBackground: Color {
    #if canImport(UIKit)
      Color(uiColor: .systemGroupedBackground)
    #else
      Color.gray.opacity(0.1)
    #endif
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
}

extension View {
  /// Marks a `Section` of `GroupedSections` to draw its rows on the page's background, without the rounded group.
  func ungrouped() -> some View {
    containerValue(\.ungrouped, true)
  }
}

private enum Metrics {
  static let rowHorizontal: CGFloat = 16
  static let rowVertical: CGFloat = 11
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

/// One section: its header, its rows in a rounded group, its footer.
private struct GroupedSection: View {
  let section: SectionConfiguration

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
                .padding(.horizontal, Metrics.rowHorizontal)
                .padding(.vertical, Metrics.rowVertical)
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
    .padding(.top, 20)
  }

  /// The header as the inset grouped style draws it: from iOS 26 in sentence case, semibold, before in capitals.
  @ViewBuilder private var header: some View {
    let text = section.header
      .foregroundStyle(.secondary)
      .padding(.horizontal, Metrics.rowHorizontal)
      .padding(.bottom, 6)
      .accessibilityAddTraits(.isHeader)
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

/// The button of a disclosure, with its label and the app's chevron: a row of its own (`ownRow`), or a control inside
/// a row, 44 pt tall.
private struct DisclosureToggle: View {
  let configuration: DisclosureGroupStyleConfiguration
  let ownRow: Bool

  var body: some View {
    let button = Button {
      withAnimation(motion()) { configuration.isExpanded.toggle() }
    } label: {
      HStack {
        configuration.label
        Spacer(minLength: 8)
        DisclosureChevron(expanded: configuration.isExpanded)
      }
      .frame(minHeight: ownRow ? nil : touchTargetSide)
      .contentShape(Rectangle())
      // The text colour itself: `.primary` would be the button's tint, the colour it is drawn in.
      .foregroundStyle(Color.primary)
    }
    if ownRow {
      button.buttonStyle(GroupedRowButtonStyle(bleedsBottom: !configuration.isExpanded))
        .accessibilityExpanded(configuration.isExpanded)
    } else {
      button.buttonStyle(.plain).accessibilityExpanded(configuration.isExpanded)
    }
  }
}

/// A disclosure inside a row: its label in the text colour with the app's chevron, 44 pt tall, the content under it.
private struct NestedDisclosureStyle: DisclosureGroupStyle {
  func makeBody(configuration: Configuration) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      DisclosureToggle(configuration: configuration, ownRow: false)
      if configuration.isExpanded { configuration.content }
    }
  }
}

/// A disclosure that is a row of its own, its content drawn as rows of the group under it, each under a separator.
private struct GroupedRowsDisclosureStyle: DisclosureGroupStyle {
  func makeBody(configuration: Configuration) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      DisclosureToggle(configuration: configuration, ownRow: true)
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
      content
    }
  }
}

extension View {
  /// A `DisclosureGroup` that is a row of a `GroupedSections` group on its own draws as such a row; anywhere else it
  /// is left as it is.
  func groupedRowDisclosure() -> some View {
    modifier(GroupedRowDisclosure())
  }
}

/// A picker that draws as `Picker` does, except inside `GroupedSections`, where a menu picker shows only its value and
/// not its label: there it is a row with the label and, beside it, the value in the secondary colour and a chevron (the
/// value under the label where they do not fit side by side), opening the menu from anywhere along the row.
struct LabeledPicker<Value: Hashable, Label: View, Content: View>: View {
  @Binding var selection: Value
  let content: Content
  let label: Label
  @Environment(\.inGroupedSections) private var grouped

  init(
    selection: Binding<Value>, @ViewBuilder content: () -> Content, @ViewBuilder label: () -> Label
  ) {
    _selection = selection
    self.content = content()
    self.label = label()
  }

  var body: some View {
    if grouped {
      Menu {
        Picker(selection: $selection) {
          content
        } label: {
          label
        }
        .pickerStyle(.inline)
        .labelsHidden()
      } label: {
        FittingLabeledContent { alignment in
          value(alignment: alignment == .leading ? .leading : .trailing)
        } label: {
          label
        } accessory: {
          chevron
        }
        // The text colour itself: `.primary` would be the button's tint, the colour it is drawn in.
        .foregroundStyle(Color.primary)
      }
    } else {
      Picker(selection: $selection) {
        content
      } label: {
        label
      }
    }
  }

  /// The row of the picker's content that is tagged with the selection, as the menu shows it.
  private func value(alignment: TextAlignment) -> some View {
    Group(subviews: content) { rows in
      if let chosen = rows.first(where: { $0.containerValues.tag(for: Value.self) == selection }) {
        chosen
      }
    }
    .environment(\.showsPickerValue, true)
    .foregroundStyle(.secondary)
    .multilineTextAlignment(alignment)
  }

  private var chevron: some View {
    Image(systemName: "chevron.up.chevron.down")
      .font(.footnote.weight(.semibold))
      .foregroundStyle(.secondary)
      .accessibilityHidden(true)
  }
}
