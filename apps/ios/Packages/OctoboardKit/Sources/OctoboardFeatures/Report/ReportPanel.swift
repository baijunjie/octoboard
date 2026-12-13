import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// The content of a session's Report panel (a console session's, or a project's selected session's): the pages it
/// pushed, paged through newest-first with the earlier ones read-only, each drawn from the component catalogue, its
/// form submitted once (`docs/product/report-panel.md`).
struct ReportPanel: View {
  let client: DeviceClient
  var session: String
  @Environment(\.panelModels) private var panelModels
  @Environment(\.localizer) private var l

  var body: some View {
    let model =
      panelModels?.model("report:\(session)") { ReportModel(client: client, session: session) }
      ?? ReportModel(client: client, session: session)
    ReportPanelContent(model: model)
      .task { await model.run() }
  }
}

/// Whether the launch argument's page has been opened, so paging away is not undone.
@MainActor private enum DemoReportPage {
  static var opened = false
}

private struct ReportPanelContent: View {
  var model: ReportModel
  @Environment(\.localizer) private var l

  var body: some View {
    let pages = model.pages
    if !pages.isListed {
      if let failure = model.listFailure {
        listFailure(failure)
      } else {
        // The card keeps its place while the first listing is out.
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    } else if pages.pages.isEmpty {
      ContentUnavailableView {
        Label {
          Text(verbatim: l.shared("report.empty"))
        } icon: {
          Image(systemName: "doc.text")
        }
      }
    } else if let index = model.position.index(in: pages.pages) {
      VStack(spacing: 0) {
        ReportHeader(model: model, index: index)
        Divider()
        ReportPageView(model: model, page: pages.pages[index])
          .id(pages.pages[index].id)
          // `-demoReportPage <n>` opens the n-th page (0 is the oldest) at launch, for screenshots.
          .task {
            if !DemoReportPage.opened, let argument = UserDefaults.standard.string(forKey: "demoReportPage"),
              let page = Int(argument), pages.pages.indices.contains(page)
            {
              DemoReportPage.opened = true
              model.position.go(to: page, in: pages.pages)
            }
          }
      }
    }
  }

  private func listFailure(_ error: RequestError) -> some View {
    ContentUnavailableView {
      Label {
        Text(verbatim: l.shared("report.listFailed"))
      } icon: {
        Image(systemName: "exclamationmark.triangle")
      }
    } description: {
      Text(verbatim: l.failureSentence(error))
      FailureDetails(l.failureDetail(error))?.inUnavailableView()
    } actions: {
      Button(l.shared("error.tryAgain")) { Task { await model.retry() } }
        .disabled(model.retrying)
    }
  }
}

/// The pager under the card's header: previous and next with "current / total", the time the page was pushed, and the
/// badges (Read-only on a history page, Submitted on a submitted one).
private struct ReportHeader: View {
  var model: ReportModel
  var index: Int
  @Environment(\.localizer) private var l

  var body: some View {
    let pages = model.pages.pages
    let page = pages[index]
    let submitted = model.submission(of: page) != nil && !model.isSubmitting(page)
    HStack(spacing: 6) {
      Button {
        model.position.go(to: index - 1, in: pages)
      } label: {
        Image(systemName: "chevron.backward").frame(width: 32, height: 32).touchTarget()
      }
      .disabled(index == 0)
      .accessibilityLabel(l.shared("report.previous"))
      Text(verbatim: l.shared("report.position", l.number(index + 1), l.number(pages.count)))
        .monospacedDigit()
        .environment(\.layoutDirection, .leftToRight)
      Button {
        model.position.go(to: index + 1, in: pages)
      } label: {
        Image(systemName: "chevron.forward").frame(width: 32, height: 32).touchTarget()
      }
      .disabled(index == pages.count - 1)
      .accessibilityLabel(l.shared("report.next"))
      Text(verbatim: ReportPageTime.text(createdAt: page.createdAt, locale: l.locale))
        .lineLimit(1)
        .foregroundStyle(.secondary)
        .layoutPriority(-1)
      Spacer(minLength: 0)
      if !model.isNewest(page) {
        SoftBadge(l.shared("report.readOnly"), tint: .orange)
      }
      if submitted {
        SoftBadge(l.shared("report.submitted"), tint: .green)
      }
    }
    .font(.footnote)
    .padding(.horizontal, 8)
    .padding(.vertical, 2)
  }
}
