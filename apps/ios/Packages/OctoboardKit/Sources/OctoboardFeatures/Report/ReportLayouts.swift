import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// Columns side by side once the page is wide enough (2 from 448 pt, 3 from 576, 4 from 768), one under another below
/// that, since the panel can be narrow whatever the window's width. One under another, a column has its `StackedGap`
/// above it besides.
private struct ReportColumnsLayout: Layout {
  var spacing: CGFloat = 16

  private func columns(_ count: Int, _ width: CGFloat) -> Int {
    let wanted: CGFloat = count >= 4 ? 768 : count == 3 ? 576 : 448
    return width >= wanted && count > 1 ? count : 1
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let width = proposal.width ?? 320
    let across = columns(subviews.count, width)
    let cell = (width - spacing * CGFloat(across - 1)) / CGFloat(across)
    let heights = subviews.map { $0.sizeThatFits(ProposedViewSize(width: cell, height: nil)).height }
    var total: CGFloat = 0
    for start in stride(from: 0, to: heights.count, by: across) {
      total += heights[start..<min(start + across, heights.count)].max() ?? 0
      if start > 0 { total += spacing + (across == 1 ? subviews[start][StackedGap.self] : 0) }
    }
    return CGSize(width: width, height: total)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    let across = columns(subviews.count, bounds.width)
    let cell = (bounds.width - spacing * CGFloat(across - 1)) / CGFloat(across)
    var y = bounds.minY
    for start in stride(from: 0, to: subviews.count, by: across) {
      let row = subviews[start..<min(start + across, subviews.count)]
      if start > 0, across == 1 { y += subviews[start][StackedGap.self] }
      var height: CGFloat = 0
      for (offset, subview) in row.enumerated() {
        let size = subview.sizeThatFits(ProposedViewSize(width: cell, height: nil))
        subview.place(
          at: CGPoint(x: bounds.minX + CGFloat(offset) * (cell + spacing), y: y),
          proposal: ProposedViewSize(width: cell, height: size.height))
        height = max(height, size.height)
      }
      y += height + spacing
    }
  }
}

private struct StackedGap: LayoutValueKey {
  static let defaultValue: CGFloat = 0
}

/// `columns`: its children side by side. A column whose content is hidden leaves no empty space.
struct ReportColumns: View {
  var children: [ControlOutput.Component]
  @Environment(\.reportForm) private var form
  @ScaledMetric(relativeTo: .title3) private var sectionGap = ReportComponents.sectionGap

  var body: some View {
    ReportColumnsLayout {
      ForEach(Array(children.enumerated()), id: \.offset) { _, child in
        if form?.shows(child) ?? true {
          VStack(alignment: .leading, spacing: 14) { ReportComponents(list: [child]) }
            .frame(maxWidth: .infinity, alignment: .leading)
            .layoutValue(key: StackedGap.self, value: child.isHeadedSection ? sectionGap : 0)
        }
      }
    }
  }
}

/// `tabs`: one tab's components at a time under a strip of underlined tabs, the first to begin with. A tab holds no
/// input field and no submitter, so switching loses no value.
struct ReportTabs: View {
  var tabs: [ControlOutput.TabPane]
  @State private var selected = 0
  @Environment(\.localizer) private var l

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 18) {
          ForEach(Array(tabs.enumerated()), id: \.offset) { index, tab in
            Button {
              selected = index
            } label: {
              InlineMarkdownText(tab.label)
                .font(.subheadline.weight(index == selected ? .semibold : .regular))
                .foregroundStyle(index == selected ? Color.primary : .secondary)
                .padding(.vertical, 6)
                .overlay(alignment: .bottom) {
                  Rectangle().fill(index == selected ? Color.accentColor : .clear).frame(height: 2)
                }
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(index == selected ? .isSelected : [])
          }
        }
      }
      .scrollEdgeFade(.horizontal, showsIndicators: false)
      .overlay(alignment: .bottom) { Divider() }
      .accessibilityLabel(l.shared("report.tabsLabel"))
      if tabs.indices.contains(selected) {
        VStack(alignment: .leading, spacing: 14) { ReportComponents(list: tabs[selected].children) }
      }
    }
  }
}

/// `divider`: a thin rule, with its label on it at its start.
struct ReportDivider: View {
  var label: String?

  var body: some View {
    if let label {
      HStack(spacing: 10) {
        InlineMarkdownText(label).font(.caption).foregroundStyle(.secondary)
        Divider()
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(TextMarkdown.withoutMarks(label))
    } else {
      Divider()
    }
  }
}
