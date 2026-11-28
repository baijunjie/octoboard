import OctoboardClient
import OctoboardProtocol
import SwiftUI

/// What a project row shows of its git status beside its name: the branch and how far it is from its upstream, nothing
/// while there is no status yet or the project is no repository. The glyph differs by activity and against the idle
/// glyph, so motion is never the only cue: a branch (a commit for a detached `HEAD`), a turning arrows while checking,
/// a progress ring during a pull or push. A failed check is a mark that opens the reason, in place of the idle glyph;
/// for a `git` that cannot be found the popover words it as an error alert does and offers Download Git and Try again.
struct ProjectBadge: View {
  let client: DeviceClient
  let project: ControlOutput.Project

  @Environment(\.localizer) private var l
  @Environment(\.openURL) private var openURL
  @State private var showingFailure = false
  /// Whether a Try again is out and has not been answered.
  @State private var checking = false

  var body: some View {
    if let badge = GitBadgeModel(client.store.gitStatuses[project.id]) {
      HStack(spacing: 4) {
        glyph(badge)
        if let branch = branchText(badge) {
          Text(verbatim: branch)
            .lineLimit(1)
            .truncationMode(badge.glyph == .detached ? .tail : .head)
            .environment(\.layoutDirection, .leftToRight)
        }
        if badge.ahead > 0 {
          Label(l.number(badge.ahead), systemImage: "arrow.up").labelStyle(.titleAndIcon).font(.caption2)
        }
        if badge.behind > 0 {
          Label(l.number(badge.behind), systemImage: "arrow.down").labelStyle(.titleAndIcon).font(.caption2)
        }
      }
      .font(.caption)
      .foregroundStyle(.secondary)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(accessibilityLabel(badge))
      // A failed check makes the badge the button that opens the reason, as a tap on its mark does.
      .accessibilityAddTraits(badge.glyph == .failed ? .isButton : [])
      .accessibilityAction {
        if badge.glyph == .failed { showingFailure = true }
      }
    }
  }

  @ViewBuilder
  private func glyph(_ badge: GitBadgeModel) -> some View {
    switch badge.glyph {
    case .branch: Image(systemName: "arrow.triangle.branch")
    case .detached: Image(systemName: "smallcircle.filled.circle")
    case .checking: Image(systemName: "arrow.triangle.2.circlepath")
    case .working: ProgressView().controlSize(.mini)
    case .failed:
      Image(systemName: "exclamationmark.triangle.fill")
        .foregroundStyle(.orange)
        .touchTarget()
        .onTapGesture { showingFailure = true }
        .popover(isPresented: $showingFailure) { failureDetails(badge) }
    }
  }

  @ViewBuilder
  private func failureDetails(_ badge: GitBadgeModel) -> some View {
    if GitRetry.isGitMissing(badge.failureCode) {
      gitMissingDetails
    } else {
      VStack(alignment: .leading, spacing: 8) {
        Text(verbatim: l.shared("sidebar.git.failed.reason"))
        Text(verbatim: l.shared("sidebar.git.failed.remedy"))
        if let failure = badge.failure {
          Text(verbatim: failure).font(.caption.monospaced()).textSelection(.enabled)
        }
      }
      .padding()
      .frame(minWidth: 240, idealWidth: 320)
      .presentationCompactAdaptation(.popover)
    }
  }

  /// A missing `git`: the sentence and remedy of `binary_not_found`, then the link to Git's download page and Try
  /// again, which closes the popover and has the daemon check the project once more.
  private var gitMissingDetails: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(verbatim: l.shared("daemon.binary_not_found.git", l.isolated("PATH")))
      Text(verbatim: l.shared("error.recovery.installGit", l.isolated("PATH")))
      HStack {
        Spacer(minLength: 0)
        Button(l.shared("error.recovery.installGit.action")) { openURL(GitRetry.downloadURL) }
          .buttonStyle(.bordered)
        Button(l.shared("error.tryAgain")) {
          showingFailure = false
          tryAgain()
        }
        .buttonStyle(.bordered)
        .disabled(checking)
      }
    }
    .padding()
    .frame(minWidth: 240, idealWidth: 320)
    .presentationCompactAdaptation(.popover)
  }

  /// Has the daemon check the project once more, looking for a `git` installed since. A check that ends without finding
  /// it is announced to assistive technology, the mark that comes back being the answer; a request that fails is an
  /// error alert.
  private func tryAgain() {
    let client = client, project = project.id, l = l
    checking = true
    Task {
      defer { checking = false }
      do {
        let reply = try await client.request(GitRetry.request(project))
        if GitRetry.isStillMissing(reply) {
          AccessibilityNotification.Announcement(l.shared("sidebar.git.failed")).post()
        }
      } catch RequestError.daemon(let error) {
        client.report(error, title: l.shared("sidebar.git.checkFailedTitle"))
      } catch {
      }
    }
  }

  /// The text beside the glyph: the branch, or "No commits yet" for a repository with none.
  private func branchText(_ badge: GitBadgeModel) -> String? {
    if let branch = badge.branch { return branch }
    return badge.noCommitsYet ? l.shared("sidebar.git.noCommitsYet") : nil
  }

  private func accessibilityLabel(_ badge: GitBadgeModel) -> String {
    var phrases: [String] = []
    if let phrase = badge.phrase {
      phrases.append(phrase.branch.map { l.shared(phrase.key, l.isolated($0)) } ?? l.shared(phrase.key))
    }
    if badge.ahead > 0 { phrases.append(l.shared("sidebar.git.ahead", badge.ahead)) }
    if badge.behind > 0 { phrases.append(l.shared("sidebar.git.behind", badge.behind)) }
    if badge.failure != nil { phrases.append(l.shared("sidebar.git.failed")) }
    // Phrases of the interface's language, joined in its list form: not values, so not isolated.
    return ListWording.joined(phrases, locale: l.locale)
  }
}
