import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// Lays its subviews in one row and wraps to the next when a row is full.
struct ReportFlow: Layout {
  var spacing: CGFloat = 8

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    arrange(proposal.width ?? .infinity, subviews).size
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    let placed = arrange(bounds.width, subviews)
    for (index, frame) in placed.frames.enumerated() {
      subviews[index].place(
        at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), proposal: ProposedViewSize(frame.size))
    }
  }

  private func arrange(_ width: CGFloat, _ subviews: Subviews) -> (size: CGSize, frames: [CGRect]) {
    var frames: [CGRect] = []
    var x: CGFloat = 0
    var y: CGFloat = 0
    var rowHeight: CGFloat = 0
    var widest: CGFloat = 0
    for subview in subviews {
      let size = subview.sizeThatFits(.unspecified)
      if x > 0, x + size.width > width {
        x = 0
        y += rowHeight + spacing
        rowHeight = 0
      }
      frames.append(CGRect(origin: CGPoint(x: x, y: y), size: size))
      x += size.width + spacing
      rowHeight = max(rowHeight, size.height)
      widest = max(widest, x - spacing)
    }
    return (CGSize(width: widest, height: y + rowHeight), frames)
  }
}

/// Columns side by side once the page is wide enough (2 from 448 pt, 3 from 576, 4 from 768), one under another below
/// that, since the panel can be narrow or floating whatever the window's width.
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
      total += (heights[start..<min(start + across, heights.count)].max() ?? 0) + (start == 0 ? 0 : spacing)
    }
    return CGSize(width: width, height: total)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    let across = columns(subviews.count, bounds.width)
    let cell = (bounds.width - spacing * CGFloat(across - 1)) / CGFloat(across)
    var y = bounds.minY
    for start in stride(from: 0, to: subviews.count, by: across) {
      let row = subviews[start..<min(start + across, subviews.count)]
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

/// `columns`: its children side by side. A column whose content is hidden leaves no empty space.
struct ReportColumns: View {
  var children: [ControlOutput.Component]
  @Environment(\.reportForm) private var form

  var body: some View {
    ReportColumnsLayout {
      ForEach(Array(children.enumerated()), id: \.offset) { _, child in
        if form?.shows(child) ?? true {
          VStack(alignment: .leading, spacing: 14) { ReportComponents(list: [child]) }
            .frame(maxWidth: .infinity, alignment: .leading)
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
              Text(verbatim: tab.label)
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
        Text(verbatim: label).font(.caption).foregroundStyle(.secondary)
        Divider()
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(label)
    } else {
      Divider()
    }
  }
}
