import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

@MainActor
@Suite struct MultilineInputTests {
  private func edges(_ input: UITextView) throws -> UIRectEdge {
    let gradient = try #require(input.layer.mask?.sublayers?.first?.mask as? CAGradientLayer)
    let colors = try #require(gradient.colors as? [CGColor])
    var result: UIRectEdge = []
    if colors.first?.alpha == 0 { result.insert(.top) }
    if colors.last?.alpha == 0 { result.insert(.bottom) }
    return result
  }

  @Test func editorFollowsItsOwnViewport() throws {
    let input = ComposerUITextView(frame: CGRect(x: 0, y: 0, width: 300, height: 100))
    input.text = String(repeating: "Line\n", count: 40)
    input.layoutIfNeeded()
    let travel = input.contentSize.height - input.bounds.height
    try #require(travel > 1)
    let cases: [(CGFloat, UIRectEdge)] = [(0, .bottom), (travel / 2, [.top, .bottom]), (travel, .top)]
    for (offset, expected) in cases {
      input.contentOffset.y = offset
      input.setNeedsLayout()
      input.layoutIfNeeded()
      #expect(try edges(input) == expected)
    }
    for text in ["Short", ""] {
      input.text = text
      input.setNeedsLayout()
      input.layoutIfNeeded()
      #expect(input.layer.mask == nil)
    }
  }

  @Test func nativeFieldsObserveOnlyTheirOwnEditor() async throws {
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    defer { window.isHidden = true }
    let long = String(repeating: "Example line\n", count: 40)
    let host = UIHostingController(
      rootView: VStack {
        MultilineInput(name: "Instructions", text: .constant(long), height: .lines(3...10))
        MultilineInput(name: "Notes", text: .constant("Short"), height: .fixed(3))
        MultilineInput(name: "Example", text: .constant(long), height: .editor).frame(height: 120)
      })
    window.rootViewController = host
    window.isHidden = false
    window.layoutIfNeeded()
    host.view.layoutIfNeeded()
    await withCheckedContinuation { continuation in
      DispatchQueue.main.async { continuation.resume() }
    }
    func editors(_ view: UIView) -> [UITextView] {
      if let input = view as? UITextView { return [input] }
      return view.subviews.flatMap { editors($0) }
    }
    let inputs = editors(host.view)
    try #require(inputs.count == 3)
    for input in inputs {
      if input.text == "Short" {
        #expect(input.layer.mask == nil)
      } else {
        let inset = input.adjustedContentInset
        let first = -inset.top
        let last = input.contentSize.height - input.bounds.height + inset.bottom
        try #require(last > first + 1)
        input.contentOffset.y = first
        #expect(try edges(input) == .bottom)
        input.contentOffset.y = (first + last) / 2
        #expect(try edges(input) == [.top, .bottom])
        input.contentOffset.y = last
        #expect(try edges(input) == .top)
      }
    }
  }
}
