import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// What the components of one page read and call: its values, what is wrong with them, whether the form is locked,
/// and the submitters' press. Built afresh each time the page draws.
struct ReportFormContext {
  var content: ControlOutput.PageContent
  var values: ReportValues
  var visibility: ReportForm.Visibility
  var issues: [String: ReportFieldIssue]
  var locked: Bool
  /// The key of the submitter whose submission is under way (or whose format checks are).
  var pendingKey: String?
  var submission: [String: ControlOutput.SubmittedValue]?
  var setValue: (ReportFieldValue, String) -> Void
  var press: (String, ReportSubmitter?) -> Void

  /// Whether the component (and so all it holds) is shown by its own condition.
  func shows(_ component: ControlOutput.Component) -> Bool { visibility.holds(component.visibleWhen) }
}

extension EnvironmentValues {
  @Entry var reportForm: ReportFormContext? = nil
  /// How deep the page's headings are: 0 under the page's title.
  @Entry var reportHeadingLevel = 0
}

/// One page, as a form in a scroller of its own: its title, then its components top to bottom.
struct ReportPageView: View {
  var model: ReportModel
  var page: ControlOutput.Page
  @Environment(\.localizer) private var l

  var body: some View {
    let context = ReportFormContext(
      content: page.content,
      values: model.values(for: page),
      visibility: ReportForm.Visibility(content: page.content, values: model.values(for: page)),
      issues: model.issues(for: page),
      locked: model.isLocked(page),
      pendingKey: model.pending?.page == page.id ? model.pending?.pressed : model.form(for: page).checkingKey,
      submission: model.submission(of: page),
      setValue: { value, field in model.setValue(value, field: field, on: page) },
      press: { key, submitter in
        let title = l.shared("report.submitFailedTitle")
        Task { await model.press(page, key: key, submitter: submitter, failureTitle: title) }
      })
    ScrollViewReader { proxy in
      ScrollView {
        VStack(alignment: .leading, spacing: 20) {
          if let title = page.content.title {
            Text(verbatim: title).font(.title3.weight(.semibold)).frame(maxWidth: .infinity, alignment: .leading)
          }
          ReportComponents(list: page.content.body)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .environment(\.reportForm, context)
        .accessibilityElement(children: .contain)
      }
      .scrollDismissesKeyboard(.interactively)
      .onChange(of: model.scrollTarget) { _, target in
        guard let target else { return }
        withAnimation(motion()) { proxy.scrollTo(target, anchor: .center) }
        model.scrollTarget = nil
      }
    }
  }
}

/// The components of a list that are shown, one under another.
struct ReportComponents: View {
  var list: [ControlOutput.Component]
  @Environment(\.reportForm) private var form

  var body: some View {
    ForEach(Array(list.enumerated()), id: \.offset) { _, component in
      if form?.shows(component) ?? true {
        ReportComponentView(component: component)
      }
    }
  }
}

/// One component through the view of its kind. A kind this build does not know is shown as a muted note naming it.
struct ReportComponentView: View {
  var component: ControlOutput.Component
  @Environment(\.localizer) private var l
  @Environment(\.reportHeadingLevel) private var level

  var body: some View {
    switch component {
    case .section(let section):
      VStack(alignment: .leading, spacing: 14) {
        if let heading = section.heading {
          Text(verbatim: heading)
            .font(level == 0 ? .headline : .subheadline.weight(.semibold))
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        ReportComponents(list: section.children).environment(\.reportHeadingLevel, level + 1)
      }
    case .markdown(let markdown):
      ReportMarkdown(text: markdown.text)
    case .columns(let columns):
      ReportColumns(children: columns.children)
    case .tabs(let tabs):
      ReportTabs(tabs: tabs.tabs)
    case .divider(let divider):
      ReportDivider(label: divider.label)
    case .callout(let callout):
      ReportCallout(callout: callout)
    case .keyValues(let items):
      ReportKeyValues(items: items.items)
    case .stat(let stat):
      ReportStat(stat: stat)
    case .code(let code):
      ReportCodeBlock(code: code)
    case .diff(let diff):
      ReportDiffBlock(diff: diff)
    case .copyable(let copyable):
      ReportCopyable(copyable: copyable)
    case .table(let table):
      ReportTableView(table: table)
    case .chart(let chart):
      ReportChartView(chart: chart)
    case .submit(let submit):
      ReportSubmitButton(button: submit, component: component)
    case .choices(let choices):
      ReportChoices(choices: choices)
    case .unrecognized(let type):
      HStack(spacing: 8) {
        Image(systemName: "questionmark.square.dashed")
        Text(verbatim: l.app("report.unknownComponent", l.isolated(type)))
      }
      .font(.footnote)
      .foregroundStyle(.secondary)
      .padding(10)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
    default:
      if let input = component.input {
        ReportFieldView(input: input)
      }
    }
  }
}
