import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// Keep the cover on the device screen across navigation and size changes. A replacement changes
/// the content in place. A competing prompt waits for the native dismissal transition to finish.
struct QuestionPresentation: ViewModifier {
  let client: DeviceClient
  let selected: String?
  let available: Bool
  @Binding var covering: Bool
  @Environment(\.toastPresentations) private var presentations
  @Environment(\.savedDevices) private var saved
  @Environment(\.appLock) private var lock
  @State private var presented = false

  func body(content: Content) -> some View {
    let questions = client.questionsOffered(for: selected)
    let expanded =
      available && questions?.collapsed == false
      && lock?.isLocked != true && saved?.prompts.isEmpty != false
    let canOpen = !covering && client.prompts.current == nil && (presentations?.hosts.count ?? 0) <= 1
    content
      .task(id: LoadKey(set: questions?.id, session: selected, snapshot: client.store.snapshots)) {
        if let questions { await questions.load(on: client) }
      }
      .onChange(of: expanded && (presented || canOpen), initial: true) { _, show in
        if show { covering = true }
        presented = show
      }
      .modifier(QuestionCover(client: client, selected: selected, presented: $presented, covering: $covering))
  }

  private struct LoadKey: Equatable {
    let set: String?
    let session: String?
    let snapshot: Int
  }
}

extension DeviceClient {
  fileprivate func questionsOffered(for session: String?) -> PendingQuestions? {
    guard let session, let record = store.sessions[session] else { return nil }
    return questions.offered(record)
  }
}

/// The cover, declared apart from what `QuestionPresentation` reads: declaring a sheet or a cover anew, even one that is
/// not up, presents the sheet that is up again, which replaces its open menus.
private struct QuestionCover: ViewModifier {
  let client: DeviceClient
  let selected: String?
  @Binding var presented: Bool
  @Binding var covering: Bool

  func body(content: Content) -> some View {
    content
      #if os(iOS)
        .fullScreenCover(isPresented: $presented, onDismiss: { covering = false }) { panel }
      #else
        .sheet(isPresented: $presented, onDismiss: { covering = false }) { panel }
      #endif
  }

  private var panel: some View { CoveringQuestions(client: client, selected: selected) }
}

private struct CoveringQuestions: View {
  let client: DeviceClient
  let selected: String?

  var body: some View {
    if let questions = client.questionsOffered(for: selected), let session = client.store.sessions[questions.session] {
      QuestionsPanel(client: client, session: session, questions: questions)
        .id(questions.id)
        .interactiveDismissDisabled()
        .appAccent()
        .toastHost()
    }
  }
}

struct QuestionsBanner: View {
  let client: DeviceClient
  let questions: PendingQuestions
  @Environment(\.localizer) private var l

  var body: some View {
    let count = questions.draft?.pages.count
    let title = count.map { l.shared("questions.banner", $0) } ?? l.shared("panel.questions.name")
    Button {
      client.questions.collapse(questions, false)
    } label: {
      HStack(spacing: 7) {
        LucideIcon.circleQuestionMark.view(size: 17)
        Text(verbatim: title).font(.subheadline.weight(.medium)).lineLimit(1)
        LucideIcon.chevronDown.view(size: 15)
      }
      .foregroundStyle(.tint)
      .padding(.horizontal, 14)
      .padding(.vertical, 7)
      .background(.regularMaterial, in: Capsule())
      .overlay(Capsule().strokeBorder(.tint.opacity(0.22)))
      .shadow(color: .black.opacity(0.10), radius: 5, y: 2)
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(Text(verbatim: l.shared("questions.banner.show")))
    .accessibilityValue(Text(verbatim: title))
    .padding(.horizontal, 12)
  }
}

struct QuestionsPanel: View {
  let client: DeviceClient
  let session: ControlOutput.Session
  let questions: PendingQuestions
  @Environment(\.localizer) private var l
  @Environment(\.usesHomeColumns) private var usesHomeColumns
  @Environment(\.homeSidebar) private var homeSidebar
  @State private var labels = QuestionLabels()
  @State private var reveal = AnswerReveal()

  var body: some View {
    NavigationStack {
      Group {
        if let draft = questions.draft, let page = draft.currentPage {
          editor(
            Binding(
              get: { questions.draft ?? draft },
              set: { client.questions.edit(questions, draft: $0) }),
            page: page)
        } else if questions.unreadable || questions.loadFailure != nil {
          ContentUnavailableView {
            Label(l.shared("questions.loadFailed"), lucide: .circleQuestionMark)
          } description: {
            Text(verbatim: questions.loadFailure.map(l.failureSentence) ?? l.shared("questions.unreadable"))
          } actions: {
            Button(l.shared("connection.retry")) { Task { await questions.load(on: client) } }
              .buttonStyle(.bordered)
          }
        } else {
          LoadingIndicator(l.shared("questions.loading"))
        }
      }
      .groupedPageBackground()
      .transparentNavigationBar()
      .modifier(SoftwareKeyboardVisibility())
      .navigationTitle(Text(verbatim: l.shared("panel.questions.name")))
      .navigationBarTitleDisplayModeInline()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(l.shared("questions.collapse"), systemImage: "chevron.down") {
            client.questions.collapse(questions, true)
          }
          .labelStyle(.iconOnly)
          .tint(.systemBarButton)
        }
        if usesHomeColumns, let sidebar = homeSidebar?.binding, sidebar.wrappedValue == .detailOnly {
          ToolbarItem(placement: .topBarLeadingCompat) {
            Button(l.shared("titleBar.sidebar.show"), systemImage: "sidebar.leading") {
              withAnimation { sidebar.wrappedValue = .all }
            }
            .labelStyle(.iconOnly)
          }
        }
        if let draft = questions.draft, draft.pages.count > 1 {
          ToolbarItem(placement: .topBarTrailingCompat) {
            Text(verbatim: l.shared("questions.position", l.number(draft.pageIndex + 1), l.number(draft.pages.count)))
              .font(.subheadline.monospacedDigit())
              .environment(\.layoutDirection, .leftToRight)
          }
        }
      }
    }
    .lentAlert(
      l.shared("questions.submitFailedTitle"),
      isPresented: Binding(get: { questions.submitFailure != nil }, set: { if !$0 { questions.submitFailure = nil } }),
      on: client
    ) {
      LentDialog(
        message: questions.submitFailure.map { SessionFormat.title(session) + "\n" + l.failureSentence($0) },
        buttons: [.dismiss(l.shared("error.acknowledge"), isDrawn: false) { questions.submitFailure = nil }])
    }
  }

  private func editor(_ draft: Binding<QuestionDraft>, page: QuestionPage) -> some View {
    let writing = reveal.writing.map(page.names.contains) ?? false
    return ScrollViewReader { proxy in
      QuestionFields(
        question: page, draft: draft, showingIssues: questions.showingIssues, client: client, session: session,
        scroll: proxy, labels: labels, reveal: reveal
      )
      .frame(maxWidth: 680)
      .frame(maxWidth: .infinity)
      .disabled(questions.sending)
      .opacity(questions.sending ? 0.55 : 1)
      .id("page-\(page.id)")
      // An editor that leaves with its page or its condition does not say that it lost the focus.
      .onChange(of: writing) {
        if let field = reveal.writing, !page.names.contains(field) { reveal.writing = nil }
      }
      .scrollDismissesKeyboard(.interactively)
      .questionFooter {
        QuestionFooter(writing: writing) {
          footer(draft) {
            // Until the field to correct is in place, where the answer being written does not take the form back.
            reveal.pause()
            Task {
              defer { reveal.resume() }
              await questions.submit(on: client)
              guard let current = questions.draft, let page = current.currentPage else { return }
              let issues = current.issues
              if let name = page.names.first(where: { issues[$0] != nil }) {
                await Task.yield()
                await labels.reveal(name, with: proxy)
                reveal.stay()
                postLayoutChanged()
              }
            }
          }
        }
      }
    }
  }

  private func footer(_ draft: Binding<QuestionDraft>, submit: @escaping () -> Void) -> some View {
    HStack {
      if draft.wrappedValue.pageIndex > 0 {
        Button(l.shared("questions.back")) { draft.wrappedValue.pageIndex -= 1 }
          .buttonStyle(.bordered)
      }
      Spacer()
      if draft.wrappedValue.pageIndex + 1 < draft.wrappedValue.pages.count {
        Button(l.shared("questions.nextButton")) { draft.wrappedValue.pageIndex += 1 }
          .buttonStyle(.primary)
      } else {
        Button(action: submit) {
          Text(verbatim: l.shared("questions.submit"))
            .pendingLabel(questions.sending)
        }
        .accessibilityLabel(Text(verbatim: l.shared(questions.sending ? "questions.submitting" : "questions.submit")))
        .buttonStyle(.primary)
      }
    }
    .disabled(questions.sending)
    .controlSize(.large)
    .frame(maxWidth: 640)
    .padding(.horizontal, 20)
    .padding(.vertical, 6)
    .frame(maxWidth: .infinity)
  }
}

/// The question's buttons. On a phone on its side the keyboard leaves no room for them beside an answer's line and its
/// tools, so they make way while one is written there. Hide keyboard, among those tools, brings them back.
private struct QuestionFooter<Content: View>: View {
  let writing: Bool
  @ViewBuilder let content: Content
  #if os(iOS)
    @Environment(\.softwareKeyboardShown) private var keyboardShown
    @Environment(\.verticalSizeClass) private var verticalSizeClass
  #endif

  var body: some View {
    #if os(iOS)
      if !AnswerReveal.buttonsMakeWay(
        writing: writing, keyboardShown: keyboardShown, verticalSizeClass: verticalSizeClass)
      {
        content
      }
    #else
      content
    #endif
  }
}

private extension View {
  @ViewBuilder func questionFooter(@ViewBuilder content: () -> some View) -> some View {
    if #available(iOS 26, macOS 26, *) {
      safeAreaBar(edge: .bottom, spacing: 0, content: content)
        .scrollEdgeEffectStyle(.soft, for: .bottom)
    } else {
      safeAreaInset(edge: .bottom, spacing: 0) {
        content().background(.ultraThinMaterial)
      }
    }
  }
}
