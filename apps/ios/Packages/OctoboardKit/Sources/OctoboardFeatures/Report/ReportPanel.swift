import OctoboardClient
import OctoboardProtocol
import SwiftUI

extension EnvironmentValues {
  @Entry var reportVisible = true
}

/// The content of a session's Report panel (a hub session's, or a project's selected session's): the pages it
/// pushed, all read-only, opening at the oldest unseen page or the newest page (`docs/product/report-panel.md`).
struct ReportPanel: View {
  let client: DeviceClient
  var session: String
  @State private var ready = false
  @Environment(\.panelModels) private var panelModels
  @Environment(\.localizer) private var l

  var body: some View {
    let model =
      panelModels?.model("report:\(session)") { ReportModel(client: client, session: session) }
      ?? ReportModel(client: client, session: session)
    ZStack {
      if ready {
        ReportPanelContent(model: model)
      } else {
        LoadingIndicator().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .task {
      ready = false
      await model.run { ready = true }
    }
  }
}

/// Whether the launch argument's page has been opened, so paging away is not undone.
@MainActor private enum DemoReportPage {
  static var opened = false
}

private struct ReportPanelContent: View {
  var model: ReportModel
  @Environment(\.reportVisible) private var visible
  @Environment(\.announce) private var announce
  @Environment(\.localizer) private var l

  var body: some View {
    let pages = model.pages
    if !pages.isListed {
      if let failure = model.listFailure {
        listFailure(failure)
      } else {
        // The panel keeps its place while the first listing is out.
        LoadingIndicator().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    } else if pages.pages.isEmpty {
      EmptyStateView(
        lucide: .fileText, title: Text(verbatim: l.shared("report.empty")),
        message: Text(verbatim: l.emptyMessage("report.pages")))
    } else if let index = model.position.index(in: pages.pages) {
      VStack(spacing: 0) {
        ReportHeader(model: model, pages: pages.pages, index: index)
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
      .onChange(of: visible ? pages.pages[index] : nil, initial: true) { previous, page in
        guard let page else { return }
        if previous == nil { model.showOldestUnseen() }
        if model.position.anchor == page.id { model.client.reports.seen(page) }
      }
      .onChange(of: model.arrivals) { announce(l.shared("report.pageArrived")) }
    }
  }

  private func listFailure(_ error: RequestError) -> some View {
    ContentUnavailableView {
      Label {
        Text(verbatim: l.shared("report.listFailed"))
      } icon: {
        LucideIcon.circleAlert.view(size: 48)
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

/// The report pager: previous and next with "current / total", the time the page was pushed, and the
/// Submitted badge for a stored submission.
private struct ReportHeader: View {
  var model: ReportModel
  /// The pages `index` was found in. Those of `model` may already be fewer as this draws again: pages were withdrawn.
  var pages: [ControlOutput.Page]
  var index: Int
  @Environment(\.localizer) private var l

  var body: some View {
    let page = pages[index]
    let submitted = model.submission(of: page) != nil && !model.isSubmitting(page)
    HStack(spacing: 6) {
      Button {
        model.position.go(to: index - 1, in: pages)
      } label: {
        LucideIcon.chevronLeft.actionIcon().flipsForRightToLeftLayoutDirection(true).frame(width: 32, height: 32)
          .touchTarget()
      }
      .disabled(index == 0)
      .accessibilityLabel(l.shared("report.previous"))
      Text(verbatim: l.shared("report.position", l.number(index + 1), l.number(pages.count)))
        .monospacedDigit()
        .environment(\.layoutDirection, .leftToRight)
      Button {
        model.position.go(to: index + 1, in: pages)
      } label: {
        LucideIcon.chevronRight.actionIcon().flipsForRightToLeftLayoutDirection(true).frame(width: 32, height: 32)
          .touchTarget()
      }
      .disabled(index == pages.count - 1)
      .accessibilityLabel(l.shared("report.next"))
      Text(verbatim: ReportPageTime.text(createdAt: page.createdAt, locale: l.locale))
        .lineLimit(1)
        .foregroundStyle(.secondary)
        .layoutPriority(-1)
      Spacer(minLength: 0)
      if submitted {
        SoftBadge(l.shared("report.submitted"), tint: SemanticForeground.successText.color)
      }
    }
    .font(.footnote)
    .padding(.horizontal, 8)
    .padding(.vertical, 2)
  }
}
