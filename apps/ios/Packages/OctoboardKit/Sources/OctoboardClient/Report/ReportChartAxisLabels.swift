/// Which category labels of an axis are drawn, and how wide each may be, where the text may not leave room for all.
public struct ReportChartAxisLabels: Equatable, Sendable {
  /// The places of the labels drawn along the axis, in order.
  public var shown: [Int]
  /// The width each of them may take, wider names wrapping within it.
  public var widths: [Double]

  /// Every n-th name, with the fewest left out that lets two or more be read whole on one line; else the same with the
  /// names wrapped; else a single name in view, which has all of it.
  ///
  /// `whole` and `wrapped` are the widths each name needs on one line and wrapped, `slot` the length of axis a category
  /// has, and `window` the categories in view on an axis that scrolls, whose first and last labels stay within it.
  public init(whole: [Double], wrapped: [Double], slot: Double, gap: Double, window: Range<Int>) {
    let window = window.clamped(to: whole.indices)
    guard slot > 0, !window.isEmpty else {
      self.init(shown: [], widths: [])
      return
    }
    for needed in [whole, wrapped] {
      for step in 1...window.count {
        for first in 0..<step {
          if let shown = Self.fitting(needed, step: step, first: first, slot: slot, gap: gap, window: window) {
            self.init(
              shown: shown,
              widths: Self.widths(shown, needed: needed, whole: whole, slot: slot, gap: gap, window: window))
            return
          }
        }
      }
    }
    let middle = window.lowerBound + (window.count - 1) / 2
    let shown = Array(stride(from: middle % window.count, to: whole.count, by: window.count))
    self.init(
      shown: shown,
      widths: shown.map { place in
        let edge = Self.edge(place, slot: slot, count: whole.count, window: window)
        return shown.count > 1 ? min(edge, max(slot, Double(window.count) * slot - gap)) : edge
      })
  }

  private init(shown: [Int], widths: [Double]) {
    self.shown = shown
    self.widths = widths
  }

  /// Every `step`-th place from `first`, where two of them or more are in view, all of those within it, and no two along
  /// the whole axis meet. One out of view that would run past the end of the axis is left out.
  private static func fitting(
    _ needed: [Double], step: Int, first: Int, slot: Double, gap: Double, window: Range<Int>
  ) -> [Int]? {
    let shown = stride(from: first, to: needed.count, by: step).filter {
      window.contains($0) || needed[$0] <= edge($0, slot: slot, count: needed.count, window: window)
    }
    let inView = shown.filter(window.contains)
    guard inView.count >= min(2, window.count),
      inView.allSatisfy({ needed[$0] <= edge($0, slot: slot, count: needed.count, window: window) }),
      zip(shown, shown.dropFirst()).allSatisfy({ one, next in
        (needed[one] + needed[next]) / 2 + gap <= Double(next - one) * slot
      })
    else { return nil }
    return shown
  }

  /// What each label may take of the room it has, at most what its name needs on one line. Two neighbors share evenly
  /// what the space between them leaves over.
  private static func widths(
    _ shown: [Int], needed: [Double], whole: [Double], slot: Double, gap: Double, window: Range<Int>
  ) -> [Double] {
    shown.indices.map { index in
      let place = shown[index]
      var room = min(whole[place], edge(place, slot: slot, count: whole.count, window: window))
      for neighbor in [index - 1, index + 1] where shown.indices.contains(neighbor) {
        let apart = Double(abs(shown[neighbor] - place)) * slot - gap
        room = min(room, needed[place] + apart - (needed[place] + needed[shown[neighbor]]) / 2)
      }
      return max(needed[place], room)
    }
  }

  /// The width a label centered on its category may take before it runs past the ends of the view, for one in it, or of
  /// the axis.
  private static func edge(_ place: Int, slot: Double, count: Int, window: Range<Int>) -> Double {
    let bounds = window.contains(place) ? window : 0..<count
    return (2 * Double(min(place - bounds.lowerBound, bounds.upperBound - 1 - place)) + 1) * slot
  }
}

extension ReportChartAxisLabels {
  /// The least width in which pieces of text, each `spaces` after the one before it, wrap into `lines` lines.
  public static func width(wrapping pieces: [Double], spaces: [Double], lines: Int) -> Double {
    let longest = pieces.max() ?? 0
    var candidates = [longest]
    for start in pieces.indices {
      var width = pieces[start]
      for next in pieces.indices.dropFirst(start + 1) {
        width += spaces[next] + pieces[next]
        if width > longest { candidates.append(width) }
      }
    }
    return candidates.sorted().first { width in
      var count = 1
      var line = pieces.first ?? 0
      for next in pieces.indices.dropFirst() {
        if line + spaces[next] + pieces[next] <= width {
          line += spaces[next] + pieces[next]
        } else {
          count += 1
          line = pieces[next]
        }
      }
      return count <= lines
    } ?? longest
  }
}
