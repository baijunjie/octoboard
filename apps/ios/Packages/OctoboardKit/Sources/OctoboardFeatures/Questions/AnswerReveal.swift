import SwiftUI

#if os(iOS)
  import UIKit
#endif

/// Keeps the line being written and the tools below it in view, over a docked keyboard as over the question's buttons.
///
/// The system scrolls a form only as far as the caret needs, and knows nothing of the tools under the text: they stay
/// behind the question's buttons or the keyboard. This goes the rest of the way as an answer takes focus, as its text
/// changes, and as the room or its card changes size (the keyboard, a rotation, another line). Once the user scrolls, or
/// Submit has shown the field to correct, the form stays there until they type or move to another answer. All sizes
/// come from the laid out views: a keyboard that takes no room, floating or attached, leaves the room as it is.
@MainActor @Observable
final class AnswerReveal {
  /// The field whose written answer has keyboard focus.
  var writing: String?

  @ObservationIgnored private var staying = false
  @ObservationIgnored private var pauses = 0
  /// Whether the user's finger or its throw moves the form.
  @ObservationIgnored private var moving = false
  /// Whether something other than the size of a card asks for a pass. It waits for a pause or a movement to end, and for
  /// the keyboard focus to arrive in the answer it moves to.
  @ObservationIgnored private var due = false
  @ObservationIgnored private var scheduled = false
  /// Waits for the last scroll of its own to end, to see whether it got there. Nil once that is known.
  @ObservationIgnored private(set) var arrival: Task<Void, Never>?
  /// Whether the pass that is due makes up for a scroll that did not.
  @ObservationIgnored private var again = false

  /// An answer took focus, or the text of the one with focus changed.
  func follow() {
    staying = false
    ask()
  }

  /// Leaves the form where it is until the next `follow()`.
  func stay() { staying = true }

  /// Leaves the form to another scroll from this moment until `resume()`, so that the two do not move it against each
  /// other.
  func pause() { pauses += 1 }

  func resume() {
    pauses -= 1
    ask()
  }

  func scrolled(_ phase: ScrollPhase) {
    if phase == .interacting { stay() }
    moving = phase == .interacting || phase == .decelerating
    if !moving { schedule() }
  }

  /// Asks for a pass, as the focus arrives in an editor: `follow()` can come before the editor has it, and nothing
  /// changes size after it where the keyboard was up already or takes no room.
  fileprivate func ask() {
    due = true
    schedule()
  }

  /// Waits for the layout under way, whose changes come one by one.
  private func schedule() {
    guard !scheduled else { return }
    scheduled = true
    DispatchQueue.main.async { [weak self] in
      self?.scheduled = false
      self?.pass()
    }
  }

  /// The offset that shows `line` and `tools`, the rest of the card below the text, with the least movement from
  /// `offset`, all in the form's content coordinates. Where both do not fit, the line goes to the very top of what is
  /// visible if most of the tools show below it then. Otherwise a line in view stays where it is, and one out of view
  /// goes to the top.
  nonisolated static func offset(
    from offset: CGFloat, visible: ClosedRange<CGFloat>, line: ClosedRange<CGFloat>, tools: ClosedRange<CGFloat>,
    limits: ClosedRange<CGFloat>
  ) -> CGFloat {
    let room = visible.upperBound - visible.lowerBound
    // Clear of the edges, where the bars' soft edges dim the content, as far as there is room for it.
    func clearance(beside height: CGFloat) -> CGFloat { min(8, max(0, room - height) / 2) }
    let height = tools.upperBound - line.lowerBound
    var target = offset
    if height <= room {
      let margin = clearance(beside: height)
      if line.lowerBound - margin < visible.lowerBound {
        target += line.lowerBound - margin - visible.lowerBound
      } else if tools.upperBound + margin > visible.upperBound {
        target += tools.upperBound + margin - visible.upperBound
      }
    } else if line.lowerBound + room >= (tools.lowerBound + tools.upperBound) / 2 {
      target += line.lowerBound - visible.lowerBound
    } else if line.lowerBound < visible.lowerBound || line.upperBound > visible.upperBound {
      target += line.lowerBound - clearance(beside: line.upperBound - line.lowerBound) - visible.lowerBound
    }
    return min(max(target, limits.lowerBound), limits.upperBound)
  }

  /// Whether the question's buttons make way for the answer being written: on a phone on its side the keyboard leaves
  /// no room for them beside the answer's line and its tools.
  nonisolated static func buttonsMakeWay(
    writing: Bool, keyboardShown: Bool, verticalSizeClass: UserInterfaceSizeClass?
  ) -> Bool {
    writing && keyboardShown && verticalSizeClass == .compact
  }

  #if os(iOS)
    /// Lies behind the form, so its frame is what the bars, the question's buttons and a docked keyboard leave.
    @ObservationIgnored private weak var room: Probe?
    /// One behind each written answer's card that is laid out.
    @ObservationIgnored private let cards = NSHashTable<Probe>.weakObjects()

    fileprivate func add(_ probe: Probe, as place: AnswerProbe.Place) {
      switch place {
      case .room:
        // Another page's form, which nobody has scrolled.
        room = probe
        staying = false
        moving = false
        probe.changed = { [weak self] in self?.ask() }
      case .card:
        cards.add(probe)
        probe.changed = { [weak self] in self?.schedule() }
      }
    }

    private func pass() {
      // While the focus is on its way, the editor that has it is still the one the user left.
      guard pauses == 0, !moving, let (card, form, text) = focusedCard(), card.field == writing else { return }
      // Other cards lay out as they come into view, which is no reason to go back to this one.
      let asked = due || card.resized
      due = false
      let last = again
      again = false
      for card in cards.allObjects { card.resized = false }
      guard asked, !staying, let room, room.window != nil else { return }
      form.layoutIfNeeded()
      // A long answer also scrolls inside its own field.
      guard let selection = text.selectedTextRange else { return }
      let line = text.convert(text.caretRect(for: selection.end), to: form)
        .intersection(text.convert(text.bounds, to: form))
      let visible = room.convert(room.bounds, to: form)
      guard !line.isNull, visible.height > 0 else { return }
      let insets = form.adjustedContentInset
      let top = -insets.top
      let cardEnd = card.convert(card.bounds, to: form).maxY
      let y = Self.offset(
        from: form.contentOffset.y, visible: visible.minY...visible.maxY, line: line.minY...line.maxY,
        tools: min(text.convert(text.bounds, to: form).maxY, cardEnd)...cardEnd,
        limits: top...max(top, form.contentSize.height + insets.bottom - form.bounds.height))
      guard abs(y - form.contentOffset.y) > 0.5 else { return }
      form.setContentOffset(
        CGPoint(x: form.contentOffset.x, y: y), animated: !UIAccessibility.isReduceMotionEnabled)
      arrival?.cancel()
      arrival = last ? nil : Task { [weak self] in await self?.check(form, reached: y) }
    }

    /// Asks for another pass where `form` comes to rest elsewhere than at `y`: the system's own scroll, to a caret that
    /// the keyboard is about to cover, takes the place of the one under way, and nothing changes size after it. The
    /// other pass is not checked in its turn, so that the two cannot go on against each other.
    private func check(_ form: UIScrollView, reached y: CGFloat) async {
      repeat {
        try? await Task.sleep(for: .milliseconds(50))
        if Task.isCancelled { return }
      } while form.isScrollAnimating
      arrival = nil
      guard abs(form.contentOffset.y - y) > 0.5 else { return }
      again = true
      ask()
    }

    private func focusedCard() -> (card: Probe, form: UIScrollView, text: UITextView)? {
      for card in cards.allObjects where card.window != nil {
        guard
          let form = sequence(first: card as UIView, next: \.superview).lazy.compactMap({ $0 as? UIScrollView }).first,
          let text = Self.focusedText(in: form)
        else { continue }
        let field = text.convert(text.bounds, to: card)
        if card.bounds.contains(CGPoint(x: field.midX, y: field.midY)) { return (card, form, text) }
      }
      return nil
    }

    private static func focusedText(in view: UIView) -> UITextView? {
      if let text = view as? UITextView, text.isFirstResponder { return text }
      return view.subviews.lazy.compactMap { focusedText(in: $0) }.first
    }

    fileprivate final class Probe: UIView {
      /// The field whose card it lies behind.
      var field: String?
      var changed: () -> Void = {}
      /// Whether its size changed since the last pass.
      var resized = false
      private var size = CGSize.zero

      override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.size != size else { return }
        size = bounds.size
        resized = true
        changed()
      }
    }
  #else
    private func pass() { due = false }
  #endif
}

#if os(iOS)
  /// Measures where it lies, as the view's background.
  private struct AnswerProbe: UIViewRepresentable {
    enum Place { case room, card }

    let place: Place
    var field: String?
    let reveal: AnswerReveal

    func makeUIView(context: Context) -> AnswerReveal.Probe {
      let probe = AnswerReveal.Probe()
      probe.isUserInteractionEnabled = false
      reveal.add(probe, as: place)
      return probe
    }

    func updateUIView(_ probe: AnswerReveal.Probe, context: Context) { probe.field = field }
  }
#endif

extension View {
  /// Marks the form that `reveal` scrolls.
  @ViewBuilder func answerRoom(_ reveal: AnswerReveal) -> some View {
    #if os(iOS)
      onScrollPhaseChange { _, phase in reveal.scrolled(phase) }
        .onReceive(NotificationCenter.default.publisher(for: UITextView.textDidBeginEditingNotification)) { _ in
          reveal.ask()
        }
        .background { AnswerProbe(place: .room, reveal: reveal) }
    #else
      self
    #endif
  }

  /// Marks the card of the written answer to `field`, down to whose end `reveal` shows it.
  @ViewBuilder func answerCard(_ field: String, _ reveal: AnswerReveal) -> some View {
    #if os(iOS)
      background { AnswerProbe(place: .card, field: field, reveal: reveal) }
    #else
      self
    #endif
  }
}
