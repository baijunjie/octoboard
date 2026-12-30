import OctoboardClient
import OctoboardProtocol
import SwiftUI
import Testing
import UIKit

@testable import OctoboardFeatures

@MainActor
struct ReportButtonLoadingTests {
  @Test(arguments: [false, true])
  func aPendingReportButtonKeepsItsSizeAndShowsOnlyACenteredSpinner(_ choice: Bool) throws {
    let label = "Submit these answers"
    let submit = ControlOutput.Component.Submit(label: label)
    let choices = ControlOutput.Component.Choices(name: "answer", options: [.init(value: "yes", label: label)])
    let content = ControlOutput.PageContent(body: choice ? [.choices(choices)] : [.submit(submit)])
    let key = choice ? ReportForm.choiceKey(name: "answer", value: "yes") : ReportForm.submitKey(place: 0)

    func render(pending: Bool) throws -> Picture {
      let form = ReportFormContext(
        content: content, values: [:], visibility: ReportForm.Visibility(content: content, values: [:]),
        issues: [:], locked: pending, pendingKey: pending ? key : nil, submission: nil,
        setValue: { _, _ in }, press: { _, _ in })
      let button = Group {
        if choice {
          ReportChoices(choices: choices)
        } else {
          ReportSubmitButton(button: submit, component: .submit(submit))
        }
      }
      // Reduce Motion leaves the same arc drawn at a fixed angle.
      let renderer = ImageRenderer(
        content: button.environment(\.reportForm, form)
          .environment(\._accessibilityReduceMotion, true)
          .environment(\.colorScheme, .light)
          .dynamicTypeSize(.large)
          .accentColor(Color(red: 1, green: 1, blue: 0))
          .frame(width: 260)
          .padding(10)
          .background(.white))
      let image = try #require(renderer.uiImage)
      return try #require(Picture(image))
    }

    let ready = try render(pending: false)
    let busy = try render(pending: true)
    #expect(busy.ink == ready.ink)
    // White and yellow both have a full red channel, so a lower value picks up the black label or arc.
    let readyLabel = ready.bounds { Picture.components($0).red < 0.9 }
    let spinner = busy.bounds { Picture.components($0).red < 0.9 }
    #expect(readyLabel.width > 60)
    #expect(spinner.width > 10 && spinner.width < 24)
    #expect(abs(spinner.midX - busy.ink.midX) < 3)
    #expect(abs(spinner.midY - busy.ink.midY) < 3)
  }
}
