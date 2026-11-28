import OctoboardClient
import SwiftUI

/// What the composer tells the view it is in for fitting an interrupted session's card above it: its least height
/// (`ComposerBudget.least`) and whether its field has the keyboard; nothing of either while no composer shows.
struct ComposerFit: Equatable {
  var least: CGFloat = 0
  var keyboard = false
}

/// An interrupted session's card as fitted above the composer, for the view to place.
struct FittedCard {
  /// The card in the form that fits (`compactSessionCard`), collapsed to nothing where none does
  /// (`collapsedSessionCard`); nil with no card.
  let view: AnyView?
  /// The card's height, which the composer's budget leaves the view above (its `aboveHeight`).
  let aboveHeight: CGFloat
  /// Takes what the composer tells (its `onFit`).
  let composerFit: (ComposerFit) -> Void
}

/// Fits an interrupted session's "Not running" card above the composer in either view of the session, the message
/// view and the conversation view: the card takes the form `ComposerBudget.cardForm` picks within the view's `height`,
/// and the composer's budget leaves it its height. A card as tall as it needed pushed the composer under the keyboard
/// of a phone on its side.
///
/// Nothing the choice reads follows from it: the forms' heights are measured at their own ideal height and kept while
/// the other form shows, the composer's least follows only its fixed parts, and the view's height is what it is
/// offered. A card that does not fit stays mounted with nothing drawn or read out, so its state (a resume under way)
/// outlasts the keyboard.
struct SessionCardFitting<Content: View>: View {
  let card: AnyView?
  /// The height offered to the view.
  let height: CGFloat
  @ViewBuilder let content: (FittedCard) -> Content
  @State private var composer = ComposerFit()
  @State private var heights = Heights()
  /// The card's heights until each form is measured, growing with Dynamic Type.
  @ScaledMetric(relativeTo: .headline) private var fullEstimate: CGFloat = 150
  @ScaledMetric(relativeTo: .headline) private var compactEstimate: CGFloat = 74

  /// The card's heights in its full and compact forms as last measured, each kept while the other shows, and in the
  /// form it shows now.
  private struct Heights: Equatable {
    var full: CGFloat?
    var compact: CGFloat?
    var shown: CGFloat = 0
  }

  private struct Measure: Equatable {
    var compact: Bool
    var height: CGFloat
  }

  var body: some View {
    let form = ComposerBudget.cardForm(
      available: height, least: composer.least, full: heights.full ?? fullEstimate,
      compact: heights.compact ?? compactEstimate, keyboard: composer.keyboard)
    content(
      FittedCard(
        view: card.map { fitted($0, form: form) },
        aboveHeight: ComposerBudget.cardHeight(shown: card != nil, form: form, measured: heights.shown),
        composerFit: { composer = $0 }))
  }

  private func fitted(_ card: AnyView, form: ComposerBudget.CardForm) -> AnyView {
    let hidden = form == .hidden
    return AnyView(
      card
        .environment(\.compactSessionCard, form == .compact)
        .fixedSize(horizontal: false, vertical: true)
        // Read at its ideal height with the form it was measured in, so a height is never kept as the other form's.
        .onGeometryChange(for: Measure.self) {
          Measure(compact: form == .compact, height: $0.size.height)
        } action: { measured in
          heights.shown = measured.height
          // A card hidden while its session resumes measures nothing: no form's height.
          guard measured.height > 0 else { return }
          if measured.compact {
            heights.compact = measured.height
          } else {
            heights.full = measured.height
          }
        }
        // Collapsed by the card itself, which stays: what it holds (a resume under way) outlasts the keyboard.
        .environment(\.collapsedSessionCard, hidden)
        .onDisappear { heights.shown = 0 })
  }
}
