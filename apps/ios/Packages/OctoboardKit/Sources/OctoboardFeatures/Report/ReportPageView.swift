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

  func shows(_ component: ControlOutput.Component) -> Bool {
    switch component {
    case .submit, .choices:
      return submission != nil && visibility.holds(component.visibleWhen)
    default:
      return visibility.holds(component.visibleWhen)
    }
  }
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

  var body: some View {
    let context = ReportFormContext(
      content: page.content,
      values: model.values(for: page),
      visibility: ReportForm.Visibility(content: page.content, values: model.values(for: page)),
      issues: model.issues(for: page),
      // Every page is read-only: the daemon refuses every submission, and a session asks for input with a question
      // set instead. A stored form shows its defaults, or what it was submitted with.
      locked: true,
      pendingKey: nil,
      submission: model.submission(of: page),
      setValue: { _, _ in },
      press: { _, _ in })
    ScrollViewReader { proxy in
      ScrollView {
        VStack(alignment: .leading, spacing: 20) {
          if let title = page.content.title {
            InlineMarkdownText(title, links: true).font(.title2.weight(.semibold)).frame(
              maxWidth: .infinity, alignment: .leading
            )
            .accessibilityAddTraits(.isHeader)
          }
          ReportComponents(list: page.content.body)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .environment(\.reportForm, context)
        .accessibilityElement(children: .contain)
      }
      .scrollEdgeFade()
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
  @ScaledMetric(relativeTo: .title3) private var sectionGap = ReportComponents.sectionGap
  /// Added above a headed section that follows something, so its heading stands with what is under it.
  static let sectionGap: CGFloat = 12

  var body: some View {
    // Each keeps the identity of its place in the whole list, so hiding one does not hand its state to the next.
    let shown = Array(list.enumerated()).filter { form?.shows($0.element) ?? true }
    ForEach(shown, id: \.offset) { index, component in
      ReportComponentView(component: component)
        .padding(.top, index != shown.first?.offset && component.isHeadedSection ? sectionGap : 0)
    }
  }
}

extension ControlOutput.Component {
  var isHeadedSection: Bool {
    if case .section(let section) = self { section.heading != nil } else { false }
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
          InlineMarkdownText(heading, links: true)
            // Both above the titles of tables and charts.
            .font(level == 0 ? .title3.weight(.semibold) : .headline)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.bottom, -2)
            .accessibilityAddTraits(.isHeader)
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
